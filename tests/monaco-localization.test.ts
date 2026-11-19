import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "vite";

let tempDir: string | undefined;
afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

describe("Monaco Chinese context-menu localization", () => {
  it("translates the registered menu items without changing command ids or keybindings", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "codecosmic-locale-"));
    const entry = path.join(tempDir, "entry.js");
    const stub = path.join(tempDir, "monaco-editor");
    await mkdir(stub);
    await writeFile(
      entry,
      `import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions.js";
import { EditorExtensionsRegistry } from "monaco-editor/editor/browser/editorExtensions.js";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands.js";
import { KeybindingsRegistry } from "monaco-editor/platform/keybinding/common/keybindingsRegistry.js";
import { localizeEditorContextMenu, getEditorContextMenuLabels } from ${JSON.stringify(
        pathToFileURL(path.resolve("src/renderer/src/lib/monacoLocalization.ts")).href,
      )};
MenuRegistry.items = [
  { command: { id: "editor.action.revealDefinition", title: { value: "Go to Definition" } } },
  { command: { id: "editor.action.formatDocument", title: "Format Document" } },
  { command: { id: "editor.action.clipboardCopyAction", title: "Copy" } },
];
CommandsRegistry.ids = new Set(MenuRegistry.items.map((item) => item.command.id));
KeybindingsRegistry.bindings = [{ command: "editor.action.revealDefinition", keybinding: 59 }];
EditorExtensionsRegistry.actions = [{ id: "editor.action.rename", label: "Rename Symbol", alias: "Rename Symbol" }];
localizeEditorContextMenu();
globalThis.result = {
  labels: getEditorContextMenuLabels(),
  action: EditorExtensionsRegistry.actions[0],
  ids: [...CommandsRegistry.ids],
  keybinding: KeybindingsRegistry.bindings[0].keybinding,
};`,
    );
    await writeFile(
      path.join(stub, "actions.js"),
      `export const MenuId = { EditorContext: 1, EditorContextPeek: 2, EditorContextCopy: 3, CommandPalette: 4 };
export const MenuRegistry = { items: [], getMenuItems(id) { return id === 1 || id === 4 ? this.items : []; } };`,
    );
    await writeFile(
      path.join(stub, "editorExtensions.js"),
      `export const EditorExtensionsRegistry = { actions: [], getEditorActions() { return this.actions; } };`,
    );
    await writeFile(
      path.join(stub, "commands.js"),
      `export const CommandsRegistry = { ids: new Set(), getCommand(id) { return this.ids.has(id) ? { id } : null; } };`,
    );
    await writeFile(
      path.join(stub, "keybindings.js"),
      `export const KeybindingsRegistry = { bindings: [], getDefaultKeybindings() { return this.bindings; } };`,
    );
    await writeFile(
      path.join(stub, "strings.js"),
      `export const QuickCommandNLS = { quickCommandActionLabel: "Command Palette", quickCommandHelp: "" };
export const QuickOutlineNLS = { quickOutlineActionLabel: "Go to Symbol...", quickOutlineByCategoryActionLabel: "" };`,
    );
    await build({
      configFile: false,
      logLevel: "silent",
      build: {
        lib: { entry, formats: ["es"], fileName: "locale-test" },
        outDir: tempDir,
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
          external: [
            "monaco-editor/platform/actions/common/actions.js",
            "monaco-editor/editor/browser/editorExtensions.js",
            "monaco-editor/platform/commands/common/commands.js",
            "monaco-editor/platform/keybinding/common/keybindingsRegistry.js",
            "monaco-editor/editor/common/standaloneStrings.js",
          ],
          output: {
            paths: {
              "monaco-editor/platform/actions/common/actions.js": "./monaco-editor/actions.js",
              "monaco-editor/editor/browser/editorExtensions.js": "./monaco-editor/editorExtensions.js",
              "monaco-editor/platform/commands/common/commands.js": "./monaco-editor/commands.js",
              "monaco-editor/platform/keybinding/common/keybindingsRegistry.js": "./monaco-editor/keybindings.js",
              "monaco-editor/editor/common/standaloneStrings.js": "./monaco-editor/strings.js",
            },
          },
        },
      },
    });
    await import(pathToFileURL(path.join(tempDir, "locale-test.js")).href);
    const result = (globalThis as unknown as { result: {
      labels: Array<{ id: string; label: string; keybinding: string | null }>;
      action: { label: string; alias: string };
      ids: string[];
      keybinding: number;
    } }).result;
    expect(result.labels.map((item) => item.label)).toEqual(["转到定义", "格式化文档", "复制"]);
    expect(result.ids).toEqual([
      "editor.action.revealDefinition",
      "editor.action.formatDocument",
      "editor.action.clipboardCopyAction",
    ]);
    expect(result.keybinding).toBe(59);
    expect(result.labels[0]?.keybinding).toBe("已保留");
    expect(result.action).toMatchObject({ label: "重命名符号", alias: "重命名符号" });
    const localeSource = await readFile(path.resolve("src/renderer/src/lib/monacoLocalization.ts"), "utf8");
    expect(localeSource).toContain('"转到引用"');
    expect(localeSource).toContain('"更改所有匹配项"');
    expect(localeSource).toContain('"粘贴"');
    expect(localeSource).toContain('"命令面板"');
  });
});
