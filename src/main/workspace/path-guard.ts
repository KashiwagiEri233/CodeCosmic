import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export class WorkspaceSecurityError extends Error {
  readonly code = "WORKSPACE_PATH_OUT_OF_BOUNDS";
  readonly requestedPath: string;

  constructor(message: string, requestedPath: string) {
    super(message);
    this.name = "WorkspaceSecurityError";
    this.requestedPath = requestedPath;
  }
}

export interface SecurityLogger {
  warn: (event: Record<string, unknown>) => void;
}

const defaultLogger: SecurityLogger = {
  warn(event) {
    console.warn(JSON.stringify(event));
  },
};

function isPathInside(rootReal: string, candidateReal: string): boolean {
  const normalizedRoot =
    process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const normalizedCandidate =
    process.platform === "win32" ? candidateReal.toLowerCase() : candidateReal;

  if (normalizedCandidate === normalizedRoot) {
    return true;
  }
  const withSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedCandidate.startsWith(withSep);
}

/** Convert an OS path inside the workspace into a normalized POSIX relative path. */
export function toPosixRelativePath(workspaceRootReal: string, absolutePath: string): string {
  const relative = path.relative(workspaceRootReal, absolutePath);
  return relative.split(path.sep).join("/");
}

/**
 * Resolves `targetPath` against `workspaceRoot` and guarantees the resolved target
 * (including any symlink ancestor) stays strictly inside `workspaceRoot`.
 */
export async function assertInsideWorkspace(
  workspaceRoot: string,
  targetPath: string,
  options: { allowRoot?: boolean; logger?: SecurityLogger } = {},
): Promise<{ absolutePath: string; relativePath: string; workspaceRootReal: string }> {
  const logger = options.logger ?? defaultLogger;

  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new WorkspaceSecurityError("Path must be a non-empty string.", String(targetPath));
  }
  if (targetPath.includes("\0")) {
    logger.warn({
      event: "workspace.security.null_byte_rejected",
      requestedPath: targetPath,
    });
    throw new WorkspaceSecurityError("Path contains invalid NUL byte.", targetPath);
  }

  const workspaceRootReal = await realpath(workspaceRoot);
  const cleaned = targetPath.trim().replace(/^@/, "");
  const resolvedCandidate = path.isAbsolute(cleaned)
    ? path.resolve(cleaned)
    : path.resolve(workspaceRootReal, cleaned);

  // First lexical containment check before touching filesystem
  if (!isPathInside(workspaceRootReal, resolvedCandidate)) {
    logger.warn({
      event: "workspace.security.outside_path_rejected",
      workspaceRoot: workspaceRootReal,
      requestedPath: targetPath,
      resolvedCandidate,
    });
    throw new WorkspaceSecurityError(
      `Access denied: path "${targetPath}" is outside the workspace.`,
      targetPath,
    );
  }

  // Resolve realpath of existing target or nearest existing parent (for new file creation)
  let current = resolvedCandidate;
  while (true) {
    try {
      await lstat(current);
      const currentReal = await realpath(current);
      if (!isPathInside(workspaceRootReal, currentReal)) {
        logger.warn({
          event: "workspace.security.symlink_escape_rejected",
          workspaceRoot: workspaceRootReal,
          requestedPath: targetPath,
          resolvedReal: currentReal,
        });
        throw new WorkspaceSecurityError(
          `Access denied: symlink target for "${targetPath}" escapes the workspace.`,
          targetPath,
        );
      }
      break;
    } catch (error) {
      if (error instanceof WorkspaceSecurityError) throw error;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  const relativePath = toPosixRelativePath(workspaceRootReal, resolvedCandidate);
  if (!options.allowRoot && (relativePath === "" || relativePath === ".")) {
    throw new WorkspaceSecurityError("Target must refer to a path inside the workspace.", targetPath);
  }

  return {
    absolutePath: resolvedCandidate,
    relativePath,
    workspaceRootReal,
  };
}
