import dagre from "@dagrejs/dagre";
import type { ArchitectureSnapshot } from "@shared/graph";

export const NODE_WIDTH = 236;
export const NODE_HEIGHT = 78;
export const GROUP_PADDING = 22;
export const GROUP_HEADER = 30;

export interface XY {
  x: number;
  y: number;
}

/** Computes top-left positions for every node using a layered layout, keeping groups together. */
export function layoutSnapshot(snapshot: ArchitectureSnapshot, direction: "LR" | "TB"): Record<string, XY> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g: any = new dagre.graphlib.Graph({ compound: true, multigraph: true });
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 36 : 48,
    ranksep: direction === "LR" ? 110 : 90,
    edgesep: 18,
    marginx: 24,
    marginy: 24,
  });
  g.setDefaultEdgeLabel(() => ({}));

  const groupIds = new Set((snapshot.groups ?? []).map((gr) => gr.id));
  for (const groupId of groupIds) {
    g.setNode(`group:${groupId}`, { paddingTop: GROUP_HEADER + 8 });
  }

  for (const node of snapshot.nodes) {
    g.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
    if (node.groupId && groupIds.has(node.groupId)) {
      g.setParent(node.id, `group:${node.groupId}`);
    }
  }

  const nodeIds = new Set(snapshot.nodes.map((n) => n.id));
  for (const edge of snapshot.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target) || edge.source === edge.target) continue;
    g.setEdge(edge.source, edge.target, { weight: edge.confidence === "static" ? 2 : 1 }, edge.id);
  }

  try {
    dagre.layout(g);
  } catch {
    return gridFallback(snapshot);
  }

  const positions: Record<string, XY> = {};
  for (const node of snapshot.nodes) {
    const n = g.node(node.id);
    if (!n || !Number.isFinite(n.x)) return gridFallback(snapshot);
    positions[node.id] = { x: n.x - NODE_WIDTH / 2, y: n.y - NODE_HEIGHT / 2 };
  }
  return positions;
}

function gridFallback(snapshot: ArchitectureSnapshot): Record<string, XY> {
  const cols = Math.max(1, Math.ceil(Math.sqrt(snapshot.nodes.length)));
  const positions: Record<string, XY> = {};
  snapshot.nodes.forEach((node, i) => {
    positions[node.id] = {
      x: (i % cols) * (NODE_WIDTH + 60),
      y: Math.floor(i / cols) * (NODE_HEIGHT + 60),
    };
  });
  return positions;
}
