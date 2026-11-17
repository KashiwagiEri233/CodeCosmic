import type { editor } from "monaco-editor";

/** Tracks the currently mounted code editor so menus can run editor commands. */
let current: editor.IStandaloneCodeEditor | null = null;

export function setActiveEditor(instance: editor.IStandaloneCodeEditor | null): void {
  current = instance;
}

export function getActiveEditor(): editor.IStandaloneCodeEditor | null {
  return current;
}

export function runEditorAction(actionId: string): void {
  const ed = current;
  if (!ed) return;
  ed.focus();
  if (actionId === "undo" || actionId === "redo") {
    ed.trigger("menu", actionId, null);
    return;
  }
  void ed.getAction(actionId)?.run();
}
