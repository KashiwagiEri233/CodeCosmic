import { mermaidNodeId, snapshotToDiagramGraph } from "@shared/diagram-compiler";
import type { ArchitectureSnapshot } from "@shared/graph";

/**
 * Fixed 16-colour palette for architecture blocks.
 *
 * Colours are deliberately theme-independent so the same node keeps the same
 * identity in every scheme, in the card diagram and in the Mermaid flowchart.
 */
export interface NodeColorOption {
  /** Stable key stored next to the node id. */
  id: string;
  /** User-facing Chinese colour name. */
  label: string;
  /** Block background. */
  fill: string;
  /** Block border / icon chip. */
  stroke: string;
  /** Text colour that stays readable on `fill`. */
  ink: string;
}

export const NODE_COLOR_OPTIONS: readonly NodeColorOption[] = [
  { id: "graphite", label: "石墨灰", fill: "#e6e1d5", stroke: "#5b564c", ink: "#2b2823" },
  { id: "slate", label: "石板灰", fill: "#dde1e4", stroke: "#565f66", ink: "#22282c" },
  { id: "honey", label: "琥珀黄", fill: "#f4e9c9", stroke: "#a1740f", ink: "#57400a" },
  { id: "sand", label: "砂金", fill: "#f1e3c0", stroke: "#9b7a24", ink: "#4f3c12" },
  { id: "clay", label: "陶土", fill: "#f3dcd3", stroke: "#b4482b", ink: "#5c2415" },
  { id: "coral", label: "珊瑚", fill: "#f8dcda", stroke: "#b23a35", ink: "#561b18" },
  { id: "rose", label: "玫瑰", fill: "#f6dbe8", stroke: "#a63b6b", ink: "#4f1730" },
  { id: "plum", label: "藕紫", fill: "#ecdcf0", stroke: "#7a4a90", ink: "#38204a" },
  { id: "indigo", label: "靛蓝", fill: "#e3e2f6", stroke: "#4c4ba0", ink: "#22215a" },
  { id: "sky", label: "天蓝", fill: "#d8e7f7", stroke: "#2c5f92", ink: "#16324f" },
  { id: "mist", label: "雾蓝", fill: "#dfe7ee", stroke: "#34506b", ink: "#1f3247" },
  { id: "teal", label: "青碧", fill: "#d6e8e3", stroke: "#2a6f63", ink: "#123c35" },
  { id: "mint", label: "薄荷", fill: "#dcebdf", stroke: "#3f7a52", ink: "#1c3b27" },
  { id: "olive", label: "橄榄", fill: "#e3ebcd", stroke: "#5d7a2a", ink: "#32431a" },
  { id: "lemon", label: "柠檬", fill: "#f4efc9", stroke: "#94851a", ink: "#4f4712" },
  { id: "copper", label: "古铜", fill: "#f6e2cc", stroke: "#b3701f", ink: "#59350f" },
];

const COLOR_BY_ID = new Map(NODE_COLOR_OPTIONS.map((option) => [option.id, option]));

/** Architecture node id → palette entry id. */
export type NodeColorMap = Record<string, string>;

export function findNodeColor(colorId: string | null | undefined): NodeColorOption | null {
  if (!colorId) return null;
  return COLOR_BY_ID.get(colorId) ?? null;
}

const STORAGE_PREFIX = "codecosmic.node-colors:";

function storageKey(workspaceId: string): string {
  return `${STORAGE_PREFIX}${workspaceId}`;
}

/** Reads the colour choices saved for a workspace; unknown or malformed entries are dropped. */
export function loadNodeColors(workspaceId: string): NodeColorMap {
  if (!workspaceId || typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(storageKey(workspaceId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: NodeColorMap = {};
    for (const [nodeId, colorId] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof colorId === "string" && COLOR_BY_ID.has(colorId)) out[nodeId] = colorId;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveNodeColors(workspaceId: string, colors: NodeColorMap): void {
  if (!workspaceId || typeof localStorage === "undefined") return;
  try {
    if (Object.keys(colors).length === 0) {
      localStorage.removeItem(storageKey(workspaceId));
      return;
    }
    localStorage.setItem(storageKey(workspaceId), JSON.stringify(colors));
  } catch {
    /* storage unavailable: choices simply won't persist */
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function chartDefinesNode(chart: string, mermaidId: string): boolean {
  const pattern = new RegExp(`(^|[\\s;:])${escapeRegExp(mermaidId)}\\s*[\\[({]`, "m");
  return pattern.test(chart);
}

/**
 * Appends per-node colour classes to a compiled Mermaid flowchart so a block
 * keeps its chosen colour in the diagram view as well.
 */
export function applyNodeColorsToChart(
  chart: string,
  snapshot: ArchitectureSnapshot,
  colors: NodeColorMap,
): string {
  const chosen = Object.entries(colors).filter(([, colorId]) => COLOR_BY_ID.has(colorId));
  if (!chart.trim() || chosen.length === 0) return chart;

  // `snapshotToDiagramGraph` keeps node order, so ids can be paired positionally.
  const graph = snapshotToDiagramGraph(snapshot);
  const mermaidIdByNodeId = new Map<string, string>();
  snapshot.nodes.forEach((node, index) => {
    const mapped = graph.nodes[index];
    if (mapped) mermaidIdByNodeId.set(node.id, mermaidNodeId(mapped.id));
  });

  const nodeIdsByClass = new Map<string, string[]>();
  for (const [nodeId, colorId] of chosen) {
    const option = findNodeColor(colorId);
    const mermaidId = mermaidIdByNodeId.get(nodeId);
    if (!option || !mermaidId || !chartDefinesNode(chart, mermaidId)) continue;
    const className = `ccFill_${option.id}`;
    const list = nodeIdsByClass.get(className) ?? [];
    list.push(mermaidId);
    nodeIdsByClass.set(className, list);
  }
  if (nodeIdsByClass.size === 0) return chart;

  const lines: string[] = [];
  for (const className of nodeIdsByClass.keys()) {
    const option = findNodeColor(className.slice("ccFill_".length));
    if (!option) continue;
    lines.push(
      `classDef ${className} fill:${option.fill},stroke:${option.stroke},stroke-width:1.5px,color:${option.ink}`,
    );
  }
  for (const [className, mermaidIds] of nodeIdsByClass) {
    lines.push(`class ${mermaidIds.join(",")} ${className}`);
  }
  return `${chart.trimEnd()}\n${lines.join("\n")}`;
}
