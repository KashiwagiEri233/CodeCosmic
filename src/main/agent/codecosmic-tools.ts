import { readFile } from "node:fs/promises";
import type {
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  createLsToolDefinition,
  createReadToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type {
  AgentContextState,
  AgentGraphAction,
} from "../../shared/agent.ts";
import type { ArchitectureSnapshot } from "../../shared/graph.ts";
import {
  assertInsideWorkspace,
  type SecurityLogger,
} from "../workspace/path-guard.ts";
import type { WorkspaceService } from "../workspace/workspace-service.ts";
import { loadBuiltinAgentSkill } from "./builtin-skills.ts";

export interface TurnActionCollector {
  actions: AgentGraphAction[];
  onAction?: (action: AgentGraphAction) => void;
}

export interface CodeCosmicToolDeps {
  workspaceId: string;
  realRootPath: string;
  workspaceService: WorkspaceService;
  getSnapshot: () => Promise<ArchitectureSnapshot | null>;
  getContext: () => AgentContextState;
  getActionCollector: () => TurnActionCollector | null;
  securityLogger?: SecurityLogger;
}

const grepSchema = Type.Object({
  pattern: Type.String({
    description: "Text or regex pattern to search for across workspace files.",
  }),
  isRegex: Type.Optional(
    Type.Boolean({ description: "Treat pattern as a regular expression." }),
  ),
  caseSensitive: Type.Optional(
    Type.Boolean({ description: "Whether search is case-sensitive." }),
  ),
  includeGlob: Type.Optional(
    Type.String({ description: "Optional glob filter such as 'src/**/*.ts'." }),
  ),
  maxResults: Type.Optional(
    Type.Number({ description: "Maximum number of matches (default 50)." }),
  ),
});

const findSchema = Type.Object({
  pattern: Type.String({
    description:
      "Substring or glob pattern to match file paths inside the workspace, e.g. 'src/**/*.ts' or 'auth'.",
  }),
  limit: Type.Optional(
    Type.Number({ description: "Maximum number of file paths to return." }),
  ),
});

const emptySchema = Type.Object({});

const useSkillSchema = Type.Object({
  name: Type.String({
    description: "Exact name of a built-in CodeCosmic skill listed in the system prompt.",
  }),
});

const nodeDetailsSchema = Type.Object({
  nodeId: Type.Optional(
    Type.String({
      description:
        "Architecture graph node ID. Defaults to the currently selected node in the IDE.",
    }),
  ),
});

const highlightGraphSchema = Type.Object({
  focusNodeId: Type.Optional(
    Type.String({ description: "Single node ID to focus in the architecture diagram." }),
  ),
  highlightNodeIds: Type.Optional(
    Type.Array(Type.String(), {
      description: "List of node IDs to highlight in the architecture diagram.",
    }),
  ),
  highlightEdgeIds: Type.Optional(
    Type.Array(Type.String(), {
      description: "List of edge IDs to highlight in the architecture diagram.",
    }),
  ),
});

function globToRegExp(glob: string): RegExp {
  const normalized = glob.trim().replace(/\\/g, "/");
  const escaped = normalized
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR__/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Pi Extension enforcing strict workspace path confinement on every built-in
 * filesystem tool call (`read`, `ls`, etc.) and rejecting any write-capable tool.
 */
export function createWorkspaceSecurityExtension(
  deps: Pick<CodeCosmicToolDeps, "realRootPath" | "securityLogger">,
): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", async (event) => {
      if (
        event.toolName === "bash" ||
        event.toolName === "powershell" ||
        event.toolName === "edit" ||
        event.toolName === "write"
      ) {
        return {
          block: true,
          reason: `Tool "${event.toolName}" is disabled in CodeCosmic read-only agent mode.`,
        };
      }

      if (event.toolName === "read" || event.toolName === "ls") {
        const input = event.input as { path?: unknown } | undefined;
        const targetPath = typeof input?.path === "string" ? input.path : ".";
        if (event.toolName === "read" && (!input?.path || typeof input.path !== "string")) {
          return {
            block: true,
            reason: "read requires a valid file path inside the workspace.",
          };
        }
        try {
          await assertInsideWorkspace(deps.realRootPath, targetPath, {
            allowRoot: event.toolName === "ls",
            logger: deps.securityLogger,
          });
        } catch (error) {
          return {
            block: true,
            reason:
              error instanceof Error
                ? error.message
                : `Access denied for path "${targetPath}".`,
          };
        }
      }

      return undefined;
    });
  };
}

/**
 * Creates the complete set of CodeCosmic read-only + architecture-aware tools
 * using Pi's ToolDefinition contract.
 */
export function createCodeCosmicTools(
  deps: CodeCosmicToolDeps,
): ToolDefinition<any, any>[] {
  // 1. Confined `read` built on Pi's createReadToolDefinition
  const readTool = createReadToolDefinition(deps.realRootPath, {
    operations: {
      readFile: async (absPath) => {
        const checked = await assertInsideWorkspace(deps.realRootPath, absPath, {
          logger: deps.securityLogger,
        });
        return readFile(checked.absolutePath);
      },
      access: async (absPath) => {
        await assertInsideWorkspace(deps.realRootPath, absPath, {
          logger: deps.securityLogger,
        });
      },
    },
  });

  // 2. Confined `ls` built on Pi's createLsToolDefinition
  const lsTool = createLsToolDefinition(deps.realRootPath);

  // 3. Read-only built-in skill loader; content ships in the application bundle.
  const useSkillTool: ToolDefinition<typeof useSkillSchema, { loaded: boolean }> = {
    name: "use_skill",
    label: "use_skill",
    description:
      "Load the complete instructions for a built-in CodeCosmic skill by exact name. Use when the skill description matches the user's request.",
    promptSnippet: "Load an applicable built-in skill",
    parameters: useSkillSchema,
    async execute(_toolCallId, params) {
      const skill = loadBuiltinAgentSkill(params.name);
      if (!skill) {
        return {
          content: [{ type: "text", text: `Unknown built-in skill: ${params.name}` }],
          details: { loaded: false },
        };
      }
      return {
        content: [{ type: "text", text: skill.content }],
        details: { loaded: true },
      };
    },
  };

  // 4. Pure-Node workspace-confined `grep` (no external `rg` binary needed)
  const grepTool: ToolDefinition<typeof grepSchema, { matchCount: number }> = {
    name: "grep",
    label: "grep",
    description:
      "Search workspace source files for a literal text or regex pattern. Returns matching file paths, 1-indexed line numbers, and previews.",
    promptSnippet: "Search code across the workspace with file paths and line numbers",
    parameters: grepSchema,
    async execute(_toolCallId, params) {
      const maxResults = Math.max(1, Math.min(params.maxResults ?? 50, 200));
      const matches = await deps.workspaceService.searchText({
        workspaceId: deps.workspaceId,
        query: params.pattern,
        isRegex: params.isRegex,
        caseSensitive: params.caseSensitive,
        includeGlob: params.includeGlob,
        maxResults,
      });

      if (!matches.length) {
        return {
          content: [{ type: "text", text: `No matches found for "${params.pattern}".` }],
          details: { matchCount: 0 },
        };
      }

      const formatted = matches
        .map((m) => `${m.path}:${m.line}:${m.column}: ${m.preview}`)
        .join("\n");
      return {
        content: [{ type: "text", text: formatted }],
        details: { matchCount: matches.length },
      };
    },
  };

  // 4. Pure-Node workspace-confined `find`
  const findTool: ToolDefinition<typeof findSchema, { count: number }> = {
    name: "find",
    label: "find",
    description:
      "Find files inside the workspace by glob pattern or path substring.",
    promptSnippet: "Find workspace file paths by glob or substring",
    parameters: findSchema,
    async execute(_toolCallId, params) {
      const limit = Math.max(1, Math.min(params.limit ?? 200, 1000));
      const files = await deps.workspaceService.listFiles(deps.workspaceId);
      const isGlob = /[*?[\]{}]/.test(params.pattern);
      const regex = isGlob
        ? globToRegExp(
            params.pattern.includes("/") ? params.pattern : `**/${params.pattern}`,
          )
        : null;
      const needle = params.pattern.toLowerCase();

      const matched = files
        .map((f) => f.path)
        .filter((filePath) =>
          regex ? regex.test(filePath) : filePath.toLowerCase().includes(needle),
        )
        .slice(0, limit);

      return {
        content: [
          {
            type: "text",
            text: matched.length
              ? matched.join("\n")
              : `No files matching "${params.pattern}".`,
          },
        ],
        details: { count: matched.length },
      };
    },
  };

  // 5. CodeCosmic architecture overview tool
  const architectureOverviewTool: ToolDefinition<typeof emptySchema, unknown> = {
    name: "get_architecture_overview",
    label: "get_architecture_overview",
    description:
      "Return the current CodeCosmic 2D architecture graph snapshot (groups, nodes, edges, and revision).",
    promptSnippet: "Inspect the current workspace architecture graph",
    parameters: emptySchema,
    async execute() {
      const snapshot = await deps.getSnapshot();
      if (!snapshot) {
        return {
          content: [
            {
              type: "text",
              text: "No architecture snapshot has been generated for this workspace yet.",
            },
          ],
          details: { available: false },
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(snapshot, null, 2) }],
        details: {
          available: true,
          revision: snapshot.revision,
          nodeCount: snapshot.nodes.length,
          edgeCount: snapshot.edges.length,
        },
      };
    },
  };

  // 6. CodeCosmic selected/target node details tool
  const nodeDetailsTool: ToolDefinition<typeof nodeDetailsSchema, unknown> = {
    name: "get_node_details",
    label: "get_node_details",
    description:
      "Return detailed metadata, source file locations, and incoming/outgoing edges for an architecture graph node.",
    promptSnippet: "Inspect a specific architecture node and its source locations",
    parameters: nodeDetailsSchema,
    async execute(_toolCallId, params) {
      const snapshot = await deps.getSnapshot();
      if (!snapshot) {
        return {
          content: [{ type: "text", text: "No architecture snapshot is available." }],
          details: { found: false },
        };
      }

      const targetId = params.nodeId ?? deps.getContext().selectedNodeId;
      if (!targetId) {
        return {
          content: [
            {
              type: "text",
              text: "No nodeId provided and no node is currently selected.",
            },
          ],
          details: { found: false },
        };
      }

      const node = snapshot.nodes.find((n) => n.id === targetId);
      if (!node) {
        return {
          content: [
            {
              type: "text",
              text: `Node "${targetId}" does not exist in the current architecture snapshot.`,
            },
          ],
          details: { found: false },
        };
      }

      const incoming = snapshot.edges.filter((e) => e.target === node.id);
      const outgoing = snapshot.edges.filter((e) => e.source === node.id);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ node, incoming, outgoing }, null, 2),
          },
        ],
        details: { found: true, nodeId: node.id },
      };
    },
  };

  // 7. Validated graph action tool (FR-12, AT-09)
  const highlightGraphTool: ToolDefinition<typeof highlightGraphSchema, unknown> = {
    name: "highlight_graph",
    label: "highlight_graph",
    description:
      "Focus or highlight existing nodes and edges in the CodeCosmic 2D architecture diagram. Only IDs present in the current snapshot are accepted.",
    promptSnippet: "Focus or highlight verified nodes/edges on the architecture graph",
    parameters: highlightGraphSchema,
    async execute(_toolCallId, params) {
      const snapshot = await deps.getSnapshot();
      if (!snapshot) {
        return {
          content: [
            {
              type: "text",
              text: "Cannot highlight graph: no architecture snapshot exists.",
            },
          ],
          details: { applied: 0 },
        };
      }

      const validNodeIds = new Set(snapshot.nodes.map((n) => n.id));
      const validEdgeIds = new Set(snapshot.edges.map((e) => e.id));
      const collector = deps.getActionCollector();
      const accepted: AgentGraphAction[] = [];
      const rejected: string[] = [];

      if (params.focusNodeId) {
        if (validNodeIds.has(params.focusNodeId)) {
          accepted.push({ type: "focusNode", nodeId: params.focusNodeId });
        } else {
          rejected.push(`focusNodeId:${params.focusNodeId}`);
        }
      }

      if (params.highlightNodeIds?.length) {
        const kept: string[] = [];
        for (const id of params.highlightNodeIds) {
          if (validNodeIds.has(id)) kept.push(id);
          else rejected.push(`nodeId:${id}`);
        }
        if (kept.length) {
          accepted.push({ type: "highlightNodes", nodeIds: [...new Set(kept)] });
        }
      }

      if (params.highlightEdgeIds?.length) {
        const kept: string[] = [];
        for (const id of params.highlightEdgeIds) {
          if (validEdgeIds.has(id)) kept.push(id);
          else rejected.push(`edgeId:${id}`);
        }
        if (kept.length) {
          accepted.push({ type: "highlightEdges", edgeIds: [...new Set(kept)] });
        }
      }

      if (collector) {
        for (const action of accepted) {
          collector.actions.push(action);
          collector.onAction?.(action);
        }
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ accepted, rejected }, null, 2),
          },
        ],
        details: { applied: accepted.length, rejectedCount: rejected.length },
      };
    },
  };

  return [
    readTool,
    lsTool,
    useSkillTool,
    grepTool,
    findTool,
    architectureOverviewTool,
    nodeDetailsTool,
    highlightGraphTool,
  ];
}
