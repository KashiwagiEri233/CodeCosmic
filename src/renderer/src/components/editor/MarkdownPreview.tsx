import { useMemo, useRef } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  headingAnchor,
  isExternalHref,
  resolveRelativePath,
  safeDecodeURIComponent,
  splitMarkdownHref,
  textOfChildren,
} from "../../lib/markdown";
import { dirname, resolveWorkspacePath } from "../../lib/paths";

export interface MarkdownPreviewProps {
  /** Raw markdown text of the open file (kept live while editing). */
  content: string;
  /** Workspace-relative path of the file being rendered. */
  filePath: string;
  /** All known workspace files, used to resolve relative links. */
  allFiles: string[];
  onOpenFile: (path: string) => void;
}

const ANCHOR_ESCAPE = /["\\]/g;

export function MarkdownPreview({ content, filePath, allFiles, onOpenFile }: MarkdownPreviewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const baseDir = useMemo(() => dirname(filePath), [filePath]);

  const components = useMemo<Components>(() => {
    const scrollToAnchor = (hash: string) => {
      const root = rootRef.current;
      if (!root) return;
      const target = safeDecodeURIComponent(hash.replace(/^#/, ""));
      for (const candidate of [target, headingAnchor(target)]) {
        const escaped = candidate.replace(ANCHOR_ESCAPE, "\\$&");
        const el = root.querySelector(`[id="${escaped}"]`) ?? root.querySelector(`[name="${escaped}"]`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
      }
    };

    return {
      a({ href, children, node: _node, ...rest }) {
        const raw = typeof href === "string" ? href.trim() : "";
        if (!raw) return <span {...rest}>{children}</span>;

        if (raw.startsWith("#")) {
          return (
            <a
              href={raw}
              {...rest}
              onClick={(event) => {
                event.preventDefault();
                scrollToAnchor(raw);
              }}
            >
              {children}
            </a>
          );
        }

        if (isExternalHref(raw)) {
          return (
            <a href={raw} target="_blank" rel="noreferrer noopener" {...rest} title={raw}>
              {children}
            </a>
          );
        }

        const { path: rawPath } = splitMarkdownHref(raw);
        const decoded = safeDecodeURIComponent(rawPath);
        const target =
          resolveWorkspacePath(
            decoded.startsWith("/") ? decoded.slice(1) : resolveRelativePath(baseDir, decoded),
            allFiles,
          ) ?? resolveWorkspacePath(decoded, allFiles);

        if (!target) {
          return (
            <a
              href={raw}
              {...rest}
              className="md-link-missing"
              title={`项目中未找到该文件：${decoded || raw}`}
            >
              {children}
            </a>
          );
        }

        return (
          <a
            href={raw}
            {...rest}
            className="md-internal-link"
            title={`打开 ${target}`}
            onClick={(event) => {
              event.preventDefault();
              onOpenFile(target);
            }}
          >
            {children}
          </a>
        );
      },
      h1({ children, node: _node, ...rest }) {
        return (
          <h1 id={headingAnchor(textOfChildren(children))} {...rest}>
            {children}
          </h1>
        );
      },
      h2({ children, node: _node, ...rest }) {
        return (
          <h2 id={headingAnchor(textOfChildren(children))} {...rest}>
            {children}
          </h2>
        );
      },
      h3({ children, node: _node, ...rest }) {
        return (
          <h3 id={headingAnchor(textOfChildren(children))} {...rest}>
            {children}
          </h3>
        );
      },
      h4({ children, node: _node, ...rest }) {
        return (
          <h4 id={headingAnchor(textOfChildren(children))} {...rest}>
            {children}
          </h4>
        );
      },
      table({ children, node: _node, ...rest }) {
        return (
          <div className="md-table-wrap" tabIndex={0} role="region" aria-label="信息表格">
            <table {...rest}>{children}</table>
          </div>
        );
      },
      img({ src, alt }) {
        const label = alt?.trim() || (typeof src === "string" ? src : "");
        return <span className="md-media-placeholder">图片：{label || "未命名"}</span>;
      },
    };
  }, [allFiles, baseDir, onOpenFile]);

  return (
    <div className="markdown-preview" ref={rootRef} tabIndex={0} aria-label="Markdown 渲染预览">
      <div className="markdown-body">
        <Markdown remarkPlugins={[remarkGfm]} components={components}>
          {content}
        </Markdown>
      </div>
    </div>
  );
}
