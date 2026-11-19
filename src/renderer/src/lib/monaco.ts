import * as monaco from "monaco-editor";
import "monaco-editor/nls/lang/zh-cn.js";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { isDarkTheme, readThemeColors, subscribeTheme } from "./theme";
import { localizeEditorContextMenu } from "./monacoLocalization";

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

const hex = (value: string) => value.replace("#", "");
const withAlpha = (value: string, alpha: string) => (/^#[0-9a-f]{6}$/i.test(value) ? value + alpha : value);

/** (Re)defines the editor theme from the colours of the active scheme. */
export function applyEditorTheme(): void {
  const c = readThemeColors();
  monaco.editor.defineTheme("codecosmic", {
    base: isDarkTheme() ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: hex(c.synComment), fontStyle: "italic" },
      { token: "keyword", foreground: hex(c.synKeyword) },
      { token: "string", foreground: hex(c.synString) },
      { token: "number", foreground: hex(c.synNumber) },
      { token: "type", foreground: hex(c.synType) },
      { token: "type.identifier", foreground: hex(c.synType) },
      { token: "delimiter", foreground: hex(c.synDelimiter) },
    ],
    colors: {
      "editor.background": c.bgSurface,
      "editor.foreground": c.editorFg,
      "editorLineNumber.foreground": c.editorLineno,
      "editorLineNumber.activeForeground": c.accent,
      "editor.lineHighlightBackground": c.editorLineHl,
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": c.editorSelection,
      "editor.inactiveSelectionBackground": c.editorSelectionInactive,
      "editorCursor.foreground": c.accent,
      "editorIndentGuide.background1": c.editorIndent,
      "editorIndentGuide.activeBackground1": c.editorIndentActive,
      "editorWidget.background": c.bgSurface,
      "editorWidget.border": c.border,
      "editorGutter.background": c.bgSurface,
      "scrollbarSlider.background": withAlpha(c.textMuted, "44"),
      "scrollbarSlider.hoverBackground": withAlpha(c.textMuted, "88"),
      "scrollbarSlider.activeBackground": withAlpha(c.textMuted, "bb"),
      "editorOverviewRuler.border": "#00000000",
      "minimap.background": c.bgCanvas,
    },
  });
  monaco.editor.setTheme("codecosmic");
}

applyEditorTheme();
localizeEditorContextMenu();
subscribeTheme(applyEditorTheme);

export { monaco };
