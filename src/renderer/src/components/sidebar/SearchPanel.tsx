import type { SearchMatch } from "@shared/workspace";
import { CaseSensitive, ChevronRight, Loader2, Regex, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { toFriendlyError } from "../../lib/errors";
import { FileIcon } from "../../lib/fileIcons";
import { UI_ICON_PROPS } from "../../lib/icons";
import { basename, dirname } from "../../lib/paths";
import { useApp } from "../../store/app";

function highlightPreview(preview: string, query: string, isRegex: boolean, caseSensitive: boolean) {
  if (!query) return preview;
  try {
    const pattern = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(pattern, caseSensitive ? "g" : "gi");
    const parts: Array<string | { m: string }> = [];
    let last = 0;
    for (const match of preview.matchAll(re)) {
      if (!match[0]) break;
      parts.push(preview.slice(last, match.index));
      parts.push({ m: match[0] });
      last = (match.index ?? 0) + match[0].length;
    }
    parts.push(preview.slice(last));
    return parts.map((p, i) => (typeof p === "string" ? p : <mark key={i}>{p.m}</mark>));
  } catch {
    return preview;
  }
}

export function SearchPanel() {
  const workspace = useApp((s) => s.workspace);
  const focusNonce = useApp((s) => s.searchFocusNonce);
  const openFile = useApp((s) => s.openFile);
  const [query, setQuery] = useState("");
  const [include, setInclude] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [results, setResults] = useState<SearchMatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce]);

  useEffect(() => {
    if (!workspace) return;
    const q = query.trim();
    if (!q) {
      setResults([]);
      setError(null);
      return;
    }
    const id = ++seq.current;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const matches = await api.search({
          workspaceId: workspace.workspaceId,
          query: q,
          isRegex,
          caseSensitive,
          includeGlob: include.trim() || undefined,
          maxResults: 500,
        });
        if (id !== seq.current) return;
        setResults(matches);
        setError(null);
      } catch (err) {
        if (id !== seq.current) return;
        setResults([]);
        setError(isRegex ? "搜索表达式无效，请检查后重试。" : toFriendlyError(err, "搜索失败，请重试。").title);
      } finally {
        if (id === seq.current) setLoading(false);
      }
    }, 280);
    return () => window.clearTimeout(timer);
  }, [query, include, caseSensitive, isRegex, workspace]);

  const grouped = useMemo(() => {
    const map = new Map<string, SearchMatch[]>();
    for (const r of results) {
      const list = map.get(r.path) ?? [];
      list.push(r);
      map.set(r.path, list);
    }
    return [...map.entries()];
  }, [results]);

  return (
    <div className="panel">
      <div className="panel-header">
        <span className="panel-title">搜索</span>
      </div>
      <div className="search-form">
        <div className="search-input">
          <Search {...UI_ICON_PROPS} className="panel-filter-icon" />
          <input
            ref={inputRef}
            type="search"
            placeholder="在项目中搜索"
            aria-label="搜索内容"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className={`toggle-chip${caseSensitive ? " is-on" : ""}`}
            aria-pressed={caseSensitive}
            title="区分大小写"
            aria-label="区分大小写"
            onClick={() => setCaseSensitive((v) => !v)}
          >
            <CaseSensitive {...UI_ICON_PROPS} />
          </button>
          <button
            type="button"
            className={`toggle-chip${isRegex ? " is-on" : ""}`}
            aria-pressed={isRegex}
            title="使用正则表达式"
            aria-label="使用正则表达式"
            onClick={() => setIsRegex((v) => !v)}
          >
            <Regex {...UI_ICON_PROPS} />
          </button>
        </div>
        <input
          className="search-include"
          type="text"
          placeholder="包含的文件，例如 src/**/*.ts"
          aria-label="包含的文件"
          value={include}
          onChange={(e) => setInclude(e.target.value)}
        />
      </div>

      <div className="search-summary">
        {loading ? (
          <span>
            <Loader2 {...UI_ICON_PROPS} className="spin" /> 正在搜索…
          </span>
        ) : error ? (
          <span className="text-danger">{error}</span>
        ) : query.trim() ? (
          <span>
            {results.length === 0 ? "没有找到结果" : `${grouped.length} 个文件中有 ${results.length} 处结果`}
          </span>
        ) : null}
        {query && (
          <button type="button" className="icon-button is-tiny" aria-label="清除搜索" onClick={() => setQuery("")}>
            <X {...UI_ICON_PROPS} />
          </button>
        )}
      </div>

      <div className="search-results">
        {grouped.map(([path, matches]) => {
          const isCollapsed = collapsed[path];
          return (
            <div key={path} className="search-file">
              <button
                type="button"
                className="search-file-header"
                aria-expanded={!isCollapsed}
                onClick={() => setCollapsed((c) => ({ ...c, [path]: !c[path] }))}
              >
                <span className={`tree-chevron${isCollapsed ? "" : " is-open"}`}>
                  <ChevronRight {...UI_ICON_PROPS} />
                </span>
                <FileIcon path={path} />
                <span className="search-file-name">{basename(path)}</span>
                <span className="search-file-dir">{dirname(path)}</span>
                <span className="count-badge">{matches.length}</span>
              </button>
              {!isCollapsed &&
                matches.map((m) => (
                  <button
                    key={`${m.line}:${m.column}`}
                    type="button"
                    className="search-match"
                    onClick={() => void openFile(path, { startLine: m.line })}
                    title={`第 ${m.line} 行`}
                  >
                    <span className="search-line">{m.line}</span>
                    <span className="search-preview">{highlightPreview(m.preview.trim(), query.trim(), isRegex, caseSensitive)}</span>
                  </button>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
