/**
 * Lazy-loading compatibility helpers.
 *
 * Bootstrap now sends metadata only: `contentLoaded: false`, empty `markdown`
 * and empty `revision`. Demo seeds and older mock payloads omit the flag and
 * are still fully loaded, so every predicate treats missing as true.
 */

export interface WireContentState {
  contentLoaded?: boolean;
  markdown?: string;
  revision?: string;
}

export interface NoteContentState {
  contentLoaded?: boolean;
  blocks?: unknown[];
}

export function wireContentLoaded(wire: WireContentState | null | undefined): boolean {
  return wire?.contentLoaded !== false;
}

export function noteContentLoaded(note: NoteContentState | null | undefined): boolean {
  return note?.contentLoaded !== false;
}

/**
 * A note may only be saved with a body/revision that was actually loaded.
 * Metadata-only notes have no revision and must be opened through `vein_read`
 * first; refusing here prevents an empty markdown write from reaching disk.
 */
export function hasLoadedRevision(
  note: NoteContentState | null | undefined,
  revision: string | null | undefined,
): boolean {
  return noteContentLoaded(note) && typeof revision === "string" && revision.length > 0;
}

/** True while the note only carries bootstrap metadata and must be loaded. */
export function needsContentLoad(note: NoteContentState | null | undefined): boolean {
  return Boolean(note) && note?.contentLoaded === false;
}
