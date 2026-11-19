import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (v: string) => Buffer.from(v, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8"),
  },
}));

const { SettingsService } = await import("../src/main/app/settings-service.ts");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "codecosmic-settings-test-"));
  tempDirs.push(dir);
  return dir;
}

async function createRuntime(dataDir: string): Promise<ModelRuntime> {
  return ModelRuntime.create({
    authPath: path.join(dataDir, "auth.json"),
    modelsPath: path.join(dataDir, "models.json"),
    refreshOnCreate: false,
  });
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("SettingsService multi-provider management", () => {
  it("saves multiple built-in and custom providers and reloads them into a fresh ModelRuntime", async () => {
    const dataDir = await makeTempDir();
    const runtime1 = await createRuntime(dataDir);
    const service1 = new SettingsService(dataDir, runtime1);
    await service1.load();

    // 1. Configure first built-in provider (DeepSeek)
    const dsResult = await service1.saveProvider({
      id: "deepseek",
      apiKey: "sk-deepseek-secret",
    });
    expect(dsResult.provider.configured).toBe(true);
    expect(dsResult.provider.hasSavedKey).toBe(true);
    expect(dsResult.settings.provider).toBe("deepseek");
    expect(dsResult.settings.modelId).toBeTruthy();

    // 2. Configure second built-in provider (OpenAI) with custom baseUrl and extra model
    const openaiResult = await service1.saveProvider({
      id: "openai",
      apiKey: "sk-openai-secret",
      baseUrl: "https://openai-proxy.example.com/v1/",
      models: [{ id: "gpt-4o-custom-test" }],
    });
    expect(openaiResult.provider.configured).toBe(true);
    expect(openaiResult.provider.baseUrl).toBe("https://openai-proxy.example.com/v1");
    expect(
      openaiResult.catalog.models.some(
        (m) => m.provider === "openai" && m.id === "gpt-4o-custom-test",
      ),
    ).toBe(true);
    // Original built-in models for OpenAI must still be present
    expect(
      openaiResult.catalog.models.some((m) => m.provider === "openai" && m.id !== "gpt-4o-custom-test"),
    ).toBe(true);

    // 3. Add a custom provider (e.g. 7YunLuo) and activate one of its models
    const customResult = await service1.saveProvider({
      name: "7YunLuo",
      custom: true,
      api: "openai-completions",
      baseUrl: "https://api.7yunluo.example/v1",
      apiKey: "sk-7yunluo-secret",
      models: [{ id: "deepseek-v3" }, { id: "claude-sonnet-4" }],
      activateModelId: "claude-sonnet-4",
    });
    const customId = customResult.provider.id;
    expect(customResult.provider.custom).toBe(true);
    expect(customResult.provider.configured).toBe(true);
    expect(customResult.settings.provider).toBe(customId);
    expect(customResult.settings.modelId).toBe("claude-sonnet-4");

    // Raw settings.json must not contain plaintext API keys
    const rawSettings = await readFile(path.join(dataDir, "settings.json"), "utf8");
    expect(rawSettings).not.toContain("sk-deepseek-secret");
    expect(rawSettings).not.toContain("sk-openai-secret");
    expect(rawSettings).not.toContain("sk-7yunluo-secret");

    // 4. Reload in a brand new runtime + settings service
    const runtime2 = await createRuntime(dataDir);
    const service2 = new SettingsService(dataDir, runtime2);
    await service2.load();

    const reloadedCatalog = service2.listModels();
    expect(reloadedCatalog.providers.find((p) => p.id === "deepseek")?.configured).toBe(true);
    expect(reloadedCatalog.providers.find((p) => p.id === "openai")?.configured).toBe(true);
    const reloadedCustom = reloadedCatalog.providers.find((p) => p.id === customId);
    expect(reloadedCustom).toMatchObject({
      id: customId,
      name: "7YunLuo",
      custom: true,
      configured: true,
      hasSavedKey: true,
      api: "openai-completions",
      baseUrl: "https://api.7yunluo.example/v1",
    });
    expect(runtime2.getModel(customId, "claude-sonnet-4")?.baseUrl).toBe(
      "https://api.7yunluo.example/v1",
    );
    expect((await runtime2.getAuth(customId))?.auth.apiKey).toBe("sk-7yunluo-secret");

    // 5. Updating custom provider without passing apiKey keeps the stored key
    const updatedCustom = await service2.saveProvider({
      id: customId,
      name: "7YunLuo Pro",
      custom: true,
      api: "anthropic-messages",
      baseUrl: "https://api2.7yunluo.example/v1",
      models: [{ id: "claude-sonnet-4" }, { id: "claude-opus-4" }],
    });
    expect(updatedCustom.provider.name).toBe("7YunLuo Pro");
    expect(updatedCustom.provider.hasSavedKey).toBe(true);
    expect((await runtime2.getAuth(customId))?.auth.apiKey).toBe("sk-7yunluo-secret");

    // 6. Deleting the active custom provider unregisters it and falls back active model
    const afterDelete = await service2.deleteProvider(customId);
    expect(afterDelete.catalog.providers.some((p) => p.id === customId)).toBe(false);
    expect(runtime2.getProvider(customId)).toBeUndefined();
    expect(afterDelete.settings.provider).toBeTruthy();
    expect(afterDelete.settings.provider).not.toBe(customId);
  });

  it("validates custom provider required fields and URL protocol", async () => {
    const dataDir = await makeTempDir();
    const runtime = await createRuntime(dataDir);
    const service = new SettingsService(dataDir, runtime);
    await service.load();

    await expect(
      service.saveProvider({
        name: "BadURL",
        custom: true,
        api: "openai-completions",
        baseUrl: "ftp://invalid.example.com",
        models: [{ id: "model-1" }],
      }),
    ).rejects.toThrow();

    await expect(
      service.saveProvider({
        name: "NoModels",
        custom: true,
        api: "openai-completions",
        baseUrl: "https://api.example.com/v1",
        models: [],
      }),
    ).rejects.toThrow();
  });

  it("tracks onboarding completion, migrates legacy settings safely, and exposes built-in API protocols", async () => {
    // 1. Fresh install starts with onboardingCompleted = false
    const freshDir = await makeTempDir();
    const freshRuntime = await createRuntime(freshDir);
    const freshService = new SettingsService(freshDir, freshRuntime);
    await freshService.load();
    expect(freshService.get().onboardingCompleted).toBe(false);

    const catalog = freshService.listModels();
    expect(catalog.providers.find((p) => p.id === "anthropic")?.api).toBe("anthropic-messages");
    expect(catalog.providers.find((p) => p.id === "google")?.api).toBe("google-generative-ai");

    // 2. Completing onboarding persists across reload and survives subsequent save() calls
    const completed = await freshService.setOnboardingCompleted(true);
    expect(completed.onboardingCompleted).toBe(true);

    const afterSave = await freshService.save({
      provider: null,
      modelId: null,
      smartArchitecture: true,
    });
    expect(afterSave.onboardingCompleted).toBe(true);

    const reloadedService = new SettingsService(freshDir, await createRuntime(freshDir));
    await reloadedService.load();
    expect(reloadedService.get().onboardingCompleted).toBe(true);

    // 3. Legacy settings.json with an existing provider/key infers onboardingCompleted = true
    const legacyConfiguredDir = await makeTempDir();
    await writeFile(
      path.join(legacyConfiguredDir, "settings.json"),
      JSON.stringify({
        provider: "deepseek",
        modelId: "deepseek-chat",
        smartArchitecture: true,
        keys: { deepseek: `raw:${Buffer.from("sk-legacy").toString("base64")}` },
        providers: {},
      }),
      "utf8",
    );
    const legacyConfigured = new SettingsService(
      legacyConfiguredDir,
      await createRuntime(legacyConfiguredDir),
    );
    await legacyConfigured.load();
    expect(legacyConfigured.get().onboardingCompleted).toBe(true);

    // 4. Legacy settings.json without any model configuration still guides the user
    const legacyEmptyDir = await makeTempDir();
    await writeFile(
      path.join(legacyEmptyDir, "settings.json"),
      JSON.stringify({
        provider: null,
        modelId: null,
        smartArchitecture: true,
        keys: {},
        providers: {},
      }),
      "utf8",
    );
    const legacyEmpty = new SettingsService(legacyEmptyDir, await createRuntime(legacyEmptyDir));
    await legacyEmpty.load();
    expect(legacyEmpty.get().onboardingCompleted).toBe(false);
  });
});
