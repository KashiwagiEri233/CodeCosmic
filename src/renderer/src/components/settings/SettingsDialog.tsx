import type { ModelCatalog, PlatformInfo, ProviderOption, SettingsTab } from "@shared/app";
import {
  Check,
  Database,
  FileText,
  Keyboard,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { toFriendlyError } from "../../lib/errors";
import { UI_ICON_PROPS } from "../../lib/icons";
import { setTheme, THEME_OPTIONS, useThemeId } from "../../lib/theme";
import { useApp } from "../../store/app";
import { ProviderEditor } from "./ProviderEditor";

const FEATURED_BUILTIN_ORDER = ["deepseek", "openai", "anthropic", "google"] as const;

const NAV_ITEMS: ReadonlyArray<{ id: SettingsTab; label: string; icon: typeof Database }> = [
  { id: "general", label: "通用设置", icon: SlidersHorizontal },
  { id: "models", label: "模型", icon: Database },
  { id: "about", label: "快捷键与关于", icon: Keyboard },
];

const SHORTCUTS: ReadonlyArray<{ keys: string; desc: string }> = [
  { keys: "Ctrl + O", desc: "打开项目文件夹" },
  { keys: "Ctrl + ,", desc: "打开设置" },
  { keys: "Ctrl + S", desc: "保存当前文件" },
  { keys: "Ctrl + Alt + S", desc: "保存全部已修改文件" },
  { keys: "Ctrl + Shift + E", desc: "切换到资源管理器" },
  { keys: "Ctrl + Shift + F", desc: "在项目中搜索" },
  { keys: "Ctrl + B", desc: "显示或隐藏侧边栏" },
  { keys: "Ctrl + J", desc: "显示或隐藏 Agent 面板" },
  { keys: "Ctrl + L", desc: "聚焦到问答输入框" },
  { keys: "Ctrl + 1", desc: "切换到架构图标签页" },
];

type EditorState =
  | { mode: "add" }
  | { mode: "edit"; providerId: string }
  | null;

export function SettingsDialog() {
  const open = useApp((s) => s.settingsOpen);
  const settingsTab = useApp((s) => s.settingsTab);
  const settings = useApp((s) => s.settings);
  const openSettings = useApp((s) => s.openSettings);
  const setSettingsTab = useApp((s) => s.setSettingsTab);
  const setSettings = useApp((s) => s.setSettings);
  const pushToast = useApp((s) => s.pushToast);
  const confirm = useApp((s) => s.confirm);
  const themeId = useThemeId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<ModelCatalog>({ providers: [], models: [] });
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo | null>(null);
  const [editor, setEditor] = useState<EditorState>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setEditor(null);
      if (!dialog.open) dialog.showModal();
      void Promise.all([api.getSettings(), api.listModels(), api.getPlatform()])
        .then(([curr, cat, plat]) => {
          setSettings(curr);
          setCatalog(cat);
          setPlatformInfo(plat);
        })
        .catch(() => undefined);
    } else if (dialog.open) {
      setEditor(null);
      dialog.close();
    }
  }, [open, setSettings]);

  const activeProvider = settings?.provider ?? null;
  const activeModelId = settings?.modelId ?? null;
  const smartArchitecture = settings?.smartArchitecture ?? true;
  const autoSaveArchitectureToProject = settings?.autoSaveArchitectureToProject ?? false;

  const activeProviderOption = useMemo(
    () => (activeProvider ? catalog.providers.find((p) => p.id === activeProvider) : undefined),
    [catalog.providers, activeProvider],
  );

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, ModelCatalog["models"]>();
    for (const m of catalog.models) {
      const list = map.get(m.provider);
      if (list) list.push(m);
      else map.set(m.provider, [m]);
    }
    return map;
  }, [catalog.models]);

  const visibleProviderCards = useMemo(() => {
    const featuredRank = new Map<string, number>(
      FEATURED_BUILTIN_ORDER.map((id, idx) => [id, idx]),
    );
    const builtins: ProviderOption[] = [];
    const customs: ProviderOption[] = [];

    for (const p of catalog.providers) {
      if (p.custom) {
        customs.push(p);
      } else if (p.configured || p.saved || p.id === activeProvider || featuredRank.has(p.id)) {
        builtins.push(p);
      }
    }

    builtins.sort((a, b) => {
      const ra = featuredRank.get(a.id) ?? 999;
      const rb = featuredRank.get(b.id) ?? 999;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });
    customs.sort((a, b) => a.name.localeCompare(b.name));
    return [...builtins, ...customs];
  }, [catalog.providers, activeProvider]);

  const configuredProviders = useMemo(
    () => catalog.providers.filter((p) => p.configured && (modelsByProvider.get(p.id)?.length ?? 0) > 0),
    [catalog.providers, modelsByProvider],
  );
  const unconfiguredProviders = useMemo(
    () => catalog.providers.filter((p) => !p.configured && (modelsByProvider.get(p.id)?.length ?? 0) > 0),
    [catalog.providers, modelsByProvider],
  );

  const activeProviderModels = useMemo(
    () => (activeProvider ? (modelsByProvider.get(activeProvider) ?? []) : []),
    [modelsByProvider, activeProvider],
  );

  const updateActiveSelection = async (
    nextProvider: string | null,
    nextModelId: string | null,
    nextSmart = smartArchitecture,
    nextAutoSave = autoSaveArchitectureToProject,
  ) => {
    try {
      const updated = await api.saveSettings({
        provider: nextProvider,
        modelId: nextModelId,
        smartArchitecture: nextSmart,
        autoSaveArchitectureToProject: nextAutoSave,
      });
      setSettings(updated);
    } catch (error) {
      const fe = toFriendlyError(error, "无法保存设置。");
      pushToast({ kind: "error", title: fe.title, detail: fe.detail });
    }
  };

  const handleActiveProviderChange = (nextId: string) => {
    if (!nextId) {
      void updateActiveSelection(null, null);
      return;
    }
    const list = modelsByProvider.get(nextId) ?? [];
    void updateActiveSelection(nextId, list[0]?.id ?? null);
  };

  const handleActivateProviderCard = (p: ProviderOption) => {
    const list = modelsByProvider.get(p.id) ?? [];
    const targetModel = list[0]?.id ?? null;
    void updateActiveSelection(p.id, targetModel);
    pushToast({ kind: "success", title: `已切换默认供应商为「${p.name}」` });
  };

  const handleDeleteProvider = async (p: ProviderOption) => {
    const confirmed = await confirm({
      title: p.custom ? `删除提供商「${p.name}」` : `清除「${p.name}」配置`,
      message: p.custom
        ? `将移除自定义提供商「${p.name}」及其保存的 API 密钥。`
        : `将清除「${p.name}」在本地保存的 API 密钥与自定义端点设置。`,
      buttons: [
        { id: "cancel", label: "取消" },
        { id: "delete", label: p.custom ? "删除" : "清除", variant: "danger" },
      ],
    });
    if (confirmed !== "delete") return;

    try {
      const res = await api.deleteProvider(p.id);
      setSettings(res.settings);
      setCatalog(res.catalog);
      pushToast({
        kind: "success",
        title: p.custom ? `已删除「${p.name}」` : `已清除「${p.name}」配置`,
      });
    } catch (error) {
      const fe = toFriendlyError(error, "无法删除提供商配置。");
      pushToast({ kind: "error", title: fe.title, detail: fe.detail });
    }
  };

  const handleOpenConfigFile = async () => {
    try {
      await api.openConfigFile();
    } catch (error) {
      const fe = toFriendlyError(error, "无法打开配置文件。");
      pushToast({ kind: "error", title: fe.title, detail: fe.detail });
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown") nextIdx = (idx + 1) % NAV_ITEMS.length;
    else if (e.key === "ArrowUp") nextIdx = (idx - 1 + NAV_ITEMS.length) % NAV_ITEMS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = NAV_ITEMS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextTab = NAV_ITEMS[nextIdx]!;
    setEditor(null);
    setSettingsTab(nextTab.id);
    const el = document.getElementById(`settings-tab-${nextTab.id}`);
    el?.focus();
  };

  return (
    <dialog
      ref={dialogRef}
      className="dialog settings-dialog"
      aria-labelledby="settings-dialog-title"
      {...({ closedby: editor ? "closerequest" : "any" } as Record<string, string>)}
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        setEditor(null);
        if (useApp.getState().settingsOpen) openSettings(false);
      }}
    >
      {open && (
        <div className="settings-shell">
          <header className="settings-topbar">
            <h2 id="settings-dialog-title" className="settings-topbar-title">
              设置
            </h2>
            <div className="settings-topbar-actions">
              <button
                type="button"
                className="settings-config-btn"
                onClick={() => void handleOpenConfigFile()}
              >
                <FileText {...UI_ICON_PROPS} />
                打开配置文件
              </button>
              <button
                type="button"
                className="icon-button is-small"
                aria-label="关闭设置"
                onClick={() => openSettings(false)}
              >
                <X {...UI_ICON_PROPS} />
              </button>
            </div>
          </header>

          <div className="settings-layout">
            <nav
              className="settings-nav"
              role="tablist"
              aria-orientation="vertical"
              aria-label="设置分类"
            >
              {NAV_ITEMS.map((item, idx) => {
                const Icon = item.icon;
                const active = settingsTab === item.id;
                return (
                  <button
                    key={item.id}
                    id={`settings-tab-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    className={`settings-nav-item${active ? " is-active" : ""}`}
                    onClick={() => {
                      setEditor(null);
                      setSettingsTab(item.id);
                    }}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  >
                    <Icon {...UI_ICON_PROPS} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <section
              className="settings-pane"
              role="tabpanel"
              aria-labelledby={`settings-tab-${settingsTab}`}
            >
              {settingsTab === "general" && (
                <div className="settings-section">
                  <div className="settings-pane-header">
                    <h3 className="settings-section-title">通用设置</h3>
                    <p className="settings-section-desc">调整界面配色方案与项目架构梳理偏好。</p>
                  </div>

                  <div className="field" role="radiogroup" aria-labelledby="settings-theme-label">
                    <div className="field-label-row">
                      <span id="settings-theme-label" className="field-label">
                        界面配色
                      </span>
                      <span className="field-hint">选择后立即生效</span>
                    </div>
                    <div className="theme-grid">
                      {THEME_OPTIONS.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={themeId === option.id}
                          data-theme={option.id}
                          className={`theme-card${themeId === option.id ? " is-selected" : ""}`}
                          onClick={() => setTheme(option.id)}
                        >
                          <span className="theme-preview" aria-hidden="true">
                            <span className="theme-preview-side">
                              <i />
                              <i />
                              <i />
                            </span>
                            <span className="theme-preview-main">
                              <i />
                              <i />
                              <i />
                            </span>
                          </span>
                          <span className="theme-card-name">
                            {option.label}
                            {themeId === option.id ? <Check {...UI_ICON_PROPS} /> : null}
                          </span>
                          <span className="theme-card-desc">{option.description}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={smartArchitecture}
                      onChange={(e) =>
                        void updateActiveSelection(activeProvider, activeModelId, e.target.checked)
                      }
                    />
                    <div>
                      <div className="checkbox-title">开启智能架构梳理</div>
                      <div className="checkbox-desc">
                        分析项目时提炼高层模块职责与架构概述；未配置模型或关闭时将根据目录与代码引用直接生成架构图。
                      </div>
                    </div>
                  </label>

                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={autoSaveArchitectureToProject}
                      onChange={(e) =>
                        void updateActiveSelection(
                          activeProvider,
                          activeModelId,
                          smartArchitecture,
                          e.target.checked,
                        )
                      }
                    />
                    <div>
                      <div className="checkbox-title">自动保存架构分析到项目目录</div>
                      <div className="checkbox-desc">
                        分析完成后自动写入项目内的 .codecosmic/architecture.json；即使不开启此项，本地也会自动保存分析结果并在下次打开时直接复用。
                      </div>
                    </div>
                  </label>
                </div>
              )}

              {settingsTab === "models" && editor && (
                <ProviderEditor
                  mode={editor.mode}
                  initialProviderId={editor.mode === "edit" ? editor.providerId : undefined}
                  providers={catalog.providers}
                  models={catalog.models}
                  activeProvider={activeProvider}
                  activeModelId={activeModelId}
                  onBack={() => setEditor(null)}
                  onSaved={(res) => {
                    setSettings(res.settings);
                    setCatalog(res.catalog);
                    setEditor(null);
                  }}
                />
              )}

              {settingsTab === "models" && !editor && (
                <div className="settings-section">
                  <div className="settings-pane-header">
                    <h3 className="settings-section-title">模型</h3>
                    <p className="settings-section-desc">
                      填入各提供商的 API 密钥即可使用其模型，支持保存多个内置或自定义供应商。
                    </p>
                  </div>

                  <div className="active-model-card">
                    <div className="active-model-header">
                      <span className="field-label">当前默认模型</span>
                      {activeProviderOption ? (
                        <span
                          className={`active-model-status${
                            activeProviderOption.configured ? " is-ready" : " is-missing"
                          }`}
                        >
                          <span className="provider-status-dot" aria-hidden="true" />
                          {activeProviderOption.configured ? "已就绪" : "尚未配置密钥"}
                        </span>
                      ) : (
                        <span className="field-hint">未选择</span>
                      )}
                    </div>
                    <div className="active-model-selects">
                      <select
                        aria-label="当前默认供应商"
                        value={activeProvider ?? ""}
                        onChange={(e) => handleActiveProviderChange(e.target.value)}
                      >
                        <option value="">自动选择可用模型</option>
                        {configuredProviders.length > 0 && (
                          <optgroup label="已配置供应商">
                            {configuredProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                                {p.custom ? "（自定义）" : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {unconfiguredProviders.length > 0 && (
                          <optgroup label="其他可用供应商">
                            {unconfiguredProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                                {p.custom ? "（自定义）" : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <select
                        aria-label="当前默认模型"
                        value={activeModelId ?? ""}
                        disabled={!activeProvider || activeProviderModels.length === 0}
                        onChange={(e) =>
                          void updateActiveSelection(activeProvider, e.target.value || null)
                        }
                      >
                        {activeProviderModels.length === 0 ? (
                          <option value="">请先选择供应商</option>
                        ) : (
                          activeProviderModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>

                  <div className="provider-list" role="list" aria-label="模型提供商列表">
                    {visibleProviderCards.map((p) => {
                      const count = modelsByProvider.get(p.id)?.length ?? 0;
                      const isActive = p.id === activeProvider;
                      const showMeta =
                        p.custom ||
                        Boolean(p.baseUrl && p.baseUrl !== p.defaultBaseUrl) ||
                        p.authSource === "env";
                      const metaParts: string[] = [];
                      if (p.custom && p.baseUrl) metaParts.push(p.baseUrl);
                      else if (p.baseUrl && p.baseUrl !== p.defaultBaseUrl) metaParts.push(p.baseUrl);
                      if (p.authSource === "env" && !p.hasSavedKey) metaParts.push("环境变量密钥");
                      if (count > 0 && (p.custom || p.customModels?.length)) {
                        metaParts.push(`${count} 个模型`);
                      }

                      return (
                        <div key={p.id} className="provider-card" role="listitem">
                          <div className="provider-card-main">
                            <div className="provider-card-title-row">
                              <span className="provider-card-name">{p.name}</span>
                              {p.custom && <span className="provider-tag">自定义</span>}
                              {isActive && <span className="provider-tag is-active">当前</span>}
                              {p.configured && (
                                <span
                                  className="provider-status-dot"
                                  title={
                                    p.authSource === "env" ? "已通过环境变量就绪" : "已配置可用"
                                  }
                                  aria-label="已配置"
                                />
                              )}
                            </div>
                            {showMeta && metaParts.length > 0 && (
                              <div className="provider-card-meta" title={metaParts.join(" · ")}>
                                {metaParts.join(" · ")}
                              </div>
                            )}
                          </div>
                          <div className="provider-card-actions">
                            {p.configured && !isActive && count > 0 && (
                              <button
                                type="button"
                                className="provider-link-btn"
                                onClick={() => handleActivateProviderCard(p)}
                              >
                                设为默认
                              </button>
                            )}
                            <button
                              type="button"
                              className="provider-action-btn"
                              onClick={() => setEditor({ mode: "edit", providerId: p.id })}
                            >
                              编辑
                            </button>
                            {(p.custom || p.saved) && (
                              <button
                                type="button"
                                className="provider-delete-btn"
                                onClick={() => void handleDeleteProvider(p)}
                              >
                                删除
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    <button
                      type="button"
                      className="provider-add-btn"
                      onClick={() => setEditor({ mode: "add" })}
                    >
                      <Plus {...UI_ICON_PROPS} />
                      添加模型提供商
                    </button>
                  </div>
                </div>
              )}

              {settingsTab === "about" && (
                <div className="settings-section">
                  <div className="settings-pane-header">
                    <h3 className="settings-section-title">快捷键与关于</h3>
                    <p className="settings-section-desc">常用键盘快捷键与桌面环境信息。</p>
                  </div>

                  <div className="shortcuts-card" aria-label="快捷键列表">
                    {SHORTCUTS.map((s) => (
                      <div key={s.keys} className="shortcut-row">
                        <span>{s.desc}</span>
                        <kbd className="shortcut-kbd">{s.keys}</kbd>
                      </div>
                    ))}
                  </div>

                  {platformInfo && (
                    <div className="about-card">
                      <div className="about-row">
                        <span>应用版本</span>
                        <code>CodeCosmic {platformInfo.versions.app || "0.1.0"}</code>
                      </div>
                      <div className="about-row">
                        <span>运行平台</span>
                        <code>{platformInfo.platform}</code>
                      </div>
                      {platformInfo.versions.electron && (
                        <div className="about-row">
                          <span>桌面内核</span>
                          <code>Electron {platformInfo.versions.electron}</code>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </dialog>
  );
}
