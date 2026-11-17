/**
 * Desktop-shell level contracts (window, dialogs, user settings) shared between
 * the Electron main process, the preload bridge and the renderer.
 */

export const APP_CHANNELS = {
  SELECT_FOLDER: "app:selectFolder",
  GET_SETTINGS: "app:getSettings",
  SAVE_SETTINGS: "app:saveSettings",
  LIST_MODELS: "app:listModels",
  REVEAL_IN_FOLDER: "app:revealInFolder",
  GET_PLATFORM: "app:getPlatform",
} as const;

export interface ModelOption {
  provider: string;
  providerName: string;
  id: string;
  name: string;
  configured: boolean;
}

export interface ProviderOption {
  id: string;
  name: string;
  configured: boolean;
}

export interface ModelCatalog {
  providers: ProviderOption[];
  models: ModelOption[];
}

export interface AppSettings {
  provider: string | null;
  modelId: string | null;
  /** Whether an API key has been stored for the selected provider (the key itself never leaves the main process). */
  hasApiKey: boolean;
  /** Use the AI model to produce a more readable architecture diagram when available. */
  smartArchitecture: boolean;
}

export interface SaveSettingsRequest {
  provider: string | null;
  modelId: string | null;
  /** `undefined` keeps the stored key, empty string clears it. */
  apiKey?: string;
  smartArchitecture: boolean;
}

export interface IpcErrorPayload {
  name: string;
  code?: string;
  message: string;
}

export type IpcEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: IpcErrorPayload };

export interface PlatformInfo {
  platform: string;
  versions: Record<string, string>;
}
