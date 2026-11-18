import type { Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CodeCosmicAgentService } from "./agent/agent-service.ts";
import {
  type AnalyzerLlmCompleteFn,
  AnalyzerService,
} from "./analyzer/analyzer-service.ts";
import { PersistenceService } from "./persistence/persistence-service.ts";
import type { SecurityLogger } from "./workspace/path-guard.ts";
import { WorkspaceService } from "./workspace/workspace-service.ts";

export interface CodeCosmicBackendOptions {
  dataDir?: string;
  modelRuntime?: ModelRuntime;
  defaultModel?: Model<any>;
  inMemorySessions?: boolean;
  llmComplete?: AnalyzerLlmCompleteFn;
  securityLogger?: SecurityLogger;
}

export class CodeCosmicBackend {
  readonly persistence: PersistenceService;
  readonly workspace: WorkspaceService;
  readonly analyzer: AnalyzerService;
  readonly agent: CodeCosmicAgentService;

  constructor(options: CodeCosmicBackendOptions = {}) {
    this.persistence = new PersistenceService({
      dataDir: options.dataDir,
    });
    this.workspace = new WorkspaceService({
      persistence: this.persistence,
      securityLogger: options.securityLogger,
    });
    this.analyzer = new AnalyzerService({
      workspaceService: this.workspace,
      persistence: this.persistence,
      modelRuntime: options.modelRuntime,
      llmComplete: options.llmComplete,
      securityLogger: options.securityLogger,
    });
    this.agent = new CodeCosmicAgentService({
      workspaceService: this.workspace,
      persistence: this.persistence,
      modelRuntime: options.modelRuntime,
      defaultModel: options.defaultModel,
      inMemorySessions: options.inMemorySessions,
      securityLogger: options.securityLogger,
    });
  }

  dispose(): void {
    this.agent.disposeAll();
  }
}
