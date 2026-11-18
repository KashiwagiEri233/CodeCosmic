import type { ModelCatalog } from "@shared/app";
import { Check, CheckCircle2, KeyRound, Loader2, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { toFriendlyError } from "../../lib/errors";
import { setTheme, THEME_OPTIONS, useThemeId } from "../../lib/theme";
import { useApp } from "../../store/app";

export function SettingsDialog() {
  const open = useApp((s) => s.settingsOpen);
  const settings = useApp((s) => s.settings);
  const openSettings = useApp((s) => s.openSettings);
  const setSettings = useApp((s) => s.setSettings);
  const pushToast = useApp((s) => s.pushToast);
  const themeId = useThemeId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<ModelCatalog>({ providers: [], models: [] });
  const [provider, setProvider] = useState<string>("");
  const [modelId, setModelId] = useState<string>("");
  const [apiKey, setApiKey] = useState<string>("");
  const [clearKey, setClearKey] = useState(false);
  const [smartArchitecture, setSmartArchitecture] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      void Promise.all([api.getSettings(), api.listModels()])
        .then(([curr, cat]) => {
          setSettings(curr);
          setCatalog(cat);
          const nextProvider =
            curr.provider ??
            cat.providers.find((p) => p.configured)?.id ??
            cat.providers[0]?.id ??
            "";
          setProvider(nextProvider);
          const providerModels = cat.models.filter((m) => m.provider === nextProvider);
          const nextModel =
            curr.modelId && providerModels.some((m) => m.id === curr.modelId)
              ? curr.modelId
              : (providerModels[0]?.id ?? "");
          setModelId(nextModel);
          setSmartArchitecture(curr.smartArchitecture);
          setApiKey("");
          setClearKey(false);
        })
        .catch(() => undefined);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, setSettings]);

  const modelsForProvider = useMemo(
    () => catalog.models.filter((m) => m.provider === provider),
    [catalog.models, provider],
  );

  const selectedProviderInfo = useMemo(
    () => catalog.providers.find((p) => p.id === provider),
    [catalog.providers, provider],
  );

  const handleProviderChange = (nextProvider: string) => {
    setProvider(nextProvider);
    const list = catalog.models.filter((m) => m.provider === nextProvider);
    setModelId(list[0]?.id ?? "");
    setApiKey("");
    setClearKey(false);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.saveSettings({
        provider: provider || null,
        modelId: modelId || null,
        apiKey: clearKey ? "" : apiKey.trim() ? apiKey.trim() : undefined,
        smartArchitecture,
      });
      setSettings(updated);
      openSettings(false);
      pushToast({ kind: "success", title: "设置已保存" });
    } catch (error) {
      const fe = toFriendlyError(error, "无法保存设置。");
      pushToast({ kind: "error", title: fe.title, detail: fe.detail });
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="dialog settings-dialog"
      aria-labelledby="settings-dialog-title"
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        if (useApp.getState().settingsOpen) openSettings(false);
      }}
    >
      {open && (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
        >
          <div className="dialog-header">
            <div className="dialog-header-title">
              <Sparkles size={17} className="text-accent" />
              <h2 id="settings-dialog-title" className="dialog-title">
                AI 与偏好设置
              </h2>
            </div>
            <button
              type="button"
              className="icon-button is-small"
              aria-label="关闭设置"
              onClick={() => openSettings(false)}
            >
              <X size={15} />
            </button>
          </div>

          <div className="settings-body">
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
                      {themeId === option.id ? <Check size={13} /> : null}
                    </span>
                    <span className="theme-card-desc">{option.description}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label htmlFor="settings-provider">AI 服务提供方</label>
              <select
                id="settings-provider"
                autoFocus
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value)}
              >
                {catalog.providers.length === 0 ? (
                  <option value="">暂无可用服务提供方</option>
                ) : (
                  catalog.providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.configured ? "（已就绪）" : ""}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="field">
              <label htmlFor="settings-model">对话与分析模型</label>
              <select
                id="settings-model"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                disabled={modelsForProvider.length === 0}
              >
                {modelsForProvider.length === 0 ? (
                  <option value="">当前提供方下无可选模型</option>
                ) : (
                  modelsForProvider.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="field">
              <div className="field-label-row">
                <label htmlFor="settings-apikey">访问密钥</label>
                {(selectedProviderInfo?.configured || (settings?.provider === provider && settings.hasApiKey)) &&
                  !clearKey && (
                    <span className="key-status">
                      <CheckCircle2 size={12} /> 已配置密钥
                    </span>
                  )}
              </div>
              <div className="field-input-row">
                <KeyRound size={14} className="field-input-icon" />
                <input
                  id="settings-apikey"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    clearKey
                      ? "保存后将清除已存储的密钥"
                      : selectedProviderInfo?.configured || (settings?.provider === provider && settings.hasApiKey)
                        ? "已保存密钥，如需更换请输入新密钥"
                        : "输入对应服务提供方的访问密钥"
                  }
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    if (e.target.value) setClearKey(false);
                  }}
                />
                {settings?.provider === provider && settings.hasApiKey && !clearKey && (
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
              <p className="field-hint">
                密钥仅加密保存在本机，用于架构梳理与 CodeCosmic Agent 问答。
              </p>
            </div>

            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={smartArchitecture}
                onChange={(e) => setSmartArchitecture(e.target.checked)}
              />
              <div>
                <div className="checkbox-title">开启智能架构梳理</div>
                <div className="checkbox-desc">
                  分析项目时提炼高层模块职责与架构概述；未配置模型或关闭时将根据目录与代码引用直接生成架构图。
                </div>
              </div>
            </label>
          </div>

          <div className="dialog-actions">
            <button type="button" className="button" onClick={() => openSettings(false)}>
              取消
            </button>
            <button type="submit" className="button is-primary" disabled={saving}>
              {saving ? <Loader2 size={14} className="spin" /> : null}
              保存设置
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
