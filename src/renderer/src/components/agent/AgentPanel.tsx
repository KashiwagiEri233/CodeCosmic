import type { AgentCitation, AgentGraphAction } from "@shared/agent";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  FileCode,
  FolderGit2,
  Loader2,
  MessageSquarePlus,
  Network,
  Orbit,
  Plus,
  RotateCcw,
  Send,
  Settings,
  Square,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { basename, resolveWorkspacePath } from "../../lib/paths";
import { UI_ICON_PROPS } from "../../lib/icons";
import { ARCHITECTURE_TAB, useApp, type ChatMessage, type ToolStep } from "../../store/app";

const INLINE_CITATION_RE = /^([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L?(\d+))?)$/;

function parseInlineCitation(raw: string): { path: string; startLine: number; endLine: number } | null {
  const m = INLINE_CITATION_RE.exec(raw.trim());
  if (!m) return null;
  const path = m[1]!.replace(/\\/g, "/").replace(/^\.\//, "");
  const start = Number.parseInt(m[2] ?? m[4] ?? "", 10);
  const end = Number.parseInt(m[3] ?? m[5] ?? "", 10);
  if (!Number.isFinite(start) || start < 1) return null;
  return { path, startLine: start, endLine: Number.isFinite(end) && end >= start ? end : start };
}

function describeToolStep(step: ToolStep): string {
  const args = (step.args && typeof step.args === "object" ? step.args : {}) as Record<string, unknown>;
  switch (step.toolName) {
    case "read": {
      const p = typeof args.path === "string" ? basename(args.path) : "";
      return p ? `读取文件 ${p}` : "读取项目源码";
    }
    case "grep": {
      const pattern = typeof args.pattern === "string" ? args.pattern : "";
      return pattern ? `搜索代码 “${pattern.slice(0, 28)}”` : "搜索项目代码";
    }
    case "find": {
      const pattern = typeof args.pattern === "string" ? args.pattern : "";
      return pattern ? `查找文件 “${pattern.slice(0, 28)}”` : "查找项目文件";
    }
    case "get_architecture_overview":
      return "查看项目架构总览";
    case "get_node_details":
      return "查看模块职责与关联";
    case "highlight_graph":
      return "在架构图中标记相关模块";
    default:
      return "检索项目内容";
  }
}

function actionSummary(actions: AgentGraphAction[], nodeLabelById: Map<string, string>): string {
  const names: string[] = [];
  for (const act of actions) {
    if (act.type === "focusNode") {
      const label = nodeLabelById.get(act.nodeId);
      if (label && !names.includes(label)) names.push(label);
    } else if (act.type === "highlightNodes") {
      for (const id of act.nodeIds) {
        const label = nodeLabelById.get(id);
        if (label && !names.includes(label)) names.push(label);
      }
    }
  }
  if (names.length === 0) return "在架构图中查看高亮关联";
  if (names.length <= 2) return `在架构图中定位：${names.join("、")}`;
  return `在架构图中定位 ${names.slice(0, 2).join("、")} 等 ${names.length} 个模块`;
}

export function AgentPanel() {
  const workspace = useApp((s) => s.workspace);
  const snapshot = useApp((s) => s.snapshot);
  const selectedNodeId = useApp((s) => s.selectedNodeId);
  const activeTab = useApp((s) => s.activeTab);
  const excludeActiveFile = useApp((s) => s.excludeActiveFile);
  const messages = useApp((s) => s.messages);
  const agentBusy = useApp((s) => s.agentBusy);
  const composerDraft = useApp((s) => s.composerDraft);
  const attachedSnippets = useApp((s) => s.attachedSnippets);
  const composerFocusNonce = useApp((s) => s.composerFocusNonce);
  const allFiles = useApp((s) => s.allFiles);

  const selectNode = useApp((s) => s.selectNode);
  const setExcludeActiveFile = useApp((s) => s.setExcludeActiveFile);
  const setComposerDraft = useApp((s) => s.setComposerDraft);
  const removeCodeSnippet = useApp((s) => s.removeCodeSnippet);
  const retryAgent = useApp((s) => s.retryAgent);
  const askAgent = useApp((s) => s.askAgent);
  const stopAgent = useApp((s) => s.stopAgent);
  const resetConversation = useApp((s) => s.resetConversation);
  const openFile = useApp((s) => s.openFile);
  const applyGraphActions = useApp((s) => s.applyGraphActions);
  const openSettings = useApp((s) => s.openSettings);
  const focusNode = useApp((s) => s.focusNode);

  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const selectedNode = useMemo(
    () => snapshot?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [snapshot, selectedNodeId],
  );

  const nodeLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of snapshot?.nodes ?? []) map.set(n.id, n.label);
    return map;
  }, [snapshot]);

  const activeFilePath = activeTab !== ARCHITECTURE_TAB ? activeTab : null;

  useEffect(() => {
    if (composerFocusNonce > 0) {
      textareaRef.current?.focus();
    }
  }, [composerFocusNonce]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const suggestions = useMemo(() => {
    if (selectedNode) {
      return [
        `「${selectedNode.label}」的核心职责是什么？`,
        `「${selectedNode.label}」具体是如何实现的？`,
        `哪些模块与「${selectedNode.label}」存在依赖关系？`,
      ];
    }
    if (activeFilePath && !excludeActiveFile) {
      const name = basename(activeFilePath);
      return [
        `文件 ${name} 主要负责什么功能？`,
        `${name} 中的关键函数和调用流程是怎样的？`,
        `这个文件与项目中其他模块是如何协作的？`,
      ];
    }
    return [
      "这个项目的整体架构和主要模块是什么？",
      "核心业务流程在代码中是如何串联的？",
      "初次阅读这个项目，建议从哪些文件入手？",
    ];
  }, [selectedNode, activeFilePath, excludeActiveFile]);

  const handleSend = () => {
    const text = composerDraft.trim();
    if (!text || agentBusy) return;
    void askAgent(text);
  };

  if (!workspace) return null;

  return (
    <div className="agent-container">
      {/* Header */}
      <div className="panel-header">
        <div className="agent-title">
          <Orbit {...UI_ICON_PROPS} />
          <span className="panel-title">CodeCosmic Agent</span>
        </div>
        <div className="panel-actions">
          <button
            type="button"
            className="icon-button is-small"
            aria-label="新建对话"
            title="新建对话"
            disabled={messages.length === 0 && !agentBusy}
            onClick={() => void resetConversation()}
          >
            <RotateCcw {...UI_ICON_PROPS} />
          </button>
          <button
            type="button"
            className="icon-button is-small"
            aria-label="AI 模型设置"
            title="AI 模型设置"
            onClick={() => openSettings(true, "models")}
          >
            <Settings {...UI_ICON_PROPS} />
          </button>
        </div>
      </div>

      {/* Current context bar */}
      <div className="agent-context-bar" aria-label="当前对话上下文">
        <span className="agent-context-label">当前上下文</span>
        <div className="agent-context-chips">
          <span className="context-chip" title={workspace.rootPath}>
            <FolderGit2 {...UI_ICON_PROPS} /> {workspace.name}
          </span>
          {selectedNode && (
            <span className="context-chip is-accent" title={`选中模块：${selectedNode.label}`}>
              <button
                type="button"
                className="context-chip-main"
                onClick={() => focusNode(selectedNode.id)}
              >
                <Network {...UI_ICON_PROPS} /> {selectedNode.label}
              </button>
              <button
                type="button"
                className="context-chip-remove"
                aria-label="取消选中模块"
                onClick={() => selectNode(null)}
              >
                <X {...UI_ICON_PROPS} />
              </button>
            </span>
          )}
          {attachedSnippets.map((snippet) => (
            <span
              key={snippet.id}
              className="context-chip is-snippet"
              title={`${snippet.path}:${snippet.startLine}-${snippet.endLine}（${snippet.bufferState === "unsaved" ? "包含未保存修改" : "已保存内容"}）`}
            >
              <FileCode {...UI_ICON_PROPS} />
              {basename(snippet.path)}:{snippet.startLine}-{snippet.endLine}
              <button
                type="button"
                className="context-chip-remove"
                aria-label={`移除代码片段 ${basename(snippet.path)}`}
                onClick={() => removeCodeSnippet(snippet.id)}
              >
                <X {...UI_ICON_PROPS} />
              </button>
            </span>
          ))}
          {activeFilePath && !excludeActiveFile && (
            <span className="context-chip is-file" title={`当前文件：${activeFilePath}`}>
              <FileCode {...UI_ICON_PROPS} /> {basename(activeFilePath)}
              <button
                type="button"
                className="context-chip-remove"
                aria-label="不关联当前打开文件"
                onClick={() => setExcludeActiveFile(true)}
              >
                <X {...UI_ICON_PROPS} />
              </button>
            </span>
          )}
          {activeFilePath && excludeActiveFile && (
            <button
              type="button"
              className="context-chip is-muted"
              onClick={() => setExcludeActiveFile(false)}
              title="将当前打开的文件加入上下文"
            >
              <Plus {...UI_ICON_PROPS} /> 关联 {basename(activeFilePath)}
            </button>
          )}
        </div>
      </div>

      {/* Messages area */}
      <div className="agent-messages" ref={listRef}>
        {messages.length === 0 ? (
          <div className="agent-empty">
            <div className="agent-empty-icon">
              <Orbit {...UI_ICON_PROPS} />
            </div>
            <h3>探索项目架构与源码实现</h3>
            <p>
              结合当前仓库与选中的架构模块为你解答，所有关键结论均附带可跳转的源码文件与行号。
            </p>
            <div className="agent-suggestions">
              <div className="agent-suggestions-title">试试这样问：</div>
              {suggestions.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="suggestion-item"
                  onClick={() => void askAgent(q)}
                >
                  <MessageSquarePlus {...UI_ICON_PROPS} />
                  <span>{q}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <MessageItem
              key={msg.id}
              message={msg}
              allFiles={allFiles}
              nodeLabelById={nodeLabelById}
              onOpenCitation={(path, startLine, endLine) =>
                void openFile(path, { startLine, endLine })
              }
              onApplyActions={(actions) => applyGraphActions(actions, { reveal: true })}
              onOpenSettings={() => openSettings(true, "models")}
              onRetry={(question) => void retryAgent(question)}
              previousQuestion={findPreviousUserMessage(messages, msg.id)}
            />
          ))
        )}
      </div>

      {/* Composer */}
      <div className="agent-composer">
        <textarea
          ref={textareaRef}
          rows={3}
          placeholder={
            selectedNode
              ? `询问关于「${selectedNode.label}」的实现细节… (Enter 发送)`
              : "输入关于项目架构或源码的问题… (Enter 发送，Shift+Enter 换行)"
          }
          aria-label="向 CodeCosmic Agent 提问"
          value={composerDraft}
          onChange={(e) => setComposerDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <div className="agent-composer-footer">
          <span className="agent-composer-hint">
            {attachedSnippets.length
              ? `已附加 ${attachedSnippets.length} 段代码 · 发送后可继续添加`
              : "点击回答中的文件引用可直接定位源码"}
          </span>
          {agentBusy ? (
            <button type="button" className="button is-danger-ghost is-small" onClick={() => void stopAgent()}>
              <Square {...UI_ICON_PROPS} /> 停止
            </button>
          ) : (
            <button
              type="button"
              className="button is-primary is-small"
              disabled={!composerDraft.trim()}
              onClick={handleSend}
            >
              <Send {...UI_ICON_PROPS} /> 发送
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function findPreviousUserMessage(messages: ChatMessage[], assistantId: string): ChatMessage | null {
  const idx = messages.findIndex((m) => m.id === assistantId);
  for (let i = idx - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") return messages[i]!;
  }
  return null;
}

function MessageItem({
  message,
  allFiles,
  nodeLabelById,
  onOpenCitation,
  onApplyActions,
  onOpenSettings,
  onRetry,
  previousQuestion,
}: {
  message: ChatMessage;
  allFiles: string[];
  nodeLabelById: Map<string, string>;
  onOpenCitation: (path: string, startLine: number, endLine?: number) => void;
  onApplyActions: (actions: AgentGraphAction[]) => void;
  onOpenSettings: () => void;
  onRetry: (message: ChatMessage) => void;
  previousQuestion: ChatMessage | null;
}) {
  if (message.role === "user") {
    return (
      <div className="chat-msg is-user">
        {message.contextLabel && (
          <div className="chat-msg-context">
            <Network {...UI_ICON_PROPS} /> {message.contextLabel}
          </div>
        )}
        <div className="chat-bubble is-user">{message.text}</div>
        {message.attachedSnippets?.map((snippet) => (
          <div className="chat-msg-context is-snippet" key={snippet.id}>
            <FileCode {...UI_ICON_PROPS} />
            {snippet.path}:{snippet.startLine}-{snippet.endLine}
            {snippet.bufferState === "unsaved" ? " · 当前编辑" : ""}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="chat-msg is-assistant">
      {message.steps.length > 0 && (
        <ul className="tool-steps" aria-label="已执行的检索步骤">
          {message.steps.map((st) => (
            <li key={st.id} className={`tool-step is-${st.status}`}>
              {st.status === "running" ? (
                <Loader2 {...UI_ICON_PROPS} className="spin text-accent" />
              ) : st.status === "error" ? (
                <AlertCircle {...UI_ICON_PROPS} className="text-danger" />
              ) : (
                <CheckCircle2 {...UI_ICON_PROPS} className="text-success" />
              )}
              <span>{describeToolStep(st)}</span>
            </li>
          ))}
        </ul>
      )}

      {message.thinking && !message.text && (
        <div className="chat-thinking">
          <Loader2 {...UI_ICON_PROPS} className="spin text-accent" />
          <span>正在阅读源码并整理回答…</span>
        </div>
      )}

      {message.text && (
        <div className="chat-markdown">
          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              table({ children, ...props }) {
                return (
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="信息表格"
                    className="chat-table-wrap"
                  >
                    <table {...props}>{children}</table>
                  </div>
                );
              },
              code({ className, children, ...props }) {
                const raw = String(children).replace(/\n$/, "");
                const isBlock = Boolean(className) || raw.includes("\n");
                if (!isBlock) {
                  const parsed = parseInlineCitation(raw);
                  if (parsed) {
                    const resolved = resolveWorkspacePath(parsed.path, allFiles);
                    if (resolved) {
                      return (
                        <button
                          type="button"
                          className="inline-citation"
                          title={`打开 ${resolved} 第 ${parsed.startLine} 行`}
                          onClick={() =>
                            onOpenCitation(resolved, parsed.startLine, parsed.endLine)
                          }
                        >
                          <FileCode {...UI_ICON_PROPS} />
                          <span>{raw}</span>
                        </button>
                      );
                    }
                  }
                }
                return (
                  <code className={className} {...props}>
                    {children}
                  </code>
                );
              },
            }}
          >
            {message.text}
          </Markdown>
        </div>
      )}

      {message.status === "done" && message.evidenceStatus === "insufficient_evidence" && (
        <div className="evidence-warning">
          <AlertCircle {...UI_ICON_PROPS} />
          <span>未在当前项目中找到足够源码证据，以上说明仅供参考。</span>
        </div>
      )}

      {message.actions.length > 0 && (
        <div className="chat-actions-row">
          <button
            type="button"
            className="chip-button is-accent"
            onClick={() => onApplyActions(message.actions)}
          >
            <Network {...UI_ICON_PROPS} /> {actionSummary(message.actions, nodeLabelById)}
          </button>
        </div>
      )}

      {message.citations.length > 0 && (
        <details className="citations-box">
          <summary className="citations-summary">
            <ChevronRight {...UI_ICON_PROPS} className="citations-chevron" />
            <span className="citations-title">源码引用</span>
            <span className="count-badge">{message.citations.length}</span>
          </summary>
          <div className="citations-list">
            {message.citations.map((c: AgentCitation) => {
              const range =
                c.endLine && c.endLine !== c.startLine
                  ? `${c.startLine}-${c.endLine}`
                  : `${c.startLine}`;
              return (
                <button
                  key={`${c.path}:${c.startLine}-${c.endLine}`}
                  type="button"
                  className="citation-pill"
                  title={`${c.path}（第 ${range} 行 · 基于${
                    c.sourceVersion === "editor-buffer" ? "当前编辑内容" : "已保存版本"
                  }）`}
                  onClick={() => onOpenCitation(c.path, c.startLine, c.endLine)}
                >
                  <FileCode {...UI_ICON_PROPS} />
                  <span className="citation-name">
                    {basename(c.path)}:{range}
                  </span>
                  <span className="citation-version">
                    {c.sourceVersion === "editor-buffer" ? "当前编辑" : "已保存"}
                  </span>
                </button>
              );
            })}
          </div>
        </details>
      )}

      {message.status === "stopped" && <div className="chat-stopped">已停止生成</div>}

      {message.status === "error" && message.error && (
        <div className="chat-error">
          <div className="chat-error-main">
            <AlertCircle {...UI_ICON_PROPS} />
            <div>
              <div className="chat-error-title">{message.error.title}</div>
              {message.error.detail && (
                <div className="chat-error-detail">{message.error.detail}</div>
              )}
            </div>
          </div>
          <div className="chat-error-actions">
            {message.error.needsSettings && (
              <button type="button" className="button is-primary is-small" onClick={onOpenSettings}>
                <Settings {...UI_ICON_PROPS} /> 打开设置
              </button>
            )}
            {previousQuestion && (
              <button
                type="button"
                className="button is-small"
                onClick={() => onRetry(previousQuestion)}
              >
                重试
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
