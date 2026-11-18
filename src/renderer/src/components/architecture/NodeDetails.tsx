import type { ArchitectureSnapshot, GraphEdge, GraphNode, SourceLocation } from "@shared/graph";
import { ArrowDownLeft, ArrowUpRight, FileCode, MessageSquarePlus, SquareArrowOutUpRight, X } from "lucide-react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { basename } from "../../lib/paths";
import { useApp } from "../../store/app";
import { KIND_META } from "./ArchNode";

interface NodeDetailsProps {
  snapshot: ArchitectureSnapshot;
  node: GraphNode;
  onOpenSource: (node: GraphNode) => void;
}

function rangeLabel(loc: SourceLocation): string {
  if (!loc.startLine) return "";
  return loc.endLine && loc.endLine !== loc.startLine ? `第 ${loc.startLine}–${loc.endLine} 行` : `第 ${loc.startLine} 行`;
}

function relationLabel(edge: GraphEdge): string {
  if (edge.label && !/^(imports|calls|contains|inferred)$/i.test(edge.label)) return edge.label;
  switch (edge.relation) {
    case "imports":
      return "引用";
    case "calls":
      return "调用";
    case "contains":
      return "包含";
    default:
      return "关联";
  }
}

export function NodeDetails({ snapshot, node, onOpenSource }: NodeDetailsProps) {
  const selectNode = useApp((s) => s.selectNode);
  const openFile = useApp((s) => s.openFile);
  const focusComposer = useApp((s) => s.focusComposer);
  const meta = KIND_META[node.kind] ?? KIND_META.module;
  const Icon = meta.icon;
  const group = snapshot.groups?.find((g) => g.id === node.groupId);
  const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const outgoing = snapshot.edges.filter((e) => e.source === node.id && byId.has(e.target));
  const incoming = snapshot.edges.filter((e) => e.target === node.id && byId.has(e.source));

  const relationList = (edges: GraphEdge[], dir: "out" | "in") =>
    edges.map((edge) => {
      const other = byId.get(dir === "out" ? edge.target : edge.source)!;
      return (
        <li key={edge.id} className="relation-item">
          <button type="button" className="relation-main" onClick={() => selectNode(other.id)}>
            {dir === "out" ? <ArrowUpRight {...UI_ICON_PROPS} /> : <ArrowDownLeft {...UI_ICON_PROPS} />}
            <span className="relation-name">{other.label}</span>
            <span className="relation-kind">{relationLabel(edge)}</span>
            <span className={`evidence-badge ${edge.confidence === "static" ? "is-static" : "is-inferred"}`}>
              {edge.confidence === "static" ? "代码依据" : "推断"}
            </span>
          </button>
          {edge.description && <div className="relation-desc">{edge.description}</div>}
          {edge.evidencePath && (
            <button type="button" className="relation-evidence" onClick={() => void openFile(edge.evidencePath!)}>
              <FileCode {...UI_ICON_PROPS} /> {edge.evidencePath}
            </button>
          )}
        </li>
      );
    });

  return (
    <aside className="node-details" aria-label="模块详情">
      <header className="node-details-header">
        <div className={`node-details-icon tone-${meta.tone}`}>
          <Icon {...UI_ICON_PROPS} />
        </div>
        <div className="node-details-title">
          <h2>{node.label}</h2>
          <div className="node-details-meta">
            <span className="kind-chip">{meta.label}</span>
            {group && <span className="group-chip">{group.label}</span>}
          </div>
        </div>
        <button type="button" className="icon-button is-small" aria-label="关闭详情" onClick={() => selectNode(null)}>
          <X {...UI_ICON_PROPS} />
        </button>
      </header>

      <div className="node-details-body">
        {node.summary ? (
          <p className="node-summary">{node.summary}</p>
        ) : (
          <p className="node-summary is-muted">暂无模块说明。可以向 Agent 询问它的职责。</p>
        )}

        <div className="node-actions">
          <button
            type="button"
            className="button is-primary is-small"
            onClick={() => onOpenSource(node)}
            disabled={node.locations.length === 0 && !node.path}
          >
            <SquareArrowOutUpRight {...UI_ICON_PROPS} /> 打开源码
          </button>
          <button
            type="button"
            className="button is-small"
            onClick={() => focusComposer(`「${node.label}」是如何实现的？`)}
          >
            <MessageSquarePlus {...UI_ICON_PROPS} /> 向 Agent 提问
          </button>
        </div>

        <section className="details-section">
          <h3>
            相关文件 <span className="count-badge">{node.locations.length}</span>
          </h3>
          {node.locations.length === 0 ? (
            <p className="details-empty">没有关联的源码文件</p>
          ) : (
            <ul className="location-list">
              {node.locations.map((loc) => (
                <li key={`${loc.path}:${loc.startLine}`}>
                  <button
                    type="button"
                    className="location-item"
                    title={loc.path}
                    onClick={() => void openFile(loc.path, { startLine: loc.startLine, endLine: loc.endLine })}
                  >
                    <FileCode {...UI_ICON_PROPS} />
                    <span className="location-name">{basename(loc.path)}</span>
                    <span className="location-range">{rangeLabel(loc)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="details-section">
          <h3>
            依赖 <span className="count-badge">{outgoing.length}</span>
          </h3>
          {outgoing.length ? <ul className="relation-list">{relationList(outgoing, "out")}</ul> : <p className="details-empty">不依赖其他模块</p>}
        </section>

        <section className="details-section">
          <h3>
            被依赖 <span className="count-badge">{incoming.length}</span>
          </h3>
          {incoming.length ? <ul className="relation-list">{relationList(incoming, "in")}</ul> : <p className="details-empty">没有模块依赖它</p>}
        </section>
      </div>
    </aside>
  );
}
