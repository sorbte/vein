// Pure orchestration for deferred keystore cleanup. Keep this module free of
// runtime imports so `node --test` can load it directly.

export interface PendingSecretPruneOutcome {
  /** True when a prune invoke was actually attempted. */
  attempted: boolean;
  requested: string[];
  /** Backend-reported cleared ids (informational only; may be a subset). */
  cleared: string[];
  /**
   * Pending snapshot after one successful scan: every requested id is retired
   * from this snapshot, while ids added during the await stay in the live set.
   * On skip/failure this equals the original snapshot.
   */
  pending: ReadonlySet<string>;
  error?: unknown;
}

/**
 * Retire removed-field secret ids only after a successful note save.
 *
 * - Empty pending set or any other dirty note: skip completely.
 * - Success (the invoke resolved): retire every requested id from the pending
 *   queue. Ids the backend still saw referenced remain untouched in the
 *   keystore, but they are not retried on every future save; a later explicit
 *   removal of the same id enqueues it again. The returned cleared ids are
 *   informational only.
 * - Ids added while the invoke was in flight are not in this snapshot/request,
 *   so the caller's live merge keeps them pending.
 * - Failure: keep every pending id and return the error instead of throwing,
 *   so a successful save is never reported as a failure and the UI never
 *   claims the keystore entry was deleted.
 */
export async function runPendingSecretPrune(
  pending: ReadonlySet<string>,
  dirtyNoteCount: () => number,
  prune: (ids: string[]) => Promise<string[]>,
): Promise<PendingSecretPruneOutcome> {
  const snapshot = new Set(pending);
  if (snapshot.size === 0) {
    return { attempted: false, requested: [], cleared: [], pending: snapshot };
  }
  if (dirtyNoteCount() > 0) {
    return { attempted: false, requested: [], cleared: [], pending: snapshot };
  }
  const requested = Array.from(snapshot);
  try {
    const returned = await prune(requested);
    const returnedIds = new Set(
      Array.isArray(returned) ? returned.filter((id): id is string => typeof id === "string") : [],
    );
    const next = new Set(snapshot);
    for (const id of requested) next.delete(id);
    return {
      attempted: true,
      requested,
      cleared: Array.from(returnedIds).filter((id) => snapshot.has(id)),
      pending: next,
    };
  } catch (error) {
    return { attempted: true, requested, cleared: [], pending: snapshot, error };
  }
}
