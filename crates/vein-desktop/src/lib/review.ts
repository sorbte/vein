import type { Note } from "../data/workspace";
import {
  localIsoDate,
  type DocumentMetadata,
  type VerificationRecord,
} from "../types/documents";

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
  const titles = new Set(Object.values(notes).map((entry) => entry.title.trim()));
  return noteLinks(note).filter((target) => target.trim() && !titles.has(target.trim()));
}

export function reviewCategoriesForNote(
  note: Note,
  metadata: DocumentMetadata,
  verification: VerificationRecord | undefined,
  notes: Record<string, Note>,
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
  if (brokenLinkTargets(note, notes).length > 0) result.add("link");
  return result;
}

export function reviewCounts(
  notes: Record<string, Note>,
  metadataById: Record<string, DocumentMetadata>,
  verificationById: Record<string, VerificationRecord>,
): Record<ReviewCategory, number> {
  const counts: Record<ReviewCategory, number> = { due: 0, unverified: 0, expired: 0, inactive: 0, link: 0 };
  for (const note of Object.values(notes)) {
    const categories = reviewCategoriesForNote(
      note,
      metadataById[note.id] ?? { ...fallbackMetadata(note.tag) },
      verificationById[note.id],
      notes,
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
): Set<string> {
  const ids = new Set<string>();
  for (const note of Object.values(notes)) {
    const categories = reviewCategoriesForNote(
      note,
      metadataById[note.id] ?? fallbackMetadata(note.tag),
      verificationById[note.id],
      notes,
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
