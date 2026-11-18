import type {
  AgentContextState,
  AgentPromptRequest,
  AgentResponse,
  AgentStreamEvent,
} from "./agent.ts";
import type {
  AnalysisProgressEvent,
  AnalyzeWorkspaceOptions,
  ArchitectureSnapshot,
} from "./graph.ts";
import type {
  FileReadResult,
  FileTreeNode,
  FileWriteResult,
  GitStatusInfo,
  RecentWorkspaceEntry,
  SearchMatch,
  SearchQuery,
  WorkspaceInfo,
} from "./workspace.ts";

export const IPC_CHANNELS = {
  WORKSPACE_OPEN: "workspace:open",
  WORKSPACE_GET_INFO: "workspace:getInfo",
  WORKSPACE_FILE_TREE: "workspace:getFileTree",
  WORKSPACE_READ_FILE: "workspace:readFile",
  WORKSPACE_WRITE_FILE: "workspace:writeFile",
  WORKSPACE_SEARCH: "workspace:search",
  WORKSPACE_GIT_STATUS: "workspace:getGitStatus",
  WORKSPACE_RECENT: "workspace:listRecent",

  ANALYZER_ANALYZE: "analyzer:analyze",
  ANALYZER_GET_CACHED: "analyzer:getCached",
  ANALYZER_SAVE_TO_PROJECT: "analyzer:saveToProject",
  ANALYZER_CANCEL: "analyzer:cancel",
  ANALYZER_PROGRESS_EVENT: "analyzer:progress",

  AGENT_SET_CONTEXT: "agent:setContext",
  AGENT_ASK: "agent:ask",
  AGENT_ABORT: "agent:abort",
  AGENT_RESET_SESSION: "agent:resetSession",
  AGENT_GET_HISTORY: "agent:getHistory",
  AGENT_STREAM_EVENT: "agent:event",
} as const;

export interface IpcInvokeMap {
  [IPC_CHANNELS.WORKSPACE_OPEN]: {
    req: { rootPath: string };
    res: WorkspaceInfo;
  };
  [IPC_CHANNELS.WORKSPACE_GET_INFO]: {
    req: { workspaceId: string };
    res: WorkspaceInfo;
  };
  [IPC_CHANNELS.WORKSPACE_FILE_TREE]: {
    req: { workspaceId: string; maxDepth?: number };
    res: FileTreeNode[];
  };
  [IPC_CHANNELS.WORKSPACE_READ_FILE]: {
    req: { workspaceId: string; path: string };
    res: FileReadResult;
  };
  [IPC_CHANNELS.WORKSPACE_WRITE_FILE]: {
    req: { workspaceId: string; path: string; content: string };
    res: FileWriteResult;
  };
  [IPC_CHANNELS.WORKSPACE_SEARCH]: {
    req: SearchQuery;
    res: SearchMatch[];
  };
  [IPC_CHANNELS.WORKSPACE_GIT_STATUS]: {
    req: { workspaceId: string };
    res: GitStatusInfo;
  };
  [IPC_CHANNELS.WORKSPACE_RECENT]: {
    req: Record<string, never>;
    res: RecentWorkspaceEntry[];
  };
  [IPC_CHANNELS.ANALYZER_ANALYZE]: {
    req: Omit<AnalyzeWorkspaceOptions, "signal" | "onProgress">;
    res: ArchitectureSnapshot;
  };
  [IPC_CHANNELS.ANALYZER_GET_CACHED]: {
    req: { workspaceId: string };
    res: ArchitectureSnapshot | null;
  };
  [IPC_CHANNELS.ANALYZER_SAVE_TO_PROJECT]: {
    req: { workspaceId: string };
    res: ArchitectureSnapshot;
  };
  [IPC_CHANNELS.ANALYZER_CANCEL]: {
    req: { workspaceId: string };
    res: { cancelled: boolean };
  };
  [IPC_CHANNELS.AGENT_SET_CONTEXT]: {
    req: AgentContextState;
    res: { ok: true };
  };
  [IPC_CHANNELS.AGENT_ASK]: {
    req: AgentPromptRequest;
    res: AgentResponse;
  };
  [IPC_CHANNELS.AGENT_ABORT]: {
    req: { workspaceId: string };
    res: { aborted: boolean };
  };
  [IPC_CHANNELS.AGENT_RESET_SESSION]: {
    req: { workspaceId: string };
    res: { ok: true };
  };
  [IPC_CHANNELS.AGENT_GET_HISTORY]: {
    req: { workspaceId: string };
    res: Array<{ role: string; text: string; timestamp?: number }>;
  };
}

export interface IpcEventMap {
  [IPC_CHANNELS.ANALYZER_PROGRESS_EVENT]: AnalysisProgressEvent;
  [IPC_CHANNELS.AGENT_STREAM_EVENT]: AgentStreamEvent;
}
