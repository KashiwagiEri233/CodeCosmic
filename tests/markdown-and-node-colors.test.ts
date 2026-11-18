import { describe, expect, it } from "vitest";
import { compileDiagramGraph, snapshotToDiagramGraph } from "../src/shared/diagram-compiler.ts";
import type { ArchitectureSnapshot } from "../src/shared/graph.ts";
import {
  NODE_COLOR_OPTIONS,
  applyNodeColorsToChart,
  findNodeColor,
  loadNodeColors,
  saveNodeColors,
} from "../src/renderer/src/components/architecture/node-colors.ts";
import {
  headingAnchor,
  isExternalHref,
  resolveRelativePath,
  splitMarkdownHref,
} from "../src/renderer/src/lib/markdown.ts";

const snapshot: ArchitectureSnapshot = {
  workspaceId: "ws-test",
  revision: "rev-1",
  generatedAt: "2026-01-01T00:00:00.000Z",
  mode: "static",
  nodes: [
    {
      id: "src_api",
      label: "API",
      kind: "module",
      summary: "HTTP entry",
      path: "src/api/index.ts",
      locations: [{ path: "src/api/index.ts", startLine: 1, endLine: 10 }],
    },
    {
      id: "src_db",
      label: "DB",
      kind: "database",
      path: "src/db/client.ts",
      locations: [{ path: "src/db/client.ts", startLine: 1, endLine: 20 }],
    },
  ],
  edges: [
    { id: "e1", source: "src_api", target: "src_db", relation: "imports", confidence: "static" },
  ],
};

function baseChart(): string {
  return compileDiagramGraph({ graph: snapshotToDiagramGraph(snapshot), direction: "TD" });
}

describe("architecture block colour palette", () => {
  it("offers exactly sixteen fixed colours with unique ids and hex values", () => {
    expect(NODE_COLOR_OPTIONS).toHaveLength(16);
    expect(new Set(NODE_COLOR_OPTIONS.map((option) => option.id)).size).toBe(16);
    expect(new Set(NODE_COLOR_OPTIONS.map((option) => option.label)).size).toBe(16);
    for (const option of NODE_COLOR_OPTIONS) {
      expect(option.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(option.fill).toMatch(/^#[0-9a-f]{6}$/i);
      expect(option.stroke).toMatch(/^#[0-9a-f]{6}$/i);
      expect(option.ink).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("resolves known colours and ignores unknown ones", () => {
    expect(findNodeColor("rose")?.fill).toBe("#f6dbe8");
    expect(findNodeColor("does-not-exist")).toBeNull();
    expect(findNodeColor(null)).toBeNull();
  });

  it("appends per-node colour classes to the compiled flowchart", () => {
    const chart = baseChart();
    const colored = applyNodeColorsToChart(chart, snapshot, { src_api: "rose", src_db: "mint" });

    expect(colored.startsWith(chart.trimEnd())).toBe(true);
    expect(colored).toContain("classDef ccFill_rose fill:#f6dbe8,stroke:#a63b6b");
    expect(colored).toContain("classDef ccFill_mint fill:#dcebdf,stroke:#3f7a52");
    expect(colored).toContain("class node_src_api ccFill_rose");
    expect(colored).toContain("class node_src_db ccFill_mint");
  });

  it("leaves the flowchart untouched without colours or for unknown nodes", () => {
    const chart = baseChart();
    expect(applyNodeColorsToChart(chart, snapshot, {})).toBe(chart);
    expect(applyNodeColorsToChart(chart, snapshot, { ghost_node: "rose" })).toBe(chart);
    expect(applyNodeColorsToChart(chart, snapshot, { src_api: "not-a-colour" })).toBe(chart);
  });

  it("persists colour choices per workspace and drops malformed entries", () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
      key: () => null,
      get length() {
        return store.size;
      },
    } as Storage;

    try {
      saveNodeColors("ws-test", { src_api: "rose" });
      expect(loadNodeColors("ws-test")).toEqual({ src_api: "rose" });

      store.set("codecosmic.node-colors:ws-bad", JSON.stringify({ a: "nope", b: "mint" }));
      expect(loadNodeColors("ws-bad")).toEqual({ b: "mint" });
      expect(loadNodeColors("never-written")).toEqual({});

      saveNodeColors("ws-test", {});
      expect(loadNodeColors("ws-test")).toEqual({});
    } finally {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });
});

describe("markdown preview helpers", () => {
  it("builds stable anchors from heading text", () => {
    expect(headingAnchor("Ecommerce Mini")).toBe("ecommerce-mini");
    expect(headingAnchor("## 中文 标题")).toBe("中文-标题");
    expect(headingAnchor("`code` and **bold**")).toBe("code-and-bold");
    expect(headingAnchor("   ")).toBe("section");
  });

  it("resolves relative document links inside the workspace", () => {
    expect(resolveRelativePath("docs", "guide.md")).toBe("docs/guide.md");
    expect(resolveRelativePath("docs/api", "../guide.md")).toBe("docs/guide.md");
    expect(resolveRelativePath("", "./README.md")).toBe("README.md");
    expect(resolveRelativePath("docs", "../release/../notes.md")).toBe("notes.md");
  });

  it("separates external links from document links", () => {
    expect(isExternalHref("https://example.com")).toBe(true);
    expect(isExternalHref("mailto:dev@example.com")).toBe(true);
    expect(isExternalHref("./docs/guide.md")).toBe(false);
    expect(isExternalHref("guide.md")).toBe(false);
    expect(splitMarkdownHref("docs/guide.md#usage")).toEqual({ path: "docs/guide.md", hash: "usage" });
    expect(splitMarkdownHref("README.md")).toEqual({ path: "README.md", hash: "" });
  });
});
