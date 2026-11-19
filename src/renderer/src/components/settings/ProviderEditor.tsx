import {
  CUSTOM_PROVIDER_APIS,
  type CustomModelSpec,
  type CustomProviderApi,
  type ModelOption,
  type ProviderOption,
  type SaveProviderResult,
} from "@shared/app";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { toFriendlyError } from "../../lib/errors";
import { UI_ICON_PROPS } from "../../lib/icons";
import { useApp } from "../../store/app";

const API_LABELS: Record<CustomProviderApi, string> = {
  "openai-completions": "OpenAI 兼容（Chat Completions）",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic 兼容（Messages）",
  "google-generative-ai": "Google Gemini",
};

function parseModelDraft(raw: string): CustomModelSpec[] {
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

function mergeSpecs(existing: CustomModelSpec[], incoming: CustomModelSpec[]): CustomModelSpec[] {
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

export interface ProviderEditorProps {
  mode: "add" | "edit";
  initialProviderId?: string;
  providers: ProviderOption[];
  models: ModelOption[];
  activeProvider: string | null;
  activeModelId: string | null;
  onBack: () => void;
  onSaved: (result: SaveProviderResult) => void;
}

export function ProviderEditor({
  mode,
  initialProviderId,
  providers,
  models,
  activeProvider,
  activeModelId,
  onBack,
  onSaved,
}: ProviderEditorProps) {
  const pushToast = useApp((s) => s.pushToast);

  const builtinProviders = useMemo(
    () =>
      providers
        .filter((p) => !p.custom)
        .sort((a, b) => Number(a.saved || a.configured) - Number(b.saved || b.configured) || a.name.localeCompare(b.name)),
    [providers],
  );

  const initialTarget = useMemo(
    () => (initialProviderId ? providers.find((p) => p.id === initialProviderId) : undefined),
    [initialProviderId, providers],
  );

  const [kind, setKind] = useState<"custom" | "builtin">(
    mode === "edit" ? (initialTarget?.custom ? "custom" : "builtin") : "custom",
  );
  const [selectedBuiltinId, setSelectedBuiltinId] = useState<string>(
    initialTarget && !initialTarget.custom
      ? initialTarget.id
      : (builtinProviders[0]?.id ?? ""),
  );

  const editingProvider =
    mode === "edit"
      ? initialTarget
      : kind === "builtin"
        ? providers.find((p) => p.id === selectedBuiltinId)
        : undefined;

  const isCustom = kind === "custom";
  const editingId = mode === "edit" ? initialTarget?.id : kind === "builtin" ? selectedBuiltinId : undefined;

  const [name, setName] = useState(initialTarget?.custom ? initialTarget.name : "");
  const [apiProtocol, setApiProtocol] = useState<CustomProviderApi>(
    initialTarget?.api ?? "openai-completions",
  );
  const [baseUrl, setBaseUrl] = useState(() => {
    if (!initialTarget) return "";
    if (initialTarget.custom) return initialTarget.baseUrl ?? "";
    return initialTarget.baseUrl && initialTarget.baseUrl !== initialTarget.defaultBaseUrl
      ? initialTarget.baseUrl
      : "";
  });
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [customModels, setCustomModels] = useState<CustomModelSpec[]>(
    initialTarget?.customModels ?? [],
  );
  const [modelDraft, setModelDraft] = useState("");
  const [activateAfterSave, setActivateAfterSave] = useState(
    !activeProvider || (Boolean(editingId) && activeProvider === editingId),
  );
  const [activateModelId, setActivateModelId] = useState(() => {
    if (editingId && activeProvider === editingId && activeModelId) return activeModelId;
    return "";
  });
  const [saving, setSaving] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchSuccess, setFetchSuccess] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<CustomModelSpec[]>([]);
  const fetchedModelIds = useMemo(
    () => new Set([...customModels, ...parseModelDraft(modelDraft)].map((model) => model.id)),
    [customModels, modelDraft],
  );
  const fetchRequestSeq = useRef(0);

  // Never show a model list returned for a previously selected provider.
  useEffect(() => {
    fetchRequestSeq.current += 1;
    setFetchingModels(false);
    setFetchError(null);
    setFetchSuccess(null);
    setFetchedModels([]);
  }, [editingId, isCustom]);

  const handleSelectBuiltin = (nextId: string) => {
    setSelectedBuiltinId(nextId);
    const target = providers.find((p) => p.id === nextId);
    setBaseUrl(
      target?.baseUrl && target.baseUrl !== target.defaultBaseUrl ? target.baseUrl : "",
    );
    setCustomModels(target?.customModels ?? []);
    setApiKey("");
    setClearKey(false);
    setModelDraft("");
    setActivateModelId("");
  };

  const handleAddDraftModels = () => {
    const parsed = parseModelDraft(modelDraft);
    if (parsed.length === 0) return;
    setCustomModels((prev) => mergeSpecs(prev, parsed));
    setModelDraft("");
  };

  const handleFetchModels = async () => {
    const endpoint = baseUrl.trim() || editingProvider?.defaultBaseUrl?.trim() || "";
    if (!endpoint) {
      setFetchError("请先填写接口地址（Base URL）。");
      setFetchSuccess(null);
      return;
    }
    const requestId = ++fetchRequestSeq.current;
    setFetchingModels(true);
    setFetchError(null);
    setFetchSuccess(null);
    setFetchedModels([]);
    try {
      const discovered = await api.fetchProviderModels({
        ...(editingId ? { id: editingId } : {}),
        baseUrl: endpoint,
        api: isCustom ? apiProtocol : editingProvider?.api ?? "openai-completions",
        ...(clearKey ? {} : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (requestId !== fetchRequestSeq.current) return;
      setFetchedModels(discovered);
      setFetchSuccess(`已获取 ${discovered.length} 个模型。`);
    } catch (error) {
      if (requestId !== fetchRequestSeq.current) return;
      const fe = toFriendlyError(error, "无法获取模型列表，请检查接口配置后重试。");
      setFetchError([fe.title, fe.detail].filter(Boolean).join("："));
    } finally {
      if (requestId === fetchRequestSeq.current) setFetchingModels(false);
    }
  };

  const handleAddFetchedModel = (model: CustomModelSpec) => {
    if (fetchedModelIds.has(model.id)) return;
    setCustomModels((prev) => mergeSpecs(prev, [model]));
    setFetchError(null);
    setFetchSuccess(`已将 ${model.id} 加入模型列表，保存后生效。`);
  };

  const handleAddFetchedModels = () => {
    if (fetchedModels.length === 0) return;
    setCustomModels((prev) => mergeSpecs(prev, fetchedModels));
    setFetchSuccess(`已将 ${fetchedModels.length} 个模型加入列表，保存后生效。`);
    setFetchedModels([]);
  };

  const handleRemoveModel = (id: string) => {
    setCustomModels((prev) => prev.filter((m) => m.id !== id));
    if (activateModelId === id) {
      setActivateModelId("");
    }
  };

  const builtinModelsForTarget = useMemo(() => {
    if (isCustom || !editingId) return [];
    const extraIds = new Set((editingProvider?.customModels ?? []).map((m) => m.id));
    return models.filter((m) => m.provider === editingId && !extraIds.has(m.id));
  }, [isCustom, editingId, editingProvider, models]);

  const effectivePreviewModels = useMemo(() => {
    const draftParsed = parseModelDraft(modelDraft);
    const added = mergeSpecs(customModels, draftParsed);
    if (isCustom) {
      return added.map((m) => ({ id: m.id, name: m.name ?? m.id }));
    }
    const base = builtinModelsForTarget.map((m) => ({ id: m.id, name: m.name }));
    const seen = new Set(base.map((m) => m.id));
    for (const spec of added) {
      if (!seen.has(spec.id)) {
        seen.add(spec.id);
        base.push({ id: spec.id, name: spec.name ?? spec.id });
      }
    }
    return base;
  }, [isCustom, customModels, modelDraft, builtinModelsForTarget]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pendingModels = mergeSpecs(customModels, parseModelDraft(modelDraft));
    if (pendingModels.length !== customModels.length) {
      setCustomModels(pendingModels);
      setModelDraft("");
    }

    if (isCustom) {
      if (!name.trim()) {
        pushToast({ kind: "warning", title: "请填写提供商名称" });
        return;
      }
      if (!baseUrl.trim()) {
        pushToast({ kind: "warning", title: "请填写接口地址（Base URL）" });
        return;
      }
      if (pendingModels.length === 0) {
        pushToast({ kind: "warning", title: "请至少添加一个模型 ID" });
        return;
      }
    }

    setSaving(true);
    try {
      const resolvedModelId = activateAfterSave
        ? (activateModelId && effectivePreviewModels.some((m) => m.id === activateModelId)
            ? activateModelId
            : effectivePreviewModels[0]?.id)
        : undefined;

      const result = await api.saveProvider({
        ...(editingId ? { id: editingId } : {}),
        custom: isCustom,
        ...(isCustom ? { name: name.trim(), api: apiProtocol } : {}),
        baseUrl: baseUrl.trim(),
        apiKey: clearKey ? "" : apiKey.trim() ? apiKey.trim() : undefined,
        models: pendingModels,
        ...(resolvedModelId ? { activateModelId: resolvedModelId } : {}),
      });
      pushToast({
        kind: "success",
        title: mode === "add" ? `已添加「${result.provider.name}」` : `已更新「${result.provider.name}」`,
      });
      onSaved(result);
    } catch (error) {
      const fe = toFriendlyError(error, "无法保存模型提供商配置。");
      pushToast({ kind: "error", title: fe.title, detail: fe.detail });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="provider-editor" onSubmit={(e) => void handleSubmit(e)}>
      <div className="provider-editor-header">
        <button type="button" className="provider-back-btn" onClick={onBack}>
          <ArrowLeft {...UI_ICON_PROPS} /> 返回列表
        </button>
        <h3 className="settings-section-title">
          {mode === "add" ? "添加模型提供商" : `配置 ${editingProvider?.name ?? ""}`}
        </h3>
      </div>

      {mode === "add" && (
        <div className="segmented-tabs" role="radiogroup" aria-label="提供商类型">
          <button
            type="button"
            role="radio"
            aria-checked={kind === "custom"}
            className={`segmented-tab${kind === "custom" ? " is-active" : ""}`}
            onClick={() => setKind("custom")}
          >
            自定义提供商
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={kind === "builtin"}
            className={`segmented-tab${kind === "builtin" ? " is-active" : ""}`}
            onClick={() => {
              setKind("builtin");
              if (selectedBuiltinId) handleSelectBuiltin(selectedBuiltinId);
            }}
          >
            内置提供商
          </button>
        </div>
      )}

      {mode === "add" && kind === "builtin" && (
        <div className="field">
          <label htmlFor="provider-builtin-select">选择内置提供商</label>
          <select
            id="provider-builtin-select"
            value={selectedBuiltinId}
            onChange={(e) => handleSelectBuiltin(e.target.value)}
          >
            {builtinProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.configured ? "（已就绪）" : ""}
              </option>
            ))}
          </select>
        </div>
      )}

      {isCustom && (
        <div className="provider-editor-row">
          <div className="field">
            <label htmlFor="custom-provider-name">提供商名称</label>
            <input
              id="custom-provider-name"
              type="text"
              autoFocus
              className="text-input"
              placeholder="例如：OneAPI、Ollama"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="custom-provider-api">接口协议</label>
            <select
              id="custom-provider-api"
              value={apiProtocol}
              onChange={(e) => setApiProtocol(e.target.value as CustomProviderApi)}
            >
              {CUSTOM_PROVIDER_APIS.map((api) => (
                <option key={api} value={api}>
                  {API_LABELS[api]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="field">
        <label htmlFor="provider-base-url">
          {isCustom ? "接口地址（Base URL）" : "自定义接口地址（可选）"}
        </label>
        <input
          id="provider-base-url"
          type="url"
          className="text-input"
          placeholder={
            isCustom
              ? "例如：https://api.example.com/v1"
              : editingProvider?.defaultBaseUrl
                ? `留空使用默认：${editingProvider.defaultBaseUrl}`
                : "留空使用默认接口地址"
          }
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      </div>

      <div className="field">
        <div className="field-label-row">
          <label htmlFor="provider-api-key">API 密钥</label>
          {editingProvider?.hasSavedKey && !clearKey && (
            <span className="key-status">
              <CheckCircle2 {...UI_ICON_PROPS} /> 已保存在本地
            </span>
          )}
          {editingProvider?.authSource === "env" && !editingProvider.hasSavedKey && !clearKey && (
            <span className="key-status">
              <CheckCircle2 {...UI_ICON_PROPS} /> 已读取环境变量密钥
            </span>
          )}
        </div>
        <div className="field-input-row">
          <KeyRound {...UI_ICON_PROPS} className="field-input-icon" />
          <input
            id="provider-api-key"
            type={showKey ? "text" : "password"}
            autoFocus={!isCustom}
            autoComplete="off"
            placeholder={
              clearKey
                ? "保存后将清除已存储的密钥"
                : editingProvider?.hasSavedKey
                  ? "已保存密钥，输入新密钥可替换"
                  : "输入该提供商的 API 密钥"
            }
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
              if (e.target.value) setClearKey(false);
            }}
          />
          <button
            type="button"
            className="icon-button is-tiny"
            aria-label={showKey ? "隐藏密钥" : "显示密钥"}
            title={showKey ? "隐藏密钥" : "显示密钥"}
            onClick={() => setShowKey((v) => !v)}
          >
            {showKey ? <EyeOff {...UI_ICON_PROPS} /> : <Eye {...UI_ICON_PROPS} />}
          </button>
          {editingProvider?.hasSavedKey && !clearKey && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setApiKey("");
                setClearKey(true);
              }}
            >
              清除
            </button>
          )}
        </div>
        <p className="field-hint">密钥仅加密保存在本机，不会上传到第三方服务。</p>
      </div>

      <div className="field">
        <div className="field-label-row">
          <label htmlFor="provider-model-draft">
            {isCustom ? "模型列表" : "追加自定义模型（可选）"}
          </label>
          <div className="model-field-actions">
            {!isCustom && <span className="field-hint">内置 {builtinModelsForTarget.length} 个模型</span>}
            <button
              type="button"
              className="link-button provider-fetch-models"
            disabled={saving || fetchingModels || clearKey}
            onClick={() => void handleFetchModels()}
            title="根据接口地址与密钥读取可用模型"
          >
            {fetchingModels ? (
              <Loader2 {...UI_ICON_PROPS} className="spin" />
            ) : (
              <Download {...UI_ICON_PROPS} />
            )}
              {fetchingModels ? "正在获取…" : "获取模型列表"}
            </button>
          </div>
        </div>
        <div className="model-add-row">
          <input
            id="provider-model-draft"
            type="text"
            className="text-input"
            placeholder={
              isCustom
                ? "输入模型 ID（如 gpt-4o, claude-sonnet-4），回车或点添加"
                : "输入额外模型 ID（逗号分隔可批量添加）"
            }
            value={modelDraft}
            onChange={(e) => setModelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddDraftModels();
              }
            }}
          />
          <button type="button" className="button is-small" onClick={handleAddDraftModels}>
            <Plus {...UI_ICON_PROPS} /> 添加
          </button>
        </div>
        {fetchError && (
          <p className="provider-fetch-status is-error" role="alert">
            {fetchError}
          </p>
        )}
        {fetchSuccess && (
          <p className="provider-fetch-status is-success" role="status">
            {fetchSuccess}
          </p>
        )}
        {fetchedModels.length > 0 && (
          <div className="fetched-models-box">
            <div className="fetched-models-list" aria-label="获取到的模型">
              {fetchedModels.map((model) => {
                const added = fetchedModelIds.has(model.id);
                return (
                  <button
                    key={model.id}
                    type="button"
                    className={`model-chip fetched-model-button${added ? " is-added" : ""}`}
                    disabled={added}
                    aria-pressed={added}
                    aria-label={added ? `已添加模型 ${model.id}` : `添加模型 ${model.id}`}
                    title={added ? "已在模型列表中" : "点击加入模型列表"}
                    onClick={() => handleAddFetchedModel(model)}
                  >
                    <span>{model.id}</span>
                    {added ? <CheckCircle2 {...UI_ICON_PROPS} /> : <Plus {...UI_ICON_PROPS} />}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="button is-small"
              onClick={handleAddFetchedModels}
            >
              <Plus {...UI_ICON_PROPS} /> 加入模型列表
            </button>
          </div>
        )}
        {customModels.length > 0 && (
          <div className="model-chip-list" aria-label="已添加的模型">
            {customModels.map((m) => (
              <span key={m.id} className="model-chip">
                <span>{m.id}</span>
                <button
                  type="button"
                  className="model-chip-remove"
                  aria-label={`移除模型 ${m.id}`}
                  onClick={() => handleRemoveModel(m.id)}
                >
                  <X {...UI_ICON_PROPS} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="provider-activate-box">
        <label className="provider-activate-toggle">
          <input
            type="checkbox"
            checked={activateAfterSave}
            onChange={(e) => setActivateAfterSave(e.target.checked)}
          />
          <span>保存后设为当前默认使用模型</span>
        </label>
        {activateAfterSave && effectivePreviewModels.length > 0 && (
          <select
            aria-label="选择设为默认的模型"
            value={
              activateModelId && effectivePreviewModels.some((m) => m.id === activateModelId)
                ? activateModelId
                : effectivePreviewModels[0]!.id
            }
            onChange={(e) => setActivateModelId(e.target.value)}
          >
            {effectivePreviewModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="dialog-actions">
        <button type="button" className="button" onClick={onBack}>
          取消
        </button>
        <button type="submit" className="button is-primary" disabled={saving}>
          {saving ? <Loader2 {...UI_ICON_PROPS} className="spin" /> : null}
          保存提供商
        </button>
      </div>
    </form>
  );
}
