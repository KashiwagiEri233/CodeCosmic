import type { FileTreeNode } from "@shared/workspace";

export function basename(p: string): string {
  const parts = p.split("/");
  return parts[parts.length - 1] || p;
}

export function dirname(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? "" : p.slice(0, idx);
}

export function extname(p: string): string {
  const base = basename(p);
  const idx = base.lastIndexOf(".");
  return idx <= 0 ? "" : base.slice(idx + 1).toLowerCase();
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  markdown: "markdown",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  vue: "html",
  svelte: "html",
  xml: "xml",
  svg: "xml",
  yml: "yaml",
  yaml: "yaml",
  py: "python",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  sh: "shell",
  bash: "shell",
  ps1: "powershell",
  sql: "sql",
  toml: "ini",
  ini: "ini",
  dockerfile: "dockerfile",
};

const LANGUAGE_LABEL: Record<string, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  json: "JSON",
  markdown: "Markdown",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  html: "HTML",
  xml: "XML",
  yaml: "YAML",
  python: "Python",
  go: "Go",
  rust: "Rust",
  java: "Java",
  kotlin: "Kotlin",
  swift: "Swift",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  ruby: "Ruby",
  php: "PHP",
  shell: "Shell",
  powershell: "PowerShell",
  sql: "SQL",
  ini: "INI",
  dockerfile: "Dockerfile",
  plaintext: "纯文本",
};

export function languageForPath(p: string): string {
  const base = basename(p).toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  return LANGUAGE_BY_EXT[extname(p)] ?? "plaintext";
}

export function languageLabel(language: string): string {
  return LANGUAGE_LABEL[language] ?? language;
}

export function flattenFiles(nodes: FileTreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === "file") out.push(node.path);
    if (node.children) flattenFiles(node.children, out);
  }
  return out;
}

/** Resolves a possibly partial path (e.g. `auth.ts`) to a unique workspace file. */
export function resolveWorkspacePath(candidate: string, allFiles: string[]): string | null {
  const normalized = candidate.replace(/\\/g, "/").replace(/^\.\//, "");
  if (allFiles.includes(normalized)) return normalized;
  const matches = allFiles.filter((f) => f.endsWith(`/${normalized}`));
  return matches.length === 1 ? matches[0]! : null;
}

export function ancestorsOf(p: string): string[] {
  const parts = p.split("/");
  const result: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    result.push(parts.slice(0, i).join("/"));
  }
  return result;
}
