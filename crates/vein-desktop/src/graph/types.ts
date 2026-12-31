/**
 * Shared, dependency-free types for the link-graph engine.
 *
 * Everything here is erased at compile time so the pure algorithm modules that
 * import these types can also be exercised directly by Node's test runner.
 */

export interface GraphPreferences {
  /** Maximum nodes drawn in one graph viewport (1–5000, default 200). */
  maxNodes: number;
  showIsolated: boolean;
  showBroken: boolean;
  /** Interaction mode: "classic" is the default bounded constellation. */
  mode: GraphMode;
}
export type GraphMode = "classic" | "wander";
export type ThemeName = "light" | "dark";
export type GraphNodeKind = "knowledge" | "project" | "log" | "unresolved";

export type Rgb = readonly [number, number, number];

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface GraphNode {
  id: string;
  title: string;
  tags: readonly string[];
  degree: number;
  isolated: boolean;
  isFocus: boolean;
  isHot: boolean;
  /** True for a ghost node representing an unresolved wikilink/reference. */
  broken: boolean;
  /** Archived notes are visible in the graph but cannot be opened here. */
  archived: boolean;
  kind: GraphNodeKind;
  /** Tag group that decides the anchor cluster for layout. */
  group: string;
  /** Backing note id for nodes that can be opened in the editor. */
  noteId?: string;
  openable: boolean;
}

/**
 * Full-library graph in memory, built only from the user's real notes and
 * links. Edge endpoints are numeric indexes into `nodes`. `freePositions`
 * caches world coordinates for larger real graphs; sparse graphs use the
 * deterministic force solver in layout.ts instead.
 */
export interface GraphDataset {
  nodes: GraphNode[];
  edgeA: Int32Array;
  edgeB: Int32Array;
  realEdgeTypes: readonly string[];
  realEdgeCount: number;
  freePositions: Float32Array;
  /** Number of distinct unresolved reference targets (ghost nodes). */
  brokenCount: number;
}

/**
 * The currently displayable subset of the graph (e.g. isolated notes hidden)
 * remapped so renderer arrays stay aligned with `nodes`.
 */
export interface GraphViewData {
  nodes: GraphNode[];
  indexById: Map<string, number>;
  edgeA: Int32Array;
  edgeB: Int32Array;
  edgeCount: number;
  /** Node ids by descending degree, then ascending id (keyboard navigation). */
  keyboardOrder: string[];
  hottestIndex: number;
  totalNodes: number;
  hiddenIsolated: number;
  hiddenBroken: number;
  brokenCount: number;
  /** Dense free-layout world coordinates aligned with `nodes`; null when sparse. */
  freeCoords: Float32Array | null;
}

export interface VisiblePoint {
  index: number;
  node: GraphNode;
  x: number;
  y: number;
  radius: number;
  depth: number;
  s: number;
  perspective: number;
}

export interface CameraState {
  x: number;
  y: number;
  z: number;
}

export interface DrawState {
  width: number;
  height: number;
  dpr: number;
  /** Maximum nodes the renderer may draw this frame. */
  maxNodes: number;
  mode: GraphMode;
  yaw: number;
  pitch: number;
  zoom: number;
  cam: CameraState;
  animTime: number;
  /** Time base for 无界漫游's gentle dust drift/breath (seconds). */
  dustTime: number;
  reducedMotion: boolean;
  hoverId: string;
  keyId: string;
  selectedId: string;
}

export interface GraphPalette {
  light: boolean;
  ink: Rgb;
  text: Rgb;
  edge: Rgb;
  dotIdle: Rgb;
  dotActive: Rgb;
  dotIsolated: Rgb;
  glow: Rgb;
  glowScale: number;
  labelFont: string;
  labelSize: number;
  labelSoft: Rgb;
  background: Rgb;
  ringMuted: Rgb;
  ringSelected: Rgb;
  ringFocus: Rgb;
}
