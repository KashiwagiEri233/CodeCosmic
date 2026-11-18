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
  ts: { icon: FileCode, color: "#3d6a94" },
  tsx: { icon: FileCode, color: "#3d6a94" },
  mts: { icon: FileCode, color: "#3d6a94" },
  cts: { icon: FileCode, color: "#3d6a94" },
  js: { icon: FileCode, color: "#b58a1c" },
  jsx: { icon: FileCode, color: "#b58a1c" },
  mjs: { icon: FileCode, color: "#b58a1c" },
  cjs: { icon: FileCode, color: "#b58a1c" },
  py: { icon: FileCode, color: "#3f6d8f" },
  go: { icon: FileCode, color: "#2f8296" },
  rs: { icon: FileCode, color: "#a8431f" },
  java: { icon: FileCode, color: "#9a5b1c" },
  css: { icon: FileCode, color: "#8a4f6b" },
  scss: { icon: FileCode, color: "#a8517f" },
  html: { icon: FileCode, color: "#c4582a" },
  vue: { icon: FileCode, color: "#4a7d3a" },
  json: { icon: FileJson, color: "#b0821a" },
  md: { icon: FileText, color: "#5b564c" },
  txt: { icon: FileText, color: "#7a7367" },
  yml: { icon: FileCog, color: "#8a6a8f" },
  yaml: { icon: FileCog, color: "#8a6a8f" },
  toml: { icon: FileCog, color: "#8a6a8f" },
  png: { icon: FileImage, color: "#3d85a3" },
  jpg: { icon: FileImage, color: "#3d85a3" },
  jpeg: { icon: FileImage, color: "#3d85a3" },
  gif: { icon: FileImage, color: "#3d85a3" },
  svg: { icon: FileImage, color: "#c98a14" },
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
    ? { icon: FileCog, color: "#7a7367" }
    : (BY_EXT[extname(path)] ?? { icon: File, color: "#a69e8d" });
  const Icon = spec.icon;
  return <Icon size={size} color={spec.color} strokeWidth={1.8} aria-hidden="true" />;
}

export function FolderIcon({ open, size = 15 }: { open: boolean; size?: number }) {
  const Icon = open ? FolderOpen : Folder;
  return <Icon size={size} color="#8a7a55" strokeWidth={1.8} aria-hidden="true" />;
}
