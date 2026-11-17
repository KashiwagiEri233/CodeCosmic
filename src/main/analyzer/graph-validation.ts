import { diagramGraphSchema, type DiagramGraph } from "../../shared/graph.ts";

export interface GraphValidationIssue {
  category: GraphValidationCategory;
  path: string;
  message: string;
}

export type GraphValidationCategory =
  | "schema_validation"
  | "invalid_json"
  | "duplicate_group_id"
  | "duplicate_node_id"
  | "unknown_group_id"
  | "missing_repository_path"
  | "missing_evidence_path"
  | "unknown_edge_source"
  | "unknown_edge_target";

export interface GraphValidationResult {
  valid: boolean;
  issues: GraphValidationIssue[];
}

function buildIssue(
  category: GraphValidationCategory,
  path: string,
  message: string,
): GraphValidationIssue {
  return { category, path, message };
}

export function buildFileTreeLookup(fileTree: string): Set<string> {
  return new Set(
    fileTree
      .split("\n")
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
}

export function parseDiagramGraph(rawOutput: string): {
  graph: DiagramGraph | null;
  issues: GraphValidationIssue[];
} {
  try {
    const parsed = JSON.parse(rawOutput) as unknown;
    const result = diagramGraphSchema.safeParse(parsed);
    if (!result.success) {
      return {
        graph: null,
        issues: result.error.issues.map((issue) =>
          buildIssue(
            "schema_validation",
            issue.path.join(".") || "graph",
            issue.message,
          ),
        ),
      };
    }

    return { graph: result.data, issues: [] };
  } catch (error) {
    return {
      graph: null,
      issues: [
        buildIssue(
          "invalid_json",
          "graph",
          error instanceof Error
            ? error.message
            : "Graph output was not valid JSON.",
        ),
      ],
    };
  }
}

export function validateDiagramGraph(
  graph: DiagramGraph,
  fileTreeLookup: Set<string>,
): GraphValidationResult {
  const issues: GraphValidationIssue[] = [];
  const groupIds = new Set<string>();
  const nodeIds = new Set<string>();

  graph.groups.forEach((group, index) => {
    if (groupIds.has(group.id)) {
      issues.push(
        buildIssue(
          "duplicate_group_id",
          `groups.${index}.id`,
          `Duplicate group id "${group.id}".`,
        ),
      );
    }
    groupIds.add(group.id);
  });

  graph.nodes.forEach((node, index) => {
    if (nodeIds.has(node.id)) {
      issues.push(
        buildIssue(
          "duplicate_node_id",
          `nodes.${index}.id`,
          `Duplicate node id "${node.id}".`,
        ),
      );
    }
    nodeIds.add(node.id);

    if (node.groupId && !groupIds.has(node.groupId)) {
      issues.push(
        buildIssue(
          "unknown_group_id",
          `nodes.${index}.groupId`,
          `Unknown group id "${node.groupId}" for node "${node.id}".`,
        ),
      );
    }

    if (node.path && !fileTreeLookup.has(node.path)) {
      issues.push(
        buildIssue(
          "missing_repository_path",
          `nodes.${index}.path`,
          `Path "${node.path}" does not exist in the repository file tree.`,
        ),
      );
    }
  });

  graph.edges.forEach((edge, index) => {
    if (!nodeIds.has(edge.from)) {
      issues.push(
        buildIssue(
          "unknown_edge_source",
          `edges.${index}.from`,
          `Unknown source node id "${edge.from}".`,
        ),
      );
    }
    if (!nodeIds.has(edge.to)) {
      issues.push(
        buildIssue(
          "unknown_edge_target",
          `edges.${index}.to`,
          `Unknown target node id "${edge.to}".`,
        ),
      );
    }
    if (edge.evidencePath && !fileTreeLookup.has(edge.evidencePath)) {
      issues.push(
        buildIssue(
          "missing_evidence_path",
          `edges.${index}.evidencePath`,
          `Evidence path "${edge.evidencePath}" does not exist in the repository file tree.`,
        ),
      );
    }
  });

  return { valid: issues.length === 0, issues };
}

export function formatGraphValidationFeedback(
  issues: GraphValidationIssue[],
): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n");
}

const REPAIRABLE_PATH_CATEGORIES = new Set<GraphValidationCategory>([
  "missing_repository_path",
  "missing_evidence_path",
]);

export function stripUnknownGraphPaths(
  graph: DiagramGraph,
  fileTreeLookup: Set<string>,
): {
  graph: DiagramGraph;
  strippedPathCount: number;
  strippedEvidenceCount: number;
} {
  let strippedPathCount = 0;
  let strippedEvidenceCount = 0;

  const nodes = graph.nodes.map((node) => {
    if (node.path && !fileTreeLookup.has(node.path)) {
      strippedPathCount += 1;
      return { ...node, path: null };
    }
    return node;
  });

  const edges = graph.edges.map((edge) => {
    if (edge.evidencePath && !fileTreeLookup.has(edge.evidencePath)) {
      strippedEvidenceCount += 1;
      return { ...edge, evidencePath: null };
    }
    return edge;
  });

  if (!strippedPathCount && !strippedEvidenceCount) {
    return { graph, strippedPathCount: 0, strippedEvidenceCount: 0 };
  }

  return {
    graph: { ...graph, nodes, edges },
    strippedPathCount,
    strippedEvidenceCount,
  };
}

export function isRepairableWithoutRetry(
  issues: GraphValidationIssue[],
): boolean {
  return (
    issues.length > 0 &&
    issues.every((issue) => REPAIRABLE_PATH_CATEGORIES.has(issue.category))
  );
}

export function normalizeKnownGraphPaths(
  graph: DiagramGraph,
  paths: Set<string>,
): DiagramGraph {
  const canonical = (candidate: string) => {
    if (paths.has(candidate)) return candidate;
    const repaired = candidate.replace(/^\.\//, "").replace(/\/+$/, "");
    return paths.has(repaired) ? repaired : candidate;
  };
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.path && !paths.has(node.path)
        ? { ...node, path: canonical(node.path) }
        : node,
    ),
    edges: graph.edges.map((edge) => {
      if (edge.evidencePath === undefined) return edge;
      const evidencePath = edge.evidencePath?.trim()
        ? canonical(edge.evidencePath.trim())
        : null;
      return evidencePath === edge.evidencePath
        ? edge
        : { ...edge, evidencePath };
    }),
  };
}
