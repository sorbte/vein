import type { Note } from "../data/workspace";
import type { BackendLinkGraph } from "./backend.ts";
import {
  localIsoDate,
  type DocumentMetadata,
  type VerificationRecord,
} from "../types/documents.ts";
import {
  normalizeNoteIdKey,
  noteIdFromLinkTarget,
  parseWikilinkTarget,
} from "./backlinks.ts";

export type ReviewCategory = "due" | "unverified" | "expired" | "inactive" | "link";

const noteLinks = (note: Note): string[] => {
  const targets: string[] = [];
  for (const block of note.blocks) {
    const html =
      block.type === "heading" || block.type === "code"
        ? ""
        : block.type === "tasks"
          ? block.items.map((item) => item.html).join("")
          : block.html;
    for (const match of html.matchAll(/data-link="([^"]+)"/g)) targets.push(match[1]);
  }
  return targets;
};

export function brokenLinkTargets(note: Note, notes: Record<string, Note>): string[] {
  const entries = Object.values(notes);
  const titles = new Set(entries.map((entry) => entry.title.trim()));
  const ids = new Set(entries.map((entry) => normalizeNoteIdKey(entry.id)));
  return noteLinks(note).filter((rawTarget) => {
    const target = rawTarget.trim();
    if (!target) return false;
    const parsed = parseWikilinkTarget(target);
    const identity = noteIdFromLinkTarget(parsed.name);
    if (identity) return !ids.has(identity);
    // Anchors address a place inside the note; the note itself is the name
    // before `#` (and optional `|alias`). Keep the raw target as a fallback
    // for legacy data-link values that are plain titles.
    return !titles.has(parsed.name.trim()) && !titles.has(target);
  });
}

function normalizedReviewPath(value: string): string {
  return String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .toLowerCase();
}

/**
 * Note ids that the core link graph reports with an unresolvable (missing or
 * ambiguous) note-level wiki target. Used for metadata-only notes whose bodies
 * are not in memory; loaded notes keep the local `brokenLinkTargets` check so
 * unsaved edits update immediately. Anchor-only problems (missing heading or
 * block) are not part of this desktop review category, matching the previous
 * frontend semantics.
 */
export function brokenLinkNoteIdsFromGraph(
  graph: BackendLinkGraph,
  notes: Record<string, Note>,
): Set<string> {
  const knownPaths = new Set<string>();
  const idsByPath = new Map<string, string>();
  for (const note of Object.values(notes)) {
    const path = normalizedReviewPath(note.path ?? "");
    if (!path) continue;
    knownPaths.add(path);
    idsByPath.set(path, note.id);
  }
  const broken = new Set<string>();
  for (const link of graph.links || []) {
    if (link.kind !== "wikilink" && link.kind !== "block_ref" && link.kind !== "embed") continue;
    const sourceId = idsByPath.get(normalizedReviewPath(link.source_path)) ?? link.source_id;
    if (!sourceId || !notes[sourceId]) continue;
    const targetPath = normalizedReviewPath(link.target_path ?? "");
    if (targetPath && knownPaths.has(targetPath)) continue;
    broken.add(sourceId);
  }
  return broken;
}

function effectiveBrokenLink(
  note: Note,
  notes: Record<string, Note>,
  backendBrokenIds?: ReadonlySet<string>,
): boolean {
  if (note.contentLoaded === false) {
    return Boolean(backendBrokenIds?.has(note.id));
  }
  return brokenLinkTargets(note, notes).length > 0;
}

export function reviewCategoriesForNote(
  note: Note,
  metadata: DocumentMetadata,
  verification: VerificationRecord | undefined,
  notes: Record<string, Note>,
  backendBrokenIds?: ReadonlySet<string>,
): Set<ReviewCategory> {
  const result = new Set<ReviewCategory>();
  if (verification) {
    if (
      verification.reviewRequired ||
      verification.trust === "review" ||
      verification.trust === "untrusted" ||
      verification.bodyChanged
    ) {
      result.add("due");
    }
    if (verification.verifiedBy === "none") result.add("unverified");
  }
  if (metadata.expiresAt && metadata.expiresAt < localIsoDate()) result.add("expired");
  if (metadata.status !== "active") result.add("inactive");
  if (effectiveBrokenLink(note, notes, backendBrokenIds)) result.add("link");
  return result;
}

export function reviewCounts(
  notes: Record<string, Note>,
  metadataById: Record<string, DocumentMetadata>,
  verificationById: Record<string, VerificationRecord>,
  backendBrokenIds?: ReadonlySet<string>,
): Record<ReviewCategory, number> {
  const counts: Record<ReviewCategory, number> = { due: 0, unverified: 0, expired: 0, inactive: 0, link: 0 };
  for (const note of Object.values(notes)) {
    const categories = reviewCategoriesForNote(
      note,
      metadataById[note.id] ?? { ...fallbackMetadata(note.tag) },
      verificationById[note.id],
      notes,
      backendBrokenIds,
    );
    for (const category of categories) counts[category] += 1;
  }
  return counts;
}

export function matchingNoteIds(
  notes: Record<string, Note>,
  metadataById: Record<string, DocumentMetadata>,
  verificationById: Record<string, VerificationRecord>,
  category: ReviewCategory | null,
  backendBrokenIds?: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const note of Object.values(notes)) {
    const categories = reviewCategoriesForNote(
      note,
      metadataById[note.id] ?? fallbackMetadata(note.tag),
      verificationById[note.id],
      notes,
      backendBrokenIds,
    );
    if (category ? categories.has(category) : categories.size > 0) ids.add(note.id);
  }
  return ids;
}

function fallbackMetadata(tag: string): DocumentMetadata {
  return {
    summary: "",
    kind: tag === "项目" ? "project" : tag === "记录" ? "log" : "knowledge",
    status: "active",
    tags: tag ? [tag] : [],
    appliesTo: [],
    sources: [],
    reviewAfter: "",
    expiresAt: "",
    supersededBy: "",
  };
}
