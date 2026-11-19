import type { CustomModelSpec, CustomProviderApi, ProviderOption } from "@shared/app";

export const FEATURED_BUILTIN_ORDER = ["deepseek", "openai", "anthropic", "google"] as const;

export const API_LABELS: Record<CustomProviderApi, string> = {
  "openai-completions": "OpenAI 兼容（Chat Completions）",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic 兼容（Messages）",
  "google-generative-ai": "Google Gemini",
};

export function parseModelDraft(raw: string): CustomModelSpec[] {
  const tokens = raw
    .split(/[\n,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: CustomModelSpec[] = [];
  for (const id of tokens) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id });
  }
  return out;
}

export function mergeSpecs(
  existing: CustomModelSpec[],
  incoming: CustomModelSpec[],
): CustomModelSpec[] {
  const seen = new Set(existing.map((m) => m.id));
  const next = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      next.push(item);
    }
  }
  return next;
}

export function inferProviderApi(provider?: Pick<ProviderOption, "id" | "api">): CustomProviderApi {
  if (provider?.api) return provider.api;
  const id = provider?.id.toLowerCase() ?? "";
  if (id.includes("anthropic") || id.includes("minimax")) return "anthropic-messages";
  if (id === "google" || id.startsWith("google-")) return "google-generative-ai";
  if (id === "openai") return "openai-responses";
  return "openai-completions";
}
