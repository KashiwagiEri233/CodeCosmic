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
import type { SecurityLogger } from "../workspace/path-guard.ts";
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
  extractTaggedSection,
  SYSTEM_ARCHITECTURE_PROMPT,
  SYSTEM_FIRST_PROMPT,
  SYSTEM_GRAPH_PROMPT,
  SYSTEM_GRAPH_REPAIR_PROMPT,
  toTaggedMessage,
} from "./prompts.ts";
import {
  prepareRepositoryContext,
  type LocalRepoData,
} from "./repository-context.ts";
import {
  computeArchRevision,
  computeSourceContentHash,
  evaluateSnapshotFreshness,
} from "./snapshot-fingerprint.ts";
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

type AnalyzerLlmStreamFn = (params: {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  onChunk: (delta: string, accumulated: string) => void;
}) => Promise<string>;

interface ResolvedLlmTransport {
  complete: AnalyzerLlmCompleteFn;
  stream?: AnalyzerLlmStreamFn;
  preferTwoPass: boolean;
  modelInfo?: { provider: string; modelId: string };
}

export interface AnalyzerServiceOptions {
  workspaceService: WorkspaceService;
  persistence: PersistenceService;
  modelRuntime?: ModelRuntime;
  /** Optional override for tests or custom LLM routing. */
  llmComplete?: AnalyzerLlmCompleteFn;
  securityLogger?: SecurityLogger;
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
  private readonly securityLogger?: SecurityLogger;
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(options: AnalyzerServiceOptions) {
    this.workspaceService = options.workspaceService;
    this.persistence = options.persistence;
    this.modelRuntime = options.modelRuntime;
    this.llmComplete = options.llmComplete;
    this.securityLogger = options.securityLogger;
  }

  async getCachedSnapshot(
    workspaceId: string,
  ): Promise<ArchitectureSnapshot | null> {
    const record = this.workspaceService.getWorkspaceRecord(workspaceId);
    const saved = await this.persistence.resolveBestSnapshot(
      workspaceId,
      record.realRootPath,
      this.securityLogger,
    );
    if (!saved) return null;

    const scan = await this.workspaceService.scanWorkspace(workspaceId);
    const freshness = await evaluateSnapshotFreshness({
      snapshot: saved,
      revision: scan.info.revision,
      realRootPath: record.realRootPath,
      pathTypes: scan.pathTypes,
      blobs: scan.blobs,
    });

    const resolved: ArchitectureSnapshot = {
      ...saved,
      workspaceId,
      stale: !freshness.fresh,
    };

    if (saved.savedInProject) {
      const appSnap = await this.persistence.loadSnapshot(workspaceId);
      if (
        !appSnap ||
        appSnap.generatedAt !== resolved.generatedAt ||
        appSnap.revision !== resolved.revision
      ) {
        await this.persistence.saveSnapshot(resolved);
      }
    }

    return resolved;
  }

  async saveSnapshotToProject(
    workspaceId: string,
  ): Promise<ArchitectureSnapshot> {
    const record = this.workspaceService.getWorkspaceRecord(workspaceId);
    const current = await this.persistence.resolveBestSnapshot(
      workspaceId,
      record.realRootPath,
      this.securityLogger,
    );
    if (!current) {
      throw new AnalyzerError(
        "No architecture snapshot available to save.",
        "NO_SNAPSHOT_TO_SAVE",
      );
    }

    const scan = await this.workspaceService.scanWorkspace(workspaceId);
    const freshness = await evaluateSnapshotFreshness({
      snapshot: current,
      revision: scan.info.revision,
      realRootPath: record.realRootPath,
      pathTypes: scan.pathTypes,
      blobs: scan.blobs,
    });

    const saved = await this.persistence.saveProjectSnapshot(
      record.realRootPath,
      { ...current, workspaceId },
      this.securityLogger,
    );
    const persistedForAppData: ArchitectureSnapshot = {
      ...saved,
      stale: !freshness.fresh,
    };
    await this.persistence.saveSnapshot(persistedForAppData);
    return persistedForAppData;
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
        const cached = await this.persistence.resolveBestSnapshot(
          workspaceId,
          record.realRootPath,
          this.securityLogger,
        );
        if (cached && cached.compiledDiagram) {
          const freshness = await evaluateSnapshotFreshness({
            snapshot: cached,
            revision: info.revision,
            realRootPath: record.realRootPath,
            pathTypes: scan.pathTypes,
            blobs: scan.blobs,
            signal: controller.signal,
          });
          const modeCompatible = !(useLlm === true && cached.mode === "static");
          if (freshness.fresh && modeCompatible) {
            let hit: ArchitectureSnapshot = {
              ...cached,
              workspaceId,
              stale: false,
              stats: cached.stats
                ? { ...cached.stats, cacheHit: true }
                : undefined,
            };
            if (options.saveToProject && !hit.savedInProject) {
              const savedProj = await this.persistence.saveProjectSnapshot(
                record.realRootPath,
                hit,
                this.securityLogger,
              );
              hit = {
                ...savedProj,
                stats: hit.stats,
              };
            }
            await this.persistence.saveSnapshot({
              ...hit,
              stats: hit.stats ? { ...hit.stats, cacheHit: false } : undefined,
            });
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

      const llmTransport = await this.resolveLlmTransport(options);
      if (useLlm === true && !llmTransport) {
        throw new AnalyzerError(
          "No LLM model or API key is configured for architecture analysis.",
          "LLM_NOT_CONFIGURED",
        );
      }

      let snapshot: ArchitectureSnapshot;
      let activeTransport: ResolvedLlmTransport | null = null;
      if (useLlm !== false && llmTransport) {
        activeTransport = llmTransport;
        snapshot = await this.runLlmArchitecturePipeline({
          workspaceId,
          revision: info.revision,
          realRootPath: record.realRootPath,
          repoData,
          context,
          sourceContext,
          llmTransport,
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

      const archRevision = computeArchRevision(scan.pathTypes, scan.blobs);
      const sourceHash = await computeSourceContentHash(
        record.realRootPath,
        scan.pathTypes,
        scan.blobs,
        controller.signal,
      );
      snapshot = {
        ...snapshot,
        archRevision,
        ...(sourceHash ? { sourceHash } : {}),
        savedAt: snapshot.generatedAt,
        savedInProject: false,
        ...(activeTransport?.modelInfo && snapshot.mode === "hybrid"
          ? { model: activeTransport.modelInfo }
          : {}),
      };

      if (options.saveToProject) {
        snapshot = await this.persistence.saveProjectSnapshot(
          record.realRootPath,
          snapshot,
          this.securityLogger,
        );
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

  private async resolveLlmTransport(options: {
    provider?: string;
    modelId?: string;
    apiKey?: string;
  }): Promise<ResolvedLlmTransport | null> {
    if (this.llmComplete) {
      return {
        complete: this.llmComplete,
        preferTwoPass: false,
      };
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
    const complete: AnalyzerLlmCompleteFn = async ({ systemPrompt, userPrompt, signal }) => {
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

    const stream: AnalyzerLlmStreamFn = async ({
      systemPrompt,
      userPrompt,
      signal,
      onChunk,
    }) => {
      const eventStream = runtime.streamSimple(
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

      let accumulated = "";
      for await (const event of eventStream) {
        if (event.type === "text_delta" && event.delta) {
          accumulated += event.delta;
          onChunk(event.delta, accumulated);
        }
      }
      const finalMsg = await eventStream.result();
      if (finalMsg.stopReason === "error" || finalMsg.stopReason === "aborted") {
        throw new AnalyzerError(
          finalMsg.errorMessage || `Model request failed (${finalMsg.stopReason}).`,
          "LLM_REQUEST_FAILED",
        );
      }

      const text =
        accumulated.trim() ||
        finalMsg.content
          .filter((part): part is { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join("\n")
          .trim();

      if (!text) {
        throw new AnalyzerError(
          "Model returned an empty architecture explanation.",
          "LLM_EMPTY_RESPONSE",
        );
      }
      return text;
    };

    return {
      complete,
      stream,
      preferTwoPass: true,
      modelInfo: {
        provider: modelToUse.provider,
        modelId: modelToUse.id,
      },
    };
  }

  private async runLlmArchitecturePipeline(params: {
    workspaceId: string;
    revision: string;
    realRootPath: string;
    repoData: LocalRepoData;
    context: ReturnType<typeof prepareRepositoryContext>;
    sourceContext: Awaited<ReturnType<typeof buildLocalSourceContext>>;
    llmTransport: ResolvedLlmTransport;
    signal: AbortSignal;
    emit: (partial: Omit<AnalysisProgressEvent, "workspaceId" | "sessionId">) => void;
  }): Promise<ArchitectureSnapshot> {
    const fileTreeLookup = buildFileTreeLookup(params.repoData.fileTree);
    const repoInput = toTaggedMessage({
      file_tree: params.context.fileTree,
      readme: params.context.readme || "No README provided.",
      source_files: params.sourceContext.text,
    });

    let explanation = "";
    let candidateGraph: DiagramGraph | null = null;
    let validationFeedback = "";
    let previousRaw = "";

    if (params.llmTransport.preferTwoPass) {
      // GitDiagram Pass 1: stream rich <explanation> first
      params.emit({
        status: "explanation_sent",
        message: "Sending architecture explanation request...",
        progress: 0.35,
      });
      params.emit({
        status: "explanation",
        message: "Analyzing repository structure and workflow...",
        progress: 0.4,
      });

      let streamed = "";
      const rawExplanation = params.llmTransport.stream
        ? await params.llmTransport.stream({
            systemPrompt: SYSTEM_FIRST_PROMPT,
            userPrompt: repoInput,
            signal: params.signal,
            onChunk: (delta, acc) => {
              const cleaned = extractTaggedSection(acc, "explanation");
              const newChunk = cleaned.slice(streamed.length);
              if (newChunk) {
                streamed = cleaned;
                params.emit({
                  status: "explanation_chunk",
                  chunk: newChunk,
                  explanationText: cleaned,
                  progress: 0.5,
                });
              } else if (delta && !acc.includes("<explanation>")) {
                params.emit({
                  status: "explanation_chunk",
                  chunk: delta,
                  explanationText: acc,
                  progress: 0.5,
                });
              }
            },
          })
        : await params.llmTransport.complete({
            systemPrompt: SYSTEM_FIRST_PROMPT,
            userPrompt: repoInput,
            signal: params.signal,
          });

      explanation = extractTaggedSection(rawExplanation, "explanation");
      if (!explanation) {
        throw new AnalyzerError(
          "Model returned an empty architecture explanation.",
          "LLM_EMPTY_RESPONSE",
        );
      }

      // GitDiagram Pass 2: translate <explanation> into diagramGraphSchema
      params.emit({
        status: "graph_sent",
        message: "Planning architecture diagram from explanation...",
        explanationText: explanation,
        progress: 0.65,
      });

      const graphRaw = await params.llmTransport.complete({
        systemPrompt: SYSTEM_GRAPH_PROMPT,
        userPrompt: toTaggedMessage({
          explanation,
          file_tree: params.context.fileTree,
        }),
        signal: params.signal,
      });

      previousRaw = extractJsonFromModelText(graphRaw);
      const parsed = parseDiagramGraph(previousRaw);
      if (parsed.graph) {
        candidateGraph = parsed.graph;
      } else {
        validationFeedback = formatGraphValidationFeedback(parsed.issues);
      }
    } else {
      params.emit({
        status: "graph_sent",
        message: "Synthesizing architecture graph with evidence validation...",
        progress: 0.55,
      });

      const initialRaw = await params.llmTransport.complete({
        systemPrompt: SYSTEM_ARCHITECTURE_PROMPT,
        userPrompt: repoInput,
        signal: params.signal,
      });

      previousRaw = extractJsonFromModelText(initialRaw);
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
          progress: 0.68 + attempt * 0.08,
        });

        if (!candidateGraph) {
          const repairRaw = await params.llmTransport.complete({
            systemPrompt: SYSTEM_GRAPH_REPAIR_PROMPT,
            userPrompt: toTaggedMessage({
              ...(explanation ? { explanation } : {}),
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
