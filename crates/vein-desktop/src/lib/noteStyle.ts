/**
 * Per-note reading style (页面宽度 / 正文大小 / 段间距 / 中英文自动间距).
 *
 * Global defaults belong to runtime settings (UiSettings.note_style); each
 * note may override any subset in local presentation memory. Resolving is
 * field-level: an untouched field follows the global default, an explicitly
 * changed field stays local to that note.
 */

export type NotePageWidth = "standard" | "wide";
export type NoteParagraphSpacing = "normal" | "relaxed";

export interface NoteStyle {
  pageWidth: NotePageWidth;
  bodySize: number;
  paragraphSpacing: NoteParagraphSpacing;
  autospace: boolean;
}

export type NoteStylePatch = Partial<NoteStyle>;
export type NoteStyleField = keyof NoteStyle;

/** JSON shape persisted by vein-runtime `UiSettings.note_style`. */
export interface BackendNoteStyle {
  page_width: string;
  body_size: number;
  paragraph_spacing: string;
  autospace: boolean;
}

export const NOTE_BODY_SIZE_MIN = 12;
export const NOTE_BODY_SIZE_MAX = 18;
export const DEFAULT_NOTE_STYLE: NoteStyle = Object.freeze({
  pageWidth: "standard",
  bodySize: 14,
  paragraphSpacing: "normal",
  autospace: false,
});

function normalizePageWidth(value: unknown): NotePageWidth {
  return value === "wide" ? "wide" : "standard";
}

function normalizeParagraphSpacing(value: unknown): NoteParagraphSpacing {
  return value === "relaxed" ? "relaxed" : "normal";
}

function normalizeBodySize(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_NOTE_STYLE.bodySize;
  return Math.min(NOTE_BODY_SIZE_MAX, Math.max(NOTE_BODY_SIZE_MIN, Math.round(numeric)));
}

/** Resolve a possibly partial/corrupt style object to the complete valid shape. */
export function normalizeNoteStyle(input?: Partial<NoteStyle> | null): NoteStyle {
  return {
    pageWidth: normalizePageWidth(input?.pageWidth),
    bodySize: normalizeBodySize(input?.bodySize),
    paragraphSpacing: normalizeParagraphSpacing(input?.paragraphSpacing),
    autospace: Boolean(input?.autospace),
  };
}

/** Keep only fields a caller explicitly changed; used for local overrides and patches. */
export function normalizeNoteStylePatch(input: unknown): NoteStylePatch {
  if (!input || typeof input !== "object") return {};
  const raw = input as Record<string, unknown>;
  const patch: NoteStylePatch = {};
  if ("pageWidth" in raw) {
    if (raw.pageWidth === "wide" || raw.pageWidth === "standard") {
      patch.pageWidth = raw.pageWidth;
    }
  }
  if ("bodySize" in raw) {
    const numeric = typeof raw.bodySize === "number" ? raw.bodySize : Number(raw.bodySize);
    if (Number.isFinite(numeric)) {
      patch.bodySize = Math.min(
        NOTE_BODY_SIZE_MAX,
        Math.max(NOTE_BODY_SIZE_MIN, Math.round(numeric)),
      );
    }
  }
  if ("paragraphSpacing" in raw) {
    if (raw.paragraphSpacing === "normal" || raw.paragraphSpacing === "relaxed") {
      patch.paragraphSpacing = raw.paragraphSpacing;
    }
  }
  if ("autospace" in raw) patch.autospace = Boolean(raw.autospace);
  return patch;
}

export function hasNoteStylePatch(patch: NoteStylePatch | null | undefined): boolean {
  return Boolean(
    patch &&
      (patch.pageWidth !== undefined ||
        patch.bodySize !== undefined ||
        patch.paragraphSpacing !== undefined ||
        patch.autospace !== undefined),
  );
}

/**
 * Clear one local field so it follows the global default again. Other local
 * fields are kept untouched; an invalid patch is normalized first.
 */
export function omitNoteStyleField(
  patch: NoteStylePatch | null | undefined,
  field: NoteStyleField,
): NoteStylePatch {
  const next = normalizeNoteStylePatch(patch);
  delete next[field];
  return next;
}

/** Global defaults first, then only the fields this note explicitly changed. */
export function resolveNoteStyle(
  globalStyle: NoteStyle,
  localPatch?: NoteStylePatch | null,
): NoteStyle {
  return normalizeNoteStyle({ ...globalStyle, ...(localPatch ?? {}) });
}

export function noteStyleToBackend(style: NoteStyle): BackendNoteStyle {
  const normalized = normalizeNoteStyle(style);
  return {
    page_width: normalized.pageWidth,
    body_size: normalized.bodySize,
    paragraph_spacing: normalized.paragraphSpacing,
    autospace: normalized.autospace,
  };
}

export function noteStyleFromBackend(
  input?: Partial<BackendNoteStyle> | null,
): NoteStyle {
  return normalizeNoteStyle({
    pageWidth: input?.page_width === "wide" ? "wide" : "standard",
    bodySize: input?.body_size,
    paragraphSpacing: input?.paragraph_spacing === "relaxed" ? "relaxed" : "normal",
    autospace: input?.autospace,
  });
}
