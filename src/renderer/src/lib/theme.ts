import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from "@shared/app";
import { useSyncExternalStore } from "react";
import { api } from "./api";

export type { ThemeId };

/**
 * Colour scheme handling.
 *
 * The palettes themselves live in CSS (`[data-theme="…"]` blocks in global.css).
 * This module only remembers the user's choice, applies it to <html>, and lets
 * canvas-style consumers (code editor, diagrams) read the resolved colours.
 */

export interface ThemeOption {
  id: ThemeId;
  label: string;
  description: string;
  dark: boolean;
}

export const THEME_OPTIONS: readonly ThemeOption[] = [
  { id: "paper", label: "纸墨", description: "暖米色纸面，松针绿点缀", dark: false },
  { id: "cinnabar", label: "朱砂", description: "暖米色纸面，朱红点缀", dark: false },
  { id: "slate", label: "青墨", description: "冷灰石色，钢蓝点缀", dark: false },
  { id: "night", label: "夜墨", description: "暖炭色深底，赭黄点缀", dark: true },
];

export const DEFAULT_THEME: ThemeId = DEFAULT_THEME_ID;
const STORAGE_KEY = "codecosmic.theme";

function readStoredTheme(): ThemeId | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    return isThemeId(raw) ? raw : null;
  } catch {
    return null;
  }
}

const initialStored = readStoredTheme();
let hasStoredThemeChoice = initialStored !== null;
let current: ThemeId = initialStored ?? DEFAULT_THEME;
const listeners = new Set<() => void>();

function applyToDocument(id: ThemeId) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = id;
}

function syncThemeToHost(id: ThemeId) {
  if (typeof window === "undefined" || !window.codecosmic) return;
  void api.setTheme(id).catch(() => undefined);
}

applyToDocument(current);
if (hasStoredThemeChoice) {
  syncThemeToHost(current);
}

export function hasStoredTheme(): boolean {
  return hasStoredThemeChoice;
}

export function getTheme(): ThemeId {
  return current;
}

export function setTheme(id: ThemeId): void {
  if (id === current) return;
  current = id;
  hasStoredThemeChoice = true;
  applyToDocument(id);
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // storage unavailable: the choice simply won't persist
  }
  syncThemeToHost(id);
  for (const listener of listeners) listener();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThemeId(): ThemeId {
  return useSyncExternalStore(subscribeTheme, getTheme, () => DEFAULT_THEME);
}

export function isDarkTheme(id: ThemeId = current): boolean {
  return THEME_OPTIONS.find((t) => t.id === id)?.dark ?? false;
}

const FALLBACK = {
  bgApp: "#ebe7de",
  bgSurface: "#fbfaf6",
  bgCanvas: "#f6f4ee",
  border: "#dcd6c8",
  textPrimary: "#1c1a17",
  textSecondary: "#55504a",
  textMuted: "#8a8377",
  accent: "#1e6b52",
  accentHover: "#165541",
  accentSoft: "#e0ebe3",
  mark: "#b7791f",
  related: "#6f9c86",
  dot: "#d6d0c1",
  synComment: "#9a9285",
  synKeyword: "#a8431f",
  synString: "#4a7a3f",
  synNumber: "#a8751a",
  synType: "#2f5d8a",
  synDelimiter: "#7a7367",
  editorFg: "#2a2722",
  editorLineno: "#bdb5a4",
  editorLineHl: "#f3f0e8",
  editorSelection: "#d3e3d9",
  editorSelectionInactive: "#e4ece6",
  editorIndent: "#ece8dd",
  editorIndentActive: "#d3ccbb",
  diagramNode: "#f1ede2",
  diagramNodeBorder: "#3a362f",
  diagramLine: "#6b655a",
  diagramLineDim: "#cfc8b8",
  diagramLineDashed: "#a69e8d",
  diagramCluster: "#f1eee6",
};

export type ThemeColors = typeof FALLBACK;

const VAR_MAP: Record<keyof ThemeColors, string> = {
  bgApp: "--bg-app",
  bgSurface: "--bg-surface",
  bgCanvas: "--bg-canvas",
  border: "--border",
  textPrimary: "--text-primary",
  textSecondary: "--text-secondary",
  textMuted: "--text-muted",
  accent: "--accent",
  accentHover: "--accent-hover",
  accentSoft: "--accent-soft",
  mark: "--mark",
  related: "--related",
  dot: "--dot",
  synComment: "--syn-comment",
  synKeyword: "--syn-keyword",
  synString: "--syn-string",
  synNumber: "--syn-number",
  synType: "--syn-type",
  synDelimiter: "--syn-delimiter",
  editorFg: "--editor-fg",
  editorLineno: "--editor-lineno",
  editorLineHl: "--editor-line-hl",
  editorSelection: "--editor-selection",
  editorSelectionInactive: "--editor-selection-inactive",
  editorIndent: "--editor-indent",
  editorIndentActive: "--editor-indent-active",
  diagramNode: "--diagram-node",
  diagramNodeBorder: "--diagram-node-border",
  diagramLine: "--diagram-line",
  diagramLineDim: "--diagram-line-dim",
  diagramLineDashed: "--diagram-line-dashed",
  diagramCluster: "--diagram-cluster",
};

/** Resolved colour tokens of the active scheme (hex strings). */
export function readThemeColors(): ThemeColors {
  if (typeof document === "undefined") return FALLBACK;
  const style = getComputedStyle(document.documentElement);
  const out = { ...FALLBACK };
  for (const key of Object.keys(VAR_MAP) as Array<keyof ThemeColors>) {
    const value = style.getPropertyValue(VAR_MAP[key]).trim();
    if (value) out[key] = value;
  }
  return out;
}
