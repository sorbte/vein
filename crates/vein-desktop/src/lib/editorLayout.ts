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
  | "underline"
  | "strike"
  | "textStyle"
  | "textColor"
  | "bgColor"
  | "ul"
  | "ol"
  | "indent"
  | "lineHeight"
  | "link"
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
  { label: "文字格式", tools: ["bold", "italic", "underline", "strike"] },
  { label: "文字样式", tools: ["textStyle", "textColor", "bgColor"] },
  { label: "列表与段落", tools: ["ul", "ol", "indent", "lineHeight"] },
  { label: "插入", tools: ["link", "insertTable", "insertDivider", "insertSecret"] },
];

export const TOOLBAR_MOVABLE_TOOLS: readonly ToolbarToolId[] = TOOLBAR_OVERFLOW_GROUPS.flatMap(
  (group) => [...group.tools],
);
export const TOOLBAR_MAX_OVERFLOW = TOOLBAR_MOVABLE_TOOLS.length;

export interface ToolbarPickerWidths {
  blockPicker: number;
  textStyle?: number;
  textColor?: number;
  bgColor?: number;
  listStyle?: number;
  indent?: number;
  lineHeight?: number;
}

export const DEFAULT_TOOLBAR_PICKER_WIDTHS = {
  textStyle: 44,
  textColor: 42,
  bgColor: 42,
  listStyle: 40,
  indent: 42,
  lineHeight: 42,
} as const;

const TOOLBAR_ICON_TOOLS: ReadonlySet<ToolbarToolId> = new Set([
  "undo",
  "redo",
  "clearFormat",
  "bold",
  "italic",
  "underline",
  "strike",
  "ul",
  "link",
  "insertTable",
  "insertDivider",
  "insertSecret",
]);

function toolWidth(tool: ToolbarToolId, widths: ToolbarPickerWidths, metrics: ToolbarMetrics): number {
  if (TOOLBAR_ICON_TOOLS.has(tool)) return metrics.toolWidth;
  if (tool === "textStyle") return widths.textStyle ?? DEFAULT_TOOLBAR_PICKER_WIDTHS.textStyle;
  if (tool === "textColor") return widths.textColor ?? DEFAULT_TOOLBAR_PICKER_WIDTHS.textColor;
  if (tool === "bgColor") return widths.bgColor ?? DEFAULT_TOOLBAR_PICKER_WIDTHS.bgColor;
  if (tool === "ol") return widths.listStyle ?? DEFAULT_TOOLBAR_PICKER_WIDTHS.listStyle;
  if (tool === "indent") return widths.indent ?? DEFAULT_TOOLBAR_PICKER_WIDTHS.indent;
  if (tool === "lineHeight") return widths.lineHeight ?? DEFAULT_TOOLBAR_PICKER_WIDTHS.lineHeight;
  return metrics.toolWidth;
}

function clampOverflowCount(count: number): number {
  if (!Number.isFinite(count)) return 0;
  return Math.max(0, Math.min(TOOLBAR_MAX_OVERFLOW, Math.trunc(count)));
}

export function overflowedToolbarTools(count: number): ReadonlySet<ToolbarToolId> {
  const moved = clampOverflowCount(count);
  return new Set(TOOLBAR_MOVABLE_TOOLS.slice(TOOLBAR_MOVABLE_TOOLS.length - moved));
}

/**
 * Natural border-box width of the toolbar with `overflowCount` trailing tools
 * moved into the overflow menu. Groups that lose every tool disappear, taking
 * the separators on either side with them; the block picker and overflow
 * trigger are the only fixed items.
 */
export function toolbarRequiredWidth(
  overflowCount: number,
  widths: ToolbarPickerWidths,
  metrics: ToolbarMetrics = DEFAULT_TOOLBAR_METRICS,
): number {
  const moved = clampOverflowCount(overflowCount);
  const hidden = overflowedToolbarTools(moved);
  let width = metrics.paddingX + Math.max(0, widths.blockPicker);

  // Group order around the fixed block picker; a separator only renders when
  // its two neighbours are both visible in the original DOM order.
  const live: boolean[] = [];
  const groupWidths: number[] = [];
  for (const group of TOOLBAR_OVERFLOW_GROUPS) {
    const visible = group.tools.filter((tool) => !hidden.has(tool));
    live.push(visible.length > 0);
    groupWidths.push(
      visible.length
        ? visible.reduce((sum, tool) => sum + toolWidth(tool, widths, metrics), 0) +
            (visible.length - 1) * metrics.groupGap
        : 0,
    );
  }
  width += groupWidths.reduce((sum, groupWidth) => sum + groupWidth, 0);

  // [history, block-picker, format, style, paragraph, insert]
  const groupLive = [live[0], true, live[1], live[2], live[3], live[4]];
  let separators = 0;
  for (let index = 0; index < groupLive.length - 1; index += 1) {
    if (groupLive[index] && groupLive[index + 1]) separators += 1;
  }
  width += separators * metrics.separatorWidth;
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
