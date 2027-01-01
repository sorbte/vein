import type { Note } from "../data/workspace";
import { t } from "../i18n/core.ts";

export interface SearchEntry {
  id: string;
  title: string;
  tag: string;
  snippet: string;
}

function stripMarkup(html: string): string {
  if (typeof DOMParser === "undefined") {
    return html.replace(/<[^>]*>/g, "");
  }
  return new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
}

export function blockText(block: Note["blocks"][number]): string {
  if (block.type === "heading") return block.text;
  if (block.type === "tasks") return block.items.map((item) => stripMarkup(item.html)).join(" ");
  return stripMarkup(block.html);
}

function countNoteCharacters(note: Note): number {
  let text = note.title;
  for (const block of note.blocks) {
    if (block.type === "heading") text += block.text;
    else if (block.type === "tasks") text += block.items.map((item) => stripMarkup(item.html)).join("");
    else if (block.type === "code") text += block.text;
    else if (block.type === "table") text += block.rows.flat().join("");
    else if (block.type === "hr") text += "";
    else text += stripMarkup(block.html);
  }
  return text.replace(/\s+/g, "").length;
}

export function snippetForLoadedNote(note: Note, query: string): string {
  const text = note.blocks.map(blockText).join(" ").replace(/\s+/g, " ").trim();
  if (!text) return t("{count} 字", { count: countNoteCharacters(note) });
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

function localSnippet(note: Note, query: string): string {
  if (note.contentLoaded !== false) return snippetForLoadedNote(note, query);
  // Bodies are not in memory yet. Show the real frontmatter summary instead of
  // pretending the note is empty; native mode's backend search returns a real
  // body snippet once the index has the note.
  return note.summary?.trim() || `${note.tag} / ${note.title.trim() || t("未命名笔记")}`;
}

function localMatchText(note: Note): string {
  if (note.contentLoaded !== false) {
    return [note.title, note.tag, ...note.blocks.map(blockText)].join(" ").toLocaleLowerCase();
  }
  // Metadata-only search fallback: match only fields that are actually loaded.
  return [note.title, note.tag, note.summary ?? ""].join(" ").toLocaleLowerCase();
}

/** The in-memory search used by demo mode and as a no-body fallback. */
export function localSearchEntries(notes: Record<string, Note>, query: string): SearchEntry[] {
  const q = query.trim().toLocaleLowerCase();
  const matches = Object.values(notes).filter((note) => !q || localMatchText(note).includes(q));
  if (q) {
    const score = (note: Note) => {
      if (note.title.toLocaleLowerCase().includes(q)) return 3;
      if (note.tag.toLocaleLowerCase().includes(q)) return 2;
      return 1;
    };
    matches.sort((a, b) => score(b) - score(a));
  }
  return matches.slice(0, 30).map((note) => ({
    id: note.id,
    title: note.title || t("未命名笔记"),
    tag: note.tag || t("未分组"),
    snippet: localSnippet(note, query),
  }));
}
