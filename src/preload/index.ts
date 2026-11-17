import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { APP_CHANNELS, type IpcEnvelope } from "../shared/app.ts";
import { IPC_CHANNELS } from "../shared/ipc.ts";

const EVENT_CHANNELS = new Set<string>([
  IPC_CHANNELS.ANALYZER_PROGRESS_EVENT,
  IPC_CHANNELS.AGENT_STREAM_EVENT,
]);

const INVOKE_CHANNELS = new Set<string>(
  [...Object.values(IPC_CHANNELS), ...Object.values(APP_CHANNELS)].filter(
    (channel) => !EVENT_CHANNELS.has(channel),
  ),
);

const api = {
  invoke(channel: string, payload?: unknown): Promise<IpcEnvelope<unknown>> {
    if (!INVOKE_CHANNELS.has(channel)) {
      return Promise.resolve({
        ok: false,
        error: { name: "Error", code: "CHANNEL_NOT_ALLOWED", message: `Channel not allowed: ${channel}` },
      });
    }
    return ipcRenderer.invoke(channel, payload ?? {});
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!EVENT_CHANNELS.has(channel)) {
      return () => undefined;
    }
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  platform: process.platform,
};

contextBridge.exposeInMainWorld("codecosmic", api);

export type CodeCosmicBridge = typeof api;
