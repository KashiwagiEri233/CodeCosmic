import { useEffect } from "react";
import { ARCHITECTURE_TAB, useApp } from "../store/app";

/** Application-wide keyboard shortcuts. Editor-native keys (undo, find…) are left to the editor. */
export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const s = useApp.getState();
      const key = e.key.toLowerCase();
      const hasWorkspace = Boolean(s.workspace);

      const run = (fn: () => void) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      };

      if (key === "o" && !e.shiftKey) return run(() => void s.openFolderDialog());
      if (key === "," ) return run(() => s.openSettings(true));
      if (!hasWorkspace) return;

      if (key === "s" && e.altKey) return run(() => void s.saveAll());
      if (key === "s" && !e.shiftKey) return run(() => void s.saveFile());
      if (key === "w" && !e.shiftKey) return run(() => void s.closeTab(s.activeTab));
      if (key === "b" && !e.shiftKey && !e.altKey) return run(() => s.toggleSidebar());
      if (key === "e" && e.shiftKey) return run(() => s.setSidebarView("explorer"));
      if (key === "f" && e.shiftKey) return run(() => s.focusSearch());
      if (key === "l" && !e.shiftKey) return run(() => s.focusComposer());
      if (key === "j" && !e.shiftKey) return run(() => s.toggleAgent());
      if (key === "1" && !e.shiftKey) return run(() => s.setActiveTab(ARCHITECTURE_TAB));
      if (key === "v" && e.shiftKey) {
        const active = s.files[s.activeTab];
        if (!active || active.language !== "markdown") return;
        return run(() => s.cycleMarkdownView());
      }
      if (key === "tab") {
        return run(() => {
          const idx = s.tabs.indexOf(s.activeTab);
          const next = e.shiftKey ? idx - 1 + s.tabs.length : idx + 1;
          s.setActiveTab(s.tabs[next % s.tabs.length]!);
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);
}
