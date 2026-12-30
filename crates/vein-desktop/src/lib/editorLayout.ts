// Pure layout math shared by the editor toolbar and the rail resizers.
// Keep this module free of local runtime imports so `node --test` can load it
// directly with Node 24's type stripping.

/** Space the editor toolbar must retain before rails may consume more room. */
export const EDITOR_TOOLBAR_MIN_WIDTH = 260;

/** Fixed dimensions from the editor toolbar CSS (border-box pixels). */
export interface ToolbarMetrics {
  /** Square width of an `.editor-tool-button.editor-icon-button` (32px at medium). */
  toolWidth: number;
  /** Gap between adjacent icon buttons inside one `.editor-tool-group`. */
  groupGap: number;
  /** A `.editor-tool-sep`: 6px width plus 1px inline margin on each side. */
  separatorWidth: number;
  /** Left + right padding on `.editor-toolbar` (2px each). */
  paddingX: number;
  /** Width of the trailing "更多编辑操作" icon button. */
  overflowTriggerWidth: number;
  /** Left margin before the trailing overflow button. */
  overflowTriggerMargin: number;
}

/**
 * Fallback metrics matching the current medium-size toolbar CSS. The live
 * toolbar reads these from computed style instead of trusting literals: icon
 * buttons are `var(--control-height)` (32px, not the old 28px estimate), and
 * the 2px group gap / 8px separator / 4px total padding are CSS-owned too.
 */
export const DEFAULT_TOOLBAR_METRICS: ToolbarMetrics = {
  toolWidth: 32,
  groupGap: 2,
  separatorWidth: 8,
  paddingX: 4,
  overflowTriggerWidth: 32,
  overflowTriggerMargin: 2,
};

export type ToolbarToolId =
  | "undo"
  | "redo"
  | "clearFormat"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "quote"
  | "tasks"
  | "ul"
  | "ol"
  | "insertSecret"
  | "insertTable"
  | "insertDivider";

export interface ToolbarToolGroup {
  label: string;
  tools: readonly ToolbarToolId[];
}

// Trailing movable tools are the first to move into the overflow menu. The
// fixed block picker, heading picker, link picker and overflow trigger stay
// on the toolbar and are therefore not listed here.
export const TOOLBAR_OVERFLOW_GROUPS: readonly ToolbarToolGroup[] = [
  { label: "编辑历史", tools: ["undo", "redo", "clearFormat"] },
  { label: "文字格式", tools: ["bold", "italic", "strike", "code"] },
  { label: "块快捷操作", tools: ["quote", "tasks", "ul", "ol"] },
  // The lock stays visible longer than the table / divider pickers when the
  // toolbar tightens; all three remain reachable through the overflow menu.
  { label: "插入", tools: ["insertSecret", "insertTable", "insertDivider"] },
];

export const TOOLBAR_MOVABLE_TOOLS: readonly ToolbarToolId[] = TOOLBAR_OVERFLOW_GROUPS.flatMap(
  (group) => [...group.tools],
);
export const TOOLBAR_MAX_OVERFLOW = TOOLBAR_MOVABLE_TOOLS.length;

export interface ToolbarPickerWidths {
  blockPicker: number;
  headingPicker: number;
}

function clampOverflowCount(count: number): number {
  if (!Number.isFinite(count)) return 0;
  return Math.max(0, Math.min(TOOLBAR_MAX_OVERFLOW, Math.trunc(count)));
}

export function overflowedToolbarTools(count: number): ReadonlySet<ToolbarToolId> {
  const moved = clampOverflowCount(count);
  return new Set(TOOLBAR_MOVABLE_TOOLS.slice(TOOLBAR_MOVABLE_TOOLS.length - moved));
}

function iconGroupWidth(count: number, metrics: ToolbarMetrics): number {
  return count > 0 ? count * metrics.toolWidth + (count - 1) * metrics.groupGap : 0;
}

/**
 * Natural border-box width of the toolbar with `overflowCount` trailing tools
 * moved into the overflow menu. Fixed picker widths are measured from the DOM
 * so long block labels are accounted for.
 */
export function toolbarRequiredWidth(
  overflowCount: number,
  widths: ToolbarPickerWidths,
  metrics: ToolbarMetrics = DEFAULT_TOOLBAR_METRICS,
): number {
  const moved = clampOverflowCount(overflowCount);
  const hidden = overflowedToolbarTools(moved);
  const visibleCount = (groupIndex: number) =>
    TOOLBAR_OVERFLOW_GROUPS[groupIndex].tools.filter((tool) => !hidden.has(tool)).length;
  const history = visibleCount(0);
  const format = visibleCount(1);
  const headingQuick = visibleCount(2);
  const insert = visibleCount(3);

  let width =
    metrics.paddingX +
    Math.max(0, widths.blockPicker) +
    Math.max(0, widths.headingPicker);
  if (history > 0) width += iconGroupWidth(history, metrics) + metrics.separatorWidth;
  if (format > 0) width += iconGroupWidth(format, metrics) + metrics.separatorWidth * 2;
  if (headingQuick > 0) width += metrics.groupGap + iconGroupWidth(headingQuick, metrics);
  // The link picker stays in the insert group; secret, table and divider may move.
  width += metrics.toolWidth;
  if (insert > 0) width += metrics.groupGap + iconGroupWidth(insert, metrics);
  // The heading picker and link picker are always present, so this separator
  // remains even when every movable tool has moved into the menu.
  width += metrics.separatorWidth;
  if (moved > 0) width += metrics.overflowTriggerWidth + metrics.overflowTriggerMargin;
  return width;
}

export interface ToolbarOverflowDecision {
  overflowCount: number;
  requiredWidth: number;
}

/**
 * Find the smallest number of trailing tools to move so the toolbar fits the
 * supplied available width. If even the fully compact toolbar is wider, all
 * movable tools are still exposed through the overflow menu.
 */
export function chooseToolbarOverflow(
  availableWidth: number,
  widths: ToolbarPickerWidths,
  metrics: ToolbarMetrics = DEFAULT_TOOLBAR_METRICS,
): ToolbarOverflowDecision {
  if (Number.isFinite(availableWidth) && availableWidth > 0) {
    for (let count = 0; count <= TOOLBAR_MAX_OVERFLOW; count += 1) {
      const requiredWidth = toolbarRequiredWidth(count, widths, metrics);
      if (requiredWidth <= availableWidth + 0.5) {
        return { overflowCount: count, requiredWidth };
      }
    }
  }
  return {
    overflowCount: TOOLBAR_MAX_OVERFLOW,
    requiredWidth: toolbarRequiredWidth(TOOLBAR_MAX_OVERFLOW, widths, metrics),
  };
}

export interface EditorRailGeometry {
  windowWidth: number;
  pageGutter: number;
  edgeGutter: number;
  barPaddingLeft: number;
  barPaddingRight: number;
  barGap: number;
  actionsWidth: number;
}

/**
 * Maximum combined width of the library and right rails that still leaves the
 * editor header its complete fixed toolbar. Budget for the context rail being
 * visible; use the target library visibility instead of an animating layout.
 */
export function maxCombinedRailWidth(
  geometry: EditorRailGeometry,
  libraryVisible: boolean,
): number {
  const chromeOverhead = libraryVisible
    ? geometry.pageGutter * 2 + geometry.edgeGutter * 2
    : geometry.edgeGutter * 3;
  const barOverhead =
    geometry.barPaddingLeft + geometry.barPaddingRight + geometry.barGap;
  return (
    geometry.windowWidth -
    chromeOverhead -
    barOverhead -
    geometry.actionsWidth -
    EDITOR_TOOLBAR_MIN_WIDTH
  );
}

/** Clamp a rail drag/keyboard width to its own range and remaining budget. */
export function fitRailWidth(
  requestedWidth: number,
  minWidth: number,
  maxWidth: number,
  availableWidth: number,
): number {
  const allowedMax = Math.min(maxWidth, Math.floor(availableWidth));
  return Math.max(minWidth, Math.min(Math.round(requestedWidth), allowedMax));
}

/** Outline titles only travel when the clipped tail is meaningful to reveal. */
export const OUTLINE_MARQUEE_MIN_REVEAL = 8;
/** Readable horizontal travel speed shared with the library title marquee. */
export const OUTLINE_MARQUEE_PX_PER_MS = 0.03;

export interface OutlineMarqueeTiming {
  range: number;
  durationMs: number;
}

/**
 * Compute the horizontal travel range and duration for a clipped outline
 * label. Returns null when the overflow is too small to justify motion.
 */
export function outlineMarqueeTiming(
  scrollWidth: number,
  clientWidth: number,
): OutlineMarqueeTiming | null {
  const range = scrollWidth - clientWidth;
  if (!Number.isFinite(range) || range <= OUTLINE_MARQUEE_MIN_REVEAL) return null;
  return { range, durationMs: Math.round(range / OUTLINE_MARQUEE_PX_PER_MS) };
}

const OVERFLOW_MENU_WIDTH = 224;
const OVERFLOW_MENU_GAP = 6;
const OVERFLOW_MENU_VIEWPORT_MARGIN = 8;

export interface OverflowMenuPlacement {
  left: number;
  top: number;
  maxHeight: number;
}

/**
 * Right-align the overflow menu to its trigger, keep it inside the horizontal
 * viewport margin, and cap its height so a taller menu (for example at the
 * 1101×640 minimum window after rail resizing) scrolls instead of covering
 * the mode switch or leaving the viewport.
 */
export function overflowMenuPlacement(
  anchor: { right: number; bottom: number },
  viewport: { width: number; height: number },
): OverflowMenuPlacement {
  const left = Math.max(
    OVERFLOW_MENU_VIEWPORT_MARGIN,
    Math.min(
      viewport.width - OVERFLOW_MENU_WIDTH - OVERFLOW_MENU_VIEWPORT_MARGIN,
      anchor.right - OVERFLOW_MENU_WIDTH,
    ),
  );
  const top = Math.max(
    OVERFLOW_MENU_VIEWPORT_MARGIN,
    Math.round(anchor.bottom + OVERFLOW_MENU_GAP),
  );
  return {
    left: Math.round(left),
    top,
    maxHeight: Math.max(
      0,
      Math.floor(viewport.height - top - OVERFLOW_MENU_VIEWPORT_MARGIN),
    ),
  };
}
