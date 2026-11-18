import { AlertCircle, ChevronRight, Loader2, Network, Save } from "lucide-react";
import type { editor } from "monaco-editor";
import { useEffect, useMemo, useRef, useState } from "react";
import { setActiveEditor } from "../../lib/editorRegistry";
import { FileIcon } from "../../lib/fileIcons";
import { UI_ICON_PROPS } from "../../lib/icons";
import { monaco } from "../../lib/monaco";
import { ARCHITECTURE_TAB, isDirty, useApp } from "../../store/app";

const EDITOR_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  theme: "codecosmic",
  fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace",
  fontSize: 13,
  lineHeight: 21,
  fontLigatures: true,
  minimap: { enabled: true, renderCharacters: false, maxColumn: 80 },
  smoothScrolling: true,
  cursorBlinking: "smooth",
  cursorSmoothCaretAnimation: "on",
  renderLineHighlight: "all",
  scrollBeyondLastLine: false,
  padding: { top: 10, bottom: 10 },
  automaticLayout: true,
  tabSize: 2,
  autoIndent: "full",
  bracketPairColorization: { enabled: true },
  guides: { bracketPairs: "active", indentation: true },
  stickyScroll: { enabled: true },
};

export default function CodeEditor() {
  const activeTab = useApp((s) => s.activeTab);
  const file = useApp((s) => s.files[s.activeTab]);
  const reveal = useApp((s) => s.reveal);
  const snapshot = useApp((s) => s.snapshot);
  const updateContent = useApp((s) => s.updateContent);
  const setCursor = useApp((s) => s.setCursor);
  const saveFile = useApp((s) => s.saveFile);
  const focusNode = useApp((s) => s.focusNode);
  const tabs = useApp((s) => s.tabs);
  const files = useApp((s) => s.files);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const decorations = useRef<editor.IEditorDecorationsCollection | null>(null);
  const viewStates = useRef<Map<string, editor.ICodeEditorViewState | null>>(new Map());
  const activeModelPath = useRef<string | null>(null);
  const lastSyncedContent = useRef<string | null>(null);
  const suppressChange = useRef(false);
  const appliedReveal = useRef(0);
  const lastShown = useRef<string | null>(null);
  const [mounted, setMounted] = useState(false);

  // Keep showing the previous file while a newly opened one is loading, so the
  // editor model is created directly with the file's content.
  let displayed = file && !file.loading && !file.error ? file : null;
  if (!displayed && lastShown.current) {
    const prev = files[lastShown.current];
    if (prev && !prev.loading && !prev.error) displayed = prev;
  }
  if (displayed) lastShown.current = displayed.path;

  // Create the code editor instance synchronously once on mount so it initializes
  // in parallel with the first file read instead of waiting for file content.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const instance = monaco.editor.create(host, {
      ...EDITOR_OPTIONS,
      model: null,
    });
    editorRef.current = instance;
    setActiveEditor(instance);
    decorations.current = instance.createDecorationsCollection();

    const cursorSub = instance.onDidChangeCursorPosition((e) => {
      setCursor({ line: e.position.lineNumber, column: e.position.column });
    });
    const focusSub = instance.onDidFocusEditorText(() => {
      setActiveEditor(instance);
    });
    const changeSub = instance.onDidChangeModelContent(() => {
      if (suppressChange.current) return;
      const targetPath = activeModelPath.current;
      if (targetPath && !useApp.getState().files[targetPath]?.loading) {
        const nextValue = instance.getValue();
        lastSyncedContent.current = nextValue;
        updateContent(targetPath, nextValue);
      }
    });

    setMounted(true);

    return () => {
      cursorSub.dispose();
      focusSub.dispose();
      changeSub.dispose();
      decorations.current?.clear();
      decorations.current = null;
      activeModelPath.current = null;
      editorRef.current = null;
      setActiveEditor(null);
      instance.dispose();
    };
  }, [setCursor, updateContent]);

  // Dispose editor models & saved view states of closed tabs so reopening starts fresh.
  useEffect(() => {
    const openUris = new Set(tabs.map((t) => monaco.Uri.parse(normalizePath(t)).toString()));
    for (const model of monaco.editor.getModels()) {
      if (!openUris.has(model.uri.toString())) {
        model.dispose();
      }
    }
    const openSet = new Set(tabs);
    for (const cachedPath of viewStates.current.keys()) {
      if (!openSet.has(cachedPath)) {
        viewStates.current.delete(cachedPath);
      }
    }
  }, [tabs]);

  // Synchronize displayed file model and view state directly into Monaco.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !mounted || !displayed) return;

    const uri = monaco.Uri.parse(normalizePath(displayed.path));
    let model = monaco.editor.getModel(uri);
    if (!model) {
      model = monaco.editor.createModel(displayed.content, displayed.language, uri);
    } else {
      if (model.getLanguageId() !== displayed.language) {
        monaco.editor.setModelLanguage(model, displayed.language);
      }
      if (displayed.content !== lastSyncedContent.current && model.getValue() !== displayed.content) {
        suppressChange.current = true;
        model.setValue(displayed.content);
        suppressChange.current = false;
      }
    }
    lastSyncedContent.current = displayed.content;

    const switchedModel = ed.getModel() !== model;
    if (switchedModel) {
      if (activeModelPath.current) {
        viewStates.current.set(activeModelPath.current, ed.saveViewState());
      }
      ed.setModel(model);
      activeModelPath.current = displayed.path;
      const savedState = viewStates.current.get(displayed.path);
      if (savedState) {
        ed.restoreViewState(savedState);
      }
    }

    if (switchedModel || activeTab !== ARCHITECTURE_TAB) {
      ed.layout();
    }
  }, [mounted, activeTab, displayed?.path, displayed?.content, displayed?.language]);

  // Ensure layout updates cleanly whenever switching back from the Architecture tab.
  useEffect(() => {
    if (activeTab !== ARCHITECTURE_TAB && editorRef.current) {
      editorRef.current.layout();
    }
  }, [activeTab]);

  // Apply pending "go to line" requests once the target file is loaded.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !mounted || !reveal || !file || file.loading || file.error) return;
    if (reveal.path !== activeTab || appliedReveal.current === reveal.nonce) return;
    const model = ed.getModel();
    if (!model || displayed?.path !== activeTab) return;
    appliedReveal.current = reveal.nonce;
    const lineCount = model.getLineCount();
    const start = Math.min(reveal.startLine, lineCount);
    const end = Math.min(Math.max(reveal.endLine, start), lineCount);
    ed.revealLinesInCenter(start, end, monaco.editor.ScrollType.Smooth);
    ed.setSelection(new monaco.Selection(start, 1, start, 1));
    decorations.current?.set([
      {
        range: new monaco.Range(start, 1, end, model.getLineMaxColumn(end)),
        options: { isWholeLine: true, className: "line-reveal", linesDecorationsClassName: "line-reveal-gutter" },
      },
    ]);
    ed.focus();
    const t = window.setTimeout(() => decorations.current?.clear(), 2600);
    return () => window.clearTimeout(t);
  }, [reveal, file, activeTab, mounted, displayed?.path]);

  const relatedNode = useMemo(() => {
    if (!snapshot || !file) return null;
    return (
      snapshot.nodes.find((n) => n.path === file.path || n.locations.some((l) => l.path === file.path)) ?? null
    );
  }, [snapshot, file]);

  if (!file) return null;
  const segments = file.path.split("/");
  const dirty = isDirty(file);

  return (
    <div className="code-editor">
      <div className="breadcrumbs">
        <div className="breadcrumb-path">
          {segments.map((seg, i) => (
            <span key={`${seg}-${i}`} className="breadcrumb-seg">
              {i === segments.length - 1 ? <FileIcon path={file.path} size={13} /> : null}
              <span className={i === segments.length - 1 ? "is-current" : undefined}>{seg}</span>
              {i < segments.length - 1 && <ChevronRight {...UI_ICON_PROPS} className="breadcrumb-sep" />}
            </span>
          ))}
        </div>
        <div className="breadcrumb-actions">
          {relatedNode && (
            <button
              type="button"
              className="chip-button"
              onClick={() => focusNode(relatedNode.id)}
              title="在架构图中查看此文件所属模块"
            >
              <Network {...UI_ICON_PROPS} /> {relatedNode.label}
            </button>
          )}
          {file.saving ? (
            <span className="save-state">
              <Loader2 {...UI_ICON_PROPS} className="spin" /> 正在保存
            </span>
          ) : dirty ? (
            <button type="button" className="chip-button is-accent" onClick={() => void saveFile(file.path)} title="保存 (Ctrl+S)">
              <Save {...UI_ICON_PROPS} /> 保存
            </button>
          ) : null}
        </div>
      </div>

      <div className="code-editor-body">
        {file.error ? (
          <div className="editor-message">
            <AlertCircle {...UI_ICON_PROPS} className="text-danger" />
            <p>{file.error}</p>
          </div>
        ) : null}
        {file.loading && (
          <div className="editor-loading">
            <Loader2 {...UI_ICON_PROPS} className="spin" /> 正在打开文件…
          </div>
        )}
        <div className="code-editor-host" hidden={Boolean(file.error) || !displayed}>
          <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
        </div>
      </div>
    </div>
  );
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}
