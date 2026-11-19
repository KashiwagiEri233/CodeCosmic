import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { safeStorage } from "electron";
import {
  type AppSettings,
  type CustomModelSpec,
  type CustomProviderApi,
  DEFAULT_THEME_ID,
  type DeleteProviderResult,
  isCustomProviderApi,
  isThemeId,
  type ModelCatalog,
  type ProviderOption,
  type SaveProviderRequest,
  type SaveProviderResult,
  type SaveSettingsRequest,
  type ThemeId,
} from "../../shared/app.ts";

type RegisterProviderConfig = Parameters<ModelRuntime["registerProvider"]>[1];
type RegisterModelConfig = NonNullable<RegisterProviderConfig["models"]>[number];
type BuiltinModel = ReturnType<ModelRuntime["getModels"]>[number];

interface StoredProviderConfig {
  id: string;
  name?: string;
  custom: boolean;
  api?: CustomProviderApi;
  baseUrl?: string;
  models?: CustomModelSpec[];
}

interface StoredSettings {
  provider: string | null;
  modelId: string | null;
  smartArchitecture: boolean;
  autoSaveArchitectureToProject: boolean;
  theme: ThemeId;
  onboardingCompleted: boolean;
  /** provider id -> encrypted (base64) or plain-prefixed API key */
  keys: Record<string, string>;
  /** provider id -> custom provider definition or built-in override */
  providers: Record<string, StoredProviderConfig>;
}

const DEFAULT_SETTINGS: StoredSettings = {
  provider: null,
  modelId: null,
  smartArchitecture: true,
  autoSaveArchitectureToProject: false,
  theme: DEFAULT_THEME_ID,
  onboardingCompleted: false,
  keys: {},
  providers: {},
};

const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

class SettingsValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SettingsValidationError";
    this.code = code;
  }
}

function normalizeBaseUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SettingsValidationError(
      "INVALID_PROVIDER_BASE_URL",
      "请输入有效的接口地址（例如 https://api.example.com/v1）。",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SettingsValidationError(
      "INVALID_PROVIDER_BASE_URL",
      "接口地址必须以 http:// 或 https:// 开头。",
    );
  }
  return trimmed.replace(/\/+$/, "");
}

function normalizeModelSpecs(specs?: CustomModelSpec[]): CustomModelSpec[] {
  if (!Array.isArray(specs)) return [];
  const seen = new Set<string>();
  const out: CustomModelSpec[] = [];
  for (const item of specs) {
    const id = item?.id?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = item.name?.trim();
    out.push({
      id,
      ...(name && name !== id ? { name } : {}),
      ...(item.reasoning ? { reasoning: true } : {}),
      ...(typeof item.contextWindow === "number" && item.contextWindow > 0
        ? { contextWindow: Math.round(item.contextWindow) }
        : {}),
      ...(typeof item.maxTokens === "number" && item.maxTokens > 0
        ? { maxTokens: Math.round(item.maxTokens) }
        : {}),
    });
  }
  return out;
}

function normalizeStoredProviders(raw: unknown): Record<string, StoredProviderConfig> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, StoredProviderConfig> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const rec = value as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : key;
    const custom = Boolean(rec.custom);
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined;
    const api = isCustomProviderApi(rec.api) ? rec.api : undefined;
    let baseUrl: string | undefined;
    try {
      baseUrl = normalizeBaseUrl(typeof rec.baseUrl === "string" ? rec.baseUrl : undefined);
    } catch {
      baseUrl = undefined;
    }
    const models = normalizeModelSpecs(
      Array.isArray(rec.models) ? (rec.models as CustomModelSpec[]) : undefined,
    );
    out[id] = {
      id,
      custom,
      ...(name ? { name } : {}),
      ...(api ? { api } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(models.length ? { models } : {}),
    };
  }
  return out;
}

function toRegisterModelConfig(
  spec: CustomModelSpec,
  api: CustomProviderApi | string,
  baseUrl: string,
): RegisterModelConfig {
  return {
    type: "chat",
    id: spec.id,
    name: spec.name ?? spec.id,
    api,
    baseUrl,
    reasoning: Boolean(spec.reasoning),
    input: ["text"],
    cost: DEFAULT_COST,
    contextWindow: spec.contextWindow ?? 128000,
    maxTokens: spec.maxTokens ?? 16384,
  };
}

function builtinToRegisterModel(model: BuiltinModel, baseUrl?: string): RegisterModelConfig {
  return {
    type: "chat",
    id: model.id,
    name: model.name || model.id,
    api: model.api,
    baseUrl: baseUrl ?? model.baseUrl,
    reasoning: model.reasoning,
    thinkingLevelMap: model.thinkingLevelMap,
    promptCache: model.promptCache,
    input: model.input.length ? [...model.input] : ["text"],
    inputLimits: model.inputLimits,
    cost: model.cost ?? DEFAULT_COST,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    samplingParams: model.samplingParams,
    samplingParamsByThinkingLevel: model.samplingParamsByThinkingLevel,
    compat: model.compat,
  };
}

/**
 * Persists user-facing app settings. API keys are encrypted with the OS keychain
 * (Electron safeStorage) when available and are never sent to the renderer.
 */
export class SettingsService {
  private settings: StoredSettings = { ...DEFAULT_SETTINGS, keys: {}, providers: {} };
  private readonly filePath: string;
  private readonly builtinIds = new Set<string>();
  private readonly builtinModels = new Map<string, readonly BuiltinModel[]>();
  private readonly builtinBaseUrls = new Map<string, string>();
  private persistQueue: Promise<void> = Promise.resolve();
  private persistSeq = 0;

  constructor(
    dataDir: string,
    private readonly runtime: ModelRuntime,
  ) {
    this.filePath = path.join(dataDir, "settings.json");
    for (const provider of this.runtime.getProviders()) {
      this.builtinIds.add(provider.id);
      const models = safeCall(() => this.runtime.getModels(provider.id), []);
      this.builtinModels.set(provider.id, [...models]);
      const baseUrl = provider.baseUrl ?? models[0]?.baseUrl;
      if (baseUrl) {
        this.builtinBaseUrls.set(provider.id, baseUrl);
      }
    }
  }

  async load(): Promise<void> {
    if (existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(await readFile(this.filePath, "utf8"));
        const keys = raw?.keys && typeof raw.keys === "object" ? { ...raw.keys } : {};
        const providers = normalizeStoredProviders(raw?.providers);
        const hasExistingModelSetup =
          Boolean(raw?.provider) ||
          Object.keys(keys).length > 0 ||
          Object.keys(providers).length > 0;
        const onboardingCompleted =
          typeof raw?.onboardingCompleted === "boolean"
            ? raw.onboardingCompleted
            : hasExistingModelSetup;
        this.settings = {
          ...DEFAULT_SETTINGS,
          ...raw,
          theme: isThemeId(raw?.theme) ? raw.theme : DEFAULT_THEME_ID,
          onboardingCompleted,
          keys,
          providers,
        };
      } catch {
        this.settings = { ...DEFAULT_SETTINGS, keys: {}, providers: {} };
      }
    }
    for (const id of Object.keys(this.settings.providers)) {
      try {
        this.applyProviderToRuntime(id);
      } catch {
        // Ignore malformed legacy provider entry so startup stays resilient.
      }
    }
    for (const [provider, stored] of Object.entries(this.settings.keys)) {
      const key = this.decrypt(stored);
      if (key) {
        await this.runtime.setRuntimeApiKey(provider, key).catch(() => undefined);
      }
    }
  }

  get(): AppSettings {
    const {
      provider,
      modelId,
      smartArchitecture,
      autoSaveArchitectureToProject,
      onboardingCompleted,
      keys,
    } = this.settings;
    return {
      provider,
      modelId,
      smartArchitecture,
      autoSaveArchitectureToProject: Boolean(autoSaveArchitectureToProject),
      hasApiKey: provider ? Boolean(keys[provider]) : false,
      theme: this.getTheme(),
      onboardingCompleted: Boolean(onboardingCompleted),
    };
  }

  getTheme(): ThemeId {
    return isThemeId(this.settings.theme) ? this.settings.theme : DEFAULT_THEME_ID;
  }

  async setTheme(theme: ThemeId): Promise<ThemeId> {
    if (this.settings.theme === theme) {
      return theme;
    }
    this.settings.theme = theme;
    await this.persist();
    return theme;
  }

  async setOnboardingCompleted(completed = true): Promise<AppSettings> {
    const next = Boolean(completed);
    if (this.settings.onboardingCompleted === next) {
      return this.get();
    }
    this.settings.onboardingCompleted = next;
    await this.persist();
    return this.get();
  }

  async ensurePersistedFile(): Promise<string> {
    if (!existsSync(this.filePath)) {
      await this.persist();
    }
    return this.filePath;
  }

  async save(request: SaveSettingsRequest): Promise<AppSettings> {
    this.settings.provider = request.provider || null;
    this.settings.modelId = request.modelId || null;
    this.settings.smartArchitecture = Boolean(request.smartArchitecture);
    if (request.autoSaveArchitectureToProject !== undefined) {
      this.settings.autoSaveArchitectureToProject = Boolean(request.autoSaveArchitectureToProject);
    }
    if (request.onboardingCompleted !== undefined) {
      this.settings.onboardingCompleted = Boolean(request.onboardingCompleted);
    }

    const provider = this.settings.provider;
    if (provider && request.apiKey !== undefined) {
      const key = request.apiKey.trim();
      if (key) {
        this.settings.keys[provider] = this.encrypt(key);
        await this.runtime.setRuntimeApiKey(provider, key);
      } else {
        delete this.settings.keys[provider];
        await this.runtime.removeRuntimeApiKey(provider).catch(() => undefined);
      }
    }

    await this.persist();
    return this.get();
  }

  async saveProvider(request: SaveProviderRequest): Promise<SaveProviderResult> {
    const requestedId = request.id?.trim() || undefined;
    const isBuiltin = Boolean(requestedId && this.builtinIds.has(requestedId));
    const existing = requestedId ? this.settings.providers[requestedId] : undefined;

    let id: string;
    let nextConfig: StoredProviderConfig | undefined;

    if (isBuiltin) {
      id = requestedId!;
      const baseUrl = request.baseUrl !== undefined ? normalizeBaseUrl(request.baseUrl) : existing?.baseUrl;
      const models =
        request.models !== undefined ? normalizeModelSpecs(request.models) : (existing?.models ?? []);
      if (baseUrl || models.length > 0) {
        nextConfig = {
          id,
          custom: false,
          ...(baseUrl ? { baseUrl } : {}),
          ...(models.length ? { models } : {}),
        };
      }
    } else {
      const name = (request.name ?? existing?.name)?.trim();
      if (!name) {
        throw new SettingsValidationError("MISSING_PROVIDER_NAME", "请输入提供商名称。");
      }
      const api = request.api ?? existing?.api ?? "openai-completions";
      if (!isCustomProviderApi(api)) {
        throw new SettingsValidationError("INVALID_PROVIDER_API", "请选择有效的接口协议。");
      }
      const baseUrl = normalizeBaseUrl(request.baseUrl ?? existing?.baseUrl);
      if (!baseUrl) {
        throw new SettingsValidationError(
          "INVALID_PROVIDER_BASE_URL",
          "请输入接口地址（Base URL）。",
        );
      }
      const models =
        request.models !== undefined ? normalizeModelSpecs(request.models) : (existing?.models ?? []);
      if (models.length === 0) {
        throw new SettingsValidationError("MISSING_PROVIDER_MODELS", "请至少添加一个模型 ID。");
      }
      id = requestedId ?? this.allocateCustomProviderId(name);
      if (this.builtinIds.has(id)) {
        throw new SettingsValidationError(
          "PROVIDER_ID_CONFLICT",
          `提供商标识 ${id} 与内置提供商冲突。`,
        );
      }
      nextConfig = {
        id,
        name,
        custom: true,
        api,
        baseUrl,
        models,
      };
    }

    const previousConfig = this.settings.providers[id];
    if (nextConfig) {
      this.settings.providers[id] = nextConfig;
    } else {
      delete this.settings.providers[id];
    }

    try {
      this.applyProviderToRuntime(id);
    } catch (error) {
      if (previousConfig) {
        this.settings.providers[id] = previousConfig;
      } else {
        delete this.settings.providers[id];
      }
      throw error;
    }

    if (request.apiKey !== undefined) {
      const key = request.apiKey.trim();
      if (key) {
        this.settings.keys[id] = this.encrypt(key);
        await this.runtime.setRuntimeApiKey(id, key);
      } else {
        delete this.settings.keys[id];
        await this.runtime.removeRuntimeApiKey(id).catch(() => undefined);
      }
    }

    const modelsAfter = safeCall(() => this.runtime.getModels(id), []);
    if (request.activateModelId) {
      const targetModel =
        modelsAfter.find((m) => m.id === request.activateModelId)?.id ?? modelsAfter[0]?.id ?? null;
      this.settings.provider = id;
      this.settings.modelId = targetModel;
    } else if (!this.settings.provider && this.isProviderConfigured(id) && modelsAfter.length > 0) {
      this.settings.provider = id;
      this.settings.modelId = modelsAfter[0]!.id;
    } else if (this.settings.provider === id) {
      const stillValid = modelsAfter.some((m) => m.id === this.settings.modelId);
      if (!stillValid) {
        this.settings.modelId = modelsAfter[0]?.id ?? null;
      }
    }

    await this.persist();
    const catalog = this.listModels();
    const providerOption = catalog.providers.find((p) => p.id === id);
    if (!providerOption) {
      throw new Error(`无法读取已保存的提供商：${id}`);
    }
    return {
      provider: providerOption,
      settings: this.get(),
      catalog,
    };
  }

  /** Resolve a form key first, otherwise use the existing provider's local credential. */
  getProviderApiKey(providerId: string | undefined, formKey?: string): string | undefined {
    const explicit = formKey?.trim();
    if (explicit) return explicit;
    const stored = providerId ? this.settings.keys[providerId] : undefined;
    return stored ? (this.decrypt(stored) ?? undefined) : undefined;
  }

  async deleteProvider(providerId: string): Promise<DeleteProviderResult> {
    const id = providerId.trim();
    if (!id) {
      throw new Error("缺少提供商标识。");
    }
    delete this.settings.providers[id];
    delete this.settings.keys[id];
    this.runtime.unregisterProvider(id);
    await this.runtime.removeRuntimeApiKey(id).catch(() => undefined);

    if (this.settings.provider === id) {
      const catalog = this.listModels();
      const next = catalog.models.find((m) => m.configured);
      this.settings.provider = next?.provider ?? null;
      this.settings.modelId = next?.id ?? null;
    }

    await this.persist();
    return {
      settings: this.get(),
      catalog: this.listModels(),
    };
  }

  listModels(): ModelCatalog {
    const providers = this.runtime.getProviders();
    const catalog: ModelCatalog = { providers: [], models: [] };
    for (const provider of providers) {
      const stored = this.settings.providers[provider.id];
      const hasSavedKey = Boolean(this.settings.keys[provider.id]);
      const runtimeAuth = safeCall(() => this.runtime.hasConfiguredAuth(provider.id), false);
      const configured = hasSavedKey || runtimeAuth;
      const custom = Boolean(stored?.custom);
      const saved = hasSavedKey || Boolean(stored);
      const authSource: ProviderOption["authSource"] = hasSavedKey
        ? "saved"
        : runtimeAuth
          ? "env"
          : undefined;
      const defaultBaseUrl = this.builtinBaseUrls.get(provider.id);
      const baseUrl = stored?.baseUrl ?? provider.baseUrl ?? defaultBaseUrl;
      const models = safeCall(() => this.runtime.getModels(provider.id), []);
      const inferredApi =
        stored?.api ??
        (isCustomProviderApi(models[0]?.api) ? models[0]!.api : undefined);

      catalog.providers.push({
        id: provider.id,
        name: provider.name,
        configured,
        custom,
        saved,
        hasSavedKey,
        ...(authSource ? { authSource } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(defaultBaseUrl ? { defaultBaseUrl } : {}),
        ...(inferredApi ? { api: inferredApi } : {}),
        ...(stored?.models?.length ? { customModels: stored.models } : {}),
      });

      for (const model of models) {
        catalog.models.push({
          provider: provider.id,
          providerName: provider.name,
          id: model.id,
          name: (model as { name?: string }).name || model.id,
          configured,
        });
      }
    }
    catalog.providers.sort((a, b) => a.name.localeCompare(b.name));
    return catalog;
  }

  private isProviderConfigured(providerId: string): boolean {
    return (
      Boolean(this.settings.keys[providerId]) ||
      safeCall(() => this.runtime.hasConfiguredAuth(providerId), false)
    );
  }

  private allocateCustomProviderId(name: string): string {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const base = `custom-${slug || "provider"}`;
    let candidate = base;
    let index = 2;
    while (this.builtinIds.has(candidate) || Boolean(this.settings.providers[candidate])) {
      candidate = `${base}-${index++}`;
    }
    return candidate;
  }

  private applyProviderToRuntime(id: string): void {
    const stored = this.settings.providers[id];
    if (this.builtinIds.has(id)) {
      if (!stored || (!stored.baseUrl && !stored.models?.length)) {
        this.runtime.unregisterProvider(id);
        return;
      }
      if (!stored.models?.length) {
        this.runtime.registerProvider(id, { baseUrl: stored.baseUrl });
        return;
      }
      const baseModels = this.builtinModels.get(id) ?? [];
      const merged: RegisterModelConfig[] = baseModels.map((m) =>
        builtinToRegisterModel(m, stored.baseUrl),
      );
      const existingIds = new Set(merged.map((m) => m.id));
      const fallbackApi = baseModels[0]?.api ?? "openai-completions";
      const fallbackBaseUrl = stored.baseUrl ?? this.builtinBaseUrls.get(id);
      if (!fallbackBaseUrl) {
        throw new Error(`提供商 ${id} 缺少接口地址，无法追加自定义模型。`);
      }
      for (const spec of stored.models) {
        if (!existingIds.has(spec.id)) {
          existingIds.add(spec.id);
          merged.push(toRegisterModelConfig(spec, fallbackApi, fallbackBaseUrl));
        }
      }
      this.runtime.registerProvider(id, {
        ...(stored.baseUrl ? { baseUrl: stored.baseUrl } : {}),
        models: merged,
      });
      return;
    }

    if (!stored?.custom) return;
    if (!stored.name || !stored.baseUrl || !stored.api || !stored.models?.length) {
      throw new Error(`自定义提供商 ${id} 配置不完整。`);
    }
    const baseUrl = stored.baseUrl;
    const api = stored.api;
    this.runtime.registerProvider(id, {
      name: stored.name,
      baseUrl,
      api,
      models: stored.models.map((spec) => toRegisterModelConfig(spec, api, baseUrl)),
    });
  }

  private encrypt(value: string): string {
    if (safeStorage.isEncryptionAvailable()) {
      return `enc:${safeStorage.encryptString(value).toString("base64")}`;
    }
    return `raw:${Buffer.from(value, "utf8").toString("base64")}`;
  }

  private decrypt(value: string): string | null {
    try {
      if (value.startsWith("enc:")) {
        if (!safeStorage.isEncryptionAvailable()) return null;
        return safeStorage.decryptString(Buffer.from(value.slice(4), "base64"));
      }
      if (value.startsWith("raw:")) {
        return Buffer.from(value.slice(4), "base64").toString("utf8");
      }
    } catch {
      return null;
    }
    return null;
  }

  private persist(): Promise<void> {
    const run = this.persistQueue.catch(() => undefined).then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const temp = `${this.filePath}.${process.pid}.${++this.persistSeq}.tmp`;
      const payload = JSON.stringify(this.settings, null, 2);
      await writeFile(temp, payload, "utf8");
      await rename(temp, this.filePath);
    });
    this.persistQueue = run;
    return run;
  }
}

function safeCall<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
