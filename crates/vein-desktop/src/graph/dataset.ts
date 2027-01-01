import type { Note } from "../data/workspace";
import { freeChainCoords } from "./layout.ts";
import type { GraphDataset, GraphNode, GraphNodeKind, GraphViewData } from "./types";
import { normalizeNoteIdKey, noteIdFromLinkTarget } from "../lib/backlinks.ts";
import type { BackendLinkGraph } from "../lib/backend";
import { t } from "../i18n/core.ts";

/**
 * Real knowledge-graph dataset.
 *
 * Every node comes from a real note in the active or archived workspace; every
 * link comes from a wikilink in note HTML or a backlink record. Unresolved
 * reference targets are represented as clearly-labelled ghost nodes so the
 * "显示断链/未解析引用" switch has real meaning. There are no synthetic notes
 * or synthetic relationships in production.
 *
 * Only types are imported from sibling modules at runtime, so Node's test
 * runner can execute this file directly with type stripping.
 */

export const GRAPH_SPARSE_THRESHOLD = 250;
/** Up to this many nodes the deterministic force solver is cheap enough. */
const GRAPH_FORCE_SOLVER_LIMIT = 300;
const GRAPH_SMALL_WORLD_SCALE = 225;
const GRAPH_GOLDEN_ANGLE = 2.3999632;
const UNRESOLVED_GROUP = "未解析引用";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, code: string) => {
    if (code[0] === "#") {
      const numeric = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (Number.isFinite(numeric) && numeric >= 0 && numeric <= 0x10ffff) return String.fromCodePoint(numeric);
      return entity;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? entity;
  });
}

export function normalizeTitleKey(title: string): string {
  return String(title || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase();
}

/** `[[笔记#标题]]` / `[[笔记#^块]]` point at the note before the fragment. */
export function linkTargetTitle(target: string): string {
  return String(target || "").split("#")[0].trim();
}

/**
 * Pull wikilink targets out of stored block HTML without relying on a DOM.
 * Accepts `<a data-link="...">`, entity-encoded data attributes, and anchors
 * carrying the `wikilink` class without a data attribute.
 */
export function extractLinkTargetsFromHtml(html: string): string[] {
  const targets: string[] = [];
  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match: RegExpExecArray | null = anchor.exec(html);
  while (match) {
    const attributes = match[1];
    const inner = match[2];
    const dataLink = /(?:^|\s)data-link\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attributes);
    let raw = "";
    if (dataLink) {
      raw = dataLink[1] ?? dataLink[2] ?? dataLink[3] ?? "";
    } else if (/(?:^|\s)class\s*=\s*(?:"[^"]*\bwikilink\b[^"]*"|'[^']*\bwikilink\b[^']*')/i.test(attributes)) {
      raw = inner.replace(/<[^>]*>/g, "");
    }
    const target = decodeHtmlEntities(raw).trim();
    if (target) targets.push(target);
    match = anchor.exec(html);
  }
  return targets;
}

function blockHtmlSnippets(note: Note): string[] {
  const snippets: string[] = [];
  for (const block of note.blocks || []) {
    if (block.type === "tasks") {
      for (const item of block.items || []) snippets.push(item.html || "");
    } else if ("html" in block && typeof block.html === "string") {
      snippets.push(block.html);
    }
  }
  return snippets;
}

function displayTitle(title: string | undefined): string {
  return String(title || "").trim() || t("未命名笔记");
}

function tagsOf(note: Note): string[] {
  const tags = String(note.tag || "")
    .split(/\s*·\s*/)
    .map((tag) => tag.trim().replace(/^#/, ""))
    .filter(Boolean);
  return tags.length ? tags : ["未分组"];
}

function kindOf(note: Note): GraphNodeKind {
  const tags = tagsOf(note);
  if (tags.includes("记录") || tags.includes("日志")) return "log";
  if (note.folder === "projects" || tags.includes("项目")) return "project";
  return "knowledge";
}

interface RealEdge {
  a: number;
  b: number;
  type: string;
}

interface RealSlice {
  nodes: GraphNode[];
  edges: RealEdge[];
}

function createNode(note: Note, archived: boolean, broken = false): GraphNode {
  if (broken) {
    return {
      id: `unresolved:${normalizeTitleKey(note.title)}`,
      title: displayTitle(note.title),
      tags: [UNRESOLVED_GROUP],
      degree: 0,
      isolated: false,
      isFocus: false,
      isHot: false,
      broken: true,
      archived: false,
      kind: "unresolved",
      group: UNRESOLVED_GROUP,
      openable: false,
    };
  }
  const tags = tagsOf(note);
  return {
    id: note.id,
    title: displayTitle(note.title),
    tags,
    degree: 0,
    isolated: true,
    isFocus: false,
    isHot: false,
    broken: false,
    archived,
    kind: kindOf(note),
    group: tags[0] || "未分组",
    noteId: note.id,
    openable: !archived,
  };
}

function buildRealSlice(
  notes: Record<string, Note> | undefined,
  archivedNotes: Record<string, Note> | undefined,
): RealSlice {
  const nodes: GraphNode[] = [];
  const byId = new Map<string, number>();
  const activeList = Object.values(notes || {});
  const archivedList = Object.values(archivedNotes || {});
  for (const note of activeList) {
    const idKey = normalizeNoteIdKey(note?.id || "");
    if (!idKey || byId.has(idKey)) continue;
    byId.set(idKey, nodes.length);
    nodes.push(createNode(note, false));
  }
  for (const note of archivedList) {
    const idKey = normalizeNoteIdKey(note?.id || "");
    if (!idKey || byId.has(idKey)) continue;
    byId.set(idKey, nodes.length);
    nodes.push(createNode(note, true));
  }

  const byTitle = new Map<string, number>();
  nodes.forEach((node, index) => {
    const key = normalizeTitleKey(node.title);
    if (key && !byTitle.has(key)) byTitle.set(key, index);
  });
  const unresolvedByTitle = new Map<string, number>();
  const unresolvedIndex = (rawTitle: string): number => {
    const key = normalizeTitleKey(rawTitle);
    if (!key) return -1;
    const existing = unresolvedByTitle.get(key);
    if (existing !== undefined) return existing;
    const index = nodes.length;
    unresolvedByTitle.set(key, index);
    nodes.push(createNode({ title: rawTitle } as Note, false, true));
    return index;
  };
  const resolveTargetIndex = (title: string): number | undefined => {
    const identity = noteIdFromLinkTarget(title);
    if (identity) return byId.get(identity);
    return byTitle.get(normalizeTitleKey(title));
  };

  const edgesByPair = new Map<string, RealEdge>();
  const addEdge = (a: number, b: number, type: string) => {
    if (a < 0 || b < 0 || a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const existing = edgesByPair.get(key);
    if (!existing) {
      edgesByPair.set(key, { a, b, type });
    } else if (type.includes("块引用") && !existing.type.includes("块引用")) {
      existing.type = type;
    }
  };

  for (const [noteIndex, note] of activeList.entries()) {
    const sourceIndex = byId.get(normalizeNoteIdKey(note.id)) ?? noteIndex;
    if (nodes[sourceIndex]?.id !== note.id) continue;
    for (const html of blockHtmlSnippets(note)) {
      for (const target of extractLinkTargetsFromHtml(html)) {
        const title = linkTargetTitle(target);
        if (!title) {
          // A bare `#heading` / `#^block` anchor stays inside this note.
          addEdge(sourceIndex, sourceIndex, "引用");
          continue;
        }
        const targetIndex = resolveTargetIndex(title);
        if (targetIndex === undefined) addEdge(sourceIndex, unresolvedIndex(title), "未解析引用");
        else addEdge(sourceIndex, targetIndex, "引用");
      }
    }
    for (const backlink of note.backlinks || []) {
      const incoming = normalizeTitleKey(String(backlink.source || ""));
      if (!incoming) continue;
      const sourceNodeIndex = byTitle.get(incoming);
      if (sourceNodeIndex === undefined) addEdge(unresolvedIndex(backlink.source || ""), sourceIndex, "未解析反向链接");
      else addEdge(sourceNodeIndex, sourceIndex, String(backlink.type || "引用"));
    }
  }
  // Archived notes are part of the full library too. Their own outgoing
  // links and backlinks stay visible when they are present in memory.
  for (const note of archivedList) {
    const sourceIndex = byId.get(normalizeNoteIdKey(note.id));
    if (sourceIndex === undefined) continue;
    for (const html of blockHtmlSnippets(note)) {
      for (const target of extractLinkTargetsFromHtml(html)) {
        const title = linkTargetTitle(target);
        if (!title) {
          addEdge(sourceIndex, sourceIndex, "引用");
          continue;
        }
        const targetIndex = resolveTargetIndex(title);
        if (targetIndex === undefined) addEdge(sourceIndex, unresolvedIndex(title), "未解析引用");
        else addEdge(sourceIndex, targetIndex, "引用");
      }
    }
    for (const backlink of note.backlinks || []) {
      const incoming = normalizeTitleKey(String(backlink.source || ""));
      if (!incoming) continue;
      const sourceNodeIndex = byTitle.get(incoming);
      if (sourceNodeIndex === undefined) addEdge(unresolvedIndex(backlink.source || ""), sourceIndex, "未解析反向链接");
      else addEdge(sourceNodeIndex, sourceIndex, String(backlink.type || "引用"));
    }
  }

  const edges = [...edgesByPair.values()];
  for (const edge of edges) {
    nodes[edge.a].degree += 1;
    nodes[edge.b].degree += 1;
  }
  for (const node of nodes) {
    node.isolated = node.degree === 0;
    node.isHot = node.degree >= 4;
    if (node.broken) node.isolated = false;
  }
  return { nodes, edges };
}

interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

/**
 * Deterministic tag-cluster coordinates for larger real libraries. Linked
 * nodes are then relaxed toward each other. Everything stays inside a compact
 * world sphere so the existing Canvas camera/culling can render it without
 * layout work on the animation path. There are no synthetic nodes here.
 */
function clusteredWorldCoords(
  nodes: readonly GraphNode[],
  edgeA: Int32Array,
  edgeB: Int32Array,
): Float32Array {
  const count = nodes.length;
  if (count === 0) return new Float32Array(0);
  if (count === 1) return new Float32Array([0, 0, 0]);
  const groups = new Map<string, number[]>();
  nodes.forEach((node, index) => {
    const name = String(node.broken ? UNRESOLVED_GROUP : node.tags[0] || "未分组").trim() || "未分组";
    const list = groups.get(name);
    if (list) list.push(index);
    else groups.set(name, [index]);
  });
  const groupNames = [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const positions: WorldPoint[] = Array.from({ length: count }, () => ({ x: 0, y: 0, z: 0 }));
  const groupCount = groupNames.length;
  const anchorRadius = groupCount <= 1 ? 0 : Math.min(104, 42 + groupCount * 5);
  groupNames.forEach((name, groupIndex) => {
    const y = groupCount <= 1 ? 0 : 1 - (2 * (groupIndex + 0.5)) / groupCount;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = groupIndex * GRAPH_GOLDEN_ANGLE + 0.6;
    const ax = Math.cos(theta) * ring * anchorRadius;
    const ay = y * anchorRadius * 0.86;
    const az = Math.sin(theta) * ring * anchorRadius;
    const members = (groups.get(name) || []).slice().sort((a, b) => (nodes[a].id < nodes[b].id ? -1 : nodes[a].id > nodes[b].id ? 1 : 0));
    const memberCount = members.length;
    const spread = memberCount <= 1 ? 0 : Math.min(76, 24 + Math.sqrt(memberCount) * 13);
    members.forEach((index, rank) => {
      let ox = 0;
      let oy = 0;
      let oz = 0;
      if (spread > 0) {
        const ly = memberCount === 1 ? 0 : (1 - (2 * (rank + 0.5)) / memberCount) * spread * 0.82;
        const localRing = Math.sqrt(Math.max(0, spread * spread - ly * ly));
        const angle = rank * GRAPH_GOLDEN_ANGLE + groupIndex * 1.37;
        ox = Math.cos(angle) * localRing;
        oy = ly;
        oz = Math.sin(angle) * localRing;
      }
      positions[index] = { x: ax + ox, y: ay + oy, z: az + oz };
    });
  });
  // A few cheap spring passes keep linked notes visually close. Displacement
  // is averaged per endpoint degree and anchored to the initial tag-cluster
  // position: a hub with hundreds of leaves must not accumulate hundreds of
  // spring impulses (which used to throw it out of the cloud and collapse all
  // leaves onto one point). The anchor also prevents plain spring collapse.
  const basePositions: WorldPoint[] = positions.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const degree = new Uint32Array(count);
  for (let edge = 0; edge < edgeA.length; edge += 1) {
    const a = edgeA[edge];
    const b = edgeB[edge];
    if (a < 0 || b < 0 || a >= count || b >= count || a === b) continue;
    degree[a] += 1;
    degree[b] += 1;
  }
  const iterations = 24;
  const spring = 0.085;
  const anchor = 0.16;
  const maxStep = 24;
  for (let step = 0; step < iterations; step += 1) {
    const delta = new Float64Array(count * 3);
    for (let edge = 0; edge < edgeA.length; edge += 1) {
      const a = edgeA[edge];
      const b = edgeB[edge];
      if (a < 0 || b < 0 || a >= count || b >= count || a === b) continue;
      const pa = positions[a];
      const pb = positions[b];
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dz = pb.z - pa.z;
      delta[a * 3] += dx * spring;
      delta[a * 3 + 1] += dy * spring;
      delta[a * 3 + 2] += dz * spring;
      delta[b * 3] -= dx * spring;
      delta[b * 3 + 1] -= dy * spring;
      delta[b * 3 + 2] -= dz * spring;
    }
    for (let index = 0; index < count; index += 1) {
      const p = positions[index];
      const base = basePositions[index];
      const normalize = degree[index] > 0 ? 1 / degree[index] : 0;
      const mx = delta[index * 3] * normalize + (base.x - p.x) * anchor;
      const my = delta[index * 3 + 1] * normalize + (base.y - p.y) * anchor;
      const mz = delta[index * 3 + 2] * normalize + (base.z - p.z) * anchor;
      p.x += Math.max(-maxStep, Math.min(maxStep, mx));
      p.y += Math.max(-maxStep, Math.min(maxStep, my));
      p.z += Math.max(-maxStep, Math.min(maxStep, mz));
    }
  }
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of positions) {
    cx += p.x;
    cy += p.y;
    cz += p.z;
  }
  cx /= count;
  cy /= count;
  cz /= count;
  let maxRadius = 0;
  for (const p of positions) {
    p.x -= cx;
    p.y -= cy;
    p.z -= cz;
    maxRadius = Math.max(maxRadius, Math.hypot(p.x, p.y, p.z));
  }
  const output = new Float32Array(count * 3);
  // Normalise both ways: spring relaxation must not collapse a real graph to
  // a point, while the camera still expects the compact sparse-world scale.
  const scale = maxRadius > 1e-4 ? GRAPH_SMALL_WORLD_SCALE / maxRadius : 1;
  positions.forEach((p, index) => {
    // A zero coordinate at the centroid is valid; tiny deterministic jitter
    // keeps coincident nodes separable for picking without affecting layout.
    const jitter = (p.x === 0 && p.y === 0 && p.z === 0) ? (nodes[index].degree + 1) * 0.01 : 0;
    output[index * 3] = p.x * scale + jitter;
    output[index * 3 + 1] = p.y * scale;
    output[index * 3 + 2] = p.z * scale;
  });
  return output;
}

function buildFreePositions(nodes: readonly GraphNode[], edgeA: Int32Array, edgeB: Int32Array): Float32Array {
  const count = nodes.length;
  if (count === 0) return new Float32Array(0);
  // Sparse views (<250 visible nodes) are solved once by getCoords and cached
  // per view. Do not run the same 260-step solver here a second time.
  if (count < GRAPH_SPARSE_THRESHOLD) return new Float32Array(count * 3);
  if (count <= GRAPH_FORCE_SOLVER_LIMIT) {
    const raw = freeChainCoords(nodes, edgeA, edgeB);
    for (let index = 0; index < raw.length; index += 1) raw[index] *= GRAPH_SMALL_WORLD_SCALE;
    return raw;
  }
  return clusteredWorldCoords(nodes, edgeA, edgeB);
}

export function buildGraphDataset(
  notes: Record<string, Note>,
  archivedNotes: Record<string, Note> = {},
): GraphDataset {
  const real = buildRealSlice(notes || {}, archivedNotes || {});
  const nodes = real.nodes;
  const edgeA = new Int32Array(real.edges.length);
  const edgeB = new Int32Array(real.edges.length);
  real.edges.forEach((edge, index) => {
    edgeA[index] = edge.a;
    edgeB[index] = edge.b;
  });
  const freePositions = buildFreePositions(nodes, edgeA, edgeB);
  return {
    nodes,
    edgeA,
    edgeB,
    realEdgeTypes: real.edges.map((edge) => edge.type),
    realEdgeCount: real.edges.length,
    freePositions,
    brokenCount: nodes.reduce((total, node) => total + (node.broken ? 1 : 0), 0),
  };
}

function normalizedGraphPath(value: string | null | undefined): string {
  return String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .toLowerCase();
}

/**
 * Build the same real graph dataset from the backend's core link graph.
 * Metadata already in memory supplies node titles, tags, folders and archived
 * state; the backend supplies link edges and unresolved targets, so no note
 * body has to be loaded into the renderer. Standard Markdown links stay out to
 * preserve the desktop graph's wiki-link semantics.
 */
function buildRealSliceFromLinkGraph(
  notes: Record<string, Note> | undefined,
  archivedNotes: Record<string, Note> | undefined,
  linkGraph: BackendLinkGraph,
): RealSlice {
  const nodes: GraphNode[] = [];
  const byId = new Map<string, number>();
  const byPath = new Map<string, number>();
  const activeList = Object.values(notes || {});
  const archivedList = Object.values(archivedNotes || {});
  const pushNode = (note: Note, archived: boolean) => {
    const idKey = normalizeNoteIdKey(note?.id || "");
    if (!idKey || byId.has(idKey)) return;
    byId.set(idKey, nodes.length);
    const path = normalizedGraphPath(note.path);
    if (path && !byPath.has(path)) byPath.set(path, nodes.length);
    nodes.push(createNode(note, archived));
  };
  for (const note of activeList) pushNode(note, false);
  for (const note of archivedList) pushNode(note, true);

  const byTitle = new Map<string, number>();
  nodes.forEach((node, index) => {
    const key = normalizeTitleKey(node.title);
    if (key && !byTitle.has(key)) byTitle.set(key, index);
  });
  const unresolvedByTitle = new Map<string, number>();
  const unresolvedIndex = (rawTitle: string): number => {
    const key = normalizeTitleKey(rawTitle);
    if (!key) return -1;
    const existing = unresolvedByTitle.get(key);
    if (existing !== undefined) return existing;
    const index = nodes.length;
    unresolvedByTitle.set(key, index);
    nodes.push(createNode({ title: rawTitle } as Note, false, true));
    return index;
  };

  const edgesByPair = new Map<string, RealEdge>();
  const addEdge = (a: number, b: number, type: string) => {
    if (a < 0 || b < 0 || a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const existing = edgesByPair.get(key);
    if (!existing) {
      edgesByPair.set(key, { a, b, type });
    } else if (type.includes("块引用") && !existing.type.includes("块引用")) {
      existing.type = type;
    }
  };

  const ordered = [...(linkGraph.links || [])].sort((left, right) => {
    const bySource = normalizedGraphPath(left.source_path).localeCompare(
      normalizedGraphPath(right.source_path),
    );
    return bySource || left.span_start - right.span_start;
  });
  for (const link of ordered) {
    if (link.kind !== "wikilink" && link.kind !== "block_ref" && link.kind !== "embed") continue;
    let sourceIndex = byPath.get(normalizedGraphPath(link.source_path));
    if (sourceIndex === undefined && link.source_id) {
      sourceIndex = byId.get(normalizeNoteIdKey(link.source_id));
    }
    if (sourceIndex === undefined) continue;
    const targetPath = normalizedGraphPath(link.target_path);
    const targetIndex = targetPath ? byPath.get(targetPath) : undefined;
    const targetTitle = String(link.target_note || "").trim();
    if (targetIndex !== undefined) {
      addEdge(sourceIndex, targetIndex, "引用");
      continue;
    }
    if (!targetTitle) continue;
    // A resolved target path outside the managed notes map (for example an
    // unmanaged file the bootstrap skipped) is just as unreachable in the UI
    // as a missing target, so it keeps the ghost-node behaviour.
    const ghost = unresolvedIndex(targetTitle);
    if (ghost !== undefined) addEdge(sourceIndex, ghost, "未解析引用");
  }

  const edges = [...edgesByPair.values()];
  for (const edge of edges) {
    nodes[edge.a].degree += 1;
    nodes[edge.b].degree += 1;
  }
  for (const node of nodes) {
    node.isolated = node.degree === 0;
    node.isHot = node.degree >= 4;
    if (node.broken) node.isolated = false;
  }
  return { nodes, edges };
}

export function buildGraphDatasetFromLinkGraph(
  notes: Record<string, Note>,
  archivedNotes: Record<string, Note>,
  linkGraph: BackendLinkGraph,
): GraphDataset {
  const real = buildRealSliceFromLinkGraph(notes || {}, archivedNotes || {}, linkGraph);
  const nodes = real.nodes;
  const edgeA = new Int32Array(real.edges.length);
  const edgeB = new Int32Array(real.edges.length);
  real.edges.forEach((edge, index) => {
    edgeA[index] = edge.a;
    edgeB[index] = edge.b;
  });
  const freePositions = buildFreePositions(nodes, edgeA, edgeB);
  return {
    nodes,
    edgeA,
    edgeB,
    realEdgeTypes: real.edges.map((edge) => edge.type),
    realEdgeCount: real.edges.length,
    freePositions,
    brokenCount: nodes.reduce((total, node) => total + (node.broken ? 1 : 0), 0),
  };
}

export interface GraphViewOptions {
  showIsolated: boolean;
  showBroken: boolean;
  focusId: string | null;
}

/** Incident links that remain visible when unresolved ghost links are hidden. */
export function visibleNodeDegree(dataset: GraphDataset, nodeIndex: number, showBroken: boolean): number {
  const node = dataset.nodes[nodeIndex];
  if (!node || (node.broken && !showBroken)) return 0;
  let degree = 0;
  for (let edge = 0; edge < dataset.edgeA.length; edge += 1) {
    const a = dataset.edgeA[edge];
    const b = dataset.edgeB[edge];
    if (a !== nodeIndex && b !== nodeIndex) continue;
    const other = a === nodeIndex ? b : a;
    if (other === nodeIndex) continue;
    if (!showBroken && dataset.nodes[other]?.broken) continue;
    degree += 1;
  }
  return degree;
}

/**
 * Filter the real dataset for display without mutating it. `showIsolated`
 * includes/excludes zero-link notes; `showBroken` includes/excludes unresolved
 * ghost nodes and their edges. `focusId` only marks the current note inside
 * the full-library view; it never narrows the range. Degrees/hot status are
 * recalculated against the visible edges so hiding broken links does not leave
 * a stale degree label behind.
 */
export function buildGraphViewData(dataset: GraphDataset, options: GraphViewOptions): GraphViewData {
  const { showIsolated, showBroken, focusId } = options;
  const total = dataset.nodes.length;
  const remap = new Int32Array(total).fill(-1);
  const visibleNodes: GraphNode[] = [];
  const originalIndexes: number[] = [];
  let hiddenIsolated = 0;
  let hiddenBroken = 0;
  const allowed = new Uint8Array(total);
  for (let index = 0; index < total; index += 1) {
    const node = dataset.nodes[index];
    if (node.broken && !showBroken) {
      hiddenBroken += 1;
      continue;
    }
    allowed[index] = 1;
  }
  // Isolation must be judged after removing hidden broken edges: a real note
  // whose only links pointed at unresolved references becomes isolated when
  // "显示断链/未解析引用" is off, and must leave the view when isolated notes
  // are hidden too.
  const effectiveDegree = new Uint32Array(total);
  for (let edge = 0; edge < dataset.edgeA.length; edge += 1) {
    const a = dataset.edgeA[edge];
    const b = dataset.edgeB[edge];
    if (!allowed[a] || !allowed[b] || a === b) continue;
    effectiveDegree[a] += 1;
    effectiveDegree[b] += 1;
  }
  for (let index = 0; index < total; index += 1) {
    if (!allowed[index]) continue;
    if (!showIsolated && effectiveDegree[index] === 0) {
      hiddenIsolated += 1;
      continue;
    }
    remap[index] = visibleNodes.length;
    const node = dataset.nodes[index];
    const isFocus = focusId !== null && node.id === focusId;
    visibleNodes.push(isFocus === node.isFocus ? node : { ...node, isFocus });
    originalIndexes.push(index);
  }

  const keptEdgeA: number[] = [];
  const keptEdgeB: number[] = [];
  const visibleDegree = new Uint32Array(visibleNodes.length);
  for (let edge = 0; edge < dataset.edgeA.length; edge += 1) {
    const a = remap[dataset.edgeA[edge]];
    if (a < 0) continue;
    const b = remap[dataset.edgeB[edge]];
    if (b < 0) continue;
    keptEdgeA.push(a);
    keptEdgeB.push(b);
    visibleDegree[a] += 1;
    visibleDegree[b] += 1;
  }
  const nodes = visibleNodes.map((node, index) => {
    const degree = visibleDegree[index];
    const isolated = degree === 0;
    const isHot = degree >= 4;
    if (node.degree === degree && node.isolated === isolated && node.isHot === isHot) return node;
    return { ...node, degree, isolated, isHot };
  });
  const visibleBroken = nodes.reduce((sum, node) => sum + (node.broken ? 1 : 0), 0);

  const indexById = new Map<string, number>();
  nodes.forEach((node, index) => indexById.set(node.id, index));
  const order: number[] = new Array(nodes.length);
  for (let index = 0; index < nodes.length; index += 1) order[index] = index;
  order.sort(
    (a, b) =>
      nodes[b].degree - nodes[a].degree ||
      (nodes[a].id < nodes[b].id ? -1 : nodes[a].id > nodes[b].id ? 1 : 0),
  );

  let freeCoords: Float32Array | null = null;
  if (nodes.length >= GRAPH_SPARSE_THRESHOLD) {
    freeCoords = new Float32Array(nodes.length * 3);
    for (let index = 0; index < nodes.length; index += 1) {
      const source = originalIndexes[index] * 3;
      freeCoords[index * 3] = dataset.freePositions[source];
      freeCoords[index * 3 + 1] = dataset.freePositions[source + 1];
      freeCoords[index * 3 + 2] = dataset.freePositions[source + 2];
    }
  }

  return {
    nodes,
    indexById,
    edgeA: Int32Array.from(keptEdgeA),
    edgeB: Int32Array.from(keptEdgeB),
    edgeCount: keptEdgeA.length,
    keyboardOrder: order.map((index) => nodes[index].id),
    hottestIndex: order.length ? order[0] : -1,
    totalNodes: nodes.length,
    hiddenIsolated,
    hiddenBroken,
    brokenCount: visibleBroken,
    freeCoords,
  };
}

/** Neighbour ids of one node inside a view (used by the inspector + blur set). */
export function neighborIds(view: GraphViewData, nodeIndex: number): string[] {
  const ids: string[] = [];
  const edgeA = view.edgeA;
  const edgeB = view.edgeB;
  for (let edge = 0; edge < edgeA.length; edge += 1) {
    if (edgeA[edge] === nodeIndex) ids.push(view.nodes[edgeB[edge]].id);
    else if (edgeB[edge] === nodeIndex) ids.push(view.nodes[edgeA[edge]].id);
  }
  return ids;
}
