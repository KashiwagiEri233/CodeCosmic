import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

declare global {
  interface Window {
    MonacoEnvironment?: { getWorker(workerId: string, label: string): Worker };
  }
}

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

// Source files are opened one at a time without the full project, so cross-file
// type errors would be misleading. Keep syntax checking only and disable eager
// background syncing across closed/hidden models.
const tsNs =
  (monaco as unknown as { typescript?: any }).typescript ??
  (monaco.languages as unknown as { typescript?: any }).typescript;
if (tsNs) {
  const diag = { noSemanticValidation: true, noSyntaxValidation: false, noSuggestionDiagnostics: true };
  tsNs.typescriptDefaults?.setDiagnosticsOptions?.(diag);
  tsNs.javascriptDefaults?.setDiagnosticsOptions?.(diag);
  tsNs.typescriptDefaults?.setEagerModelSync?.(false);
  tsNs.javascriptDefaults?.setEagerModelSync?.(false);
  const compiler = {
    target: tsNs.ScriptTarget?.ESNext,
    allowNonTsExtensions: true,
    jsx: tsNs.JsxEmit?.Preserve,
    allowJs: true,
  };
  tsNs.typescriptDefaults?.setCompilerOptions?.(compiler);
}

monaco.editor.defineTheme("codecosmic-light", {
  base: "vs",
  inherit: true,
  rules: [
    { token: "comment", foreground: "8A93A6", fontStyle: "italic" },
    { token: "keyword", foreground: "6D4AFF" },
    { token: "string", foreground: "0F8A5F" },
    { token: "number", foreground: "C2410C" },
    { token: "type", foreground: "2563EB" },
    { token: "type.identifier", foreground: "2563EB" },
    { token: "delimiter", foreground: "64748B" },
  ],
  colors: {
    "editor.background": "#FFFFFF",
    "editor.foreground": "#1F2937",
    "editorLineNumber.foreground": "#B4BAC8",
    "editorLineNumber.activeForeground": "#5B5BF6",
    "editor.lineHighlightBackground": "#F5F6FC",
    "editor.lineHighlightBorder": "#00000000",
    "editor.selectionBackground": "#DCDDFE",
    "editor.inactiveSelectionBackground": "#ECEDFE",
    "editorCursor.foreground": "#5B5BF6",
    "editorIndentGuide.background1": "#EEF0F5",
    "editorIndentGuide.activeBackground1": "#D5D9E4",
    "editorWidget.background": "#FFFFFF",
    "editorWidget.border": "#E4E7EF",
    "editorGutter.background": "#FFFFFF",
    "scrollbarSlider.background": "#CBD2DE66",
    "scrollbarSlider.hoverBackground": "#AEB6C599",
    "scrollbarSlider.activeBackground": "#94A0B3AA",
    "editorOverviewRuler.border": "#00000000",
    "minimap.background": "#FBFBFD",
  },
});

export { monaco };
