/**
 * Pure helpers for inline encrypted fields.
 *
 * Storage format: `[display](vein-secret:<base64url(compact JSON)>)`, where
 * display text escapes `\\` and `\]`, and the JSON carries only
 * `{v,id,alg,nonce,ciphertext}`. Its only runtime import is the dependency-free
 * i18n core and it touches no globals, so `node --test` can load it directly.
 */

import { t } from "../i18n/core.ts";

export interface SecretTokenPayload {
  v: number;
  id: string;
  alg: string;
  nonce: string;
  ciphertext: string;
}

export interface InlineSecretToken {
  /** Index of `[` in the scanned source. */
  start: number;
  /** Index just past the closing `)`. */
  end: number;
  /** Unescaped display text. */
  label: string;
  /** Canonical base64url payload, or empty when the token is malformed. */
  payload: string;
  /** Decoded ciphertext reference, or null when the token must degrade to text. */
  block: SecretTokenPayload | null;
}

export const SECRET_FIELD_CLASS = "vein-secret-field";
export const SECRET_MARK_CLASS = "vein-secret-mark";
export const SECRET_LABEL_CLASS = "vein-secret-label";
export const SECRET_TOKEN_MARKER = "](vein-secret:";
/** Longest legal inline display label, counted in Unicode code points. */
export const SECRET_LABEL_MAX_CHARS = 160;
const SECRET_PAYLOAD_CHARS = /^[A-Za-z0-9_-]+$/;

/**
 * Single-line label cleaning without the length cap: zero-width caret helpers
 * and BOM are dropped, NBSP becomes a plain space, and line breaks, C0/C1
 * controls and Unicode line separators fold to spaces (matching the core
 * renderer's defensive folding).
 */
export function cleanSecretLabelText(value: string): string {
  return String(value ?? "")
    .replace(/[\u200b\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?|\n/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
}

/** Clean + defensive truncation to the keystore/MCP contract (160 code points). */
export function normalizeSecretLabelText(value: string): string {
  return Array.from(cleanSecretLabelText(value)).slice(0, SECRET_LABEL_MAX_CHARS).join("");
}

/** Escape display text for the Markdown token: `\` first, then `]`. */
export function escapeSecretDisplay(value: string): string {
  return normalizeSecretLabelText(value).replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
}

/** Inverse of `escapeSecretDisplay`; unknown backslash pairs stay literal. */
export function unescapeSecretDisplay(value: string): string {
  const source = String(value ?? "");
  let output = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "\\" && index + 1 < source.length) {
      const next = source[index + 1];
      if (next === "\\" || next === "]") {
        output += next;
        index += 1;
        continue;
      }
    }
    output += char;
  }
  return output;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!SECRET_PAYLOAD_CHARS.test(value)) return null;
  const remainder = value.length % 4;
  if (remainder === 1) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - remainder) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function normalizeSecretBlock(value: unknown): SecretTokenPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { v, id, alg, nonce, ciphertext } = record;
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (typeof id !== "string" || !id.trim()) return null;
  if (typeof alg !== "string" || !alg.trim()) return null;
  if (typeof nonce !== "string" || !nonce) return null;
  if (typeof ciphertext !== "string" || !ciphertext) return null;
  return { v, id, alg, nonce, ciphertext };
}

/** Serialize a ciphertext reference into the fixed compact JSON payload. */
export function encodeSecretPayload(block: SecretTokenPayload): string {
  const normalized = normalizeSecretBlock(block);
  if (!normalized) throw new Error(t("无效的密文引用"));
  const json = JSON.stringify({
    v: normalized.v,
    id: normalized.id,
    alg: normalized.alg,
    nonce: normalized.nonce,
    ciphertext: normalized.ciphertext,
  });
  return encodeBase64Url(new TextEncoder().encode(json));
}

export function secretPayloadFromBlock(block: SecretTokenPayload): string | null {
  const normalized = normalizeSecretBlock(block);
  if (!normalized) return null;
  return encodeSecretPayload(normalized);
}

/** Decode and validate a base64url payload; returns null for anything malformed. */
export function decodeSecretPayload(payload: string): SecretTokenPayload | null {
  const source = String(payload ?? "");
  const bytes = decodeBase64Url(source);
  if (!bytes) return null;
  let text: string;
  try {
    text = new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return normalizeSecretBlock(parsed);
}

/** Canonical payload (fixed key order and compact JSON), or null if invalid. */
export function canonicalizeSecretPayload(payload: string): string | null {
  const block = decodeSecretPayload(payload);
  return block ? encodeSecretPayload(block) : null;
}

export function isSecretPayloadCharset(payload: string): boolean {
  return SECRET_PAYLOAD_CHARS.test(String(payload ?? ""));
}

function readTokenAt(source: string, start: number): InlineSecretToken | null {
  if (source[start] !== "[") return null;
  let index = start + 1;
  let escapedLabel = "";
  while (index < source.length) {
    const char = source[index];
    if (char === "\n" || char === "\r") return null;
    if (char === "\\") {
      const next = source[index + 1];
      if (next === "\\" || next === "]") {
        escapedLabel += char + next;
        index += 2;
        continue;
      }
      escapedLabel += char;
      index += 1;
      continue;
    }
    if (char === "]") break;
    escapedLabel += char;
    index += 1;
  }
  if (source[index] !== "]") return null;
  if (!source.startsWith(SECRET_TOKEN_MARKER, index)) return null;
  let cursor = index + SECRET_TOKEN_MARKER.length;
  const payloadStart = cursor;
  while (cursor < source.length && /[A-Za-z0-9_-]/.test(source[cursor])) cursor += 1;
  if (source[cursor] !== ")") return null;
  const rawPayload = source.slice(payloadStart, cursor);
  const label = normalizeSecretLabelText(unescapeSecretDisplay(escapedLabel));
  const block = decodeSecretPayload(rawPayload);
  const canonical = block ? encodeSecretPayload(block) : null;
  const valid = Boolean(block && canonical);
  return {
    start,
    end: cursor + 1,
    label,
    payload: valid && canonical ? canonical : "",
    block: valid ? block : null,
  };
}

export interface InlineCodeSpan {
  /** Index of the opening backtick run. */
  start: number;
  /** First index after the opening run. */
  contentStart: number;
  /** Index of the closing backtick run. */
  contentEnd: number;
  /** Index just after the closing backtick run. */
  end: number;
  /** Number of backticks in both delimiter runs. */
  ticks: number;
}

/** True when an odd run of backslashes immediately precedes `index`. */
function isEscapedAt(text: string, index: number): boolean {
  let cursor = index;
  let backslashes = 0;
  while (cursor > 0 && text[cursor - 1] === "\\") {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

function findCodeSpansInParagraph(text: string): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] !== "`" || isEscapedAt(text, cursor)) {
      cursor += 1;
      continue;
    }
    const runStart = cursor;
    let runEnd = cursor;
    while (runEnd < text.length && text[runEnd] === "`") runEnd += 1;
    const ticks = runEnd - runStart;
    let search = runEnd;
    let closingStart = -1;
    let closingEnd = -1;
    while (search < text.length) {
      if (text[search] !== "`") {
        search += 1;
        continue;
      }
      let closeEnd = search;
      while (closeEnd < text.length && text[closeEnd] === "`") closeEnd += 1;
      // Core/CommonMark: a maximal run closes only when its length is exactly
      // the opener's length; longer or shorter runs are literal code content.
      if (closeEnd - search === ticks) {
        closingStart = search;
        closingEnd = closeEnd;
        break;
      }
      search = closeEnd;
    }
    if (closingStart >= 0) {
      spans.push({
        start: runStart,
        contentStart: runEnd,
        contentEnd: closingStart,
        end: closingEnd,
        ticks,
      });
      cursor = closingEnd;
    } else {
      cursor = runEnd;
    }
  }
  return spans;
}

/**
 * CommonMark/core-aligned inline code spans inside a Markdown text (paragraph
 * scope): maximal backtick runs, equal-length closing runs, crossing line
 * breaks but not blank-line paragraph boundaries; escaped openers and
 * unmatched openers stay literal.
 */
export function findInlineCodeSpans(source: string): InlineCodeSpan[] {
  const text = String(source ?? "");
  const spans: InlineCodeSpan[] = [];
  const appendParagraph = (start: number, end: number) => {
    if (end <= start) return;
    for (const span of findCodeSpansInParagraph(text.slice(start, end))) {
      spans.push({
        start: span.start + start,
        contentStart: span.contentStart + start,
        contentEnd: span.contentEnd + start,
        end: span.end + start,
        ticks: span.ticks,
      });
    }
  };
  let paragraphStart = 0;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    if (line.trim() === "") {
      appendParagraph(paragraphStart, lineStart);
      paragraphStart = lineEnd + 1;
    }
    if (newline === -1) break;
    lineStart = lineEnd + 1;
  }
  appendParagraph(paragraphStart, text.length);
  return spans;
}

/**
 * Shared inline scanner for code spans and secret tokens. Code spans and
 * escaped openers follow core semantics; tokens are only recognised outside
 * code spans and when their `[` is not escaped by an odd backslash run.
 */
export function rewriteInlineMarkdownSpecial(
  source: string,
  replaceCode: (content: string, literal: string, span: InlineCodeSpan) => string,
  replaceSecret: (token: InlineSecretToken) => string,
): string {
  const text = String(source ?? "");
  const spans = findInlineCodeSpans(text);
  let output = "";
  let cursor = 0;
  let spanIndex = 0;
  while (cursor < text.length) {
    const span = spans[spanIndex];
    if (span && cursor === span.start) {
      output += replaceCode(text.slice(span.contentStart, span.contentEnd), text.slice(span.start, span.end), span);
      cursor = span.end;
      spanIndex += 1;
      continue;
    }
    const char = text[cursor];
    if (char === "[" && !isEscapedAt(text, cursor)) {
      const token = readTokenAt(text, cursor);
      if (token) {
        output += replaceSecret(token);
        cursor = token.end;
        continue;
      }
    }
    output += char;
    cursor += 1;
  }
  return output;
}

/**
 * Rewrite every inline secret token outside code spans. Inline code spans
 * (multi-backtick/multiline included) are kept literal, escaped token openers
 * stay literal, and malformed tokens (bad payload) are still reported with
 * `block: null` so callers can fall back to plain label text.
 */
export function replaceInlineSecretTokens(
  source: string,
  replace: (token: InlineSecretToken) => string,
): string {
  return rewriteInlineMarkdownSpecial(source, (_content, literal) => literal, replace);
}

/** Parse a single token starting at `start`, or null when none starts there. */
export function readInlineSecretTokenAt(source: string, start: number): InlineSecretToken | null {
  return readTokenAt(String(source ?? ""), start);
}

function escapeFieldHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Canonical editable field markup. Invalid payloads degrade to escaped label
 * text instead of emitting a broken token; an empty label remains a field.
 */
export function secretFieldHtml(label: string, payloadOrBlock: string | SecretTokenPayload): string {
  const normalized = normalizeSecretLabelText(label);
  const payload =
    typeof payloadOrBlock === "string"
      ? canonicalizeSecretPayload(payloadOrBlock)
      : secretPayloadFromBlock(payloadOrBlock);
  if (!payload) return escapeFieldHtml(normalized);
  return (
    `<span class="${SECRET_FIELD_CLASS}" data-secret="${payload}">` +
    `<span class="${SECRET_MARK_CLASS}" aria-hidden="true" contenteditable="false"></span>` +
    `<span class="${SECRET_LABEL_CLASS}">${escapeFieldHtml(normalized)}</span>` +
    `</span>`
  );
}

/** Canonical Markdown token (empty labels included), or null for a bad payload. */
export function buildSecretMarkdownFromPayload(label: string, payload: string): string | null {
  const normalized = normalizeSecretLabelText(label);
  const canonical = canonicalizeSecretPayload(payload);
  if (!canonical) return null;
  return `[${escapeSecretDisplay(normalized)}](vein-secret:${canonical})`;
}

export function buildSecretMarkdown(label: string, block: SecretTokenPayload): string | null {
  const payload = secretPayloadFromBlock(block);
  return payload ? buildSecretMarkdownFromPayload(label, payload) : null;
}

/**
 * Guard a serialized field token against the text immediately before it. A
 * Markdown parser treats `\` as escaping the next character, so an odd run of
 * trailing backslashes would escape the token's `[` and leak the payload as
 * plain text. Adding one backslash makes the run even; the shared parser then
 * sees the field. Other text and even runs are left untouched.
 */
export function guardSecretTokenAfterTrailingBackslashes(preceding: string, token: string): string {
  const trailing = /\\+$/.exec(String(preceding ?? ""))?.[0].length ?? 0;
  return trailing % 2 === 1 ? `\\${token}` : token;
}

interface LooseInlineSecretToken {
  label: string;
  end: number;
}

/**
 * Export-only loose token reader. Unlike the editor parser it also matches
 * malformed, escaped or unclosed targets so raw text can never smuggle
 * `vein-secret:` ciphertext out of an export.
 */
function readLooseSecretTokenAt(text: string, start: number): LooseInlineSecretToken | null {
  if (text[start] !== "[") return null;
  let index = start + 1;
  let label = "";
  while (index < text.length) {
    const char = text[index];
    if (char === "\n" || char === "\r") return null;
    if (char === "\\") {
      const next = text[index + 1];
      if (next !== undefined) {
        label += next;
        index += 2;
        continue;
      }
      label += char;
      index += 1;
      continue;
    }
    if (char === "]") break;
    label += char;
    index += 1;
  }
  if (text[index] !== "]") return null;
  if (!text.startsWith(SECRET_TOKEN_MARKER, index)) return null;
  let cursor = index + SECRET_TOKEN_MARKER.length;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === ")") {
      cursor += 1;
      break;
    }
    if (/\s/.test(char)) break;
    cursor += 1;
  }
  return { label: normalizeSecretLabelText(label), end: cursor };
}

/**
 * Export safety net for raw text that never went through the editable field
 * DOM (headings, table cells, code blocks/inline code, note title). Complete
 * tokens become their visible display text; leftover markers/payloads from
 * malformed shapes are stripped/placeholder-replaced so the result never
 * contains `](vein-secret:` or the base64url payload.
 */
export function maskInlineSecretSyntax(text: string): string {
  const source = String(text ?? "");
  if (!source) return "";
  let output = "";
  let cursor = 0;
  while (cursor < source.length) {
    if (source[cursor] === "[") {
      const token = readLooseSecretTokenAt(source, cursor);
      if (token) {
        output += token.label;
        cursor = token.end;
        continue;
      }
    }
    output += source[cursor];
    cursor += 1;
  }
  return output
    .replace(/\]\(vein-secret:[^\s)]*\)?/g, "]")
    .replace(/vein-secret:[A-Za-z0-9_-]+/g, t("加密内容"));
}

/** Text shown by desktop HTML export in place of a legacy secret fence. */
export const SECRET_EXPORT_PLACEHOLDER = "此处原有一块加密内容，独立 HTML 导出不包含密文。";

function escapeExportHtml(value: string): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * HTML export rendering for one code block. Legacy `vein-secret` fences never
 * include their body (ciphertext JSON or accidentally pasted plaintext); all
 * other fences keep the normal pre/code output.
 */
export function renderExportCodeBlock(language: string | null | undefined, text: string): string {
  const normalized = String(language ?? "").trim().toLowerCase() || "text";
  if (normalized === "vein-secret") {
    return `<p class="secret-placeholder">${escapeExportHtml(t(SECRET_EXPORT_PLACEHOLDER))}</p>`;
  }
  // Even a regular code block may contain an example inline token; mask any
  // ciphertext reference while keeping ordinary code text intact.
  return `<pre><code class="language-${escapeExportHtml(normalized)}">${escapeExportHtml(maskInlineSecretSyntax(String(text ?? "")))}</code></pre>`;
}

function textWithBreaks(node: Element): string {
  let text = "";
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      text += child.nodeValue ?? "";
    } else if (child.nodeType === 1) {
      const element = child as Element;
      text += element.tagName === "BR" ? " " : textWithBreaks(element);
    }
  }
  return text;
}

/** Raw label text (with `<br>` folded to spaces) for live DOM limit checks. */
export function secretLabelElementText(label: Element): string {
  return textWithBreaks(label);
}

/** Visible label of a field DOM node; malformed internals fall back to its text. */
export function secretFieldLabelText(field: Element): string {
  const label = field.querySelector(`.${SECRET_LABEL_CLASS}`);
  const source = label ? textWithBreaks(label) : textWithBreaks(field);
  return normalizeSecretLabelText(source);
}

/** Readable text for rejected Tauri invokes and validation errors. */
export function secretErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return t("操作失败，请稍后重试");
}
