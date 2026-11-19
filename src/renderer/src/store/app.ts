import type { AgentCitation, AgentCodeSnippet, AgentGraphAction, AgentResponse, AgentStreamEvent } from "@shared/agent";
import type { AppSettings, SettingsTab } from "@shared/app";
import type { AnalysisProgressEvent, AnalysisStage, ArchitectureSnapshot } from "@shared/graph";
import type { FileTreeNode, GitStatusInfo, RecentWorkspaceEntry, WorkspaceInfo } from "@shared/workspace";
import { create } from "zustand";
import { api } from "../lib/api";
import { type FriendlyError, friendlyFromCode, toFriendlyError } from "../lib/errors";
import { ancestorsOf, basename, flattenFiles, languageForPath } from "../lib/paths";
import { hasStoredTheme, setTheme } from "../lib/theme";

export const ARCHITECTURE_TAB = "architecture";

export type SidebarView = "explorer" | "search";
export type OnboardingStep = "theme" | "model" | "ready";


export type MarkdownViewMode = "source" | "split" | "preview";

const MARKDOWN_VIEW_KEY = "codecosmic.markdownView";
const MARKDOWN_VIEW_MODES: readonly MarkdownViewMode[] = ["source", "split", "preview"];

function isMarkdownViewMode(value: unknown): value is MarkdownViewMode {
  return typeof value === "string" && (MARKDOWN_VIEW_MODES as readonly string[]).includes(value);
}

function loadMarkdownView(): MarkdownViewMode {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(MARKDOWN_VIEW_KEY);
    return isMarkdownViewMode(raw) ? raw : "preview";
  } catch {
    return "preview";
  }
}

function saveMarkdownView(mode: MarkdownViewMode): void {
  try {
    localStorage.setItem(MARKDOWN_VIEW_KEY, mode);
  } catch {
    /* ignore */
  }
}

export interface OpenFile {
  path: string;
  content: string;
  savedContent: string;
  language: string;
  loading: boolean;
  saving: boolean;
  error?: string;
}

export interface RevealRequest {
  path: string;
  startLine: number;
  endLine: number;
  nonce: number;
}

export interface AnalysisState {
  status: "idle" | "running" | "done" | "error";
  stage?: AnalysisStage;
  progress: number;
  explanationText?: string;
  error?: FriendlyError;
  /** True when the last result is the basic directory-based diagram after a smart attempt failed. */
  fallback?: boolean;
}

export interface ToolStep {
  id: string;
  toolName: string;
  args?: unknown;
  status: "running" | "done" | "error";
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  status: "streaming" | "done" | "error" | "stopped";
  thinking?: boolean;
  steps: ToolStep[];
  citations: AgentCitation[];
  actions: AgentGraphAction[];
  evidenceStatus?: AgentResponse["evidenceStatus"];
  error?: FriendlyError;
  contextLabel?: string;
  attachedSnippets?: AgentCodeSnippet[];
}

export interface Toast {
  id: number;
  kind: "info" | "success" | "warning" | "error";
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
}

export interface ConfirmButton {
  id: string;
  label: string;
  variant?: "primary" | "danger" | "default";
}

export interface ConfirmRequest {
  title: string;
  message: string;
  buttons: ConfirmButton[];
  resolve: (id: string) => void;
}

interface Layout {
  sidebarWidth: number;
  agentWidth: number;
  sidebarOpen: boolean;
  agentOpen: boolean;
  layoutDirection: "LR" | "TB";
}

const LAYOUT_KEY = "codecosmic.layout";

function loadLayout(): Layout {
  const defaults: Layout = {
    sidebarWidth: 260,
    agentWidth: 380,
    sidebarOpen: true,
    agentOpen: true,
    layoutDirection: "LR",
  };
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch {
    return defaults;
  }
}

function saveLayout(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* ignore */
  }
}

export interface AppState extends Layout {
  // workspace
  workspace: WorkspaceInfo | null;
  openingWorkspace: boolean;
  recent: RecentWorkspaceEntry[];
  tree: FileTreeNode[];
  allFiles: string[];
  treeLoading: boolean;
  expanded: Record<string, boolean>;
  git: GitStatusInfo | null;

  // editor
  tabs: string[];
  activeTab: string;
  files: Record<string, OpenFile>;
  reveal: RevealRequest | null;
  cursor: { line: number; column: number } | null;
  markdownView: MarkdownViewMode;

  // architecture
  snapshot: ArchitectureSnapshot | null;
  analysis: AnalysisState;
  graphStale: boolean;
  savingSnapshot: boolean;
  selectedNodeId: string | null;
  highlight: { nodeIds: string[]; edgeIds: string[]; nonce: number };
  focusRequest: { nodeId: string; nonce: number } | null;

  // agent
  messages: ChatMessage[];
  agentBusy: boolean;
  excludeActiveFile: boolean;
  composerFocusNonce: number;
  composerDraft: string;
  attachedSnippets: AgentCodeSnippet[];

  // ui
  sidebarView: SidebarView;
  settings: AppSettings | null;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  onboardingOpen: boolean;
  onboardingStep: OnboardingStep;
  onboardingAutoOpened: boolean;
  toasts: Toast[];
  confirmRequest: ConfirmRequest | null;
  searchFocusNonce: number;

  // actions
  init: () => Promise<void>;
  refreshRecent: () => Promise<void>;
  openFolderDialog: () => Promise<void>;
  openWorkspace: (rootPath: string) => Promise<void>;
  closeWorkspace: () => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshGit: () => Promise<void>;
  toggleExpanded: (path: string, value?: boolean) => void;
  collapseAll: () => void;

  openFile: (path: string, range?: { startLine: number; endLine?: number }) => Promise<void>;
  setActiveTab: (tab: string) => void;
  closeTab: (tab: string) => Promise<void>;
  updateContent: (path: string, content: string) => void;
  saveFile: (path?: string) => Promise<void>;
  saveAll: () => Promise<void>;
  setCursor: (cursor: { line: number; column: number } | null) => void;
  setMarkdownView: (mode: MarkdownViewMode) => void;
  cycleMarkdownView: () => void;

  runAnalysis: (options?: { force?: boolean }) => Promise<void>;
  cancelAnalysis: () => Promise<void>;
  saveArchitectureToProject: () => Promise<void>;
  handleAnalysisEvent: (event: AnalysisProgressEvent) => void;
  selectNode: (nodeId: string | null) => void;
  applyGraphActions: (actions: AgentGraphAction[], options?: { reveal?: boolean }) => void;
  clearHighlight: () => void;
  focusNode: (nodeId: string) => void;

  askAgent: (prompt: string) => Promise<void>;
  retryAgent: (message: ChatMessage) => Promise<void>;
  stopAgent: () => Promise<void>;
  resetConversation: () => Promise<void>;
  handleAgentEvent: (event: AgentStreamEvent) => void;
  setExcludeActiveFile: (value: boolean) => void;
  attachCodeSnippet: (snippet: AgentCodeSnippet) => void;
  removeCodeSnippet: (id: string) => void;
  focusComposer: (draft?: string) => void;
  setComposerDraft: (draft: string) => void;

  setSidebarView: (view: SidebarView) => void;
  toggleSidebar: (force?: boolean) => void;
  toggleAgent: (force?: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setAgentWidth: (width: number) => void;
  setLayoutDirection: (dir: "LR" | "TB") => void;
  openSettings: (open?: boolean, tab?: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  openOnboarding: (open?: boolean, step?: OnboardingStep) => void;
  setOnboardingStep: (step: OnboardingStep) => void;
  completeOnboarding: () => Promise<void>;
  loadSettings: () => Promise<void>;
  setSettings: (settings: AppSettings) => void;
  pushToast: (toast: Omit<Toast, "id">) => void;
  dismissToast: (id: number) => void;
  confirm: (req: Omit<ConfirmRequest, "resolve">) => Promise<string>;
  resolveConfirm: (id: string) => void;
  focusSearch: () => void;
}

let toastSeq = 1;
let msgSeq = 1;
let revealSeq = 1;
let analysisToken = 0;
let workspaceToken = 0;
let activeAssistantId: string | null = null;

const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${msgSeq++}`;

export function isDirty(file: OpenFile | undefined): boolean {
  return Boolean(file && !file.loading && file.content !== file.savedContent);
}

export const useApp = create<AppState>((set, get) => {
  const persistLayout = () => {
    const { sidebarWidth, agentWidth, sidebarOpen, agentOpen, layoutDirection } = get();
    saveLayout({ sidebarWidth, agentWidth, sidebarOpen, agentOpen, layoutDirection });
  };

  const updateMessage = (id: string, patch: (m: ChatMessage) => ChatMessage) => {
    set((s) => ({ messages: s.messages.map((m) => (m.id === id ? patch(m) : m)) }));
  };

  const validActions = (actions: AgentGraphAction[]): AgentGraphAction[] => {
    const snap = get().snapshot;
    if (!snap) return [];
    const nodeIds = new Set(snap.nodes.map((n) => n.id));
    const edgeIds = new Set(snap.edges.map((e) => e.id));
    const out: AgentGraphAction[] = [];
    for (const action of actions) {
      if (action.type === "focusNode" && nodeIds.has(action.nodeId)) out.push(action);
      if (action.type === "highlightNodes") {
        const ids = action.nodeIds.filter((id) => nodeIds.has(id));
        if (ids.length) out.push({ type: "highlightNodes", nodeIds: ids });
      }
      if (action.type === "highlightEdges") {
        const ids = action.edgeIds.filter((id) => edgeIds.has(id));
        if (ids.length) out.push({ type: "highlightEdges", edgeIds: ids });
      }
    }
    return out;
  };

  return {
    ...loadLayout(),
    workspace: null,
    openingWorkspace: false,
    recent: [],
    tree: [],
    allFiles: [],
    treeLoading: false,
    expanded: {},
    git: null,

    tabs: [ARCHITECTURE_TAB],
    activeTab: ARCHITECTURE_TAB,
    files: {},
    reveal: null,
    cursor: null,
    markdownView: loadMarkdownView(),

    snapshot: null,
    analysis: { status: "idle", progress: 0 },
    graphStale: false,
    savingSnapshot: false,
    selectedNodeId: null,
    highlight: { nodeIds: [], edgeIds: [], nonce: 0 },
    focusRequest: null,

    messages: [],
    agentBusy: false,
    excludeActiveFile: false,
    composerFocusNonce: 0,
    composerDraft: "",
    attachedSnippets: [],

    sidebarView: "explorer",
    settings: null,
    settingsOpen: false,
    settingsTab: "general",
    onboardingOpen: false,
    onboardingStep: "theme",
    onboardingAutoOpened: false,
    toasts: [],
    confirmRequest: null,
    searchFocusNonce: 0,

    async init() {
      await Promise.all([get().refreshRecent(), get().loadSettings()]);
    },

    async refreshRecent() {
      try {
        set({ recent: await api.listRecent() });
      } catch {
        set({ recent: [] });
      }
    },

    async loadSettings() {
      try {
        const settings = await api.getSettings();
        set((s) => {
          const shouldAutoOpen =
            settings.onboardingCompleted === false &&
            !s.onboardingAutoOpened &&
            !s.settingsOpen;
          return {
            settings,
            ...(shouldAutoOpen
              ? {
                  onboardingOpen: true,
                  onboardingStep: "theme" as OnboardingStep,
                  onboardingAutoOpened: true,
                }
              : {}),
          };
        });
        if (settings.theme && !hasStoredTheme()) {
          setTheme(settings.theme);
        }
      } catch {
        /* settings are optional */
      }
    },

    setSettings(settings) {
      set({ settings });
    },

    async openFolderDialog() {
      try {
        const folder = await api.selectFolder();
        if (folder) await get().openWorkspace(folder);
      } catch (error) {
        const fe = toFriendlyError(error, "无法打开文件夹。");
        get().pushToast({ kind: "error", title: fe.title, detail: fe.detail });
      }
    },

    async openWorkspace(rootPath) {
      const current = get().workspace;
      if (current) {
        const ok = await confirmDiscardAll(get);
        if (!ok) return;
      }
      const token = ++workspaceToken;
      set({ openingWorkspace: true });
      try {
        const info = await api.openWorkspace(rootPath);
        if (token !== workspaceToken) return;
        if (get().agentBusy && current) {
          void api.abortAgent(current.workspaceId).catch(() => undefined);
        }
        activeAssistantId = null;
        const aToken = ++analysisToken;
        set({
          workspace: info,
          openingWorkspace: false,
          tree: [],
          allFiles: [],
          expanded: {},
          git: null,
          tabs: [ARCHITECTURE_TAB],
          activeTab: ARCHITECTURE_TAB,
          files: {},
          reveal: null,
          cursor: null,
          snapshot: null,
          analysis: { status: "running", stage: "cached", progress: 0.05 },
          graphStale: false,
          savingSnapshot: false,
          selectedNodeId: null,
          highlight: { nodeIds: [], edgeIds: [], nonce: 0 },
          focusRequest: null,
          messages: [],
          agentBusy: false,
          excludeActiveFile: false,
          attachedSnippets: [],
          sidebarView: "explorer",
          sidebarOpen: true,
        });
        persistLayout();

        void get().refreshTree();
        void get().refreshGit();
        void get().refreshRecent();

        api
          .getAgentHistory(info.workspaceId)
          .then((history) => {
            if (get().workspace?.workspaceId !== info.workspaceId || get().messages.length) return;
            const restored: ChatMessage[] = history
              .filter((h) => (h.role === "user" || h.role === "assistant") && h.text.trim())
              .map((h) => ({
                id: nextId("h"),
                role: h.role as "user" | "assistant",
                text: h.text,
                createdAt: h.timestamp ?? Date.now(),
                status: "done",
                steps: [],
                citations: [],
                actions: [],
              }));
            if (restored.length) set({ messages: restored });
          })
          .catch(() => undefined);

        api
          .getCachedSnapshot(info.workspaceId)
          .catch(() => null)
          .then((cached) => {
            if (
              token !== workspaceToken ||
              aToken !== analysisToken ||
              get().workspace?.workspaceId !== info.workspaceId
            ) {
              return;
            }
            if (cached) {
              set({
                snapshot: cached,
                analysis: { status: "done", stage: "cached", progress: 1 },
                graphStale: Boolean(cached.stale),
              });
              return;
            }
            void get().runAnalysis();
          });
      } catch (error) {
        if (token !== workspaceToken) return;
        set({ openingWorkspace: false });
        const fe = toFriendlyError(error, "无法打开该文件夹。");
        get().pushToast({ kind: "error", title: fe.title, detail: fe.detail });
      }
    },

    async closeWorkspace() {
      const ws = get().workspace;
      if (!ws) return;
      const ok = await confirmDiscardAll(get);
      if (!ok) return;
      workspaceToken++;
      analysisToken++;
      if (get().agentBusy) void api.abortAgent(ws.workspaceId).catch(() => undefined);
      if (get().analysis.status === "running") void api.cancelAnalysis(ws.workspaceId).catch(() => undefined);
      activeAssistantId = null;
      set({
        workspace: null,
        tree: [],
        allFiles: [],
        expanded: {},
        git: null,
        tabs: [ARCHITECTURE_TAB],
        activeTab: ARCHITECTURE_TAB,
        files: {},
        snapshot: null,
        analysis: { status: "idle", progress: 0 },
        graphStale: false,
        savingSnapshot: false,
        selectedNodeId: null,
        highlight: { nodeIds: [], edgeIds: [], nonce: 0 },
        messages: [],
        agentBusy: false,
        attachedSnippets: [],
        cursor: null,
      });
      void get().refreshRecent();
    },

    async refreshTree() {
      const ws = get().workspace;
      if (!ws) return;
      set({ treeLoading: true });
      try {
        const tree = await api.getFileTree(ws.workspaceId);
        if (get().workspace?.workspaceId !== ws.workspaceId) return;
        const expanded = { ...get().expanded };
        if (Object.keys(expanded).length === 0) {
          for (const node of tree) {
            if (node.type === "directory") expanded[node.path] = true;
          }
        }
        set({ tree, allFiles: flattenFiles(tree), treeLoading: false, expanded });
      } catch (error) {
        set({ treeLoading: false });
        const fe = toFriendlyError(error, "无法读取项目文件列表。");
        get().pushToast({ kind: "error", title: fe.title, detail: fe.detail });
      }
    },

    async refreshGit() {
      const ws = get().workspace;
      if (!ws) return;
      try {
        const git = await api.getGitStatus(ws.workspaceId);
        if (get().workspace?.workspaceId === ws.workspaceId) set({ git });
      } catch {
        set({ git: null });
      }
    },

    toggleExpanded(path, value) {
      set((s) => ({ expanded: { ...s.expanded, [path]: value ?? !s.expanded[path] } }));
    },

    collapseAll() {
      set({ expanded: {} });
    },

    async openFile(path, range) {
      const ws = get().workspace;
      if (!ws) return;
      const { tabs, files, expanded: prevExpanded } = get();
      let expanded = prevExpanded;
      for (const dir of ancestorsOf(path)) {
        if (!expanded[dir]) {
          if (expanded === prevExpanded) expanded = { ...prevExpanded };
          expanded[dir] = true;
        }
      }

      const reveal = range
        ? {
            path,
            startLine: Math.max(1, range.startLine),
            endLine: Math.max(range.startLine, range.endLine ?? range.startLine),
            nonce: revealSeq++,
          }
        : get().reveal;

      const existing = files[path];
      if (existing && (existing.loading || (tabs.includes(path) && !existing.error))) {
        set({
          tabs: tabs.includes(path) ? tabs : [...tabs, path],
          activeTab: path,
          reveal,
          expanded,
        });
        return;
      }

      set({
        tabs: tabs.includes(path) ? tabs : [...tabs, path],
        activeTab: path,
        reveal,
        expanded,
        files: {
          ...files,
          [path]: {
            path,
            content: "",
            savedContent: "",
            language: languageForPath(path),
            loading: true,
            saving: false,
          },
        },
      });

      try {
        const result = await api.readFile(ws.workspaceId, path);
        if (get().workspace?.workspaceId !== ws.workspaceId) return;
        set((s) => ({
          files: {
            ...s.files,
            [path]: {
              path,
              content: result.content,
              savedContent: result.content,
              language: languageForPath(path),
              loading: false,
              saving: false,
            },
          },
        }));
      } catch (error) {
        const fe = toFriendlyError(error, "无法打开该文件。");
        set((s) => ({
          files: {
            ...s.files,
            [path]: {
              path,
              content: "",
              savedContent: "",
              language: languageForPath(path),
              loading: false,
              saving: false,
              error: fe.title,
            },
          },
        }));
      }
    },

    setActiveTab(tab) {
      set({ activeTab: tab });
    },

    async closeTab(tab) {
      if (tab === ARCHITECTURE_TAB) return;
      const file = get().files[tab];
      if (isDirty(file)) {
        const choice = await get().confirm({
          title: "保存更改？",
          message: `“${basename(tab)}”有尚未保存的修改。关闭前是否保存？`,
          buttons: [
            { id: "save", label: "保存", variant: "primary" },
            { id: "discard", label: "不保存", variant: "danger" },
            { id: "cancel", label: "取消" },
          ],
        });
        if (choice === "cancel" || choice === "") return;
        if (choice === "save") {
          await get().saveFile(tab);
          if (isDirty(get().files[tab])) return;
        }
      }
      set((s) => {
        const idx = s.tabs.indexOf(tab);
        const tabs = s.tabs.filter((t) => t !== tab);
        const files = { ...s.files };
        delete files[tab];
        const activeTab =
          s.activeTab === tab ? (tabs[Math.min(idx, tabs.length - 1)] ?? ARCHITECTURE_TAB) : s.activeTab;
        return { tabs, files, activeTab, cursor: activeTab === ARCHITECTURE_TAB ? null : s.cursor };
      });
    },

    updateContent(path, content) {
      set((s) => {
        const file = s.files[path];
        if (!file) return s;
        return { files: { ...s.files, [path]: { ...file, content } } };
      });
    },

    async saveFile(path) {
      const ws = get().workspace;
      const target = path ?? get().activeTab;
      const file = get().files[target];
      if (!ws || !file || file.loading || file.error) return;
      const content = file.content;
      set((s) => ({ files: { ...s.files, [target]: { ...s.files[target]!, saving: true } } }));
      try {
        const result = await api.writeFile(ws.workspaceId, target, content);
        set((s) => {
          const current = s.files[target];
          if (!current) return s;
          return {
            files: { ...s.files, [target]: { ...current, savedContent: content, saving: false } },
            graphStale: s.graphStale || result.graphMarkedStale,
          };
        });
        void get().refreshGit();
      } catch (error) {
        set((s) => {
          const current = s.files[target];
          if (!current) return s;
          return { files: { ...s.files, [target]: { ...current, saving: false } } };
        });
        const fe = toFriendlyError(error, `无法保存“${basename(target)}”。`);
        get().pushToast({ kind: "error", title: fe.title, detail: fe.detail });
      }
    },

    async saveAll() {
      const dirty = Object.values(get().files).filter(isDirty);
      for (const file of dirty) {
        await get().saveFile(file.path);
      }
    },

    setCursor(cursor) {
      set({ cursor });
    },

    setMarkdownView(mode) {
      if (!isMarkdownViewMode(mode)) return;
      set({ markdownView: mode });
      saveMarkdownView(mode);
    },

    cycleMarkdownView() {
      const idx = MARKDOWN_VIEW_MODES.indexOf(get().markdownView);
      const next = MARKDOWN_VIEW_MODES[(idx + 1) % MARKDOWN_VIEW_MODES.length]!;
      set({ markdownView: next });
      saveMarkdownView(next);
    },

    async runAnalysis(options = {}) {
      const ws = get().workspace;
      if (!ws) return;
      const token = ++analysisToken;
      const settings = get().settings;
      const smart = settings?.smartArchitecture ?? true;
      const previousSnapshot = get().snapshot;
      set({ analysis: { status: "running", stage: "started", progress: 0.02 } });

      const request = {
        workspaceId: ws.workspaceId,
        forceRefresh: options.force ?? false,
        ...(smart ? {} : { useLlm: false }),
        ...(settings?.autoSaveArchitectureToProject ? { saveToProject: true } : {}),
        ...(settings?.provider && settings.modelId
          ? { provider: settings.provider, modelId: settings.modelId }
          : {}),
      };

      try {
        const snapshot = await api.analyze(request);
        if (token !== analysisToken || get().workspace?.workspaceId !== ws.workspaceId) return;
        set({ snapshot, analysis: { status: "done", progress: 1 }, graphStale: false });
      } catch (error) {
        if (token !== analysisToken || get().workspace?.workspaceId !== ws.workspaceId) return;
        const fe = toFriendlyError(error, "架构分析未能完成。");
        if (fe.code === "ANALYSIS_CANCELLED") {
          set((s) => ({ analysis: { status: s.snapshot ? "done" : "error", progress: 0, error: fe } }));
          return;
        }
        if (previousSnapshot) {
          set({ analysis: { status: "done", progress: 1, error: fe } });
          get().pushToast({
            kind: "warning",
            title: "重新分析未成功，已保留当前保存的架构图。",
            detail: fe.needsSettings ? "请先检查 AI 模型与密钥设置。" : fe.detail,
          });
          return;
        }
        if (smart) {
          // Fall back to the basic diagram built from the project's own structure when no saved diagram exists.
          try {
            set({ analysis: { status: "running", stage: "scanning", progress: 0.4 } });
            const snapshot = await api.analyze({ ...request, forceRefresh: true, useLlm: false });
            if (token !== analysisToken || get().workspace?.workspaceId !== ws.workspaceId) return;
            set({ snapshot, analysis: { status: "done", progress: 1, fallback: true }, graphStale: false });
            get().pushToast({
              kind: "warning",
              title: "智能梳理暂不可用，已根据项目结构生成架构图。",
              detail: fe.needsSettings ? "连接 AI 模型后可获得更清晰的模块划分。" : fe.detail,
            });
            return;
          } catch (inner) {
            if (token !== analysisToken) return;
            const fe2 = toFriendlyError(inner, "架构分析未能完成。");
            set({ analysis: { status: "error", progress: 0, error: fe2 } });
            return;
          }
        }
        set({ analysis: { status: "error", progress: 0, error: fe } });
      }
    },

    async saveArchitectureToProject() {
      const ws = get().workspace;
      if (!ws || !get().snapshot || get().savingSnapshot) return;
      set({ savingSnapshot: true });
      try {
        const saved = await api.saveSnapshotToProject(ws.workspaceId);
        if (get().workspace?.workspaceId !== ws.workspaceId) return;
        set({ snapshot: saved, savingSnapshot: false });
        void get().refreshTree();
        get().pushToast({
          kind: "success",
          title: "已保存项目架构分析",
          detail: "已写入 .codecosmic/architecture.json，下次打开将直接复用。",
        });
      } catch (error) {
        if (get().workspace?.workspaceId === ws.workspaceId) {
          set({ savingSnapshot: false });
        }
        const fe = toFriendlyError(error, "无法保存架构分析到项目目录。");
        get().pushToast({ kind: "error", title: fe.title, detail: fe.detail });
      }
    },

    async cancelAnalysis() {
      const ws = get().workspace;
      if (!ws) return;
      analysisToken++;
      await api.cancelAnalysis(ws.workspaceId).catch(() => undefined);
      set((s) => ({
        analysis: s.snapshot
          ? { status: "done", progress: 1 }
          : { status: "error", progress: 0, error: friendlyFromCode("ANALYSIS_CANCELLED") },
      }));
    },

    handleAnalysisEvent(event) {
      const ws = get().workspace;
      if (!ws || event.workspaceId !== ws.workspaceId) return;
      if (get().analysis.status !== "running") return;
      if (event.status === "error" || event.status === "complete") return;
      set((s) => ({
        analysis: {
          ...s.analysis,
          stage: event.status,
          progress: Math.max(s.analysis.progress, event.progress ?? s.analysis.progress),
          explanationText:
            event.explanationText !== undefined
              ? event.explanationText
              : event.chunk
                ? `${s.analysis.explanationText ?? ""}${event.chunk}`
                : s.analysis.explanationText,
        },
        snapshot: event.snapshot ?? s.snapshot,
      }));
    },

    selectNode(nodeId) {
      set({ selectedNodeId: nodeId });
    },

    applyGraphActions(actions, options = {}) {
      const valid = validActions(actions);
      if (!valid.length) return;
      const nodeIds = new Set<string>();
      const edgeIds = new Set<string>();
      let focus: string | null = null;
      for (const action of valid) {
        if (action.type === "focusNode") {
          focus = action.nodeId;
          nodeIds.add(action.nodeId);
        } else if (action.type === "highlightNodes") {
          for (const id of action.nodeIds) nodeIds.add(id);
        } else {
          for (const id of action.edgeIds) edgeIds.add(id);
        }
      }
      set((s) => ({
        highlight: { nodeIds: [...nodeIds], edgeIds: [...edgeIds], nonce: s.highlight.nonce + 1 },
        focusRequest: focus ? { nodeId: focus, nonce: Date.now() } : s.focusRequest,
        activeTab: options.reveal ? ARCHITECTURE_TAB : s.activeTab,
      }));
    },

    clearHighlight() {
      set((s) => ({ highlight: { nodeIds: [], edgeIds: [], nonce: s.highlight.nonce + 1 } }));
    },

    focusNode(nodeId) {
      set({ selectedNodeId: nodeId, activeTab: ARCHITECTURE_TAB, focusRequest: { nodeId, nonce: Date.now() } });
    },

    async askAgent(prompt) {
      const state = get();
      await sendAgentQuestion(prompt, state.attachedSnippets);
    },

    async retryAgent(message) {
      await sendAgentQuestion(message.text, message.attachedSnippets ?? []);
    },

    async stopAgent() {
      const ws = get().workspace;
      if (!ws || !get().agentBusy) return;
      const id = activeAssistantId;
      await api.abortAgent(ws.workspaceId).catch(() => undefined);
      if (id && activeAssistantId === id) {
        updateMessage(id, (m) => ({
          ...m,
          thinking: false,
          status: "stopped",
          steps: m.steps.map((st) => (st.status === "running" ? { ...st, status: "done" } : st)),
        }));
        activeAssistantId = null;
        set({ agentBusy: false });
      }
    },

    async resetConversation() {
      const ws = get().workspace;
      if (!ws) return;
      if (get().agentBusy) await get().stopAgent();
      await api.resetAgent(ws.workspaceId).catch(() => undefined);
      activeAssistantId = null;
      set({ messages: [], agentBusy: false });
      get().clearHighlight();
    },

    handleAgentEvent(event) {
      const id = activeAssistantId;
      if (!id) return;
      switch (event.type) {
        case "text_delta":
          updateMessage(id, (m) => ({ ...m, text: m.text + event.delta, thinking: false }));
          break;
        case "thinking_delta":
          updateMessage(id, (m) => (m.thinking ? m : { ...m, thinking: true }));
          break;
        case "tool_start":
          updateMessage(id, (m) => ({
            ...m,
            thinking: false,
            steps: [
              ...m.steps,
              { id: nextId("t"), toolName: event.toolName, args: event.args, status: "running" },
            ],
          }));
          break;
        case "tool_end":
          updateMessage(id, (m) => {
            const steps = [...m.steps];
            for (let i = steps.length - 1; i >= 0; i--) {
              if (steps[i]!.toolName === event.toolName && steps[i]!.status === "running") {
                steps[i] = { ...steps[i]!, status: event.isError ? "error" : "done" };
                break;
              }
            }
            return { ...m, steps, thinking: true };
          });
          break;
        case "action_emitted":
          get().applyGraphActions([event.action]);
          break;
        case "complete":
          finalizeAssistant(id, event.response);
          break;
        case "error":
          // The invoking promise reports the final error state.
          break;
        default:
          break;
      }
    },

    setExcludeActiveFile(value) {
      set({ excludeActiveFile: value });
    },

    attachCodeSnippet(snippet) {
      set((s) => ({
        agentOpen: true,
        attachedSnippets: [
          ...s.attachedSnippets.filter((item) => item.id !== snippet.id),
          snippet,
        ].slice(-12),
      }));
      persistLayout();
    },

    removeCodeSnippet(id) {
      set((s) => ({ attachedSnippets: s.attachedSnippets.filter((snippet) => snippet.id !== id) }));
    },

    focusComposer(draft) {
      set((s) => ({
        agentOpen: true,
        composerFocusNonce: s.composerFocusNonce + 1,
        composerDraft: draft ?? s.composerDraft,
      }));
      persistLayout();
    },

    setComposerDraft(draft) {
      set({ composerDraft: draft });
    },

    setSidebarView(view) {
      const { sidebarView, sidebarOpen } = get();
      if (sidebarView === view && sidebarOpen) {
        set({ sidebarOpen: false });
      } else {
        set({ sidebarView: view, sidebarOpen: true });
      }
      persistLayout();
    },

    toggleSidebar(force) {
      set((s) => ({ sidebarOpen: force ?? !s.sidebarOpen }));
      persistLayout();
    },

    toggleAgent(force) {
      set((s) => ({ agentOpen: force ?? !s.agentOpen }));
      persistLayout();
    },

    setSidebarWidth(width) {
      set({ sidebarWidth: Math.round(Math.min(520, Math.max(180, width))) });
      persistLayout();
    },

    setAgentWidth(width) {
      set({ agentWidth: Math.round(Math.min(720, Math.max(300, width))) });
      persistLayout();
    },

    setLayoutDirection(dir) {
      set({ layoutDirection: dir });
      persistLayout();
    },

    openSettings(open = true, tab) {
      set((s) => ({
        settingsOpen: open,
        settingsTab: tab ?? s.settingsTab,
        ...(open ? { onboardingOpen: false } : {}),
      }));
    },

    setSettingsTab(tab) {
      set({ settingsTab: tab });
    },

    openOnboarding(open = true, step) {
      set((s) => ({
        onboardingOpen: open,
        onboardingStep: step ?? (open ? "theme" : s.onboardingStep),
        ...(open ? { settingsOpen: false } : {}),
      }));
    },

    setOnboardingStep(step) {
      set({ onboardingStep: step });
    },

    async completeOnboarding() {
      set((s) => ({
        onboardingOpen: false,
        onboardingAutoOpened: true,
        settings: s.settings ? { ...s.settings, onboardingCompleted: true } : s.settings,
      }));
      try {
        const updated = await api.completeOnboarding(true);
        set({ settings: updated });
      } catch {
        /* ignore persistence failure if host bridge is unavailable */
      }
    },

    pushToast(toast) {
      const id = toastSeq++;
      set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
      const timeout = toast.kind === "error" ? 7000 : 4500;
      window.setTimeout(() => get().dismissToast(id), timeout);
    },

    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    confirm(req) {
      return new Promise<string>((resolve) => {
        set({ confirmRequest: { ...req, resolve } });
      });
    },

    resolveConfirm(id) {
      const req = get().confirmRequest;
      set({ confirmRequest: null });
      req?.resolve(id);
    },

    focusSearch() {
      set((s) => ({
        sidebarView: "search",
        sidebarOpen: true,
        searchFocusNonce: s.searchFocusNonce + 1,
      }));
      persistLayout();
    },
  };

  async function sendAgentQuestion(prompt: string, attachedSnippets: AgentCodeSnippet[]) {
    const ws = get().workspace;
    const text = prompt.trim();
    if (!ws || !text || get().agentBusy) return;
    const { selectedNodeId, snapshot, activeTab, files, excludeActiveFile, settings } = get();
    const node = snapshot?.nodes.find((n) => n.id === selectedNodeId);
    const activeFile = activeTab !== ARCHITECTURE_TAB && !excludeActiveFile ? activeTab : null;
    const snippets = attachedSnippets.map((snippet) => ({ ...snippet }));

    const userMsg: ChatMessage = {
      id: nextId("u"),
      role: "user",
      text,
      createdAt: Date.now(),
      status: "done",
      steps: [],
      citations: [],
      actions: [],
      contextLabel: node ? node.label : activeFile ? basename(activeFile) : undefined,
      attachedSnippets: snippets,
    };
    const assistantId = nextId("a");
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      text: "",
      createdAt: Date.now(),
      status: "streaming",
      thinking: true,
      steps: [],
      citations: [],
      actions: [],
    };
    activeAssistantId = assistantId;
    set((s) => ({
      messages: [...s.messages, userMsg, assistantMsg],
      agentBusy: true,
      composerDraft: "",
      attachedSnippets: [],
    }));

    const unsavedFiles: Record<string, { path: string; lineCount: number; dirty: boolean }> = {};
    for (const file of Object.values(files)) {
      if (isDirty(file)) {
        unsavedFiles[file.path] = {
          path: file.path,
          lineCount: file.content.split("\n").length,
          dirty: true,
        };
      }
    }

    try {
      const response = await api.ask({
        workspaceId: ws.workspaceId,
        prompt: text,
        context: {
          workspaceId: ws.workspaceId,
          graphRevision: snapshot?.revision,
          selectedNodeId: selectedNodeId ?? null,
          activeFilePath: activeFile,
          unsavedFiles,
          codeSnippets: snippets,
        },
        ...(settings?.provider && settings.modelId
          ? { provider: settings.provider, modelId: settings.modelId }
          : {}),
      });
      if (activeAssistantId !== assistantId) return;
      finalizeAssistant(assistantId, response);
    } catch (error) {
      if (activeAssistantId !== assistantId) return;
      const fe = toFriendlyError(error, "回答过程中出现问题，请稍后重试。");
      updateMessage(assistantId, (m) => ({
        ...m,
        thinking: false,
        status: fe.code === "AGENT_ABORTED" ? "stopped" : "error",
        error: fe.code === "AGENT_ABORTED" ? undefined : fe,
        steps: m.steps.map((st) => (st.status === "running" ? { ...st, status: "done" } : st)),
      }));
      activeAssistantId = null;
      set({ agentBusy: false });
    }
  }

  function finalizeAssistant(id: string, response: AgentResponse) {
    const actions = validActions(response.actions);
    updateMessage(id, (m) => ({
      ...m,
      text: response.answer || m.text,
      status: "done",
      thinking: false,
      citations: response.citations,
      actions,
      evidenceStatus: response.evidenceStatus,
      steps: m.steps.map((st) => (st.status === "running" ? { ...st, status: "done" } : st)),
    }));
    if (activeAssistantId === id) {
      activeAssistantId = null;
      set({ agentBusy: false });
    }
  }
});

async function confirmDiscardAll(get: () => AppState): Promise<boolean> {
  const dirty = Object.values(get().files).filter(isDirty);
  if (!dirty.length) return true;
  const choice = await get().confirm({
    title: "保存更改？",
    message:
      dirty.length === 1
        ? `“${basename(dirty[0]!.path)}”有尚未保存的修改。`
        : `有 ${dirty.length} 个文件尚未保存。`,
    buttons: [
      { id: "save", label: "全部保存", variant: "primary" },
      { id: "discard", label: "不保存", variant: "danger" },
      { id: "cancel", label: "取消" },
    ],
  });
  if (choice === "save") {
    await get().saveAll();
    return Object.values(get().files).every((f) => !isDirty(f));
  }
  return choice === "discard";
}
