import type { ArchitectureSnapshot, GraphNode } from "@shared/graph";
import {
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Edge,
  type OnNodesChange,
} from "@xyflow/react";
import { Minus, Plus, ScanSearch } from "lucide-react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { readThemeColors, useThemeId } from "../../lib/theme";
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  ArchNode,
  GroupBox,
  type ArchFlowNode,
  type GroupFlowNode,
  type NodeVisualState,
} from "./ArchNode";
import { findNodeColor } from "./node-colors";
import {
  GROUP_HEADER,
  GROUP_PADDING,
  NODE_HEIGHT,
  NODE_WIDTH,
  layoutSnapshot,
  type XY,
} from "./layout";

const CARD_MIN_ZOOM = 0.2;
const CARD_MAX_ZOOM = 2;

const CardDiagramControls = memo(function CardDiagramControls() {
  const { zoomIn, zoomOut, fitView } = useReactFlow<FlowNodeUnion, Edge>();
  const { zoom } = useViewport();

  return (
    <Controls
      showZoom={false}
      showFitView={false}
      showInteractive={false}
      position="bottom-left"
      aria-label="画布缩放控制"
    >
      <ControlButton
        onClick={() => void zoomIn()}
        className="react-flow__controls-zoomin"
        title="放大"
        aria-label="放大"
        disabled={zoom >= CARD_MAX_ZOOM}
      >
        <Plus {...UI_ICON_PROPS} />
      </ControlButton>
      <ControlButton
        onClick={() => void zoomOut()}
        className="react-flow__controls-zoomout"
        title="缩小"
        aria-label="缩小"
        disabled={zoom <= CARD_MIN_ZOOM}
      >
        <Minus {...UI_ICON_PROPS} />
      </ControlButton>
      <ControlButton
        onClick={() => void fitView({ padding: 0.16, duration: 240 })}
        className="react-flow__controls-fitview"
        title="适应画布"
        aria-label="适应画布"
      >
        <ScanSearch {...UI_ICON_PROPS} />
      </ControlButton>
    </Controls>
  );
});

const NODE_TYPES = {
  arch: ArchNode,
  "group-box": GroupBox,
};

type FlowNodeUnion = ArchFlowNode | GroupFlowNode;

export interface CardDiagramHandle {
  resetLayout: () => void;
}

interface CardDiagramProps {
  snapshot: ArchitectureSnapshot;
  visible: boolean;
  selectedNodeId: string | null;
  highlightNodeIds: string[];
  highlightEdgeIds: string[];
  searchQuery: string;
  focusRequest: { nodeId: string; nonce: number } | null;
  layoutDirection: "LR" | "TB";
  /** Palette id per architecture node id. */
  nodeColors: Record<string, string>;
  onSelectNode: (nodeId: string | null) => void;
  onDoubleClickNode: (node: GraphNode) => void;
  onNodeContextMenu: (node: GraphNode, position: { x: number; y: number }) => void;
}

export const CardDiagram = forwardRef<CardDiagramHandle, CardDiagramProps>(
  function CardDiagram(props, ref) {
    return (
      <ReactFlowProvider>
        <CardDiagramInner {...props} innerRef={ref} />
      </ReactFlowProvider>
    );
  },
);

function CardDiagramInner({
  snapshot,
  visible,
  selectedNodeId,
  highlightNodeIds,
  highlightEdgeIds,
  searchQuery,
  focusRequest,
  layoutDirection,
  nodeColors,
  onSelectNode,
  onDoubleClickNode,
  onNodeContextMenu,
  innerRef,
}: CardDiagramProps & { innerRef: React.ForwardedRef<CardDiagramHandle> }) {
  const reactFlow = useReactFlow<FlowNodeUnion, Edge>();
  const [positions, setPositions] = useState<Record<string, XY>>({});
  const lastLayoutKey = useRef("");

  useEffect(() => {
    const key = `${snapshot.workspaceId}:${snapshot.revision}:${snapshot.generatedAt}:${layoutDirection}`;
    if (lastLayoutKey.current === key) return;
    lastLayoutKey.current = key;
    setPositions(layoutSnapshot(snapshot, layoutDirection));
    const timer = window.setTimeout(() => {
      void reactFlow.fitView({ padding: 0.16, duration: 240 });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [snapshot, layoutDirection, reactFlow]);

  useEffect(() => {
    if (!visible || !focusRequest) return;
    const pos = positions[focusRequest.nodeId];
    if (!pos) return;
    const timer = window.setTimeout(() => {
      void reactFlow.setCenter(pos.x + NODE_WIDTH / 2, pos.y + NODE_HEIGHT / 2, {
        zoom: 1.05,
        duration: 300,
      });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [visible, focusRequest, positions, reactFlow]);

  const resetLayout = useCallback(() => {
    setPositions(layoutSnapshot(snapshot, layoutDirection));
    window.setTimeout(() => {
      void reactFlow.fitView({ padding: 0.16, duration: 240 });
    }, 30);
  }, [snapshot, layoutDirection, reactFlow]);

  useImperativeHandle(innerRef, () => ({ resetLayout }), [resetLayout]);

  const handleNodesChange: OnNodesChange<FlowNodeUnion> = useCallback((changes) => {
    setPositions((prev) => {
      let mutated = false;
      const next = { ...prev };
      for (const ch of changes) {
        if (ch.type === "position" && ch.position && !ch.id.startsWith("group:")) {
          next[ch.id] = ch.position;
          mutated = true;
        }
      }
      return mutated ? next : prev;
    });
  }, []);

  const themeId = useThemeId();
  const colors = useMemo(() => readThemeColors(), [themeId]);

  const { flowNodes, flowEdges } = useMemo(() => {
    const highlightedNodes = new Set(highlightNodeIds);
    const highlightedEdges = new Set(highlightEdgeIds);
    const hasHighlight = highlightedNodes.size > 0 || highlightedEdges.size > 0;
    const q = searchQuery.trim().toLowerCase();

    const connectedNodes = new Set<string>();
    const connectedEdges = new Set<string>();
    if (selectedNodeId) {
      connectedNodes.add(selectedNodeId);
      for (const edge of snapshot.edges) {
        if (edge.source === selectedNodeId || edge.target === selectedNodeId) {
          connectedEdges.add(edge.id);
          connectedNodes.add(edge.source);
          connectedNodes.add(edge.target);
        }
      }
    }
    if (hasHighlight) {
      for (const edge of snapshot.edges) {
        if (highlightedEdges.has(edge.id)) {
          highlightedNodes.add(edge.source);
          highlightedNodes.add(edge.target);
        }
      }
    }

    const matchesQuery = (node: GraphNode) => {
      if (!q) return true;
      return (
        node.label.toLowerCase().includes(q) ||
        (node.summary?.toLowerCase().includes(q) ?? false) ||
        (node.path?.toLowerCase().includes(q) ?? false) ||
        node.locations.some((l) => l.path.toLowerCase().includes(q))
      );
    };

    const groupBoxes: GroupFlowNode[] = [];
    for (const group of snapshot.groups ?? []) {
      const members = snapshot.nodes.filter((n) => n.groupId === group.id && positions[n.id]);
      if (members.length === 0) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const m of members) {
        const p = positions[m.id]!;
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + NODE_WIDTH);
        maxY = Math.max(maxY, p.y + NODE_HEIGHT);
      }
      const anyActive = members.some(
        (m) =>
          matchesQuery(m) &&
          (!selectedNodeId || connectedNodes.has(m.id)) &&
          (!hasHighlight || highlightedNodes.has(m.id)),
      );
      groupBoxes.push({
        id: `group:${group.id}`,
        type: "group-box",
        position: { x: minX - GROUP_PADDING, y: minY - GROUP_PADDING - GROUP_HEADER },
        style: {
          width: maxX - minX + GROUP_PADDING * 2,
          height: maxY - minY + GROUP_PADDING * 2 + GROUP_HEADER,
          zIndex: 0,
          pointerEvents: "none",
        },
        selectable: false,
        draggable: false,
        focusable: false,
        data: {
          label: group.label,
          summary: group.summary,
          dimmed: (Boolean(selectedNodeId) || hasHighlight || Boolean(q)) && !anyActive,
        },
      });
    }

    const archNodes: ArchFlowNode[] = snapshot.nodes.map((node) => {
      const pos = positions[node.id] ?? { x: 0, y: 0 };
      const isSelected = node.id === selectedNodeId;
      const isHighlighted = highlightedNodes.has(node.id);
      const inSearch = matchesQuery(node);

      let state: NodeVisualState = "normal";
      if (isSelected) state = "selected";
      else if (!inSearch) state = "dimmed";
      else if (selectedNodeId) state = connectedNodes.has(node.id) ? "related" : "dimmed";
      else if (hasHighlight) state = isHighlighted ? "related" : "dimmed";

      return {
        id: node.id,
        type: "arch",
        position: pos,
        style: { width: NODE_WIDTH, height: NODE_HEIGHT, zIndex: isSelected ? 4 : 2 },
        selected: isSelected,
        data: {
          node,
          state,
          highlighted: isHighlighted,
          direction: layoutDirection,
          fileCount: node.locations.length,
          colorId: nodeColors[node.id] ?? null,
        },
      };
    });

    const edges: Edge[] = snapshot.edges.map((edge) => {
      const isConnected = connectedEdges.has(edge.id);
      const isHighlighted =
        highlightedEdges.has(edge.id) ||
        (highlightedNodes.has(edge.source) && highlightedNodes.has(edge.target));
      const active = isConnected || isHighlighted;
      const dimmed = (Boolean(selectedNodeId) && !isConnected) || (hasHighlight && !isHighlighted);
      const dashed = edge.style === "dashed" || edge.confidence === "inferred";
      const stroke = active
        ? colors.accent
        : dimmed
          ? colors.diagramLineDim
          : dashed
            ? colors.diagramLineDashed
            : colors.diagramLine;
      const label =
        edge.label && !/^(imports|calls|contains|inferred)$/i.test(edge.label) ? edge.label : undefined;

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: "smoothstep",
        animated: isHighlighted,
        label,
        style: {
          stroke,
          strokeWidth: active ? 2.2 : 1.5,
          strokeDasharray: dashed ? "6 4" : undefined,
          opacity: dimmed ? 0.35 : 0.92,
        },
        labelStyle: {
          fill: active ? colors.accentHover : colors.textSecondary,
          fontSize: 11,
          fontWeight: active ? 600 : 500,
        },
        labelBgStyle: {
          fill: colors.bgSurface,
          fillOpacity: 0.95,
          stroke: colors.border,
          strokeWidth: 1,
        },
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 3,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 16,
          height: 16,
        },
      };
    });

    return { flowNodes: [...groupBoxes, ...archNodes], flowEdges: edges };
  }, [
    snapshot,
    positions,
    selectedNodeId,
    highlightNodeIds,
    highlightEdgeIds,
    searchQuery,
    layoutDirection,
    nodeColors,
    colors,
  ]);

  return (
    <ReactFlow
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={NODE_TYPES}
      onNodesChange={handleNodesChange}
      onNodeClick={(_event, node) => {
        if (node.type === "arch") onSelectNode(node.id);
      }}
      onNodeDoubleClick={(_event, node) => {
        if (node.type === "arch") {
          onSelectNode(node.id);
          onDoubleClickNode(node.data.node);
        }
      }}
      onNodeContextMenu={(event, node) => {
        if (node.type !== "arch") return;
        event.preventDefault();
        onSelectNode(node.id);
        onNodeContextMenu(node.data.node, { x: event.clientX, y: event.clientY });
      }}
      onPaneClick={() => onSelectNode(null)}
      fitView
      fitViewOptions={{ padding: 0.16 }}
      minZoom={CARD_MIN_ZOOM}
      maxZoom={CARD_MAX_ZOOM}
      nodesConnectable={false}
      elementsSelectable
      proOptions={{ hideAttribution: true }}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color={colors.dot} />
      <CardDiagramControls />
      <MiniMap
        position="bottom-right"
        pannable
        zoomable
        nodeColor={(n) => {
          if (n.type === "group-box") return colors.accentSoft;
          if (n.id === selectedNodeId) return colors.accent;
          const custom = findNodeColor(nodeColors[n.id]);
          return custom ? custom.stroke : colors.diagramLineDashed;
        }}
        maskColor={`color-mix(in srgb, ${colors.bgApp} 72%, transparent)`}
      />
    </ReactFlow>
  );
}
