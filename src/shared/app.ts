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
  SET_THEME: "app:setTheme",
} as const;

export type ThemeId = "paper" | "cinnabar" | "slate" | "night";

export const DEFAULT_THEME_ID: ThemeId = "paper";

export interface ThemeChrome {
  bgApp: string;
  symbolColor: string;
  dark: boolean;
}

export const THEME_CHROME: Record<ThemeId, ThemeChrome> = {
  paper: { bgApp: "#ebe7de", symbolColor: "#55504a", dark: false },
  cinnabar: { bgApp: "#ebe7de", symbolColor: "#55504a", dark: false },
  slate: { bgApp: "#e5e8ea", symbolColor: "#4b5258", dark: false },
  night: { bgApp: "#171512", symbolColor: "#b8b0a0", dark: true },
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && Object.hasOwn(THEME_CHROME, value);
}

export interface SetThemeRequest {
  theme: ThemeId;
}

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
  /** Last active UI theme so window chrome matches on startup before renderer loads. */
  theme?: ThemeId;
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
