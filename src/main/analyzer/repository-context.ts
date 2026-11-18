export const MAX_SOURCE_CHARACTERS = 48_000;
export const MAX_SOURCE_FILES = 12;
export const MAX_SOURCE_FILE_BYTES = 512_000;
export const MAX_REFERENCE_FILES = 28;
const MAX_LISTED_FILES = 24;
const MAX_TREE_CHARACTERS = 40_000;
const MAX_README_CHARACTERS = 8_500;

export type RepositoryPathType = "blob" | "tree";

export interface LocalBlobMeta {
  size: number;
  mtimeMs?: number;
}

export interface LocalRepoData {
  fileTree: string;
  readme: string;
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  sourceBlobs: ReadonlyMap<string, LocalBlobMeta>;
  treeTruncated?: boolean;
}

const EXCLUDED_NOISE =
  /(^|\/)(?:\.git|\.codecosmic|node_modules|vendor|__pycache__|\.venv|venv|\.cache|\.tmp|\.vscode|\.idea|testdata|fixtures?|__mocks__|mocks?|e2e|cypress|coverage|\.next|\.turbo|\.nuxt|\.svelte-kit)(\/|$)|(?:\.test(?:-d)?|\.spec|\.generated|\.min|\.stories|\.designer)\.|(?:_pb2(?:_grpc)?\.py|\.pb(?:\.gw)?\.go|\.g\.cs)$|\.(?:pyc|pyo|pyd|so|dll|dylib|exe|class|o|obj|pdb|png|jpe?g|gif|ico|svg|ttf|woff2?|webp|map|lock)$/i;

const COMPILED_OUT_DIRS = /(^|\/)(?:out\/renderer\/assets|dist\/assets|target\/(?:debug|release)|build\/(?:Debug|Release))(\/|$)/;

const BARREL = /(?:^|\/)(?:index|mod|__init__)\.[^/]+$/i;
const SOURCE =
  /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|swift|cs|fs|vb|cpp|cc|cxx|c|h|hpp|hh|rb|php|ex|exs|scala|clj|cljs|vue|svelte|astro|dart|lua|r|zig|nim|sql|prisma|proto|graphql|gql|sh|bash|zsh|ps1|html|css|scss|less|ya?ml|toml)$/i;
const MANIFEST =
  /(?:^|\/)(?:package\.json|tsconfig(?:\.[^/]+)?\.json|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|setup\.py|build\.gradle(?:\.kts)?|pom\.xml|mix\.exs|composer\.json|Gemfile|CMakeLists\.txt|Makefile|Dockerfile)$/i;
const SENSITIVE =
  /(?:^|\/)(?:.*(?:secrets?|credentials?|passwords?|private[_-]?key).*|\.env.*|.*\.(?:pem|key|p12|pfx))$/i;

export function isManifestPath(filePath: string): boolean {
  return MANIFEST.test(filePath);
}

export function isCompiledOutputNoise(filePath: string): boolean {
  return COMPILED_OUT_DIRS.test(filePath);
}

export function isArchitectureSource(filePath: string): boolean {
  return (
    !EXCLUDED_NOISE.test(filePath) &&
    !COMPILED_OUT_DIRS.test(filePath) &&
    !SENSITIVE.test(filePath) &&
    (SOURCE.test(filePath) || MANIFEST.test(filePath))
  );
}

function score(filePath: string): number {
  const name = filePath.split("/").at(-1) ?? filePath;
  let value = 20 - filePath.split("/").length;
  if (MANIFEST.test(filePath)) value += pathIsRoot(filePath) ? 45 : 5;
  if (/^(?:main|apps?|server|applications?|Program|cli|index)\./i.test(name)) value += 26;
  if (/^(?:route|\+server|\+page\.server)\.[cm]?[jt]sx?$/i.test(name)) value += 32;
  if (/page-client\.[cm]?[jt]sx?$/i.test(name)) value += 22;
  if (/^page\.[jt]sx$/i.test(name)) value += 16;
  if (/^use[A-Z].*\.[cm]?[jt]sx?$/.test(name)) value += 20;
  if (/^(?:index|lib|mod)\./i.test(name)) value += filePath.split("/").length <= 3 ? 22 : 2;
  if (/(?:controller|manager|routes|query|ingest|search|auth|parser|context|session|templating)/i.test(name))
    value += 10;
  if (
    /(?:webhook|router|routes|routing|handler|controller|tasks|worker|review_service|rag_service|llm_service|embedding_service|pipeline|engine|manager|repository|storage|database|client|service)/i.test(
      name,
    )
  )
    value += 22;
  if (/(?:pipeline|engine|orchestrat|review|retriev|embedding|inference|llm|rag|query|ingest|analyzer|agent)/i.test(name))
    value += 18;
  if (/(?:config|types|constants|utils|helpers|schema|models)/i.test(name)) value -= 6;
  if (/(?:analytics|telemetry|instrumentation|logger|logging)/i.test(name)) value -= 25;
  if (/(?:^|\/)(?:healthz?|readyz?|livez?)(?:\/|\.)/i.test(filePath)) value -= 30;
  if (/(?:^|\/)(?:tests?|__tests__|scripts?)\//i.test(filePath)) value -= 20;
  if (/^(?:testclient|conftest)\./i.test(name)) value -= 35;
  if (/(?:activity|service)\.(?:kt|java)$/i.test(name)) value += 18;
  if (/^I[A-Z].*\.(?:java|kt|cs)$/.test(name) || /\.d\.ts$/.test(name)) value -= 20;
  return value;
}

function pathIsRoot(filePath: string): boolean {
  return !filePath.includes("/");
}

type SourceCandidate = {
  path: string;
  directory: string;
  area: string;
  score: number;
  base: number;
  manifest: boolean;
};

function ranksAhead(
  a: SourceCandidate,
  aPriority: number,
  b: SourceCandidate,
  bPriority: number,
): boolean {
  if (aPriority !== bPriority) return aPriority > bPriority;
  const order = a.path.localeCompare(b.path);
  if (order !== 0) return order < 0;
  return a.score > b.score;
}

export function rankSourcePaths(
  data: Pick<LocalRepoData, "pathTypes" | "sourceBlobs">,
  limit: number,
): string[] {
  const candidates: SourceCandidate[] = [];
  for (const [filePath, type] of data.pathTypes) {
    const size = data.sourceBlobs.get(filePath)?.size;
    if (
      type !== "blob" ||
      !isArchitectureSource(filePath) ||
      (size !== undefined && size > MAX_SOURCE_FILE_BYTES)
    ) {
      continue;
    }
    const value = score(filePath);
    const directory = filePath.includes("/")
      ? filePath.slice(0, filePath.lastIndexOf("/"))
      : "";
    candidates.push({
      path: filePath,
      directory,
      area: directory.split("/").slice(0, 2).join("/"),
      score: value,
      base:
        value -
        (size !== undefined && size < 250 ? 15 : 0) -
        (size !== undefined && size < 2000 && BARREL.test(filePath) ? 18 : 0) +
        Math.min(10, Math.log2(1 + (size ?? 0) / 1000)),
      manifest: MANIFEST.test(filePath),
    });
  }

  const selected: string[] = [];
  const directories = new Map<string, number>();
  const areas = new Map<string, number>();
  const priorities = candidates.map((candidate) => candidate.base);
  const byGroup = new Map<string, number[]>();
  candidates.forEach((candidate, index) => {
    for (const key of [`d:${candidate.directory}`, `a:${candidate.area}`]) {
      const members = byGroup.get(key);
      if (members) members.push(index);
      else byGroup.set(key, [index]);
    }
  });

  const taken = new Uint8Array(candidates.length);
  let manifests = 0;
  while (selected.length < limit) {
    let best = -1;
    for (let index = 0; index < candidates.length; index++) {
      if (taken[index] || (candidates[index]!.manifest && manifests >= 2)) {
        continue;
      }
      if (
        best === -1 ||
        ranksAhead(
          candidates[index]!,
          priorities[index]!,
          candidates[best]!,
          priorities[best]!,
        )
      ) {
        best = index;
      }
    }
    if (best === -1) break;
    const picked = candidates[best]!;
    taken[best] = 1;
    selected.push(picked.path);
    directories.set(picked.directory, (directories.get(picked.directory) ?? 0) + 1);
    areas.set(picked.area, (areas.get(picked.area) ?? 0) + 1);
    if (picked.manifest) manifests++;
    for (const key of [`d:${picked.directory}`, `a:${picked.area}`]) {
      for (const index of byGroup.get(key) ?? []) {
        const candidate = candidates[index]!;
        priorities[index] =
          candidate.base -
          6 * (directories.get(candidate.directory) ?? 0) -
          4 * (areas.get(candidate.area) ?? 0);
      }
    }
  }
  return selected;
}

export function prepareRepositoryContext(data: LocalRepoData) {
  const ranked = rankSourcePaths(
    data,
    MAX_SOURCE_FILES + MAX_REFERENCE_FILES + MAX_LISTED_FILES,
  );
  const selectedPaths = ranked.slice(0, MAX_SOURCE_FILES);
  const referencePaths = ranked.slice(
    MAX_SOURCE_FILES,
    MAX_SOURCE_FILES + MAX_REFERENCE_FILES,
  );
  const listedPaths = ranked.slice(MAX_SOURCE_FILES + MAX_REFERENCE_FILES);
  const allPaths = data.fileTree.split("\n").filter(Boolean);
  const directoryPaths = allPaths.filter(
    (p) => data.pathTypes.get(p) === "tree" && !EXCLUDED_NOISE.test(p) && !COMPILED_OUT_DIRS.test(p),
  );
  const runtimePaths = allPaths.filter(isArchitectureSource);
  const contextPaths = runtimePaths.length > 40 ? runtimePaths : allPaths;

  // Ensure every non-excluded directory + ranked core files enter the tree before filling remaining files.
  const ordered = [
    ...new Set([
      ...directoryPaths,
      ...ranked,
      ...runtimePaths,
      ...contextPaths,
    ]),
  ];

  const paths: string[] = [];
  let characters = 0;
  for (const filePath of ordered) {
    if (characters + filePath.length + 1 > MAX_TREE_CHARACTERS) continue;
    paths.push(filePath);
    characters += filePath.length + 1;
  }

  return {
    selectedPaths,
    referencePaths,
    listedPaths,
    fileTree: paths.sort().join("\n"),
    readme:
      data.readme.length > MAX_README_CHARACTERS
        ? `${data.readme.slice(0, MAX_README_CHARACTERS)}\n[README excerpt ends here.]`
        : data.readme,
    treeTruncated: Boolean(data.treeTruncated) || paths.length < allPaths.length,
  };
}
