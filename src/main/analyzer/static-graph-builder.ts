import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ArchitectureSnapshot,
  DiagramGraph,
  DiagramGraphNode,
  GraphEdge,
  GraphGroup,
  GraphNode,
  GraphNodeKind,
  SourceLocation,
} from "../../shared/graph.ts";
import {
  isArchitectureSource,
  isManifestPath,
  type LocalRepoData,
} from "./repository-context.ts";
import type { LocalSourceContext } from "./source-context.ts";
import {
  analyzeTsJsFile,
  type FileStaticAnalysis,
} from "./ts-dependency-analyzer.ts";

function sanitizeId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "node";
  return /^[a-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function uniqueId(base: string, used: Set<string>): string {
  const stem = sanitizeId(base).slice(0, 48);
  let candidate = stem;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${stem}_${counter++}`;
  }
  used.add(candidate);
  return candidate;
}

function titleCaseLabel(filePath: string): string {
  const base = filePath.split("/").at(-1) ?? filePath;
  const stem = base.replace(/\.[^.]+$/, "");
  return stem
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
    .slice(0, 72) || base;
}

function inferNodeKind(
  nodePath: string | null | undefined,
  label: string,
  shape?: DiagramGraphNode["shape"],
  type?: string,
): GraphNodeKind {
  if (!nodePath) {
    if (shape === "circle" || /user|client|browser|actor/i.test(`${label} ${type ?? ""}`)) {
      return "actor";
    }
  }
  if (
    shape === "database" ||
    /(?:^|\/)(?:db|database|storage|store|repo|prisma|sqlite|redis|cache)(?:\/|\.|$)/i.test(
      `${nodePath ?? ""} ${label}`,
    )
  ) {
    return "database";
  }
  if (
    /(?:service|controller|handler|worker|server|api|auth|router|agent|analyzer)/i.test(
      `${nodePath ?? ""} ${label}`,
    )
  ) {
    return "service";
  }
  if (nodePath && !nodePath.includes(".")) {
    return "module";
  }
  return "file";
}

async function resolveLocationsForPath(
  realRootPath: string,
  nodePath: string | null | undefined,
  repoData: LocalRepoData,
  analyses: Map<string, FileStaticAnalysis>,
): Promise<SourceLocation[]> {
  if (!nodePath) return [];

  const pathType = repoData.pathTypes.get(nodePath);
  if (pathType === "blob") {
    const analysis = analyses.get(nodePath);
    if (analysis) {
      if (analysis.symbols.length > 0) {
        const firstLine = 1;
        const lastLine = Math.max(
          firstLine,
          analysis.lineCount || analysis.symbols[analysis.symbols.length - 1]!.location.endLine,
        );
        return [{ path: nodePath, startLine: firstLine, endLine: lastLine }];
      }
      return [
        {
          path: nodePath,
          startLine: 1,
          endLine: Math.max(1, analysis.lineCount),
        },
      ];
    }

    try {
      const content = await readFile(path.resolve(realRootPath, nodePath), "utf8");
      const lines = content === "" ? 1 : content.split("\n").length;
      return [{ path: nodePath, startLine: 1, endLine: Math.max(1, lines) }];
    } catch {
      return [{ path: nodePath, startLine: 1, endLine: 1 }];
    }
  }

  if (pathType === "tree") {
    const prefix = `${nodePath}/`;
    const childFiles = [...repoData.pathTypes.entries()]
      .filter(
        ([p, kind]) =>
          kind === "blob" && p.startsWith(prefix) && isArchitectureSource(p),
      )
      .map(([p]) => p)
      .sort()
      .slice(0, 6);

    const locs: SourceLocation[] = [];
    for (const child of childFiles) {
      const analysis = analyses.get(child);
      if (analysis) {
        locs.push({
          path: child,
          startLine: 1,
          endLine: Math.max(1, analysis.lineCount),
        });
      } else {
        locs.push({ path: child, startLine: 1, endLine: 1 });
      }
    }
    return locs;
  }

  return [];
}

/**
 * Converts a validated GitDiagram-style `DiagramGraph` into a CodeCosmic `ArchitectureSnapshot`
 * with verified `SourceLocation[]` and static-vs-inferred edge confidence.
 */
export async function toArchitectureSnapshot(params: {
  workspaceId: string;
  revision: string;
  realRootPath: string;
  mode: "static" | "hybrid";
  explanation?: string;
  graph: DiagramGraph;
  repoData: LocalRepoData;
  sourceContext: LocalSourceContext;
  cacheHit?: boolean;
}): Promise<ArchitectureSnapshot> {
  const groups: GraphGroup[] = params.graph.groups.map((group) => ({
    id: group.id,
    label: group.label,
    summary: group.description,
  }));

  const nodes: GraphNode[] = [];
  for (const node of params.graph.nodes) {
    const locations = await resolveLocationsForPath(
      params.realRootPath,
      node.path,
      params.repoData,
      params.sourceContext.analyses,
    );
    nodes.push({
      id: node.id,
      label: node.label,
      kind: inferNodeKind(node.path, node.label, node.shape, node.type),
      summary: node.description ?? node.type,
      groupId: node.groupId,
      path: node.path,
      shape: node.shape,
      locations,
    });
  }

  let staticEdges = 0;
  let inferredEdges = 0;
  const edges: GraphEdge[] = params.graph.edges.map((edge, idx) => {
    const hasEvidence = Boolean(edge.evidencePath) && edge.style !== "dashed";
    if (hasEvidence) staticEdges++;
    else inferredEdges++;

    const relation = !hasEvidence
      ? "inferred"
      : edge.label && /import/i.test(edge.label)
        ? "imports"
        : "calls";

    return {
      id: `edge_${idx + 1}_${edge.from}_to_${edge.to}`,
      source: edge.from,
      target: edge.to,
      label: edge.label,
      relation,
      confidence: hasEvidence ? "static" : "inferred",
      style: edge.style ?? (hasEvidence ? "solid" : "dashed"),
      evidencePath: edge.evidencePath ?? null,
      description: edge.description ?? null,
    };
  });

  return {
    workspaceId: params.workspaceId,
    revision: params.revision,
    generatedAt: new Date().toISOString(),
    mode: params.mode,
    explanation: params.explanation,
    groups,
    nodes,
    edges,
    stale: false,
    stats: {
      totalFiles: [...params.repoData.pathTypes.values()].filter((t) => t === "blob")
        .length,
      analyzedFiles: params.sourceContext.readPaths.length,
      staticEdges,
      inferredEdges,
      cacheHit: Boolean(params.cacheHit),
    },
  };
}

/**
 * Builds a deterministic, statically verified ArchitectureSnapshot directly from
 * scanned files, TypeScript Compiler API AST imports, and GitDiagram reference resolution.
 */
export async function buildStaticArchitectureSnapshot(params: {
  workspaceId: string;
  revision: string;
  realRootPath: string;
  repoData: LocalRepoData;
  sourceContext: LocalSourceContext;
}): Promise<ArchitectureSnapshot> {
  const { workspaceId, revision, realRootPath, repoData, sourceContext } = params;

  // Ensure every architecture source file (up to 60) has line/import analysis if small repo
  const allArchFiles = [...repoData.pathTypes.entries()]
    .filter(
      ([filePath, kind]) =>
        kind === "blob" && isArchitectureSource(filePath) && !isManifestPath(filePath),
    )
    .map(([filePath]) => filePath)
    .sort();

  const candidateFiles =
    allArchFiles.length > 0
      ? allArchFiles.slice(0, 28)
      : [...repoData.pathTypes.entries()]
          .filter(([, kind]) => kind === "blob")
          .map(([filePath]) => filePath)
          .sort()
          .slice(0, 20);

  for (const filePath of candidateFiles) {
    if (!sourceContext.analyses.has(filePath)) {
      try {
        const text = await readFile(path.resolve(realRootPath, filePath), "utf8");
        if (!text.includes("\0")) {
          const analysis = analyzeTsJsFile(filePath, text, repoData.pathTypes);
          sourceContext.analyses.set(filePath, analysis);
          if (!sourceContext.references[filePath]) {
            sourceContext.references[filePath] = analysis.imports
              .map((imp) => imp.resolvedPath)
              .filter((p): p is string => Boolean(p));
          }
        }
      } catch {
        // Ignore unreadable files
      }
    }
  }

  const usedGroupIds = new Set<string>();
  const groupByDir = new Map<string, GraphGroup>();
  for (const filePath of candidateFiles) {
    const parts = filePath.split("/");
    const dirKey = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join("/") : "root";
    if (!groupByDir.has(dirKey) && groupByDir.size < 10) {
      const id = uniqueId(dirKey === "root" ? "root_module" : dirKey, usedGroupIds);
      groupByDir.set(dirKey, {
        id,
        label: dirKey === "root" ? "Root" : dirKey,
        summary: `Modules under ${dirKey}`,
      });
    }
  }

  const usedNodeIds = new Set<string>();
  const nodeByPath = new Map<string, GraphNode>();

  for (const filePath of candidateFiles) {
    const parts = filePath.split("/");
    const dirKey = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join("/") : "root";
    const group = groupByDir.get(dirKey);
    const id = uniqueId(filePath.replace(/\.[^.]+$/, ""), usedNodeIds);
    const label = titleCaseLabel(filePath);
    const kind = inferNodeKind(filePath, label);
    const locations = await resolveLocationsForPath(
      realRootPath,
      filePath,
      repoData,
      sourceContext.analyses,
    );
    const analysis = sourceContext.analyses.get(filePath);
    const exported = analysis?.symbols.slice(0, 4).map((s) => s.name) ?? [];
    const summary = exported.length
      ? `${filePath} (exports: ${exported.join(", ")})`
      : filePath;

    const node: GraphNode = {
      id,
      label,
      kind,
      summary,
      groupId: group?.id ?? null,
      path: filePath,
      shape: kind === "database" ? "database" : "box",
      locations,
    };
    nodeByPath.set(filePath, node);
  }

  const edges: GraphEdge[] = [];
  const seenEdges = new Set<string>();

  for (const [sourcePath, sourceNode] of nodeByPath) {
    const refs = sourceContext.references[sourcePath] ?? [];
    for (const targetPath of refs) {
      const targetNode = nodeByPath.get(targetPath);
      if (!targetNode || targetNode.id === sourceNode.id) continue;
      const edgeKey = `${sourceNode.id}->${targetNode.id}`;
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);
      edges.push({
        id: `edge_${edges.length + 1}_${sourceNode.id}_to_${targetNode.id}`,
        source: sourceNode.id,
        target: targetNode.id,
        label: "imports",
        relation: "imports",
        confidence: "static",
        style: "solid",
        evidencePath: sourcePath,
        description: `${sourcePath} imports ${targetPath}`,
      });
      if (edges.length >= 48) break;
    }
    if (edges.length >= 48) break;
  }

  return {
    workspaceId,
    revision,
    generatedAt: new Date().toISOString(),
    mode: "static",
    explanation: `Static architecture map generated from ${candidateFiles.length} source files and ${edges.length} verified import dependencies.`,
    groups: [...groupByDir.values()],
    nodes: [...nodeByPath.values()],
    edges,
    stale: false,
    stats: {
      totalFiles: [...repoData.pathTypes.values()].filter((t) => t === "blob").length,
      analyzedFiles: sourceContext.readPaths.length,
      staticEdges: edges.length,
      inferredEdges: 0,
      cacheHit: false,
    },
  };
}
