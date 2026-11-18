import type { GraphNode, GraphNodeKind } from "@shared/graph";
import { Handle, NodeToolbar, Position, type Node, type NodeProps } from "@xyflow/react";
import { Boxes, Database, FileCode, Server, User, type LucideIcon } from "lucide-react";
import { memo, useState, type CSSProperties } from "react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { findNodeColor } from "./node-colors";

export const KIND_META: Record<GraphNodeKind, { label: string; icon: LucideIcon; tone: string }> = {
  module: { label: "模块", icon: Boxes, tone: "blue" },
  service: { label: "服务", icon: Server, tone: "clay" },
  database: { label: "数据存储", icon: Database, tone: "moss" },
  actor: { label: "外部角色", icon: User, tone: "ochre" },
  file: { label: "文件", icon: FileCode, tone: "stone" },
};

export type NodeVisualState = "normal" | "selected" | "related" | "dimmed";

export interface ArchNodeData extends Record<string, unknown> {
  node: GraphNode;
  state: NodeVisualState;
  highlighted: boolean;
  direction: "LR" | "TB";
  fileCount: number;
  /** Optional user-picked palette id for this block. */
  colorId?: string | null;
}

export type ArchFlowNode = Node<ArchNodeData, "arch">;

export interface GroupNodeData extends Record<string, unknown> {
  label: string;
  summary?: string | null;
  dimmed: boolean;
}

export type GroupFlowNode = Node<GroupNodeData, "group-box">;

export const ArchNode = memo(function ArchNode({ data }: NodeProps<ArchFlowNode>) {
  const { node, state, highlighted, direction, fileCount } = data;
  const meta = KIND_META[node.kind] ?? KIND_META.module;
  const Icon = meta.icon;
  const [hover, setHover] = useState(false);
  const subtitle = node.path || meta.label;
  const color = findNodeColor(data.colorId);
  const colorVars = color
    ? ({
        "--node-fill": color.fill,
        "--node-stroke": color.stroke,
        "--node-ink": color.ink,
      } as CSSProperties)
    : undefined;

  return (
    <div
      className={`arch-node tone-${meta.tone} is-${state}${highlighted ? " is-highlighted" : ""}${color ? " is-colored" : ""}`}
      style={colorVars}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <Handle
        type="target"
        position={direction === "LR" ? Position.Left : Position.Top}
        className="arch-handle"
        isConnectable={false}
      />
      <div className="arch-node-icon">
        <Icon {...UI_ICON_PROPS} />
      </div>
      <div className="arch-node-text">
        <div className="arch-node-label">{node.label}</div>
        <div className="arch-node-sub" title={subtitle}>
          {subtitle}
        </div>
      </div>
      {fileCount > 0 && <div className="arch-node-badge">{fileCount}</div>}
      <Handle
        type="source"
        position={direction === "LR" ? Position.Right : Position.Bottom}
        className="arch-handle"
        isConnectable={false}
      />
      {node.summary && (
        <NodeToolbar isVisible={hover && state !== "selected"} position={Position.Bottom} offset={10}>
          <div className="arch-tooltip">
            <div className="arch-tooltip-kind">{meta.label}</div>
            <div>{node.summary}</div>
            <div className="arch-tooltip-hint">单击查看详情 · 双击打开源码 · 右键更换配色</div>
          </div>
        </NodeToolbar>
      )}
    </div>
  );
});

export const GroupBox = memo(function GroupBox({ data }: NodeProps<GroupFlowNode>) {
  return (
    <div className={`group-box${data.dimmed ? " is-dimmed" : ""}`} title={data.summary ?? undefined}>
      <div className="group-box-label">{data.label}</div>
    </div>
  );
});
