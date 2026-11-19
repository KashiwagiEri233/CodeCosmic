import type { AgentContextState, AgentPromptRequest, AgentResponse, AgentStreamEvent } from "@shared/agent";
import {
  APP_CHANNELS,
  type AppSettings,
  type CustomModelSpec,
  type DeleteProviderResult,
  type FetchProviderModelsRequest,
  type IpcEnvelope,
  type ModelCatalog,
  type PlatformInfo,
  type SaveProviderRequest,
  type SaveProviderResult,
  type SaveSettingsRequest,
  type ThemeId,
} from "@shared/app";
import type { AnalysisProgressEvent, ArchitectureSnapshot } from "@shared/graph";
import { IPC_CHANNELS } from "@shared/ipc";
import type {
  FileReadResult,
  FileTreeNode,
  FileWriteResult,
  GitStatusInfo,
  RecentWorkspaceEntry,
  SearchMatch,
  SearchQuery,
  WorkspaceInfo,
} from "@shared/workspace";

interface Bridge {
  invoke(channel: string, payload?: unknown): Promise<IpcEnvelope<unknown>>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  platform: string;
}

declare global {
  interface Window {
    codecosmic?: Bridge;
  }
}

export class AppError extends Error {
  readonly code?: string;
  readonly originalName: string;

  constructor(message: string, code?: string, originalName = "Error") {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.originalName = originalName;
  }
}

function bridge(): Bridge {
  const b = typeof window !== "undefined" ? window.codecosmic : undefined;
  if (!b) {
    throw new AppError("桌面服务不可用，请在 CodeCosmic 应用中打开。", "BRIDGE_UNAVAILABLE");
  }
  return b;
}

async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const envelope = await bridge().invoke(channel, payload);
  if (envelope.ok) return envelope.data as T;
  throw new AppError(envelope.error.message, envelope.error.code, envelope.error.name);
}

export const platform =
  typeof window !== "undefined" ? (window.codecosmic?.platform ?? "web") : "web";

export const api = {
  selectFolder: () => call<string | null>(APP_CHANNELS.SELECT_FOLDER),
  getSettings: () => call<AppSettings>(APP_CHANNELS.GET_SETTINGS),
  saveSettings: (req: SaveSettingsRequest) => call<AppSettings>(APP_CHANNELS.SAVE_SETTINGS, req),
  saveProvider: (req: SaveProviderRequest) => call<SaveProviderResult>(APP_CHANNELS.SAVE_PROVIDER, req),
  deleteProvider: (id: string) => call<DeleteProviderResult>(APP_CHANNELS.DELETE_PROVIDER, { id }),
  openConfigFile: () => call<boolean>(APP_CHANNELS.OPEN_CONFIG_FILE),
  setTheme: (theme: ThemeId) => call<ThemeId>(APP_CHANNELS.SET_THEME, { theme }),
  completeOnboarding: (completed = true) =>
    call<AppSettings>(APP_CHANNELS.COMPLETE_ONBOARDING, { completed }),
  listModels: () => call<ModelCatalog>(APP_CHANNELS.LIST_MODELS),
  fetchProviderModels: (req: FetchProviderModelsRequest) =>
    call<CustomModelSpec[]>(APP_CHANNELS.FETCH_PROVIDER_MODELS, req),
  revealInFolder: (workspaceId: string, path?: string) =>
    call<boolean>(APP_CHANNELS.REVEAL_IN_FOLDER, { workspaceId, path }),
  getPlatform: () => call<PlatformInfo>(APP_CHANNELS.GET_PLATFORM),

  openWorkspace: (rootPath: string) => call<WorkspaceInfo>(IPC_CHANNELS.WORKSPACE_OPEN, { rootPath }),
  getWorkspaceInfo: (workspaceId: string) =>
    call<WorkspaceInfo>(IPC_CHANNELS.WORKSPACE_GET_INFO, { workspaceId }),
  getFileTree: (workspaceId: string) =>
    call<FileTreeNode[]>(IPC_CHANNELS.WORKSPACE_FILE_TREE, { workspaceId }),
  readFile: (workspaceId: string, path: string) =>
    call<FileReadResult>(IPC_CHANNELS.WORKSPACE_READ_FILE, { workspaceId, path }),
  writeFile: (workspaceId: string, path: string, content: string) =>
    call<FileWriteResult>(IPC_CHANNELS.WORKSPACE_WRITE_FILE, { workspaceId, path, content }),
  search: (query: SearchQuery) => call<SearchMatch[]>(IPC_CHANNELS.WORKSPACE_SEARCH, query),
  getGitStatus: (workspaceId: string) =>
    call<GitStatusInfo>(IPC_CHANNELS.WORKSPACE_GIT_STATUS, { workspaceId }),
  listRecent: () => call<RecentWorkspaceEntry[]>(IPC_CHANNELS.WORKSPACE_RECENT),

  analyze: (req: {
    workspaceId: string;
    forceRefresh?: boolean;
    useLlm?: boolean;
    saveToProject?: boolean;
    provider?: string;
    modelId?: string;
  }) => call<ArchitectureSnapshot>(IPC_CHANNELS.ANALYZER_ANALYZE, req),
  getCachedSnapshot: (workspaceId: string) =>
    call<ArchitectureSnapshot | null>(IPC_CHANNELS.ANALYZER_GET_CACHED, { workspaceId }),
  saveSnapshotToProject: (workspaceId: string) =>
    call<ArchitectureSnapshot>(IPC_CHANNELS.ANALYZER_SAVE_TO_PROJECT, { workspaceId }),
  cancelAnalysis: (workspaceId: string) =>
    call<{ cancelled: boolean }>(IPC_CHANNELS.ANALYZER_CANCEL, { workspaceId }),

  setAgentContext: (ctx: AgentContextState) => call<{ ok: true }>(IPC_CHANNELS.AGENT_SET_CONTEXT, ctx),
  ask: (req: AgentPromptRequest) => call<AgentResponse>(IPC_CHANNELS.AGENT_ASK, req),
  abortAgent: (workspaceId: string) =>
    call<{ aborted: boolean }>(IPC_CHANNELS.AGENT_ABORT, { workspaceId }),
  resetAgent: (workspaceId: string) => call<{ ok: true }>(IPC_CHANNELS.AGENT_RESET_SESSION, { workspaceId }),
  getAgentHistory: (workspaceId: string) =>
    call<Array<{ role: string; text: string; timestamp?: number }>>(IPC_CHANNELS.AGENT_GET_HISTORY, {
      workspaceId,
    }),

  onAnalysisProgress: (listener: (event: AnalysisProgressEvent) => void) =>
    (typeof window !== "undefined"
      ? window.codecosmic?.on(IPC_CHANNELS.ANALYZER_PROGRESS_EVENT, (p) =>
          listener(p as AnalysisProgressEvent),
        )
      : undefined) ?? (() => undefined),
  onAgentEvent: (listener: (event: AgentStreamEvent) => void) =>
    (typeof window !== "undefined"
      ? window.codecosmic?.on(IPC_CHANNELS.AGENT_STREAM_EVENT, (p) =>
          listener(p as AgentStreamEvent),
        )
      : undefined) ?? (() => undefined),
};
