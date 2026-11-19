import type { SourceLocation } from "./graph.ts";

export interface UnsavedBufferInfo {
  path: string;
  lineCount: number;
  dirty: boolean;
  /** Optional buffer text preview/content when renderer forwards unsaved buffer state. */
  content?: string;
}

export interface AgentCodeSnippet {
  id: string;
  path: string;
  content: string;
  language: string;
  startLine: number;
  endLine: number;
  /** True for the whole editor buffer, including unsaved changes. */
  wholeFile: boolean;
  bufferState: "saved" | "unsaved";
}

export interface AgentContextState {
  workspaceId: string;
  graphRevision?: string;
  selectedNodeId?: string | null;
  activeFilePath?: string | null;
  unsavedFiles?: Record<string, UnsavedBufferInfo>;
  /** Explicitly attached editor content for the current question only. */
  codeSnippets?: AgentCodeSnippet[];
}

export interface AgentCitation extends SourceLocation {
  revision: string;
  sourceVersion: "saved" | "editor-buffer";
  verified: boolean;
}

export type AgentGraphAction =
  | { type: "focusNode"; nodeId: string }
  | { type: "highlightNodes"; nodeIds: string[] }
  | { type: "highlightEdges"; edgeIds: string[] };

export interface AgentResponse {
  sessionId: string;
  workspaceId: string;
  answer: string;
  citations: AgentCitation[];
  actions: AgentGraphAction[];
  evidenceStatus: "grounded" | "insufficient_evidence";
  usedTools: string[];
  model?: {
    provider: string;
    id: string;
  };
}

export interface AgentPromptRequest {
  workspaceId: string;
  prompt: string;
  context?: Partial<AgentContextState>;
  provider?: string;
  modelId?: string;
  apiKey?: string;
  sessionId?: string;
}

export type AgentStreamEvent =
  | { type: "session_started"; sessionId: string; workspaceId: string }
  | { type: "text_delta"; sessionId: string; delta: string }
  | { type: "thinking_delta"; sessionId: string; delta: string }
  | { type: "tool_start"; sessionId: string; toolName: string; args: unknown }
  | { type: "tool_end"; sessionId: string; toolName: string; isError: boolean }
  | { type: "action_emitted"; sessionId: string; action: AgentGraphAction }
  | { type: "complete"; sessionId: string; response: AgentResponse }
  | { type: "error"; sessionId: string; error: string; errorCode?: string };
