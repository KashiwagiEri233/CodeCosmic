import { useEffect, useRef } from "react";
import { api } from "../lib/api";
import { ARCHITECTURE_TAB, isDirty, useApp } from "../store/app";

/** Keeps the assistant aware of the selected module and the file being edited. */
export function useAgentContextSync(): void {
  const workspaceId = useApp((s) => s.workspace?.workspaceId ?? null);
  const selectedNodeId = useApp((s) => s.selectedNodeId);
  const activeTab = useApp((s) => s.activeTab);
  const excludeActiveFile = useApp((s) => s.excludeActiveFile);
  const revision = useApp((s) => s.snapshot?.revision);
  const dirtyKey = useApp((s) =>
    Object.values(s.files)
      .filter(isDirty)
      .map((f) => f.path)
      .sort()
      .join("|"),
  );
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!workspaceId) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const { files } = useApp.getState();
      const unsavedFiles: Record<string, { path: string; lineCount: number; dirty: boolean }> = {};
      for (const file of Object.values(files)) {
        if (isDirty(file)) {
          unsavedFiles[file.path] = { path: file.path, lineCount: file.content.split("\n").length, dirty: true };
        }
      }
      void api
        .setAgentContext({
          workspaceId,
          graphRevision: revision,
          selectedNodeId,
          activeFilePath: activeTab !== ARCHITECTURE_TAB && !excludeActiveFile ? activeTab : null,
          unsavedFiles,
        })
        .catch(() => undefined);
    }, 250);
    return () => window.clearTimeout(timer.current);
  }, [workspaceId, selectedNodeId, activeTab, excludeActiveFile, revision, dirtyKey]);
}
