import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  diagramGraphSchema,
  MAX_GRAPH_ATTEMPTS,
  type AnalysisProgressEvent,
  type AnalyzeWorkspaceOptions,
  type ArchitectureSnapshot,
  type DiagramGraph,
} from "../../shared/graph.ts";
import type { PersistenceService } from "../persistence/persistence-service.ts";
import type { WorkspaceService } from "../workspace/workspace-service.ts";
import {
  architectureOutputSchema,
  expandArchitectureGraph,
  extractJsonFromModelText,
} from "./architecture-output.ts";
import { applyEdgeEvidence } from "./edge-evidence.ts";
import {
  buildFileTreeLookup,
  formatGraphValidationFeedback,
  isRepairableWithoutRetry,
  normalizeKnownGraphPaths,
  parseDiagramGraph,
  stripUnknownGraphPaths,
  validateDiagramGraph,
} from "./graph-validation.ts";
import {
  SYSTEM_ARCHITECTURE_PROMPT,
  SYSTEM_GRAPH_REPAIR_PROMPT,
  toTaggedMessage,
} from "./prompts.ts";
import {
  prepareRepositoryContext,
  type LocalRepoData,
} from "./repository-context.ts";
import { buildLocalSourceContext } from "./source-context.ts";
import {
  buildStaticArchitectureSnapshot,
  toArchitectureSnapshot,
} from "./static-graph-builder.ts";

export type AnalyzerLlmCompleteFn = (params: {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}) => Promise<string>;

export interface AnalyzerServiceOptions {
  workspaceService: WorkspaceService;
  persistence: PersistenceService;
  modelRuntime?: ModelRuntime;
  /** Optional override for tests or custom LLM routing. */
  llmComplete?: AnalyzerLlmCompleteFn;
}

export class AnalyzerError extends Error {
  readonly code: string;

  constructor(message: string, code = "ANALYSIS_FAILED") {
    super(message);
    this.name = "AnalyzerError";
    this.code = code;
  }
}

export class AnalyzerService {
  private readonly workspaceService: WorkspaceService;
  private readonly persistence: PersistenceService;
  private readonly modelRuntime?: ModelRuntime;
  private readonly llmComplete?: AnalyzerLlmCompleteFn;
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(options: AnalyzerServiceOptions) {
    this.workspaceService = options.workspaceService;
    this.persistence = options.persistence;
    this.modelRuntime = options.modelRuntime;
    this.llmComplete = options.llmComplete;
  }

  async getCachedSnapshot(
    workspaceId: string,
  ): Promise<ArchitectureSnapshot | null> {
    this.workspaceService.getWorkspaceRecord(workspaceId);
    return this.persistence.loadSnapshot(workspaceId);
  }

  cancelAnalysis(workspaceId: string): boolean {
    const controller = this.activeControllers.get(workspaceId);
    if (!controller) return false;
    controller.abort(new DOMException("Analysis cancelled.", "AbortError"));
    this.activeControllers.delete(workspaceId);
    return true;
  }

  async analyzeWorkspace(
    options: Omit<AnalyzeWorkspaceOptions, "useLlm"> & {
      useLlm?: boolean | "auto";
    },
  ): Promise<ArchitectureSnapshot> {
    const { workspaceId, forceRefresh = false, useLlm = "auto" } = options;
    const sessionId = randomUUID();
    const record = this.workspaceService.getWorkspaceRecord(workspaceId);
    const scan = await this.workspaceService.scanWorkspace(workspaceId);
    const info = scan.info;

    const controller = new AbortController();
    if (options.signal) {
      if (options.signal.aborted) {
        controller.abort(options.signal.reason);
      } else {
        options.signal.addEventListener(
          "abort",
          () => controller.abort(options.signal?.reason),
          { once: true },
        );
      }
    }
    this.activeControllers.set(workspaceId, controller);

    const emit = (
      partial: Omit<AnalysisProgressEvent, "workspaceId" | "sessionId">,
    ) => {
      options.onProgress?.({
        workspaceId,
        sessionId,
        ...partial,
      });
    };

    try {
      emit({
        status: "started",
        message: `Analyzing workspace "${info.name}"...`,
        progress: 0.05,
      });

      if (!forceRefresh) {
        const cached = await this.persistence.loadSnapshot(workspaceId);
        if (cached && cached.revision === info.revision && !cached.stale) {
          const hit: ArchitectureSnapshot = {
            ...cached,
            stats: cached.stats
              ? { ...cached.stats, cacheHit: true }
              : undefined,
          };
          emit({
            status: "cached",
            message: "Loaded cached architecture snapshot.",
            progress: 1,
            snapshot: hit,
          });
          emit({
            status: "complete",
            message: "Architecture snapshot ready.",
            progress: 1,
            snapshot: hit,
          });
          return hit;
        }
      }

      controller.signal.throwIfAborted();
      emit({
        status: "scanning",
        message: "Scanning repository files and static dependencies...",
        progress: 0.25,
      });

      const repoData = await this.collectLocalRepoData(record.realRootPath, scan);
      const context = prepareRepositoryContext(repoData);
      const sourceContext = await buildLocalSourceContext({
        realRootPath: record.realRootPath,
        repoData,
        selectedPaths: context.selectedPaths,
        referencePaths: context.referencePaths,
        listedPaths: context.listedPaths,
        signal: controller.signal,
      });

      controller.signal.throwIfAborted();

      const completeFn = await this.resolveLlmCompleter(options);
      if (useLlm === true && !completeFn) {
        throw new AnalyzerError(
          "No LLM model or API key is configured for architecture analysis.",
          "LLM_NOT_CONFIGURED",
        );
      }

      let snapshot: ArchitectureSnapshot;
      if (useLlm !== false && completeFn) {
        emit({
          status: "graph_sent",
          message: "Synthesizing architecture graph with evidence validation...",
          progress: 0.55,
        });

        snapshot = await this.runLlmArchitecturePipeline({
          workspaceId,
          revision: info.revision,
          realRootPath: record.realRootPath,
          repoData,
          context,
          sourceContext,
          completeFn,
          signal: controller.signal,
          emit,
        });
      } else {
        emit({
          status: "graph",
          message: "Building deterministic static architecture graph...",
          progress: 0.75,
        });
        snapshot = await buildStaticArchitectureSnapshot({
          workspaceId,
          revision: info.revision,
          realRootPath: record.realRootPath,
          repoData,
          sourceContext,
        });
      }

      await this.persistence.saveSnapshot(snapshot);
      emit({
        status: "complete",
        message: "Architecture analysis complete.",
        progress: 1,
        snapshot,
      });
      return snapshot;
    } catch (error) {
      const code =
        error instanceof AnalyzerError
          ? error.code
          : error instanceof Error && error.name === "AbortError"
            ? "ANALYSIS_CANCELLED"
            : "ANALYSIS_FAILED";
      const message =
        error instanceof Error ? error.message : "Architecture analysis failed.";
      emit({
        status: "error",
        message,
        error: message,
        errorCode: code,
      });
      throw error;
    } finally {
      if (this.activeControllers.get(workspaceId) === controller) {
        this.activeControllers.delete(workspaceId);
      }
    }
  }

  private async collectLocalRepoData(
    realRootPath: string,
    scan: Awaited<ReturnType<WorkspaceService["scanWorkspace"]>>,
  ): Promise<LocalRepoData> {
    const { pathTypes, blobs } = scan;
    const allPaths = [...pathTypes.keys()].sort();
    const readmePath = allPaths.find((p) => /^readme(?:\.[a-z0-9]+)?$/i.test(p));
    let readme = "";
    if (readmePath) {
      try {
        readme = await readFile(path.resolve(realRootPath, readmePath), "utf8");
      } catch {
        readme = "";
      }
    }

    return {
      fileTree: allPaths.join("\n"),
      readme,
      pathTypes,
      sourceBlobs: blobs,
      treeTruncated: false,
    };
  }

  private async resolveLlmCompleter(options: {
    provider?: string;
    modelId?: string;
    apiKey?: string;
  }): Promise<AnalyzerLlmCompleteFn | null> {
    if (this.llmComplete) {
      return this.llmComplete;
    }

    const runtime =
      this.modelRuntime ??
      (await ModelRuntime.create({
        authPath: path.join(this.persistence.agentDir, "auth.json"),
        modelsPath: path.join(this.persistence.agentDir, "models.json"),
      }).catch(() => undefined));

    if (!runtime) return null;

    let selectedModel: Model<any> | undefined;
    if (options.provider && options.modelId) {
      selectedModel = runtime.getModel(options.provider, options.modelId);
    }
    if (!selectedModel) {
      const available = await runtime.getAvailable().catch(() => []);
      selectedModel = available[0];
    }
    if (!selectedModel) {
      return null;
    }

    const apiKey = options.apiKey?.trim();
    if (apiKey) {
      await runtime.setRuntimeApiKey(selectedModel.provider, apiKey);
    } else {
      const auth = await runtime.getAuth(selectedModel).catch(() => undefined);
      if (!auth) {
        return null;
      }
    }

    const modelToUse = selectedModel;
    return async ({ systemPrompt, userPrompt, signal }) => {
      const message = await runtime.completeSimple(
        modelToUse,
        {
          systemPrompt,
          messages: [
            {
              role: "user",
              content: userPrompt,
              timestamp: Date.now(),
            },
          ],
        },
        {
          ...(apiKey ? { apiKey } : {}),
          signal,
        },
      );

      if (message.stopReason === "error" || message.stopReason === "aborted") {
        throw new AnalyzerError(
          message.errorMessage || `Model request failed (${message.stopReason}).`,
          "LLM_REQUEST_FAILED",
        );
      }

      const text = message.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim();

      if (!text) {
        throw new AnalyzerError(
          "Model returned an empty architecture response.",
          "LLM_EMPTY_RESPONSE",
        );
      }
      return text;
    };
  }

  private async runLlmArchitecturePipeline(params: {
    workspaceId: string;
    revision: string;
    realRootPath: string;
    repoData: LocalRepoData;
    context: ReturnType<typeof prepareRepositoryContext>;
    sourceContext: Awaited<ReturnType<typeof buildLocalSourceContext>>;
    completeFn: AnalyzerLlmCompleteFn;
    signal: AbortSignal;
    emit: (partial: Omit<AnalysisProgressEvent, "workspaceId" | "sessionId">) => void;
  }): Promise<ArchitectureSnapshot> {
    const fileTreeLookup = buildFileTreeLookup(params.repoData.fileTree);

    const initialRaw = await params.completeFn({
      systemPrompt: SYSTEM_ARCHITECTURE_PROMPT,
      userPrompt: toTaggedMessage({
        file_tree: params.context.fileTree,
        readme: params.context.readme || "No README provided.",
        source_files: params.sourceContext.text,
      }),
      signal: params.signal,
    });

    let explanation = "";
    let candidateGraph: DiagramGraph | null = null;
    let validationFeedback = "";
    let previousRaw = extractJsonFromModelText(initialRaw);

    try {
      const parsedCombined = architectureOutputSchema.safeParse(
        JSON.parse(previousRaw) as unknown,
      );
      if (parsedCombined.success) {
        explanation = parsedCombined.data.explanation;
        candidateGraph = expandArchitectureGraph(parsedCombined.data.graph);
      }
    } catch {
      // Fall through to validation/repair loop
    }

    for (let attempt = 1; attempt <= MAX_GRAPH_ATTEMPTS; attempt++) {
      params.signal.throwIfAborted();
      if (attempt > 1 || !candidateGraph) {
        params.emit({
          status: attempt === 1 ? "graph" : "graph_retry",
          message:
            attempt === 1
              ? "Validating architecture graph..."
              : `Repairing architecture graph (${attempt}/${MAX_GRAPH_ATTEMPTS})...`,
          progress: 0.65 + attempt * 0.08,
        });

        if (!candidateGraph) {
          const repairRaw = await params.completeFn({
            systemPrompt: SYSTEM_GRAPH_REPAIR_PROMPT,
            userPrompt: toTaggedMessage({
              file_tree: params.context.fileTree,
              previous_graph: previousRaw,
              validation_feedback:
                validationFeedback ||
                "Output must match the diagram_graph JSON schema.",
            }),
            signal: params.signal,
          });
          previousRaw = extractJsonFromModelText(repairRaw);
          const parsed = parseDiagramGraph(previousRaw);
          if (!parsed.graph) {
            validationFeedback = formatGraphValidationFeedback(parsed.issues);
            if (attempt === MAX_GRAPH_ATTEMPTS) {
              throw new AnalyzerError(
                `Architecture graph failed schema validation: ${validationFeedback}`,
                "GRAPH_VALIDATION_FAILED",
              );
            }
            continue;
          }
          candidateGraph = parsed.graph;
        }
      }

      let normalized = normalizeKnownGraphPaths(candidateGraph, fileTreeLookup);
      const validation = validateDiagramGraph(normalized, fileTreeLookup);
      if (!validation.valid) {
        if (isRepairableWithoutRetry(validation.issues)) {
          normalized = stripUnknownGraphPaths(normalized, fileTreeLookup).graph;
        } else {
          validationFeedback = formatGraphValidationFeedback(validation.issues);
          previousRaw = JSON.stringify(normalized);
          candidateGraph = null;
          if (attempt === MAX_GRAPH_ATTEMPTS) {
            throw new AnalyzerError(
              `Architecture graph validation failed: ${validationFeedback}`,
              "GRAPH_VALIDATION_FAILED",
            );
          }
          continue;
        }
      }

      // Enforce edge evidence strictly (GitDiagram applyEdgeEvidence)
      const evidenced = applyEdgeEvidence(
        normalized,
        {
          readPaths: params.sourceContext.readPaths,
          references: params.sourceContext.references,
        },
        fileTreeLookup,
      ).graph;

      // Also verify that every diagram_graph check still holds
      const finalCheck = diagramGraphSchema.safeParse(evidenced);
      if (!finalCheck.success) {
        throw new AnalyzerError(
          "Final graph did not satisfy diagramGraphSchema.",
          "GRAPH_VALIDATION_FAILED",
        );
      }

      return toArchitectureSnapshot({
        workspaceId: params.workspaceId,
        revision: params.revision,
        realRootPath: params.realRootPath,
        mode: "hybrid",
        explanation:
          explanation ||
          "Architecture synthesized from repository files and static dependency evidence.",
        graph: evidenced,
        repoData: params.repoData,
        sourceContext: params.sourceContext,
      });
    }

    throw new AnalyzerError(
      "Exceeded maximum graph validation attempts.",
      "GRAPH_VALIDATION_FAILED",
    );
  }
}
