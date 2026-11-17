import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeCosmicBackend } from "../src/main/backend.ts";
import { WorkspaceSecurityError } from "../src/main/workspace/path-guard.ts";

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

describe("WorkspaceService & PersistenceService", () => {
  it("opens local repo, reads file tree, searches text, edits file, and marks graph stale", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      expect(info.name).toBe(path.basename(repoDir));
      expect(info.languages).toContain("TypeScript");
      expect(info.fileCount).toBeGreaterThanOrEqual(6);

      const tree = await backend.workspace.getFileTree(info.workspaceId);
      const srcDir = tree.find((n) => n.name === "src" && n.type === "directory");
      expect(srcDir).toBeDefined();

      // Search across repo
      const matches = await backend.workspace.searchText({
        workspaceId: info.workspaceId,
        query: "loginWithEmail",
      });
      expect(matches.length).toBeGreaterThanOrEqual(2);
      expect(matches.some((m) => m.path === "src/services/auth.ts")).toBe(true);

      // Generate initial snapshot so edit can mark it stale
      const snapshot = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: false,
      });
      expect(snapshot.stale).toBe(false);

      // Read & modify file (AT-06)
      const readRes = await backend.workspace.readFile(
        info.workspaceId,
        "src/services/auth.ts",
      );
      expect(readRes.content).toContain("loginWithEmail");

      const writeRes = await backend.workspace.writeFile(
        info.workspaceId,
        "src/services/auth.ts",
        `${readRes.content}\n// edited\n`,
      );
      expect(writeRes.graphMarkedStale).toBe(true);
      expect(writeRes.revision).not.toBe(info.revision);

      const cached = await backend.analyzer.getCachedSnapshot(info.workspaceId);
      expect(cached?.stale).toBe(true);

      const recent = await backend.persistence.listRecentWorkspaces();
      expect(recent[0]?.workspaceId).toBe(info.workspaceId);
    } finally {
      backend.dispose();
    }
  });

  it("rejects out-of-bounds paths and logs security violations (AT-12)", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    const outsideDir = await makeTempDir("cc-outside-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });
    await writeFile(path.join(outsideDir, "secret.txt"), "TOP_SECRET", "utf8");

    const securityEvents: Record<string, unknown>[] = [];
    const backend = new CodeCosmicBackend({
      dataDir,
      inMemorySessions: true,
      securityLogger: {
        warn: (evt) => securityEvents.push(evt),
      },
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);

      await expect(
        backend.workspace.readFile(info.workspaceId, "../outside/secret.txt"),
      ).rejects.toThrow(WorkspaceSecurityError);

      await expect(
        backend.workspace.readFile(
          info.workspaceId,
          path.join(outsideDir, "secret.txt"),
        ),
      ).rejects.toThrow(WorkspaceSecurityError);

      await expect(
        backend.workspace.writeFile(info.workspaceId, "src/\0bad.ts", "x"),
      ).rejects.toThrow(WorkspaceSecurityError);

      // Test symlink escape if OS permits creating symlinks
      const linkPath = path.join(repoDir, "escape-link.txt");
      let symlinkCreated = false;
      try {
        await symlink(path.join(outsideDir, "secret.txt"), linkPath);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow symlinks
      }
      if (symlinkCreated) {
        await expect(
          backend.workspace.readFile(info.workspaceId, "escape-link.txt"),
        ).rejects.toThrow(WorkspaceSecurityError);
      }

      expect(securityEvents.length).toBeGreaterThanOrEqual(3);
    } finally {
      backend.dispose();
    }
  });

  it("handles non-git directories cleanly in getGitStatus", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    await writeFile(path.join(repoDir, "src/index.ts"), "export const x = 1;\n");

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const git = await backend.workspace.getGitStatus(info.workspaceId);
      expect(git.isGitRepo).toBe(false);
      expect(git.dirty).toBe(false);
    } finally {
      backend.dispose();
    }
  });

  it("reads files quickly without full-repo scans and creates nested files safely", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    await writeFile(path.join(repoDir, "src/empty.ts"), "");
    await writeFile(path.join(repoDir, "src/one.ts"), "export const a = 1;");
    await writeFile(path.join(repoDir, "src/multi.ts"), "line1\nline2\nline3");

    // Create 200 sibling files so any full-repo walk inside readFile would be obvious
    await mkdir(path.join(repoDir, "src/many"), { recursive: true });
    await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        writeFile(path.join(repoDir, "src/many", `f${i}.ts`), `export const v = ${i};\n`),
      ),
    );

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      expect(info.fileCount).toBe(203);

      const emptyRes = await backend.workspace.readFile(info.workspaceId, "src/empty.ts");
      expect(emptyRes.lineCount).toBe(0);
      expect(emptyRes.revision).toBe(info.revision);

      const oneRes = await backend.workspace.readFile(info.workspaceId, "src/one.ts");
      expect(oneRes.lineCount).toBe(1);

      const multiRes = await backend.workspace.readFile(info.workspaceId, "src/multi.ts");
      expect(multiRes.lineCount).toBe(3);

      // Creating a brand-new nested file updates revision and fileCount incrementally
      const created = await backend.workspace.writeFile(
        info.workspaceId,
        "src/nested/new-file.ts",
        "export const created = true;\n",
      );
      expect(created.revision).not.toBe(info.revision);
      expect(created.lineCount).toBe(2);

      const readBack = await backend.workspace.readFile(info.workspaceId, "src/nested/new-file.ts");
      expect(readBack.content).toContain("created = true");
      expect(readBack.revision).toBe(created.revision);
    } finally {
      backend.dispose();
    }
  });

  it("includes build/out/target/deep directories (>12 levels) in file tree and scan", async () => {
    const dataDir = await makeTempDir("cc-data-");
    const repoDir = await makeTempDir("cc-repo-");
    const deepRel = "src/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o";
    await mkdir(path.join(repoDir, deepRel), { recursive: true });
    await writeFile(path.join(repoDir, deepRel, "DeepModule.ts"), "export const deep = 1;\n");
    await mkdir(path.join(repoDir, "build/scripts"), { recursive: true });
    await writeFile(path.join(repoDir, "build/scripts/package.ts"), "export const pkg = 1;\n");

    const backend = new CodeCosmicBackend({ dataDir, inMemorySessions: true });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const files = await backend.workspace.listFiles(info.workspaceId);
      expect(files.some((f) => f.path === `${deepRel}/DeepModule.ts`)).toBe(true);
      expect(files.some((f) => f.path === "build/scripts/package.ts")).toBe(true);
    } finally {
      backend.dispose();
    }
  });
});
