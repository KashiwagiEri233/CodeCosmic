import { readFile } from "node:fs/promises";
import path from "node:path";
import { excerptSource } from "./source-excerpt.ts";
import {
  isArchitectureSource,
  isManifestPath,
  MAX_REFERENCE_FILES,
  MAX_SOURCE_CHARACTERS,
  MAX_SOURCE_FILE_BYTES,
  MAX_SOURCE_FILES,
  type LocalRepoData,
} from "./repository-context.ts";
import { createReferenceResolver } from "./source-references.ts";
import {
  analyzeTsJsFile,
  type FileStaticAnalysis,
} from "./ts-dependency-analyzer.ts";

interface SourceExcerpt {
  path: string;
  text: string;
  truncated: boolean;
}

export interface LocalSourceContext {
  text: string;
  paths: string[];
  readPaths: string[];
  references: Record<string, string[]>;
  unavailableCount: number;
  analyses: Map<string, FileStaticAnalysis>;
}

const READ_CONCURRENCY = 6;
const FIRST_ROUND_REFERENCE_FILES = 12;
const MAX_SOURCE_INDEX_CHARACTERS = 9_000;
const MAX_REFERENCES_SHOWN = 16;
const MAX_CORE_MODULES = 16;
const SUPPORTING_FILE =
  /(?:^|\/)(?:types?|index|mod|__init__|constants?|utils?|helpers?|errors?|[^/]*Error)\.[^/]+$|\.d\.ts$/i;

function isReexportBarrel(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^(?:\/\/|#|\*|\/\*)/.test(line));
  if (!lines.length) return true;
  const declarations = lines.filter((line) =>
    /^(?:export\s+(?:\*|\{[^}]*\}|type\s+\{[^}]*\})\s+from\s|export\s+\*\s+as\s|(?:pub(?:\([^)]*\))?\s+)?(?:mod|use)\s|from\s+\.\S*\s+import\s)/.test(
      line,
    ),
  ).length;
  return declarations / lines.length >= 0.6;
}

type IndexEntry = {
  path: string;
  size?: number;
  status: "excerpt" | "read" | "not read";
  references?: string[];
};

function formatSize(size: number | undefined): string {
  if (size === undefined) return "";
  return size < 10_000
    ? `${Math.max(0.1, Math.round(size / 100) / 10)} KB, `
    : `${Math.round(size / 1000)} KB, `;
}

export function formatSourceIndex(
  entries: IndexEntry[],
  budget = MAX_SOURCE_INDEX_CHARACTERS,
  core: string[] = [],
): string {
  if (!entries.length) return "";
  const header = [
    "SOURCE INDEX (computed by CodeCosmic from the repository files, not written by a model)",
    'Each line: path (size, how it was used) -> repository files it imports or names anywhere in its full text, including parts not excerpted below. "excerpt": excerpted below. "read": read in full, not excerpted. "not read": never opened, so its contents and connections are unknown. Lists miss dynamic, HTTP, event and configuration wiring.',
    ...(core.length
      ? [
          `CORE MODULES (the largest and most used files; give each a node, alone or as part of its subsystem's node): ${core.join(", ")}`,
        ]
      : []),
  ].join("\n");
  const footer = "END SOURCE INDEX";
  const lines: Array<{ path: string; line: string }> = [];
  let characters = header.length + footer.length + 2;
  for (const entry of entries) {
    let line = `${entry.path} (${formatSize(entry.size)}${entry.status})`;
    if (entry.references) {
      const shown = entry.references.slice(0, MAX_REFERENCES_SHOWN);
      const more = entry.references.length - shown.length;
      line += shown.length
        ? ` -> ${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}`
        : " -> none found";
    }
    if (characters + line.length + 1 > budget) continue;
    lines.push({ path: entry.path, line });
    characters += line.length + 1;
  }
  lines.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return [header, ...lines.map((entry) => entry.line), footer].join("\n");
}

async function readLocalTextFile(
  realRootPath: string,
  relPath: string,
): Promise<string | null> {
  try {
    const absPath = path.resolve(realRootPath, relPath);
    const buf = await readFile(absPath);
    if (buf.byteLength > MAX_SOURCE_FILE_BYTES || buf.includes(0)) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

export async function buildLocalSourceContext(params: {
  realRootPath: string;
  repoData: LocalRepoData;
  selectedPaths: string[];
  referencePaths?: string[];
  listedPaths?: string[];
  signal?: AbortSignal;
}): Promise<LocalSourceContext> {
  params.signal?.throwIfAborted();
  const excerptTarget = params.selectedPaths
    .filter(isArchitectureSource)
    .slice(0, MAX_SOURCE_FILES);
  const ranked = [...excerptTarget];
  const rankedSet = new Set(ranked);

  for (const filePath of params.referencePaths ?? []) {
    if (ranked.length >= MAX_SOURCE_FILES + MAX_REFERENCE_FILES) break;
    if (!isArchitectureSource(filePath) || rankedSet.has(filePath)) continue;
    ranked.push(filePath);
    rankedSet.add(filePath);
  }

  const readBudget = params.referencePaths
    ? MAX_SOURCE_FILES + MAX_REFERENCE_FILES
    : ranked.length;

  const texts = new Map<string, string>();
  const readAll = async (paths: string[]) => {
    let next = 0;
    await Promise.all(
      Array.from({ length: READ_CONCURRENCY }, async () => {
        while (next < paths.length && !params.signal?.aborted) {
          const filePath = paths[next++]!;
          const blob = params.repoData.sourceBlobs.get(filePath);
          if (!blob || blob.size > MAX_SOURCE_FILE_BYTES) continue;
          const text = await readLocalTextFile(params.realRootPath, filePath);
          if (text !== null) texts.set(filePath, text);
        }
      }),
    );
  };

  const resolveReferences = createReferenceResolver(params.repoData.pathTypes);
  const references: Record<string, string[]> = {};
  const analyses = new Map<string, FileStaticAnalysis>();

  const indexReferences = () => {
    for (const [filePath, text] of texts) {
      if (!analyses.has(filePath)) {
        analyses.set(
          filePath,
          analyzeTsJsFile(filePath, text, params.repoData.pathTypes),
        );
      }
      if (!references[filePath]) {
        const regexRefs = resolveReferences(filePath, text);
        const tsRefs = (analyses.get(filePath)?.imports ?? [])
          .map((imp) => imp.resolvedPath)
          .filter((p): p is string => Boolean(p));
        references[filePath] = [...new Set([...tsRefs, ...regexRefs])];
      }
    }
  };

  const firstRound = ranked.slice(
    0,
    Math.min(readBudget, MAX_SOURCE_FILES + FIRST_ROUND_REFERENCE_FILES),
  );
  await readAll(firstRound);
  params.signal?.throwIfAborted();
  indexReferences();

  const position = new Map(ranked.map((filePath, index) => [filePath, index]));
  const dependedOn = new Map<string, number>();
  for (const list of Object.values(references)) {
    for (const filePath of list) {
      if (
        !texts.has(filePath) &&
        params.repoData.pathTypes.get(filePath) === "blob" &&
        isArchitectureSource(filePath)
      ) {
        dependedOn.set(filePath, (dependedOn.get(filePath) ?? 0) + 1);
      }
    }
  }

  const followed = [...dependedOn]
    .sort(
      ([a, aCount], [b, bCount]) =>
        bCount - aCount ||
        (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity) ||
        (a < b ? -1 : a > b ? 1 : 0),
    )
    .map(([filePath]) => filePath);

  const secondRound = [
    ...new Set([...followed, ...ranked.slice(firstRound.length)]),
  ].slice(0, Math.max(0, readBudget - firstRound.length));

  if (secondRound.length && !params.signal?.aborted) {
    await readAll(secondRound);
    params.signal?.throwIfAborted();
    indexReferences();
  }

  const readOrder = [...firstRound, ...secondRound].filter((filePath) =>
    texts.has(filePath),
  );
  const readSet = new Set(readOrder);

  const usedBy = new Map<string, number>();
  for (const filePath of readOrder) {
    for (const target of references[filePath] ?? []) {
      if (readSet.has(target) && target !== filePath) {
        usedBy.set(target, (usedBy.get(target) ?? 0) + 1);
      }
    }
  }

  const degree = (filePath: string) =>
    Math.min(8, usedBy.get(filePath) ?? 0) * 4 +
    Math.min(8, references[filePath]?.length ?? 0);
  const connected = readOrder.some((filePath) => degree(filePath) > 0);
  const priority = (filePath: string) =>
    -0.4 * (position.get(filePath) ?? ranked.length) +
    degree(filePath) -
    (connected && !degree(filePath) && !isManifestPath(filePath) ? 15 : 0);

  const excerptSet = new Set(
    [...readOrder]
      .sort((a, b) => priority(b) - priority(a))
      .slice(0, excerptTarget.length),
  );
  const available: SourceExcerpt[] = readOrder
    .filter((filePath) => excerptSet.has(filePath))
    .map((filePath) => ({
      path: filePath,
      text: texts.get(filePath)!,
      truncated: false,
    }));

  const size = (filePath: string) =>
    params.repoData.sourceBlobs.get(filePath)?.size;
  const usedUnread = new Map<string, number>();
  for (const filePath of readOrder) {
    for (const target of references[filePath] ?? []) {
      if (
        !readSet.has(target) &&
        params.repoData.pathTypes.get(target) === "blob" &&
        isArchitectureSource(target)
      ) {
        usedUnread.set(target, (usedUnread.get(target) ?? 0) + 1);
      }
    }
  }

  const coreScore = (filePath: string) =>
    3 *
      Math.min(
        4,
        (readSet.has(filePath) ? usedBy.get(filePath) : usedUnread.get(filePath)) ??
          0,
      ) +
    Math.min(6, Math.log2(1 + (size(filePath) ?? 0) / 1000));

  const core = [...readOrder, ...usedUnread.keys()]
    .filter(
      (filePath) =>
        !isManifestPath(filePath) &&
        !SUPPORTING_FILE.test(filePath) &&
        !(texts.has(filePath) && isReexportBarrel(texts.get(filePath)!)) &&
        !(connected && readSet.has(filePath) && !degree(filePath)),
    )
    .map((filePath) => ({ path: filePath, score: coreScore(filePath) }))
    .filter((entry) => entry.score >= 3)
    .sort(
      (a, b) =>
        b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )
    .slice(0, MAX_CORE_MODULES)
    .map((entry) => entry.path)
    .sort();

  const index = formatSourceIndex(
    [
      ...readOrder.map((filePath) => ({
        path: filePath,
        size: size(filePath),
        status: excerptSet.has(filePath)
          ? ("excerpt" as const)
          : ("read" as const),
        references: references[filePath],
      })),
      ...[
        ...new Set([
          ...ranked,
          ...followed,
          ...readOrder.flatMap((filePath) => references[filePath] ?? []),
          ...(params.listedPaths ?? []),
        ]),
      ]
        .filter(
          (filePath) =>
            !readSet.has(filePath) &&
            params.repoData.pathTypes.get(filePath) === "blob" &&
            isArchitectureSource(filePath),
        )
        .map((filePath) => ({
          path: filePath,
          size: size(filePath),
          status: "not read" as const,
        })),
    ],
    MAX_SOURCE_INDEX_CHARACTERS,
    core,
  );

  const limits = available.map(() => 0);
  let remaining = MAX_SOURCE_CHARACTERS - 4000 - index.length;
  let pending = available.map((_, idx) => idx);
  while (pending.length && remaining > 0) {
    const share = Math.floor(remaining / pending.length);
    if (!share) break;
    const next: number[] = [];
    for (const idx of pending) {
      const allocation = Math.min(
        share,
        Math.min(available[idx]!.text.length, 10_000) - limits[idx]!,
      );
      limits[idx]! += allocation;
      remaining -= allocation;
      if (limits[idx]! < Math.min(available[idx]!.text.length, 10_000)) {
        next.push(idx);
      }
    }
    pending = next;
  }

  const excerpts = available.map((entry, idx) => {
    const limit = limits[idx]!;
    const truncated = entry.text.length > limit;
    const text = excerptSource(entry.text, limit);
    return `FILE ${JSON.stringify(entry.path)}${truncated ? " (partial excerpt)" : ""}\n${text}\nEND FILE`;
  });

  const body = excerpts.length
    ? excerpts.join("\n\n")
    : "No source excerpts available. Use documented relationships only.";

  return {
    text: (index ? `${index}\n\n${body}` : body).slice(0, MAX_SOURCE_CHARACTERS),
    paths: available.map((entry) => entry.path),
    readPaths: readOrder,
    references: Object.fromEntries(
      readOrder.map((filePath) => [filePath, references[filePath] ?? []]),
    ),
    unavailableCount: Math.max(0, excerptTarget.length - available.length),
    analyses,
  };
}
