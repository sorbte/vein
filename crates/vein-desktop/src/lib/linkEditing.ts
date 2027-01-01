import {
  isStableNoteId,
  noteIdLinkTarget,
  resolveWikilinkTarget,
  type WikilinkNoteIdentity,
} from "./backlinks.ts";
import { t } from "../i18n/core.ts";

export interface LinkTargetNote extends WikilinkNoteIdentity {
  tag?: string;
  updated?: string;
}

export interface LinkTargetCandidate {
  id: string;
  title: string;
  tag: string;
  meta: string;
}

/**
 * Remote-search target list shared by the link form and the insert-link
 * popover. Empty queries never return a list; searches match title, tag or id
 * and exclude the note currently being edited.
 */
export function searchLinkCandidates(
  notes: readonly LinkTargetNote[],
  currentNoteId: string,
  query: string,
): LinkTargetCandidate[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return notes
    .filter((candidate) => candidate.id !== currentNoteId)
    .map((candidate) => {
      const title = candidate.title.trim() || t("未命名笔记");
      const tag = candidate.tag || t("未分组");
      const titleIndex = title.toLowerCase().indexOf(needle);
      const tagIndex = tag.toLowerCase().indexOf(needle);
      const idIndex = candidate.id.toLowerCase().indexOf(needle);
      let score = 4;
      if (titleIndex === 0) score = 0;
      else if (titleIndex > 0) score = 1;
      else if (tagIndex >= 0) score = 2;
      else if (idIndex >= 0) score = 3;
      const meta = candidate.updated ? `${tag} · ${candidate.updated}` : tag;
      return { id: candidate.id, title, tag, meta, score };
    })
    .filter((item) => item.score < 4)
    .sort((a, b) => a.score - b.score || a.title.localeCompare(b.title, "zh-CN"))
    .slice(0, 6)
    .map(({ id, title, tag, meta }) => ({ id, title, tag, meta }));
}

export interface EditedLinkTargetDraft {
  targetDirty: boolean;
  targetValue: string;
  chosenNoteId: string | null;
}

export interface LinkCandidateMenuState {
  menuOpen: boolean;
  loading: boolean;
  selected: number;
  matches: readonly LinkTargetCandidate[];
}

/**
 * The candidate a confirm action should commit, or null while loading /
 * closed / empty. Keeping this decision pure makes the "确定" and label-Enter
 * paths agree with the target-Enter path instead of saving the raw query.
 */
export function pendingLinkCandidate(state: LinkCandidateMenuState): LinkTargetCandidate | null {
  if (!state.menuOpen || state.loading || state.selected < 0) return null;
  return state.matches[state.selected] ?? null;
}

/**
 * Resolve the target written by the edit form. An untouched target keeps the
 * original raw target byte-for-byte (including #heading / #^block anchors and
 * legacy title links). Returning a dirty target field to its original display
 * value is also untouched: titles containing `#` or `|` would otherwise be
 * reparsed as legacy target syntax and lost. For such titles the initial real
 * note title is also used as an unambiguous prefix so the user can remove or
 * change the anchor (`C# 入门#旧节` → `C# 入门#新节`) without dropping the
 * stable identity. Choosing a real backend note writes its stable id;
 * manually typed legacy targets stay compatible instead of being rejected.
 */
export function resolveEditedLinkTarget(
  notes: readonly WikilinkNoteIdentity[],
  initialTargetRaw: string,
  draft: EditedLinkTargetDraft,
): string {
  if (!draft.targetDirty) return initialTargetRaw;
  const typed = draft.targetValue.trim();
  if (!typed) return "";
  if (!draft.chosenNoteId) {
    const initialDisplay = displayLinkTarget(notes, initialTargetRaw);
    if (typed === initialDisplay.value.trim()) return initialTargetRaw;
    const initial = resolveWikilinkTarget(notes, initialTargetRaw);
    const initialTitle = initialDisplay.title.trim();
    if (initial && isStableNoteId(initial.noteId) && initialTitle) {
      // Titles may contain the link syntax characters themselves. Match the
      // real title as a prefix before falling back to wikilink parsing so an
      // edited heading/block anchor keeps the same stable note identity.
      if (typed === initialTitle) return noteIdLinkTarget(initial.noteId);
      if (typed.startsWith(`${initialTitle}#`)) {
        return noteIdLinkTarget(initial.noteId, typed.slice(initialTitle.length + 1).trim());
      }
    }
  }
  if (draft.chosenNoteId) {
    const chosen = notes.find((entry) => entry.id === draft.chosenNoteId);
    if (!chosen) return typed;
    if (!isStableNoteId(chosen.id)) return typed;
    // A chosen candidate is always a note target; a "#" inside a real title
    // must not be reinterpreted as a heading anchor.
    return noteIdLinkTarget(chosen.id);
  }
  const resolved = resolveWikilinkTarget(notes, typed);
  if (resolved && isStableNoteId(resolved.noteId)) {
    return noteIdLinkTarget(resolved.noteId, resolved.anchor);
  }
  return typed;
}

/** The visible note title for the edit form's initial target value. */
export function displayLinkTarget(
  notes: readonly WikilinkNoteIdentity[],
  rawTarget: string,
): { title: string; anchor: string; value: string } {
  const resolved = resolveWikilinkTarget(notes, rawTarget);
  if (!resolved) return { title: rawTarget, anchor: "", value: rawTarget };
  const note = notes.find((entry) => entry.id === resolved.noteId);
  const title = note?.title.trim() || t("未命名笔记");
  return {
    title,
    anchor: resolved.anchor,
    value: resolved.anchor ? `${title}#${resolved.anchor}` : title,
  };
}
