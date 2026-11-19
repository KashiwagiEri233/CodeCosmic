import type { editor } from "monaco-editor";
import { Uri } from "monaco-editor";
import { ARCHITECTURE_TAB, useApp } from "../store/app";

/** Tracks the currently mounted code editor so menus can run editor commands. */
let current: editor.IStandaloneCodeEditor | null = null;

export function setActiveEditor(instance: editor.IStandaloneCodeEditor | null): void {
  current = instance;
}

export function getActiveEditor(): editor.IStandaloneCodeEditor | null {
  return current;
}

function currentModelUri(path: string): string {
  return Uri.parse(path.replace(/\\/g, "/")).toString();
}

export interface EditorSelectionSnapshot {
  content: string;
  startLine: number;
  endLine: number;
}

export function getEditorSelection(): EditorSelectionSnapshot | null {
  const model = current?.getModel();
  const selection = current?.getSelection();
  if (!current || !model || !selection || selection.isEmpty()) return null;
  const state = useApp.getState();
  if (state.activeTab === ARCHITECTURE_TAB) return null;
  if (model.uri.toString() !== currentModelUri(state.activeTab)) return null;
  const content = model.getValueInRange(selection);
  if (!content.trim()) return null;
  return {
    content,
    startLine: selection.startLineNumber,
    endLine: selection.endLineNumber,
  };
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
