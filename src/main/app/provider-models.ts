import type {
  CustomModelSpec,
  CustomProviderApi,
  FetchProviderModelsRequest,
} from "../../shared/app.ts";

const FETCH_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_FETCHED_MODELS = 300;

class ProviderModelsError extends Error {
  readonly code = "PROVIDER_MODELS_FETCH_FAILED";
}

/** Resolve common OpenAI base URL spellings without producing a duplicate `/v1`. */
function openAiModelsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, "");
  if (/\/(?:chat\/completions|completions|responses|models)$/i.test(path)) {
    url.pathname = `${path.replace(/\/(?:chat\/completions|completions|responses)$/i, "")}/models`;
  } else if (/\/v\d+[a-z0-9]*$/i.test(path)) {
    url.pathname = `${path}/models`;
  } else {
    url.pathname = `${path}/v1/models`;
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

function anthropicModelsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = `${path.replace(/\/(?:messages|models)$/i, "")}/models`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function geminiModelsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = `${path.replace(/\/models(?:\/)?$/i, "")}/models`;
  url.searchParams.set("pageSize", "1000");
  url.hash = "";
  return url.toString();
}

/** Testable request construction shared by all supported custom provider protocols. */
export function buildProviderModelsRequest(params: {
  baseUrl: string;
  api: CustomProviderApi;
  apiKey?: string;
}): { url: string; init: RequestInit } {
  const baseUrl = params.baseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ProviderModelsError("请输入有效的接口地址（例如 https://api.example.com/v1）。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ProviderModelsError("接口地址必须以 http:// 或 https:// 开头。");
  }
  if (parsed.username || parsed.password) {
    throw new ProviderModelsError("请在 API 密钥输入框中填写访问凭据，不要写入接口地址。");
  }

  const headers = new Headers({ Accept: "application/json" });
  if (params.apiKey) {
    switch (params.api) {
      case "openai-completions":
      case "openai-responses":
        headers.set("Authorization", `Bearer ${params.apiKey}`);
        break;
      case "anthropic-messages":
        headers.set("x-api-key", params.apiKey);
        headers.set("anthropic-version", "2023-06-01");
        break;
      case "google-generative-ai":
        headers.set("x-goog-api-key", params.apiKey);
        break;
    }
  }

  let url: string;
  switch (params.api) {
    case "anthropic-messages":
      url = anthropicModelsUrl(parsed.toString());
      break;
    case "google-generative-ai":
      url = geminiModelsUrl(parsed.toString());
      break;
    default:
      url = openAiModelsUrl(parsed.toString());
      break;
  }
  return { url, init: { method: "GET", headers, redirect: "error" } };
}

function parseModelList(raw: unknown): CustomModelSpec[] {
  if (!raw || typeof raw !== "object") {
    throw new ProviderModelsError("服务返回的内容不是有效的模型列表。");
  }
  const record = raw as { data?: unknown; models?: unknown };
  const entries = Array.isArray(raw)
    ? raw
    : Array.isArray(record.data)
      ? record.data
      : Array.isArray(record.models)
        ? record.models
        : null;
  if (!entries) {
    throw new ProviderModelsError("未在响应中找到模型列表，请检查接口协议和地址。");
  }

  const seen = new Set<string>();
  const result: CustomModelSpec[] = [];
  for (const entry of entries) {
    const id =
      typeof entry === "string"
        ? entry.trim()
        : entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
          ? (entry as { id: string }).id.trim()
          : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name =
      entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string"
        ? (entry as { name: string }).name.trim()
        : "";
    result.push({ id, ...(name && name !== id ? { name } : {}) });
    if (result.length >= MAX_FETCHED_MODELS) break;
  }
  return result;
}

/** Fetches only model metadata; credentials remain inside the main process. */
export async function fetchProviderModels(
  params: FetchProviderModelsRequest & { apiKey?: string },
): Promise<CustomModelSpec[]> {
  const request = buildProviderModelsRequest(params);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(request.url, { ...request.init, signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ProviderModelsError("获取模型列表超时，请检查网络或接口地址后重试。");
      }
      throw new ProviderModelsError(
        `无法连接模型服务：${error instanceof Error ? error.message : "网络连接失败"}`,
      );
    }
    if (!response.ok) {
      throw new ProviderModelsError(
        response.status === 401 || response.status === 403
          ? `模型服务拒绝了访问（HTTP ${response.status}），请检查 API 密钥。`
          : `模型服务返回 HTTP ${response.status}，请检查接口地址、协议和密钥。`,
      );
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new ProviderModelsError("模型列表响应过大，已停止读取。");
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ProviderModelsError("模型服务未返回有效的 JSON 数据。");
    }
    const models = parseModelList(raw);
    if (models.length === 0) {
      throw new ProviderModelsError("该服务暂未返回可用模型，可继续手动添加模型 ID。");
    }
    return models;
  } finally {
    clearTimeout(timeout);
  }
}
