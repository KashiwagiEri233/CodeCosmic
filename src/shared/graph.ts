import { z } from "zod";

export const MAX_GRAPH_GROUPS = 10;
export const MAX_GRAPH_NODES = 34;
export const MAX_GRAPH_EDGES = 48;
export const MAX_GRAPH_LABEL_LENGTH = 72;
export const MAX_GRAPH_TYPE_LENGTH = 72;
export const MAX_GRAPH_DESCRIPTION_LENGTH = 240;
export const MAX_GRAPH_PATH_LENGTH = 512;
export const MAX_GRAPH_ATTEMPTS = 3;

export interface SourceLocation {
  /** Relative POSIX path inside workspace root. */
  path: string;
  /** 1-indexed start line. */
  startLine: number;
  /** 1-indexed end line. */
  endLine: number;
  /** Indicates whether the citation was checked against saved disk or unsaved editor buffer. */
  bufferState?: "saved" | "unsaved";
}

export type GraphNodeKind = "module" | "file" | "service" | "database" | "actor";

export type GraphNodeShape =
  | "box"
  | "database"
  | "queue"
  | "document"
  | "circle"
  | "hexagon";

export interface GraphGroup {
  id: string;
  label: string;
  summary?: string | null;
}

export interface GraphNode {
  id: string;
  label: string;
  kind: GraphNodeKind;
  summary?: string;
  groupId?: string | null;
  path?: string | null;
  shape?: GraphNodeShape | null;
  locations: SourceLocation[];
}

export type GraphEdgeRelation = "imports" | "calls" | "contains" | "inferred";
export type GraphEdgeConfidence = "static" | "inferred";

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string | null;
  relation: GraphEdgeRelation;
  confidence: GraphEdgeConfidence;
  style?: "solid" | "dashed" | null;
  evidencePath?: string | null;
  description?: string | null;
}

export interface ArchitectureSnapshot {
  workspaceId: string;
  revision: string;
  /** Architecture-only file metadata fingerprint (ignores gitHead, build artifacts, .codecosmic/). */
  archRevision?: string;
  /** Content hash of architecture source files so timestamp-only changes still reuse saved snapshots. */
  sourceHash?: string;
  generatedAt: string;
  /** ISO timestamp when this snapshot was persisted or saved to project. */
  savedAt?: string;
  /** True when a matching copy is saved in `<workspace>/.codecosmic/architecture.json`. */
  savedInProject?: boolean;
  /** Model metadata recorded when generated with an AI model. */
  model?: {
    provider: string;
    modelId: string;
  };
  mode: "static" | "hybrid";
  explanation?: string;
  /** GitDiagram-compatible compiled Mermaid flowchart definition (`flowchart TD` / `flowchart LR`). */
  compiledDiagram?: string;
  /** Distinct top/module directories scanned across the repository. */
  scannedDirectories?: string[];
  groups?: GraphGroup[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  stale?: boolean;
  stats?: {
    totalFiles: number;
    analyzedFiles: number;
    staticEdges: number;
    inferredEdges: number;
    cacheHit: boolean;
  };
}

export function normalizeDiagramText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function renderableDiagramTextSchema(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine((value) => normalizeDiagramText(value).length > 0, {
      message: "Must contain visible text.",
    });
}

export const diagramNodeShapeSchema = z.enum([
  "box",
  "database",
  "queue",
  "document",
  "circle",
  "hexagon",
]);

export const diagramEdgeStyleSchema = z.enum(["solid", "dashed"]);

export const diagramGroupSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*$/),
  label: renderableDiagramTextSchema(MAX_GRAPH_LABEL_LENGTH),
  description: z.string().trim().max(MAX_GRAPH_DESCRIPTION_LENGTH).nullable(),
});

export const diagramNodeSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*$/),
  label: renderableDiagramTextSchema(MAX_GRAPH_LABEL_LENGTH),
  type: renderableDiagramTextSchema(MAX_GRAPH_TYPE_LENGTH),
  description: z.string().trim().max(MAX_GRAPH_DESCRIPTION_LENGTH).nullable(),
  groupId: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*$/)
    .nullable(),
  path: z.string().trim().min(1).max(MAX_GRAPH_PATH_LENGTH).nullable(),
  shape: diagramNodeShapeSchema.nullable(),
});

export const diagramEdgeSchema = z.object({
  from: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*$/),
  to: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*$/),
  label: renderableDiagramTextSchema(MAX_GRAPH_LABEL_LENGTH).nullable(),
  description: z.string().trim().max(MAX_GRAPH_DESCRIPTION_LENGTH).nullable(),
  style: diagramEdgeStyleSchema.nullable(),
  evidencePath: z
    .string()
    .trim()
    .max(MAX_GRAPH_PATH_LENGTH)
    .nullable()
    .default(null),
});

export const diagramGraphSchema = z.object({
  groups: z.array(diagramGroupSchema).max(MAX_GRAPH_GROUPS),
  nodes: z.array(diagramNodeSchema).min(1).max(MAX_GRAPH_NODES),
  edges: z.array(diagramEdgeSchema).max(MAX_GRAPH_EDGES),
});

export type DiagramGraphNode = z.infer<typeof diagramNodeSchema>;
export type DiagramGraphEdge = Omit<
  z.infer<typeof diagramEdgeSchema>,
  "evidencePath"
> & { evidencePath?: string | null };
export type DiagramGraph = Omit<z.infer<typeof diagramGraphSchema>, "edges"> & {
  edges: DiagramGraphEdge[];
};

export type AnalysisStage =
  | "started"
  | "cached"
  | "scanning"
  | "explanation_sent"
  | "explanation"
  | "explanation_chunk"
  | "graph_sent"
  | "graph"
  | "graph_retry"
  | "complete"
  | "error";

export interface AnalysisProgressEvent {
  workspaceId: string;
  sessionId: string;
  status: AnalysisStage;
  message?: string;
  chunk?: string;
  /** Accumulated explanation markdown streamed so far. */
  explanationText?: string;
  progress?: number;
  snapshot?: ArchitectureSnapshot;
  error?: string;
  errorCode?: string;
}

export interface AnalyzeWorkspaceOptions {
  workspaceId: string;
  forceRefresh?: boolean;
  /** When false or when no LLM model/key is configured, produces verified static snapshot. */
  useLlm?: boolean;
  /** Also save generated snapshot to `<workspace>/.codecosmic/architecture.json`. */
  saveToProject?: boolean;
  provider?: string;
  modelId?: string;
  apiKey?: string;
  signal?: AbortSignal;
  onProgress?: (event: AnalysisProgressEvent) => void;
}

const persistedLocationSchema = z.object({
  path: z.string(),
  startLine: z.number(),
  endLine: z.number(),
  bufferState: z.enum(["saved", "unsaved"]).optional(),
});

const persistedGroupSchema = z.object({
  id: z.string(),
  label: z.string(),
  summary: z.string().nullable().optional(),
});

const persistedNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["module", "file", "service", "database", "actor"]),
  summary: z.string().optional(),
  groupId: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  shape: diagramNodeShapeSchema.nullable().optional(),
  locations: z.array(persistedLocationSchema).default([]),
});

const persistedEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  label: z.string().nullable().optional(),
  relation: z.enum(["imports", "calls", "contains", "inferred"]),
  confidence: z.enum(["static", "inferred"]),
  style: diagramEdgeStyleSchema.nullable().optional(),
  evidencePath: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});

export const persistedSnapshotSchema = z.object({
  workspaceId: z.string().min(1).default("project"),
  revision: z.string().min(1),
  archRevision: z.string().min(1).optional(),
  sourceHash: z.string().min(1).optional(),
  generatedAt: z.string().min(1),
  savedAt: z.string().min(1).optional(),
  savedInProject: z.boolean().optional(),
  model: z
    .object({
      provider: z.string().min(1),
      modelId: z.string().min(1),
    })
    .optional(),
  mode: z.enum(["static", "hybrid"]),
  explanation: z.string().optional(),
  compiledDiagram: z.string().optional(),
  scannedDirectories: z.array(z.string()).optional(),
  groups: z.array(persistedGroupSchema).optional(),
  nodes: z.array(persistedNodeSchema).min(1),
  edges: z.array(persistedEdgeSchema),
  stale: z.boolean().optional(),
  stats: z
    .object({
      totalFiles: z.number(),
      analyzedFiles: z.number(),
      staticEdges: z.number(),
      inferredEdges: z.number(),
      cacheHit: z.boolean(),
    })
    .optional(),
});

/** Validates a parsed JSON object as an `ArchitectureSnapshot`, returning `null` if invalid. */
export function parsePersistedSnapshot(raw: unknown): ArchitectureSnapshot | null {
  const parsed = persistedSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
