import {
  IPC_CHANNELS,
  type IpcEventMap,
  type IpcInvokeMap,
} from "../../shared/ipc.ts";
import type { CodeCosmicBackend } from "../backend.ts";

export interface IpcMainLike {
  handle: (
    channel: string,
    listener: (event: unknown, payload: any) => Promise<unknown> | unknown,
  ) => void;
  removeHandler?: (channel: string) => void;
}

export type IpcEventEmitter = <K extends keyof IpcEventMap>(
  channel: K,
  payload: IpcEventMap[K],
) => void;

/**
 * Registers all CodeCosmic backend IPC handlers on an Electron `ipcMain`-compatible
 * interface with payload validation and streaming event forwarding.
 */
export function registerIpcHandlers(
  ipcMain: IpcMainLike,
  backend: CodeCosmicBackend,
  emitEvent?: IpcEventEmitter,
): () => void {
  const registeredChannels: string[] = [];

  const handle = <K extends keyof IpcInvokeMap>(
    channel: K,
    fn: (req: IpcInvokeMap[K]["req"]) => Promise<IpcInvokeMap[K]["res"]> | IpcInvokeMap[K]["res"],
  ) => {
    registeredChannels.push(channel);
    ipcMain.handle(channel, async (_event, payload) => {
      return fn(payload as IpcInvokeMap[K]["req"]);
    });
  };

  handle(IPC_CHANNELS.WORKSPACE_OPEN, ({ rootPath }) =>
    backend.workspace.openWorkspace(rootPath),
  );
  handle(IPC_CHANNELS.WORKSPACE_GET_INFO, ({ workspaceId }) =>
    backend.workspace.getWorkspaceInfo(workspaceId),
  );
  handle(IPC_CHANNELS.WORKSPACE_FILE_TREE, ({ workspaceId, maxDepth }) =>
    backend.workspace.getFileTree(workspaceId, maxDepth),
  );
  handle(IPC_CHANNELS.WORKSPACE_READ_FILE, ({ workspaceId, path }) =>
    backend.workspace.readFile(workspaceId, path),
  );
  handle(IPC_CHANNELS.WORKSPACE_WRITE_FILE, ({ workspaceId, path, content }) =>
    backend.workspace.writeFile(workspaceId, path, content),
  );
  handle(IPC_CHANNELS.WORKSPACE_SEARCH, (query) =>
    backend.workspace.searchText(query),
  );
  handle(IPC_CHANNELS.WORKSPACE_GIT_STATUS, ({ workspaceId }) =>
    backend.workspace.getGitStatus(workspaceId),
  );
  handle(IPC_CHANNELS.WORKSPACE_RECENT, () =>
    backend.persistence.listRecentWorkspaces(),
  );

  handle(IPC_CHANNELS.ANALYZER_ANALYZE, (req) =>
    backend.analyzer.analyzeWorkspace({
      ...req,
      onProgress: emitEvent
        ? (progress) =>
            emitEvent(IPC_CHANNELS.ANALYZER_PROGRESS_EVENT, progress)
        : undefined,
    }),
  );
  handle(IPC_CHANNELS.ANALYZER_GET_CACHED, ({ workspaceId }) =>
    backend.analyzer.getCachedSnapshot(workspaceId),
  );
  handle(IPC_CHANNELS.ANALYZER_SAVE_TO_PROJECT, ({ workspaceId }) =>
    backend.analyzer.saveSnapshotToProject(workspaceId),
  );
  handle(IPC_CHANNELS.ANALYZER_CANCEL, ({ workspaceId }) => ({
    cancelled: backend.analyzer.cancelAnalysis(workspaceId),
  }));

  handle(IPC_CHANNELS.AGENT_SET_CONTEXT, (ctx) => {
    backend.agent.setContext(ctx);
    return { ok: true };
  });
  handle(IPC_CHANNELS.AGENT_ASK, (req) =>
    backend.agent.ask(
      req,
      emitEvent
        ? (event) => emitEvent(IPC_CHANNELS.AGENT_STREAM_EVENT, event)
        : undefined,
    ),
  );
  handle(IPC_CHANNELS.AGENT_ABORT, async ({ workspaceId }) => ({
    aborted: await backend.agent.abort(workspaceId),
  }));
  handle(IPC_CHANNELS.AGENT_RESET_SESSION, async ({ workspaceId }) => {
    await backend.agent.resetSession(workspaceId);
    return { ok: true };
  });
  handle(IPC_CHANNELS.AGENT_GET_HISTORY, ({ workspaceId }) =>
    backend.agent.getHistory(workspaceId),
  );

  return () => {
    for (const channel of registeredChannels) {
      ipcMain.removeHandler?.(channel);
    }
  };
}
