/**
 * Small helpers shared by the Markdown preview renderer.
 *
 * Kept free of React imports so they can be unit tested directly.
 */

const EXTERNAL_HREF = /^[a-z][a-z0-9+.-]*:/i;

/** True for `https://…`, `mailto:…` and other absolute URLs. */
export function isExternalHref(href: string): boolean {
  return EXTERNAL_HREF.test(href.trim());
}

/** Reads the plain text of a React children value (used for heading anchors). */
export function textOfChildren(children: unknown): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textOfChildren).join("");
  if (children && typeof children === "object") {
    const nested = (children as { props?: { children?: unknown } }).props?.children;
    return nested === undefined ? "" : textOfChildren(nested);
  }
  return "";
}

/** Stable heading anchor id so in-document links (`#标题`) keep working. */
export function headingAnchor(text: string): string {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[`*_~#]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "section";
}

/** Resolves `a/b/../c.md` against a workspace-relative directory. */
export function resolveRelativePath(baseDir: string, relative: string): string {
  const joined = `${baseDir ? `${baseDir}/` : ""}${relative.replace(/\\/g, "/")}`;
  const out: string[] = [];
  for (const segment of joined.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.join("/");
}

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Splits `docs/guide.md#usage` into its path and hash parts. */
export function splitMarkdownHref(href: string): { path: string; hash: string } {
  const [path = "", hash = ""] = href.split("#");
  return { path, hash };
}
