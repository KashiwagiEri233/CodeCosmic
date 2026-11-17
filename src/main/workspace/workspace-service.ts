import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type {
  FileReadResult,
  FileTreeNode,
  FileWriteResult,
  GitStatusInfo,
  SearchMatch,
  SearchQuery,
  WorkspaceInfo,
} from "../../shared/workspace.ts";
import {
  computeWorkspaceId,
  type PersistenceService,
} from "../persistence/persistence-service.ts";
import {
  assertInsideWorkspace,
  type SecurityLogger,
  toPosixRelativePath,
} from "./path-guard.ts";

const execFileAsync = promisify(execFile);

const MAX_READ_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_SEARCH_RESULTS = 200;

const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  ".cache",
  "dist",
  "build",
  "out",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
]);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".py": "Python",
  ".go": "Go",
  ".rs": "Rust",
  ".java": "Java",
  ".kt": "Kotlin",
  ".cs": "C#",
  ".cpp": "C++",
  ".c": "C",
  ".rb": "Ruby",
  ".php": "PHP",
  ".swift": "Swift",
  ".vue": "Vue",
  ".svelte": "Svelte",
};

export interface WorkspaceRecord {
  info: WorkspaceInfo;
  realRootPath: string;
}

export class WorkspaceNotFoundError extends Error {
  constructor(workspaceId: string) {
    super(`Workspace not found: ${workspaceId}`);
    this.name = "WorkspaceNotFoundError";
  }
}

export class WorkspaceFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceFileError";
  }
}

export interface WorkspaceServiceOptions {
  persistence?: PersistenceService;
  securityLogger?: SecurityLogger;
}

export class WorkspaceService {
  private readonly workspaces = new Map<string, WorkspaceRecord>();
  private readonly persistence?: PersistenceService;
  private readonly securityLogger?: SecurityLogger;

  constructor(options: WorkspaceServiceOptions = {}) {
    this.persistence = options.persistence;
    this.securityLogger = options.securityLogger;
  }

  async openWorkspace(rootPath: string): Promise<WorkspaceInfo> {
    if (!rootPath || typeof rootPath !== "string") {
      throw new WorkspaceFileError("Workspace rootPath is required.");
    }
    const resolved = path.resolve(rootPath);
    const rootStat = await stat(resolved).catch(() => null);
    if (!rootStat || !rootStat.isDirectory()) {
      throw new WorkspaceFileError(`Workspace directory does not exist: ${resolved}`);
    }

    const realRootPath = await realpath(resolved);
    const workspaceId = computeWorkspaceId(realRootPath);
    const files = await this.collectFiles(realRootPath);
    const languages = detectLanguages(files.map((f) => f.path));
    const revision = await this.computeRevision(realRootPath, files);

    const info: WorkspaceInfo = {
      workspaceId,
      name: path.basename(realRootPath),
      rootPath: realRootPath,
      revision,
      openedAt: new Date().toISOString(),
      languages,
      fileCount: files.length,
    };

    this.workspaces.set(workspaceId, { info, realRootPath });

    if (this.persistence) {
      await this.persistence.recordRecentWorkspace({
        workspaceId,
        name: info.name,
        rootPath: realRootPath,
        lastOpenedAt: info.openedAt,
      });
    }

    return info;
  }

  getWorkspaceRecord(workspaceId: string): WorkspaceRecord {
    const record = this.workspaces.get(workspaceId);
    if (!record) {
      throw new WorkspaceNotFoundError(workspaceId);
    }
    return record;
  }

  async getWorkspaceInfo(workspaceId: string): Promise<WorkspaceInfo> {
    const record = this.getWorkspaceRecord(workspaceId);
    const files = await this.collectFiles(record.realRootPath);
    const revision = await this.computeRevision(record.realRootPath, files);
    const updated: WorkspaceInfo = {
      ...record.info,
      revision,
      fileCount: files.length,
      languages: detectLanguages(files.map((f) => f.path)),
    };
    record.info = updated;
    return updated;
  }

  async getFileTree(workspaceId: string, maxDepth = 12): Promise<FileTreeNode[]> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    return this.buildTreeLevel(realRootPath, realRootPath, 0, maxDepth);
  }

  async listFiles(workspaceId: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    return this.collectFiles(realRootPath);
  }

  async listPathTypes(
    workspaceId: string,
  ): Promise<{
    pathTypes: Map<string, "blob" | "tree">;
    blobs: Map<string, { size: number; mtimeMs: number }>;
  }> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    const pathTypes = new Map<string, "blob" | "tree">();
    const blobs = new Map<string, { size: number; mtimeMs: number }>();

    const walk = async (dir: string) => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue;
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        const rel = toPosixRelativePath(realRootPath, full);
        if (entry.isDirectory()) {
          pathTypes.set(rel, "tree");
          await walk(full);
        } else if (entry.isFile()) {
          const info = await stat(full);
          pathTypes.set(rel, "blob");
          blobs.set(rel, { size: info.size, mtimeMs: info.mtimeMs });
        }
      }
    };

    await walk(realRootPath);
    return { pathTypes, blobs };
  }

  async readFile(workspaceId: string, relativePath: string): Promise<FileReadResult> {
    const record = this.getWorkspaceRecord(workspaceId);
    const { absolutePath, relativePath: cleanRel } = await assertInsideWorkspace(
      record.realRootPath,
      relativePath,
      { logger: this.securityLogger },
    );

    const fileStat = await stat(absolutePath).catch(() => null);
    if (!fileStat || !fileStat.isFile()) {
      throw new WorkspaceFileError(`File not found: ${cleanRel}`);
    }
    if (fileStat.size > MAX_READ_FILE_BYTES) {
      throw new WorkspaceFileError(
        `File "${cleanRel}" exceeds read limit (${MAX_READ_FILE_BYTES} bytes).`,
      );
    }

    const buffer = await readFile(absolutePath);
    if (buffer.includes(0)) {
      throw new WorkspaceFileError(`File "${cleanRel}" appears to be binary.`);
    }

    const content = buffer.toString("utf8");
    const revision = await this.computeRevision(record.realRootPath);
    record.info = { ...record.info, revision };

    return {
      workspaceId,
      path: cleanRel,
      content,
      lineCount: content === "" ? 0 : content.split("\n").length,
      size: buffer.byteLength,
      revision,
    };
  }

  async writeFile(
    workspaceId: string,
    relativePath: string,
    content: string,
  ): Promise<FileWriteResult> {
    const record = this.getWorkspaceRecord(workspaceId);
    const { absolutePath, relativePath: cleanRel } = await assertInsideWorkspace(
      record.realRootPath,
      relativePath,
      { logger: this.securityLogger },
    );

    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
    const fileStat = await stat(absolutePath);
    const revision = await this.computeRevision(record.realRootPath);
    record.info = { ...record.info, revision };

    const graphMarkedStale = this.persistence
      ? await this.persistence.markSnapshotStale(workspaceId)
      : false;

    return {
      workspaceId,
      path: cleanRel,
      size: fileStat.size,
      lineCount: content === "" ? 0 : content.split("\n").length,
      revision,
      graphMarkedStale,
    };
  }

  async searchText(query: SearchQuery): Promise<SearchMatch[]> {
    const { realRootPath } = this.getWorkspaceRecord(query.workspaceId);
    const needle = query.query;
    if (!needle) return [];

    const maxResults = Math.max(1, Math.min(query.maxResults ?? DEFAULT_MAX_SEARCH_RESULTS, 1000));
    const files = await this.collectFiles(realRootPath);
    const matches: SearchMatch[] = [];

    let matcher: RegExp | null = null;
    if (query.isRegex) {
      matcher = new RegExp(needle, query.caseSensitive ? "g" : "gi");
    }

    const globRegex = query.includeGlob ? globToRegExp(query.includeGlob) : null;

    for (const file of files) {
      if (matches.length >= maxResults) break;
      if (globRegex && !globRegex.test(file.path)) continue;
      if (file.size > MAX_READ_FILE_BYTES) continue;

      const fullPath = path.join(realRootPath, file.path);
      const buffer = await readFile(fullPath).catch(() => null);
      if (!buffer || buffer.includes(0)) continue;

      const lines = buffer.toString("utf8").split("\n");
      for (let idx = 0; idx < lines.length; idx++) {
        if (matches.length >= maxResults) break;
        const lineText = lines[idx]!;
        if (matcher) {
          matcher.lastIndex = 0;
          const m = matcher.exec(lineText);
          if (m) {
            matches.push({
              path: file.path,
              line: idx + 1,
              column: m.index + 1,
              preview: lineText.trim().slice(0, 240),
            });
          }
        } else {
          const haystack = query.caseSensitive ? lineText : lineText.toLowerCase();
          const target = query.caseSensitive ? needle : needle.toLowerCase();
          const pos = haystack.indexOf(target);
          if (pos !== -1) {
            matches.push({
              path: file.path,
              line: idx + 1,
              column: pos + 1,
              preview: lineText.trim().slice(0, 240),
            });
          }
        }
      }
    }

    return matches;
  }

  async getGitStatus(workspaceId: string): Promise<GitStatusInfo> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    try {
      const { stdout: inside } = await execFileAsync(
        "git",
        ["rev-parse", "--is-inside-work-tree"],
        { cwd: realRootPath, timeout: 3000 },
      );
      if (inside.trim() !== "true") {
        return {
          isGitRepo: false,
          dirty: false,
          modifiedCount: 0,
          untrackedCount: 0,
          stagedCount: 0,
        };
      }

      const [branchRes, shaRes, statusRes] = await Promise.allSettled([
        execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          cwd: realRootPath,
          timeout: 3000,
        }),
        execFileAsync("git", ["rev-parse", "HEAD"], {
          cwd: realRootPath,
          timeout: 3000,
        }),
        execFileAsync("git", ["status", "--porcelain"], {
          cwd: realRootPath,
          timeout: 3000,
        }),
      ]);

      const branch =
        branchRes.status === "fulfilled" ? branchRes.value.stdout.trim() : undefined;
      const headSha =
        shaRes.status === "fulfilled" ? shaRes.value.stdout.trim() : undefined;
      const statusLines =
        statusRes.status === "fulfilled"
          ? statusRes.value.stdout.split("\n").filter((line) => line.length >= 3)
          : [];

      let modifiedCount = 0;
      let untrackedCount = 0;
      let stagedCount = 0;
      for (const line of statusLines) {
        const x = line[0]!;
        const y = line[1]!;
        if (x === "?" && y === "?") {
          untrackedCount++;
        } else {
          if (x !== " " && x !== "?") stagedCount++;
          if (y !== " " && y !== "?") modifiedCount++;
        }
      }

      return {
        isGitRepo: true,
        branch,
        headSha,
        dirty: statusLines.length > 0,
        modifiedCount,
        untrackedCount,
        stagedCount,
      };
    } catch {
      return {
        isGitRepo: false,
        dirty: false,
        modifiedCount: 0,
        untrackedCount: 0,
        stagedCount: 0,
      };
    }
  }

  private async collectFiles(
    realRootPath: string,
  ): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
    const out: Array<{ path: string; size: number; mtimeMs: number }> = [];

    const walk = async (dir: string) => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue;
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          const fileStat = await stat(full);
          out.push({
            path: toPosixRelativePath(realRootPath, full),
            size: fileStat.size,
            mtimeMs: fileStat.mtimeMs,
          });
        }
      }
    };

    await walk(realRootPath);
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  }

  private async buildTreeLevel(
    realRootPath: string,
    dir: string,
    depth: number,
    maxDepth: number,
  ): Promise<FileTreeNode[]> {
    if (depth > maxDepth) return [];
    const entries = await readdir(dir, { withFileTypes: true });
    const sorted = [...entries].sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    const nodes: FileTreeNode[] = [];
    for (const entry of sorted) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = toPosixRelativePath(realRootPath, full);

      if (entry.isDirectory()) {
        nodes.push({
          name: entry.name,
          path: rel,
          type: "directory",
          children:
            depth < maxDepth
              ? await this.buildTreeLevel(realRootPath, full, depth + 1, maxDepth)
              : [],
        });
      } else if (entry.isFile()) {
        const info = await stat(full);
        nodes.push({
          name: entry.name,
          path: rel,
          type: "file",
          size: info.size,
          extension: path.extname(entry.name).toLowerCase() || undefined,
        });
      }
    }
    return nodes;
  }

  private async computeRevision(
    realRootPath: string,
    precollectedFiles?: Array<{ path: string; size: number; mtimeMs: number }>,
  ): Promise<string> {
    const files = precollectedFiles ?? (await this.collectFiles(realRootPath));
    const hash = createHash("sha256");

    try {
      const { stdout: sha } = await execFileAsync("git", ["rev-parse", "HEAD"], {
        cwd: realRootPath,
        timeout: 2000,
      });
      hash.update(sha.trim());
    } catch {
      hash.update("nogit");
    }

    for (const file of files) {
      hash.update(`|${file.path}:${file.size}:${Math.floor(file.mtimeMs)}`);
    }
    return hash.digest("hex").slice(0, 16);
  }
}

function detectLanguages(paths: string[]): string[] {
  const counts = new Map<string, number>();
  for (const filePath of paths) {
    const ext = path.extname(filePath).toLowerCase();
    const lang = LANGUAGE_BY_EXTENSION[ext];
    if (lang) {
      counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([lang]) => lang);
}

function globToRegExp(glob: string): RegExp {
  const normalized = glob.trim().replace(/\\/g, "/");
  const escaped = normalized
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR__/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i");
}
