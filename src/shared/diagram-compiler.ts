import {
  normalizeDiagramText,
  type ArchitectureSnapshot,
  type DiagramGraph,
  type DiagramGraphEdge,
  type DiagramGraphNode,
} from "./graph.ts";

function escapeMermaidText(value: string): string {
  const escaped = normalizeDiagramText(value)
    .replace(/&/g, "&amp;")
    .replace(/#/g, "&#35;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/`/g, "&#96;")
    .replace(/\\/g, "&#92;")
    .replace(/\|/g, "&#124;")
    .replace(/\[/g, "&#91;")
    .replace(/\]/g, "&#93;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;")
    .replace(/\(/g, "&#40;")
    .replace(/\)/g, "&#41;")
    .trim();

  return escaped || "Unnamed";
}

const genericNodeTypes = new Set([
  "app",
  "application",
  "component",
  "directory",
  "folder",
  "library",
  "module",
  "package",
  "project",
  "repo",
  "repository",
  "service",
  "system",
  "utility",
  "file",
  "actor",
  "database",
]);

const MAX_NODE_FILE_HINT_LENGTH = 26;

function detailForNode(node: DiagramGraphNode): string | null {
  const type = node.type.trim();
  if (!type) return null;

  const normalizedType = type.toLowerCase();
  const normalizedLabel = node.label.trim().toLowerCase();
  if (
    genericNodeTypes.has(normalizedType) ||
    normalizedType === normalizedLabel ||
    normalizedType.includes(normalizedLabel) ||
    normalizedLabel.includes(normalizedType) ||
    type.split(/\s+/).length > 4
  ) {
    return null;
  }

  return escapeMermaidText(type);
}

function fileHintForNode(node: DiagramGraphNode): string | null {
  const nodePath = node.path?.trim();
  if (!nodePath || nodePath.endsWith("/")) return null;

  const fileName = nodePath.split("/").pop()?.trim();
  if (!fileName || fileName.length > MAX_NODE_FILE_HINT_LENGTH) return null;
  if (fileName.toLowerCase() === node.label.trim().toLowerCase()) return null;

  return `[${escapeMermaidText(fileName)}]`;
}

function labelForNode(node: DiagramGraphNode): string {
  const primaryLabel = escapeMermaidText(node.label);
  const secondaryDetail = detailForNode(node);
  const fileHint = fileHintForNode(node);
  return [primaryLabel, secondaryDetail ?? fileHint].filter(Boolean).join("<br/>");
}

export function mermaidNodeId(nodeId: string): string {
  return `node_${nodeId}`;
}

export function mermaidGroupId(groupId: string): string {
  return `group_${groupId}`;
}

function renderNode(node: DiagramGraphNode): string {
  const label = labelForNode(node);
  const shape = node.shape ?? "box";
  const nodeId = mermaidNodeId(node.id);

  switch (shape) {
    case "database":
      return `${nodeId}[("${label}")]`;
    case "circle":
      return `${nodeId}(("${label}"))`;
    case "hexagon":
      return `${nodeId}{{"${label}"}}`;
    case "queue":
    case "document":
    case "box":
    default:
      return `${nodeId}["${label}"]`;
  }
}

function renderEdge(edge: DiagramGraphEdge): string {
  const connector = edge.style === "dashed" ? "-.->" : "-->";
  const from = mermaidNodeId(edge.from);
  const to = mermaidNodeId(edge.to);
  if (!edge.label) {
    return `${from} ${connector} ${to}`;
  }
  return `${from} ${connector}|"${escapeMermaidText(edge.label)}"| ${to}`;
}

const toneClassNames = [
  "toneBlue",
  "toneAmber",
  "toneMint",
  "toneRose",
  "toneIndigo",
  "toneTeal",
] as const;

export function toneClassForNode(
  node: DiagramGraphNode,
  groupOrder: Map<string, number>,
): string {
  const groupIndex = node.groupId ? groupOrder.get(node.groupId) : undefined;
  if (groupIndex !== undefined) {
    return toneClassNames[groupIndex % toneClassNames.length]!;
  }
  const words = `${node.label} ${node.type}`.toLowerCase();
  if (
    node.shape === "database" ||
    /database|storage|cache|postgres|sqlite|redis|clickhouse|db|persistence/.test(words)
  ) {
    return "toneAmber";
  }
  if (/queue|worker|background|scheduler|task/.test(words)) return "toneRose";
  if (/client|browser|user|frontend|view|screen|ui\b|renderer|用户|调用方/.test(words)) {
    return "toneBlue";
  }
  if (/api|server|route|request|handler|webhook|main/.test(words)) return "toneMint";
  if (!node.path || /model|inference|provider|integration|agent/.test(words)) return "toneIndigo";
  return "toneTeal";
}

function safeId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "node";
  return /^[a-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

/**
 * Converts a CodeCosmic `ArchitectureSnapshot` into GitDiagram's `DiagramGraph` structure
 * while preserving exact node IDs so SVG clicks map 1:1 back to snapshot nodes.
 */
export function snapshotToDiagramGraph(snapshot: ArchitectureSnapshot): DiagramGraph {
  const groupIdMap = new Map<string, string>();
  const groups = (snapshot.groups ?? []).slice(0, 10).map((g) => {
    const id = /^[a-z][a-z0-9_]*$/.test(g.id) ? g.id : safeId(g.id);
    groupIdMap.set(g.id, id);
    return {
      id,
      label: normalizeDiagramText(g.label).slice(0, 72) || id,
      description: g.summary ? normalizeDiagramText(g.summary).slice(0, 240) : null,
    };
  });

  const nodeIdMap = new Map<string, string>();
  const usedNodes = new Set<string>();
  const nodes = snapshot.nodes.map((n) => {
    let id = /^[a-z][a-z0-9_]*$/.test(n.id) ? n.id : safeId(n.id);
    while (usedNodes.has(id)) id = `${id}_n`;
    usedNodes.add(id);
    nodeIdMap.set(n.id, id);

    const shape =
      n.shape ??
      (n.kind === "database"
        ? "database"
        : n.kind === "actor"
          ? "circle"
          : n.kind === "service"
            ? "hexagon"
            : "box");

    return {
      id,
      label: normalizeDiagramText(n.label).slice(0, 72) || id,
      type: n.kind,
      description: n.summary ? normalizeDiagramText(n.summary).slice(0, 240) : null,
      groupId: n.groupId ? (groupIdMap.get(n.groupId) ?? null) : null,
      path: n.path ?? n.locations[0]?.path ?? null,
      shape,
    };
  });

  const validNodeIds = new Set(nodes.map((n) => n.id));
  const edges = snapshot.edges
    .map((e) => {
      const from = nodeIdMap.get(e.source) ?? safeId(e.source);
      const to = nodeIdMap.get(e.target) ?? safeId(e.target);
      return {
        from,
        to,
        label: e.label ? normalizeDiagramText(e.label).slice(0, 72) : null,
        description: e.description ? normalizeDiagramText(e.description).slice(0, 240) : null,
        style: e.style ?? (e.confidence === "inferred" ? ("dashed" as const) : ("solid" as const)),
        evidencePath: e.evidencePath ?? null,
      };
    })
    .filter((e) => validNodeIds.has(e.from) && validNodeIds.has(e.to));

  return { groups, nodes, edges };
}

/**
 * GitDiagram's deterministic Mermaid flowchart compiler (`compileDiagramGraph`).
 */
export function compileDiagramGraph(params: {
  graph: DiagramGraph;
  direction?: "TD" | "LR";
}): string {
  const { graph, direction = "TD" } = params;
  const lines: string[] = [`flowchart ${direction}`];
  const groupedNodeIds = new Set<string>();
  const classAssignments = new Map<string, string[]>();
  const groupOrder = new Map(graph.groups.map((group, index) => [group.id, index]));

  const pushNode = (node: DiagramGraphNode, indent = "") => {
    lines.push(`${indent}${renderNode(node)}`);
    const className = toneClassForNode(node, groupOrder);
    classAssignments.set(className, [
      ...(classAssignments.get(className) ?? []),
      node.id,
    ]);
  };

  for (const group of graph.groups) {
    const members = graph.nodes.filter((candidate) => candidate.groupId === group.id);
    if (!members.length) continue;
    lines.push("");
    lines.push(`subgraph ${mermaidGroupId(group.id)}["${escapeMermaidText(group.label)}"]`);
    for (const node of members) {
      pushNode(node, "  ");
      groupedNodeIds.add(node.id);
    }
    lines.push("end");
  }

  const ungroupedNodes = graph.nodes.filter((node) => !groupedNodeIds.has(node.id));
  if (ungroupedNodes.length) {
    lines.push("");
    for (const node of ungroupedNodes) {
      pushNode(node);
    }
  }

  if (graph.edges.length) {
    lines.push("");
    for (const edge of graph.edges) {
      lines.push(renderEdge(edge));
    }
  }

  lines.push("");
  lines.push("classDef toneNeutral fill:#f4f1ea,stroke:#3a362f,stroke-width:1.5px,color:#1c1a17");
  lines.push("classDef toneBlue fill:#dfe7ee,stroke:#3d5a78,stroke-width:1.5px,color:#1f3247");
  lines.push("classDef toneAmber fill:#f4e9c9,stroke:#a1740f,stroke-width:1.5px,color:#5a4008");
  lines.push("classDef toneMint fill:#dcebdf,stroke:#3f7a52,stroke-width:1.5px,color:#1d3d29");
  lines.push("classDef toneRose fill:#f3dcd3,stroke:#b4482b,stroke-width:1.5px,color:#5e2312");
  lines.push("classDef toneIndigo fill:#e8dfd0,stroke:#7a5c3a,stroke-width:1.5px,color:#3e2e1b");
  lines.push("classDef toneTeal fill:#d6e8e3,stroke:#2a6f63,stroke-width:1.5px,color:#123c35");

  for (const [className, nodeIds] of classAssignments) {
    if (!nodeIds.length) continue;
    lines.push(`class ${nodeIds.map(mermaidNodeId).join(",")} ${className}`);
  }

  if (graph.nodes.length) {
    lines.push(`class ${graph.nodes.map((n) => mermaidNodeId(n.id)).join(",")} clickable`);
  }

  return lines.join("\n").trim();
}
