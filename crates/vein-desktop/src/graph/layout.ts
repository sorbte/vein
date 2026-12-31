import type { CameraState, GraphMode, GraphNode, GraphViewData, VisiblePoint } from "./types";

/**
 * Pure camera, projection, picking and layout math for the graph.
 *
 * This module only imports types so it can be executed directly by Node's
 * test runner (type stripping) without a bundler. The constants and formulas
 * mirror the latest design prototype: free-chain 3D star map. 经典星团 uses the
 * original spherical local preview; 无界漫游 clips by the viewport window. Both
 * respect the configured node limit and 81 camera-relative dust motes.
 */

export const GRAPH_TAU = Math.PI * 2;
export const GRAPH_INITIAL_YAW = -0.3;
export const GRAPH_INITIAL_PITCH = 0.17;
export const GRAPH_MAX_PITCH = 1.256637;
export const GRAPH_ZOOM_MIN = 0.6;
export const GRAPH_ZOOM_MAX = 3.0;
export const GRAPH_ZOOM_STEP = 1.25;
export const GRAPH_FOCUS_BLUR = 6;
export const GRAPH_PREVIEW_CULL_RADIUS = 420;
export const GRAPH_MAX_NODES_DEFAULT = 200;
export const GRAPH_MAX_NODES_MIN = 1;
export const GRAPH_MAX_NODES_MAX = 5000;
export const GRAPH_SMALL_WORLD_SCALE = 225;
export const GRAPH_DUST_WORLD_SCALE = 290;
export const GRAPH_DUST_COUNT = 81;
export const GRAPH_MODE_CLASSIC: GraphMode = "classic";
export const GRAPH_MODE_WANDER: GraphMode = "wander";

const GRAPH_PREVIEW_COLUMNS = 5;
const GRAPH_PREVIEW_ROWS = 5;
const GRAPH_PREVIEW_LAYERS = 4;
const GRAPH_PREVIEW_CELL = 640;
const GRAPH_PAN_MARGIN = 260;

const GRAPH_ANCHOR_RADIUS = 0.86;
const GRAPH_ANCHOR_Y_SQUASH = 0.84;
const GRAPH_ANCHOR_Z = [0.42, -0.29, 0.2, -0.35, 0.06];

const GRAPH_FORCE = {
  iterations: 260,
  anchorPull: 0.085,
  repulsion: 0.0045,
  repulsionSoft: 0.03,
  edgeLength: 0.5,
  edgePull: 0.03,
  maxStep: 0.035,
  cloudRadius: 1.12,
  groupSpread: 0.36,
  goldenAngle: 2.3999632,
  jitter: 0.1,
} as const;

/** Keep persisted or user-entered limits inside the supported integer range. */
export function normalizeGraphMaxNodes(value: unknown): number {
  if (typeof value !== "number" && typeof value !== "string") return GRAPH_MAX_NODES_DEFAULT;
  if (typeof value === "string" && value.trim() === "") return GRAPH_MAX_NODES_DEFAULT;
  const numeric = typeof value === "number" ? value : Number(value.trim());
  if (!Number.isFinite(numeric)) return GRAPH_MAX_NODES_DEFAULT;
  return Math.min(GRAPH_MAX_NODES_MAX, Math.max(GRAPH_MAX_NODES_MIN, Math.trunc(numeric)));
}

/** Strict validity check for a persisted / submitted limit (unlike clamping). */
export function isValidGraphMaxNodes(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= GRAPH_MAX_NODES_MIN &&
    value <= GRAPH_MAX_NODES_MAX
  );
}

export function normalizeGraphMode(value: unknown): GraphMode {
  return value === GRAPH_MODE_WANDER ? GRAPH_MODE_WANDER : GRAPH_MODE_CLASSIC;
}

/** Strict validity check for a persisted graph interaction mode. */
export function isValidGraphMode(value: unknown): value is GraphMode {
  return value === GRAPH_MODE_CLASSIC || value === GRAPH_MODE_WANDER;
}

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return GRAPH_ZOOM_MIN;
  return Math.min(GRAPH_ZOOM_MAX, Math.max(GRAPH_ZOOM_MIN, value));
}

export function clampPitch(value: number): number {
  return Math.max(-GRAPH_MAX_PITCH, Math.min(GRAPH_MAX_PITCH, value));
}

/** Deterministic 64-bit hash reduced to a uniform [0, 1) unit value. */
export function hashUnit64(text: string, salt: number): number {
  let hash = BigInt.asUintN(64, 0xcbf29ce484222325n ^ BigInt(salt));
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index) & 0xff);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  hash ^= hash >> 30n;
  hash = BigInt.asUintN(64, hash * 0xbf58476d1ce4e5b9n);
  hash ^= hash >> 27n;
  hash = BigInt.asUintN(64, hash * 0x94d049bb133111ebn);
  hash ^= hash >> 31n;
  return Number((hash >> 40n) & 0xffffffffn) / 16777216;
}

function graphGroupAnchor(slot: number, slots: number): [number, number, number] {
  const angle = Math.PI / 4 + (GRAPH_TAU * slot) / slots;
  return [
    Math.cos(angle) * GRAPH_ANCHOR_RADIUS,
    Math.sin(angle) * GRAPH_ANCHOR_RADIUS * GRAPH_ANCHOR_Y_SQUASH,
    GRAPH_ANCHOR_Z[slot % GRAPH_ANCHOR_Z.length],
  ];
}

/**
 * Sparse graphs (fewer than 250 visible nodes) use this deterministic, lightly
 * force-directed "自由链式" solver before being scaled into world units.
 * Larger real graphs already carry coordinates from dataset.ts and never run
 * this O(n²) solver on the animation path.
 */
export function freeChainCoords(
  nodes: readonly GraphNode[],
  edgeA: Int32Array,
  edgeB: Int32Array,
): Float32Array {
  const count = nodes.length;
  if (count === 0) return new Float32Array(0);
  if (count === 1) return new Float32Array([0, 0, 0]);
  const groupFor = nodes.map((node) => (node.tags[0] || "未分组").trim().replace(/^#/, "").toLowerCase() || "未分组");
  const groups = [...new Set(groupFor)].sort();
  const slots = Math.min(groups.length, GRAPH_ANCHOR_Z.length);
  const target: Array<[number, number, number]> = Array.from({ length: count }, () => [0, 0, 0]);
  groups.forEach((group, groupIndex) => {
    const anchor = groups.length === 1 ? [0, 0, 0] : graphGroupAnchor(groupIndex % slots, slots);
    const members = nodes
      .map((node, index) => ({ id: node.id, index }))
      .filter((entry) => groupFor[entry.index] === group)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const memberCount = members.length;
    members.forEach(({ index }, rank) => {
      let offset: [number, number, number] = [0, 0, 0];
      if (memberCount > 1) {
        const fraction = (rank + 0.5) / memberCount;
        const yOffset = (1 - 2 * fraction) * GRAPH_FORCE.groupSpread * 0.95;
        const ring = Math.sqrt(Math.max(0, GRAPH_FORCE.groupSpread * GRAPH_FORCE.groupSpread - yOffset * yOffset));
        const angle = rank * GRAPH_FORCE.goldenAngle + groupIndex * 1.37;
        offset = [Math.cos(angle) * ring, yOffset, Math.sin(angle) * ring];
      }
      target[index] = [anchor[0] + offset[0], anchor[1] + offset[1], anchor[2] + offset[2]];
    });
  });
  const order = nodes.map((node, index) => ({ id: node.id, index })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const positions: Array<[number, number, number]> = Array.from({ length: count }, () => [0, 0, 0]);
  for (const { id, index } of order) {
    positions[index] = [
      target[index][0] + (hashUnit64(id, 131) - 0.5) * GRAPH_FORCE.jitter,
      target[index][1] + (hashUnit64(id, 137) - 0.5) * GRAPH_FORCE.jitter,
      target[index][2] + (hashUnit64(id, 139) - 0.5) * GRAPH_FORCE.jitter,
    ];
  }
  const links: Array<[number, number]> = [];
  for (let edge = 0; edge < edgeA.length; edge += 1) {
    const from = edgeA[edge];
    const to = edgeB[edge];
    if (from >= 0 && to >= 0 && from < count && to < count && from !== to) links.push([from, to]);
  }
  const iterations = GRAPH_FORCE.iterations;
  for (let step = 0; step < iterations; step += 1) {
    const alpha = 1 - (0.92 * step) / iterations;
    const forces: Array<[number, number, number]> = Array.from({ length: count }, () => [0, 0, 0]);
    for (const { index } of order) {
      for (let axis = 0; axis < 3; axis += 1) {
        forces[index][axis] += (target[index][axis] - positions[index][axis]) * GRAPH_FORCE.anchorPull * alpha;
      }
    }
    for (let p = 0; p < order.length; p += 1) {
      for (let q = p + 1; q < order.length; q += 1) {
        const a = order[p].index;
        const b = order[q].index;
        const delta = [
          positions[a][0] - positions[b][0],
          positions[a][1] - positions[b][1],
          positions[a][2] - positions[b][2],
        ];
        const distanceSq = delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2];
        const distance = Math.max(Math.sqrt(distanceSq), 1e-4);
        const magnitude = (GRAPH_FORCE.repulsion * alpha) / (distanceSq + GRAPH_FORCE.repulsionSoft);
        for (let axis = 0; axis < 3; axis += 1) {
          const force = (delta[axis] / distance) * magnitude;
          forces[a][axis] += force;
          forces[b][axis] -= force;
        }
      }
    }
    for (const [a, b] of links) {
      const delta = [
        positions[b][0] - positions[a][0],
        positions[b][1] - positions[a][1],
        positions[b][2] - positions[a][2],
      ];
      const distanceSq = delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2];
      const distance = Math.max(Math.sqrt(distanceSq), 1e-4);
      const magnitude = (GRAPH_FORCE.edgePull * (distance - GRAPH_FORCE.edgeLength) * alpha) / distance;
      for (let axis = 0; axis < 3; axis += 1) {
        const force = delta[axis] * magnitude;
        forces[a][axis] += force;
        forces[b][axis] -= force;
      }
    }
    for (const { index } of order) {
      for (let axis = 0; axis < 3; axis += 1) {
        const stepValue = Math.max(-GRAPH_FORCE.maxStep, Math.min(GRAPH_FORCE.maxStep, forces[index][axis]));
        positions[index][axis] += stepValue;
      }
    }
  }
  const centroid = [0, 0, 0];
  for (const position of positions) {
    for (let axis = 0; axis < 3; axis += 1) centroid[axis] += position[axis] / count;
  }
  let maxRadius = 0;
  for (const position of positions) {
    let radiusSq = 0;
    for (let axis = 0; axis < 3; axis += 1) {
      position[axis] -= centroid[axis];
      radiusSq += position[axis] * position[axis];
    }
    maxRadius = Math.max(maxRadius, Math.sqrt(radiusSq));
  }
  if (maxRadius > 1e-4) {
    const scale = GRAPH_FORCE.cloudRadius / maxRadius;
    for (const position of positions) {
      for (let axis = 0; axis < 3; axis += 1) position[axis] *= scale;
    }
  }
  const output = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    output[index * 3] = positions[index][0];
    output[index * 3 + 1] = positions[index][1];
    output[index * 3 + 2] = positions[index][2];
  }
  return output;
}

interface CoordCache {
  sparseFree?: Float32Array;
}

const coordCache = new WeakMap<GraphViewData, CoordCache>();

/** Free-chain world coordinates for a view, cached per view object. */
export function getCoords(view: GraphViewData): Float32Array {
  if (view.freeCoords) return view.freeCoords;
  let cache = coordCache.get(view);
  if (!cache) {
    cache = {};
    coordCache.set(view, cache);
  }
  if (!cache.sparseFree) {
    const raw = freeChainCoords(view.nodes, view.edgeA, view.edgeB);
    const scaled = new Float32Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) scaled[index] = raw[index] * GRAPH_SMALL_WORLD_SCALE;
    cache.sparseFree = scaled;
  }
  return cache.sparseFree;
}

/** Reset target for double-click / recentering in the fixed free-chain layout. */
export function homeCamera(view: GraphViewData, coords: Float32Array): CameraState {
  if (view.freeCoords && view.hottestIndex >= 0) {
    const offset = view.hottestIndex * 3;
    return { x: coords[offset], y: coords[offset + 1], z: coords[offset + 2] };
  }
  return { x: 0, y: 0, z: 0 };
}

export interface ProjectOptions {
  width: number;
  height: number;
  yaw: number;
  pitch: number;
  zoom: number;
  cam: CameraState;
  /** Ids of the selected/keyboard/hover node that must survive the configured cap. */
  priorityIds?: readonly string[];
  /** "classic" culls by the 420-unit sphere; "wander" clips by the window. */
  mode?: GraphMode;
}

/**
 * 无界漫游: the viewport window itself is the cull boundary. Project nodes in
 * interaction/degree priority order, keeping the first `cap` that land inside
 * the padded window; the rest stay hidden outside the window until panning
 * brings them back. No world-space sphere or camera clamp is applied.
 */
function projectWindowPoints(
  view: GraphViewData,
  coords: Float32Array,
  options: ProjectOptions,
  cap: number,
): VisiblePoint[] {
  const { width, height, yaw, pitch, zoom, cam } = options;
  const nodes = view.nodes;
  const count = nodes.length;
  if (count === 0 || width < 2 || height < 2) return [];
  if (coords.length < count * 3) return [];
  const safeCap = normalizeGraphMaxNodes(cap);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const base = (Math.min(width, height) / 800) * zoom;
  const margin = 60;
  const points: VisiblePoint[] = [];
  const chosen = new Set<number>();
  const addVisible = (index: number | undefined): void => {
    if (index === undefined || chosen.has(index) || chosen.size >= safeCap) return;
    const offset = index * 3;
    const dx = coords[offset] - cam.x;
    const dy = coords[offset + 1] - cam.y;
    const dz = coords[offset + 2] - cam.z;
    const x1 = dx * cy + dz * sy;
    const z1 = dz * cy - dx * sy;
    const y2 = dy * cx - z1 * sx;
    const z2 = dy * sx + z1 * cx;
    const perspective = 900 / Math.max(300, 900 + z2);
    const s = perspective * base;
    const px = width / 2 + x1 * s;
    const py = height / 2 + y2 * s;
    if (px < -margin || px > width + margin || py < -margin || py > height + margin) return;
    const node = nodes[index];
    const radius = (2 + Math.sqrt(node.degree || 0)) * s;
    chosen.add(index);
    points.push({ index, node, x: px, y: py, radius, depth: z2, s, perspective });
  };
  // Interaction targets first, then the current note, then degree priority.
  for (const id of options.priorityIds ?? []) {
    if (chosen.size >= safeCap) break;
    addVisible(view.indexById.get(id));
  }
  if (chosen.size < safeCap) {
    for (const id of view.keyboardOrder) {
      if (chosen.size >= safeCap) break;
      const index = view.indexById.get(id);
      if (index !== undefined && nodes[index]?.isFocus) addVisible(index);
    }
  }
  if (chosen.size < safeCap) {
    for (const id of view.keyboardOrder) {
      if (chosen.size >= safeCap) break;
      const index = view.indexById.get(id);
      if (index === undefined || chosen.has(index)) continue;
      addVisible(index);
    }
  }
  points.sort((a, b) => b.depth - a.depth);
  return points;
}

/**
 * Perspective projection with the selected mode's culling boundary. 经典星团
 * (`mode` absent or "classic") restricts to the 420-unit sphere around the
 * camera; 无界漫游 ("wander") uses the viewport window. Both apply the node cap
 * and drop points farther than 60px outside the window before depth sorting.
 */
export function projectVisiblePoints(
  view: GraphViewData,
  coords: Float32Array,
  options: ProjectOptions,
  cap: number = GRAPH_MAX_NODES_DEFAULT,
): VisiblePoint[] {
  if (options.mode === GRAPH_MODE_WANDER) return projectWindowPoints(view, coords, options, cap);
  const { width, height, yaw, pitch, zoom, cam } = options;
  const nodes = view.nodes;
  const count = nodes.length;
  if (count === 0 || width < 2 || height < 2) return [];
  if (coords.length < count * 3) return [];
  const cullRadiusSq = GRAPH_PREVIEW_CULL_RADIUS * GRAPH_PREVIEW_CULL_RADIUS;
  let candidates: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const offset = index * 3;
    const dx = coords[offset] - cam.x;
    const dy = coords[offset + 1] - cam.y;
    const dz = coords[offset + 2] - cam.z;
    if (dx * dx + dy * dy + dz * dz <= cullRadiusSq) candidates.push(index);
  }
  const safeCap = normalizeGraphMaxNodes(cap);
  if (candidates.length > safeCap) {
    // Explicit interaction targets (selected / keyboard / hover) win over the
    // current-note focus and over degree rank. This matters at cap 1: picking
    // another node from search or the inspector must keep that node visible,
    // even when it is not the highest-degree or currently focused note.
    const byId = new Map<string, number>();
    for (const index of candidates) byId.set(nodes[index].id, index);
    const chosen: number[] = [];
    const chosenSet = new Set<number>();
    const add = (index: number | undefined) => {
      if (index === undefined || chosen.length >= safeCap || chosenSet.has(index)) return;
      chosenSet.add(index);
      chosen.push(index);
    };
    for (const id of options.priorityIds ?? []) add(byId.get(id));
    const currentFocus: number[] = [];
    const rest: number[] = [];
    for (const index of candidates) {
      const node = nodes[index];
      if (chosenSet.has(index)) continue;
      if (node.isFocus) currentFocus.push(index);
      else rest.push(index);
    }
    const byPriority = (a: number, b: number) =>
      nodes[b].degree - nodes[a].degree ||
      (nodes[a].id < nodes[b].id ? -1 : nodes[a].id > nodes[b].id ? 1 : 0);
    currentFocus.sort(byPriority);
    rest.sort(byPriority);
    for (const index of currentFocus) add(index);
    for (const index of rest) add(index);
    candidates = chosen;
  }
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const base = (Math.min(width, height) / 800) * zoom;
  const points: VisiblePoint[] = [];
  for (const index of candidates) {
    const offset = index * 3;
    const dx = coords[offset] - cam.x;
    const dy = coords[offset + 1] - cam.y;
    const dz = coords[offset + 2] - cam.z;
    const x1 = dx * cy + dz * sy;
    const z1 = dz * cy - dx * sy;
    const y2 = dy * cx - z1 * sx;
    const z2 = dy * sx + z1 * cx;
    const perspective = 900 / Math.max(300, 900 + z2);
    const s = perspective * base;
    const px = width / 2 + x1 * s;
    const py = height / 2 + y2 * s;
    if (px < -60 || px > width + 60 || py < -60 || py > height + 60) continue;
    const node = nodes[index];
    const radius = (2 + Math.sqrt(node.degree || 0)) * s;
    points.push({ index, node, x: px, y: py, radius, depth: z2, s, perspective });
  }
  points.sort((a, b) => b.depth - a.depth);
  return points;
}

/** Screen-space ray pick: nearest visible point within radius + 6px. */
export function pickGraphNode(points: readonly VisiblePoint[], x: number, y: number): VisiblePoint | null {
  let best: VisiblePoint | null = null;
  let bestDistance = Infinity;
  for (const point of points) {
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance < point.radius + 6 && distance < bestDistance) {
      best = point;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Drag panning inverse-projected onto the camera plane. 经典星团 clamps to the
 * fixed world bounds; 无界漫游 leaves the camera unbounded, with only the
 * window clipping what is drawn.
 */
export function panCamera(
  cam: CameraState,
  dx: number,
  dy: number,
  options: Pick<ProjectOptions, "width" | "height" | "yaw" | "pitch" | "zoom" | "mode">,
): void {
  const { width, height, yaw, pitch, zoom } = options;
  const k = (Math.min(width, height) / 800) * zoom;
  if (k < 0.001) return;
  const x = dx / k;
  const y = dy / k;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const z1 = -y * sx;
  cam.x -= x * cy - z1 * sy;
  cam.y -= y * cx;
  cam.z -= x * sy + z1 * cy;
  if (options.mode === GRAPH_MODE_WANDER) return;
  const margin = GRAPH_PAN_MARGIN;
  const maxX = (GRAPH_PREVIEW_COLUMNS - 1) * GRAPH_PREVIEW_CELL + margin;
  const maxY = (GRAPH_PREVIEW_ROWS - 1) * GRAPH_PREVIEW_CELL + margin;
  const maxZ = (GRAPH_PREVIEW_LAYERS - 1) * GRAPH_PREVIEW_CELL + margin;
  cam.x = Math.max(-margin, Math.min(maxX, cam.x));
  cam.y = Math.max(-margin, Math.min(maxY, cam.y));
  cam.z = Math.max(-margin, Math.min(maxZ, cam.z));
}

export interface DustMote {
  x: number;
  y: number;
  z: number;
  size: number;
  alpha: number;
  /** Per-mote animation phase for 无界漫游's drift/breath. */
  phase: number;
  speed: number;
  drift: number;
  breath: number;
}

/** 81 camera-relative decorative motes (not nodes, never pickable). */
export function createDust(seed: number = 0x9e3779b9, count: number = GRAPH_DUST_COUNT): DustMote[] {
  let state = seed;
  const random = () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    x: (random() * 2 - 1) * 2.35,
    y: (random() * 2 - 1) * 1.7,
    z: (random() * 2 - 1) * 1.6,
    size: 0.5 + random(),
    alpha: 0.1 + random() * 0.22,
    phase: random() * GRAPH_TAU,
    speed: 0.38 + random() * 0.3,
    drift: 2 + random() * 3.6,
    breath: 1.1 + random() * 0.9,
  }));
}

export const GRAPH_DUST: readonly DustMote[] = createDust();
