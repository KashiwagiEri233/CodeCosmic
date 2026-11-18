import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compileDiagramGraph, snapshotToDiagramGraph } from "../../shared/diagram-compiler.ts";
import {
  parsePersistedSnapshot,
  type ArchitectureSnapshot,
} from "../../shared/graph.ts";
import type { RecentWorkspaceEntry } from "../../shared/workspace.ts";
import {
  assertInsideWorkspace,
  type SecurityLogger,
} from "../workspace/path-guard.ts";

const MAX_RECENT_WORKSPACES = 20;
const MAX_PROJECT_SNAPSHOT_BYTES = 10 * 1024 * 1024;
export const PROJECT_SNAPSHOT_REL_PATH = ".codecosmic/architecture.json";
let atomicWriteSeq = 0;

export function getDefaultAppDataDir(): string {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "CodeCosmic");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "CodeCosmic");
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdgConfig, "CodeCosmic");
}

export function computeWorkspaceId(realRootPath: string): string {
  const normalized =
    process.platform === "win32" ? realRootPath.toLowerCase() : realRootPath;
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`;
  await writeFile(tempPath, JSON.stringify(data, null, 2), "utf8");
  await rename(tempPath, filePath);
}

function ensureCompiledDiagram(snapshot: ArchitectureSnapshot): ArchitectureSnapshot {
  if (snapshot.compiledDiagram && /^flowchart\s+/i.test(snapshot.compiledDiagram.trim())) {
    return snapshot;
  }
  return {
    ...snapshot,
    compiledDiagram: compileDiagramGraph({
      graph: snapshotToDiagramGraph(snapshot),
      direction: "TD",
    }),
  };
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface PersistenceOptions {
  dataDir?: string;
}

/**
 * Persists architecture graph snapshots, recent workspaces, and Pi session directories.
 */
export class PersistenceService {
  readonly dataDir: string;

  constructor(options: PersistenceOptions = {}) {
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : getDefaultAppDataDir();
  }

  get snapshotsDir(): string {
    return path.join(this.dataDir, "snapshots");
  }

  get recentWorkspacesPath(): string {
    return path.join(this.dataDir, "recent-workspaces.json");
  }

  get agentDir(): string {
    return path.join(this.dataDir, "pi-agent");
  }

  getSessionDir(workspaceId: string): string {
    return path.join(this.dataDir, "sessions", workspaceId);
  }

  private getSnapshotPath(workspaceId: string): string {
    if (!/^[a-f0-9]{16}$/i.test(workspaceId)) {
      throw new Error(`Invalid workspaceId: ${workspaceId}`);
    }
    return path.join(this.snapshotsDir, `${workspaceId}.json`);
  }

  async saveSnapshot(snapshot: ArchitectureSnapshot): Promise<void> {
    await atomicWriteJson(this.getSnapshotPath(snapshot.workspaceId), snapshot);
  }

  async loadSnapshot(workspaceId: string): Promise<ArchitectureSnapshot | null> {
    const raw = await readJsonSafe<unknown>(this.getSnapshotPath(workspaceId));
    if (!raw) return null;
    const parsed = parsePersistedSnapshot(raw);
    return parsed ? ensureCompiledDiagram({ ...parsed, workspaceId }) : null;
  }

  async loadProjectSnapshot(
    realRootPath: string,
    securityLogger?: SecurityLogger,
  ): Promise<ArchitectureSnapshot | null> {
    try {
      const checked = await assertInsideWorkspace(
        realRootPath,
        PROJECT_SNAPSHOT_REL_PATH,
        {
          logger: securityLogger,
          workspaceRootReal: realRootPath,
        },
      );
      const info = await stat(checked.absolutePath).catch(() => null);
      if (!info || !info.isFile() || info.size > MAX_PROJECT_SNAPSHOT_BYTES) {
        return null;
      }
      const raw = JSON.parse(await readFile(checked.absolutePath, "utf8")) as unknown;
      const parsed = parsePersistedSnapshot(raw);
      return parsed ? ensureCompiledDiagram(parsed) : null;
    } catch {
      return null;
    }
  }

  async saveProjectSnapshot(
    realRootPath: string,
    snapshot: ArchitectureSnapshot,
    securityLogger?: SecurityLogger,
  ): Promise<ArchitectureSnapshot> {
    const checked = await assertInsideWorkspace(
      realRootPath,
      PROJECT_SNAPSHOT_REL_PATH,
      {
        logger: securityLogger,
        workspaceRootReal: realRootPath,
      },
    );
    const savedAt = new Date().toISOString();
    const cleanSnapshot: ArchitectureSnapshot = ensureCompiledDiagram({
      ...snapshot,
      savedAt,
      savedInProject: true,
      stale: false,
      stats: snapshot.stats ? { ...snapshot.stats, cacheHit: false } : undefined,
    });
    await atomicWriteJson(checked.absolutePath, cleanSnapshot);
    return cleanSnapshot;
  }

  async resolveBestSnapshot(
    workspaceId: string,
    realRootPath: string,
    securityLogger?: SecurityLogger,
  ): Promise<ArchitectureSnapshot | null> {
    const [appSnap, projSnap] = await Promise.all([
      this.loadSnapshot(workspaceId),
      this.loadProjectSnapshot(realRootPath, securityLogger),
    ]);

    if (!appSnap && !projSnap) return null;
    if (!appSnap && projSnap) {
      return {
        ...projSnap,
        workspaceId,
        savedInProject: true,
      };
    }
    if (appSnap && !projSnap) {
      return {
        ...appSnap,
        workspaceId,
        savedInProject: false,
      };
    }

    const app = appSnap!;
    const proj = projSnap!;
    const sameSnapshot =
      proj.generatedAt === app.generatedAt && proj.revision === app.revision;
    if (sameSnapshot) {
      return {
        ...app,
        workspaceId,
        savedAt: proj.savedAt ?? app.savedAt,
        savedInProject: true,
      };
    }

    const projTime = Date.parse(proj.savedAt ?? proj.generatedAt) || 0;
    const appTime = Date.parse(app.savedAt ?? app.generatedAt) || 0;
    if (projTime > appTime) {
      return {
        ...proj,
        workspaceId,
        savedInProject: true,
      };
    }

    return {
      ...app,
      workspaceId,
      savedInProject: false,
    };
  }

  async markSnapshotStale(workspaceId: string): Promise<boolean> {
    const snapshot = await this.loadSnapshot(workspaceId);
    if (!snapshot) return false;
    if (snapshot.stale) return true;
    await this.saveSnapshot({ ...snapshot, stale: true });
    return true;
  }

  async deleteSnapshot(workspaceId: string): Promise<void> {
    await rm(this.getSnapshotPath(workspaceId), { force: true });
  }

  async listRecentWorkspaces(): Promise<RecentWorkspaceEntry[]> {
    const entries = await readJsonSafe<RecentWorkspaceEntry[]>(this.recentWorkspacesPath);
    return Array.isArray(entries) ? entries : [];
  }

  async recordRecentWorkspace(entry: RecentWorkspaceEntry): Promise<RecentWorkspaceEntry[]> {
    const existing = await this.listRecentWorkspaces();
    const filtered = existing.filter((item) => item.workspaceId !== entry.workspaceId);
    const updated = [entry, ...filtered].slice(0, MAX_RECENT_WORKSPACES);
    await atomicWriteJson(this.recentWorkspacesPath, updated);
    return updated;
  }
}
