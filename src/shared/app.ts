/**
 * Desktop-shell level contracts (window, dialogs, user settings) shared between
 * the Electron main process, the preload bridge and the renderer.
 */

export const APP_CHANNELS = {
  SELECT_FOLDER: "app:selectFolder",
  GET_SETTINGS: "app:getSettings",
  SAVE_SETTINGS: "app:saveSettings",
  SAVE_PROVIDER: "app:saveProvider",
  DELETE_PROVIDER: "app:deleteProvider",
  OPEN_CONFIG_FILE: "app:openConfigFile",
  LIST_MODELS: "app:listModels",
  FETCH_PROVIDER_MODELS: "app:fetchProviderModels",
  REVEAL_IN_FOLDER: "app:revealInFolder",
  GET_PLATFORM: "app:getPlatform",
  SET_THEME: "app:setTheme",
  COMPLETE_ONBOARDING: "app:completeOnboarding",
} as const;

export type SettingsTab = "general" | "models" | "about";

export const CUSTOM_PROVIDER_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

export type CustomProviderApi = (typeof CUSTOM_PROVIDER_APIS)[number];

export function isCustomProviderApi(value: unknown): value is CustomProviderApi {
  return typeof value === "string" && (CUSTOM_PROVIDER_APIS as readonly string[]).includes(value);
}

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

export interface CustomModelSpec {
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export interface ProviderOption {
  id: string;
  name: string;
  configured: boolean;
  /** True when created by the user rather than built into the catalog. */
  custom?: boolean;
  /** True when the user saved a key, endpoint override, or custom models for this provider. */
  saved?: boolean;
  /** True when an encrypted API key is saved in local settings. */
  hasSavedKey?: boolean;
  /** Credential source when configured. */
  authSource?: "saved" | "env";
  /** Effective base URL (overridden or custom). */
  baseUrl?: string;
  /** Built-in default base URL (if known). */
  defaultBaseUrl?: string;
  /** Protocol used by custom providers. */
  api?: CustomProviderApi;
  /** User-configured models (full list for custom providers, or additional models for built-ins). */
  customModels?: CustomModelSpec[];
}

export interface FetchProviderModelsRequest {
  /** Existing provider whose saved key may be used. Omit when adding a new provider. */
  id?: string;
  /** Endpoint entered in the form, before the provider is saved. */
  baseUrl: string;
  /** Protocol determines which model-list endpoint and authentication style to use. */
  api: CustomProviderApi;
  /** Explicit form key takes precedence over the provider's saved key. */
  apiKey?: string;
}

export interface SaveProviderRequest {
  /** Existing provider ID (built-in or custom). Omit to create a new custom provider. */
  id?: string;
  /** Display name (required for custom providers). */
  name?: string;
  /** True when saving a user-defined custom provider. */
  custom?: boolean;
  /** API protocol for custom providers. */
  api?: CustomProviderApi;
  /** Custom endpoint URL (required for custom providers, optional override for built-ins). */
  baseUrl?: string;
  /** `undefined` preserves existing saved key; empty string clears it; non-empty replaces it. */
  apiKey?: string;
  /** Custom models (full list for custom providers, extra models for built-ins). */
  models?: CustomModelSpec[];
  /** Optional model ID to activate immediately after saving. */
  activateModelId?: string;
}

export interface DeleteProviderRequest {
  id: string;
}

export interface SaveProviderResult {
  provider: ProviderOption;
  settings: AppSettings;
  catalog: ModelCatalog;
}

export interface DeleteProviderResult {
  settings: AppSettings;
  catalog: ModelCatalog;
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
  /** Also persist architecture snapshots into `<workspace>/.codecosmic/architecture.json`. */
  autoSaveArchitectureToProject?: boolean;
  /** Last active UI theme so window chrome matches on startup before renderer loads. */
  theme?: ThemeId;
  /** Whether the first-run onboarding wizard has been completed or dismissed. */
  onboardingCompleted?: boolean;
}

export interface SaveSettingsRequest {
  provider: string | null;
  modelId: string | null;
  /** `undefined` keeps the stored key, empty string clears it. */
  apiKey?: string;
  smartArchitecture: boolean;
  autoSaveArchitectureToProject?: boolean;
  /** `undefined` preserves the stored onboarding completion state. */
  onboardingCompleted?: boolean;
}

export interface CompleteOnboardingRequest {
  completed?: boolean;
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
