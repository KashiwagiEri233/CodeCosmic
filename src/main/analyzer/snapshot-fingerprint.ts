import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ArchitectureSnapshot } from "../../shared/graph.ts";
import {
  isArchitectureSource,
  isCompiledOutputNoise,
  MAX_SOURCE_FILE_BYTES,
  type LocalBlobMeta,
  type RepositoryPathType,
} from "./repository-context.ts";

const MAX_CONTENT_HASH_FILES = 2500;
const MAX_CONTENT_HASH_TOTAL_BYTES = 64 * 1024 * 1024;
const HASH_READ_CONCURRENCY = 32;

function isInternalArtifact(filePath: string): boolean {
  return filePath === ".codecosmic" || filePath.startsWith(".codecosmic/");
}

function selectArchitectureBlobEntries(
  pathTypes: ReadonlyMap<string, RepositoryPathType>,
  blobs: ReadonlyMap<string, LocalBlobMeta>,
): Array<[string, LocalBlobMeta]> {
  const archEntries: Array<[string, LocalBlobMeta]> = [];
  const fallbackEntries: Array<[string, LocalBlobMeta]> = [];

  for (const [filePath, meta] of blobs) {
    if (pathTypes.get(filePath) !== "blob") continue;
    if (isInternalArtifact(filePath) || isCompiledOutputNoise(filePath)) continue;
    if (isArchitectureSource(filePath)) {
      archEntries.push([filePath, meta]);
    } else {
      fallbackEntries.push([filePath, meta]);
    }
  }

  const chosen = archEntries.length > 0 ? archEntries : fallbackEntries;
  chosen.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return chosen;
}

/**
 * Computes a metadata fingerprint solely from architecture-relevant source and manifest files
 * (ignoring gitHead, compiled outputs, and `.codecosmic/` persistence files).
 */
export function computeArchRevision(
  pathTypes: ReadonlyMap<string, RepositoryPathType>,
  blobs: ReadonlyMap<string, LocalBlobMeta>,
): string {
  const entries = selectArchitectureBlobEntries(pathTypes, blobs);
  const hash = createHash("sha256");
  for (const [filePath, meta] of entries) {
    hash.update(`|${filePath}:${meta.size}:${Math.floor(meta.mtimeMs ?? 0)}`);
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * Computes a content-based SHA-256 fingerprint of architecture source files so
 * timestamp-only changes (`git checkout`, `touch`, etc.) do not invalidate saved analyses.
 */
export async function computeSourceContentHash(
  realRootPath: string,
  pathTypes: ReadonlyMap<string, RepositoryPathType>,
  blobs: ReadonlyMap<string, LocalBlobMeta>,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const entries = selectArchitectureBlobEntries(pathTypes, blobs).filter(
    ([, meta]) => meta.size <= MAX_SOURCE_FILE_BYTES,
  );
  if (entries.length === 0 || entries.length > MAX_CONTENT_HASH_FILES) {
    return entries.length === 0 ? "empty" : undefined;
  }

  let totalBytes = 0;
  for (const [, meta] of entries) {
    totalBytes += meta.size;
    if (totalBytes > MAX_CONTENT_HASH_TOTAL_BYTES) {
      return undefined;
    }
  }

  const fileDigests = new Array<string | null>(entries.length).fill(null);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(HASH_READ_CONCURRENCY, entries.length) }, async () => {
      while (cursor < entries.length && !signal?.aborted) {
        const index = cursor++;
        const [relPath] = entries[index]!;
        try {
          const buf = await readFile(path.resolve(realRootPath, relPath));
          const digest = createHash("sha256").update(buf).digest("hex");
          fileDigests[index] = `${relPath}\0${buf.byteLength}\0${digest}`;
        } catch {
          fileDigests[index] = `${relPath}\0unreadable`;
        }
      }
    }),
  );

  if (signal?.aborted) return undefined;

  const rootHash = createHash("sha256");
  for (const part of fileDigests) {
    if (part) rootHash.update(part).update("\n");
  }
  return rootHash.digest("hex").slice(0, 16);
}

export async function evaluateSnapshotFreshness(params: {
  snapshot: ArchitectureSnapshot;
  revision: string;
  realRootPath: string;
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  blobs: ReadonlyMap<string, LocalBlobMeta>;
  signal?: AbortSignal;
}): Promise<{
  fresh: boolean;
  archRevision: string;
}> {
  const archRevision = computeArchRevision(params.pathTypes, params.blobs);

  if (params.snapshot.stale === true) {
    return { fresh: false, archRevision };
  }
  if (params.snapshot.revision === params.revision) {
    return { fresh: true, archRevision };
  }
  if (params.snapshot.archRevision && params.snapshot.archRevision === archRevision) {
    return { fresh: true, archRevision };
  }
  if (params.snapshot.sourceHash) {
    const currentHash = await computeSourceContentHash(
      params.realRootPath,
      params.pathTypes,
      params.blobs,
      params.signal,
    );
    if (currentHash && currentHash === params.snapshot.sourceHash) {
      return { fresh: true, archRevision };
    }
  }
  return { fresh: false, archRevision };
}
