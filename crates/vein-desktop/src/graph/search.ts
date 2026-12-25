import type { GraphNode } from "./types";

/** Query normalisation used by graph search: trim, lower-case, ignore spaces. */
export function normalizeGraphSearchQuery(value: string): string {
  return String(value || "")
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, "");
}

/**
 * Search spans every node in the real graph, including archived notes and
 * unresolved-reference ghost nodes. Exact title matches win over substring
 * matches, mirroring the design.
 */
export function findGraphNodeByQuery(nodes: readonly GraphNode[], query: string): GraphNode | null {
  const needle = normalizeGraphSearchQuery(query);
  if (!needle) return null;
  let partial: GraphNode | null = null;
  for (const node of nodes) {
    const title = normalizeGraphSearchQuery(node.title);
    if (title === needle) return node;
    if (!partial && title.includes(needle)) partial = node;
  }
  return partial;
}
