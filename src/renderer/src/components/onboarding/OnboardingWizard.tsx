import {
  CUSTOM_PROVIDER_APIS,
  type CustomModelSpec,
  type CustomProviderApi,
  type ModelCatalog,
  type ProviderOption,
} from "@shared/app";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Loader2,
  Palette,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { toFriendlyError } from "../../lib/errors";
import { UI_ICON_PROPS } from "../../lib/icons";
import { setTheme, THEME_OPTIONS, useThemeId } from "../../lib/theme";
import { type OnboardingStep, useApp } from "../../store/app";
import { Logo } from "../common/Logo";
import { ThemePicker } from "../common/ThemePicker";
import {
  API_LABELS,
  FEATURED_BUILTIN_ORDER,
  inferProviderApi,
  mergeSpecs,
  parseModelDraft,
} from "../settings/providerUtils";

const STEPS: ReadonlyArray<{ id: OnboardingStep; index: string; label: string }> = [
  { id: "theme", index: "01", label: "选择配色" },
  { id: "model", index: "02", label: "连接模型" },
  { id: "ready", index: "03", label: "准备就绪" },
];

const CUSTOM_NEW_TARGET = "__custom_new__";
const OTHER_BUILTIN_TARGET = "__other_builtin__";

function pickInitialProviderTarget(
  providers: ProviderOption[],
  activeProvider: string | null,
): { target: string; otherBuiltinId: string } {
  const featuredSet = new Set<string>(FEATURED_BUILTIN_ORDER);
  const featured = FEATURED_BUILTIN_ORDER.map((id) => providers.find((p) => p.id === id)).filter(
    (p): p is ProviderOption => Boolean(p),
  );
  const otherBuiltins = providers.filter((p) => !p.custom && !featuredSet.has(p.id));
  const defaultOther = otherBuiltins[0]?.id ?? "";

  if (activeProvider) {
    const active = providers.find((p) => p.id === activeProvider);
    if (active) {
      if (active.custom || featuredSet.has(active.id)) {
        return { target: active.id, otherBuiltinId: defaultOther };
      }
      return { target: OTHER_BUILTIN_TARGET, otherBuiltinId: active.id };
    }
  }

  const configuredFeatured = featured.find((p) => p.configured);
  if (configuredFeatured) {
    return { target: configuredFeatured.id, otherBuiltinId: defaultOther };
  }
  const configuredCustom = providers.find((p) => p.custom && p.configured);
  if (configuredCustom) {
    return { target: configuredCustom.id, otherBuiltinId: defaultOther };
  }
  const configuredOther = otherBuiltins.find((p) => p.configured);
  if (configuredOther) {
    return { target: OTHER_BUILTIN_TARGET, otherBuiltinId: configuredOther.id };
  }
  if (featured[0]) {
    return { target: featured[0].id, otherBuiltinId: defaultOther };
  }
  if (otherBuiltins[0]) {
    return { target: OTHER_BUILTIN_TARGET, otherBuiltinId: otherBuiltins[0].id };
  }
  return { target: CUSTOM_NEW_TARGET, otherBuiltinId: "" };
}

export function OnboardingWizard() {
  const open = useApp((s) => s.onboardingOpen);
  const step = useApp((s) => s.onboardingStep);
  const workspace = useApp((s) => s.workspace);
  const settings = useApp((s) => s.settings);
  const setOnboardingStep = useApp((s) => s.setOnboardingStep);
  const completeOnboarding = useApp((s) => s.completeOnboarding);
  const setSettings = useApp((s) => s.setSettings);
  const openFolderDialog = useApp((s) => s.openFolderDialog);
  const themeId = useThemeId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const apiKeyInputRef = useRef<HTMLInputElement>(null);
  const fetchRequestSeq = useRef(0);
  const initializedCatalogRef = useRef(false);

  const [mounted, setMounted] = useState(open);
  const [catalog, setCatalog] = useState<ModelCatalog>({ providers: [], models: [] });
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  // Model step state
  const [target, setTarget] = useState<string>(FEATURED_BUILTIN_ORDER[0]);
  const [otherBuiltinId, setOtherBuiltinId] = useState<string>("");
  const [customName, setCustomName] = useState("");
  const [apiProtocol, setApiProtocol] = useState<CustomProviderApi>("openai-completions");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [customModels, setCustomModels] = useState<CustomModelSpec[]>([]);
  const [modelDraft, setModelDraft] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchSuccess, setFetchSuccess] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<CustomModelSpec[]>([]);

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, ModelCatalog["models"]>();
    for (const m of catalog.models) {
      const list = map.get(m.provider);
      if (list) list.push(m);
      else map.set(m.provider, [m]);
    }
    return map;
  }, [catalog.models]);

  const featuredProviders = useMemo(
    () =>
      FEATURED_BUILTIN_ORDER.map((id) => catalog.providers.find((p) => p.id === id)).filter(
        (p): p is ProviderOption => Boolean(p),
      ),
    [catalog.providers],
  );

  const customProviders = useMemo(
    () =>
      catalog.providers
        .filter((p) => p.custom)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [catalog.providers],
  );

  const otherBuiltinProviders = useMemo(() => {
    const featuredSet = new Set<string>(FEATURED_BUILTIN_ORDER);
    return catalog.providers
      .filter((p) => !p.custom && !featuredSet.has(p.id))
      .sort(
        (a, b) =>
          Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name),
      );
  }, [catalog.providers]);

  const isCustomNew = target === CUSTOM_NEW_TARGET;
  const resolvedProviderId = isCustomNew
    ? undefined
    : target === OTHER_BUILTIN_TARGET
      ? otherBuiltinId || otherBuiltinProviders[0]?.id
      : target;

  const selectedProvider = useMemo(
    () =>
      resolvedProviderId
        ? catalog.providers.find((p) => p.id === resolvedProviderId)
        : undefined,
    [catalog.providers, resolvedProviderId],
  );

  const isCustomMode = isCustomNew || Boolean(selectedProvider?.custom);

  const hydrateProviderForm = useCallback(
    (
      provider: ProviderOption | undefined,
      isNewCustom: boolean,
      allModels: ModelCatalog["models"],
      activeProviderId: string | null,
      activeModelId: string | null,
    ) => {
      fetchRequestSeq.current += 1;
      setFetchingModels(false);
      setFetchError(null);
      setFetchSuccess(null);
      setFetchedModels([]);
      setFormError(null);
      setApiKey("");
      setShowKey(false);
      setModelDraft("");

      if (isNewCustom || !provider) {
        setCustomName("");
        setApiProtocol("openai-completions");
        setBaseUrl("");
        setCustomModels([]);
        setSelectedModelId("");
        return;
      }

      setCustomName(provider.custom ? provider.name : "");
      setApiProtocol(inferProviderApi(provider));
      setBaseUrl(
        provider.custom
          ? (provider.baseUrl ?? "")
          : provider.baseUrl && provider.baseUrl !== provider.defaultBaseUrl
            ? provider.baseUrl
            : "",
      );
      setCustomModels(provider.customModels ?? []);
      const providerModels = allModels.filter((m) => m.provider === provider.id);
      const preferredModel =
        activeProviderId === provider.id &&
        activeModelId &&
        providerModels.some((m) => m.id === activeModelId)
          ? activeModelId
          : (providerModels[0]?.id ?? provider.customModels?.[0]?.id ?? "");
      setSelectedModelId(preferredModel);
    },
    [],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setMounted(true);
      if (!dialog.open) dialog.showModal();
      initializedCatalogRef.current = false;
      setLoadingCatalog(true);
      void Promise.all([api.getSettings(), api.listModels()])
        .then(([curr, cat]) => {
          setSettings(curr);
          setCatalog(cat);
          if (!initializedCatalogRef.current) {
            initializedCatalogRef.current = true;
            const picked = pickInitialProviderTarget(cat.providers, curr.provider);
            setTarget(picked.target);
            setOtherBuiltinId(picked.otherBuiltinId);
            const providerId =
              picked.target === CUSTOM_NEW_TARGET
                ? undefined
                : picked.target === OTHER_BUILTIN_TARGET
                  ? picked.otherBuiltinId
                  : picked.target;
            const provider = providerId
              ? cat.providers.find((p) => p.id === providerId)
              : undefined;
            hydrateProviderForm(
              provider,
              picked.target === CUSTOM_NEW_TARGET,
              cat.models,
              curr.provider,
              curr.modelId,
            );
          }
        })
        .catch(() => undefined)
        .finally(() => setLoadingCatalog(false));
    } else if (dialog.open) {
      dialog.close();
      const animations = typeof dialog.getAnimations === "function" ? dialog.getAnimations() : [];
      if (animations.length === 0) {
        setMounted(false);
      } else {
        void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
          if (!useApp.getState().onboardingOpen) {
            setMounted(false);
          }
        });
      }
    }
  }, [open, setSettings, hydrateProviderForm]);

  const builtinModelsForSelected = useMemo(() => {
    if (isCustomMode || !resolvedProviderId) return [];
    const extraIds = new Set((selectedProvider?.customModels ?? []).map((m) => m.id));
    return (modelsByProvider.get(resolvedProviderId) ?? []).filter((m) => !extraIds.has(m.id));
  }, [isCustomMode, resolvedProviderId, selectedProvider, modelsByProvider]);

  const availableModels = useMemo(() => {
    const combined = mergeSpecs(customModels, parseModelDraft(modelDraft));
    if (isCustomMode) {
      return combined.map((m) => ({ id: m.id, name: m.name ?? m.id }));
    }
    const base = builtinModelsForSelected.map((m) => ({ id: m.id, name: m.name }));
    const seen = new Set(base.map((m) => m.id));
    for (const spec of combined) {
      if (!seen.has(spec.id)) {
        seen.add(spec.id);
        base.push({ id: spec.id, name: spec.name ?? spec.id });
      }
    }
    return base;
  }, [isCustomMode, customModels, modelDraft, builtinModelsForSelected]);

  const effectiveSelectedModelId = useMemo(() => {
    if (selectedModelId && availableModels.some((m) => m.id === selectedModelId)) {
      return selectedModelId;
    }
    return availableModels[0]?.id ?? "";
  }, [selectedModelId, availableModels]);

  const addedModelIds = useMemo(
    () =>
      new Set([
        ...availableModels.map((m) => m.id),
        ...customModels.map((m) => m.id),
        ...parseModelDraft(modelDraft).map((m) => m.id),
      ]),
    [availableModels, customModels, modelDraft],
  );

  const handleSelectTarget = (nextTarget: string, nextOtherId?: string) => {
    setTarget(nextTarget);
    const effectiveOther = nextOtherId ?? (otherBuiltinId || otherBuiltinProviders[0]?.id || "");
    if (nextTarget === OTHER_BUILTIN_TARGET && effectiveOther) {
      setOtherBuiltinId(effectiveOther);
    }
    const nextId =
      nextTarget === CUSTOM_NEW_TARGET
        ? undefined
        : nextTarget === OTHER_BUILTIN_TARGET
          ? effectiveOther
          : nextTarget;
    const provider = nextId ? catalog.providers.find((p) => p.id === nextId) : undefined;
    hydrateProviderForm(
      provider,
      nextTarget === CUSTOM_NEW_TARGET,
      catalog.models,
      settings?.provider ?? null,
      settings?.modelId ?? null,
    );
  };

  const handleAddDraftModels = () => {
    const parsed = parseModelDraft(modelDraft);
    if (parsed.length === 0) return;
    setCustomModels((prev) => mergeSpecs(prev, parsed));
    if (!effectiveSelectedModelId && parsed[0]) {
      setSelectedModelId(parsed[0].id);
    }
    setModelDraft("");
    setFormError(null);
  };

  const handleRemoveCustomModel = (id: string) => {
    setCustomModels((prev) => prev.filter((m) => m.id !== id));
    if (selectedModelId === id) {
      setSelectedModelId("");
    }
  };

  const handleFetchModels = async () => {
    const endpoint = baseUrl.trim() || selectedProvider?.defaultBaseUrl?.trim() || "";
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
        ...(resolvedProviderId ? { id: resolvedProviderId } : {}),
        baseUrl: endpoint,
        api: isCustomMode ? apiProtocol : inferProviderApi(selectedProvider),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (requestId !== fetchRequestSeq.current) return;
      setFetchedModels(discovered);
      setFetchSuccess(`连接正常，已获取 ${discovered.length} 个可用模型。`);
      if (isCustomMode && customModels.length === 0 && discovered[0]) {
        setCustomModels([discovered[0]]);
        setSelectedModelId(discovered[0].id);
      }
    } catch (error) {
      if (requestId !== fetchRequestSeq.current) return;
      const fe = toFriendlyError(error, "无法获取模型列表，请检查接口地址与密钥后重试。");
      setFetchError([fe.title, fe.detail].filter(Boolean).join("："));
    } finally {
      if (requestId === fetchRequestSeq.current) {
        setFetchingModels(false);
      }
    }
  };

  const handlePickFetchedModel = (model: CustomModelSpec) => {
    setCustomModels((prev) => mergeSpecs(prev, [model]));
    setSelectedModelId(model.id);
    setFormError(null);
    setFetchSuccess(`已选择模型 ${model.id}。`);
  };

  const handleAddAllFetchedModels = () => {
    if (fetchedModels.length === 0) return;
    setCustomModels((prev) => mergeSpecs(prev, fetchedModels));
    if (!effectiveSelectedModelId && fetchedModels[0]) {
      setSelectedModelId(fetchedModels[0].id);
    }
    setFetchSuccess(`已将 ${fetchedModels.length} 个模型加入列表。`);
    setFetchedModels([]);
  };

  const handleSaveModelStep = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const pendingModels = mergeSpecs(customModels, parseModelDraft(modelDraft));
    if (pendingModels.length !== customModels.length) {
      setCustomModels(pendingModels);
      setModelDraft("");
    }

    if (isCustomMode) {
      if (!customName.trim()) {
        setFormError("请填写提供商名称，例如 OneAPI 或 Ollama。");
        return;
      }
      if (!baseUrl.trim()) {
        setFormError("请填写接口地址（Base URL）。");
        return;
      }
      if (pendingModels.length === 0) {
        setFormError("请先获取模型列表，或手动添加一个模型 ID。");
        return;
      }
    } else {
      if (!selectedProvider) {
        setFormError("请先选择一个模型提供商。");
        return;
      }
      const hasCredential = Boolean(apiKey.trim()) || selectedProvider.configured;
      if (!hasCredential) {
        setFormError("请输入该提供商的 API 密钥，或点击「暂不连接」稍后再配置。");
        apiKeyInputRef.current?.focus();
        return;
      }
    }

    const nextActiveModel =
      effectiveSelectedModelId ||
      pendingModels[0]?.id ||
      availableModels[0]?.id ||
      undefined;

    setSaving(true);
    try {
      const existingBaseOverride =
        selectedProvider && !selectedProvider.custom && selectedProvider.baseUrl !== selectedProvider.defaultBaseUrl
          ? (selectedProvider.baseUrl ?? "")
          : (selectedProvider?.baseUrl ?? "");
      const existingExtraModels = selectedProvider?.customModels ?? [];
      const customModelsChanged =
        pendingModels.length !== existingExtraModels.length ||
        pendingModels.some((m, i) => m.id !== existingExtraModels[i]?.id);

      const canJustActivateExistingBuiltin =
        !isCustomMode &&
        Boolean(selectedProvider?.configured) &&
        !apiKey.trim() &&
        baseUrl.trim() === existingBaseOverride &&
        !customModelsChanged;

      if (canJustActivateExistingBuiltin && selectedProvider) {
        const updated = await api.saveSettings({
          provider: selectedProvider.id,
          modelId: nextActiveModel ?? null,
          smartArchitecture: settings?.smartArchitecture ?? true,
          autoSaveArchitectureToProject: settings?.autoSaveArchitectureToProject ?? false,
        });
        setSettings(updated);
      } else {
        const result = await api.saveProvider({
          ...(resolvedProviderId ? { id: resolvedProviderId } : {}),
          custom: isCustomMode,
          ...(isCustomMode ? { name: customName.trim(), api: apiProtocol } : {}),
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() ? apiKey.trim() : undefined,
          models: pendingModels,
          ...(nextActiveModel ? { activateModelId: nextActiveModel } : {}),
        });
        setSettings(result.settings);
        setCatalog(result.catalog);
        setApiKey("");
        if (result.provider.custom) {
          setTarget(result.provider.id);
        }
      }
      setOnboardingStep("ready");
    } catch (error) {
      const fe = toFriendlyError(error, "无法保存模型配置，请检查填写内容后重试。");
      setFormError([fe.title, fe.detail].filter(Boolean).join("："));
    } finally {
      setSaving(false);
    }
  };

  const handleFinish = async (openProjectAfter = false) => {
    await completeOnboarding();
    if (openProjectAfter) {
      void openFolderDialog();
    }
  };

  const currentThemeOption =
    THEME_OPTIONS.find((t) => t.id === themeId) ?? THEME_OPTIONS[0]!;

  const activeProviderOption = useMemo(
    () =>
      settings?.provider
        ? catalog.providers.find((p) => p.id === settings.provider)
        : undefined,
    [catalog.providers, settings?.provider],
  );

  const activeModelOption = useMemo(
    () =>
      settings?.provider && settings.modelId
        ? catalog.models.find(
            (m) => m.provider === settings.provider && m.id === settings.modelId,
          )
        : undefined,
    [catalog.models, settings?.provider, settings?.modelId],
  );

  const isModelConnected = Boolean(
    settings?.provider &&
      settings.modelId &&
      (settings.hasApiKey || activeProviderOption?.configured || activeProviderOption?.custom),
  );

  const currentStepIndex = STEPS.findIndex((s) => s.id === step);

  return (
    <dialog
      ref={dialogRef}
      className="dialog onboarding-dialog"
      aria-labelledby="onboarding-dialog-title"
      {...({ closedby: "closerequest" } as Record<string, string>)}
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        if (useApp.getState().onboardingOpen) {
          void completeOnboarding();
        }
      }}
    >
      {mounted && (
        <div className="onboarding-shell">
          <header className="onboarding-header">
            <div className="onboarding-brand">
              <Logo size={26} />
              <div>
                <h2 id="onboarding-dialog-title" className="onboarding-title">
                  欢迎使用 CodeCosmic
                </h2>
                <p className="onboarding-kicker">初始化向导 · 配色与模型配置</p>
              </div>
            </div>

            <nav className="onboarding-stepper" aria-label="向导步骤">
              {STEPS.map((item, idx) => {
                const isActive = step === item.id;
                const isPast = idx < currentStepIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`onboarding-step-pill${isActive ? " is-active" : ""}${isPast ? " is-done" : ""}`}
                    aria-current={isActive ? "step" : undefined}
                    onClick={() => setOnboardingStep(item.id)}
                  >
                    <span className="onboarding-step-num" aria-hidden="true">
                      {isPast ? <Check {...UI_ICON_PROPS} /> : item.index}
                    </span>
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <button
              type="button"
              className="icon-button is-small"
              aria-label="关闭初始化向导"
              title="稍后再配置"
              onClick={() => void completeOnboarding()}
            >
              <X {...UI_ICON_PROPS} />
            </button>
          </header>

          <div className="onboarding-body">
            {step === "theme" && (
              <div className="onboarding-pane">
                <div className="onboarding-pane-intro">
                  <h3>选择你顺眼的界面配色</h3>
                  <p>
                    配色会立即应用到整个工作台、代码编辑区与架构画布，之后也可随时在设置中切换。
                  </p>
                </div>

                <ThemePicker
                  selected={themeId}
                  onSelect={setTheme}
                  ariaLabel="选择界面配色"
                  autoFocusSelected={open && step === "theme"}
                />

                <div className="onboarding-preview-card" aria-hidden="true">
                  <div className="onboarding-preview-bar">
                    <span className="onboarding-preview-dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="onboarding-preview-title">
                      实时效果预览 · {currentThemeOption.label}
                    </span>
                    <span className="onboarding-preview-badge">
                      {currentThemeOption.dark ? "深色主题" : "浅色主题"}
                    </span>
                  </div>
                  <div className="onboarding-preview-grid">
                    <div className="onboarding-preview-tree">
                      <span className="preview-tree-dir">src/</span>
                      <span className="preview-tree-file is-active">architecture.ts</span>
                      <span className="preview-tree-file">services/auth.ts</span>
                      <span className="preview-tree-file">routes/order.ts</span>
                    </div>
                    <div className="onboarding-preview-canvas">
                      <div className="preview-node is-accent">API 入口</div>
                      <span className="preview-connector" />
                      <div className="preview-node">订单服务</div>
                      <span className="preview-connector" />
                      <div className="preview-node">数据存储</div>
                    </div>
                    <div className="onboarding-preview-code">
                      <div>
                        <span className="syn-comment">{"// 模块依赖与源码定位"}</span>
                      </div>
                      <div>
                        <span className="syn-keyword">export function</span>{" "}
                        <span className="syn-type">inspectModule</span>
                        <span className="syn-delim">() {"{"}</span>
                      </div>
                      <div>
                        {"  "}
                        <span className="syn-keyword">return</span>{" "}
                        <span className="syn-string">{'"架构清晰可见"'}</span>
                        <span className="syn-delim">;</span>
                      </div>
                      <div>
                        <span className="syn-delim">{"}"}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {step === "model" && (
              <form
                id="onboarding-model-form"
                className="onboarding-pane"
                onSubmit={(e) => void handleSaveModelStep(e)}
              >
                <div className="onboarding-pane-intro">
                  <h3>连接你的 AI 模型</h3>
                  <p>
                    连接后可开启智能架构梳理与带源码出处的 Agent 问答；密钥仅加密保存在本机，也可先跳过稍后再配。
                  </p>
                </div>

                {loadingCatalog && catalog.providers.length === 0 ? (
                  <div className="onboarding-loading">
                    <Loader2 {...UI_ICON_PROPS} className="spin" />
                    <span>正在加载可用模型提供商…</span>
                  </div>
                ) : (
                  <>
                    <div className="onboarding-provider-grid" role="radiogroup" aria-label="选择模型提供商">
                      {featuredProviders.map((p) => {
                        const active = target === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`onboarding-provider-chip${active ? " is-selected" : ""}`}
                            onClick={() => handleSelectTarget(p.id)}
                          >
                            <span className="onboarding-provider-chip-name">{p.name}</span>
                            {p.configured && (
                              <span
                                className="provider-status-dot"
                                title={p.authSource === "env" ? "已读取环境变量密钥" : "已保存密钥"}
                                aria-label="已就绪"
                              />
                            )}
                          </button>
                        );
                      })}

                      {customProviders.map((p) => {
                        const active = target === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`onboarding-provider-chip${active ? " is-selected" : ""}`}
                            onClick={() => handleSelectTarget(p.id)}
                          >
                            <span className="onboarding-provider-chip-name">{p.name}</span>
                            <span className="onboarding-provider-mini-tag">自定义</span>
                            {p.configured && (
                              <span className="provider-status-dot" aria-label="已就绪" />
                            )}
                          </button>
                        );
                      })}

                      {otherBuiltinProviders.length > 0 && (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={target === OTHER_BUILTIN_TARGET}
                          className={`onboarding-provider-chip${target === OTHER_BUILTIN_TARGET ? " is-selected" : ""}`}
                          onClick={() => handleSelectTarget(OTHER_BUILTIN_TARGET)}
                        >
                          <span className="onboarding-provider-chip-name">其他内置</span>
                        </button>
                      )}

                      <button
                        type="button"
                        role="radio"
                        aria-checked={isCustomNew}
                        className={`onboarding-provider-chip${isCustomNew ? " is-selected" : ""}`}
                        onClick={() => handleSelectTarget(CUSTOM_NEW_TARGET)}
                      >
                        <Plus {...UI_ICON_PROPS} />
                        <span className="onboarding-provider-chip-name">自定义接口</span>
                      </button>
                    </div>

                    <div className="onboarding-form-card">
                      {target === OTHER_BUILTIN_TARGET && (
                        <div className="field">
                          <label htmlFor="onboarding-other-provider">选择内置提供商</label>
                          <select
                            id="onboarding-other-provider"
                            value={otherBuiltinId}
                            onChange={(e) => handleSelectTarget(OTHER_BUILTIN_TARGET, e.target.value)}
                          >
                            {otherBuiltinProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                                {p.configured ? "（已就绪）" : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {isCustomMode && (
                        <>
                          <div className="provider-editor-row">
                            <div className="field">
                              <label htmlFor="onboarding-custom-name">提供商名称</label>
                              <input
                                id="onboarding-custom-name"
                                type="text"
                                className="text-input"
                                placeholder="例如：OneAPI、Ollama、硅基流动"
                                value={customName}
                                onChange={(e) => {
                                  setCustomName(e.target.value);
                                  setFormError(null);
                                }}
                              />
                            </div>
                            <div className="field">
                              <label htmlFor="onboarding-custom-api">接口协议</label>
                              <select
                                id="onboarding-custom-api"
                                value={apiProtocol}
                                onChange={(e) => setApiProtocol(e.target.value as CustomProviderApi)}
                              >
                                {CUSTOM_PROVIDER_APIS.map((protocol) => (
                                  <option key={protocol} value={protocol}>
                                    {API_LABELS[protocol]}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div className="field">
                            <label htmlFor="onboarding-custom-url">接口地址（Base URL）</label>
                            <input
                              id="onboarding-custom-url"
                              type="url"
                              className="text-input"
                              placeholder="例如：https://api.example.com/v1"
                              value={baseUrl}
                              onChange={(e) => {
                                setBaseUrl(e.target.value);
                                setFormError(null);
                              }}
                            />
                          </div>
                        </>
                      )}

                      <div className="field">
                        <div className="field-label-row">
                          <label htmlFor="onboarding-api-key">API 密钥</label>
                          {selectedProvider?.hasSavedKey && (
                            <span className="key-status">
                              <CheckCircle2 {...UI_ICON_PROPS} /> 已保存在本地
                            </span>
                          )}
                          {selectedProvider?.authSource === "env" && !selectedProvider.hasSavedKey && (
                            <span className="key-status">
                              <CheckCircle2 {...UI_ICON_PROPS} /> 已检测到环境变量密钥
                            </span>
                          )}
                        </div>
                        <div className="field-input-row">
                          <KeyRound {...UI_ICON_PROPS} className="field-input-icon" />
                          <input
                            ref={apiKeyInputRef}
                            id="onboarding-api-key"
                            type={showKey ? "text" : "password"}
                            autoFocus={step === "model" && !isCustomNew}
                            autoComplete="off"
                            placeholder={
                              selectedProvider?.hasSavedKey
                                ? "已保存密钥，直接点击继续或输入新密钥替换"
                                : selectedProvider?.authSource === "env"
                                  ? "已读取环境变量密钥，可直接继续或输入覆盖"
                                  : isCustomMode
                                    ? "输入 API 密钥（本地免鉴权服务可留空）"
                                    : `输入 ${selectedProvider?.name ?? "该提供商"} 的 API 密钥`
                            }
                            value={apiKey}
                            onChange={(e) => {
                              setApiKey(e.target.value);
                              setFormError(null);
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
                        </div>
                      </div>

                      <div className="field">
                        <div className="field-label-row">
                          <label htmlFor={isCustomMode ? "onboarding-model-draft" : "onboarding-model-select"}>
                            {isCustomMode ? "添加并选择默认模型" : "默认使用模型"}
                          </label>
                          <button
                            type="button"
                            className="link-button provider-fetch-models"
                            disabled={saving || fetchingModels}
                            onClick={() => void handleFetchModels()}
                            title="连接接口并读取可用模型列表"
                          >
                            {fetchingModels ? (
                              <Loader2 {...UI_ICON_PROPS} className="spin" />
                            ) : (
                              <Download {...UI_ICON_PROPS} />
                            )}
                            {fetchingModels ? "正在连接…" : "验证并获取模型列表"}
                          </button>
                        </div>

                        {!isCustomMode ? (
                          <select
                            id="onboarding-model-select"
                            value={effectiveSelectedModelId}
                            disabled={availableModels.length === 0}
                            onChange={(e) => setSelectedModelId(e.target.value)}
                          >
                            {availableModels.length === 0 ? (
                              <option value="">暂无可用模型</option>
                            ) : (
                              availableModels.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))
                            )}
                          </select>
                        ) : (
                          <>
                            <div className="model-add-row">
                              <input
                                id="onboarding-model-draft"
                                type="text"
                                className="text-input"
                                placeholder="输入模型 ID（如 deepseek-chat, gpt-4o），回车添加"
                                value={modelDraft}
                                onChange={(e) => {
                                  setModelDraft(e.target.value);
                                  setFormError(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleAddDraftModels();
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="button is-small"
                                onClick={handleAddDraftModels}
                              >
                                <Plus {...UI_ICON_PROPS} /> 添加
                              </button>
                            </div>
                            {customModels.length > 0 && (
                              <div className="model-chip-list" aria-label="已添加的模型">
                                {customModels.map((m) => (
                                  <span
                                    key={m.id}
                                    className={`model-chip${effectiveSelectedModelId === m.id ? " is-selected" : ""}`}
                                  >
                                    <button
                                      type="button"
                                      className="onboarding-chip-pick"
                                      onClick={() => setSelectedModelId(m.id)}
                                      title="设为默认模型"
                                    >
                                      {m.id}
                                    </button>
                                    <button
                                      type="button"
                                      className="model-chip-remove"
                                      aria-label={`移除模型 ${m.id}`}
                                      onClick={() => handleRemoveCustomModel(m.id)}
                                    >
                                      <X {...UI_ICON_PROPS} />
                                    </button>
                                  </span>
                                ))}
                              </div>
                            )}
                          </>
                        )}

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
                              {fetchedModels.slice(0, 60).map((model) => {
                                const added = addedModelIds.has(model.id);
                                return (
                                  <button
                                    key={model.id}
                                    type="button"
                                    className={`model-chip fetched-model-button${added ? " is-added" : ""}`}
                                    aria-pressed={effectiveSelectedModelId === model.id}
                                    onClick={() => handlePickFetchedModel(model)}
                                  >
                                    <span>{model.id}</span>
                                    {added ? (
                                      <CheckCircle2 {...UI_ICON_PROPS} />
                                    ) : (
                                      <Plus {...UI_ICON_PROPS} />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                            {isCustomMode && (
                              <button
                                type="button"
                                className="button is-small"
                                onClick={handleAddAllFetchedModels}
                              >
                                <Plus {...UI_ICON_PROPS} /> 全部加入模型列表
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {!isCustomMode && (
                        <details className="onboarding-advanced">
                          <summary>高级选项（自定义接口地址或追加模型 ID）</summary>
                          <div className="onboarding-advanced-body">
                            <div className="field">
                              <label htmlFor="onboarding-builtin-url">自定义接口地址（可选）</label>
                              <input
                                id="onboarding-builtin-url"
                                type="url"
                                className="text-input"
                                placeholder={
                                  selectedProvider?.defaultBaseUrl
                                    ? `留空使用默认：${selectedProvider.defaultBaseUrl}`
                                    : "留空使用默认接口地址"
                                }
                                value={baseUrl}
                                onChange={(e) => setBaseUrl(e.target.value)}
                              />
                            </div>
                            <div className="field">
                              <label htmlFor="onboarding-extra-model">追加模型 ID（可选）</label>
                              <div className="model-add-row">
                                <input
                                  id="onboarding-extra-model"
                                  type="text"
                                  className="text-input"
                                  placeholder="输入额外模型 ID，回车加入列表"
                                  value={modelDraft}
                                  onChange={(e) => setModelDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      handleAddDraftModels();
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  className="button is-small"
                                  onClick={handleAddDraftModels}
                                >
                                  <Plus {...UI_ICON_PROPS} /> 添加
                                </button>
                              </div>
                            </div>
                          </div>
                        </details>
                      )}

                      {formError && (
                        <p className="onboarding-inline-error" role="alert">
                          {formError}
                        </p>
                      )}
                    </div>
                  </>
                )}
              </form>
            )}

            {step === "ready" && (
              <div className="onboarding-pane">
                <div className="onboarding-pane-intro">
                  <h3>一切就绪，开始读懂你的项目</h3>
                  <p>
                    以下是本次初始化的配置摘要，你可以随时通过设置（Ctrl + ,）或底部状态栏进行调整。
                  </p>
                </div>

                <div className="onboarding-summary-grid">
                  <div className="onboarding-summary-card">
                    <div className="onboarding-summary-head">
                      <span className="onboarding-summary-label">
                        <Palette {...UI_ICON_PROPS} /> 界面配色
                      </span>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setOnboardingStep("theme")}
                      >
                        修改
                      </button>
                    </div>
                    <div className="onboarding-summary-theme">
                      <span
                        className="onboarding-swatch"
                        data-theme={currentThemeOption.id}
                        aria-hidden="true"
                      >
                        <i className="swatch-bg" />
                        <i className="swatch-accent" />
                      </span>
                      <div>
                        <div className="onboarding-summary-value">{currentThemeOption.label}</div>
                        <div className="onboarding-summary-desc">
                          {currentThemeOption.description}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="onboarding-summary-card">
                    <div className="onboarding-summary-head">
                      <span className="onboarding-summary-label">
                        <Sparkles {...UI_ICON_PROPS} /> AI 模型
                      </span>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setOnboardingStep("model")}
                      >
                        {isModelConnected ? "修改" : "去连接"}
                      </button>
                    </div>
                    {isModelConnected ? (
                      <div className="onboarding-summary-model">
                        <div className="onboarding-summary-value-row">
                          <span className="provider-status-dot" aria-hidden="true" />
                          <span className="onboarding-summary-value">
                            {activeProviderOption?.name ?? settings?.provider}
                          </span>
                        </div>
                        <div className="onboarding-summary-desc">
                          默认模型：{activeModelOption?.name ?? settings?.modelId}
                        </div>
                      </div>
                    ) : (
                      <div className="onboarding-summary-model">
                        <div className="onboarding-summary-value">暂未连接模型</div>
                        <div className="onboarding-summary-desc">
                          仍可打开项目查看代码与基础结构图，随时可从底部状态栏连接模型。
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="onboarding-tips-card">
                  <div className="onboarding-tip-row">
                    <span className="onboarding-tip-index">01</span>
                    <span>打开任意本地代码目录后，CodeCosmic 会自动梳理模块与依赖关系。</span>
                  </div>
                  <div className="onboarding-tip-row">
                    <span className="onboarding-tip-index">02</span>
                    <span>单击架构节点查看职责与关联文件，双击直接跳转到对应源码位置。</span>
                  </div>
                  <div className="onboarding-tip-row">
                    <span className="onboarding-tip-index">03</span>
                    <span>随时可按 <kbd className="shortcut-kbd">Ctrl + ,</kbd> 打开设置或重开本向导。</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <footer className="onboarding-footer">
            {step === "theme" && (
              <>
                <button
                  type="button"
                  className="link-button onboarding-skip-link"
                  onClick={() => void completeOnboarding()}
                >
                  跳过向导
                </button>
                <div className="onboarding-footer-actions">
                  <button
                    type="button"
                    className="button is-primary"
                    onClick={() => setOnboardingStep("model")}
                  >
                    下一步：连接模型
                    <ArrowRight {...UI_ICON_PROPS} />
                  </button>
                </div>
              </>
            )}

            {step === "model" && (
              <>
                <button
                  type="button"
                  className="button"
                  onClick={() => setOnboardingStep("theme")}
                >
                  <ArrowLeft {...UI_ICON_PROPS} />
                  上一步
                </button>
                <div className="onboarding-footer-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={saving}
                    onClick={() => setOnboardingStep("ready")}
                  >
                    暂不连接
                  </button>
                  <button
                    type="submit"
                    form="onboarding-model-form"
                    className="button is-primary"
                    disabled={saving || (loadingCatalog && catalog.providers.length === 0)}
                  >
                    {saving ? <Loader2 {...UI_ICON_PROPS} className="spin" /> : null}
                    {!isCustomMode && selectedProvider?.configured && !apiKey.trim()
                      ? "使用此模型继续"
                      : "保存并继续"}
                    <ArrowRight {...UI_ICON_PROPS} />
                  </button>
                </div>
              </>
            )}

            {step === "ready" && (
              <>
                <button
                  type="button"
                  className="button"
                  onClick={() => setOnboardingStep("model")}
                >
                  <ArrowLeft {...UI_ICON_PROPS} />
                  上一步
                </button>
                <div className="onboarding-footer-actions">
                  {workspace ? (
                    <button
                      type="button"
                      className="button is-primary"
                      autoFocus
                      onClick={() => void handleFinish(false)}
                    >
                      完成并继续
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="button"
                        onClick={() => void handleFinish(false)}
                      >
                        进入首页
                      </button>
                      <button
                        type="button"
                        className="button is-primary"
                        autoFocus
                        onClick={() => void handleFinish(true)}
                      >
                        <FolderOpen {...UI_ICON_PROPS} />
                        打开项目文件夹
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </footer>
        </div>
      )}
    </dialog>
  );
}
