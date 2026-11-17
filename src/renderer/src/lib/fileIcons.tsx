import {
  File,
  FileCode,
  FileCog,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  type LucideIcon,
} from "lucide-react";
import { basename, extname } from "./paths";

interface IconSpec {
  icon: LucideIcon;
  color: string;
}

const BY_EXT: Record<string, IconSpec> = {
  ts: { icon: FileCode, color: "#3178c6" },
  tsx: { icon: FileCode, color: "#3178c6" },
  mts: { icon: FileCode, color: "#3178c6" },
  cts: { icon: FileCode, color: "#3178c6" },
  js: { icon: FileCode, color: "#d4a20b" },
  jsx: { icon: FileCode, color: "#d4a20b" },
  mjs: { icon: FileCode, color: "#d4a20b" },
  cjs: { icon: FileCode, color: "#d4a20b" },
  py: { icon: FileCode, color: "#3a75b0" },
  go: { icon: FileCode, color: "#00a7d0" },
  rs: { icon: FileCode, color: "#c2410c" },
  java: { icon: FileCode, color: "#b45309" },
  css: { icon: FileCode, color: "#7c3aed" },
  scss: { icon: FileCode, color: "#c026d3" },
  html: { icon: FileCode, color: "#ea580c" },
  vue: { icon: FileCode, color: "#16a34a" },
  json: { icon: FileJson, color: "#ca8a04" },
  md: { icon: FileText, color: "#475569" },
  txt: { icon: FileText, color: "#64748b" },
  yml: { icon: FileCog, color: "#a855f7" },
  yaml: { icon: FileCog, color: "#a855f7" },
  toml: { icon: FileCog, color: "#a855f7" },
  png: { icon: FileImage, color: "#0ea5e9" },
  jpg: { icon: FileImage, color: "#0ea5e9" },
  jpeg: { icon: FileImage, color: "#0ea5e9" },
  gif: { icon: FileImage, color: "#0ea5e9" },
  svg: { icon: FileImage, color: "#f59e0b" },
};

const CONFIG_NAMES = new Set([
  "package.json",
  "tsconfig.json",
  ".gitignore",
  ".editorconfig",
  ".npmrc",
  ".env",
  "dockerfile",
]);

export function FileIcon({ path, size = 15 }: { path: string; size?: number }) {
  const name = basename(path).toLowerCase();
  const spec: IconSpec = CONFIG_NAMES.has(name) && name !== "package.json"
    ? { icon: FileCog, color: "#64748b" }
    : (BY_EXT[extname(path)] ?? { icon: File, color: "#94a3b8" });
  const Icon = spec.icon;
  return <Icon size={size} color={spec.color} strokeWidth={1.8} aria-hidden="true" />;
}

export function FolderIcon({ open, size = 15 }: { open: boolean; size?: number }) {
  const Icon = open ? FolderOpen : Folder;
  return <Icon size={size} color="#7c83f7" strokeWidth={1.8} aria-hidden="true" />;
}
