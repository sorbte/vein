// Derive incoming links (反向链接) from the notes currently loaded in memory.
//
// The legacy demo seeds carry hand-written backlink records; real vaults are
// built from actual note bodies. Keeping derivation in the renderer means a
// link becomes visible as soon as its source note has been edited, without a
// second disk round-trip. Records also retain the source note id, the raw
// wikilink target, and the occurrence number so a click can find the exact
// link in the source article again.

import type { Block } from "../data/workspace";
import type { BackendLinkGraph, BackendResolvedLink } from "./backend";
import { t } from "../i18n/core.ts";

/**
 * Render-time labels for derived backlink fields. Derivation itself keeps the
 * canonical Chinese tokens so memoized data stays language-neutral.
 */
export function backlinkTypeLabel(type: string): string {
  return type === "引用" ? t("引用", undefined, "backlink") : t(type);
}

export function backlinkSourceLabel(source: string): string {
  return String(source ?? "").trim() ? source : t("未命名笔记");
}

export function backlinkContextLabel(context: string): string {
  const raw = String(context ?? "");
  const heading = /^来自「([\s\S]*)」$/.exec(raw);
  return heading ? t("来自「{heading}」", { heading: heading[1] }) : t(raw);
}

export interface DerivedBacklink {
  source: string;
  type: string;
  quote: string;
  context: string;
  /** Frontend id of the note containing the link. */
  sourceId: string;
  /** Raw data-link target, including any #heading / #^block suffix. */
  target: string;
  /** Zero-based occurrence of this raw target within the source note. */
  occurrence: number;
}

export interface WikilinkNoteIdentity {
  id: string;
  title: string;
  /** Vault-relative Markdown path (`notes/title.md`) when the backend supplied it. */
  path?: string;
  aliases?: string[];
}

export interface BacklinkSourceNote extends WikilinkNoteIdentity {
  blocks: Block[];
}

export interface ParsedWikilinkTarget {
  name: string;
  anchor: string;
}

/** Scheme shared with core for links bound to a note's stable id. */
export const NOTE_ID_LINK_PREFIX = "id:";

const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

/** True for backend note ids (canonical ULIDs); demo ids stay legacy targets. */
export function isStableNoteId(value: string): boolean {
  return ULID.test(value.trim());
}

/** Lookup key for note ids: canonical uppercase for backend ULIDs, trimmed
 *  verbatim for demo ids. Shared by backlinks, graph and review resolution. */
export function normalizeNoteIdKey(value: string): string {
  const trimmed = value.trim();
  return ULID.test(trimmed) ? trimmed.toUpperCase() : trimmed;
}

export interface ResolvedWikilinkTarget {
  noteId: string;
  anchor: string;
}

export interface LinkRevealRequest {
  id: number;
  noteId: string;
  kind: "occurrence" | "anchor";
  target?: string;
  occurrence?: number;
  anchor?: string;
}

interface ExtractedLink {
  target: string;
  label: string;
}

const LINK_ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const TAG = /<[^>]*>/g;

function decodeHtml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _match;
    })
    .replace(/&#([0-9]+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _match;
    })
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`,
    "i",
  ).exec(attributes);
  if (!match) return null;
  return decodeHtml(match[1] ?? match[2] ?? match[3] ?? "");
}

function plainText(html: string): string {
  return decodeHtml(html.replace(/<br\s*\/?>/gi, " ").replace(TAG, " "))
    .replace(/\s+/g, " ")
    .replace(/\s+([，。；：、！？）】」』])/g, "$1")
    .replace(/([（【「『])\s+/g, "$1")
    .trim();
}

export function extractWikilinks(html: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  LINK_ANCHOR.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LINK_ANCHOR.exec(html))) {
    const attributes = match[1] ?? "";
    const className = attribute(attributes, "class") ?? "";
    if (!/(?:^|\s)wikilink(?:\s|$)/.test(className)) continue;
    const label = plainText(match[2] ?? "");
    const target = (attribute(attributes, "data-link") ?? label).trim();
    if (!target) continue;
    links.push({ target, label });
  }
  return links;
}

function normalizeLookup(value: string): string {
  return value.trim().replace(/\\/g, "/").toLowerCase();
}

function normalizedLinkName(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/\.md$/i, "").toLowerCase();
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
}

function blockHtmlParts(block: Block): string[] {
  switch (block.type) {
    case "lead":
    case "p":
    case "quote":
    case "callout":
    case "list":
      return [block.html];
    case "tasks":
      return block.items.map((item) => item.html);
    default:
      return [];
  }
}

function splitTarget(raw: string): { name: string; anchor: string } {
  const { name, anchor } = parseWikilinkTarget(raw);
  return { name, anchor };
}

/** Split `笔记#标题`, `笔记#^块` or `笔记|别名` into its note and anchor parts. */
export function parseWikilinkTarget(raw: string): ParsedWikilinkTarget {
  const withoutAlias = raw.split("|")[0] ?? "";
  const hash = withoutAlias.indexOf("#");
  if (hash < 0) return { name: withoutAlias.trim(), anchor: "" };
  return {
    name: withoutAlias.slice(0, hash).trim(),
    anchor: withoutAlias.slice(hash + 1).trim(),
  };
}

/**
 * Return the note-id portion of an identity-bound wikilink target
 * (`id:<note id>`), or null for legacy title/path targets. Malformed suffixes
 * stay legacy targets, matching core's `note_id_from_link_target`.
 */
export function noteIdFromLinkTarget(value: string): string | null {
  // Core strips a trailing `.md` (case-insensitively here) before checking
  // the identity scheme.
  const trimmed = value.trim().replace(/\.md$/i, "");
  if (!trimmed.startsWith(NOTE_ID_LINK_PREFIX)) return null;
  const id = trimmed.slice(NOTE_ID_LINK_PREFIX.length);
  if (!ULID.test(id)) return null;
  return id.toUpperCase();
}

/** Stable target for a new link to `noteId`; an optional heading/block
 *  anchor is appended after `#`. */
export function noteIdLinkTarget(noteId: string, anchor = ""): string {
  const id = normalizeNoteIdKey(noteId);
  const trimmedAnchor = anchor.trim().replace(/^#+/, "");
  return `${NOTE_ID_LINK_PREFIX}${id}${trimmedAnchor ? `#${trimmedAnchor}` : ""}`;
}

/**
 * Resolve a wikilink target like core's link graph:
 * - `id:<note id>` matches only the stable note id (exactly one note, or the
 *   link stays unresolved; titles/paths are never consulted);
 * - legacy targets match title/alias regardless of `/` (titles may contain
 *   slashes), and also match the file stem, or a path suffix when the target
 *   contains `/`. Multiple matches are ambiguous and stay unresolved.
 * The frontend id fallback is only consulted when the Markdown rules find no
 * target, so a stale path can never override a real title/alias/stem match.
 */
export function resolveWikilinkTarget(
  notes: readonly WikilinkNoteIdentity[],
  rawTarget: string,
): ResolvedWikilinkTarget | null {
  const parsed = parseWikilinkTarget(rawTarget);
  if (!parsed.name) return null;
  const identity = noteIdFromLinkTarget(parsed.name);
  if (identity) {
    const matches = notes.filter((note) => normalizeNoteIdKey(note.id) === identity);
    return matches.length === 1
      ? { noteId: matches[0].id, anchor: parsed.anchor }
      : null;
  }
  const wanted = normalizedLinkName(parsed.name);
  if (!wanted) return null;
  const hasSlash = wanted.includes("/");
  const wantedStem = wanted.split("/").pop() ?? "";
  const matched = new Set<string>();
  for (const note of notes) {
    const path = (note.path ?? "").trim().replace(/\\/g, "/").toLowerCase();
    const pathNoExt = path.replace(/\.md$/i, "");
    const stem = path ? (pathNoExt.split("/").pop() ?? "") : "";
    if (hasSlash) {
      if (
        stem &&
        stem === wantedStem &&
        (pathNoExt === wanted || pathNoExt.endsWith(`/${wanted}`))
      ) {
        matched.add(note.id);
      }
    } else if (stem && stem === wanted) {
      matched.add(note.id);
    }
    if (
      normalizeLookup(note.title || "未命名笔记") === wanted ||
      (note.aliases ?? []).some((alias) => normalizeLookup(alias) === wanted)
    ) {
      matched.add(note.id);
    }
  }
  if (matched.size === 1) {
    return { noteId: Array.from(matched)[0], anchor: parsed.anchor };
  }
  if (matched.size > 1) return null;
  // Compatibility fallback for links written against a frontend note id.
  const idMatches = notes.filter((note) => normalizeLookup(note.id) === wantedStem);
  if (idMatches.length !== 1) return null;
  return { noteId: idMatches[0].id, anchor: parsed.anchor };
}

/** Mirrors core's `heading_slug`: lowercase alphanumerics/underscore kept,
 *  hyphen/whitespace runs become a single `-`, other punctuation is dropped. */
export function headingSlug(text: string): string {
  let slug = "";
  let lastDash = false;
  for (const ch of text.trim().toLowerCase()) {
    if (/[\p{Alphabetic}\p{N}_]/u.test(ch)) {
      slug += ch;
      lastDash = false;
    } else if ((ch === "-" || /\s/u.test(ch)) && slug.length > 0 && !lastDash) {
      slug += "-";
      lastDash = true;
    }
  }
  return slug.replace(/^-+|-+$/g, "");
}

/** Resolve a `#heading` anchor to exactly one heading block, matching either
 *  the trimmed heading text or its slug. Ambiguous anchors stay unresolved,
 *  mirroring core rather than silently picking the first duplicate. */
export function findHeadingForAnchor(
  blocks: readonly Block[],
  anchor: string,
): Block | null {
  const trimmed = anchor.trim().replace(/^#+/, "");
  if (!trimmed) return null;
  const lowered = trimmed.toLowerCase();
  const slug = headingSlug(trimmed);
  const matches = blocks.filter(
    (block) =>
      block.type === "heading" &&
      (block.text.trim().toLowerCase() === lowered ||
        headingSlug(block.text) === slug ||
        headingSlug(block.text) === lowered),
  );
  return matches.length === 1 ? matches[0] : null;
}

/** True when link-resolution identity differs from the saved snapshot. */
export function linkIdentityChanged(
  current: WikilinkNoteIdentity,
  saved: WikilinkNoteIdentity,
): boolean {
  if ((current.path ?? "") !== (saved.path ?? "")) return true;
  const left = current.aliases ?? [];
  const right = saved.aliases ?? [];
  return left.length !== right.length || left.some((value, index) => value !== right[index]);
}

/**
 * Build the incoming-link panel for every target note in one pass.
 * Links whose target cannot be resolved to a currently loaded note are
 * ignored (they remain visible as unresolved references in the editor).
 */
export function deriveBacklinks(
  notes: readonly BacklinkSourceNote[],
): Record<string, DerivedBacklink[]> {
  const result: Record<string, DerivedBacklink[]> = {};
  for (const source of notes) {
    const occurrences = new Map<string, number>();
    let heading = "";
    for (const block of source.blocks) {
      if (block.type === "heading") {
        heading = block.text.trim();
        continue;
      }
      const parts = blockHtmlParts(block);
      for (const html of parts) {
        for (const link of extractWikilinks(html)) {
          const { anchor } = splitTarget(link.target);
          const resolved = resolveWikilinkTarget(notes, link.target);
          if (!resolved) continue;
          const targetId = resolved.noteId;
          const occurrence = occurrences.get(link.target) ?? 0;
          occurrences.set(link.target, occurrence + 1);
          const excerpt = truncate(plainText(html) || link.label, 88);
          const type = anchor ? (anchor.startsWith("^") ? "块引用" : "标题引用") : "引用";
          const backlink: DerivedBacklink = {
            // Keep the raw (possibly empty) title; the render-time label
            // helper supplies the localized fallback without confusing a real
            // note literally titled "未命名笔记" with an untitled one.
            source: source.title.trim(),
            type,
            quote: excerpt ? `“${excerpt}”` : "",
            context: heading ? `来自「${heading}」` : "提到了这篇笔记",
            sourceId: source.id,
            target: link.target,
            occurrence,
          };
          (result[targetId] ??= []).push(backlink);
        }
      }
    }
  }
  return result;
}

/** Convenience wrapper for one target note. */
export function backlinksForNote(
  notes: readonly BacklinkSourceNote[],
  targetId: string,
): DerivedBacklink[] {
  return deriveBacklinks(notes)[targetId] ?? [];
}

function isWikiGraphLink(kind: string): boolean {
  return kind === "wikilink" || kind === "block_ref" || kind === "embed";
}

function normalizedGraphPath(value: string): string {
  return String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .toLowerCase();
}

/**
 * The `data-link` value the editor uses for one core link: note target plus
 * `#anchor` (the `|alias` display text is not part of `data-link`).
 */
export function graphLinkTarget(
  link: Pick<BackendResolvedLink, "target_note" | "anchor">,
): string {
  const note = String(link.target_note || "").trim();
  const anchor = String(link.anchor || "").trim();
  return anchor ? `${note}#${anchor}` : note;
}

/**
 * Derive the backlink panel from the backend's core link graph. This is used
 * for sources whose bodies are not in frontend memory (lazy bootstrap) while
 * loaded sources keep the instantaneous local derivation. Only wiki-style
 * links (the same shapes the editor renders as `a.wikilink[data-link]`) are
 * included, and archived sources stay out of the active-note panel exactly as
 * the previous in-memory derivation did.
 */
export function deriveBacklinksFromGraph(
  graph: BackendLinkGraph,
  notes: readonly WikilinkNoteIdentity[],
): Record<string, DerivedBacklink[]> {
  const result: Record<string, DerivedBacklink[]> = {};
  const byPath = new Map<string, WikilinkNoteIdentity>();
  for (const note of notes) {
    const path = normalizedGraphPath(note.path ?? "");
    if (path && !byPath.has(path)) byPath.set(path, note);
  }
  const ordered = [...(graph.links || [])].sort((left, right) => {
    const bySource = normalizedGraphPath(left.source_path).localeCompare(
      normalizedGraphPath(right.source_path),
    );
    return bySource || left.span_start - right.span_start;
  });
  const occurrences = new Map<string, Map<string, number>>();
  for (const link of ordered) {
    if (!isWikiGraphLink(link.kind)) continue;
    const source = byPath.get(normalizedGraphPath(link.source_path));
    if (!source) continue;
    const targetPath = normalizedGraphPath(link.target_path ?? "");
    const target = targetPath ? byPath.get(targetPath) : undefined;
    if (!target) continue;
    const rawTarget = graphLinkTarget(link);
    if (!rawTarget) continue;
    if (target.id === source.id) continue;
    let sourceOccurrences = occurrences.get(source.id);
    if (!sourceOccurrences) {
      sourceOccurrences = new Map<string, number>();
      occurrences.set(source.id, sourceOccurrences);
    }
    const occurrence = sourceOccurrences.get(rawTarget) ?? 0;
    sourceOccurrences.set(rawTarget, occurrence + 1);
    const anchor = String(link.anchor || "").trim();
    const type = link.kind === "block_ref" || anchor.startsWith("^")
      ? "块引用"
      : anchor
        ? "标题引用"
        : "引用";
    const excerpt = truncate(String(link.context || "").replace(/\s+/g, " ").trim(), 88);
    const heading = String(link.source_heading || "").trim();
    (result[target.id] ??= []).push({
      source: String(link.source_title || "").trim(),
      type,
      quote: excerpt ? `“${excerpt}”` : "",
      context: heading ? `来自「${heading}」` : "提到了这篇笔记",
      sourceId: source.id,
      target: rawTarget,
      occurrence,
    });
  }
  return result;
}

/**
 * Merge local (fresh, loaded-source) backlinks with backend records for
 * sources that are still metadata-only. Loaded sources always win so an
 * unsaved edit is reflected immediately; unloaded sources come from the core
 * graph without loading every body into the renderer.
 */
export function mergeBacklinks(
  local: readonly DerivedBacklink[],
  backend: readonly DerivedBacklink[],
  loadedSourceIds: ReadonlySet<string>,
): DerivedBacklink[] {
  const fromBackend = backend.filter(
    (item) => !item.sourceId || !loadedSourceIds.has(item.sourceId),
  );
  return [...local, ...fromBackend];
}
