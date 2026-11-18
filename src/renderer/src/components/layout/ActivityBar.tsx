import { Files, Orbit, Search, Settings } from "lucide-react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { useApp } from "../../store/app";

export function ActivityBar() {
  const sidebarView = useApp((s) => s.sidebarView);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const agentOpen = useApp((s) => s.agentOpen);
  const setSidebarView = useApp((s) => s.setSidebarView);
  const toggleAgent = useApp((s) => s.toggleAgent);
  const openSettings = useApp((s) => s.openSettings);

  const item = (view: "explorer" | "search", label: string, shortcut: string, Icon: typeof Files) => {
    const active = sidebarOpen && sidebarView === view;
    return (
      <button
        type="button"
        className={`activity-item${active ? " is-active" : ""}`}
        aria-pressed={active}
        aria-label={label}
        title={`${label} (${shortcut})`}
        onClick={() => setSidebarView(view)}
      >
        <Icon {...UI_ICON_PROPS} />
      </button>
    );
  };

  return (
    <nav className="activity-bar" aria-label="视图切换">
      <div className="activity-group">
        {item("explorer", "资源管理器", "Ctrl+Shift+E", Files)}
        {item("search", "搜索", "Ctrl+Shift+F", Search)}
      </div>
      <div className="activity-group">
        <button
          type="button"
          className={`activity-item${agentOpen ? " is-active" : ""}`}
          aria-pressed={agentOpen}
          aria-label="CodeCosmic Agent"
          title="CodeCosmic Agent (Ctrl+J)"
          onClick={() => toggleAgent()}
        >
          <Orbit {...UI_ICON_PROPS} />
        </button>
        <button
          type="button"
          className="activity-item"
          aria-label="设置"
          title="设置 (Ctrl+,)"
          onClick={() => openSettings(true)}
        >
          <Settings {...UI_ICON_PROPS} />
        </button>
      </div>
    </nav>
  );
}
