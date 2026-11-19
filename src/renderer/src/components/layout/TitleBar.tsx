import { Loader2, PanelLeft, PanelRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, platform } from "../../lib/api";
import { runEditorAction } from "../../lib/editorRegistry";
import { UI_ICON_PROPS } from "../../lib/icons";
import { ARCHITECTURE_TAB, isDirty, useApp } from "../../store/app";
import { Logo } from "../common/Logo";

interface MenuItem {
  label?: string;
  shortcut?: string;
  disabled?: boolean;
  separator?: boolean;
  run?: () => void;
}

interface MenuDef {
  id: string;
  label: string;
  items: () => MenuItem[];
}

export function TitleBar() {
  const workspace = useApp((s) => s.workspace);
  const analysis = useApp((s) => s.analysis);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const agentOpen = useApp((s) => s.agentOpen);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointer = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  const s = useApp.getState;
  const hasWs = Boolean(workspace);

  const menus: MenuDef[] = [
    {
      id: "file",
      label: "文件",
      items: () => {
        const st = s();
        const recent = st.recent.filter((r) => r.workspaceId !== st.workspace?.workspaceId).slice(0, 5);
        return [
          { label: "打开文件夹…", shortcut: "Ctrl+O", run: () => void st.openFolderDialog() },
          ...(recent.length ? [{ separator: true } as MenuItem] : []),
          ...recent.map((r) => ({ label: `最近：${r.name}`, run: () => void st.openWorkspace(r.rootPath) })),
          { separator: true },
          {
            label: "保存",
            shortcut: "Ctrl+S",
            disabled: !isDirty(st.files[st.activeTab]),
            run: () => void st.saveFile(),
          },
          {
            label: "全部保存",
            shortcut: "Ctrl+Alt+S",
            disabled: !Object.values(st.files).some(isDirty),
            run: () => void st.saveAll(),
          },
          { separator: true },
          {
            label: "关闭标签页",
            shortcut: "Ctrl+W",
            disabled: st.activeTab === ARCHITECTURE_TAB,
            run: () => void st.closeTab(st.activeTab),
          },
          { label: "关闭项目", disabled: !st.workspace, run: () => void st.closeWorkspace() },
          { separator: true },
          { label: "初始化向导…", run: () => st.openOnboarding(true, "theme") },
          { label: "设置…", shortcut: "Ctrl+,", run: () => st.openSettings(true) },
        ];
      },
    },
    {
      id: "edit",
      label: "编辑",
      items: () => {
        const st = s();
        const inEditor = st.activeTab !== ARCHITECTURE_TAB;
        return [
          { label: "撤销", shortcut: "Ctrl+Z", disabled: !inEditor, run: () => runEditorAction("undo") },
          { label: "重做", shortcut: "Ctrl+Y", disabled: !inEditor, run: () => runEditorAction("redo") },
          { separator: true },
          { label: "查找", shortcut: "Ctrl+F", disabled: !inEditor, run: () => runEditorAction("actions.find") },
          {
            label: "替换",
            shortcut: "Ctrl+H",
            disabled: !inEditor,
            run: () => runEditorAction("editor.action.startFindReplaceAction"),
          },
          { separator: true },
          { label: "在项目中搜索", shortcut: "Ctrl+Shift+F", disabled: !st.workspace, run: () => st.focusSearch() },
        ];
      },
    },
    {
      id: "view",
      label: "视图",
      items: () => {
        const st = s();
        return [
          { label: "架构图", shortcut: "Ctrl+1", disabled: !st.workspace, run: () => st.setActiveTab(ARCHITECTURE_TAB) },
          { separator: true },
          { label: "资源管理器", shortcut: "Ctrl+Shift+E", disabled: !st.workspace, run: () => st.setSidebarView("explorer") },
          { label: "搜索", shortcut: "Ctrl+Shift+F", disabled: !st.workspace, run: () => st.focusSearch() },
          {
            label: st.sidebarOpen ? "隐藏侧边栏" : "显示侧边栏",
            shortcut: "Ctrl+B",
            disabled: !st.workspace,
            run: () => st.toggleSidebar(),
          },
          {
            label: st.agentOpen ? "隐藏 Agent 面板" : "显示 Agent 面板",
            shortcut: "Ctrl+J",
            disabled: !st.workspace,
            run: () => st.toggleAgent(),
          },
          { separator: true },
          {
            label: st.layoutDirection === "LR" ? "架构图改为纵向排列" : "架构图改为横向排列",
            disabled: !st.workspace,
            run: () => st.setLayoutDirection(st.layoutDirection === "LR" ? "TB" : "LR"),
          },
        ];
      },
    },
    {
      id: "project",
      label: "项目",
      items: () => {
        const st = s();
        const running = st.analysis.status === "running";
        return [
          {
            label: "保存架构分析到项目",
            disabled: !st.workspace || !st.snapshot || running || st.savingSnapshot,
            run: () => void st.saveArchitectureToProject(),
          },
          {
            label: "重新分析架构",
            disabled: !st.workspace || running,
            run: () => void st.runAnalysis({ force: true }),
          },
          { label: "停止分析", disabled: !running, run: () => void st.cancelAnalysis() },
          { separator: true },
          { label: "刷新文件列表", disabled: !st.workspace, run: () => void st.refreshTree() },
          {
            label: "在系统文件夹中显示",
            disabled: !st.workspace,
            run: () => {
              const ws = st.workspace;
              if (ws) void api.revealInFolder(ws.workspaceId).catch(() => undefined);
            },
          },
          { separator: true },
          { label: "新建对话", disabled: !st.workspace, run: () => void st.resetConversation() },
        ];
      },
    },
  ];

  const isMac = platform === "darwin";

  return (
    <header className={`titlebar${isMac ? " is-mac" : ""}`} ref={barRef}>
      <div className="titlebar-left">
        {!isMac && (
          <div className="titlebar-brand">
            <Logo size={20} />
            <span>CodeCosmic</span>
          </div>
        )}
        <nav className="menubar" aria-label="主菜单">
          {menus.map((menu) => (
            <div key={menu.id} className="menubar-entry">
              <button
                type="button"
                className={`menubar-button${openMenu === menu.id ? " is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={openMenu === menu.id}
                onClick={() => setOpenMenu(openMenu === menu.id ? null : menu.id)}
                onPointerEnter={() => openMenu && setOpenMenu(menu.id)}
              >
                {menu.label}
              </button>
              {openMenu === menu.id && (
                <div className="menu" role="menu">
                  {menu.items().map((item, i) =>
                    item.separator ? (
                      <div key={`sep-${i}`} className="menu-separator" role="separator" />
                    ) : (
                      <button
                        key={item.label}
                        type="button"
                        role="menuitem"
                        className="menu-item"
                        disabled={item.disabled}
                        onClick={() => {
                          setOpenMenu(null);
                          item.run?.();
                        }}
                      >
                        <span>{item.label}</span>
                        {item.shortcut && <kbd>{item.shortcut}</kbd>}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          ))}
        </nav>
      </div>

      <div className="titlebar-center">
        {workspace ? (
          <div className="titlebar-project" title={workspace.rootPath}>
            <span className="titlebar-project-name">{workspace.name}</span>
            {analysis.status === "running" && (
              <span className="titlebar-status">
                <Loader2 {...UI_ICON_PROPS} className="spin" /> 正在分析
              </span>
            )}
          </div>
        ) : (
          <span className="titlebar-muted">CodeCosmic IDE</span>
        )}
      </div>

      <div className="titlebar-right">
        {hasWs && (
          <>
            <button
              type="button"
              className={`icon-button${sidebarOpen ? " is-active" : ""}`}
              aria-label="切换侧边栏"
              title="切换侧边栏 (Ctrl+B)"
              onClick={() => useApp.getState().toggleSidebar()}
            >
              <PanelLeft {...UI_ICON_PROPS} />
            </button>
            <button
              type="button"
              className={`icon-button${agentOpen ? " is-active" : ""}`}
              aria-label="切换 Agent 面板"
              title="切换 Agent 面板 (Ctrl+J)"
              onClick={() => useApp.getState().toggleAgent()}
            >
              <PanelRight {...UI_ICON_PROPS} />
            </button>
          </>
        )}
        {!isMac && <div className="titlebar-controls-space" />}
      </div>
    </header>
  );
}
