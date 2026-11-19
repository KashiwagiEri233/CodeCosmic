import { useEffect } from "react";
import { AgentPanel } from "./components/agent/AgentPanel";
import { ActivityBar } from "./components/layout/ActivityBar";
import { ConfirmDialog } from "./components/layout/ConfirmDialog";
import { Resizer } from "./components/layout/Resizer";
import { StatusBar } from "./components/layout/StatusBar";
import { TitleBar } from "./components/layout/TitleBar";
import { Toasts } from "./components/layout/Toasts";
import { EditorArea, preloadCodeEditor } from "./components/editor/EditorArea";
import { OnboardingWizard } from "./components/onboarding/OnboardingWizard";
import { Sidebar } from "./components/sidebar/Sidebar";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { Welcome } from "./components/welcome/Welcome";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useAgentContextSync } from "./hooks/useAgentContextSync";
import { api } from "./lib/api";
import { useApp } from "./store/app";

export function App() {
  const workspace = useApp((s) => s.workspace);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const agentOpen = useApp((s) => s.agentOpen);
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const agentWidth = useApp((s) => s.agentWidth);
  const setSidebarWidth = useApp((s) => s.setSidebarWidth);
  const setAgentWidth = useApp((s) => s.setAgentWidth);

  useEffect(() => {
    void useApp.getState().init();
    const offAnalysis = api.onAnalysisProgress((e) => useApp.getState().handleAnalysisEvent(e));
    const offAgent = api.onAgentEvent((e) => useApp.getState().handleAgentEvent(e));
    const timer = window.setTimeout(() => void preloadCodeEditor(), 250);
    return () => {
      window.clearTimeout(timer);
      offAnalysis();
      offAgent();
    };
  }, []);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const files = Object.values(useApp.getState().files);
      if (files.some((f) => !f.loading && f.content !== f.savedContent)) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  useGlobalShortcuts();
  useAgentContextSync();

  const showSidebar = Boolean(workspace) && sidebarOpen;
  const showAgent = Boolean(workspace) && agentOpen;

  return (
    <div className="app">
      <TitleBar />
      <div className="workbench">
        {workspace && <ActivityBar />}
        {showSidebar && (
          <>
            <aside className="sidebar" style={{ width: sidebarWidth }} aria-label="侧边栏">
              <Sidebar />
            </aside>
            <Resizer
              ariaLabel="调整侧边栏宽度"
              onResize={(dx) => setSidebarWidth(useApp.getState().sidebarWidth + dx)}
            />
          </>
        )}
        <main className="main-area">{workspace ? <EditorArea /> : <Welcome />}</main>
        {showAgent && (
          <>
            <Resizer
              ariaLabel="调整助手面板宽度"
              onResize={(dx) => setAgentWidth(useApp.getState().agentWidth - dx)}
            />
            <aside className="agent-panel" style={{ width: agentWidth }} aria-label="CodeCosmic Agent">
              <AgentPanel />
            </aside>
          </>
        )}
      </div>
      <StatusBar />
      <OnboardingWizard />
      <SettingsDialog />
      <ConfirmDialog />
      <Toasts />
    </div>
  );
}
