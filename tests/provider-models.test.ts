import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildProviderModelsRequest,
  fetchProviderModels,
} from "../src/main/app/provider-models.ts";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (v: string) => Buffer.from(v, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8"),
  },
}));

const { SettingsService } = await import("../src/main/app/settings-service.ts");
const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

describe("provider model discovery", () => {
  it("builds model-list requests with provider-specific URL and credentials", () => {
    const openai = buildProviderModelsRequest({
      baseUrl: "https://proxy.example.com/v1/",
      api: "openai-completions",
      apiKey: "openai-secret",
    });
    expect(new URL(openai.url).pathname).toBe("/v1/models");
    expect(new Headers(openai.init.headers).get("Authorization")).toBe("Bearer openai-secret");

    const responses = buildProviderModelsRequest({
      baseUrl: "https://proxy.example.com/v1/responses",
      api: "openai-responses",
    });
    expect(new URL(responses.url).pathname).toBe("/v1/models");

    const anthropic = buildProviderModelsRequest({
      baseUrl: "https://anthropic-proxy.example.com/api",
      api: "anthropic-messages",
      apiKey: "anthropic-secret",
    });
    expect(new URL(anthropic.url).pathname).toBe("/api/models");
    expect(new Headers(anthropic.init.headers).get("x-api-key")).toBe("anthropic-secret");
    expect(new Headers(anthropic.init.headers).get("anthropic-version")).toBe("2023-06-01");

    const gemini = buildProviderModelsRequest({
      baseUrl: "https://generativelanguage.example.com/v1beta",
      api: "google-generative-ai",
      apiKey: "gemini-secret",
    });
    expect(new URL(gemini.url).pathname).toBe("/v1beta/models");
    expect(new Headers(gemini.init.headers).get("x-goog-api-key")).toBe("gemini-secret");
    expect(new URL(gemini.url).searchParams.get("pageSize")).toBe("1000");
  });

  it("fetches, parses and deduplicates model IDs without persisting the credential", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          data: [
            { id: "model-a", name: "Model A" },
            { id: "model-a" },
            { id: "model-b" },
            { id: "   " },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchProviderModels({
      baseUrl: "https://proxy.example.com/v1",
      api: "openai-completions",
      apiKey: "request-only-secret",
    });
    expect(result).toEqual([{ id: "model-a", name: "Model A" }, { id: "model-b" }]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Authorization")).toBe(
      "Bearer request-only-secret",
    );
  });

  it("returns safe errors for invalid addresses, rejected credentials and malformed responses", async () => {
    expect(() =>
      buildProviderModelsRequest({
        baseUrl: "file:///tmp/models.json",
        api: "openai-completions",
      }),
    ).toThrow(/http:\/\/.*https:\/\//);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(
      fetchProviderModels({
        baseUrl: "https://proxy.example.com/v1",
        api: "openai-completions",
        apiKey: "bad-secret",
      }),
    ).rejects.toThrow(/API 密钥/);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("not json", { status: 200 })));
    await expect(
      fetchProviderModels({
        baseUrl: "https://proxy.example.com/v1",
        api: "openai-completions",
      }),
    ).rejects.toThrow(/JSON/);
  });

  it("uses a saved provider key only inside the main process and never writes the form key", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "codecosmic-models-test-"));
    tempDirs.push(dataDir);
    const runtime = await ModelRuntime.create({
      authPath: path.join(dataDir, "auth.json"),
      modelsPath: path.join(dataDir, "models.json"),
      refreshOnCreate: false,
    });
    const service = new SettingsService(dataDir, runtime);
    await service.load();
    const saved = await service.saveProvider({
      name: "Discovery",
      custom: true,
      api: "openai-completions",
      baseUrl: "https://proxy.example.com/v1",
      apiKey: "saved-provider-secret",
      models: [{ id: "model-a" }],
    });
    expect(service.getProviderApiKey(saved.provider.id)).toBe("saved-provider-secret");
    expect(service.getProviderApiKey(saved.provider.id, "new-form-secret")).toBe("new-form-secret");
    expect(service.getProviderApiKey(undefined)).toBeUndefined();

    const raw = await readFile(path.join(dataDir, "settings.json"), "utf8");
    expect(raw).not.toContain("new-form-secret");
    expect(raw).not.toContain("saved-provider-secret");
  });
});
