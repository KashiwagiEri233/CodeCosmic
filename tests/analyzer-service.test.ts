import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
});
