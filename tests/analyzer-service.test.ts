import { cp, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import type { AnalysisProgressEvent } from "../src/shared/graph.ts";
import { AnalyzerError } from "../src/main/analyzer/analyzer-service.ts";
import { CodeCosmicBackend } from "../src/main/backend.ts";

const SAMPLE_REPO = path.resolve("sample-repos/ecommerce-mini");
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("AnalyzerService (GitDiagram pipeline + TS static analysis)", () => {
  it("builds verified static ArchitectureSnapshot offline and reuses cache (AT-03, AT-14)", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const events: AnalysisProgressEvent[] = [];

      const snapshot = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: false,
        onProgress: (e) => events.push(e),
      });

      expect(snapshot.mode).toBe("static");
      expect(snapshot.nodes.length).toBeGreaterThanOrEqual(4);
      expect(events.some((e) => e.status === "scanning")).toBe(true);
      expect(events.at(-1)?.status).toBe("complete");

      const authNode = snapshot.nodes.find((n) => n.path === "src/services/auth.ts");
      const userNode = snapshot.nodes.find((n) => n.path === "src/services/user.ts");
      const dbNode = snapshot.nodes.find((n) => n.path === "src/db/client.ts");
      const routesNode = snapshot.nodes.find((n) => n.path === "src/api/routes.ts");

      expect(authNode).toBeDefined();
      expect(userNode).toBeDefined();
      expect(dbNode).toBeDefined();
      expect(routesNode).toBeDefined();
      expect(authNode!.locations[0]).toMatchObject({
        path: "src/services/auth.ts",
        startLine: 1,
      });

      expect(
        snapshot.edges.some(
          (e) =>
            e.source === authNode!.id &&
            e.target === userNode!.id &&
            e.confidence === "static",
        ),
      ).toBe(true);
      expect(
        snapshot.edges.some(
          (e) =>
            e.source === userNode!.id &&
            e.target === dbNode!.id &&
            e.confidence === "static",
        ),
      ).toBe(true);

      // Second analysis reuses persisted cache
      const cachedEvents: AnalysisProgressEvent[] = [];
      const cached = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: false,
        onProgress: (e) => cachedEvents.push(e),
      });
      expect(cached.stats?.cacheHit).toBe(true);
      expect(cachedEvents.some((e) => e.status === "cached")).toBe(true);
    } finally {
      backend.dispose();
    }
  });

  it("executes GitDiagram repair loop and enforces applyEdgeEvidence", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    let callCount = 0;
    const backend = new CodeCosmicBackend({
      dataDir,
      inMemorySessions: true,
      llmComplete: async () => {
        callCount++;
        if (callCount === 1) {
          // First attempt returns an unknown edge target ("nonexistent") to trigger repair
          return JSON.stringify({
            explanation: "API routes call auth service which queries user service and DB.",
            graph: {
              groups: [{ id: "backend", label: "Backend" }],
              nodes: [
                {
                  id: "routes",
                  label: "API Routes",
                  groupId: "backend",
                  path: "src/api/routes.ts",
                  shape: "box",
                },
                {
                  id: "auth",
                  label: "Auth Service",
                  groupId: "backend",
                  path: "src/services/auth.ts",
                  shape: "box",
                },
              ],
              edges: [
                {
                  from: "routes",
                  to: "nonexistent",
                  label: "calls",
                  style: "solid",
                  evidencePath: "src/api/routes.ts",
                },
              ],
            },
          });
        }

        // Repair attempt fixes target and also includes an edge with hallucinated evidencePath
        return JSON.stringify({
          groups: [{ id: "backend", label: "Backend", description: null }],
          nodes: [
            {
              id: "routes",
              label: "API Routes",
              type: "router",
              description: null,
              groupId: "backend",
              path: "src/api/routes.ts",
              shape: "box",
            },
            {
              id: "auth",
              label: "Auth Service",
              type: "service",
              description: null,
              groupId: "backend",
              path: "src/services/auth.ts",
              shape: "box",
            },
            {
              id: "db",
              label: "User DB",
              type: "database",
              description: null,
              groupId: "backend",
              path: "src/db/client.ts",
              shape: "database",
            },
          ],
          edges: [
            {
              from: "routes",
              to: "auth",
              label: "authenticates",
              description: null,
              style: "solid",
              evidencePath: "src/api/routes.ts",
            },
            {
              from: "auth",
              to: "db",
              label: "persists",
              description: null,
              style: "dashed",
              // Hallucinated non-existent evidence path; should be stripped
              evidencePath: "src/fake/hallucinated.ts",
            },
          ],
        });
      },
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const events: AnalysisProgressEvent[] = [];
      const snapshot = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: true,
        onProgress: (e) => events.push(e),
      });

      expect(callCount).toBe(2);
      expect(events.some((e) => e.status === "graph_retry")).toBe(true);
      expect(snapshot.mode).toBe("hybrid");

      const staticEdge = snapshot.edges.find(
        (e) => e.source === "routes" && e.target === "auth",
      );
      expect(staticEdge?.confidence).toBe("static");
      expect(staticEdge?.evidencePath).toBe("src/api/routes.ts");

      const inferredEdge = snapshot.edges.find(
        (e) => e.source === "auth" && e.target === "db",
      );
      expect(inferredEdge?.confidence).toBe("inferred");
      expect(inferredEdge?.evidencePath).toBeNull();
    } finally {
      backend.dispose();
    }
  });

  it("throws explicit AnalyzerError when useLlm is forced without credentials (AT-11)", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      await expect(
        backend.analyzer.analyzeWorkspace({
          workspaceId: info.workspaceId,
          useLlm: true,
        }),
      ).rejects.toThrow(AnalyzerError);
    } finally {
      backend.dispose();
    }
  });

  it("scans all software directories completely (>28 files, >10 dirs), compiles Mermaid, and synthesizes rich overview", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");

    await writeFile(
      path.join(repoDir, "package.json"),
      JSON.stringify({
        name: "multi-dir-suite",
        description: "Multi-module backend & CLI platform",
        dependencies: { react: "^19.0.0", express: "^5.0.0" },
      }),
    );
    await writeFile(
      path.join(repoDir, "README.md"),
      "# Multi-Dir Suite\n\nA complete platform combining API gateway, worker queues, and storage services.\n",
    );

    const dirNames = [
      "src/alpha_gateway",
      "src/beta_router",
      "src/gamma_auth",
      "src/delta_billing",
      "src/epsilon_catalog",
      "src/zeta_orders",
      "src/eta_notify",
      "src/theta_search",
      "src/iota_analytics",
      "src/kappa_queue",
      "src/worker_jobs",
      "src/zeta_storage",
      "build/codegen",
    ];

    for (const dir of dirNames) {
      await mkdir(path.join(repoDir, dir), { recursive: true });
      for (let i = 1; i <= 3; i++) {
        const importLine =
          dir === "src/alpha_gateway" && i === 1
            ? 'import { store } from "../zeta_storage/file1.ts";\nexport function runEntry() { return store(); }\n'
            : `export function fn_${i}() { return ${i}; }\nexport const store = () => ${i};\n`;
        await writeFile(path.join(repoDir, dir, `file${i}.ts`), importLine);
      }
    }

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const snapshot = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: false,
      });

      expect(snapshot.scannedDirectories).toEqual(expect.arrayContaining(dirNames));
      expect(snapshot.nodes.some((n) => n.path === "src/zeta_storage")).toBe(true);
      expect(snapshot.nodes.some((n) => n.path === "build/codegen")).toBe(true);
      expect(snapshot.compiledDiagram).toContain("flowchart TD");
      expect(snapshot.compiledDiagram).toContain("subgraph group_");
      expect(snapshot.explanation).toContain("Multi-Dir Suite");
      expect(snapshot.explanation).toContain("核心入口与依赖流向");
      expect(snapshot.explanation).toContain("扫描覆盖范围");
    } finally {
      backend.dispose();
    }
  });

  it("executes GitDiagram two-pass streaming pipeline (explanation -> graph -> compiledDiagram)", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    const faux = fauxProvider({
      provider: "faux-arch",
      models: [{ id: "faux-diagram-1", name: "Faux Diagram" }],
    });
    const runtime = await ModelRuntime.create({
      authPath: path.join(dataDir, "auth.json"),
      modelsPath: path.join(dataDir, "models.json"),
      refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    await runtime.setRuntimeApiKey("faux-arch", "test-key");

    faux.setResponses([
      fauxAssistantMessage(
        "<explanation>\n1. 产品定位：电商示例后端。\n2. 核心模块：API Routes (`src/api/routes.ts`) 与 Auth Service (`src/services/auth.ts`)。\n3. 关系：API Routes -> Auth Service: 登录校验; evidence: src/api/routes.ts\n</explanation>",
      ),
      fauxAssistantMessage(
        JSON.stringify({
          groups: [{ id: "api_layer", label: "接口与服务", description: null }],
          nodes: [
            {
              id: "routes",
              label: "API Routes",
              type: "router",
              description: "处理登录与资料接口",
              groupId: "api_layer",
              path: "src/api/routes.ts",
              shape: "hexagon",
            },
            {
              id: "auth",
              label: "Auth Service",
              type: "service",
              description: "校验凭证",
              groupId: "api_layer",
              path: "src/services/auth.ts",
              shape: "box",
            },
          ],
          edges: [
            {
              from: "routes",
              to: "auth",
              label: "登录校验",
              description: null,
              style: "solid",
              evidencePath: "src/api/routes.ts",
            },
          ],
        }),
      ),
    ]);

    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      inMemorySessions: true,
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const events: AnalysisProgressEvent[] = [];
      const snapshot = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: true,
        provider: "faux-arch",
        modelId: "faux-diagram-1",
        onProgress: (e) => events.push(e),
      });

      expect(events.some((e) => e.status === "explanation_chunk")).toBe(true);
      expect(events.some((e) => e.status === "graph_sent")).toBe(true);
      expect(snapshot.mode).toBe("hybrid");
      expect(snapshot.explanation).toContain("产品定位");
      expect(snapshot.compiledDiagram).toContain("flowchart TD");
      expect(snapshot.compiledDiagram).toContain("node_routes");
      expect(snapshot.compiledDiagram).toContain("node_auth");
    } finally {
      backend.dispose();
    }
  });

  it("reuses saved LLM snapshot across restarts, build outputs, and mtime-only changes without calling LLM", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    let firstCalls = 0;
    const sampleLlmResponse = () =>
      JSON.stringify({
        explanation: "Saved AI architecture overview.",
        graph: {
          groups: [{ id: "backend", label: "Backend" }],
          nodes: [
            {
              id: "routes",
              label: "API Routes",
              type: "router",
              description: null,
              groupId: "backend",
              path: "src/api/routes.ts",
              shape: "box",
            },
            {
              id: "auth",
              label: "Auth Service",
              type: "service",
              description: null,
              groupId: "backend",
              path: "src/services/auth.ts",
              shape: "box",
            },
          ],
          edges: [
            {
              from: "routes",
              to: "auth",
              label: "calls",
              description: null,
              style: "solid",
              evidencePath: "src/api/routes.ts",
            },
          ],
        },
      });

    const backend1 = new CodeCosmicBackend({
      dataDir,
      inMemorySessions: true,
      llmComplete: async () => {
        firstCalls++;
        return sampleLlmResponse();
      },
    });
    try {
      const info1 = await backend1.workspace.openWorkspace(repoDir);
      const snap1 = await backend1.analyzer.analyzeWorkspace({
        workspaceId: info1.workspaceId,
        useLlm: true,
      });
      expect(firstCalls).toBe(1);
      expect(snap1.mode).toBe("hybrid");
      expect(snap1.archRevision).toBeTruthy();
      expect(snap1.sourceHash).toBeTruthy();
    } finally {
      backend1.dispose();
    }

    // Mutate compiled output artifact and touch a source file timestamp without changing content
    await mkdir(path.join(repoDir, "out/renderer/assets"), { recursive: true });
    await writeFile(path.join(repoDir, "out/renderer/assets/index.js"), "console.log(1);\n");
    const futureTime = new Date(Date.now() + 60_000);
    await utimes(path.join(repoDir, "src/api/routes.ts"), futureTime, futureTime);

    let secondCalls = 0;
    const backend2 = new CodeCosmicBackend({
      dataDir,
      inMemorySessions: true,
      llmComplete: async () => {
        secondCalls++;
        throw new Error("LLM should not be called when source content is unchanged.");
      },
    });
    try {
      const info2 = await backend2.workspace.openWorkspace(repoDir);
      const cached = await backend2.analyzer.getCachedSnapshot(info2.workspaceId);
      expect(cached).not.toBeNull();
      expect(cached?.stale).toBe(false);
      expect(cached?.mode).toBe("hybrid");

      const snap2 = await backend2.analyzer.analyzeWorkspace({
        workspaceId: info2.workspaceId,
        useLlm: true,
      });
      expect(secondCalls).toBe(0);
      expect(snap2.stats?.cacheHit).toBe(true);
      expect(snap2.mode).toBe("hybrid");
    } finally {
      backend2.dispose();
    }
  });

  it("saves snapshot to project (.codecosmic/architecture.json) and reuses it across moved/cloned paths", async () => {
    const dataDir1 = await makeTempDir("cc-data1-");
    const dataDir2 = await makeTempDir("cc-data2-");
    const repoDir = await makeTempDir("cc-repo-orig-");
    const movedRepoDir = await makeTempDir("cc-repo-moved-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    let llmCalls1 = 0;
    const backend1 = new CodeCosmicBackend({
      dataDir: dataDir1,
      inMemorySessions: true,
      llmComplete: async () => {
        llmCalls1++;
        return JSON.stringify({
          explanation: "Portable saved architecture.",
          graph: {
            groups: [{ id: "core", label: "Core" }],
            nodes: [
              {
                id: "auth",
                label: "Auth Service",
                type: "service",
                description: null,
                groupId: "core",
                path: "src/services/auth.ts",
                shape: "box",
              },
            ],
            edges: [],
          },
        });
      },
    });

    let revBeforeSave = "";
    try {
      const info1 = await backend1.workspace.openWorkspace(repoDir);
      revBeforeSave = info1.revision;
      await backend1.analyzer.analyzeWorkspace({
        workspaceId: info1.workspaceId,
        useLlm: true,
      });
      expect(llmCalls1).toBe(1);

      const saved = await backend1.analyzer.saveSnapshotToProject(info1.workspaceId);
      expect(saved.savedInProject).toBe(true);
      expect(saved.savedAt).toBeTruthy();

      const projectJson = await readFile(
        path.join(repoDir, ".codecosmic/architecture.json"),
        "utf8",
      );
      expect(projectJson).toContain("Portable saved architecture.");

      // Saving .codecosmic/architecture.json must not alter workspace revision
      const infoAfter = await backend1.workspace.getWorkspaceInfo(info1.workspaceId);
      expect(infoAfter.revision).toBe(revBeforeSave);
    } finally {
      backend1.dispose();
    }

    // Clone/move repo to a completely different path with a brand new AppData directory
    await cp(repoDir, movedRepoDir, { recursive: true });

    let llmCalls2 = 0;
    const backend2 = new CodeCosmicBackend({
      dataDir: dataDir2,
      inMemorySessions: true,
      llmComplete: async () => {
        llmCalls2++;
        throw new Error("Should reuse .codecosmic/architecture.json without calling LLM");
      },
    });
    try {
      const movedInfo = await backend2.workspace.openWorkspace(movedRepoDir);
      const cached = await backend2.analyzer.getCachedSnapshot(movedInfo.workspaceId);
      expect(cached).not.toBeNull();
      expect(cached?.workspaceId).toBe(movedInfo.workspaceId);
      expect(cached?.savedInProject).toBe(true);
      expect(cached?.stale).toBe(false);
      expect(cached?.mode).toBe("hybrid");

      const analyzed = await backend2.analyzer.analyzeWorkspace({
        workspaceId: movedInfo.workspaceId,
        useLlm: true,
      });
      expect(llmCalls2).toBe(0);
      expect(analyzed.stats?.cacheHit).toBe(true);
      expect(analyzed.savedInProject).toBe(true);

      // Static fallback run also excludes .codecosmic artifacts from scannedDirectories
      const staticSnap = await backend2.analyzer.analyzeWorkspace({
        workspaceId: movedInfo.workspaceId,
        forceRefresh: true,
        useLlm: false,
      });
      expect(staticSnap.scannedDirectories?.some((d) => d.includes(".codecosmic"))).toBe(false);
      expect(staticSnap.nodes.some((n) => (n.path ?? "").includes(".codecosmic"))).toBe(false);
      expect(staticSnap.savedInProject).toBe(false);

      // Re-analyzing with saveToProject syncs .codecosmic/architecture.json automatically
      const syncedSnap = await backend2.analyzer.analyzeWorkspace({
        workspaceId: movedInfo.workspaceId,
        forceRefresh: true,
        useLlm: false,
        saveToProject: true,
      });
      expect(syncedSnap.savedInProject).toBe(true);

      // Corrupted .codecosmic/architecture.json falls back cleanly without crashing
      await writeFile(path.join(movedRepoDir, ".codecosmic/architecture.json"), "{bad json", "utf8");
      const loadedInvalid = await backend2.persistence.loadProjectSnapshot(movedRepoDir);
      expect(loadedInvalid).toBeNull();
    } finally {
      backend2.dispose();
    }
  });
});
