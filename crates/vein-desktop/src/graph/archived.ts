/**
 * Shared wording for archived notes in the graph. Archived notes stay in the
 * dataset so their links still resolve, but every visible representation must
 * make it obvious that they are no longer active notes.
 */

export const ARCHIVED_LABEL_PREFIX = "已归档 · ";

/** Canvas label: archived notes are prefixed and rendered in the muted ink. */
export function graphNodeLabel(title: string, archived: boolean): string {
  return archived ? `${ARCHIVED_LABEL_PREFIX}${title}` : title;
}

/** DOM/ARIA wording for search, neighbour buttons, and live announcements. */
export function graphNodeDisplayName(title: string, archived: boolean): string {
  return archived ? `${title}（已归档）` : title;
}

/** Top-bar summary suffix; omitted when the current view has no archived note. */
export function graphArchivedSummary(archivedCount: number): string {
  return archivedCount > 0 ? `含 ${archivedCount} 篇已归档（空心圆）` : "";
}
