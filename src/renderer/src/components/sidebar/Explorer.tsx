import type { FileTreeNode } from "@shared/workspace";
import { ChevronRight, ChevronsDownUp, FolderSearch, RefreshCw, Search, X } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { FileIcon, FolderIcon } from "../../lib/fileIcons";
import { UI_ICON_PROPS } from "../../lib/icons";
import { isDirty, useApp } from "../../store/app";

function filterTree(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  if (!query) return nodes;
  const q = query.toLowerCase();
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.type === "directory") {
      const children = filterTree(node.children ?? [], query);
      if (children.length || node.name.toLowerCase().includes(q)) {
        out.push({ ...node, children: children.length ? children : node.children });
      }
    } else if (node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)) {
      out.push(node);
    }
  }
  return out;
}

export function Explorer() {
  const workspace = useApp((s) => s.workspace);
  const tree = useApp((s) => s.tree);
  const treeLoading = useApp((s) => s.treeLoading);
  const refreshTree = useApp((s) => s.refreshTree);
  const collapseAll = useApp((s) => s.collapseAll);
  const [filter, setFilter] = useState("");

  const filtered = useMemo(() => filterTree(tree, filter.trim()), [tree, filter]);

  if (!workspace) return null;

  return (
    <div className="panel">
      <div className="panel-header">
        <span className="panel-title">资源管理器</span>
        <div className="panel-actions">
          <button type="button" className="icon-button is-small" aria-label="刷新" title="刷新" onClick={() => void refreshTree()}>
            <RefreshCw {...UI_ICON_PROPS} className={treeLoading ? "spin" : undefined} />
          </button>
          <button type="button" className="icon-button is-small" aria-label="全部折叠" title="全部折叠" onClick={collapseAll}>
            <ChevronsDownUp {...UI_ICON_PROPS} />
          </button>
          <button
            type="button"
            className="icon-button is-small"
            aria-label="在系统文件夹中显示"
            title="在系统文件夹中显示"
            onClick={() => void api.revealInFolder(workspace.workspaceId).catch(() => undefined)}
          >
            <FolderSearch {...UI_ICON_PROPS} />
          </button>
        </div>
      </div>

      <div className="project-header" title={workspace.rootPath}>
        <div className="project-name">{workspace.name}</div>
        <div className="project-path">{workspace.rootPath}</div>
      </div>

      <div className="panel-filter">
        <Search {...UI_ICON_PROPS} className="panel-filter-icon" />
        <input
          type="search"
          placeholder="筛选文件"
          aria-label="筛选文件"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {filter && (
          <button type="button" className="icon-button is-tiny" aria-label="清除筛选" onClick={() => setFilter("")}>
            <X {...UI_ICON_PROPS} />
          </button>
        )}
      </div>

      <div className="tree" role="tree" aria-label="项目文件">
        {treeLoading && tree.length === 0 ? (
          <div className="tree-skeleton">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="skeleton-line" style={{ width: `${50 + ((i * 37) % 40)}%` }} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="panel-empty">{filter ? "没有匹配的文件" : "文件夹为空"}</div>
        ) : (
          filtered.map((node) => <TreeItem key={node.path} node={node} depth={0} forceOpen={Boolean(filter)} />)
        )}
      </div>
    </div>
  );
}

const TreeItem = memo(function TreeItem({
  node,
  depth,
  forceOpen,
}: {
  node: FileTreeNode;
  depth: number;
  forceOpen: boolean;
}) {
  const expanded = useApp((s) => s.expanded[node.path] ?? false);
  const active = useApp((s) => s.activeTab === node.path);
  const dirty = useApp((s) => isDirty(s.files[node.path]));
  const toggle = useApp((s) => s.toggleExpanded);
  const openFile = useApp((s) => s.openFile);

  const isDir = node.type === "directory";
  const open = isDir && (forceOpen || expanded);

  return (
    <>
      <button
        type="button"
        role="treeitem"
        aria-expanded={isDir ? open : undefined}
        aria-selected={active}
        className={`tree-item${active ? " is-active" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        title={node.path}
        onClick={() => (isDir ? toggle(node.path) : void openFile(node.path))}
      >
        <span className={`tree-chevron${isDir ? "" : " is-hidden"}${open ? " is-open" : ""}`}>
          <ChevronRight {...UI_ICON_PROPS} />
        </span>
        {isDir ? <FolderIcon open={open} /> : <FileIcon path={node.path} />}
        <span className="tree-label">{node.name}</span>
        {dirty && <span className="dirty-dot" aria-label="未保存" />}
      </button>
      {open &&
        (node.children ?? []).map((child) => (
          <TreeItem key={child.path} node={child} depth={depth + 1} forceOpen={forceOpen} />
        ))}
    </>
  );
});
