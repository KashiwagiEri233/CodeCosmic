export { CodeCosmicAgentService, AgentServiceError } from "./agent/agent-service.ts";
export { extractRawCitations, verifyCitations } from "./agent/citation-parser.ts";
export { AnalyzerService, AnalyzerError } from "./analyzer/analyzer-service.ts";
export { CodeCosmicBackend } from "./backend.ts";
export { registerIpcHandlers } from "./ipc/handlers.ts";
export { PersistenceService } from "./persistence/persistence-service.ts";
export { assertInsideWorkspace, WorkspaceSecurityError } from "./workspace/path-guard.ts";
export {
  WorkspaceFileError,
  WorkspaceNotFoundError,
  WorkspaceService,
} from "./workspace/workspace-service.ts";
