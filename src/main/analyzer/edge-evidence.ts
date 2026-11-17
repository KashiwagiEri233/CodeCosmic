import type { DiagramGraph, DiagramGraphNode } from "../../shared/graph.ts";

export interface EdgeEvidenceContext {
  readPaths: readonly string[];
  references: Readonly<Record<string, readonly string[]>>;
}

const README = /^readme(?:\.[a-z0-9]+)?$/i;

function covers(nodePath: string, candidatePath: string): boolean {
  return candidatePath === nodePath || candidatePath.startsWith(`${nodePath}/`);
}

export function applyEdgeEvidence(
  graph: DiagramGraph,
  context: EdgeEvidenceContext,
  fileTreeLookup: ReadonlySet<string>,
): {
  graph: DiagramGraph;
  strippedEvidenceCount: number;
  filledEvidenceCount: number;
} {
  const seen = new Set(context.readPaths);
  const readmes = new Set<string>();
  for (const filePath of fileTreeLookup) {
    if (README.test(filePath)) readmes.add(filePath);
  }

  const relevant = (
    file: string,
    from?: DiagramGraphNode,
    to?: DiagramGraphNode,
  ) => {
    if (readmes.has(file)) return true;
    if (!seen.has(file)) return false;
    if ([from?.path, to?.path].some((p) => p && covers(p, file))) return true;
    const references = context.references[file] ?? [];
    return [from?.path, to?.path].every(
      (p) => p && references.some((reference) => covers(p, reference)),
    );
  };

  const nodes = new Map<string, DiagramGraphNode>(
    graph.nodes.map((node) => [node.id, node]),
  );

  const support = (from?: DiagramGraphNode, to?: DiagramGraphNode) => {
    if (!from?.path || !to?.path) return null;
    for (const [a, b] of [
      [from.path, to.path],
      [to.path, from.path],
    ] as const) {
      for (const file of context.readPaths) {
        if (!covers(a, file)) continue;
        if (a === b) {
          if (file === a) return file;
          continue;
        }
        if (context.references[file]?.some((p) => covers(b, p))) {
          return file;
        }
      }
    }
    return null;
  };

  let strippedEvidenceCount = 0;
  let filledEvidenceCount = 0;
  const edges = graph.edges.map((edge) => {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    let evidencePath = edge.evidencePath ?? null;
    if (evidencePath && !relevant(evidencePath, from, to)) {
      strippedEvidenceCount += 1;
      evidencePath = null;
    }
    if (!evidencePath) {
      evidencePath = support(from, to);
      if (evidencePath) filledEvidenceCount += 1;
    }
    return evidencePath === (edge.evidencePath ?? null)
      ? edge
      : { ...edge, evidencePath };
  });

  return {
    graph:
      strippedEvidenceCount || filledEvidenceCount
        ? { ...graph, edges }
        : graph,
    strippedEvidenceCount,
    filledEvidenceCount,
  };
}
