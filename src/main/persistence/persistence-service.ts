import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ArchitectureSnapshot } from "../../shared/graph.ts";
import type { RecentWorkspaceEntry } from "../../shared/workspace.ts";

const MAX_RECENT_WORKSPACES = 20;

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
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, JSON.stringify(data, null, 2), "utf8");
  await rename(tempPath, filePath);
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
    return readJsonSafe<ArchitectureSnapshot>(this.getSnapshotPath(workspaceId));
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
