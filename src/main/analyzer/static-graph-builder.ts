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
  compileDiagramGraph,
  snapshotToDiagramGraph,
} from "./diagram-compiler.ts";
import {
  isArchitectureSource,
  isCompiledOutputNoise,
  isManifestPath,
  MAX_SOURCE_FILE_BYTES,
  type LocalRepoData,
} from "./repository-context.ts";
import type { LocalSourceContext } from "./source-context.ts";
import { createReferenceResolver } from "./source-references.ts";
import {
  analyzeTsJsFile,
  type FileStaticAnalysis,
} from "./ts-dependency-analyzer.ts";

const STATIC_ANALYSIS_CONCURRENCY = 32;
const MAX_ANALYZED_FILES_PER_RUN = 800;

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
  return (
    stem
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim()
      .slice(0, 72) || base
  );
}

function inferNodeKind(
  nodePath: string | null | undefined,
  label: string,
  shape?: DiagramGraphNode["shape"],
  type?: string,
): GraphNodeKind {
  if (!nodePath) {
    if (
      shape === "circle" ||
      /user|client|browser|actor|caller|用户|调用方/i.test(`${label} ${type ?? ""}`)
    ) {
      return "actor";
    }
  }
  if (
    shape === "database" ||
    /(?:^|\/)(?:db|database|storage|store|persistence|repo|prisma|sqlite|redis|cache)(?:\/|\.|$)/i.test(
      `${nodePath ?? ""} ${label}`,
    )
  ) {
    return "database";
  }
  if (
    /(?:service|controller|handler|worker|server|api|auth|router|agent|analyzer|engine|pipeline)/i.test(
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

function extractScannedDirectories(repoData: LocalRepoData): string[] {
  const dirs = new Set<string>();
  for (const [entryPath, kind] of repoData.pathTypes) {
    if (
      isCompiledOutputNoise(entryPath) ||
      entryPath === ".codecosmic" ||
      entryPath.startsWith(".codecosmic/")
    ) {
      continue;
    }
    if (kind === "tree") {
      dirs.add(entryPath);
    } else if (entryPath.includes("/")) {
      dirs.add(entryPath.slice(0, entryPath.lastIndexOf("/")));
    }
  }
  return [...dirs].sort();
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
      const firstLine = 1;
      const lastLine = Math.max(
        firstLine,
        analysis.lineCount ||
          analysis.symbols[analysis.symbols.length - 1]?.location.endLine ||
          1,
      );
      return [{ path: nodePath, startLine: firstLine, endLine: lastLine }];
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
      .slice(0, 12);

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
 * with verified `SourceLocation[]`, static-vs-inferred edge confidence, and compiled Mermaid.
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

  const scannedDirectories = extractScannedDirectories(params.repoData);
  const compiledDiagram = compileDiagramGraph({
    graph: params.graph,
    direction: "TD",
  });

  return {
    workspaceId: params.workspaceId,
    revision: params.revision,
    generatedAt: new Date().toISOString(),
    mode: params.mode,
    explanation: params.explanation,
    compiledDiagram,
    scannedDirectories,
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

/** Ensures every directory has representation when a repo has > MAX_ANALYZED_FILES_PER_RUN files. */
function selectBalancedArchitectureFiles(
  allArchFiles: string[],
  maxFiles: number,
): string[] {
  if (allArchFiles.length <= maxFiles) return allArchFiles;

  const byDir = new Map<string, string[]>();
  for (const filePath of allArchFiles) {
    const dir = filePath.includes("/")
      ? filePath.slice(0, filePath.lastIndexOf("/"))
      : "";
    const list = byDir.get(dir) ?? [];
    list.push(filePath);
    byDir.set(dir, list);
  }

  const dirs = [...byDir.keys()].sort();
  const picked: string[] = [];
  const cursors = new Map<string, number>(dirs.map((d) => [d, 0]));

  while (picked.length < maxFiles) {
    let addedInRound = false;
    for (const dir of dirs) {
      if (picked.length >= maxFiles) break;
      const list = byDir.get(dir)!;
      const idx = cursors.get(dir)!;
      if (idx < list.length) {
        picked.push(list[idx]!);
        cursors.set(dir, idx + 1);
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
  }

  return picked.sort();
}

function summarizeReadme(readme: string): {
  title: string | null;
  summary: string | null;
  highlights: string[];
} {
  if (!readme.trim()) {
    return { title: null, summary: null, highlights: [] };
  }

  const cleaned = readme
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, "")
    .replace(/<[^>]+>/g, " ");

  const lines = cleaned.split("\n").map((l) => l.trim());
  let title: string | null = null;
  const paragraphs: string[] = [];
  const highlights: string[] = [];
  let buffer: string[] = [];

  const flushParagraph = () => {
    if (!buffer.length) return;
    const text = buffer.join(" ").replace(/\s+/g, " ").trim();
    if (text && text.length >= 16) paragraphs.push(text);
    buffer = [];
  };

  for (const line of lines) {
    if (!line) {
      flushParagraph();
      continue;
    }
    if (/^#\s+/.test(line) && !title) {
      title = line.replace(/^#\s+/, "").trim();
      continue;
    }
    if (/^#{2,6}\s+/.test(line)) {
      flushParagraph();
      const heading = line.replace(/^#{2,6}\s+/, "").trim();
      if (heading && highlights.length < 6) highlights.push(heading);
      continue;
    }
    if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      flushParagraph();
      const bullet = line.replace(/^[-*]\s+|^\d+\.\s+/, "").trim();
      if (bullet && bullet.length >= 10 && highlights.length < 6) {
        highlights.push(bullet);
      }
      continue;
    }
    if (/^```/.test(line)) {
      flushParagraph();
      break;
    }
    buffer.push(line);
    if (paragraphs.length >= 2) break;
  }
  flushParagraph();

  return {
    title,
    summary: paragraphs.slice(0, 2).join(" ").slice(0, 380) || null,
    highlights,
  };
}

async function readManifestMetadata(
  realRootPath: string,
  repoData: LocalRepoData,
): Promise<{
  name?: string;
  description?: string;
  techStack: string[];
}> {
  const techStack = new Set<string>();
  let name: string | undefined;
  let description: string | undefined;

  if (repoData.pathTypes.get("package.json") === "blob") {
    try {
      const raw = await readFile(path.join(realRootPath, "package.json"), "utf8");
      const pkg = JSON.parse(raw) as {
        name?: string;
        description?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name) name = pkg.name;
      if (pkg.description) description = pkg.description;
      const deps = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]);
      const notable: Array<[string, string]> = [
        ["electron", "Electron"],
        ["react", "React"],
        ["vue", "Vue"],
        ["svelte", "Svelte"],
        ["next", "Next.js"],
        ["vite", "Vite"],
        ["typescript", "TypeScript"],
        ["express", "Express"],
        ["fastify", "Fastify"],
        ["@xyflow/react", "React Flow"],
        ["mermaid", "Mermaid"],
        ["monaco-editor", "Monaco Editor"],
        ["zustand", "Zustand"],
        ["tailwindcss", "Tailwind CSS"],
        ["prisma", "Prisma"],
        ["drizzle-orm", "Drizzle ORM"],
        ["zod", "Zod"],
      ];
      for (const [dep, label] of notable) {
        if (deps.has(dep)) techStack.add(label);
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (repoData.pathTypes.get("pyproject.toml") === "blob") techStack.add("Python");
  if (repoData.pathTypes.get("Cargo.toml") === "blob") techStack.add("Rust");
  if (repoData.pathTypes.get("go.mod") === "blob") techStack.add("Go");
  if (repoData.pathTypes.get("CMakeLists.txt") === "blob") techStack.add("C/C++ (CMake)");

  return { name, description, techStack: [...techStack] };
}

function isEntryPointPath(filePath: string): boolean {
  const base = filePath.split("/").at(-1) ?? filePath;
  return /^(?:main|app|server|index|cli|routes|router|program)\.[a-z0-9]+$/i.test(
    base,
  );
}

/**
 * Computes grouping prefixes so all software directories fit cleanly inside <= 24 module nodes
 * without ever dropping directories alphabetically.
 */
function clusterDirectoriesToModules(
  files: string[],
  maxNodes = 24,
): Map<string, string[]> {
  const groupAtDepth = (depth: number) => {
    const map = new Map<string, string[]>();
    for (const filePath of files) {
      const parts = filePath.split("/");
      const dirParts = parts.slice(0, -1);
      const key =
        dirParts.length === 0
          ? "(root)"
          : dirParts.slice(0, Math.min(depth, dirParts.length)).join("/");
      const list = map.get(key) ?? [];
      list.push(filePath);
      map.set(key, list);
    }
    return map;
  };

  for (const depth of [4, 3, 2, 1]) {
    const map = groupAtDepth(depth);
    if (map.size <= maxNodes || depth === 1) {
      return map;
    }
  }
  return groupAtDepth(1);
}

function moduleDisplayLabel(dirKey: string): string {
  if (dirKey === "(root)") return "Root Entry";
  const parts = dirKey.split("/");
  if (parts.length <= 2) return dirKey;
  return parts.slice(-2).join("/");
}

/**
 * Builds a complete, GitDiagram-ready ArchitectureSnapshot from static repository scanning,
 * TypeScript Compiler API AST imports, multi-language reference resolution, and README/manifest synthesis.
 */
export async function buildStaticArchitectureSnapshot(params: {
  workspaceId: string;
  revision: string;
  realRootPath: string;
  repoData: LocalRepoData;
  sourceContext: LocalSourceContext;
}): Promise<ArchitectureSnapshot> {
  const { workspaceId, revision, realRootPath, repoData, sourceContext } = params;

  const allArchFilesRaw = [...repoData.pathTypes.entries()]
    .filter(
      ([filePath, kind]) =>
        kind === "blob" &&
        isArchitectureSource(filePath) &&
        !isManifestPath(filePath) &&
        (repoData.sourceBlobs.get(filePath)?.size ?? 0) <= MAX_SOURCE_FILE_BYTES,
    )
    .map(([filePath]) => filePath)
    .sort();

  const fallbackFiles =
    allArchFilesRaw.length > 0
      ? allArchFilesRaw
      : [...repoData.pathTypes.entries()]
          .filter(
            ([filePath, kind]) =>
              kind === "blob" &&
              !isCompiledOutputNoise(filePath) &&
              !filePath.startsWith(".codecosmic/"),
          )
          .map(([filePath]) => filePath)
          .sort();

  const analyzedFiles = selectBalancedArchitectureFiles(
    fallbackFiles,
    MAX_ANALYZED_FILES_PER_RUN,
  );

  // Resolve imports & symbols across ALL selected files concurrently
  const resolveReferences = createReferenceResolver(repoData.pathTypes);
  let nextIdx = 0;
  await Promise.all(
    Array.from({ length: STATIC_ANALYSIS_CONCURRENCY }, async () => {
      while (nextIdx < analyzedFiles.length) {
        const filePath = analyzedFiles[nextIdx++]!;
        if (sourceContext.analyses.has(filePath) && sourceContext.references[filePath]) {
          continue;
        }
        try {
          const text = await readFile(path.resolve(realRootPath, filePath), "utf8");
          if (text.includes("\0")) continue;
          const analysis = analyzeTsJsFile(filePath, text, repoData.pathTypes);
          sourceContext.analyses.set(filePath, analysis);
          const tsRefs = analysis.imports
            .map((imp) => imp.resolvedPath)
            .filter((p): p is string => Boolean(p));
          const genericRefs = resolveReferences(filePath, text);
          sourceContext.references[filePath] = [...new Set([...tsRefs, ...genericRefs])];
        } catch {
          // Ignore unreadable file
        }
      }
    }),
  );

  // Compute in-degree per file so central files appear first
  const fileInDegree = new Map<string, number>();
  for (const filePath of analyzedFiles) {
    for (const target of sourceContext.references[filePath] ?? []) {
      fileInDegree.set(target, (fileInDegree.get(target) ?? 0) + 1);
    }
  }

  const fileLevelMode = analyzedFiles.length <= 20;
  const usedGroupIds = new Set<string>();
  const usedNodeIds = new Set<string>();
  const groupsMap = new Map<string, GraphGroup>();
  const nodes: GraphNode[] = [];
  const nodeByFile = new Map<string, GraphNode>();

  const ensureGroup = (groupKey: string, label: string, summary: string): GraphGroup | null => {
    const existing = groupsMap.get(groupKey);
    if (existing) return existing;
    if (groupsMap.size >= 10) return null;
    const id = uniqueId(groupKey === "(root)" ? "core_entry" : groupKey, usedGroupIds);
    const group: GraphGroup = { id, label, summary };
    groupsMap.set(groupKey, group);
    return group;
  };

  if (fileLevelMode) {
    for (const filePath of analyzedFiles) {
      const parts = filePath.split("/");
      const dirKey = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join("/") : "(root)";
      const group = ensureGroup(
        dirKey,
        dirKey === "(root)" ? "根目录入口" : dirKey,
        `${dirKey} 目录下的源码模块`,
      );
      const id = uniqueId(filePath.replace(/\.[^.]+$/, ""), usedNodeIds);
      const label = titleCaseLabel(filePath);
      const kind = inferNodeKind(filePath, label);
      const analysis = sourceContext.analyses.get(filePath);
      const lineCount = Math.max(1, analysis?.lineCount ?? 1);
      const exported = analysis?.symbols.slice(0, 4).map((s) => s.name) ?? [];
      const summary = exported.length
        ? `${filePath}（导出：${exported.join(", ")}）`
        : `${filePath}（${lineCount} 行）`;

      const node: GraphNode = {
        id,
        label,
        kind,
        summary,
        groupId: group?.id ?? null,
        path: filePath,
        shape: kind === "database" ? "database" : kind === "service" ? "hexagon" : "box",
        locations: [{ path: filePath, startLine: 1, endLine: lineCount }],
      };
      nodes.push(node);
      nodeByFile.set(filePath, node);
    }
  } else {
    const clusters = clusterDirectoriesToModules(analyzedFiles, 24);
    const sortedKeys = [...clusters.keys()].sort();

    for (const dirKey of sortedKeys) {
      const clusterFiles = [...clusters.get(dirKey)!].sort((a, b) => {
        const entryDiff = Number(isEntryPointPath(b)) - Number(isEntryPointPath(a));
        if (entryDiff !== 0) return entryDiff;
        const degDiff = (fileInDegree.get(b) ?? 0) - (fileInDegree.get(a) ?? 0);
        if (degDiff !== 0) return degDiff;
        return a.localeCompare(b);
      });

      const topKey = dirKey === "(root)" ? "(root)" : dirKey.split("/").slice(0, 2).join("/");
      const group = ensureGroup(
        topKey,
        topKey === "(root)" ? "根目录" : topKey,
        `${topKey} 子系统`,
      );

      const primaryFile = clusterFiles[0]!;
      const id = uniqueId(dirKey === "(root)" ? "root_entry" : dirKey, usedNodeIds);
      const label = moduleDisplayLabel(dirKey);
      const kind = inferNodeKind(dirKey === "(root)" ? primaryFile : dirKey, label);

      const locations: SourceLocation[] = clusterFiles.map((fp) => {
        const analysis = sourceContext.analyses.get(fp);
        return {
          path: fp,
          startLine: 1,
          endLine: Math.max(1, analysis?.lineCount ?? 1),
        };
      });

      const keySymbols = clusterFiles
        .flatMap((fp) => sourceContext.analyses.get(fp)?.symbols.map((s) => s.name) ?? [])
        .slice(0, 5);
      const previewFiles = clusterFiles
        .slice(0, 3)
        .map((fp) => fp.split("/").at(-1))
        .join("、");
      const summary = [
        `包含 ${clusterFiles.length} 个文件（${previewFiles}${clusterFiles.length > 3 ? " 等" : ""}）`,
        keySymbols.length ? `核心符号：${keySymbols.join(", ")}` : null,
      ]
        .filter(Boolean)
        .join("；");

      const node: GraphNode = {
        id,
        label,
        kind,
        summary,
        groupId: group?.id ?? null,
        path: dirKey === "(root)" ? primaryFile : dirKey,
        shape: kind === "database" ? "database" : kind === "service" ? "hexagon" : "box",
        locations,
      };
      nodes.push(node);
      for (const fp of clusterFiles) {
        nodeByFile.set(fp, node);
      }
    }
  }

  // Build verified static cross-node edges
  const edges: GraphEdge[] = [];
  const edgeMap = new Map<string, { edge: GraphEdge; count: number }>();

  for (const sourcePath of analyzedFiles) {
    const sourceNode = nodeByFile.get(sourcePath);
    if (!sourceNode) continue;
    for (const targetPath of sourceContext.references[sourcePath] ?? []) {
      const targetNode = nodeByFile.get(targetPath);
      if (!targetNode || targetNode.id === sourceNode.id) continue;
      const key = `${sourceNode.id}->${targetNode.id}`;
      const existing = edgeMap.get(key);
      if (existing) {
        existing.count++;
        continue;
      }
      if (edges.length >= 44) continue;
      const edge: GraphEdge = {
        id: `edge_${edges.length + 1}_${sourceNode.id}_to_${targetNode.id}`,
        source: sourceNode.id,
        target: targetNode.id,
        label: "引用",
        relation: "imports",
        confidence: "static",
        style: "solid",
        evidencePath: sourcePath,
        description: `${sourcePath} 引用 ${targetPath}`,
      };
      edges.push(edge);
      edgeMap.set(key, { edge, count: 1 });
    }
  }

  // Label dense aggregated edges cleanly with count when multiple files connect two modules
  for (const { edge, count } of edgeMap.values()) {
    if (count > 1) {
      edge.label = `引用 (${count})`;
    }
  }

  // Add external initiator actor pointing to root/entry nodes when clear entry points exist
  const entryNodes = nodes.filter((n) =>
    n.locations.some((loc) => isEntryPointPath(loc.path)),
  );
  if (entryNodes.length > 0 && entryNodes.length <= 3 && nodes.length < 34) {
    const actorId = uniqueId("external_user", usedNodeIds);
    const actorNode: GraphNode = {
      id: actorId,
      label: "用户 / 调用方",
      kind: "actor",
      summary: "发起请求或启动应用的主流程入口调用方",
      groupId: null,
      path: null,
      shape: "circle",
      locations: [],
    };
    nodes.unshift(actorNode);
    for (const entry of entryNodes) {
      if (edges.length < 48) {
        edges.unshift({
          id: `edge_entry_${actorId}_to_${entry.id}`,
          source: actorId,
          target: entry.id,
          label: "触发入口",
          relation: "calls",
          confidence: "inferred",
          style: "dashed",
          evidencePath: entry.locations[0]?.path ?? null,
          description: `主流程从 ${entry.label} 进入系统`,
        });
      }
    }
  }

  // Build rich, informative GitDiagram-style Markdown overview
  const scannedDirectories = extractScannedDirectories(repoData);
  const [readmeInfo, manifest] = await Promise.all([
    Promise.resolve(summarizeReadme(repoData.readme)),
    readManifestMetadata(realRootPath, repoData),
  ]);

  const explanation = buildRichStaticOverview({
    readmeInfo,
    manifest,
    nodes,
    edges,
    groups: [...groupsMap.values()],
    analyzedFiles,
    scannedDirectories,
    fileInDegree,
  });

  const snapshotBase: ArchitectureSnapshot = {
    workspaceId,
    revision,
    generatedAt: new Date().toISOString(),
    mode: "static",
    explanation,
    scannedDirectories,
    groups: [...groupsMap.values()],
    nodes,
    edges,
    stale: false,
    stats: {
      totalFiles: [...repoData.pathTypes.values()].filter((t) => t === "blob").length,
      analyzedFiles: analyzedFiles.length,
      staticEdges: edges.filter((e) => e.confidence === "static").length,
      inferredEdges: edges.filter((e) => e.confidence === "inferred").length,
      cacheHit: false,
    },
  };

  snapshotBase.compiledDiagram = compileDiagramGraph({
    graph: snapshotToDiagramGraph(snapshotBase),
    direction: "TD",
  });

  return snapshotBase;
}

function buildRichStaticOverview(params: {
  readmeInfo: ReturnType<typeof summarizeReadme>;
  manifest: Awaited<ReturnType<typeof readManifestMetadata>>;
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: GraphGroup[];
  analyzedFiles: string[];
  scannedDirectories: string[];
  fileInDegree: Map<string, number>;
}): string {
  const {
    readmeInfo,
    manifest,
    nodes,
    edges,
    groups,
    analyzedFiles,
    scannedDirectories,
    fileInDegree,
  } = params;

  const lines: string[] = [];
  const projectName = readmeInfo.title || manifest.name || "当前项目";
  const intro =
    readmeInfo.summary ||
    manifest.description ||
    `该项目包含 ${analyzedFiles.length} 个主要源码文件，分布在 ${Math.max(1, scannedDirectories.length)} 个目录中。`;

  lines.push("### 项目定位与技术栈");
  lines.push(`**${projectName}**：${intro}`);
  if (manifest.techStack.length > 0) {
    lines.push(`- **主要技术栈**：${manifest.techStack.join("、")}`);
  }
  if (readmeInfo.highlights.length > 0) {
    lines.push(`- **文档核心主题**：${readmeInfo.highlights.slice(0, 4).join(" · ")}`);
  }

  const repoNodes = nodes.filter((n) => n.kind !== "actor");
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const inDegreeByNode = new Map<string, number>();
  for (const edge of edges) {
    inDegreeByNode.set(edge.target, (inDegreeByNode.get(edge.target) ?? 0) + 1);
  }

  const entryPaths = analyzedFiles.filter(isEntryPointPath).slice(0, 5);
  const coreFiles = [...fileInDegree.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([fp]) => fp);

  lines.push("");
  lines.push("### 核心入口与依赖流向");
  if (entryPaths.length > 0) {
    lines.push(`- **主要入口文件**：${entryPaths.map((p) => `\`${p}\``).join("、")}`);
  }
  if (coreFiles.length > 0) {
    lines.push(`- **高频核心模块**：${coreFiles.map((p) => `\`${p}\``).join("、")}`);
  }

  const staticFlows = edges
    .filter((e) => e.confidence === "static")
    .slice(0, 6)
    .map((e) => {
      const src = nodeById.get(e.source)?.label ?? e.source;
      const dst = nodeById.get(e.target)?.label ?? e.target;
      return `\`${src} → ${dst}\``;
    });
  if (staticFlows.length > 0) {
    lines.push(`- **主要静态调用链**：${staticFlows.join("、")}`);
  }

  lines.push("");
  lines.push("### 子系统与目录结构");
  if (groups.length > 0) {
    for (const group of groups.slice(0, 8)) {
      const members = repoNodes.filter((n) => n.groupId === group.id);
      if (!members.length) continue;
      const memberText = members
        .slice(0, 5)
        .map((m) => `\`${m.label}\``)
        .join("、");
      lines.push(
        `- **${group.label}**：包含 ${members.length} 个模块（${memberText}${members.length > 5 ? " 等" : ""}）`,
      );
    }
  } else {
    for (const node of repoNodes.slice(0, 8)) {
      lines.push(`- **${node.label}**：${node.summary ?? node.path ?? ""}`);
    }
  }

  const topDirs = [...new Set(scannedDirectories.map((d) => d.split("/")[0]!))].slice(0, 12);
  lines.push("");
  lines.push("### 扫描覆盖范围");
  lines.push(
    `已完整扫描 **${scannedDirectories.length}** 个目录（顶层目录：${topDirs.map((d) => `\`${d}\``).join("、") || "根目录"}）及 **${analyzedFiles.length}** 个源码文件，验证了 **${edges.filter((e) => e.confidence === "static").length}** 条静态引用边。`,
  );

  return lines.join("\n");
}
