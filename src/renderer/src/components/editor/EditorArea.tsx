import { Network, X } from "lucide-react";
import { lazy, Suspense, useEffect } from "react";
import { FileIcon } from "../../lib/fileIcons";
import { UI_ICON_PROPS } from "../../lib/icons";
import { basename } from "../../lib/paths";
import { ARCHITECTURE_TAB, isDirty, useApp } from "../../store/app";
import { ArchitectureView } from "../architecture/ArchitectureView";

let preloadPromise: Promise<unknown> | null = null;
export function preloadCodeEditor(): Promise<unknown> {
  if (!preloadPromise) {
    preloadPromise = import("./CodeEditor");
  }
  return preloadPromise;
}

const CodeEditor = lazy(() => preloadCodeEditor() as Promise<typeof import("./CodeEditor")>);

export function EditorArea() {
  const tabs = useApp((s) => s.tabs);
  const activeTab = useApp((s) => s.activeTab);
  const hasFileTabs = tabs.length > 1;
  const isArchitecture = activeTab === ARCHITECTURE_TAB;

  // Warm up the code editor bundle in background right after workspace opens.
  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (win.requestIdleCallback) {
      const id = win.requestIdleCallback(() => void preloadCodeEditor(), { timeout: 600 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => void preloadCodeEditor(), 120);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="editor-area">
      <div className="tabs" role="tablist" aria-label="打开的标签页">
        {tabs.map((tab) => (
          <Tab key={tab} tab={tab} />
        ))}
        <div className="tabs-filler" />
      </div>
      <div className="editor-content">
        <div className="editor-pane" hidden={!isArchitecture}>
          <ArchitectureView visible={isArchitecture} />
        </div>
        {hasFileTabs && (
          <div className="editor-pane" hidden={isArchitecture}>
            <Suspense fallback={<div className="editor-loading">正在加载编辑器…</div>}>
              <CodeEditor />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}

function Tab({ tab }: { tab: string }) {
  const active = useApp((s) => s.activeTab === tab);
  const dirty = useApp((s) => isDirty(s.files[tab]));
  const setActiveTab = useApp((s) => s.setActiveTab);
  const closeTab = useApp((s) => s.closeTab);
  const isArch = tab === ARCHITECTURE_TAB;

  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      className={`tab${active ? " is-active" : ""}${isArch ? " is-pinned" : ""}${dirty ? " is-dirty" : ""}`}
      title={isArch ? "架构图 (Ctrl+1)" : tab}
      onClick={() => setActiveTab(tab)}
      onAuxClick={(e) => {
        if (e.button === 1 && !isArch) void closeTab(tab);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") setActiveTab(tab);
      }}
    >
      {isArch ? <Network {...UI_ICON_PROPS} /> : <FileIcon path={tab} size={14} />}
      <span className="tab-label">{isArch ? "Architecture" : basename(tab)}</span>
      {!isArch && (
        <button
          type="button"
          className="tab-close"
          aria-label={dirty ? "未保存，关闭标签页" : "关闭标签页"}
          onClick={(e) => {
            e.stopPropagation();
            void closeTab(tab);
          }}
        >
          <span className="tab-dirty" aria-hidden="true" />
          <X {...UI_ICON_PROPS} className="tab-x" />
        </button>
      )}
    </div>
  );
}
