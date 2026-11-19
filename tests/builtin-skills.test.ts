import { describe, expect, it } from "vitest";
import {
  BUILTIN_AGENT_SKILLS,
  loadBuiltinAgentSkill,
} from "../src/main/agent/builtin-skills.ts";
import { buildCodeCosmicAgentSystemPrompt } from "../src/main/agent/system-prompt.ts";

describe("CodeCosmic built-in read-only skills", () => {
  it("loads the complete explain-business-flow resource without filesystem paths", () => {
    expect(BUILTIN_AGENT_SKILLS).toEqual([
      expect.objectContaining({
        name: "explain-business-flow",
        description: expect.stringContaining("用户操作顺序"),
      }),
    ]);
    const skill = loadBuiltinAgentSkill("explain-business-flow");
    expect(skill?.content).toContain("name: explain-business-flow");
    expect(skill?.content).toContain("# 先讲业务流程");
    expect(skill?.content).toContain("## 让用户看见现场");
    expect(skill?.content).toContain("## 让结论与证据匹配");
  });

  it("rejects unknown names instead of treating them as resource paths", () => {
    expect(loadBuiltinAgentSkill("missing-skill")).toBeNull();
    expect(loadBuiltinAgentSkill("../secret")).toBeNull();
    expect(loadBuiltinAgentSkill("")).toBeNull();
  });

  it("advertises on-demand skill loading without duplicating the full instructions", () => {
    const prompt = buildCodeCosmicAgentSystemPrompt({
      workspace: {
        workspaceId: "workspace-1",
        name: "sample",
        rootPath: "/workspace/sample",
        revision: "rev-1",
        openedAt: "2026-01-01T00:00:00.000Z",
        languages: ["TypeScript"],
        fileCount: 2,
      },
      context: { workspaceId: "workspace-1" },
      snapshot: null,
    });
    expect(prompt).toContain("`use_skill`");
    expect(prompt).toContain("explain-business-flow");
    expect(prompt).toContain("Do not load skills for unrelated requests");
    expect(prompt).not.toContain("# 先讲业务流程");
  });

  it("includes explicitly attached unsaved editor content with its source range", () => {
    const prompt = buildCodeCosmicAgentSystemPrompt({
      workspace: {
        workspaceId: "workspace-1",
        name: "sample",
        rootPath: "/workspace/sample",
        revision: "rev-1",
        openedAt: "2026-01-01T00:00:00.000Z",
        languages: ["TypeScript"],
        fileCount: 2,
      },
      context: {
        workspaceId: "workspace-1",
        codeSnippets: [
          {
            id: "src/app.ts:2-3",
            path: "src/app.ts",
            content: "const draft = true;\nexport { draft };",
            language: "typescript",
            startLine: 2,
            endLine: 3,
            wholeFile: false,
            bufferState: "unsaved",
          },
        ],
      },
      snapshot: null,
    });
    expect(prompt).toContain("## Explicitly Attached Editor Content");
    expect(prompt).toContain("src/app.ts:2-3 (selection; unsaved)");
    expect(prompt).toContain("const draft = true;");
    expect(prompt).toContain("do not silently replace them with on-disk content");
  });
});
