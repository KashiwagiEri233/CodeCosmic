import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
});
