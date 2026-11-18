import { compileDiagramGraph, snapshotToDiagramGraph } from "@shared/diagram-compiler";
import type { GraphNode, SourceLocation } from "@shared/graph";
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  BookmarkCheck,
  CheckCircle2,
  Download,
  FileCode,
  FileText,
  HelpCircle,
  Loader2,
  Maximize2,
  RefreshCw,
  Save,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { basename } from "../../lib/paths";
import { readThemeColors } from "../../lib/theme";
import { useApp } from "../../store/app";
import { KIND_META } from "./ArchNode";
import { CardDiagram, type CardDiagramHandle } from "./CardDiagram";
import { DiagramReadoutPanel } from "./DiagramReadoutPanel";
import { MermaidDiagram, type MermaidDiagramHandle } from "./MermaidDiagram";
import { exportDiagramPng, exportDiagramSvg } from "./mermaid-helpers";
import { NodeColorMenu } from "./NodeColorMenu";
import {
  applyNodeColorsToChart,
  loadNodeColors,
  saveNodeColors,
  type NodeColorMap,
} from "./node-colors";
import { NodeDetails } from "./NodeDetails";
import { ANALYSIS_STEPS, stageLabel } from "./stages";

export function ArchitectureView({ visible }: { visible: boolean }) {
  const workspace = useApp((s) => s.workspace);
  const snapshot = useApp((s) => s.snapshot);
  const analysis = useApp((s) => s.analysis);
  const graphStale = useApp((s) => s.graphStale);
  const savingSnapshot = useApp((s) => s.savingSnapshot);
  const selectedNodeId = useApp((s) => s.selectedNodeId);
  const highlight = useApp((s) => s.highlight);
  const focusRequest = useApp((s) => s.focusRequest);
  const layoutDirection = useApp((s) => s.layoutDirection);
  const selectNode = useApp((s) => s.selectNode);
  const clearHighlight = useApp((s) => s.clearHighlight);
  const setLayoutDirection = useApp((s) => s.setLayoutDirection);
  const runAnalysis = useApp((s) => s.runAnalysis);
  const cancelAnalysis = useApp((s) => s.cancelAnalysis);
  const saveArchitectureToProject = useApp((s) => s.saveArchitectureToProject);
  const openFile = useApp((s) => s.openFile);
  const openSettings = useApp((s) => s.openSettings);
  const pushToast = useApp((s) => s.pushToast);

  const diagramHandleRef = useRef<MermaidDiagramHandle>(null);
  const cardHandleRef = useRef<CardDiagramHandle>(null);
  const [diagramMode, setDiagramMode] = useState<"mermaid" | "card">("mermaid");
  const [searchQuery, setSearchQuery] = useState("");
  const [showLegend, setShowLegend] = useState(false);
  const [showOverview, setShowOverview] = useState(true);
  const [pickerNode, setPickerNode] = useState<GraphNode | null>(null);
  const pickerRef = useRef<HTMLDialogElement>(null);
  const [nodeColors, setNodeColors] = useState<NodeColorMap>({});
  const nodeColorsRef = useRef<NodeColorMap>({});
  const [colorMenu, setColorMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null);

  const paletteWorkspaceId = snapshot?.workspaceId ?? workspace?.workspaceId ?? null;

  // Restore the block colours chosen for this workspace.
  useEffect(() => {
    const restored = paletteWorkspaceId ? loadNodeColors(paletteWorkspaceId) : {};
    nodeColorsRef.current = restored;
    setNodeColors(restored);
    setColorMenu(null);
  }, [paletteWorkspaceId]);

  const applyNodeColor = useCallback(
    (nodeId: string, colorId: string | null) => {
      const next: NodeColorMap = { ...nodeColorsRef.current };
      if (colorId) next[nodeId] = colorId;
      else delete next[nodeId];
      nodeColorsRef.current = next;
      setNodeColors(next);
      if (paletteWorkspaceId) saveNodeColors(paletteWorkspaceId, next);
    },
    [paletteWorkspaceId],
  );

  const openColorMenu = useCallback(
    (node: GraphNode, position: { x: number; y: number }) => {
      selectNode(node.id);
      setColorMenu({ nodeId: node.id, x: position.x, y: position.y });
    },
    [selectNode],
  );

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

  const chartSource = useMemo(() => {
    if (!snapshot) return "";
    const dir = layoutDirection === "LR" ? "LR" : "TD";
    const base =
      dir === "TD" && snapshot.compiledDiagram
        ? snapshot.compiledDiagram
        : compileDiagramGraph({
            graph: snapshotToDiagramGraph(snapshot),
            direction: dir,
          });
    return applyNodeColorsToChart(base, snapshot, nodeColors);
  }, [snapshot, layoutDirection, nodeColors]);

  const selectedNode = useMemo(
    () => snapshot?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [snapshot, selectedNodeId],
  );

  const handleExportPng = useCallback(async () => {
    const svg = diagramHandleRef.current?.getSvgElement();
    if (!svg) return;
    try {
      const name = `${workspace?.name || "architecture"}-diagram.png`;
      await exportDiagramPng(svg, name, readThemeColors().bgCanvas);
    } catch (error) {
      pushToast({
        kind: "error",
        title: "导出 PNG 失败",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }, [workspace?.name, pushToast]);

  const handleExportSvg = useCallback(() => {
    const svg = diagramHandleRef.current?.getSvgElement();
    if (!svg) return;
    const name = `${workspace?.name || "architecture"}-diagram.svg`;
    exportDiagramSvg(svg, name);
  }, [workspace?.name]);

  // Loading state when no snapshot exists yet (with live overview streaming)
  if (!snapshot && analysis.status === "running") {
    const activeIdx = ANALYSIS_STEPS.findIndex((s) =>
      analysis.stage ? s.stages.includes(analysis.stage) : false,
    );
    return (
      <div className="arch-empty">
        <div className="arch-progress-card">
          <div className="arch-progress-header">
            <Loader2 {...UI_ICON_PROPS} className="spin text-accent" />
            <div>
              <h2>{stageLabel(analysis.stage)}</h2>
              <p>正在为你梳理项目的模块结构与依赖关系，请稍候…</p>
            </div>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-valuenow={Math.round(analysis.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="progress-fill"
              style={{ width: `${Math.max(6, Math.round(analysis.progress * 100))}%` }}
            />
          </div>
          <ol className="progress-steps">
            {ANALYSIS_STEPS.map((step, idx) => {
              const done = activeIdx > idx;
              const current = activeIdx === idx || (activeIdx === -1 && idx === 0);
              return (
                <li
                  key={step.label}
                  className={`progress-step${done ? " is-done" : current ? " is-current" : ""}`}
                >
                  <span className="progress-dot">
                    {done ? (
                      <CheckCircle2 {...UI_ICON_PROPS} />
                    ) : current ? (
                      <Loader2 {...UI_ICON_PROPS} className="spin" />
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span>{step.label}</span>
                </li>
              );
            })}
          </ol>
          {analysis.explanationText && (
            <div className="arch-progress-stream" aria-label="实时架构梳理">
              <div className="arch-progress-stream-label">实时梳理结果</div>
              <div className="arch-progress-stream-body">{analysis.explanationText}</div>
            </div>
          )}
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
          <AlertTriangle {...UI_ICON_PROPS} className="text-danger" />
          <h2>{analysis.error?.title ?? "架构分析未能完成"}</h2>
          {analysis.error?.detail && <p className="arch-error-detail">{analysis.error.detail}</p>}
          <div className="arch-error-actions">
            <button
              type="button"
              className="button is-primary"
              onClick={() => void runAnalysis({ force: true })}
            >
              <RefreshCw {...UI_ICON_PROPS} /> 重试
            </button>
            {analysis.error?.needsSettings && (
              <button type="button" className="button" onClick={() => openSettings(true, "models")}>
                <Settings {...UI_ICON_PROPS} /> 打开设置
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
          <button
            type="button"
            className="button is-primary"
            onClick={() => void runAnalysis({ force: true })}
          >
            <RefreshCw {...UI_ICON_PROPS} /> 开始分析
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
            <Search {...UI_ICON_PROPS} className="arch-search-icon" />
            <input
              type="search"
              placeholder="查找模块或文件…"
              aria-label="查找模块或文件"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="icon-button is-tiny"
                aria-label="清除查找"
                onClick={() => setSearchQuery("")}
              >
                <X {...UI_ICON_PROPS} />
              </button>
            )}
          </div>
          <span className="arch-stats">
            {snapshot.nodes.length} 个模块 · {snapshot.edges.length} 条关联
          </span>
          {analysis.status === "running" && (
            <span className="arch-running-pill">
              <Loader2 {...UI_ICON_PROPS} className="spin" /> {stageLabel(analysis.stage)}
            </span>
          )}
          {graphStale && analysis.status !== "running" && (
            <button
              type="button"
              className="arch-stale-pill"
              onClick={() => void runAnalysis({ force: true })}
              title="源码已修改，点击重新分析架构"
            >
              <RefreshCw {...UI_ICON_PROPS} /> 源码已更改 · 重新分析
            </button>
          )}
          {hasHighlight && (
            <button type="button" className="arch-highlight-pill" onClick={clearHighlight}>
              <Sparkles {...UI_ICON_PROPS} /> 已高亮相关模块 · 清除
            </button>
          )}
        </div>

        <div className="arch-toolbar-right">
          <div className="arch-view-switch" role="group" aria-label="架构图视图模式">
            <button
              type="button"
              className={`arch-view-switch-btn${diagramMode === "mermaid" ? " is-active" : ""}`}
              aria-pressed={diagramMode === "mermaid"}
              onClick={() => {
                setColorMenu(null);
                setDiagramMode("mermaid");
              }}
              title="查看系统结构流程图"
            >
              流程图
            </button>
            <button
              type="button"
              className={`arch-view-switch-btn${diagramMode === "card" ? " is-active" : ""}`}
              aria-pressed={diagramMode === "card"}
              onClick={() => {
                setColorMenu(null);
                setDiagramMode("card");
              }}
              title="查看模块卡片依赖图"
            >
              卡片图
            </button>
          </div>
          <button
            type="button"
            className={`chip-button${showOverview ? " is-active" : ""}`}
            aria-pressed={showOverview}
            onClick={() => setShowOverview((v) => !v)}
          >
            <FileText {...UI_ICON_PROPS} /> 架构概述
          </button>
          <button
            type="button"
            className="chip-button"
            onClick={() => setLayoutDirection(layoutDirection === "LR" ? "TB" : "LR")}
            title={layoutDirection === "LR" ? "切换为纵向架构图" : "切换为横向架构图"}
          >
            {layoutDirection === "LR" ? <ArrowLeftRight {...UI_ICON_PROPS} /> : <ArrowDownUp {...UI_ICON_PROPS} />}
            {layoutDirection === "LR" ? "横向" : "纵向"}
          </button>
          <button
            type="button"
            className="chip-button"
            onClick={() =>
              diagramMode === "mermaid"
                ? diagramHandleRef.current?.fit()
                : cardHandleRef.current?.resetLayout()
            }
            title="重置视图缩放与居中"
          >
            <Maximize2 {...UI_ICON_PROPS} /> 重置视图
          </button>
          {diagramMode === "mermaid" && (
            <>
              <button
                type="button"
                className="chip-button"
                onClick={() => void handleExportPng()}
                title="导出为 PNG 图片"
              >
                <Download {...UI_ICON_PROPS} /> PNG
              </button>
              <button
                type="button"
                className="chip-button"
                onClick={handleExportSvg}
                title="导出为 SVG 矢量图"
              >
                <Download {...UI_ICON_PROPS} /> SVG
              </button>
            </>
          )}
          <button
            type="button"
            className={`chip-button${snapshot.savedInProject ? " is-saved" : ""}`}
            disabled={analysis.status === "running" || savingSnapshot}
            onClick={() => void saveArchitectureToProject()}
            title={
              snapshot.savedInProject
                ? "已保存至项目目录 (.codecosmic/architecture.json)，点击可重新同步"
                : "将架构分析保存到项目目录 (.codecosmic/architecture.json)，下次打开直接复用"
            }
          >
            {savingSnapshot ? (
              <Loader2 {...UI_ICON_PROPS} className="spin" />
            ) : snapshot.savedInProject ? (
              <BookmarkCheck {...UI_ICON_PROPS} />
            ) : (
              <Save {...UI_ICON_PROPS} />
            )}
            {snapshot.savedInProject ? "已保存到项目" : "保存到项目"}
          </button>
          <button
            type="button"
            className="chip-button"
            disabled={analysis.status === "running"}
            onClick={() => void runAnalysis({ force: true })}
            title="重新分析项目架构"
          >
            <RefreshCw {...UI_ICON_PROPS} className={analysis.status === "running" ? "spin" : undefined} /> 重新分析
          </button>
          <button
            type="button"
            className={`chip-button${showLegend ? " is-active" : ""}`}
            aria-pressed={showLegend}
            onClick={() => setShowLegend((v) => !v)}
          >
            <HelpCircle {...UI_ICON_PROPS} /> 图例
          </button>
        </div>
      </div>

      {/* Main stage: Readout drawer + Interactive Diagram + Node Details */}
      <div className="arch-stage">
        {showOverview && (
          <DiagramReadoutPanel
            snapshot={snapshot}
            streamingText={analysis.explanationText}
            isStreaming={analysis.status === "running"}
            graphStale={graphStale}
            onSelectNode={(id) => selectNode(id)}
            onOpenFile={(filePath, range) => void openFile(filePath, range)}
            onClose={() => setShowOverview(false)}
          />
        )}

        <div className="arch-canvas">
          {showLegend && (
            <div className="arch-legend" role="region" aria-label="架构图图例">
              <div className="arch-legend-title">
                <span>节点与连线图例</span>
                <button
                  type="button"
                  className="icon-button is-tiny"
                  aria-label="关闭图例"
                  onClick={() => setShowLegend(false)}
                >
                  <X {...UI_ICON_PROPS} />
                </button>
              </div>
              <div className="arch-legend-grid">
                {(
                  Object.entries(KIND_META) as Array<
                    [keyof typeof KIND_META, (typeof KIND_META)[keyof typeof KIND_META]]
                  >
                ).map(([key, meta]) => {
                  const Icon = meta.icon;
                  return (
                    <div key={key} className="legend-row">
                      <span className={`legend-swatch tone-${meta.tone}`}>
                        <Icon {...UI_ICON_PROPS} />
                      </span>
                      <span>{meta.label}</span>
                    </div>
                  );
                })}
              </div>
              <div className="arch-legend-edges">
                <div className="legend-row">
                  <span className="legend-line is-solid" />
                  <span>实线：源码直接引用 / 调用</span>
                </div>
                <div className="legend-row">
                  <span className="legend-line is-dashed" />
                  <span>虚线：入口触发或推断关联</span>
                </div>
              </div>
              <div className="arch-legend-tip">单击模块查看详情 · 双击模块直接打开源码 · 右键模块可更换配色</div>
            </div>
          )}

          {diagramMode === "mermaid" ? (
            <MermaidDiagram
              ref={diagramHandleRef}
              chart={chartSource}
              snapshot={snapshot}
              visible={visible}
              selectedNodeId={selectedNodeId}
              highlightNodeIds={highlight.nodeIds}
              highlightEdgeIds={highlight.edgeIds}
              searchQuery={searchQuery}
              focusRequest={focusRequest}
              onSelectNode={(id) => selectNode(id)}
              onDoubleClickNode={handleOpenSource}
              onNodeContextMenu={openColorMenu}
            />
          ) : (
            <CardDiagram
              ref={cardHandleRef}
              snapshot={snapshot}
              visible={visible}
              selectedNodeId={selectedNodeId}
              highlightNodeIds={highlight.nodeIds}
              highlightEdgeIds={highlight.edgeIds}
              searchQuery={searchQuery}
              focusRequest={focusRequest}
              layoutDirection={layoutDirection}
              nodeColors={nodeColors}
              onSelectNode={(id) => selectNode(id)}
              onDoubleClickNode={handleOpenSource}
              onNodeContextMenu={openColorMenu}
            />
          )}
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
                <X {...UI_ICON_PROPS} />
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
                    <FileCode {...UI_ICON_PROPS} />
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

      {colorMenu && (
        <NodeColorMenu
          label={snapshot.nodes.find((n) => n.id === colorMenu.nodeId)?.label ?? ""}
          position={{ x: colorMenu.x, y: colorMenu.y }}
          value={nodeColors[colorMenu.nodeId] ?? null}
          onPick={(colorId) => {
            applyNodeColor(colorMenu.nodeId, colorId);
            setColorMenu(null);
          }}
          onClose={() => setColorMenu(null)}
        />
      )}
    </div>
  );
}
