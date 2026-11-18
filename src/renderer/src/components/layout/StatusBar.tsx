import { AlertTriangle, CheckCircle2, GitBranch, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { languageLabel } from "../../lib/paths";
import { ARCHITECTURE_TAB, useApp } from "../../store/app";
import { stageLabel } from "../architecture/stages";

export function StatusBar() {
  const workspace = useApp((s) => s.workspace);
  const git = useApp((s) => s.git);
  const snapshot = useApp((s) => s.snapshot);
  const analysis = useApp((s) => s.analysis);
  const graphStale = useApp((s) => s.graphStale);
  const activeTab = useApp((s) => s.activeTab);
  const file = useApp((s) => s.files[s.activeTab]);
  const cursor = useApp((s) => s.cursor);
  const settings = useApp((s) => s.settings);
  const openSettings = useApp((s) => s.openSettings);
  const runAnalysis = useApp((s) => s.runAnalysis);
  const setActiveTab = useApp((s) => s.setActiveTab);

  const modelLabel = settings?.modelId ? settings.modelId : null;

  return (
    <footer className="statusbar">
      <div className="statusbar-group">
        {workspace && git?.isGitRepo && (
          <span className="statusbar-item" title={git.dirty ? "有未提交的更改" : "工作区干净"}>
            <GitBranch {...UI_ICON_PROPS} />
            {git.branch || "detached"}
            {git.dirty && <span className="statusbar-dot" aria-label="有未提交的更改" />}
          </span>
        )}
        {workspace && (
          <span className="statusbar-item">
            {workspace.languages.slice(0, 3).join(" · ") || "未识别语言"}
          </span>
        )}
        {workspace && (
          <>
            {analysis.status === "running" && (
              <button type="button" className="statusbar-item is-button" onClick={() => setActiveTab(ARCHITECTURE_TAB)}>
                <Loader2 {...UI_ICON_PROPS} className="spin" />
                {stageLabel(analysis.stage)} {Math.round(analysis.progress * 100)}%
              </button>
            )}
            {analysis.status === "done" && !graphStale && (
              <button
                type="button"
                className="statusbar-item is-button"
                onClick={() => setActiveTab(ARCHITECTURE_TAB)}
                title={
                  snapshot?.savedInProject
                    ? "已从项目目录加载保存的架构分析，无需重复分析"
                    : "架构分析已本地保存，下次打开直接复用"
                }
              >
                <CheckCircle2 {...UI_ICON_PROPS} className="text-success" />
                {snapshot?.savedInProject ? "架构已保存" : "架构图已就绪"}
              </button>
            )}
            {analysis.status !== "running" && graphStale && (
              <button
                type="button"
                className="statusbar-item is-button"
                onClick={() => void runAnalysis({ force: true })}
                title="代码已修改，当前展示已保存的架构图，点击重新分析"
              >
                <RefreshCw {...UI_ICON_PROPS} className="text-warning" />
                架构图待更新
              </button>
            )}
            {analysis.status === "error" && (
              <button type="button" className="statusbar-item is-button" onClick={() => setActiveTab(ARCHITECTURE_TAB)}>
                <AlertTriangle {...UI_ICON_PROPS} className="text-danger" />
                架构分析未完成
              </button>
            )}
          </>
        )}
      </div>
      <div className="statusbar-group">
        {activeTab !== ARCHITECTURE_TAB && file && (
          <>
            {cursor && (
              <span className="statusbar-item">
                行 {cursor.line}，列 {cursor.column}
              </span>
            )}
            <span className="statusbar-item">UTF-8</span>
            <span className="statusbar-item">{languageLabel(file.language)}</span>
          </>
        )}
        <button
          type="button"
          className="statusbar-item is-button"
          onClick={() => openSettings(true, "models")}
          title={
            settings?.provider && settings.modelId
              ? `${settings.provider} / ${settings.modelId}（点击配置）`
              : "AI 模型设置"
          }
        >
          <Sparkles {...UI_ICON_PROPS} />
          {modelLabel ? modelLabel : "AI 模型未设置"}
        </button>
      </div>
    </footer>
  );
}
