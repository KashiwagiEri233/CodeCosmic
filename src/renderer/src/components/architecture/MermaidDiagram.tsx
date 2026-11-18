import type { ArchitectureSnapshot, GraphNode } from "@shared/graph";
import DOMPurify from "dompurify";
import { Minus, Plus, ScanSearch } from "lucide-react";
import mermaid from "mermaid";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { KIND_META } from "./ArchNode";
import { UI_ICON_PROPS } from "../../lib/icons";
import { readThemeColors, useThemeId } from "../../lib/theme";
import { buildMermaidConfig, MERMAID_SVG_SANITIZE_OPTIONS } from "./mermaid-config";
import {
  clampViewState,
  createHiddenRenderTarget,
  getSvgDimensions,
  withDomNodesSerializingSafely,
  ZOOM_STEP,
  type ViewState,
} from "./mermaid-helpers";
import { sanitizeMermaidSourceForRender, stripUnsafeMermaidLinks } from "./mermaid-security";

export interface MermaidDiagramHandle {
  fit: () => void;
  getSvgElement: () => SVGSVGElement | null;
}

interface MermaidDiagramProps {
  chart: string;
  snapshot: ArchitectureSnapshot;
  visible: boolean;
  selectedNodeId: string | null;
  highlightNodeIds: string[];
  highlightEdgeIds: string[];
  searchQuery: string;
  focusRequest: { nodeId: string; nonce: number } | null;
  onSelectNode: (nodeId: string | null) => void;
  onDoubleClickNode: (node: GraphNode) => void;
  onNodeContextMenu: (node: GraphNode, position: { x: number; y: number }) => void;
}

export function extractNodeIdFromSvgElement(
  el: Pick<Element, "getAttribute">,
  validIds: ReadonlySet<string>,
): string | null {
  const dataCcId = el.getAttribute("data-cc-node-id") ?? "";
  if (dataCcId && validIds.has(dataCcId)) return dataCcId;

  const dataId = el.getAttribute("data-id") ?? "";
  if (dataId.startsWith("node_")) {
    const candidate = dataId.slice("node_".length);
    if (validIds.has(candidate)) return candidate;
  }

  const rawId = el.getAttribute("id") ?? "";
  // Mermaid v12 ELK/Dagre generates ids like "cc-diagram-abc-flowchart-node_auth-0"
  const match = /(?:^|-)flowchart-node_([a-z0-9_]+?)-\d+$/i.exec(rawId);
  if (match && validIds.has(match[1]!)) {
    return match[1]!;
  }

  // Fallback: pick longest matching node_<id> token in rawId
  let best: string | null = null;
  for (const id of validIds) {
    if (
      (rawId.includes(`node_${id}-`) || rawId.endsWith(`node_${id}`)) &&
      (!best || id.length > best.length)
    ) {
      best = id;
    }
  }
  return best;
}

export function parseEdgeEndpoints(
  el: Pick<Element, "getAttribute" | "classList">,
  validIds: ReadonlySet<string>,
): { from: string; to: string } | null {
  for (const cls of el.classList) {
    if (cls.startsWith("LS-node_")) {
      const from = cls.slice("LS-node_".length);
      for (const cls2 of el.classList) {
        if (cls2.startsWith("LE-node_")) {
          const to = cls2.slice("LE-node_".length);
          if (validIds.has(from) && validIds.has(to)) return { from, to };
        }
      }
    }
  }

  const candidates = [
    el.getAttribute("data-id") ?? "",
    el.getAttribute("id") ?? "",
  ].filter(Boolean);

  for (const raw of candidates) {
    const match = /(?:^|-)L[_-]node_([a-z0-9_]+)[_-]node_([a-z0-9_]+)[_-]\d+$/i.exec(raw);
    if (match && validIds.has(match[1]!) && validIds.has(match[2]!)) {
      return { from: match[1]!, to: match[2]! };
    }
    // Handle node IDs that might contain "_node_" by testing every "_node_" split boundary
    const lIdx = raw.search(/(?:^|-)L[_-]node_/i);
    if (lIdx !== -1) {
      const stripped = raw.slice(lIdx).replace(/^-?L[_-]node_/i, "").replace(/[_-]\d+$/, "");
      for (const sep of ["_node_", "-node-"]) {
        let pos = stripped.indexOf(sep);
        while (pos !== -1) {
          const from = stripped.slice(0, pos);
          const to = stripped.slice(pos + sep.length);
          if (validIds.has(from) && validIds.has(to)) {
            return { from, to };
          }
          pos = stripped.indexOf(sep, pos + 1);
        }
      }
    }
  }

  return null;
}

export const MermaidDiagram = forwardRef<MermaidDiagramHandle, MermaidDiagramProps>(
  function MermaidDiagram(
    {
      chart,
      snapshot,
      visible,
      selectedNodeId,
      highlightNodeIds,
      highlightEdgeIds,
      searchQuery,
      focusRequest,
      onSelectNode,
      onDoubleClickNode,
      onNodeContextMenu,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const diagramRef = useRef<HTMLDivElement>(null);
    const viewStateRef = useRef<ViewState | null>(null);
    const draggingRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      originX: number;
      originY: number;
      moved: boolean;
    } | null>(null);
    const suppressClickRef = useRef(false);

    const [renderError, setRenderError] = useState<string | null>(null);
    const [renderVersion, setRenderVersion] = useState(0);
    const [formattedZoom, setFormattedZoom] = useState("100%");
    const [ready, setReady] = useState(false);
    const [hovered, setHovered] = useState<{
      node: GraphNode;
      x: number;
      y: number;
    } | null>(null);

    const nodeMap = useMemo(
      () => new Map(snapshot.nodes.map((n) => [n.id, n])),
      [snapshot.nodes],
    );
    const validNodeIds = useMemo(
      () => new Set(snapshot.nodes.map((n) => n.id)),
      [snapshot.nodes],
    );

    const evidenceCountByNode = useMemo(() => {
      const counts = new Map<string, number>();
      for (const edge of snapshot.edges) {
        if (edge.evidencePath) {
          counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
          counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1);
        }
      }
      return counts;
    }, [snapshot.edges]);

    const applyTransform = useCallback((state: ViewState | null) => {
      const el = diagramRef.current;
      if (!el) return;
      if (!state) {
        el.style.removeProperty("transform");
        el.style.removeProperty("transform-origin");
        el.style.removeProperty("position");
        el.style.removeProperty("left");
        el.style.removeProperty("top");
        return;
      }
      el.style.position = "absolute";
      el.style.left = "0";
      el.style.top = "0";
      el.style.transformOrigin = "0 0";
      el.style.transform = `translate3d(${state.x}px, ${state.y}px, 0) scale(${state.scale})`;
      setFormattedZoom(`${Math.round((state.scale / Math.max(state.fitScale, 0.01)) * 100)}%`);
    }, []);

    const fitDiagram = useCallback(() => {
      const container = containerRef.current;
      const svg = diagramRef.current?.querySelector<SVGSVGElement>("svg");
      if (!container || !svg) return;

      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw <= 0 || ch <= 0) return;

      const { width: sw, height: sh } = getSvgDimensions(svg);
      const padding = 28;
      const fitScale = Math.min(
        Math.max((cw - padding * 2) / sw, 0.08),
        Math.max((ch - padding * 2) / sh, 0.08),
        1.45,
      );
      const scale = Math.min(Math.max(fitScale, 0.12), 1.45);
      const { x, y } = clampViewState({
        containerWidth: cw,
        containerHeight: ch,
        contentWidth: sw,
        contentHeight: sh,
        nextScale: scale,
        nextX: (cw - sw * scale) / 2,
        nextY: (ch - sh * scale) / 2,
      });

      const next: ViewState = {
        fitScale: scale,
        scale,
        width: sw,
        height: sh,
        x,
        y,
      };
      viewStateRef.current = next;
      applyTransform(next);
      setReady(true);
    }, [applyTransform]);

    const stepZoom = useCallback(
      (factor: number, clientX?: number, clientY?: number) => {
        const container = containerRef.current;
        const current = viewStateRef.current;
        if (!container || !current) return;

        const rect = container.getBoundingClientRect();
        const anchorX = clientX !== undefined ? clientX - rect.left : rect.width / 2;
        const anchorY = clientY !== undefined ? clientY - rect.top : rect.height / 2;

        const minScale = Math.max(0.08, current.fitScale * 0.35);
        const maxScale = Math.max(3.5, current.fitScale * 4.5);
        const nextScale = Math.min(maxScale, Math.max(minScale, current.scale * factor));
        const ratio = nextScale / current.scale;

        const rawX = anchorX - (anchorX - current.x) * ratio;
        const rawY = anchorY - (anchorY - current.y) * ratio;
        const clamped = clampViewState({
          containerWidth: rect.width,
          containerHeight: rect.height,
          contentWidth: current.width,
          contentHeight: current.height,
          nextScale,
          nextX: rawX,
          nextY: rawY,
        });

        const next: ViewState = {
          ...current,
          scale: nextScale,
          x: clamped.x,
          y: clamped.y,
        };
        viewStateRef.current = next;
        applyTransform(next);
      },
      [applyTransform],
    );

    useImperativeHandle(
      ref,
      () => ({
        fit: fitDiagram,
        getSvgElement: () => diagramRef.current?.querySelector<SVGSVGElement>("svg") ?? null,
      }),
      [fitDiagram],
    );

    const themeId = useThemeId();

    // Render Mermaid SVG whenever `chart` or the colour scheme changes
    useEffect(() => {
      let cancelled = false;

      const render = async () => {
        const target = diagramRef.current;
        if (!target || !chart.trim()) return;

        setRenderError(null);
        setReady(false);
        setHovered(null);
        const containerWidth = Math.round(
          containerRef.current?.clientWidth || window.innerWidth || 960,
        );
        const renderTarget = createHiddenRenderTarget(containerWidth);

        const tryRender = async (layout: "elk" | "dagre") => {
          mermaid.initialize(buildMermaidConfig({ layout, colors: readThemeColors() }));
          target.removeAttribute("data-processed");
          const renderId = `cc-diagram-${Math.random().toString(36).slice(2)}`;
          const safeSource = sanitizeMermaidSourceForRender(chart);
          return withDomNodesSerializingSafely(() =>
            mermaid.render(renderId, safeSource, renderTarget),
          );
        };

        try {
          let result: { svg: string; bindFunctions?: (element: Element) => void };
          try {
            result = await tryRender("elk");
          } catch {
            result = await tryRender("dagre");
          }
          if (cancelled) return;

          target.innerHTML = DOMPurify.sanitize(result.svg, MERMAID_SVG_SANITIZE_OPTIONS);
          stripUnsafeMermaidLinks(target);
          result.bindFunctions?.(target);

          const svg = target.querySelector<SVGSVGElement>("svg");
          if (svg) {
            svg.style.maxWidth = "none";
            svg.style.overflow = "visible";
            const { width, height } = getSvgDimensions(svg);
            svg.setAttribute("width", String(width));
            svg.setAttribute("height", String(height));
          }

          setRenderVersion((v) => v + 1);
        } catch (error) {
          if (cancelled) return;
          setRenderError(error instanceof Error ? error.message : "架构图渲染失败。");
        } finally {
          renderTarget.remove();
        }
      };

      void render();
      return () => {
        cancelled = true;
      };
    }, [chart, themeId]);

    // Fit diagram after render and on container resize when visible
    useEffect(() => {
      if (!visible || renderVersion === 0) return;
      const frame = requestAnimationFrame(() => fitDiagram());
      const container = containerRef.current;
      if (!container) return () => cancelAnimationFrame(frame);
      const observer = new ResizeObserver(() => {
        if (!viewStateRef.current) {
          fitDiagram();
        }
      });
      observer.observe(container);
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
      };
    }, [visible, renderVersion, fitDiagram]);

    // Apply selection, search filter, and Agent highlight classes directly onto SVG nodes & edges
    useEffect(() => {
      const svg = diagramRef.current?.querySelector<SVGSVGElement>("svg");
      if (!svg) return;

      const q = searchQuery.trim().toLowerCase();
      const highlightedNodes = new Set(highlightNodeIds);
      const highlightedEdges = new Set(highlightEdgeIds);
      const hasHighlight = highlightedNodes.size > 0 || highlightedEdges.size > 0;

      const connectedNodes = new Set<string>();
      const connectedPairs = new Set<string>();
      if (selectedNodeId) {
        connectedNodes.add(selectedNodeId);
        for (const edge of snapshot.edges) {
          if (edge.source === selectedNodeId || edge.target === selectedNodeId) {
            connectedNodes.add(edge.source);
            connectedNodes.add(edge.target);
            connectedPairs.add(`${edge.source}->${edge.target}`);
          }
        }
      }
      if (hasHighlight) {
        for (const edge of snapshot.edges) {
          if (highlightedEdges.has(edge.id)) {
            highlightedNodes.add(edge.source);
            highlightedNodes.add(edge.target);
            connectedPairs.add(`${edge.source}->${edge.target}`);
          }
        }
      }

      const matchesSearch = (node: GraphNode) => {
        if (!q) return true;
        return (
          node.label.toLowerCase().includes(q) ||
          (node.summary?.toLowerCase().includes(q) ?? false) ||
          (node.path?.toLowerCase().includes(q) ?? false) ||
          node.locations.some((l) => l.path.toLowerCase().includes(q))
        );
      };

      const svgNodes = svg.querySelectorAll<SVGGElement>("g.node");
      for (const el of svgNodes) {
        el.classList.remove("cc-selected", "cc-related", "cc-highlighted", "cc-dimmed");
        const nodeId = extractNodeIdFromSvgElement(el, validNodeIds);
        if (!nodeId) continue;
        el.setAttribute("data-cc-node-id", nodeId);
        el.classList.add("clickable");

        const node = nodeMap.get(nodeId);
        if (node) {
          const tip = node.summary ? `${node.label}\n${node.summary}` : node.label;
          let titleEl = el.querySelector<SVGTitleElement>(":scope > title");
          if (!titleEl) {
            titleEl = document.createElementNS("http://www.w3.org/2000/svg", "title");
            el.prepend(titleEl);
          }
          titleEl.textContent = tip;
        }

        const inSearch = node ? matchesSearch(node) : true;
        const isSelected = nodeId === selectedNodeId;
        const isHighlighted = highlightedNodes.has(nodeId);

        if (isSelected) {
          el.classList.add("cc-selected");
        } else if (!inSearch) {
          el.classList.add("cc-dimmed");
        } else if (selectedNodeId) {
          el.classList.add(connectedNodes.has(nodeId) ? "cc-related" : "cc-dimmed");
        } else if (hasHighlight) {
          if (isHighlighted) el.classList.add("cc-highlighted");
          else el.classList.add("cc-dimmed");
        }
      }

      const anyFilter = Boolean(selectedNodeId) || hasHighlight || Boolean(q);
      const edgePaths = svg.querySelectorAll<SVGPathElement>("path.flowchart-link");
      for (const pathEl of edgePaths) {
        pathEl.classList.remove("cc-edge-active", "cc-edge-dimmed");
        const endpoints = parseEdgeEndpoints(pathEl, validNodeIds);
        if (!endpoints) {
          if (anyFilter) pathEl.classList.add("cc-edge-dimmed");
          continue;
        }
        pathEl.setAttribute("data-cc-edge-from", endpoints.from);
        pathEl.setAttribute("data-cc-edge-to", endpoints.to);
        pathEl.style.cursor = "pointer";

        const pairKey = `${endpoints.from}->${endpoints.to}`;
        const active =
          (selectedNodeId &&
            (endpoints.from === selectedNodeId || endpoints.to === selectedNodeId)) ||
          connectedPairs.has(pairKey) ||
          (highlightedNodes.has(endpoints.from) && highlightedNodes.has(endpoints.to));

        if (active) {
          pathEl.classList.add("cc-edge-active");
        } else if (anyFilter) {
          pathEl.classList.add("cc-edge-dimmed");
        }
      }
    }, [
      renderVersion,
      snapshot,
      validNodeIds,
      nodeMap,
      selectedNodeId,
      highlightNodeIds,
      highlightEdgeIds,
      searchQuery,
    ]);

    // Center viewport when focusRequest arrives
    useEffect(() => {
      if (!visible || !focusRequest || !ready) return;
      const container = containerRef.current;
      const svg = diagramRef.current?.querySelector<SVGSVGElement>("svg");
      const current = viewStateRef.current;
      if (!container || !svg || !current) return;

      const targetEl = svg.querySelector<SVGGElement>(
        `g.node[data-cc-node-id="${CSS.escape(focusRequest.nodeId)}"]`,
      );
      if (!targetEl) return;

      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const targetCenterX = targetRect.left + targetRect.width / 2;
      const targetCenterY = targetRect.top + targetRect.height / 2;
      const desiredCenterX = containerRect.left + containerRect.width / 2;
      const desiredCenterY = containerRect.top + containerRect.height / 2;

      const nextX = current.x + (desiredCenterX - targetCenterX);
      const nextY = current.y + (desiredCenterY - targetCenterY);
      const clamped = clampViewState({
        containerWidth: containerRect.width,
        containerHeight: containerRect.height,
        contentWidth: current.width,
        contentHeight: current.height,
        nextScale: current.scale,
        nextX,
        nextY,
      });
      const next: ViewState = { ...current, x: clamped.x, y: clamped.y };
      viewStateRef.current = next;
      applyTransform(next);
    }, [visible, focusRequest, ready, applyTransform]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("[data-diagram-toolbar]")) return;
      const current = viewStateRef.current;
      if (!current) return;
      suppressClickRef.current = false;
      draggingRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originX: current.x,
        originY: current.y,
        moved: false,
      };
      // Keep ordinary clicks targeting SVG nodes natively; capture pointer only once drag starts.
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = draggingRef.current;
      const current = viewStateRef.current;
      const container = containerRef.current;

      if (drag && current && container && drag.pointerId === e.pointerId) {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
          drag.moved = true;
          suppressClickRef.current = true;
          setHovered(null);
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        if (drag.moved) {
          const rect = container.getBoundingClientRect();
          const clamped = clampViewState({
            containerWidth: rect.width,
            containerHeight: rect.height,
            contentWidth: current.width,
            contentHeight: current.height,
            nextScale: current.scale,
            nextX: drag.originX + dx,
            nextY: drag.originY + dy,
          });
          const next: ViewState = { ...current, x: clamped.x, y: clamped.y };
          viewStateRef.current = next;
          applyTransform(next);
        }
        return;
      }

      if (!container) return;
      const target = e.target as Element | null;
      const nodeEl = target?.closest("g.node");
      if (!nodeEl) {
        if (hovered) setHovered(null);
        return;
      }
      const nodeId = extractNodeIdFromSvgElement(nodeEl, validNodeIds);
      const node = nodeId ? nodeMap.get(nodeId) : undefined;
      if (!node || node.id === selectedNodeId) {
        if (hovered) setHovered(null);
        return;
      }
      const rect = container.getBoundingClientRect();
      const nodeRect = nodeEl.getBoundingClientRect();
      const x = Math.min(Math.max(nodeRect.left - rect.left + nodeRect.width / 2, 140), rect.width - 140);
      const y = Math.min(nodeRect.bottom - rect.top + 8, rect.height - 110);
      if (hovered?.node.id !== node.id) {
        setHovered({ node, x, y });
      }
    };

    const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = draggingRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      draggingRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    };

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      if ((e.target as HTMLElement).closest("[data-diagram-toolbar]")) return;

      const targetEl = e.target as Element;
      const nodeEl = targetEl.closest("g.node");
      if (nodeEl) {
        const nodeId = extractNodeIdFromSvgElement(nodeEl, validNodeIds);
        if (nodeId) {
          setHovered(null);
          onSelectNode(nodeId);
          return;
        }
      }

      const edgeEl = targetEl.closest("path.flowchart-link");
      if (edgeEl) {
        const fromId = edgeEl.getAttribute("data-cc-edge-from");
        if (fromId && validNodeIds.has(fromId)) {
          onSelectNode(fromId);
          return;
        }
      }

      onSelectNode(null);
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest("[data-diagram-toolbar]")) return;
      const nodeEl = (e.target as Element).closest("g.node");
      if (!nodeEl) return;
      const nodeId = extractNodeIdFromSvgElement(nodeEl, validNodeIds);
      if (!nodeId) return;
      onSelectNode(nodeId);
      const node = nodeMap.get(nodeId);
      if (node) onDoubleClickNode(node);
    };

    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      stepZoom(factor, e.clientX, e.clientY);
    };

    const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest("[data-diagram-toolbar]")) return;
      const nodeEl = (e.target as Element).closest("g.node");
      if (!nodeEl) return;
      const nodeId = extractNodeIdFromSvgElement(nodeEl, validNodeIds);
      const node = nodeId ? nodeMap.get(nodeId) : undefined;
      if (!node) return;
      e.preventDefault();
      setHovered(null);
      onSelectNode(node.id);
      onNodeContextMenu(node, { x: e.clientX, y: e.clientY });
    };

    const hoveredMeta = hovered ? (KIND_META[hovered.node.kind] ?? KIND_META.module) : null;
    const hoveredEvCount = hovered ? (evidenceCountByNode.get(hovered.node.id) ?? 0) : 0;

    return (
      <div
        ref={containerRef}
        className="mermaid-viewport"
        role="region"
        aria-label="交互式项目架构图"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onMouseLeave={() => setHovered(null)}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        onWheel={handleWheel}
      >
        {renderError && (
          <div className="mermaid-error-banner">架构图渲染异常：{renderError}</div>
        )}

        <div data-diagram-toolbar className="mermaid-zoom-toolbar">
          <div className="mermaid-zoom-group">
            <button
              type="button"
              className="mermaid-zoom-btn"
              aria-label="缩小"
              title="缩小"
              disabled={!ready}
              onClick={() => stepZoom(1 / ZOOM_STEP)}
            >
              <Minus {...UI_ICON_PROPS} />
            </button>
            <span className="mermaid-zoom-pct">{formattedZoom}</span>
            <button
              type="button"
              className="mermaid-zoom-btn"
              aria-label="放大"
              title="放大"
              disabled={!ready}
              onClick={() => stepZoom(ZOOM_STEP)}
            >
              <Plus {...UI_ICON_PROPS} />
            </button>
          </div>
          <button
            type="button"
            className="mermaid-fit-btn"
            title="适应画布"
            disabled={!ready}
            onClick={fitDiagram}
          >
            <ScanSearch {...UI_ICON_PROPS} /> 适应画布
          </button>
        </div>

        <div
          ref={diagramRef}
          className={`mermaid-canvas${ready ? "" : " is-hidden"}`}
        />

        {hovered && hoveredMeta && (
          <div
            className="mermaid-hover-tooltip"
            style={{ left: hovered.x, top: hovered.y }}
            role="tooltip"
          >
            <div className="arch-tooltip-kind">
              {hoveredMeta.label}
              {hovered.node.locations.length > 0 ? ` · ${hovered.node.locations.length} 个文件` : ""}
              {hoveredEvCount > 0 ? ` · ${hoveredEvCount} 条代码依据` : ""}
            </div>
            {hovered.node.summary && <div>{hovered.node.summary}</div>}
            <div className="arch-tooltip-hint">单击查看详情与源码依据 · 双击打开源码 · 右键更换配色</div>
          </div>
        )}
      </div>
    );
  },
);
