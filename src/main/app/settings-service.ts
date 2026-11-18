import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { safeStorage } from "electron";
import {
  type AppSettings,
  DEFAULT_THEME_ID,
  isThemeId,
  type ModelCatalog,
  type SaveSettingsRequest,
  type ThemeId,
} from "../../shared/app.ts";

interface StoredSettings {
  provider: string | null;
  modelId: string | null;
  smartArchitecture: boolean;
  theme: ThemeId;
  /** provider id -> encrypted (base64) or plain-prefixed API key */
  keys: Record<string, string>;
}

const DEFAULT_SETTINGS: StoredSettings = {
  provider: null,
  modelId: null,
  smartArchitecture: true,
  theme: DEFAULT_THEME_ID,
  keys: {},
};

/**
 * Persists user-facing app settings. API keys are encrypted with the OS keychain
 * (Electron safeStorage) when available and are never sent to the renderer.
 */
export class SettingsService {
  private settings: StoredSettings = { ...DEFAULT_SETTINGS };
  private readonly filePath: string;
  private persistQueue: Promise<void> = Promise.resolve();
  private persistSeq = 0;

  constructor(
    dataDir: string,
    private readonly runtime: ModelRuntime,
  ) {
    this.filePath = path.join(dataDir, "settings.json");
  }

  async load(): Promise<void> {
    if (existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(await readFile(this.filePath, "utf8"));
        this.settings = {
          ...DEFAULT_SETTINGS,
          ...raw,
          theme: isThemeId(raw?.theme) ? raw.theme : DEFAULT_THEME_ID,
          keys: raw?.keys ?? {},
        };
      } catch {
        this.settings = { ...DEFAULT_SETTINGS };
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
    const { provider, modelId, smartArchitecture, keys } = this.settings;
    return {
      provider,
      modelId,
      smartArchitecture,
      hasApiKey: provider ? Boolean(keys[provider]) : false,
      theme: this.getTheme(),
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

  async save(request: SaveSettingsRequest): Promise<AppSettings> {
    this.settings.provider = request.provider || null;
    this.settings.modelId = request.modelId || null;
    this.settings.smartArchitecture = Boolean(request.smartArchitecture);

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

  listModels(): ModelCatalog {
    const providers = this.runtime.getProviders();
    const catalog: ModelCatalog = { providers: [], models: [] };
    for (const provider of providers) {
      const configured =
        Boolean(this.settings.keys[provider.id]) ||
        safeCall(() => this.runtime.hasConfiguredAuth(provider.id), false);
      catalog.providers.push({ id: provider.id, name: provider.name, configured });
      const models = safeCall(() => this.runtime.getModels(provider.id), []);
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
