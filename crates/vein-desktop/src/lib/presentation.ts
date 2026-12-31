import type { Block, CodeFontSize, TableScheme } from "../data/workspace.ts";
import { htmlToPlainText, inlineHtmlToMarkdown } from "../editor/markdown.ts";
import { listItemsOf } from "../editor/listModel.ts";
import {
  hasNoteStylePatch,
  normalizeNoteStylePatch,
  type NoteStylePatch,
} from "./noteStyle.ts";

/**
 * Local-only presentation memory for features whose settings are not
 * Markdown semantics: code block title/size/options, table layout/color and
 * rich block indentation/line height/list style. Saved as a WebView
 * localStorage preference keyed by stable note id plus a content fingerprint.
 * Code/table records use a per-type ordinal; rich records align by ordered
 * content fingerprint because Markdown serialises each ordered/unordered list
 * item as its own block (and drops empty paragraphs). External content edits
 * that change the fingerprint are never decorated with stale presentation.
 */

type RichListStyle = "classic" | "chinese" | "outline";

const RICH_BLOCK_TYPES = new Set(["lead", "p", "heading", "quote", "callout", "tasks", "list"]);
const RICH_LIST_STYLES: readonly RichListStyle[] = ["classic", "chinese", "outline"];

type PresentationRecord =
  | {
      type: "code";
      ordinal: number;
      fingerprint: string;
      title?: string;
      wrap?: boolean;
      lineNumbers?: boolean;
      collapsed?: boolean;
      autoIndent?: boolean;
      showTitle?: boolean;
      fontSize?: CodeFontSize;
    }
  | {
      type: "table";
      ordinal: number;
      fingerprint: string;
      headerRow?: boolean;
      headerCol?: boolean;
      scheme?: TableScheme;
      fit?: boolean;
    }
  | {
      type: "rich-block";
      fingerprint: string;
      indent?: number;
      lineHeight?: number;
    }
  | {
      type: "rich-list-item";
      fingerprint: string;
      indent?: number;
      lineHeight?: number;
      listStyle?: RichListStyle;
      /** Visual nesting depth for this item (0–3; omitted at depth 0). */
      depth?: number;
    };

const STORAGE_KEY = "vein.desktop.block-presentation.v1";
const NOTE_STYLE_STORAGE_KEY = "vein.desktop.note-style.v1";
let presentationScope = "";

/** Scope local presentation preferences to the currently open local vault. */
export function setPresentationScope(vault: string): void {
  presentationScope = vault;
}

function scopedKey(noteId: string): string {
  return `${presentationScope}\n${noteId}`;
}

function readStore(): Record<string, PresentationRecord[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, PresentationRecord[]>) : {};
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, PresentationRecord[]>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Local presentation memory is optional; Markdown content stays authoritative.
  }
}

function hashText(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9 ^ text.length;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ (code + index), 0x85ebca6b) ^ (b >>> 13);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}:${text.length}`;
}

function codeFingerprint(text: string): string {
  return hashText(String(text ?? ""));
}

function tableFingerprint(rows: string[][]): string {
  return hashText(JSON.stringify(rows ?? []));
}

function isRichBlock(block: Block): boolean {
  return RICH_BLOCK_TYPES.has(block.type);
}

/**
 * Presentation survives ordinary inline formatting edits because it keys on
 * plain text (the Markdown round-trip canonicalises inline markup, so hashing
 * raw HTML would drop the style on reload). `lead` and `p` share one identity
 * because Markdown always reloads the first paragraph as a lead. Checkbox
 * state and list numbering/style are excluded for the same reason.
 */
function richBlockFingerprint(block: Block): string {
  switch (block.type) {
    case "p":
    case "lead":
      return hashText(`p\u001f${htmlToPlainText(block.html)}`);
    case "tasks":
      return hashText(["tasks", ...block.items.map((item) => htmlToPlainText(item.html))].join("\u001f"));
    case "heading":
      return hashText(`heading\u001f${block.level}\u001f${block.text}`);
    default:
      return hashText(`${block.type}\u001f${"html" in block ? htmlToPlainText(block.html) : ""}`);
  }
}

function richListItemFingerprint(ordered: boolean, text: string): string {
  return hashText(`${ordered ? "ol" : "ul"}\u001f${text}`);
}

function richListItemText(item: { html?: string }): string {
  return htmlToPlainText(String(item?.html ?? ""));
}

/** Mirrors the `part.trim()` skip in blocksToMarkdown for paragraph-like blocks. */
function richBlockSurvivesMarkdown(block: Block): boolean {
  if (block.type === "p" || block.type === "lead") {
    return inlineHtmlToMarkdown(block.html ?? "").trim().length > 0;
  }
  if (block.type === "heading") return block.text.trim().length > 0;
  return true;
}

function richIndent(value: unknown): number {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(4, number) : 0;
}

function richLineHeight(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0.8 && number <= 4 ? number : null;
}

function richListStyle(value: unknown): RichListStyle | null {
  return RICH_LIST_STYLES.includes(value as RichListStyle) ? (value as RichListStyle) : null;
}

function richDepth(value: unknown): number {
  const depth = Number(value);
  return Number.isInteger(depth) && depth > 0 ? Math.min(3, depth) : 0;
}

function richFields(block: { indent?: unknown; lineHeight?: unknown }): {
  indent?: number;
  lineHeight?: number;
} {
  const indent = richIndent(block.indent);
  const lineHeight = richLineHeight(block.lineHeight);
  return {
    ...(indent ? { indent } : {}),
    ...(lineHeight ? { lineHeight } : {}),
  };
}

export function applyStoredPresentation(noteId: string, blocks: Block[]): Block[] {
  const stored = readStore()[scopedKey(noteId)];
  const records = Array.isArray(stored)
    ? stored.filter((item): item is PresentationRecord => Boolean(item) && typeof item === "object")
    : [];
  if (records.length === 0) return blocks;
  const richQueues = new Map<string, Array<Extract<PresentationRecord, { type: "rich-block" | "rich-list-item" }>>>();
  for (const record of records) {
    if (record.type !== "rich-block" && record.type !== "rich-list-item") continue;
    const key = `${record.type}\u001e${record.fingerprint}`;
    const queue = richQueues.get(key) ?? [];
    queue.push(record);
    richQueues.set(key, queue);
  }
  const nextRichRecord = (type: "rich-block" | "rich-list-item", fingerprint: string) =>
    richQueues.get(`${type}\u001e${fingerprint}`)?.shift() ?? null;
  let codeOrdinal = 0;
  let tableOrdinal = 0;
  return blocks.map((block) => {
    if (block.type === "list") {
      let applied = false;
      let blockFields: { indent?: number; lineHeight?: number; listStyle?: RichListStyle } = {};
      const items = listItemsOf(block).map((item) => {
        const text = richListItemText(item);
        if (!text) return { ...item };
        const record = nextRichRecord("rich-list-item", richListItemFingerprint(Boolean(block.ordered), text));
        if (!record || record.type !== "rich-list-item") return { ...item };
        applied = true;
        if (!blockFields.indent && !blockFields.lineHeight && !blockFields.listStyle) {
          const indent = richIndent(record.indent);
          const lineHeight = richLineHeight(record.lineHeight);
          const style = richListStyle(record.listStyle);
          blockFields = {
            ...(indent ? { indent } : {}),
            ...(lineHeight ? { lineHeight } : {}),
            ...(style ? { listStyle: style } : {}),
          };
        }
        const depth = richDepth(record.depth);
        return depth ? { ...item, depth: depth as number } : { ...item };
      });
      if (!applied) return block;
      const next = {
        ...block,
        items,
        ...(blockFields.indent ? { indent: blockFields.indent } : {}),
        ...(blockFields.lineHeight ? { lineHeight: blockFields.lineHeight } : {}),
        ...(block.ordered && blockFields.listStyle ? { listStyle: blockFields.listStyle } : {}),
      } as Block;
      return next;
    }
    if (isRichBlock(block)) {
      if (!richBlockSurvivesMarkdown(block)) return block;
      const record = nextRichRecord("rich-block", richBlockFingerprint(block));
      if (!record || record.type !== "rich-block") return block;
      const indent = richIndent(record.indent);
      const lineHeight = richLineHeight(record.lineHeight);
      if (!indent && !lineHeight) return block;
      const next = { ...block } as Block & { indent?: number; lineHeight?: number };
      if (indent) next.indent = indent;
      if (lineHeight) next.lineHeight = lineHeight;
      return next;
    }
    if (block.type === "code") {
      const ordinal = codeOrdinal++;
      const record = records.find(
        (item) => item.type === "code" && item.ordinal === ordinal,
      );
      if (!record || record.type !== "code") return block;
      if (record.fingerprint !== codeFingerprint(block.text)) return block;
      return {
        ...block,
        ...(record.title !== undefined ? { title: record.title } : {}),
        ...(record.wrap !== undefined ? { wrap: record.wrap } : {}),
        ...(record.lineNumbers !== undefined ? { lineNumbers: record.lineNumbers } : {}),
        ...(record.collapsed !== undefined ? { collapsed: record.collapsed } : {}),
        ...(record.autoIndent !== undefined ? { autoIndent: record.autoIndent } : {}),
        ...(record.showTitle !== undefined ? { showTitle: record.showTitle } : {}),
        ...(record.fontSize !== undefined ? { fontSize: record.fontSize } : {}),
      };
    }
    if (block.type === "table") {
      const ordinal = tableOrdinal++;
      const record = records.find(
        (item) => item.type === "table" && item.ordinal === ordinal,
      );
      if (!record || record.type !== "table") return block;
      if (record.fingerprint !== tableFingerprint(block.rows)) return block;
      return {
        ...block,
        ...(record.headerRow !== undefined ? { headerRow: record.headerRow } : {}),
        ...(record.headerCol !== undefined ? { headerCol: record.headerCol } : {}),
        ...(record.scheme !== undefined ? { scheme: record.scheme } : {}),
        ...(record.fit !== undefined ? { fit: record.fit } : {}),
      };
    }
    return block;
  });
}

export function storeNotePresentation(noteId: string, blocks: Block[]): void {
  const records: PresentationRecord[] = [];
  let codeOrdinal = 0;
  let tableOrdinal = 0;
  for (const block of blocks) {
    if (block.type === "list") {
      const fields = richFields(block);
      const style = Boolean(block.ordered) ? richListStyle((block as { listStyle?: unknown }).listStyle) : null;
      for (const item of listItemsOf(block)) {
        const text = richListItemText(item);
        if (!text) continue;
        const depth = richDepth(item.depth);
        records.push({
          type: "rich-list-item",
          fingerprint: richListItemFingerprint(Boolean(block.ordered), text),
          ...fields,
          ...(style && style !== "classic" ? { listStyle: style } : {}),
          ...(depth ? { depth } : {}),
        });
      }
      continue;
    }
    if (isRichBlock(block)) {
      if (!richBlockSurvivesMarkdown(block)) continue;
      records.push({
        type: "rich-block",
        fingerprint: richBlockFingerprint(block),
        ...richFields(block as { indent?: unknown; lineHeight?: unknown }),
      });
      continue;
    }
    if (block.type === "code") {
      const ordinal = codeOrdinal++;
      const hasPresentation =
        block.title !== undefined ||
        block.wrap !== undefined ||
        block.lineNumbers !== undefined ||
        block.collapsed !== undefined ||
        block.autoIndent !== undefined ||
        block.showTitle !== undefined ||
        block.fontSize !== undefined;
      if (!hasPresentation) continue;
      records.push({
        type: "code",
        ordinal,
        fingerprint: codeFingerprint(block.text),
        title: block.title,
        wrap: block.wrap,
        lineNumbers: block.lineNumbers,
        collapsed: block.collapsed,
        autoIndent: block.autoIndent,
        showTitle: block.showTitle,
        fontSize: block.fontSize,
      });
    } else if (block.type === "table") {
      const ordinal = tableOrdinal++;
      const hasPresentation =
        block.headerRow !== undefined ||
        block.headerCol !== undefined ||
        block.scheme !== undefined ||
        block.fit !== undefined;
      if (!hasPresentation) continue;
      records.push({
        type: "table",
        ordinal,
        fingerprint: tableFingerprint(block.rows),
        headerRow: block.headerRow,
        headerCol: block.headerCol,
        scheme: block.scheme,
        fit: block.fit,
      });
    }
  }
  const store = readStore();
  const key = scopedKey(noteId);
  if (records.length === 0) delete store[key];
  else store[key] = records;
  writeStore(store);
}

export function forgetNotePresentation(noteId: string): void {
  const store = readStore();
  const key = scopedKey(noteId);
  if (!(key in store)) return;
  delete store[key];
  writeStore(store);
}

/* Per-note reading style is local-only presentation, exactly like code/table
   decoration above: never Markdown semantics, scoped by the current vault and
   keyed by the stable note id. Only explicitly changed fields are stored. */

type NoteStyleStore = Record<string, NoteStylePatch>;

function readNoteStyleStore(): NoteStyleStore {
  try {
    const parsed = JSON.parse(localStorage.getItem(NOTE_STYLE_STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as NoteStyleStore) : {};
  } catch {
    return {};
  }
}

function writeNoteStyleStore(store: NoteStyleStore): void {
  try {
    localStorage.setItem(NOTE_STYLE_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Local presentation memory is optional; Markdown content stays authoritative.
  }
}

/** All local style overrides for the current vault scope, keyed by note id. */
export function readNoteStyleOverrides(): Record<string, NoteStylePatch> {
  const prefix = `${presentationScope}\n`;
  const store = readNoteStyleStore();
  const overrides: Record<string, NoteStylePatch> = {};
  for (const [key, value] of Object.entries(store)) {
    if (!key.startsWith(prefix)) continue;
    const patch = normalizeNoteStylePatch(value);
    if (hasNoteStylePatch(patch)) overrides[key.slice(prefix.length)] = patch;
  }
  return overrides;
}

export function storeNoteStyleOverride(noteId: string, patch: NoteStylePatch): void {
  const store = readNoteStyleStore();
  const key = scopedKey(noteId);
  const normalized = normalizeNoteStylePatch(patch);
  if (hasNoteStylePatch(normalized)) store[key] = normalized;
  else delete store[key];
  writeNoteStyleStore(store);
}

export function forgetNoteStyleOverride(noteId: string): void {
  const store = readNoteStyleStore();
  const key = scopedKey(noteId);
  if (!(key in store)) return;
  delete store[key];
  writeNoteStyleStore(store);
}
