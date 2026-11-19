declare module "monaco-editor/platform/actions/common/actions.js" {
  export const MenuId: {
    EditorContext: number;
    EditorContextPeek: number;
    EditorContextCopy: number;
    CommandPalette: number;
  };
  export const MenuRegistry: {
    getMenuItems(id: number): unknown[];
  };
}

declare module "monaco-editor/editor/browser/editorExtensions.js" {
  export const EditorExtensionsRegistry: {
    getEditorActions(): Array<{ id: string; label: string; alias: string }>;
  };
}

declare module "monaco-editor/platform/commands/common/commands.js" {
  export const CommandsRegistry: {
    getCommand(id: string): unknown;
  };
}

declare module "monaco-editor/platform/keybinding/common/keybindingsRegistry.js" {
  export const KeybindingsRegistry: {
    getDefaultKeybindings(): Array<{ command: string; keybinding: unknown }>;
  };
}

declare module "monaco-editor/editor/common/standaloneStrings.js" {
  export const QuickCommandNLS: {
    quickCommandActionLabel: string;
    quickCommandHelp: string;
  };
  export const QuickOutlineNLS: {
    quickOutlineActionLabel: string;
    quickOutlineByCategoryActionLabel: string;
  };
}
