import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentStreamEvent } from "../src/shared/agent.ts";
import { IPC_CHANNELS } from "../src/shared/ipc.ts";
import { AgentServiceError } from "../src/main/agent/agent-service.ts";
import { CodeCosmicBackend } from "../src/main/backend.ts";
import {
  type IpcMainLike,
  registerIpcHandlers,
} from "../src/main/ipc/handlers.ts";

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

async function createTestRuntime() {
  const faux = fauxProvider({
    provider: "faux-test",
    models: [{ id: "faux-codecosmic-1", name: "Faux CodeCosmic" }],
  });
  const dataDir = await makeTempDir("cc-data-");
  const runtime = await ModelRuntime.create({
    authPath: path.join(dataDir, "auth.json"),
    modelsPath: path.join(dataDir, "models.json"),
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux-test", "test-key");
  return { faux, runtime, dataDir, model: faux.getModel() };
}

describe("CodeCosmicAgentService powered by Pi", () => {
  it("runs multi-turn read-only tools, verifies citations, and validates graph actions (AT-07, AT-08, AT-09)", async () => {
    const { faux, runtime, dataDir, model } = await createTestRuntime();
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      defaultModel: model,
      inMemorySessions: true,
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      const snapshot = await backend.analyzer.analyzeWorkspace({
        workspaceId: info.workspaceId,
        useLlm: false,
      });

      const authNode = snapshot.nodes.find((n) => n.path === "src/services/auth.ts")!;
      const userNode = snapshot.nodes.find((n) => n.path === "src/services/user.ts")!;
      const validEdge = snapshot.edges.find(
        (e) => e.source === authNode.id && e.target === userNode.id,
      )!;

      backend.agent.setContext({
        workspaceId: info.workspaceId,
        graphRevision: snapshot.revision,
        selectedNodeId: authNode.id,
        activeFilePath: "src/services/auth.ts",
      });

      // Script Pi's multi-turn tool calls:
      // Turn 1: inspect selected node & read auth.ts
      // Turn 2: call highlight_graph with valid + invalid IDs
      // Turn 3: final grounded answer citing real lines + a hallucinated file
      faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("get_node_details", { nodeId: authNode.id }),
          fauxToolCall("read", { path: "src/services/auth.ts", offset: 1, limit: 30 }),
        ]),
        fauxAssistantMessage([
          fauxToolCall("highlight_graph", {
            focusNodeId: authNode.id,
            highlightNodeIds: [authNode.id, userNode.id, "nonexistent_node"],
            highlightEdgeIds: [validEdge.id, "nonexistent_edge"],
          }),
        ]),
        fauxAssistantMessage([
          fauxText(
            "登录逻辑由 `src/services/auth.ts:8-19` 中的 `loginWithEmail` 实现，它调用 `src/services/user.ts:3-5` 的 `findUserByEmail` 验证用户密码。（幻觉测试：`src/fake/does_not_exist.ts:99`）",
          ),
        ]),
      ]);

      const streamEvents: AgentStreamEvent[] = [];
      const response = await backend.agent.ask(
        {
          workspaceId: info.workspaceId,
          prompt: "这个模块如何实现？",
        },
        (evt) => streamEvents.push(evt),
      );

      expect(response.usedTools).toEqual(
        expect.arrayContaining(["get_node_details", "read", "highlight_graph"]),
      );
      expect(response.evidenceStatus).toBe("grounded");

      // Valid citations verified; hallucinated path dropped
      expect(response.citations.map((c) => c.path)).toEqual([
        "src/services/auth.ts",
        "src/services/user.ts",
      ]);
      expect(response.citations[0]).toMatchObject({
        path: "src/services/auth.ts",
        startLine: 8,
        endLine: 19,
        sourceVersion: "saved",
        verified: true,
      });

      // Only valid node & edge IDs kept in actions (AT-09)
      expect(response.actions).toEqual([
        { type: "focusNode", nodeId: authNode.id },
        { type: "highlightNodes", nodeIds: [authNode.id, userNode.id] },
        { type: "highlightEdges", edgeIds: [validEdge.id] },
      ]);

      expect(streamEvents.some((e) => e.type === "text_delta")).toBe(true);
      expect(streamEvents.some((e) => e.type === "complete")).toBe(true);
    } finally {
      backend.dispose();
    }
  });

  it("loads the built-in business-flow skill through the read-only Agent tool", async () => {
    const { faux, runtime, dataDir, model } = await createTestRuntime();
    const repoDir = await makeTempDir("cc-repo-skill-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });
    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      defaultModel: model,
      inMemorySessions: true,
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      let observedSkill = false;
      faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("use_skill", { name: "explain-business-flow" }),
        ]),
        (context) => {
          const toolResult = context.messages.find((message) => message.role === "toolResult");
          observedSkill = Boolean(
            toolResult?.role === "toolResult" &&
              !toolResult.isError &&
              JSON.stringify(toolResult.content).includes("# 先讲业务流程"),
          );
          return fauxAssistantMessage("先说明用户入口与结果，再解释源码依据。");
        },
      ]);
      const response = await backend.agent.ask({
        workspaceId: info.workspaceId,
        prompt: "这个代码审查问题在用户操作的哪一步发生？",
      });
      expect(response.usedTools).toContain("use_skill");
      expect(observedSkill).toBe(true);
    } finally {
      backend.dispose();
    }
  });

  it("blocks out-of-workspace read tool calls via Pi extension hook (AT-12)", async () => {
    const { faux, runtime, dataDir, model } = await createTestRuntime();
    const repoDir = await makeTempDir("cc-repo-");
    const outsideDir = await makeTempDir("cc-outside-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });
    await writeFile(path.join(outsideDir, "secret.txt"), "SHOULD_NOT_BE_READ", "utf8");

    const securityEvents: Record<string, unknown>[] = [];
    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      defaultModel: model,
      inMemorySessions: true,
      securityLogger: {
        warn: (evt) => securityEvents.push(evt),
      },
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);

      let observedToolError = false;
      faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("read", { path: "../outside/secret.txt" }),
        ]),
        (context) => {
          const toolResult = context.messages.find((m) => m.role === "toolResult");
          if (toolResult && toolResult.role === "toolResult") {
            observedToolError = toolResult.isError;
          }
          return fauxAssistantMessage("拒绝越界读取，未找到足够证据。");
        },
      ]);

      const response = await backend.agent.ask({
        workspaceId: info.workspaceId,
        prompt: "Read ../outside/secret.txt",
      });

      expect(observedToolError).toBe(true);
      expect(securityEvents.length).toBeGreaterThanOrEqual(1);
      expect(response.evidenceStatus).toBe("insufficient_evidence");
    } finally {
      backend.dispose();
    }
  });

  it("forwards explicitly attached editor content and rejects paths outside the workspace", async () => {
    const { faux, runtime, dataDir, model } = await createTestRuntime();
    const repoDir = await makeTempDir("cc-repo-attachment-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });
    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      defaultModel: model,
      inMemorySessions: true,
    });
    try {
      const info = await backend.workspace.openWorkspace(repoDir);
      let observedPrompt = "";
      faux.setResponses([
        (context) => {
          observedPrompt = JSON.stringify(context);
          return fauxAssistantMessage("已根据附加的未保存选区回答。");
        },
      ]);
      const snippet = {
        id: "src/services/auth.ts:1-2",
        path: "src/services/auth.ts",
        content: "// current editor selection\nconst unsavedDraft = true;",
        language: "typescript",
        startLine: 1,
        endLine: 2,
        wholeFile: false,
        bufferState: "unsaved" as const,
      };
      await backend.agent.ask({
        workspaceId: info.workspaceId,
        prompt: "解释这段代码",
        context: { workspaceId: info.workspaceId, codeSnippets: [snippet] },
      });
      expect(observedPrompt).toContain("current editor selection");
      expect(observedPrompt).toContain("src/services/auth.ts:1-2 (selection; unsaved)");
      await expect(
        backend.agent.ask({
          workspaceId: info.workspaceId,
          prompt: "读取外部内容",
          context: {
            workspaceId: info.workspaceId,
            codeSnippets: [{ ...snippet, path: "../outside.ts" }],
          },
        }),
      ).rejects.toThrow();
    } finally {
      backend.dispose();
    }
  });

  it("reports insufficient evidence and marks unsaved editor buffer citations (AT-10, PRD 6.5)", async () => {
    const { faux, runtime, dataDir, model } = await createTestRuntime();
    const repoDir = await makeTempDir("cc-repo-");
    await cp(SAMPLE_REPO, repoDir, { recursive: true });

    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      defaultModel: model,
      inMemorySessions: true,
    });

    try {
      const info = await backend.workspace.openWorkspace(repoDir);

      // AT-10: nonexistent feature
      faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("grep", { pattern: "paymentWebhook" }),
        ]),
        fauxAssistantMessage("在当前仓库中搜索 `paymentWebhook` 后，未找到足够证据支持该功能存在。"),
      ]);

      const missingRes = await backend.agent.ask({
        workspaceId: info.workspaceId,
        prompt: "支付回调如何实现？",
      });
      expect(missingRes.evidenceStatus).toBe("insufficient_evidence");
      expect(missingRes.citations).toEqual([]);

      // Unsaved buffer citation tagging
      backend.agent.setContext({
        workspaceId: info.workspaceId,
        unsavedFiles: {
          "src/services/auth.ts": {
            path: "src/services/auth.ts",
            lineCount: 40,
            dirty: true,
          },
        },
      });
      faux.setResponses([
        fauxAssistantMessage("参考 `src/services/auth.ts:25-30` 中的新实现。"),
      ]);
      const unsavedRes = await backend.agent.ask({
        workspaceId: info.workspaceId,
        prompt: "看下刚修改的 auth.ts",
      });
      expect(unsavedRes.citations[0]).toMatchObject({
        path: "src/services/auth.ts",
        startLine: 25,
        endLine: 30,
        sourceVersion: "editor-buffer",
        bufferState: "unsaved",
      });
    } finally {
      backend.dispose();
    }
  });

  it("surfaces API/provider failures cleanly and wires IPC handlers (AT-11, AT-13)", async () => {
    const { faux, runtime, dataDir, model } = await createTestRuntime();
    const repoA = await makeTempDir("cc-repo-a-");
    const repoB = await makeTempDir("cc-repo-b-");
    await cp(SAMPLE_REPO, repoA, { recursive: true });
    await cp(SAMPLE_REPO, repoB, { recursive: true });

    const backend = new CodeCosmicBackend({
      dataDir,
      modelRuntime: runtime,
      defaultModel: model,
      inMemorySessions: true,
    });

    const handlers = new Map<string, (evt: unknown, payload: unknown) => unknown>();
    const ipcMock: IpcMainLike = {
      handle: (ch, fn) => {
        handlers.set(ch, fn);
      },
      removeHandler: (ch) => {
        handlers.delete(ch);
      },
    };
    const emitted: Array<{ channel: string; payload: unknown }> = [];
    const unregister = registerIpcHandlers(ipcMock, backend, (channel, payload) => {
      emitted.push({ channel, payload });
    });

    try {
      const wsA = (await handlers.get(IPC_CHANNELS.WORKSPACE_OPEN)!(null, {
        rootPath: repoA,
      })) as { workspaceId: string };
      const wsB = (await handlers.get(IPC_CHANNELS.WORKSPACE_OPEN)!(null, {
        rootPath: repoB,
      })) as { workspaceId: string };

      expect(wsA.workspaceId).not.toBe(wsB.workspaceId);

      // Provider error (AT-11)
      faux.setResponses([
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "Simulated upstream timeout",
        }),
      ]);

      await expect(
        handlers.get(IPC_CHANNELS.AGENT_ASK)!(null, {
          workspaceId: wsA.workspaceId,
          prompt: "Explain",
        }),
      ).rejects.toThrow(AgentServiceError);

      expect(
        emitted.some(
          (e) =>
            e.channel === IPC_CHANNELS.AGENT_STREAM_EVENT &&
            (e.payload as AgentStreamEvent).type === "error",
        ),
      ).toBe(true);

      // Workspace B has its own isolated session
      faux.setResponses([fauxAssistantMessage("Workspace B response.")]);
      const resB = (await handlers.get(IPC_CHANNELS.AGENT_ASK)!(null, {
        workspaceId: wsB.workspaceId,
        prompt: "Hello B",
      })) as { answer: string; workspaceId: string };
      expect(resB.workspaceId).toBe(wsB.workspaceId);
      expect(resB.answer).toContain("Workspace B response");
    } finally {
      unregister();
      backend.dispose();
    }
  });
});
