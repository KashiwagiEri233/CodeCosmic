import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodeCosmicBackend } from "../src/main/backend.ts";
import { registerIpcHandlers } from "../src/main/ipc/handlers.ts";
import { layoutSnapshot, NODE_HEIGHT, NODE_WIDTH } from "../src/renderer/src/components/architecture/layout.ts";
import { extractNodeIdFromSvgElement, parseEdgeEndpoints } from "../src/renderer/src/components/architecture/MermaidDiagram.tsx";
import { stageLabel } from "../src/renderer/src/components/architecture/stages.ts";
import { toFriendlyError } from "../src/renderer/src/lib/errors.ts";
import { AppError } from "../src/renderer/src/lib/api.ts";
import { getTheme, setTheme, THEME_OPTIONS } from "../src/renderer/src/lib/theme.ts";
import { ARCHITECTURE_TAB, isDirty, useApp } from "../src/renderer/src/store/app.ts";
import { APP_CHANNELS, DEFAULT_THEME_ID, isThemeId, THEME_CHROME } from "../src/shared/app.ts";
import { IPC_CHANNELS } from "../src/shared/ipc.ts";

async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await listFilesRecursive(full)));
    } else if (/\.(tsx?|html)$/.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("CodeCosmic Frontend Store, Graph Layout & User-Facing Copy", () => {
  let backend: CodeCosmicBackend;
  let unregister: () => void;

  beforeEach(() => {
    const handlers = new Map<string, (event: unknown, payload: any) => unknown>();
    const listeners = new Map<string, Set<(payload: unknown) => void>>();

    const emitEvent = (channel: string, payload: unknown) => {
      for (const fn of listeners.get(channel) ?? []) fn(payload);
    };

    backend = new CodeCosmicBackend({
      dataDir: path.join(os.tmpdir(), `codecosmic-fe-test-${Date.now()}-${Math.random().toString(36).slice(2)}`),
      inMemorySessions: true,
    });

    unregister = registerIpcHandlers(
      {
        handle: (channel, listener) => {
          handlers.set(channel, listener);
        },
        removeHandler: (channel) => {
          handlers.delete(channel);
        },
      },
      backend,
      emitEvent,
    );

    handlers.set(APP_CHANNELS.GET_SETTINGS, () => ({
      provider: null,
      modelId: null,
      hasApiKey: false,
      smartArchitecture: false,
    }));

    (globalThis as any).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      codecosmic: {
        platform: process.platform,
        async invoke(channel: string, payload?: unknown) {
          const fn = handlers.get(channel);
          if (!fn) {
            return { ok: false, error: { name: "Error", message: `Unhandled: ${channel}` } };
          }
          try {
            const data = await fn({}, payload ?? {});
            return { ok: true, data };
          } catch (error) {
            return {
              ok: false,
              error: {
                name: error instanceof Error ? error.name : "Error",
                code: (error as { code?: string })?.code,
                message: error instanceof Error ? error.message : String(error),
              },
            };
          }
        },
        on(channel: string, listener: (payload: unknown) => void) {
          const set = listeners.get(channel) ?? new Set();
          set.add(listener);
          listeners.set(channel, set);
          return () => set.delete(listener);
        },
      },
    };
  });

  afterEach(() => {
    unregister?.();
    backend?.dispose();
  });

  it("opens sample repository, builds 2D architecture layout, opens source, and tracks dirty state", async () => {
    const sampleRepo = path.resolve(process.cwd(), "sample-repos/ecommerce-mini");
    await useApp.getState(). init();
    await useApp.getState().openWorkspace(sampleRepo);

    // Wait for async tree & analysis to settle
    for (let i = 0; i < 40; i++) {
      if (useApp.getState().snapshot && useApp.getState().allFiles.length > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const state = useApp.getState();
    expect(state.workspace?.name).toBe("ecommerce-mini");
    expect(state.activeTab).toBe(ARCHITECTURE_TAB);
    expect(state.allFiles).toContain("src/services/auth.ts");
    expect(state.snapshot).not.toBeNull();

    const snapshot = state.snapshot!;
    const lrPositions = layoutSnapshot(snapshot, "LR");
    const tbPositions = layoutSnapshot(snapshot, "TB");

    for (const node of snapshot.nodes) {
      expect(Number.isFinite(lrPositions[node.id]?.x)).toBe(true);
      expect(Number.isFinite(lrPositions[node.id]?.y)).toBe(true);
      expect(Number.isFinite(tbPositions[node.id]?.x)).toBe(true);
      expect(Number.isFinite(tbPositions[node.id]?.y)).toBe(true);
    }
    expect(NODE_WIDTH).toBeGreaterThan(100);
    expect(NODE_HEIGHT).toBeGreaterThan(40);

    // Select a node and open a file with line range
    const targetNode = snapshot.nodes[0]!;
    useApp.getState().selectNode(targetNode.id);
    expect(useApp.getState().selectedNodeId).toBe(targetNode.id);

    await useApp.getState().openFile("src/services/auth.ts", { startLine: 5, endLine: 12 });
    const afterOpen = useApp.getState();
    expect(afterOpen.activeTab).toBe("src/services/auth.ts");
    expect(afterOpen.reveal?.startLine).toBe(5);
    expect(afterOpen.files["src/services/auth.ts"]?.content).toContain("login");
    expect(isDirty(afterOpen.files["src/services/auth.ts"])).toBe(false);

    // Edit in memory -> dirty state becomes true
    const original = afterOpen.files["src/services/auth.ts"]!.content;
    useApp.getState().updateContent("src/services/auth.ts", `${original}\n// note\n`);
    expect(isDirty(useApp.getState().files["src/services/auth.ts"])).toBe(true);

    // Restore content
    useApp.getState().updateContent("src/services/auth.ts", original);
    expect(isDirty(useApp.getState().files["src/services/auth.ts"])).toBe(false);
  });

  it("keeps all UI text user-facing and free of internal technical terms or 'prompt'", async () => {
    const rendererDir = path.resolve(process.cwd(), "src/renderer");
    const files = await listFilesRecursive(rendererDir);
    expect(files.length).toBeGreaterThan(15);

    const forbiddenUiPatterns = [
      /prompt/i,
      /实现方案/,
      /内部技术/,
      /\bLLM\b/,
      /\bIPC\b/,
      /\bMonaco\b/,
      /\bReact\s*Flow\b/i,
      /\bGitDiagram\b/i,
      /\bAST\b/,
    ];

    for (const file of files) {
      const raw = await readFile(file, "utf8");
      // Extract Chinese UI strings and JSX text / attribute literals
      const cjkLiterals =
        raw.match(
          /["'`][^"'`\r\n]*[\u4e00-\u9fa5]+[^"'`\r\n]*["'`]|>[^<>{}\r\n]*[\u4e00-\u9fa5]+[^<>{}\r\n]*</g,
        ) ?? [];
      for (const literal of cjkLiterals) {
        for (const pattern of forbiddenUiPatterns) {
          expect(
            pattern.test(literal),
            `Forbidden internal term ${pattern} found in UI string ${literal} (${path.relative(process.cwd(), file)})`,
          ).toBe(false);
        }
      }
    }

    // Verify error translator never leaks raw internal English messages
    const friendly = toFriendlyError(
      new AppError("No LLM model or credentials configured for CodeCosmic Agent.", "NO_MODEL_CONFIGURED"),
    );
    expect(friendly.title).toContain("尚未配置 AI 模型");
    expect(friendly.detail ?? "").not.toMatch(/LLM|Prompt/i);
    expect(stageLabel("scanning")).toBe("正在读取项目文件");
  });

  it("extracts node ids and edge endpoints from Mermaid v12 ELK SVG element attributes", () => {
    const validIds = new Set(["external_user", "src_api_routes", "src_api"]);
    const makeEl = (attrs: Record<string, string>, classes: string[] = []) => ({
      getAttribute: (name: string) => attrs[name] ?? null,
      classList: classes as unknown as DOMTokenList,
    });

    expect(
      extractNodeIdFromSvgElement(
        makeEl({ id: "cc-diagram-1-flowchart-node_src_api_routes-0" }),
        validIds,
      ),
    ).toBe("src_api_routes");
    expect(
      extractNodeIdFromSvgElement(
        makeEl({ id: "cc-diagram-1-flowchart-node_src_api-1", "data-id": "node_src_api" }),
        validIds,
      ),
    ).toBe("src_api");

    expect(
      parseEdgeEndpoints(
        makeEl({
          id: "cc-diagram-1-L_node_external_user_node_src_api_routes_0",
          "data-id": "L_node_external_user_node_src_api_routes_0",
        }),
        validIds,
      ),
    ).toEqual({ from: "external_user", to: "src_api_routes" });

    expect(
      parseEdgeEndpoints(
        makeEl({ id: "cc-diagram-1-L_node_external_user_node_src_api_routes_0" }),
        validIds,
      ),
    ).toEqual({ from: "external_user", to: "src_api_routes" });
  });

  it("keeps shared window chrome colors aligned with CSS theme tokens", async () => {
    const css = await readFile(path.resolve(process.cwd(), "src/renderer/src/styles/global.css"), "utf8");
    const rootBlock = css.match(/:root,[\s\S]*?\{([\s\S]*?)\r?\n\}/)?.[1] ?? "";
    const readVar = (block: string, name: string): string | undefined =>
      block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];

    const baseBgApp = readVar(rootBlock, "--bg-app");
    const baseSymbol = readVar(rootBlock, "--text-secondary");
    expect(baseBgApp).toBeTruthy();
    expect(baseSymbol).toBeTruthy();

    for (const option of THEME_OPTIONS) {
      const override = css.match(
        new RegExp(`\\/\\*[^*]*\\*\\/\\s*\\[data-theme="${option.id}"\\]\\s*\\{([\\s\\S]*?)\\r?\\n\\}`),
      )?.[1] ?? "";
      const expectedBg = readVar(override, "--bg-app") ?? baseBgApp;
      const expectedSymbol = readVar(override, "--text-secondary") ?? baseSymbol;

      expect(THEME_CHROME[option.id]).toEqual({
        bgApp: expectedBg,
        symbolColor: expectedSymbol,
        dark: option.dark,
      });
    }

    expect(isThemeId("slate")).toBe(true);
    expect(isThemeId("unknown")).toBe(false);
  });

  it("syncs theme selection to host window chrome and applies host theme fallback on init", async () => {
    const originalInvoke = (globalThis as any).window.codecosmic.invoke;
    const synced: unknown[] = [];
    (globalThis as any).window.codecosmic.invoke = async (channel: string, payload?: unknown) => {
      if (channel === APP_CHANNELS.SET_THEME) {
        synced.push(payload);
        return { ok: true, data: (payload as { theme: string }).theme };
      }
      if (channel === APP_CHANNELS.GET_SETTINGS) {
        return {
          ok: true,
          data: {
            provider: null,
            modelId: null,
            hasApiKey: false,
            smartArchitecture: false,
            theme: "night",
          },
        };
      }
      return originalInvoke(channel, payload);
    };

    try {
      await useApp.getState().loadSettings();
      expect(getTheme()).toBe("night");
      expect(synced).toContainEqual({ theme: "night" });

      setTheme("slate");
      expect(getTheme()).toBe("slate");
      expect(synced).toContainEqual({ theme: "slate" });

      useApp.getState().openSettings(true, "models");
      expect(useApp.getState().settingsOpen).toBe(true);
      expect(useApp.getState().settingsTab).toBe("models");
      useApp.getState().setSettingsTab("about");
      expect(useApp.getState().settingsTab).toBe("about");
      useApp.getState().openSettings(false);
      expect(useApp.getState().settingsOpen).toBe(false);
    } finally {
      setTheme(DEFAULT_THEME_ID);
      useApp.getState().openSettings(false, "general");
    }
  });

  it("auto-opens the onboarding wizard on first launch and persists completion cleanly", async () => {
    const originalInvoke = (globalThis as any).window.codecosmic.invoke;
    let completedOnHost = false;
    let completeCalls = 0;

    (globalThis as any).window.codecosmic.invoke = async (channel: string, payload?: unknown) => {
      if (channel === APP_CHANNELS.GET_SETTINGS) {
        return {
          ok: true,
          data: {
            provider: null,
            modelId: null,
            hasApiKey: false,
            smartArchitecture: true,
            theme: DEFAULT_THEME_ID,
            onboardingCompleted: completedOnHost,
          },
        };
      }
      if (channel === APP_CHANNELS.COMPLETE_ONBOARDING) {
        completeCalls++;
        completedOnHost = Boolean((payload as { completed?: boolean } | undefined)?.completed ?? true);
        return {
          ok: true,
          data: {
            provider: null,
            modelId: null,
            hasApiKey: false,
            smartArchitecture: true,
            theme: DEFAULT_THEME_ID,
            onboardingCompleted: completedOnHost,
          },
        };
      }
      return originalInvoke(channel, payload);
    };

    try {
      useApp.setState({
        onboardingOpen: false,
        onboardingStep: "theme",
        onboardingAutoOpened: false,
        settingsOpen: false,
      });

      await useApp.getState().loadSettings();
      expect(useApp.getState().onboardingOpen).toBe(true);
      expect(useApp.getState().onboardingStep).toBe("theme");
      expect(useApp.getState().onboardingAutoOpened).toBe(true);

      useApp.getState().setOnboardingStep("model");
      expect(useApp.getState().onboardingStep).toBe("model");

      await useApp.getState().completeOnboarding();
      expect(completeCalls).toBe(1);
      expect(completedOnHost).toBe(true);
      expect(useApp.getState().onboardingOpen).toBe(false);
      expect(useApp.getState().settings?.onboardingCompleted).toBe(true);

      // Opening from Settings closes SettingsDialog and jumps to the requested step
      useApp.getState().openSettings(true, "general");
      expect(useApp.getState().settingsOpen).toBe(true);
      useApp.getState().openOnboarding(true, "ready");
      expect(useApp.getState().settingsOpen).toBe(false);
      expect(useApp.getState().onboardingOpen).toBe(true);
      expect(useApp.getState().onboardingStep).toBe("ready");

      // Subsequent reload when completed must not auto-open onboarding
      useApp.setState({
        onboardingOpen: false,
        onboardingAutoOpened: false,
      });
      await useApp.getState().loadSettings();
      expect(useApp.getState().onboardingOpen).toBe(false);
    } finally {
      (globalThis as any).window.codecosmic.invoke = originalInvoke;
      useApp.setState({
        onboardingOpen: false,
        onboardingStep: "theme",
        onboardingAutoOpened: false,
        settingsOpen: false,
      });
    }
  });

  it("reuses saved architecture on reopen (even when stale) without auto-reanalyzing, saves to project, and preserves snapshot on failed refresh", async () => {
    const tempRepo = await mkdtemp(path.join(os.tmpdir(), "codecosmic-fe-repo-"));
    await cp(path.resolve(process.cwd(), "sample-repos/ecommerce-mini"), tempRepo, {
      recursive: true,
    });

    const originalInvoke = (globalThis as any).window.codecosmic.invoke;
    let analyzeCount = 0;
    let smartEnabled = false;
    let failForceAnalyze = false;

    (globalThis as any).window.codecosmic.invoke = async (channel: string, payload?: unknown) => {
      if (channel === APP_CHANNELS.GET_SETTINGS) {
        return {
          ok: true,
          data: {
            provider: null,
            modelId: null,
            hasApiKey: false,
            smartArchitecture: smartEnabled,
            autoSaveArchitectureToProject: false,
          },
        };
      }
      if (channel === IPC_CHANNELS.ANALYZER_ANALYZE) {
        analyzeCount++;
        const req = payload as { forceRefresh?: boolean } | undefined;
        if (failForceAnalyze && req?.forceRefresh) {
          return {
            ok: false,
            error: { name: "AnalyzerError", code: "LLM_REQUEST_FAILED", message: "Upstream offline" },
          };
        }
      }
      return originalInvoke(channel, payload);
    };

    try {
      await useApp.getState().init();
      await useApp.getState().openWorkspace(tempRepo);

      for (let i = 0; i < 40; i++) {
        if (useApp.getState().snapshot && useApp.getState().analysis.status === "done") break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(analyzeCount).toBe(1);
      expect(useApp.getState().snapshot).not.toBeNull();

      // Close workspace, modify a source file on disk so snapshot becomes stale, and reopen
      await useApp.getState().closeWorkspace();
      const authPath = path.join(tempRepo, "src/services/auth.ts");
      const authText = await readFile(authPath, "utf8");
      await writeFile(authPath, `${authText}\nexport const extra = 1;\n`, "utf8");

      await useApp.getState().openWorkspace(tempRepo);
      for (let i = 0; i < 40; i++) {
        if (useApp.getState().snapshot && useApp.getState().analysis.status === "done") break;
        await new Promise((r) => setTimeout(r, 50));
      }

      // Opening a previously analyzed project must reuse saved snapshot without triggering analyze
      expect(analyzeCount).toBe(1);
      expect(useApp.getState().snapshot).not.toBeNull();
      expect(useApp.getState().graphStale).toBe(true);
      expect(useApp.getState().analysis.status).toBe("done");

      // Explicitly save architecture analysis into the project folder
      await useApp.getState().saveArchitectureToProject();
      expect(useApp.getState().snapshot?.savedInProject).toBe(true);
      const savedFile = await readFile(path.join(tempRepo, ".codecosmic/architecture.json"), "utf8");
      expect(savedFile).toContain("\"nodes\"");

      // Failed manual smart re-analysis preserves existing saved snapshot instead of overwriting with fallback
      const prevGeneratedAt = useApp.getState().snapshot?.generatedAt;
      smartEnabled = true;
      failForceAnalyze = true;
      useApp.getState().setSettings({
        provider: "openai",
        modelId: "gpt-4o",
        hasApiKey: true,
        smartArchitecture: true,
      });
      await useApp.getState().runAnalysis({ force: true });
      expect(useApp.getState().snapshot?.generatedAt).toBe(prevGeneratedAt);
      expect(useApp.getState().analysis.status).toBe("done");
    } finally {
      (globalThis as any).window.codecosmic.invoke = originalInvoke;
      await rm(tempRepo, { recursive: true, force: true });
    }
  });
});
