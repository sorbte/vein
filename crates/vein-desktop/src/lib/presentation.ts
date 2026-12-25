import type { Block, CodeFontSize, TableScheme } from "../data/workspace";
import {
  hasNoteStylePatch,
  normalizeNoteStylePatch,
  type NoteStylePatch,
} from "./noteStyle";

/**
 * Local-only presentation memory for features whose settings are not
 * Markdown semantics: code block title/size/options and table layout/color.
 * Saved as a WebView localStorage preference keyed by stable note id and
 * per-type ordinal plus a content fingerprint. External content edits that
 * change the fingerprint are never decorated with stale presentation.
 */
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

export function applyStoredPresentation(noteId: string, blocks: Block[]): Block[] {
  const records = readStore()[scopedKey(noteId)];
  if (!Array.isArray(records) || records.length === 0) return blocks;
  let codeOrdinal = 0;
  let tableOrdinal = 0;
  return blocks.map((block) => {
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
