import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import { countNoteCharacters, stripMarkup, type Note } from "../data/workspace";

interface SearchOverlayProps {
  notes: Record<string, Note>;
  initialQuery?: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}

export function SearchOverlay({ notes, initialQuery = "", onClose, onOpen }: SearchOverlayProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const entries = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const matches = Object.values(notes).filter((note) => {
      if (!q) return true;
      const text = [note.title, note.tag, ...note.blocks.map(blockText)].join(" ").toLocaleLowerCase();
      return text.includes(q);
    });
    if (q) {
      const score = (note: Note) => {
        if (note.title.toLocaleLowerCase().includes(q)) return 3;
        if (note.tag.toLocaleLowerCase().includes(q)) return 2;
        return 1;
      };
      matches.sort((a, b) => score(b) - score(a));
    }
    return matches.slice(0, 30);
  }, [notes, query]);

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
      <section className="search-dialog" id="searchDialog" role="dialog" aria-modal="true" aria-label="搜索笔记" onMouseDown={(event) => event.stopPropagation()}>
        <div className="search-field">
          <Icon name="ic-tabler-search-outline" className="icon search-field-icon" />
          <input
            id="noteSearch"
            ref={inputRef}
            type="text"
            placeholder="搜索笔记标题、标签或正文"
            autoComplete="off"
            spellCheck={false}
            aria-label="搜索笔记"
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
          <button className="search-clear" type="button" aria-label="清空搜索" title="清空搜索" hidden={!query} onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
            <Icon name="ic-tabler-x-outline" />
          </button>
          <button className="search-esc" type="button" aria-label="关闭搜索" title="关闭搜索 (Esc)" onClick={onClose}>Esc</button>
        </div>
        <div className="search-meta">
          <span id="searchSummary" role="status" aria-live="polite">{query.trim() ? `找到 ${entries.length} 篇笔记` : `全部笔记 · ${entries.length} 篇`}</span>
          <span className="search-hint"><kbd>↑</kbd><kbd>↓</kbd> 选择 <i>·</i> <kbd>Enter</kbd> 打开</span>
        </div>
        <div className="search-results" id="searchResults" role="listbox" aria-label="搜索结果">
          {entries.length === 0 ? (
            <div className="search-empty">
              <Icon name="ic-tabler-file-search-outline" />
              <strong>没有找到匹配的笔记</strong>
              <span>换一个关键词试试，可以搜索标题、标签或正文。</span>
            </div>
          ) : entries.map((note, index) => (
            <div className={`search-result${index === selected ? " is-selected" : ""}`} id={`search-option-${note.id}`} role="option" aria-selected={index === selected} key={note.id} onMouseEnter={() => setSelected(index)} onClick={() => openSelected(note.id)}>
              <span className="search-result-icon" aria-hidden="true"><Icon name="ic-tabler-file-outline" /></span>
              <span className="search-result-copy">
                <span className="search-result-title">{highlight(note.title || "未命名笔记", query)}</span>
                <span className="search-result-sub"><span className="search-result-path">{note.tag} / {note.title || "未命名笔记"}</span><span className="search-result-snippet">{highlight(snippetFor(note, query), query)}</span></span>
              </span>
              <span className="search-result-enter" aria-hidden="true">↵</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function blockText(block: Note["blocks"][number]): string {
  if (block.type === "heading") return block.text;
  if (block.type === "tasks") return block.items.map((item) => stripMarkup(item.html)).join(" ");
  return stripMarkup(block.html);
}

function snippetFor(note: Note, query: string): string {
  const text = note.blocks.map(blockText).join(" ").replace(/\s+/g, " ").trim();
  if (!text) return `${countNoteCharacters(note)} 字`;
  const needle = query.trim().toLocaleLowerCase();
  if (needle) {
    const at = text.toLocaleLowerCase().indexOf(needle);
    if (at > 36) {
      const start = Math.max(0, at - 24);
      const end = Math.min(text.length, at + needle.length + 40);
      return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
    }
  }
  return `${text.slice(0, 60)}${text.length > 60 ? "…" : ""}`;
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
