import type { ArchitectureSnapshot, GraphNode } from "@shared/graph";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FileCode,
  FolderTree,
  GitBranch,
  Layers,
  X,
} from "lucide-react";
import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { basename } from "../../lib/paths";

interface DiagramReadoutPanelProps {
  snapshot: ArchitectureSnapshot | null;
  streamingText?: string;
  isStreaming: boolean;
  graphStale?: boolean;
  onSelectNode: (nodeId: string) => void;
  onOpenFile: (path: string, range?: { startLine: number; endLine?: number }) => void;
  onClose: () => void;
}

function formatSavedTime(iso?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function inlineProse(text: string): ReactNode[] {
  return Array.from(
    text.matchAll(/`[^`]+`|\*\*[^*]+\*\*|[^`*]+|[`*]/g),
    (match) => {
      const part = match[0];
      if (part.startsWith("`") && part.endsWith("`")) {
        return <code key={match.index}>{part.slice(1, -1)}</code>;
      }
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={match.index}>{inlineProse(part.slice(2, -2))}</strong>;
      }
      return part;
    },
  );
}

function renderProseLines(text: string): ReactNode[] {
  return Array.from(text.matchAll(/[^\n]+/g), (match) => {
    const line = match[0].trim();
    if (!line) return null;
    if (/^#{1,6}\s+/.test(line)) {
      return (
        <h4 className="readout-subheading" key={match.index}>
          {inlineProse(line.replace(/^#{1,6}\s+/, ""))}
        </h4>
      );
    }
    if (/^[-*]\s+/.test(line)) {
      return (
        <p className="readout-bullet" key={match.index}>
          {inlineProse(line.replace(/^[-*]\s+/, ""))}
        </p>
      );
    }
    return <p key={match.index}>{inlineProse(line)}</p>;
  });
}

export const DiagramReadoutPanel = memo(function DiagramReadoutPanel({
  snapshot,
  streamingText,
  isStreaming,
  graphStale,
  onSelectNode,
  onOpenFile,
  onClose,
}: DiagramReadoutPanelProps) {
  const [showComponents, setShowComponents] = useState(false);
  const [showConnections, setShowConnections] = useState(false);

  const explanation = (snapshot?.explanation || streamingText || "").trim();

  const { entryPoints, groupedNodes, connectionRows } = useMemo(() => {
    if (!snapshot) {
      return {
        entryPoints: [] as Array<{ node: GraphNode; path: string }>,
        groupedNodes: [] as Array<{ id: string; label: string; nodes: GraphNode[] }>,
        connectionRows: [] as Array<{
          id: string;
          from: string;
          to: string;
          label: string | null;
          evidencePath: string | null;
          inferred: boolean;
        }>,
      };
    }

    const degree = new Map<string, number>();
    for (const edge of snapshot.edges) {
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
    }

    const entries = snapshot.nodes
      .filter((n) => n.kind !== "actor" && (n.path || n.locations[0]?.path))
      .map((n) => ({
        node: n,
        path: n.locations[0]?.path ?? n.path!,
        score:
          (degree.get(n.id) ?? 0) +
          (/(?:main|index|app|routes|server|cli)\./i.test(n.locations[0]?.path ?? n.path ?? "")
            ? 10
            : 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ node, path }) => ({ node, path }));

    const knownGroups = new Map((snapshot.groups ?? []).map((g) => [g.id, g]));
    const groupsOut: Array<{ id: string; label: string; nodes: GraphNode[] }> = [];
    for (const g of snapshot.groups ?? []) {
      const members = snapshot.nodes.filter((n) => n.groupId === g.id);
      if (members.length) {
        groupsOut.push({ id: g.id, label: g.label, nodes: members });
      }
    }
    const ungrouped = snapshot.nodes.filter(
      (n) => !n.groupId || !knownGroups.has(n.groupId),
    );
    if (ungrouped.length) {
      groupsOut.push({ id: "__other", label: "核心与外部模块", nodes: ungrouped });
    }

    const nodeLabels = new Map(snapshot.nodes.map((n) => [n.id, n.label]));
    const rows = snapshot.edges.map((e) => ({
      id: e.id,
      from: nodeLabels.get(e.source) ?? e.source,
      to: nodeLabels.get(e.target) ?? e.target,
      label: e.label ?? null,
      evidencePath: e.evidencePath ?? null,
      inferred: e.confidence === "inferred" || e.style === "dashed",
    }));

    return {
      entryPoints: entries,
      groupedNodes: groupsOut,
      connectionRows: rows,
    };
  }, [snapshot]);

  return (
    <aside className="arch-readout-drawer" aria-label="项目架构概述与结构清单">
      <div className="arch-readout-header">
        <div className="arch-readout-title">
          <span>项目架构概述</span>
          {isStreaming && <span className="arch-readout-live">实时生成中</span>}
        </div>
        <button
          type="button"
          className="icon-button is-small"
          aria-label="收起概述"
          onClick={onClose}
        >
          <X {...UI_ICON_PROPS} />
        </button>
      </div>

      <div className="arch-readout-body">
        {explanation ? (
          <div className="readout-prose">{renderProseLines(explanation)}</div>
        ) : (
          <p className="readout-empty">正在读取仓库内容与结构，架构概述即将呈现…</p>
        )}

        {entryPoints.length > 0 && (
          <div className="readout-section">
            <div className="readout-section-label">主要入口文件</div>
            <div className="readout-entry-list">
              {entryPoints.map((entry, idx) => (
                <Fragment key={entry.node.id}>
                  {idx > 0 && <span className="readout-sep">·</span>}
                  <button
                    type="button"
                    className="readout-entry-link"
                    title={entry.path}
                    onClick={() => onOpenFile(entry.path)}
                  >
                    <FileCode {...UI_ICON_PROPS} />
                    <code>{basename(entry.path)}</code>
                    <span>{entry.node.label}</span>
                  </button>
                </Fragment>
              ))}
            </div>
          </div>
        )}

        {snapshot && groupedNodes.length > 0 && (
          <div className="readout-disclosure">
            <button
              type="button"
              className="readout-disclosure-btn"
              aria-expanded={showComponents}
              onClick={() => setShowComponents((v) => !v)}
            >
              {showComponents ? <ChevronDown {...UI_ICON_PROPS} /> : <ChevronRight {...UI_ICON_PROPS} />}
              <Layers {...UI_ICON_PROPS} />
              <span>模块列表</span>
              <span className="count-badge">{snapshot.nodes.length}</span>
            </button>
            {showComponents && (
              <div className="readout-disclosure-body">
                {groupedNodes.map((g) => (
                  <div key={g.id} className="readout-group">
                    <div className="readout-group-title">{g.label}</div>
                    <ul>
                      {g.nodes.map((n) => (
                        <li key={n.id}>
                          <button
                            type="button"
                            className="readout-inline-btn"
                            onClick={() => onSelectNode(n.id)}
                          >
                            {n.label}
                          </button>
                          {n.path && <code>{n.path}</code>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {snapshot && connectionRows.length > 0 && (
          <div className="readout-disclosure">
            <button
              type="button"
              className="readout-disclosure-btn"
              aria-expanded={showConnections}
              onClick={() => setShowConnections((v) => !v)}
            >
              {showConnections ? <ChevronDown {...UI_ICON_PROPS} /> : <ChevronRight {...UI_ICON_PROPS} />}
              <GitBranch {...UI_ICON_PROPS} />
              <span>依赖关联与代码依据</span>
              <span className="count-badge">{connectionRows.length}</span>
            </button>
            {showConnections && (
              <div className="readout-disclosure-body">
                <ul className="readout-conn-list">
                  {connectionRows.map((row) => (
                    <li key={row.id}>
                      <strong>{row.from}</strong>
                      <ArrowRight {...UI_ICON_PROPS} className="readout-conn-arrow" />
                      <strong>{row.to}</strong>
                      {row.label ? `：${row.label}` : ""}
                      {row.evidencePath ? (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="readout-evidence-btn"
                            onClick={() => onOpenFile(row.evidencePath!)}
                          >
                            <code>{row.evidencePath}</code>
                          </button>
                        </>
                      ) : row.inferred ? (
                        <span className="readout-inferred">（推断）</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {snapshot && (
          <div className="readout-save-meta">
            <span className="readout-save-tag">
              {snapshot.mode === "hybrid" ? "智能梳理" : "结构梳理"}
            </span>
            <span className={`readout-save-tag${snapshot.savedInProject ? " is-project" : ""}`}>
              {snapshot.savedInProject ? "已保存到项目" : "已本地缓存"}
            </span>
            {formatSavedTime(snapshot.savedAt ?? snapshot.generatedAt) && (
              <span className="readout-save-time">
                {formatSavedTime(snapshot.savedAt ?? snapshot.generatedAt)}
              </span>
            )}
          </div>
        )}
        {snapshot && graphStale && !isStreaming && (
          <div className="readout-stale-note">
            源码已有变动，当前展示上次保存的架构分析；需要同步时可点击上方“重新分析”。
          </div>
        )}
        {snapshot?.scannedDirectories && snapshot.scannedDirectories.length > 0 && (
          <div className="readout-footer-meta">
            <FolderTree {...UI_ICON_PROPS} />
            <span>
              已扫描 {snapshot.scannedDirectories.length} 个目录 ·{" "}
              {snapshot.stats?.totalFiles ?? 0} 个文件
            </span>
          </div>
        )}
      </div>
    </aside>
  );
});
