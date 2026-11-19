import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions.js";
import { EditorExtensionsRegistry } from "monaco-editor/editor/browser/editorExtensions.js";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands.js";
import { KeybindingsRegistry } from "monaco-editor/platform/keybinding/common/keybindingsRegistry.js";
import {
  QuickCommandNLS,
  QuickOutlineNLS,
} from "monaco-editor/editor/common/standaloneStrings.js";

/** Menu/action id -> display text. Command handlers and shortcuts stay unchanged. */
export const EDITOR_ACTION_LABELS_ZH_CN: Readonly<Record<string, string>> = {
  "editor.action.revealDefinition": "转到定义",
  "editor.action.revealDefinitionAside": "转到侧边定义",
  "editor.action.goToReferences": "转到引用",
  "editor.action.goToTypeDefinition": "转到类型定义",
  "editor.action.goToImplementation": "转到实现",
  "editor.action.goToSymbol": "转到符号…",
  "editor.action.quickCommand": "命令面板",
  "editor.action.peekDefinition": "查看定义",
  "editor.action.peekTypeDefinition": "查看类型定义",
  "editor.action.peekImplementation": "查看实现",
  "editor.action.referenceSearch.trigger": "查看引用",
  "editor.action.rename": "重命名符号",
  "editor.action.changeAll": "更改所有匹配项",
  "editor.action.formatDocument": "格式化文档",
  "editor.action.formatSelection": "格式化选定内容",
  "editor.action.clipboardCutAction": "剪切",
  "editor.action.clipboardCopyAction": "复制",
  "editor.action.clipboardPasteAction": "粘贴",
  "editor.action.clipboardCopyWithSyntaxHighlightingAction": "复制并保留语法高亮",
};

type LocalizableTitle = string | { value: string; original?: string };
interface LocalizableMenuItem {
  command?: { id?: string; title?: LocalizableTitle };
  submenu?: { id: number };
  title?: LocalizableTitle;
}

function chineseTitle(id: string): LocalizableTitle | undefined {
  const label = EDITOR_ACTION_LABELS_ZH_CN[id];
  return label ? { value: label, original: label } : undefined;
}

/**
 * Monaco 0.57 creates its actions before a late locale import can affect them.
 * Localize the already-registered menu metadata instead of changing command
 * handlers, so every action keeps its original behavior and keybinding.
 */
export function localizeEditorContextMenu(): void {
  for (const menuId of [MenuId.EditorContext, MenuId.CommandPalette]) {
    for (const item of MenuRegistry.getMenuItems(menuId) as LocalizableMenuItem[]) {
      const id = item.command?.id;
      const title = id ? chineseTitle(id) : undefined;
      if (title && item.command) item.command.title = title;
    }
  }

  for (const item of MenuRegistry.getMenuItems(MenuId.EditorContext) as LocalizableMenuItem[]) {
    if (item.submenu?.id === MenuId.EditorContextPeek) item.title = "查看";
    if (item.submenu?.id === MenuId.EditorContextCopy) item.title = "复制为";
  }

  for (const action of EditorExtensionsRegistry.getEditorActions()) {
    const title = EDITOR_ACTION_LABELS_ZH_CN[action.id];
    if (title) {
      action.label = title;
      action.alias = title;
    }
  }

  QuickCommandNLS.quickCommandActionLabel = "命令面板";
  QuickCommandNLS.quickCommandHelp = "显示并运行命令";
  QuickOutlineNLS.quickOutlineActionLabel = "转到符号…";
  QuickOutlineNLS.quickOutlineByCategoryActionLabel = "按类别转到符号…";
}

/** Read-only diagnostics used to verify the exact menu shown by the running editor. */
export function getEditorContextMenuLabels(): Array<{
  id: string;
  label: string;
  keybinding: string | null;
}> {
  return (MenuRegistry.getMenuItems(MenuId.EditorContext) as LocalizableMenuItem[])
    .flatMap((item) => {
      const id = item.command?.id;
      if (!id || !CommandsRegistry.getCommand(id)) return [];
      return [{
        id,
        label: typeof item.command?.title === "string"
          ? item.command.title
          : item.command?.title?.value ?? "",
        keybinding: KeybindingsRegistry.getDefaultKeybindings()
          .some((binding) => binding.command === id && binding.keybinding) ? "已保留" : null,
      }];
    });
}
