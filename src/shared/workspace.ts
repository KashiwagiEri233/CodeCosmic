export interface WorkspaceInfo {
  workspaceId: string;
  name: string;
  rootPath: string;
  revision: string;
  openedAt: string;
  languages: string[];
  fileCount: number;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  extension?: string;
  children?: FileTreeNode[];
}

export interface FileReadResult {
  workspaceId: string;
  path: string;
  content: string;
  lineCount: number;
  size: number;
  revision: string;
}

export interface FileWriteResult {
  workspaceId: string;
  path: string;
  size: number;
  lineCount: number;
  revision: string;
  /** Signals that an existing cached graph may now be stale. */
  graphMarkedStale: boolean;
}

export interface SearchQuery {
  workspaceId: string;
  query: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  includeGlob?: string;
  maxResults?: number;
}

export interface SearchMatch {
  path: string;
  line: number;
  column: number;
  preview: string;
}

export interface GitStatusInfo {
  isGitRepo: boolean;
  branch?: string;
  headSha?: string;
  dirty: boolean;
  modifiedCount: number;
  untrackedCount: number;
  stagedCount: number;
}

export interface RecentWorkspaceEntry {
  workspaceId: string;
  name: string;
  rootPath: string;
  lastOpenedAt: string;
}
