import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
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
const FS_SCAN_CONCURRENCY = 64;

const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  ".nuxt",
  ".svelte-kit",
  ".parcel-cache",
  ".cache",
  ".tmp",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".venv",
  "venv",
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
  ".dart": "Dart",
  ".scala": "Scala",
  ".ex": "Elixir",
  ".exs": "Elixir",
  ".lua": "Lua",
  ".zig": "Zig",
  ".sh": "Shell",
  ".ps1": "PowerShell",
  ".sql": "SQL",
};

interface FileMeta {
  size: number;
  mtimeMs: number;
}

export interface WorkspaceRecord {
  info: WorkspaceInfo;
  realRootPath: string;
  gitHead?: string;
  cachedFiles?: Map<string, FileMeta>;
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

function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    active--;
    const resolve = queue.shift();
    if (resolve) resolve();
  };
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      next();
    }
  };
}

function countLinesInBuffer(buffer: Buffer): number {
  if (buffer.byteLength === 0) return 0;
  let lines = 1;
  for (let i = 0; i < buffer.byteLength; i++) {
    if (buffer[i] === 10) lines++;
  }
  return lines;
}

function countLinesInString(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  let idx = text.indexOf("\n");
  while (idx !== -1) {
    lines++;
    idx = text.indexOf("\n", idx + 1);
  }
  return lines;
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
    const [{ files, blobs }, gitHead] = await Promise.all([
      this.scanFilesAndTypes(realRootPath),
      this.readGitHead(realRootPath),
    ]);
    const languages = detectLanguages(files.map((f) => f.path));
    const revision = hashRevision(gitHead, files);

    const info: WorkspaceInfo = {
      workspaceId,
      name: path.basename(realRootPath),
      rootPath: realRootPath,
      revision,
      openedAt: new Date().toISOString(),
      languages,
      fileCount: files.length,
    };

    this.workspaces.set(workspaceId, {
      info,
      realRootPath,
      gitHead,
      cachedFiles: blobs,
    });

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
    const { info } = await this.scanWorkspace(workspaceId);
    return info;
  }

  /**
   * Scans the workspace once and returns updated WorkspaceInfo along with
   * pathTypes and blob metadata for architecture analysis.
   */
  async scanWorkspace(workspaceId: string): Promise<{
    info: WorkspaceInfo;
    pathTypes: Map<string, "blob" | "tree">;
    blobs: Map<string, FileMeta>;
  }> {
    const record = this.getWorkspaceRecord(workspaceId);
    const [{ files, pathTypes, blobs }, gitHead] = await Promise.all([
      this.scanFilesAndTypes(record.realRootPath),
      this.readGitHead(record.realRootPath),
    ]);
    const revision = hashRevision(gitHead, files);
    const updated: WorkspaceInfo = {
      ...record.info,
      revision,
      fileCount: files.length,
      languages: detectLanguages(files.map((f) => f.path)),
    };
    record.info = updated;
    record.gitHead = gitHead;
    record.cachedFiles = blobs;
    return { info: updated, pathTypes, blobs };
  }

  async getFileTree(workspaceId: string, maxDepth = 32): Promise<FileTreeNode[]> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    const limit = createLimiter(FS_SCAN_CONCURRENCY);
    const visitedDirs = new Set<string>([
      process.platform === "win32" ? realRootPath.toLowerCase() : realRootPath,
    ]);
    return this.buildTreeLevel(realRootPath, realRootPath, 0, maxDepth, limit, visitedDirs);
  }

  async listFiles(workspaceId: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    const { files } = await this.scanFilesAndTypes(realRootPath);
    return files;
  }

  async listPathTypes(
    workspaceId: string,
  ): Promise<{
    pathTypes: Map<string, "blob" | "tree">;
    blobs: Map<string, { size: number; mtimeMs: number }>;
  }> {
    const { realRootPath } = this.getWorkspaceRecord(workspaceId);
    const { pathTypes, blobs } = await this.scanFilesAndTypes(realRootPath);
    return { pathTypes, blobs };
  }

  async readFile(workspaceId: string, relativePath: string): Promise<FileReadResult> {
    const record = this.getWorkspaceRecord(workspaceId);
    const { absolutePath, relativePath: cleanRel } = await assertInsideWorkspace(
      record.realRootPath,
      relativePath,
      {
        logger: this.securityLogger,
        workspaceRootReal: record.realRootPath,
      },
    );

    const handle = await open(absolutePath, "r").catch(() => null);
    if (!handle) {
      throw new WorkspaceFileError(`File not found: ${cleanRel}`);
    }

    let buffer: Buffer;
    try {
      const fileStat = await handle.stat();
      if (!fileStat.isFile()) {
        throw new WorkspaceFileError(`File not found: ${cleanRel}`);
      }
      if (fileStat.size > MAX_READ_FILE_BYTES) {
        throw new WorkspaceFileError(
          `File "${cleanRel}" exceeds read limit (${MAX_READ_FILE_BYTES} bytes).`,
        );
      }
      buffer = await handle.readFile();
    } finally {
      await handle.close();
    }

    if (buffer.includes(0)) {
      throw new WorkspaceFileError(`File "${cleanRel}" appears to be binary.`);
    }

    const content = buffer.toString("utf8");
    return {
      workspaceId,
      path: cleanRel,
      content,
      lineCount: countLinesInBuffer(buffer),
      size: buffer.byteLength,
      revision: record.info.revision,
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
      {
        logger: this.securityLogger,
        workspaceRootReal: record.realRootPath,
      },
    );

    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
    const fileStat = await stat(absolutePath);

    let revision: string;
    if (record.cachedFiles) {
      record.cachedFiles.set(cleanRel, {
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
      });
      const files = [...record.cachedFiles.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([filePath, meta]) => ({ path: filePath, ...meta }));
      revision = hashRevision(record.gitHead ?? "nogit", files);
      record.info = {
        ...record.info,
        revision,
        fileCount: files.length,
      };
    } else {
      revision = await this.computeRevision(record.realRootPath);
      record.info = { ...record.info, revision };
    }

    const graphMarkedStale =
      this.persistence && !isInternalCodeCosmicArtifact(cleanRel)
        ? await this.persistence.markSnapshotStale(workspaceId)
        : false;

    return {
      workspaceId,
      path: cleanRel,
      size: fileStat.size,
      lineCount: countLinesInString(content),
      revision,
      graphMarkedStale,
    };
  }

  async searchText(query: SearchQuery): Promise<SearchMatch[]> {
    const { realRootPath } = this.getWorkspaceRecord(query.workspaceId);
    const needle = query.query;
    if (!needle) return [];

    const maxResults = Math.max(1, Math.min(query.maxResults ?? DEFAULT_MAX_SEARCH_RESULTS, 1000));
    const { files } = await this.scanFilesAndTypes(realRootPath);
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

  private async resolveSafeSymlinkTarget(
    realRootPath: string,
    fullPath: string,
    visitedDirs: Set<string>,
  ): Promise<{ isDir: boolean; isFile: boolean; size: number; mtimeMs: number; key: string } | null> {
    try {
      const targetReal = await realpath(fullPath);
      const normRoot = process.platform === "win32" ? realRootPath.toLowerCase() : realRootPath;
      const normTarget = process.platform === "win32" ? targetReal.toLowerCase() : targetReal;
      const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
      if (normTarget !== normRoot && !normTarget.startsWith(rootWithSep)) {
        return null;
      }
      const targetStat = await stat(targetReal);
      if (targetStat.isDirectory()) {
        if (visitedDirs.has(normTarget)) return null;
        visitedDirs.add(normTarget);
        return { isDir: true, isFile: false, size: 0, mtimeMs: 0, key: normTarget };
      }
      if (targetStat.isFile()) {
        return {
          isDir: false,
          isFile: true,
          size: targetStat.size,
          mtimeMs: targetStat.mtimeMs,
          key: normTarget,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private async scanFilesAndTypes(realRootPath: string): Promise<{
    files: Array<{ path: string; size: number; mtimeMs: number }>;
    pathTypes: Map<string, "blob" | "tree">;
    blobs: Map<string, FileMeta>;
  }> {
    const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
    const pathTypes = new Map<string, "blob" | "tree">();
    const blobs = new Map<string, FileMeta>();
    const limit = createLimiter(FS_SCAN_CONCURRENCY);
    const visitedDirs = new Set<string>([
      process.platform === "win32" ? realRootPath.toLowerCase() : realRootPath,
    ]);

    const walk = async (dir: string): Promise<void> => {
      const entries = await limit(() => readdir(dir, { withFileTypes: true }).catch(() => []));
      await Promise.all(
        entries.map(async (entry) => {
          if (IGNORED_DIRECTORIES.has(entry.name)) return;
          const full = path.join(dir, entry.name);
          const rel = toPosixRelativePath(realRootPath, full);

          if (entry.isSymbolicLink()) {
            const target = await limit(() =>
              this.resolveSafeSymlinkTarget(realRootPath, full, visitedDirs),
            );
            if (!target) return;
            if (target.isDir) {
              pathTypes.set(rel, "tree");
              await walk(full);
            } else if (target.isFile) {
              const meta = { size: target.size, mtimeMs: target.mtimeMs };
              pathTypes.set(rel, "blob");
              blobs.set(rel, meta);
              files.push({ path: rel, ...meta });
            }
            return;
          }

          if (entry.isDirectory()) {
            const key = process.platform === "win32" ? full.toLowerCase() : full;
            visitedDirs.add(key);
            pathTypes.set(rel, "tree");
            await walk(full);
          } else if (entry.isFile()) {
            const fileStat = await limit(() => stat(full).catch(() => null));
            if (!fileStat) return;
            const meta = { size: fileStat.size, mtimeMs: fileStat.mtimeMs };
            pathTypes.set(rel, "blob");
            blobs.set(rel, meta);
            files.push({ path: rel, ...meta });
          }
        }),
      );
    };

    await walk(realRootPath);
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { files, pathTypes, blobs };
  }

  private async buildTreeLevel(
    realRootPath: string,
    dir: string,
    depth: number,
    maxDepth: number,
    limit: <T>(fn: () => Promise<T>) => Promise<T>,
    visitedDirs: Set<string>,
  ): Promise<FileTreeNode[]> {
    if (depth > maxDepth) return [];
    const entries = await limit(() => readdir(dir, { withFileTypes: true }).catch(() => []));
    const sorted = [...entries].sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    const nodes = await Promise.all(
      sorted.map(async (entry): Promise<FileTreeNode | null> => {
        if (IGNORED_DIRECTORIES.has(entry.name)) return null;
        const full = path.join(dir, entry.name);
        const rel = toPosixRelativePath(realRootPath, full);

        if (entry.isSymbolicLink()) {
          const target = await limit(() =>
            this.resolveSafeSymlinkTarget(realRootPath, full, visitedDirs),
          );
          if (!target) return null;
          if (target.isDir) {
            return {
              name: entry.name,
              path: rel,
              type: "directory",
              children:
                depth < maxDepth
                  ? await this.buildTreeLevel(realRootPath, full, depth + 1, maxDepth, limit, visitedDirs)
                  : [],
            };
          }
          return {
            name: entry.name,
            path: rel,
            type: "file",
            size: target.size,
            extension: path.extname(entry.name).toLowerCase() || undefined,
          };
        }

        if (entry.isDirectory()) {
          const key = process.platform === "win32" ? full.toLowerCase() : full;
          visitedDirs.add(key);
          return {
            name: entry.name,
            path: rel,
            type: "directory",
            children:
              depth < maxDepth
                ? await this.buildTreeLevel(realRootPath, full, depth + 1, maxDepth, limit, visitedDirs)
                : [],
          };
        }
        if (entry.isFile()) {
          const info = await limit(() => stat(full).catch(() => null));
          if (!info) return null;
          return {
            name: entry.name,
            path: rel,
            type: "file",
            size: info.size,
            extension: path.extname(entry.name).toLowerCase() || undefined,
          };
        }
        return null;
      }),
    );

    return nodes.filter((n): n is FileTreeNode => n !== null);
  }

  private async readGitHead(realRootPath: string): Promise<string> {
    try {
      const { stdout: sha } = await execFileAsync("git", ["rev-parse", "HEAD"], {
        cwd: realRootPath,
        timeout: 2000,
      });
      return sha.trim() || "nogit";
    } catch {
      return "nogit";
    }
  }

  private async computeRevision(
    realRootPath: string,
    precollectedFiles?: Array<{ path: string; size: number; mtimeMs: number }>,
  ): Promise<string> {
    const [files, gitHead] = await Promise.all([
      precollectedFiles ? Promise.resolve(precollectedFiles) : this.scanFilesAndTypes(realRootPath).then((r) => r.files),
      this.readGitHead(realRootPath),
    ]);
    return hashRevision(gitHead, files);
  }
}

function isInternalCodeCosmicArtifact(relPath: string): boolean {
  return relPath === ".codecosmic" || relPath.startsWith(".codecosmic/");
}

function hashRevision(
  gitHead: string,
  files: ReadonlyArray<{ path: string; size: number; mtimeMs: number }>,
): string {
  const hash = createHash("sha256");
  hash.update(gitHead || "nogit");
  for (const file of files) {
    if (isInternalCodeCosmicArtifact(file.path)) continue;
    hash.update(`|${file.path}:${file.size}:${Math.floor(file.mtimeMs)}`);
  }
  return hash.digest("hex").slice(0, 16);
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
