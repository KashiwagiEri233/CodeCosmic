import type { GraphNode, SourceLocation } from "@shared/graph";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type OnNodesChange,
} from "@xyflow/react";
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  CheckCircle2,
  FileCode,
  HelpCircle,
  Loader2,
  Maximize2,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { basename } from "../../lib/paths";
import { useApp } from "../../store/app";
import {
  ArchNode,
  GroupBox,
  KIND_META,
  type ArchFlowNode,
  type GroupFlowNode,
  type NodeVisualState,
} from "./ArchNode";
import {
  GROUP_HEADER,
  GROUP_PADDING,
  NODE_HEIGHT,
  NODE_WIDTH,
  layoutSnapshot,
  type XY,
} from "./layout";
import { NodeDetails } from "./NodeDetails";
import { ANALYSIS_STEPS, stageLabel } from "./stages";

const NODE_TYPES = {
  arch: ArchNode,
  "group-box": GroupBox,
};

type FlowNodeUnion = ArchFlowNode | GroupFlowNode;

export function ArchitectureView({ visible }: { visible: boolean }) {
  return (
    <ReactFlowProvider>
      <ArchitectureCanvas visible={visible} />
    </ReactFlowProvider>
  );
}

function ArchitectureCanvas({ visible }: { visible: boolean }) {
  const snapshot = useApp((s) => s.snapshot);
  const analysis = useApp((s) => s.analysis);
  const graphStale = useApp((s) => s.graphStale);
  const selectedNodeId = useApp((s) => s.selectedNodeId);
  const highlight = useApp((s) => s.highlight);
  const focusRequest = useApp((s) => s.focusRequest);
  const layoutDirection = useApp((s) => s.layoutDirection);
  const selectNode = useApp((s) => s.selectNode);
  const clearHighlight = useApp((s) => s.clearHighlight);
  const setLayoutDirection = useApp((s) => s.setLayoutDirection);
  const runAnalysis = useApp((s) => s.runAnalysis);
  const cancelAnalysis = useApp((s) => s.cancelAnalysis);
  const openFile = useApp((s) => s.openFile);
  const openSettings = useApp((s) => s.openSettings);

  const reactFlow = useReactFlow<FlowNodeUnion, Edge>();
  const [positions, setPositions] = useState<Record<string, XY>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [showLegend, setShowLegend] = useState(false);
  const [showOverview, setShowOverview] = useState(true);
  const [pickerNode, setPickerNode] = useState<GraphNode | null>(null);
  const pickerRef = useRef<HTMLDialogElement>(null);
  const lastLayoutKey = useRef("");

  // Recompute node positions when snapshot or layout direction changes.
  useEffect(() => {
    if (!snapshot) {
      setPositions({});
      lastLayoutKey.current = "";
      return;
    }
    const key = `${snapshot.workspaceId}:${snapshot.revision}:${snapshot.generatedAt}:${layoutDirection}`;
    if (lastLayoutKey.current === key) return;
    lastLayoutKey.current = key;
    const next = layoutSnapshot(snapshot, layoutDirection);
    setPositions(next);
    const timer = window.setTimeout(() => {
      void reactFlow.fitView({ padding: 0.16, duration: 260 });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [snapshot, layoutDirection, reactFlow]);

  // Refit when switching back to the Architecture tab if needed.
  useEffect(() => {
    if (!visible || !snapshot) return;
    const timer = window.setTimeout(() => {
      if (focusRequest) {
        const pos = positions[focusRequest.nodeId];
        if (pos) {
          void reactFlow.setCenter(pos.x + NODE_WIDTH / 2, pos.y + NODE_HEIGHT / 2, {
            zoom: 1.05,
            duration: 320,
          });
        }
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [visible, focusRequest, positions, reactFlow, snapshot]);

  // Manage file picker modal dialog for nodes with multiple source locations.
  useEffect(() => {
    const dialog = pickerRef.current;
    if (!dialog) return;
    if (pickerNode && !dialog.open) dialog.showModal();
    if (!pickerNode && dialog.open) dialog.close();
  }, [pickerNode]);

  const handleOpenSource = useCallback(
    (node: GraphNode) => {
      if (node.locations.length === 1) {
        const loc = node.locations[0]!;
        void openFile(loc.path, { startLine: loc.startLine, endLine: loc.endLine });
        return;
      }
      if (node.locations.length > 1) {
        setPickerNode(node);
        return;
      }
      if (node.path) {
        void openFile(node.path);
      }
    },
    [openFile],
  );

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

  const resetLayout = useCallback(() => {
    if (!snapshot) return;
    setPositions(layoutSnapshot(snapshot, layoutDirection));
    window.setTimeout(() => {
      void reactFlow.fitView({ padding: 0.16, duration: 260 });
    }, 30);
  }, [snapshot, layoutDirection, reactFlow]);

  // Determine visual states for nodes & edges based on selection, Agent highlights, and search filter.
  const { flowNodes, flowEdges } = useMemo(() => {
    if (!snapshot) return { flowNodes: [] as FlowNodeUnion[], flowEdges: [] as Edge[] };

    const highlightedNodes = new Set(highlight.nodeIds);
    const highlightedEdges = new Set(highlight.edgeIds);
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
      if (isSelected) {
        state = "selected";
      } else if (!inSearch) {
        state = "dimmed";
      } else if (selectedNodeId) {
        state = connectedNodes.has(node.id) ? "related" : "dimmed";
      } else if (hasHighlight) {
        state = isHighlighted ? "related" : "dimmed";
      }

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
        },
      };
    });

    const edges: Edge[] = snapshot.edges.map((edge) => {
      const isConnected = connectedEdges.has(edge.id);
      const isHighlighted =
        highlightedEdges.has(edge.id) ||
        (highlightedNodes.has(edge.source) && highlightedNodes.has(edge.target));
      const active = isConnected || isHighlighted;
      const dimmed =
        (Boolean(selectedNodeId) && !isConnected) || (hasHighlight && !isHighlighted);
      const dashed = edge.style === "dashed" || edge.confidence === "inferred";
      const stroke = active ? "#5B5BF6" : dimmed ? "#CBD5E1" : dashed ? "#94A3B8" : "#64748B";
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
          fill: active ? "#3730A3" : "#475569",
          fontSize: 11,
          fontWeight: active ? 600 : 500,
        },
        labelBgStyle: {
          fill: "#FFFFFF",
          fillOpacity: 0.92,
          stroke: "#E2E8F0",
          strokeWidth: 1,
        },
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 6,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 16,
          height: 16,
        },
      };
    });

    return { flowNodes: [...groupBoxes, ...archNodes], flowEdges: edges };
  }, [snapshot, positions, selectedNodeId, highlight, searchQuery, layoutDirection]);

  const selectedNode = useMemo(
    () => snapshot?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [snapshot, selectedNodeId],
  );

  // Loading state when no snapshot exists yet
  if (!snapshot && analysis.status === "running") {
    const activeIdx = ANALYSIS_STEPS.findIndex((s) =>
      analysis.stage ? s.stages.includes(analysis.stage) : false,
    );
    return (
      <div className="arch-empty">
        <div className="arch-progress-card">
          <div className="arch-progress-header">
            <Loader2 size={22} className="spin text-accent" />
            <div>
              <h2>{stageLabel(analysis.stage)}</h2>
              <p>正在为你梳理项目的模块结构与依赖关系，请稍候…</p>
            </div>
          </div>
          <div className="progress-track" role="progressbar" aria-valuenow={Math.round(analysis.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className="progress-fill" style={{ width: `${Math.max(6, Math.round(analysis.progress * 100))}%` }} />
          </div>
          <ol className="progress-steps">
            {ANALYSIS_STEPS.map((step, idx) => {
              const done = activeIdx > idx;
              const current = activeIdx === idx || (activeIdx === -1 && idx === 0);
              return (
                <li key={step.label} className={`progress-step${done ? " is-done" : current ? " is-current" : ""}`}>
                  <span className="progress-dot">
                    {done ? <CheckCircle2 size={14} /> : current ? <Loader2 size={14} className="spin" /> : idx + 1}
                  </span>
                  <span>{step.label}</span>
                </li>
              );
            })}
          </ol>
          <div className="arch-progress-actions">
            <button type="button" className="button is-small" onClick={() => void cancelAnalysis()}>
              取消
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Error state when no snapshot exists
  if (!snapshot && analysis.status === "error") {
    return (
      <div className="arch-empty">
        <div className="arch-error-card">
          <AlertTriangle size={28} className="text-danger" />
          <h2>{analysis.error?.title ?? "架构分析未能完成"}</h2>
          {analysis.error?.detail && <p className="arch-error-detail">{analysis.error.detail}</p>}
          <div className="arch-error-actions">
            <button type="button" className="button is-primary" onClick={() => void runAnalysis({ force: true })}>
              <RefreshCw size={14} /> 重试
            </button>
            {analysis.error?.needsSettings && (
              <button type="button" className="button" onClick={() => openSettings(true)}>
                <Settings size={14} /> 打开设置
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="arch-empty">
        <div className="arch-error-card">
          <h2>尚未生成架构图</h2>
          <p className="arch-error-detail">点击下方按钮开始分析当前项目的模块结构。</p>
          <button type="button" className="button is-primary" onClick={() => void runAnalysis({ force: true })}>
            <RefreshCw size={14} /> 开始分析
          </button>
        </div>
      </div>
    );
  }

  const hasHighlight = highlight.nodeIds.length > 0 || highlight.edgeIds.length > 0;

  return (
    <div className="arch-view">
      {/* Top toolbar */}
      <div className="arch-toolbar">
        <div className="arch-toolbar-left">
          <div className="arch-search">
            <Search size={13} className="arch-search-icon" />
            <input
              type="search"
              placeholder="查找模块或文件…"
              aria-label="查找模块或文件"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button type="button" className="icon-button is-tiny" aria-label="清除查找" onClick={() => setSearchQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>
          <span className="arch-stats">
            {snapshot.nodes.length} 个模块 · {snapshot.edges.length} 条关联
          </span>
          {analysis.status === "running" && (
            <span className="arch-running-pill">
              <Loader2 size={12} className="spin" /> {stageLabel(analysis.stage)}
            </span>
          )}
          {graphStale && analysis.status !== "running" && (
            <button
              type="button"
              className="arch-stale-pill"
              onClick={() => void runAnalysis({ force: true })}
              title="源码已修改，点击重新分析架构"
            >
              <RefreshCw size={12} /> 源码已更改 · 重新分析
            </button>
          )}
          {hasHighlight && (
            <button type="button" className="arch-highlight-pill" onClick={clearHighlight}>
              <Sparkles size={12} /> 已高亮相关模块 · 清除
            </button>
          )}
        </div>

        <div className="arch-toolbar-right">
          {snapshot.explanation && (
            <button
              type="button"
              className={`chip-button${showOverview ? " is-active" : ""}`}
              aria-pressed={showOverview}
              onClick={() => setShowOverview((v) => !v)}
            >
              架构概述
            </button>
          )}
          <button
            type="button"
            className="chip-button"
            onClick={() => setLayoutDirection(layoutDirection === "LR" ? "TB" : "LR")}
            title={layoutDirection === "LR" ? "切换为纵向布局" : "切换为横向布局"}
          >
            {layoutDirection === "LR" ? <ArrowLeftRight size={13} /> : <ArrowDownUp size={13} />}
            {layoutDirection === "LR" ? "横向" : "纵向"}
          </button>
          <button type="button" className="chip-button" onClick={resetLayout} title="重置视图与节点位置">
            <Maximize2 size={13} /> 重置视图
          </button>
          <button
            type="button"
            className="chip-button"
            disabled={analysis.status === "running"}
            onClick={() => void runAnalysis({ force: true })}
            title="重新分析项目架构"
          >
            <RefreshCw size={13} className={analysis.status === "running" ? "spin" : undefined} /> 重新分析
          </button>
          <button
            type="button"
            className={`chip-button${showLegend ? " is-active" : ""}`}
            aria-pressed={showLegend}
            onClick={() => setShowLegend((v) => !v)}
          >
            <HelpCircle size={13} /> 图例
          </button>
        </div>
      </div>

      {/* Main canvas + details */}
      <div className="arch-stage">
        <div className="arch-canvas">
          {snapshot.explanation && showOverview && (
            <div className="arch-overview-card">
              <div className="arch-overview-header">
                <span>项目架构概述</span>
                <button
                  type="button"
                  className="icon-button is-tiny"
                  aria-label="收起概述"
                  onClick={() => setShowOverview(false)}
                >
                  <X size={13} />
                </button>
              </div>
              <p>{snapshot.explanation}</p>
            </div>
          )}

          {showLegend && (
            <div className="arch-legend" role="region" aria-label="架构图图例">
              <div className="arch-legend-title">
                <span>节点与连线图例</span>
                <button type="button" className="icon-button is-tiny" aria-label="关闭图例" onClick={() => setShowLegend(false)}>
                  <X size={12} />
                </button>
              </div>
              <div className="arch-legend-grid">
                {(Object.entries(KIND_META) as Array<[keyof typeof KIND_META, (typeof KIND_META)[keyof typeof KIND_META]]>).map(
                  ([key, meta]) => {
                    const Icon = meta.icon;
                    return (
                      <div key={key} className="legend-row">
                        <span className={`legend-swatch tone-${meta.tone}`}>
                          <Icon size={13} />
                        </span>
                        <span>{meta.label}</span>
                      </div>
                    );
                  },
                )}
              </div>
              <div className="arch-legend-edges">
                <div className="legend-row">
                  <span className="legend-line is-solid" />
                  <span>实线：源码直接引用 / 调用</span>
                </div>
                <div className="legend-row">
                  <span className="legend-line is-dashed" />
                  <span>虚线：间接或推断关联</span>
                </div>
              </div>
              <div className="arch-legend-tip">单击模块查看职责 · 双击模块直接打开源码</div>
            </div>
          )}

          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            onNodesChange={handleNodesChange}
            onNodeClick={(_event, node) => {
              if (node.type === "arch") selectNode(node.id);
            }}
            onNodeDoubleClick={(_event, node) => {
              if (node.type === "arch") {
                selectNode(node.id);
                handleOpenSource(node.data.node);
              }
            }}
            onPaneClick={() => selectNode(null)}
            fitView
            fitViewOptions={{ padding: 0.16 }}
            minZoom={0.2}
            maxZoom={2}
            nodesConnectable={false}
            elementsSelectable
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#CBD5E1" />
            <Controls showInteractive={false} position="bottom-left" />
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              nodeColor={(n) => {
                if (n.type === "group-box") return "#EEF2FF";
                return n.id === selectedNodeId ? "#5B5BF6" : "#94A3B8";
              }}
              maskColor="rgba(241, 245, 249, 0.72)"
            />
          </ReactFlow>
        </div>

        {selectedNode && (
          <NodeDetails snapshot={snapshot} node={selectedNode} onOpenSource={handleOpenSource} />
        )}
      </div>

      {/* Multi-file source picker dialog */}
      <dialog
        ref={pickerRef}
        className="dialog picker-dialog"
        aria-labelledby="picker-dialog-title"
        onClose={(e) => {
          e.currentTarget.returnValue = "";
          setPickerNode(null);
        }}
      >
        {pickerNode && (
          <form method="dialog" onSubmit={(e) => e.preventDefault()}>
            <div className="dialog-header">
              <h2 id="picker-dialog-title" className="dialog-title">
                打开「{pickerNode.label}」的源码文件
              </h2>
              <button
                type="button"
                className="icon-button is-small"
                aria-label="关闭"
                onClick={() => setPickerNode(null)}
              >
                <X size={15} />
              </button>
            </div>
            <p className="dialog-subtitle">该模块包含多个源码文件，请选择要查看的文件：</p>
            <ul className="picker-list">
              {pickerNode.locations.map((loc: SourceLocation, idx: number) => (
                <li key={`${loc.path}:${loc.startLine}`}>
                  <button
                    type="button"
                    autoFocus={idx === 0}
                    className="picker-item"
                    onClick={() => {
                      const target = loc;
                      setPickerNode(null);
                      void openFile(target.path, {
                        startLine: target.startLine,
                        endLine: target.endLine,
                      });
                    }}
                  >
                    <FileCode size={15} className="text-accent" />
                    <div className="picker-item-main">
                      <span className="picker-item-name">{basename(loc.path)}</span>
                      <span className="picker-item-path">{loc.path}</span>
                    </div>
                    <span className="picker-item-lines">
                      {loc.endLine && loc.endLine !== loc.startLine
                        ? `第 ${loc.startLine}–${loc.endLine} 行`
                        : `第 ${loc.startLine} 行`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </form>
        )}
      </dialog>
    </div>
  );
}
