import { readFile } from "node:fs/promises";
import type { AgentCitation, UnsavedBufferInfo } from "../../shared/agent.ts";
import { assertInsideWorkspace } from "../workspace/path-guard.ts";

export interface RawCitationMatch {
  path: string;
  startLine: number;
  endLine: number;
}

const CITATION_PATTERNS = [
  // e.g. src/services/auth.ts:42 or src/services/auth.ts:10-45 or `auth.ts:42`
  /`?([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?`?/g,
  // e.g. src/services/auth.ts#L42 or src/services/auth.ts#L10-L45
  /`?([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)#L(\d+)(?:-L?(\d+))?`?/g,
];

export function extractRawCitations(text: string): RawCitationMatch[] {
  const seen = new Set<string>();
  const matches: RawCitationMatch[] = [];

  for (const pattern of CITATION_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text)) !== null) {
      const normalizedPath = m[1]!.replace(/\\/g, "/").replace(/^\.\//, "");
      const startLine = Number.parseInt(m[2]!, 10);
      const endLine = m[3] ? Number.parseInt(m[3], 10) : startLine;
      if (!Number.isFinite(startLine) || startLine < 1) continue;
      const clampedEnd = Math.max(startLine, Number.isFinite(endLine) ? endLine : startLine);
      const key = `${normalizedPath}:${startLine}-${clampedEnd}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({
        path: normalizedPath,
        startLine,
        endLine: clampedEnd,
      });
    }
  }

  return matches;
}

/**
 * Verifies extracted citations against real workspace files (and optional unsaved editor buffers).
 * Non-existent paths or out-of-bounds paths are rejected rather than returned as verified citations.
 */
export async function verifyCitations(params: {
  text: string;
  realRootPath: string;
  revision: string;
  knownRelativePaths?: ReadonlySet<string>;
  unsavedFiles?: Record<string, UnsavedBufferInfo>;
}): Promise<AgentCitation[]> {
  const candidates = extractRawCitations(params.text);
  const verified: AgentCitation[] = [];

  for (const candidate of candidates) {
    let resolvedRel = candidate.path;
    if (
      params.knownRelativePaths &&
      !params.knownRelativePaths.has(resolvedRel) &&
      !resolvedRel.includes("/")
    ) {
      // Allow unique basename match (e.g. "auth.ts:42" -> "src/services/auth.ts")
      const suffixMatches = [...params.knownRelativePaths].filter((p) =>
        p.endsWith(`/${resolvedRel}`),
      );
      if (suffixMatches.length === 1) {
        resolvedRel = suffixMatches[0]!;
      }
    }

    try {
      const checked = await assertInsideWorkspace(
        params.realRootPath,
        resolvedRel,
      );
      const unsaved = params.unsavedFiles?.[checked.relativePath];
      if (unsaved && unsaved.dirty) {
        if (candidate.startLine <= Math.max(1, unsaved.lineCount)) {
          verified.push({
            path: checked.relativePath,
            startLine: candidate.startLine,
            endLine: Math.min(candidate.endLine, Math.max(1, unsaved.lineCount)),
            revision: params.revision,
            sourceVersion: "editor-buffer",
            verified: true,
            bufferState: "unsaved",
          });
        }
        continue;
      }

      const content = await readFile(checked.absolutePath, "utf8");
      if (content.includes("\0")) continue;
      const lineCount = Math.max(1, content === "" ? 1 : content.split("\n").length);
      if (candidate.startLine > lineCount) continue;

      verified.push({
        path: checked.relativePath,
        startLine: candidate.startLine,
        endLine: Math.min(candidate.endLine, lineCount),
        revision: params.revision,
        sourceVersion: "saved",
        verified: true,
        bufferState: "saved",
      });
    } catch {
      // Drop unverifiable or out-of-bounds citations
    }
  }

  return verified;
}

const INSUFFICIENT_EVIDENCE_PATTERNS = [
  /未找到足够证据/,
  /证据不足/,
  /无法确认/,
  /没有找到相关/,
  /insufficient evidence/i,
  /not enough evidence/i,
  /could not find evidence/i,
  /no evidence in the (?:repository|codebase|workspace)/i,
];

export function detectEvidenceStatus(
  answer: string,
  citations: AgentCitation[],
  usedTools: readonly string[],
): "grounded" | "insufficient_evidence" {
  if (INSUFFICIENT_EVIDENCE_PATTERNS.some((re) => re.test(answer))) {
    return "insufficient_evidence";
  }
  if (citations.length > 0) {
    return "grounded";
  }
  if (usedTools.some((t) => t === "read" || t === "grep" || t === "get_node_details")) {
    return "grounded";
  }
  return "insufficient_evidence";
}
