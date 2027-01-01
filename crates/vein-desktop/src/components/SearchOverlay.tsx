import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import type { Note } from "../data/workspace";
import { localSearchEntries, type SearchEntry } from "../lib/search";
import { t } from "../i18n";

interface SearchOverlayProps {
  notes: Record<string, Note>;
  /**
   * Native mode: search the core index on demand so note bodies never have to
   * be loaded into the frontend for full-text quick search. Demo mode omits it
   * and keeps the in-memory implementation.
   */
  searchBackend?: (query: string) => Promise<SearchEntry[]>;
  onSearchError?: (error: unknown) => void;
  initialQuery?: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}

export function SearchOverlay({
  notes,
  searchBackend,
  onSearchError,
  initialQuery = "",
  onClose,
  onOpen,
}: SearchOverlayProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchBackendRef = useRef(searchBackend);
  searchBackendRef.current = searchBackend;
  const onSearchErrorRef = useRef(onSearchError);
  onSearchErrorRef.current = onSearchError;
  const [backendResult, setBackendResult] = useState<{ query: string; entries: SearchEntry[] } | null>(null);

  // Local metadata/body search doubles as the immediate result set while the
  // backend index answers a non-empty query (and as the fallback on failure).
  const localEntries = useMemo(() => localSearchEntries(notes, query), [notes, query]);
  const trimmedQuery = query.trim();
  useEffect(() => {
    if (!searchBackendRef.current || !trimmedQuery) {
      setBackendResult(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void searchBackendRef.current?.(trimmedQuery)
        .then((results) => {
          if (active) setBackendResult({ query: trimmedQuery, entries: results });
        })
        .catch((error) => {
          if (!active) return;
          setBackendResult(null);
          onSearchErrorRef.current?.(error);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [trimmedQuery, Boolean(searchBackend)]);
  const entries = backendResult && backendResult.query === trimmedQuery
    ? backendResult.entries
    : localEntries;

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    setSelected((value) => Math.min(value, Math.max(0, entries.length - 1)));
  }, [entries.length]);

  const openSelected = (id?: string) => {
    const target = id ?? entries[selected]?.id;
    if (!target) return;
    onOpen(target);
  };

  return (
    <div className="search-backdrop" id="searchOverlay" onMouseDown={onClose}>
      <section className="search-dialog" id="searchDialog" role="dialog" aria-modal="true" aria-label={t("搜索笔记")} onMouseDown={(event) => event.stopPropagation()}>
        <div className="search-field">
          <Icon name="ic-tabler-search-outline" className="icon search-field-icon" />
          <input
            id="noteSearch"
            ref={inputRef}
            type="text"
            placeholder={t("搜索笔记标题、标签或正文")}
            autoComplete="off"
            spellCheck={false}
            aria-label={t("搜索笔记")}
            role="combobox"
            aria-expanded={entries.length > 0}
            aria-controls="searchResults"
            aria-autocomplete="list"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setSelected(0); }}
            onKeyDown={(event) => {
              if (event.key === "Escape") { event.preventDefault(); onClose(); }
              else if (event.key === "ArrowDown") { event.preventDefault(); setSelected((value) => entries.length ? (value + 1) % entries.length : 0); }
              else if (event.key === "ArrowUp") { event.preventDefault(); setSelected((value) => entries.length ? (value - 1 + entries.length) % entries.length : 0); }
              else if (event.key === "Enter") { event.preventDefault(); openSelected(); }
            }}
          />
          <button className="search-clear" type="button" aria-label={t("清空搜索")} title={t("清空搜索")} hidden={!query} onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
            <Icon name="ic-tabler-x-outline" />
          </button>
          <button className="search-esc" type="button" aria-label={t("关闭搜索")} title={t("关闭搜索 (Esc)")} onClick={onClose}>Esc</button>
        </div>
        <div className="search-meta">
          <span id="searchSummary" role="status" aria-live="polite">{query.trim() ? t("找到 {count} 篇笔记", { count: entries.length }) : t("全部笔记 · {count} 篇", { count: entries.length })}</span>
          <span className="search-hint"><kbd>↑</kbd><kbd>↓</kbd> {t("选择")} <i>·</i> <kbd>Enter</kbd> {t("打开")}</span>
        </div>
        <div className="search-results" id="searchResults" role="listbox" aria-label={t("搜索结果")}>
          {entries.length === 0 ? (
            <div className="search-empty">
              <Icon name="ic-tabler-file-search-outline" />
              <strong>{t("没有找到匹配的笔记")}</strong>
              <span>{t("换一个关键词试试，可以搜索标题、标签或正文。")}</span>
            </div>
          ) : entries.map((entry, index) => (
            <div className={`search-result${index === selected ? " is-selected" : ""}`} id={`search-option-${entry.id}`} role="option" aria-selected={index === selected} key={entry.id} onMouseEnter={() => setSelected(index)} onClick={() => openSelected(entry.id)}>
              <span className="search-result-icon" aria-hidden="true"><Icon name="ic-tabler-file-outline" /></span>
              <span className="search-result-copy">
                <span className="search-result-title">{highlight(entry.title || t("未命名笔记"), query)}</span>
                <span className="search-result-sub"><span className="search-result-path">{entry.tag} / {entry.title || t("未命名笔记")}</span><span className="search-result-snippet">{highlight(entry.snippet, query)}</span></span>
              </span>
              <span className="search-result-enter" aria-hidden="true">↵</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function highlight(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLocaleLowerCase();
  const needle = q.toLocaleLowerCase();
  const parts: React.ReactNode[] = [];
  let start = 0;
  let found = lower.indexOf(needle);
  while (found >= 0) {
    if (found > start) parts.push(text.slice(start, found));
    parts.push(<mark key={`${found}-${parts.length}`}>{text.slice(found, found + q.length)}</mark>);
    start = found + q.length;
    found = lower.indexOf(needle, start);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}
