const safeClickDirective =
  /^\s*click\s+[a-z_][a-z0-9_-]*\s+"#[^"\s]+"\s*$/iu;

const clickDirectiveStart = /^click(\s|$)/u;

export function sanitizeMermaidSourceForRender(source: string): string {
  const lines: string[] = [];
  let insideConfigDirective = false;

  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (insideConfigDirective) {
      insideConfigDirective = !trimmed.includes("}%%");
      continue;
    }
    if (trimmed.startsWith("%%{")) {
      insideConfigDirective = !trimmed.includes("}%%");
      continue;
    }
    if (clickDirectiveStart.test(trimmed) && !safeClickDirective.test(line)) {
      continue;
    }
    lines.push(line);
  }

  return lines.join("\n");
}

export function stripUnsafeMermaidLinks(root: ParentNode): void {
  for (const anchor of root.querySelectorAll("a")) {
    anchor.removeAttribute("href");
    anchor.removeAttribute("xlink:href");
  }
}
