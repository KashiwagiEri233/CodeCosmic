import Editor, { type OnMount } from "@monaco-editor/react";
import { AlertCircle, ChevronRight, Loader2, Network, Save } from "lucide-react";
import type { editor } from "monaco-editor";
import { useEffect, useMemo, useRef, useState } from "react";
import { setActiveEditor } from "../../lib/editorRegistry";
import { FileIcon } from "../../lib/fileIcons";
import { monaco } from "../../lib/monaco";
import { isDirty, useApp } from "../../store/app";

export default function CodeEditor() {
  const activeTab = useApp((s) => s.activeTab);
  const file = useApp((s) => s.files[s.activeTab]);
  const reveal = useApp((s) => s.reveal);
  const snapshot = useApp((s) => s.snapshot);
  const updateContent = useApp((s) => s.updateContent);
  const setCursor = useApp((s) => s.setCursor);
  const saveFile = useApp((s) => s.saveFile);
  const focusNode = useApp((s) => s.focusNode);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const decorations = useRef<editor.IEditorDecorationsCollection | null>(null);
  const appliedReveal = useRef(0);
  const [mounted, setMounted] = useState(false);
  const tabs = useApp((s) => s.tabs);
  const files = useApp((s) => s.files);
  const lastShown = useRef<string | null>(null);

  // Keep showing the previous file while a newly opened one is loading, so the
  // editor model is created directly with the file's content.
  let displayed = file && !file.loading && !file.error ? file : null;
  if (!displayed && lastShown.current) {
    const prev = files[lastShown.current];
    if (prev && !prev.loading && !prev.error) displayed = prev;
  }
  if (displayed) lastShown.current = displayed.path;

  // Dispose editor models of closed tabs so reopening starts from the saved file.
  useEffect(() => {
    const open = new Set(tabs.map((t) => monaco.Uri.parse(normalizePath(t)).toString()));
    for (const model of monaco.editor.getModels()) {
      if (!open.has(model.uri.toString())) model.dispose();
    }
  }, [tabs]);

  const relatedNode = useMemo(() => {
    if (!snapshot || !file) return null;
    return (
      snapshot.nodes.find((n) => n.path === file.path || n.locations.some((l) => l.path === file.path)) ?? null
    );
  }, [snapshot, file]);

  const handleMount: OnMount = (instance) => {
    editorRef.current = instance;
    setActiveEditor(instance);
    decorations.current = instance.createDecorationsCollection();
    instance.onDidChangeCursorPosition((e) => {
      setCursor({ line: e.position.lineNumber, column: e.position.column });
    });
    instance.onDidFocusEditorText(() => setActiveEditor(instance));
    setMounted(true);
  };

  useEffect(() => () => setActiveEditor(null), []);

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
              {i < segments.length - 1 && <ChevronRight size={12} className="breadcrumb-sep" />}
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
              <Network size={13} /> {relatedNode.label}
            </button>
          )}
          {file.saving ? (
            <span className="save-state">
              <Loader2 size={13} className="spin" /> 正在保存
            </span>
          ) : dirty ? (
            <button type="button" className="chip-button is-accent" onClick={() => void saveFile(file.path)} title="保存 (Ctrl+S)">
              <Save size={13} /> 保存
            </button>
          ) : null}
        </div>
      </div>

      <div className="code-editor-body">
        {file.error ? (
          <div className="editor-message">
            <AlertCircle size={28} className="text-danger" />
            <p>{file.error}</p>
          </div>
        ) : null}
        {file.loading && (
          <div className="editor-loading">
            <Loader2 size={16} className="spin" /> 正在打开文件…
          </div>
        )}
        {displayed && (
          <div className="code-editor-host" hidden={Boolean(file.error)}>
            <Editor
              path={normalizePath(displayed.path)}
              language={displayed.language}
              value={displayed.content}
              theme="codecosmic-light"
              onMount={handleMount}
              onChange={(value) => {
                const target = displayed;
                if (target && !useApp.getState().files[target.path]?.loading) {
                  updateContent(target.path, value ?? "");
                }
              }}
              loading={null}
              keepCurrentModel
              options={{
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
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}
