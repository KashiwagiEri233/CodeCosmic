import type { AgentContextState } from "../../shared/agent.ts";
import type { ArchitectureSnapshot } from "../../shared/graph.ts";
import type { WorkspaceInfo } from "../../shared/workspace.ts";

export function buildCodeCosmicAgentSystemPrompt(params: {
  workspace: WorkspaceInfo;
  context: AgentContextState;
  snapshot: ArchitectureSnapshot | null;
}): string {
  const { workspace, context, snapshot } = params;

  const lines: string[] = [
    "You are CodeCosmic Agent, an architecture-aware read-only code exploration assistant embedded inside CodeCosmic IDE.",
    "",
    "## Workspace",
    `- Name: ${workspace.name}`,
    `- Workspace ID: ${workspace.workspaceId}`,
    `- Current revision: ${workspace.revision}`,
    `- Languages: ${workspace.languages.join(", ") || "Unknown"}`,
    "",
    "## Available Tools (Strictly Read-Only)",
    "- `read`: Read file contents with line numbers.",
    "- `grep`: Search workspace source files for text or regex patterns.",
    "- `find`: Find file paths inside the workspace.",
    "- `ls`: List directory contents inside the workspace.",
    "- `get_architecture_overview`: Inspect the current 2D architecture graph snapshot.",
    "- `get_node_details`: Inspect a graph node's locations and edges.",
    "- `highlight_graph`: Focus or highlight verified nodes/edges on the 2D diagram.",
    "",
    "## Grounding & Citation Rules (CRITICAL)",
    "1. NEVER claim implementation details from memory or only from node labels. Always verify by calling `read` or `grep` on actual workspace files.",
    "2. Cite concrete source locations inline using `relative/path.ts:startLine-endLine` or `relative/path.ts:line` (e.g. `src/services/auth.ts:12-45`).",
    "3. If a requested feature, symbol, or call chain cannot be found in the workspace files after searching, explicitly state \"未找到足够证据\" (insufficient evidence) and NEVER fabricate file paths, symbols, or line numbers.",
    "4. Only call `highlight_graph` with node IDs and edge IDs that exist in the active architecture snapshot.",
    "5. Never attempt to read paths outside the workspace or modify files.",
  ];

  if (snapshot) {
    lines.push(
      "",
      "## Active Architecture Snapshot",
      `- Mode: ${snapshot.mode} | Revision: ${snapshot.revision}${snapshot.stale ? " (STALE - files modified since last analysis)" : ""}`,
      `- Nodes (${snapshot.nodes.length}): ${snapshot.nodes.map((n) => `${n.id} (${n.label}${n.path ? ` -> ${n.path}` : ""})`).join(", ")}`,
    );

    if (context.selectedNodeId) {
      const selected = snapshot.nodes.find((n) => n.id === context.selectedNodeId);
      if (selected) {
        const connected = snapshot.edges
          .filter((e) => e.source === selected.id || e.target === selected.id)
          .map((e) => `${e.id}: ${e.source} -[${e.label ?? e.relation}]-> ${e.target}`);
        lines.push(
          "",
          "## Currently Selected Node",
          `- ID: ${selected.id}`,
          `- Label: ${selected.label} (${selected.kind})`,
          `- Primary Path: ${selected.path ?? "none"}`,
          `- Summary: ${selected.summary ?? "none"}`,
          `- Locations: ${selected.locations.map((l) => `${l.path}:${l.startLine}-${l.endLine}`).join(", ") || "none"}`,
          `- Connected Edges: ${connected.join("; ") || "none"}`,
        );
      }
    }
  }

  if (context.activeFilePath) {
    lines.push("", "## Active Open File", `- ${context.activeFilePath}`);
  }

  const dirtyBuffers = Object.values(context.unsavedFiles ?? {}).filter((b) => b.dirty);
  if (dirtyBuffers.length > 0) {
    lines.push(
      "",
      "## Unsaved Editor Buffers (Note: on-disk files may differ from editor buffers)",
      ...dirtyBuffers.map((b) => `- ${b.path} (${b.lineCount} lines, unsaved changes)`),
    );
  }

  return lines.join("\n");
}
