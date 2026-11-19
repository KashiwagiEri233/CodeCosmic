import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  createExtensionRuntime,
  DefaultResourceLoader,
  ModelRuntime,
  type ResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  AgentCodeSnippet,
  AgentContextState,
  AgentGraphAction,
  AgentPromptRequest,
  AgentResponse,
  AgentStreamEvent,
} from "../../shared/agent.ts";
import type { PersistenceService } from "../persistence/persistence-service.ts";
import type { SecurityLogger } from "../workspace/path-guard.ts";
import type { WorkspaceService } from "../workspace/workspace-service.ts";
import { assertInsideWorkspace } from "../workspace/path-guard.ts";
import {
  detectEvidenceStatus,
  verifyCitations,
} from "./citation-parser.ts";
import {
  createCodeCosmicTools,
  createWorkspaceSecurityExtension,
  type TurnActionCollector,
} from "./codecosmic-tools.ts";
import { buildCodeCosmicAgentSystemPrompt } from "./system-prompt.ts";

export class AgentServiceError extends Error {
  readonly code: string;

  constructor(message: string, code = "AGENT_ERROR") {
    super(message);
    this.name = "AgentServiceError";
    this.code = code;
  }
}

export interface AgentServiceOptions {
  workspaceService: WorkspaceService;
  persistence: PersistenceService;
  modelRuntime?: ModelRuntime;
  defaultModel?: Model<any>;
  inMemorySessions?: boolean;
  securityLogger?: SecurityLogger;
}

interface WorkspaceAgentEntry {
  session: AgentSession;
  sessionId: string;
  revisionAtCreation: string;
  context: AgentContextState;
  currentSystemPrompt: string;
  activeCollector: TurnActionCollector | null;
}

/**
 * CodeCosmic's AI Agent service powered by `@earendil-works/pi-coding-agent`.
 */
export class CodeCosmicAgentService {
  private readonly workspaceService: WorkspaceService;
  private readonly persistence: PersistenceService;
  private modelRuntime?: ModelRuntime;
  private readonly defaultModel?: Model<any>;
  private readonly inMemorySessions: boolean;
  private readonly securityLogger?: SecurityLogger;

  private readonly contexts = new Map<string, AgentContextState>();
  private readonly sessions = new Map<string, WorkspaceAgentEntry>();

  constructor(options: AgentServiceOptions) {
    this.workspaceService = options.workspaceService;
    this.persistence = options.persistence;
    this.modelRuntime = options.modelRuntime;
    this.defaultModel = options.defaultModel;
    this.inMemorySessions = Boolean(options.inMemorySessions);
    this.securityLogger = options.securityLogger;
  }

  setContext(context: AgentContextState): void {
    this.workspaceService.getWorkspaceRecord(context.workspaceId);
    const prev = this.contexts.get(context.workspaceId);
    const merged: AgentContextState = {
      ...prev,
      ...context,
      unsavedFiles: context.unsavedFiles ?? prev?.unsavedFiles,
    };
    this.contexts.set(context.workspaceId, merged);

    const entry = this.sessions.get(context.workspaceId);
    if (entry) {
      entry.context = merged;
    }
  }

  getContext(workspaceId: string): AgentContextState {
    return (
      this.contexts.get(workspaceId) ?? {
        workspaceId,
      }
    );
  }

  private async validateSnippets(
    snippets: AgentCodeSnippet[] | undefined,
    workspaceId: string,
  ): Promise<AgentCodeSnippet[]> {
    if (!snippets?.length) return [];
    if (snippets.length > 12) throw new AgentServiceError("Too many attached code snippets.");
    const record = this.workspaceService.getWorkspaceRecord(workspaceId);
    const seen = new Set<string>();
    const validated: AgentCodeSnippet[] = [];
    for (const snippet of snippets) {
      if (
        typeof snippet.path !== "string" ||
        !snippet.path ||
        snippet.path.includes("\0") ||
        typeof snippet.content !== "string" ||
        snippet.content.length > 300_000 ||
        !Number.isInteger(snippet.startLine) ||
        !Number.isInteger(snippet.endLine) ||
        snippet.startLine < 1 ||
        snippet.endLine < snippet.startLine
      ) {
        throw new AgentServiceError("Invalid attached editor content.");
      }
      const checked = await assertInsideWorkspace(record.realRootPath, snippet.path, {
        logger: this.securityLogger,
        workspaceRootReal: record.realRootPath,
      });
      const normalized = checked.relativePath;
      const known = record.cachedFiles?.has(normalized);
      if (known === false) throw new AgentServiceError("Attached file is not inside this workspace.");
      const id = `${normalized}:${snippet.startLine}-${snippet.endLine}`;
      if (seen.has(id)) throw new AgentServiceError("Duplicate attached editor content.");
      seen.add(id);
      validated.push({
        ...snippet,
        path: normalized,
        language: typeof snippet.language === "string" ? snippet.language : "plaintext",
        wholeFile: Boolean(snippet.wholeFile),
        bufferState: snippet.bufferState === "unsaved" ? "unsaved" : "saved",
      });
    }
    return validated;
  }

  async ask(
    request: AgentPromptRequest,
    onEvent?: (event: AgentStreamEvent) => void,
  ): Promise<AgentResponse> {
    const { workspaceId, prompt } = request;
    if (!prompt.trim()) {
      throw new AgentServiceError("Prompt cannot be empty.", "EMPTY_PROMPT");
    }

    const record = this.workspaceService.getWorkspaceRecord(workspaceId);
    const info = await this.workspaceService.getWorkspaceInfo(workspaceId);

    if (request.context) {
      this.setContext({
        ...this.getContext(workspaceId),
        ...request.context,
        workspaceId,
      });
      this.contexts.set(workspaceId, {
        ...this.getContext(workspaceId),
        codeSnippets: await this.validateSnippets(request.context.codeSnippets, workspaceId),
      });
    }

    const snapshot = await this.persistence.resolveBestSnapshot(
      workspaceId,
      record.realRootPath,
      this.securityLogger,
    );
    const currentContext = this.getContext(workspaceId);
    const systemPrompt = buildCodeCosmicAgentSystemPrompt({
      workspace: info,
      context: currentContext,
      snapshot,
    });

    const entry = await this.getOrCreateSession({
      workspaceId,
      realRootPath: record.realRootPath,
      revision: info.revision,
      systemPrompt,
      provider: request.provider,
      modelId: request.modelId,
      apiKey: request.apiKey,
      requestedSessionId: request.sessionId,
    });

    entry.currentSystemPrompt = systemPrompt;
    entry.context = currentContext;

    const collector: TurnActionCollector = {
      actions: [],
      onAction: (action) => {
        onEvent?.({
          type: "action_emitted",
          sessionId: entry.sessionId,
          action,
        });
      },
    };
    entry.activeCollector = collector;

    const usedTools: string[] = [];
    onEvent?.({
      type: "session_started",
      sessionId: entry.sessionId,
      workspaceId,
    });

    const unsubscribe = entry.session.subscribe((event) => {
      if (event.type === "message_update") {
        if (event.assistantMessageEvent.type === "text_delta") {
          onEvent?.({
            type: "text_delta",
            sessionId: entry.sessionId,
            delta: event.assistantMessageEvent.delta,
          });
        } else if (event.assistantMessageEvent.type === "thinking_delta") {
          onEvent?.({
            type: "thinking_delta",
            sessionId: entry.sessionId,
            delta: event.assistantMessageEvent.delta,
          });
        }
      } else if (event.type === "tool_execution_start") {
        usedTools.push(event.toolName);
        onEvent?.({
          type: "tool_start",
          sessionId: entry.sessionId,
          toolName: event.toolName,
          args: event.args,
        });
      } else if (event.type === "tool_execution_end") {
        onEvent?.({
          type: "tool_end",
          sessionId: entry.sessionId,
          toolName: event.toolName,
          isError: event.isError,
        });
      }
    });

    try {
      try {
        await entry.session.prompt(prompt);
      } finally {
        // Attachments are single-turn context. Later turns must not resend code
        // the user did not explicitly include again.
        if (this.contexts.has(workspaceId)) {
          this.setContext({ ...this.getContext(workspaceId), codeSnippets: [] });
        }
      }

      const messages = entry.session.messages;
      const lastAssistant = [...messages]
        .reverse()
        .find((m) => m.role === "assistant");

      if (!lastAssistant) {
        throw new AgentServiceError(
          "Agent finished without producing an assistant message.",
          "NO_ASSISTANT_MESSAGE",
        );
      }

      if (
        lastAssistant.stopReason === "error" ||
        lastAssistant.stopReason === "aborted"
      ) {
        const errMsg =
          lastAssistant.errorMessage ||
          `Agent request ended with status: ${lastAssistant.stopReason}`;
        onEvent?.({
          type: "error",
          sessionId: entry.sessionId,
          error: errMsg,
          errorCode:
            lastAssistant.stopReason === "aborted"
              ? "AGENT_ABORTED"
              : "AGENT_PROVIDER_ERROR",
        });
        throw new AgentServiceError(
          errMsg,
          lastAssistant.stopReason === "aborted"
            ? "AGENT_ABORTED"
            : "AGENT_PROVIDER_ERROR",
        );
      }

      const answer = entry.session.getLastAssistantText() ?? "";
      const files = await this.workspaceService.listFiles(workspaceId);
      const knownPaths = new Set(files.map((f) => f.path));

      const citations = await verifyCitations({
        text: answer,
        realRootPath: record.realRootPath,
        revision: info.revision,
        knownRelativePaths: knownPaths,
        unsavedFiles: currentContext.unsavedFiles,
      });

      const validNodeIds = new Set(snapshot?.nodes.map((n) => n.id) ?? []);
      const validEdgeIds = new Set(snapshot?.edges.map((e) => e.id) ?? []);
      const validatedActions = validateActions(
        collector.actions,
        validNodeIds,
        validEdgeIds,
      );

      const evidenceStatus = detectEvidenceStatus(answer, citations, usedTools);

      const response: AgentResponse = {
        sessionId: entry.sessionId,
        workspaceId,
        answer,
        citations,
        actions: validatedActions,
        evidenceStatus,
        usedTools: [...new Set(usedTools)],
        model: entry.session.model
          ? { provider: entry.session.model.provider, id: entry.session.model.id }
          : undefined,
      };

      onEvent?.({
        type: "complete",
        sessionId: entry.sessionId,
        response,
      });

      return response;
    } catch (error) {
      if (!(error instanceof AgentServiceError)) {
        const message =
          error instanceof Error ? error.message : "Agent prompt failed.";
        onEvent?.({
          type: "error",
          sessionId: entry.sessionId,
          error: message,
          errorCode: "AGENT_EXECUTION_FAILED",
        });
      }
      throw error;
    } finally {
      entry.activeCollector = null;
      unsubscribe();
    }
  }

  async abort(workspaceId: string): Promise<boolean> {
    const entry = this.sessions.get(workspaceId);
    if (!entry) return false;
    await entry.session.abort();
    return true;
  }

  async resetSession(workspaceId: string): Promise<void> {
    const entry = this.sessions.get(workspaceId);
    if (entry) {
      entry.session.dispose();
      this.sessions.delete(workspaceId);
    }
  }

  getHistory(
    workspaceId: string,
  ): Array<{ role: string; text: string; timestamp?: number }> {
    const entry = this.sessions.get(workspaceId);
    if (!entry) return [];

    return entry.session.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => {
        const text =
          typeof m.content === "string"
            ? m.content
            : Array.isArray(m.content)
              ? m.content
                  .filter(
                    (part): part is { type: "text"; text: string } =>
                      part.type === "text",
                  )
                  .map((part) => part.text)
                  .join("\n")
              : "";
        return {
          role: m.role,
          text,
          timestamp: "timestamp" in m ? m.timestamp : undefined,
        };
      });
  }

  disposeAll(): void {
    for (const entry of this.sessions.values()) {
      entry.session.dispose();
    }
    this.sessions.clear();
  }

  private async ensureModelRuntime(): Promise<ModelRuntime> {
    if (!this.modelRuntime) {
      await mkdir(this.persistence.agentDir, { recursive: true });
      this.modelRuntime = await ModelRuntime.create({
        authPath: path.join(this.persistence.agentDir, "auth.json"),
        modelsPath: path.join(this.persistence.agentDir, "models.json"),
        refreshOnCreate: false,
      });
    }
    return this.modelRuntime;
  }

  private async getOrCreateSession(params: {
    workspaceId: string;
    realRootPath: string;
    revision: string;
    systemPrompt: string;
    provider?: string;
    modelId?: string;
    apiKey?: string;
    requestedSessionId?: string;
  }): Promise<WorkspaceAgentEntry> {
    const existing = this.sessions.get(params.workspaceId);
    if (existing) {
      const runtime = await this.ensureModelRuntime();
      if (params.apiKey && existing.session.model) {
        await runtime.setRuntimeApiKey(
          existing.session.model.provider,
          params.apiKey,
        );
      }
      if (params.provider && params.modelId) {
        const target = runtime.getModel(params.provider, params.modelId);
        if (target) {
          await existing.session.setModel(target);
        }
      }
      return existing;
    }

    const runtime = await this.ensureModelRuntime();
    let selectedModel = this.defaultModel;
    if (params.provider && params.modelId) {
      selectedModel =
        runtime.getModel(params.provider, params.modelId) ?? selectedModel;
    }
    if (!selectedModel) {
      const available = await runtime.getAvailable();
      selectedModel = available[0];
    }

    if (!selectedModel) {
      throw new AgentServiceError(
        "No LLM model or credentials configured for CodeCosmic Agent.",
        "NO_MODEL_CONFIGURED",
      );
    }

    if (params.apiKey?.trim()) {
      await runtime.setRuntimeApiKey(selectedModel.provider, params.apiKey.trim());
    }

    const entryHolder: { current?: WorkspaceAgentEntry } = {};

    const sessionId = params.requestedSessionId ?? randomUUID();
    const sessionDir = this.persistence.getSessionDir(params.workspaceId);
    if (!this.inMemorySessions) {
      await mkdir(sessionDir, { recursive: true });
    }

    const sessionManager = this.inMemorySessions
      ? SessionManager.inMemory(params.realRootPath)
      : SessionManager.create(params.realRootPath, sessionDir);

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true },
      retry: { enabled: false },
    });

    const securityExtension = createWorkspaceSecurityExtension({
      realRootPath: params.realRootPath,
      securityLogger: this.securityLogger,
    });

    // Inject dynamic CodeCosmic system prompt on every agent turn via Pi extension hook
    const contextPromptExtension = (
      pi: Parameters<typeof securityExtension>[0],
    ) => {
      pi.on("before_agent_start", async () => {
        if (entryHolder.current) {
          return {
            systemPrompt: entryHolder.current.currentSystemPrompt,
          };
        }
        return undefined;
      });
    };

    const resourceLoader = new DefaultResourceLoader({
      cwd: params.realRootPath,
      agentDir: this.persistence.agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      extensionFactories: [securityExtension, contextPromptExtension],
      systemPromptOverride: () =>
        entryHolder.current?.currentSystemPrompt ?? params.systemPrompt,
      appendSystemPromptOverride: () => [],
      agentsFilesOverride: () => ({ agentsFiles: [] }),
    });
    await resourceLoader.reload();

    const customTools = createCodeCosmicTools({
      workspaceId: params.workspaceId,
      realRootPath: params.realRootPath,
      workspaceService: this.workspaceService,
      getSnapshot: () =>
        this.persistence.resolveBestSnapshot(
          params.workspaceId,
          params.realRootPath,
          this.securityLogger,
        ),
      getContext: () =>
        entryHolder.current?.context ?? this.getContext(params.workspaceId),
      getActionCollector: () => entryHolder.current?.activeCollector ?? null,
      securityLogger: this.securityLogger,
    });

    // Build custom ResourceLoader fallback if extensions had errors? DefaultResourceLoader handles our inline factories cleanly.
    const safeLoader: ResourceLoader = resourceLoader;

    const { session } = await createAgentSession({
      cwd: params.realRootPath,
      agentDir: this.persistence.agentDir,
      modelRuntime: runtime,
      model: selectedModel,
      thinkingLevel: "off",
      // Disable default coding tools (bash/edit/write); supply only our confined read-only + graph tools
      noTools: "builtin",
      customTools,
      resourceLoader: safeLoader,
      sessionManager,
      settingsManager,
    });

    // Bind extension runner so before_agent_start & tool_call hooks are active
    await session.bindExtensions({});

    const entry: WorkspaceAgentEntry = {
      session,
      sessionId,
      revisionAtCreation: params.revision,
      context: this.getContext(params.workspaceId),
      currentSystemPrompt: params.systemPrompt,
      activeCollector: null,
    };
    entryHolder.current = entry;
    this.sessions.set(params.workspaceId, entry);

    return entry;
  }
}

function validateActions(
  actions: AgentGraphAction[],
  validNodeIds: ReadonlySet<string>,
  validEdgeIds: ReadonlySet<string>,
): AgentGraphAction[] {
  const out: AgentGraphAction[] = [];
  for (const action of actions) {
    if (action.type === "focusNode") {
      if (validNodeIds.has(action.nodeId)) out.push(action);
    } else if (action.type === "highlightNodes") {
      const nodeIds = action.nodeIds.filter((id) => validNodeIds.has(id));
      if (nodeIds.length) out.push({ type: "highlightNodes", nodeIds });
    } else if (action.type === "highlightEdges") {
      const edgeIds = action.edgeIds.filter((id) => validEdgeIds.has(id));
      if (edgeIds.length) out.push({ type: "highlightEdges", edgeIds });
    }
  }
  return out;
}

export { createExtensionRuntime };
