import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ClipboardEvent as ReactClipboardEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type UIEvent as ReactUIEvent,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { Icon } from "./Icon";
import { Editable } from "./Editable";
import { UtilityPane } from "./UtilityPane";
import type { NoteStyle, NoteStyleField, NoteStylePatch } from "../lib/noteStyle";
import {
  backlinkContextLabel,
  backlinkSourceLabel,
  backlinkTypeLabel,
  findHeadingForAnchor,
  isStableNoteId,
  noteIdLinkTarget,
  resolveWikilinkTarget,
  type LinkRevealRequest,
} from "../lib/backlinks";
import {
  DEFAULT_TOOLBAR_METRICS,
  TOOLBAR_OVERFLOW_GROUPS,
  chooseToolbarOverflow,
  outlineMarqueeTiming,
  overflowMenuPlacement,
  overflowedToolbarTools,
  type ToolbarToolId,
} from "../lib/editorLayout";
import {
  placePopup,
  pointAnchor,
  rectAnchor,
  type PopupAnchor,
  type PopupPosition,
} from "./usePopupPlacement";
import { BlockContent, type BlockHandlers } from "./editor/BlockContent";
import {
  CodeOptionsMenu,
  EditorContextMenu,
  SelectionToolbar,
  SlashMenu,
  TableOptionsMenu,
  TableSizePicker,
  WikiLinkMenu,
  type ContextAction,
  type ContextMenuState,
  type InlineFormat,
  type WikiLinkCandidate,
} from "./editor/Menus";
import { LinkEditForm, type LinkEditFormDraft } from "./editor/LinkEditForm";
import { SecretEditForm } from "./editor/SecretEditForm";
import { SecretInsertForm } from "./editor/SecretInsertForm";
import { SecretReadPreview } from "./editor/SecretReadPreview";
import type { ConfirmRequest } from "./Dialogs";
import {
  displayLinkTarget,
  resolveEditedLinkTarget,
} from "../lib/linkEditing";
import {
  countNoteCharacters,
  noteHeadings,
  sanitizeInlineHtml,
  type Backlink,
  type Block,
  type CodeLanguage,
  type CodeFontSize,
  type Note,
  type TableScheme,
  type TaskItem,
} from "../data/workspace";
import {
  ADD_MENU_ITEMS,
  applyTableOperation,
  blockMeta,
  cloneBlocks,
  convertBlock,
  createBlock,
  emptyTableRows,
  isInlineTextBlock,
  isMergeableTextBlock,
  isStructuralBlock,
  nextBlockId,
  plainTextFor,
  tableBlockModel,
  type BlockTransform,
  type CodeBlockModel,
  type HeadingBlockModel,
  type InlineTextBlock,
  type ListBlock,
  type TableBlockModel,
  type TableCellPosition,
  type TableOperation,
} from "../editor/blocks";
import {
  SLASH_COMMANDS,
  blocksToMarkdown,
  buildExportHtml,
  codeSearchHtml,
  codeLanguageLabel,
  downloadTextFile,
  escapeHtml,
  htmlToPlainText,
  inlineMarkdownToHtml,
  inlineHtmlToMarkdown,
  markdownToBlocks,
  normalizeEmptyHtml,
  stripRemovedSecretFromInlineHtml,
  tableSearchHtml,
  writeClipboard,
  type SlashCommand,
} from "../editor/markdown";
import {
  listDisplayStarts,
  listHtml,
  listItemHasContent,
  listItemsOf,
  listStart,
  nextListItemId,
  withListItems,
  type ListBlockModel,
  type ListItemModel,
} from "../editor/listModel";
import { extendSelectionAcrossAdjacentBlock, moveCaretAcrossEditables } from "../editor/caret";
import { syncEditableEmptyState } from "../editor/emptyState";
import {
  cleanSecretLabelText,
  decodeSecretPayload,
  maskInlineSecretSyntax,
  normalizeSecretLabelText,
  SECRET_LABEL_MAX_CHARS,
  secretLabelElementText,
  secretFieldLabelText,
  secretPayloadFromBlock,
  SECRET_FIELD_CLASS,
  SECRET_LABEL_CLASS,
  SECRET_MARK_CLASS,
} from "../editor/secretMarkdown";
import {
  createSecret,
  updateSecret,
  type SecretBlockWire,
} from "../lib/secrets";
import {
  ZERO_WIDTH,
  anchorFromCaret,
  caretAtEnd,
  caretOnEmptySoftLine,
  caretAtStart,
  clampMenuPosition,
  closestBlockUnit,
  closestEditable,
  currentRange,
  deleteEditableTextOffsets,
  isComposingKeyboardEvent,
  placeCaret,
  rangeFromTextOffsets,
  rawCaretOffset,
  selectRange,
  textAfterCaret,
  textBeforeCaret,
} from "../editor/dom";
import {
  caretRangeAtPoint,
  clipRangeToElement,
  htmlFromRange,
  nearestEditableAtPoint,
  nodesPlainText,
  normalizedSelectionText,
  rangePlainText,
  rangeTextRects,
  selectionSpansEditables,
  sliceHtmlBetween,
  type DragRect,
} from "../editor/selection";
import { getRichText } from "../editor/rich-text";
import {
  BackgroundColorGlyph,
  IndentGlyph,
  LineHeightGlyph,
  TextColorGlyph,
  TextStyleGlyph,
  UnderlineGlyph,
} from "./editor/RichTextGlyphs";
import {
  RICH_BACKGROUND_COLORS,
  RICH_LINE_HEIGHTS,
  RICH_LIST_CARDS,
  RICH_TEXT_COLORS,
  richColorIsLight,
} from "./editor/richTextData";
import { useI18n } from "../i18n";
import "../styles/editor.css";

export type { BlockTransform } from "../editor/blocks";

let caretRevealFrame = 0;
let caretRevealToken = 0;

/**
 * WebView2 scrolls the caret into view for plain typing, but stops once the
 * caret is barely visible. At the bottom of a note that leaves the newest
 * paragraph / wrapped line sitting against the footer and visibly below the
 * scroll end. Keep the editor's own scroller pinned to the end while the caret
 * is in the bottom band of the last block; elsewhere only nudge it enough to
 * stay inside the viewport. Programmatic HTML edits and structural Enter also
 * need this because they do not trigger the browser's native caret scrolling.
 */
function measureCaretRect(scroller: HTMLElement, range: Range): DOMRect | null {
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0 || rect.width > 0);
  if (rects.length > 0) return rects[rects.length - 1];
  const node = range.startContainer;
  if (node instanceof Text && node.parentElement && scroller.contains(node.parentElement)) {
    let marker: HTMLSpanElement | null = null;
    try {
      const probe = range.cloneRange();
      marker = document.createElement("span");
      marker.textContent = "\u200b";
      probe.insertNode(marker);
      const rect = marker.getBoundingClientRect();
      const parent = marker.parentNode;
      marker.remove();
      parent?.normalize();
      return rect;
    } catch {
      marker?.remove();
    }
  }
  const element = node instanceof Element ? node : node.parentElement;
  return element instanceof HTMLElement ? element.getBoundingClientRect() : null;
}

function revealEditorCaretNow(): void {
  const scroller = document.getElementById("docScroller");
  if (!(scroller instanceof HTMLElement)) return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !scroller.contains(active) || !active.isContentEditable) return;
  if ((active as HTMLElement & { isComposing?: boolean }).isComposing) return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!scroller.contains(range.startContainer)) return;
  const rect = measureCaretRect(scroller, range);
  if (!rect) return;
  const box = scroller.getBoundingClientRect();
  if (box.height <= 0) return;
  const units = Array.from(document.querySelectorAll<HTMLElement>("#blocks > .block-unit"));
  const activeUnit = active.closest<HTMLElement>(".block-unit");
  const lastUnit = units[units.length - 1] ?? null;
  const editingLastBlock = Boolean(activeUnit && activeUnit === lastUnit);
  const nearBlockBottom = activeUnit ? activeUnit.getBoundingClientRect().bottom - rect.bottom <= 96 : false;
  const lowerBand = rect.bottom >= box.bottom - Math.min(140, Math.max(64, box.height * 0.18));
  if (editingLastBlock && nearBlockBottom && lowerBand) {
    const end = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (Math.abs(scroller.scrollTop - end) > 0.5) scroller.scrollTop = end;
    return;
  }
  const topInset = 16;
  const bottomInset = 40;
  if (rect.bottom > box.bottom - bottomInset) {
    scroller.scrollTop += rect.bottom - (box.bottom - bottomInset);
  } else if (rect.top < box.top + topInset) {
    scroller.scrollTop -= box.top + topInset - rect.top;
  }
}

function scheduleEditorCaretReveal(): void {
  if (typeof window === "undefined") return;
  const token = ++caretRevealToken;
  if (caretRevealFrame) window.cancelAnimationFrame(caretRevealFrame);
  // Two frames: one for React's structural commit, one for WebView layout.
  caretRevealFrame = window.requestAnimationFrame(() => {
    caretRevealFrame = window.requestAnimationFrame(() => {
      caretRevealFrame = 0;
      if (token === caretRevealToken) revealEditorCaretNow();
    });
  });
}

interface EditorSnapshot {
  title: string;
  blocks: Block[];
}

interface FocusTarget {
  blockId: string | null;
  editableId?: string;
  position?: "start" | "end";
  cell?: TableCellPosition;
}

interface LinkHoverState {
  anchor: HTMLAnchorElement;
  left: number;
  top: number;
}

interface SecretHoverState {
  anchor: HTMLElement;
  left: number;
  top: number;
}

interface SavedSecretInsertRange {
  range: Range;
  editable: HTMLElement;
  blockId: string;
  itemId?: string;
  /** DOM-only placeholder created for a bare caret; never written to the model. */
  draftField?: HTMLSpanElement | null;
}

interface SecretInsertState {
  position: PopupPosition;
  initialDisplay: string;
}

interface ExistingSecretEditState {
  field: HTMLElement;
  editable: HTMLElement;
  blockId: string;
  itemId?: string;
  block: SecretBlockWire;
  payload: string;
  position: PopupPosition;
}

interface SecretReadPreviewState {
  field: HTMLElement;
  block: SecretBlockWire;
  position: PopupPosition;
  token: number;
}

interface ExistingLinkEditState {
  anchor: HTMLAnchorElement;
  editable: HTMLElement;
  blockId: string;
  itemId?: string;
  initialLabel: string;
  initialTargetRaw: string;
  initialTargetValue: string;
  initialTargetTitle: string;
  position: PopupPosition;
}

interface PendingLinkInsertState {
  position: PopupPosition;
  editable: HTMLElement;
  blockId: string;
  itemId?: string;
  /** Original selection for the selection branch; null when a caret draft was inserted. */
  range: Range | null;
  selectedText: string;
  draftLink: HTMLAnchorElement | null;
}

interface DragPointerState {
  pointerId: number;
  startEditable: HTMLElement;
  startBlockId: string;
  startNode: Node;
  startOffset: number;
  startX: number;
  startY: number;
  cross: boolean;
  range: Range | null;
}

interface PaperEditorProps {
  note: Note;
  allNotes: Record<string, Note>;
  mode: "edit" | "read";
  dirty: boolean;
  /** Native backend mode persists every save to local Markdown. */
  persistedToDisk?: boolean;
  contextOpen: boolean;
  /** 附加功能 occupies the right rail while true (contextOpen stays true). */
  utilityOpen: boolean;
  /** Narrow windows cannot show the context rail; the toggle stays disabled. */
  contextDisabled?: boolean;
  contextTab: "outline" | "links";
  activeHeading: string;
  onModeChange: (mode: "edit" | "read") => void;
  onToggleContext: () => void;
  onToggleUtility: () => void;
  noteStyle: NoteStyle;
  noteStyleOverrides?: NoteStylePatch;
  onNoteStyleChange: (patch: NoteStylePatch) => void;
  onNoteStyleReset?: (field: NoteStyleField) => void;
  onContextTabChange: (tab: "outline" | "links") => void;
  onActiveHeadingChange: (headingId: string) => void;
  onOpenWikilink: (rawTarget: string, openInNewTab: boolean, displayText?: string) => void;
  onOpenBacklink: (item: Backlink, openInNewTab: boolean) => void;
  /** Scroll a just-opened note to the inline link or heading that led here. */
  revealLink?: LinkRevealRequest | null;
  onRevealLinkHandled?: (requestId: number) => void;
  onToast: (message: string) => void;
  onReloadFromDisk: () => void;
  onUpdateTitle: (title: string) => void;
  onUpdateInlineHtml: (blockId: string, html: string) => void;
  /**
   * The user unencrypted a field and kept its outer text. The id is only a
   * cleanup candidate: App prunes it after a successful note save with no
   * other dirty notes, never as an immediate destructive call.
   */
  onSecretUnreferenced?: (secretId: string) => void;
  onUpdateHeadingText: (blockId: string, text: string) => void;
  onUpdateTaskHtml: (blockId: string, itemId: string, html: string) => void;
  onToggleTask: (blockId: string, itemId: string) => void;
  onUpdateCode: (
    blockId: string,
    patch: {
      text?: string;
      language?: CodeLanguage | string;
      wrap?: boolean;
      lineNumbers?: boolean;
      collapsed?: boolean;
      title?: string;
      autoIndent?: boolean;
      showTitle?: boolean;
      fontSize?: CodeFontSize;
    },
  ) => void;
  onUpdateTableCell: (blockId: string, row: number, col: number, text: string) => void;
  onReplaceBlocks: (blocks: Block[]) => void;
  onApplySnapshot: (snapshot: EditorSnapshot) => void;
  onSaveNow: () => void;
  onResetNote: () => void;
  onArchiveNote?: () => void;
  onRequestConfirm?: (request: ConfirmRequest | null) => void;
  onOpenNoteInfo?: () => void;
  onOpenTrustReview?: () => void;
  onOpenMove?: () => void;
  onAdoptNote?: () => void;
  onTakeOverLease?: () => void;
}

interface SlashState {
  query: string;
  blockId: string;
  editable: HTMLElement;
  tokenLength: number;
  selected: number;
  position: PopupPosition;
}

interface WikiState {
  query: string;
  blockId: string;
  itemId?: string;
  editable: HTMLElement;
  tokenLength: number;
  selected: number;
  position: PopupPosition;
}

interface CodeOptionsState {
  kind: "language" | "more" | "table";
  blockId: string;
  trigger: HTMLElement;
  position: PopupPosition;
}

interface InlineFormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
}

type RichListStyle = "classic" | "chinese" | "outline";
type RichMenuKind = "textStyle" | "textColor" | "bgColor" | "listStyle" | "indent" | "lineHeight";

interface RichToolState {
  inlineActive: boolean;
  hasContext: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  sup: boolean;
  sub: boolean;
  color: string | null;
  background: string | null;
  inlineCode: boolean;
  ordered: boolean;
  unordered: boolean;
  listStyle: RichListStyle;
  indentCurrent: number;
  indentMax: number;
  lineHeight: number | null;
  canStyleBlock: boolean;
}

const NO_RICH_TOOL_STATE: RichToolState = {
  inlineActive: false,
  hasContext: false,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  sup: false,
  sub: false,
  color: null,
  background: null,
  inlineCode: false,
  ordered: false,
  unordered: false,
  listStyle: "classic",
  indentCurrent: 0,
  indentMax: 4,
  lineHeight: null,
  canStyleBlock: false,
};

interface SoftEnterChain {
  blockId: string;
  editable: HTMLElement;
  br: HTMLBRElement;
  anchorNode: Node;
  anchorOffset: number;
}

interface HistoryState {
  past: EditorSnapshot[];
  future: EditorSnapshot[];
  settled: EditorSnapshot;
  groupBefore: EditorSnapshot | null;
  groupTimer: number | null;
}

interface SelectionMenuState {
  position: { left: number; top: number };
  pressed: InlineFormatState;
}

const NO_FORMAT: InlineFormatState = { bold: false, italic: false, underline: false, strike: false, code: false };
const INLINE_EDITABLE_SELECTOR = ".block-p, .doc-lede, .block-quote, .block-callout, .task-text, .block-list-item";
const SLASH_EDITABLE_SELECTOR = ".block-p, .doc-lede, .block-quote, .block-callout";
const WIKI_EDITABLE_SELECTOR = ".block-p, .doc-lede, .block-quote, .block-callout, .block-list-item, .task-text";

function cloneSnapshot(snapshot: EditorSnapshot): EditorSnapshot {
  return { title: snapshot.title, blocks: cloneBlocks(snapshot.blocks) };
}

function sameSnapshot(a: EditorSnapshot, b: EditorSnapshot): boolean {
  return a.title === b.title && JSON.stringify(a.blocks) === JSON.stringify(b.blocks);
}

function stripZeroWidth(value: string): string {
  return value.replaceAll(ZERO_WIDTH, "");
}

function cleanInlineHtml(raw: string): string {
  return normalizeEmptyHtml(sanitizeInlineHtml(stripZeroWidth(raw ?? "")));
}

function joinInline(first: string, second: string): string {
  if (!first) return second || "";
  if (!second) return first;
  return `${first}${second}`;
}

function slashTarget(commandId: SlashCommand["id"]): BlockTransform {
  switch (commandId) {
    case "h1":
      return "heading-1";
    case "h2":
      return "heading-2";
    case "h3":
      return "heading-3";
    case "tasks":
      return "tasks";
    case "ul":
      return "ul";
    case "ol":
      return "ol";
    case "quote":
      return "quote";
    case "callout":
      return "callout";
    case "code":
      return "code";
    case "hr":
      return "hr";
    case "table":
      return "table";
    default:
      return "p";
  }
}

function unitFor(blockId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.block-unit[data-block-id="${CSS.escape(blockId)}"]`);
}

interface InlineEditTarget {
  editable: HTMLElement;
  blockId: string;
  itemId?: string;
}

function inlineEditTargetForNode(node: Node | null): InlineEditTarget | null {
  const editable = closestEditable(node);
  if (!editable || !editable.closest("#blocks")) return null;
  const unit = closestBlockUnit(editable);
  const blockId = unit?.dataset.blockId || editable.dataset.id || "";
  if (!blockId) return null;
  return {
    editable,
    blockId,
    itemId: editable.classList.contains("task-text")
      ? editable.dataset.id
      : editable.classList.contains("block-list-item")
        ? editable.dataset.listId
        : undefined,
  };
}

/** Screen-space bounds for an inline selection/caret, unioning wrapped lines. */
function inlineRangeAnchor(range: Range): PopupAnchor {
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0.5);
  if (rects.length) {
    return {
      left: Math.min(...rects.map((rect) => rect.left)),
      right: Math.max(...rects.map((rect) => rect.right)),
      top: Math.min(...rects.map((rect) => rect.top)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    };
  }
  return rectAnchor(range.getBoundingClientRect());
}

function focusAfterEditorNode(node: Node | null, editable: HTMLElement | null): void {
  if (!node || !editable || !editable.isConnected) return;
  editable.focus({ preventScroll: true });
  try {
    const range = document.createRange();
    if (node.isConnected && editable.contains(node)) {
      range.setStartAfter(node);
      range.collapse(true);
    } else {
      range.selectNodeContents(editable);
      range.collapse(false);
    }
    selectRange(range);
  } catch {
    placeCaret(editable, "end");
  }
}

/**
 * Stored inline HTML keeps the legacy href/contenteditable attributes for
 * reading mode, but while editing an anchor must behave like ordinary inline
 * text so a plain click places the caret and typing edits the link label.
 */
function normalizeWikilinkEditingDom(root: HTMLElement): void {
  for (const link of Array.from(root.querySelectorAll<HTMLAnchorElement>("a.wikilink"))) {
    link.removeAttribute("contenteditable");
    link.removeAttribute("href");
  }
}

function editorForBlockId(blockId: string, itemId?: string): HTMLElement | null {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.matches('[contenteditable="true"]')) {
    if (closestBlockUnit(active)?.dataset.blockId === blockId) return active;
  }
  const selection = window.getSelection();
  const anchorEditor = closestEditable(selection?.anchorNode ?? null);
  if (anchorEditor && closestBlockUnit(anchorEditor)?.dataset.blockId === blockId) return anchorEditor;
  const unit = unitFor(blockId);
  if (!unit) return null;
  if (itemId) {
    return unit.querySelector<HTMLElement>(
      `[data-id="${CSS.escape(itemId)}"][contenteditable="true"], [data-list-id="${CSS.escape(itemId)}"][contenteditable="true"], [data-task-id="${CSS.escape(itemId)}"][contenteditable="true"]`,
    );
  }
  return (
    unit.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"][contenteditable="true"]`) ??
    unit.querySelector<HTMLElement>(`.block-list-item[contenteditable="true"]`) ??
    unit.querySelector<HTMLElement>('[data-editable="true"][contenteditable="true"]')
  );
}

function elementForNode(node: Node | null | undefined): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function closestSecretField(node: Node | null | undefined): HTMLElement | null {
  return elementForNode(node)?.closest<HTMLElement>(`.${SECRET_FIELD_CLASS}`) ?? null;
}

/**
 * True when any part of the range intersects a matching inline element, not
 * only when an edge sits inside it. A selection that crosses an encrypted
 * field from outside to outside still intersects it and must be protected.
 */
function rangeIntersectsInlineElement(range: Range | null, selector: string): boolean {
  if (!range) return false;
  const root = elementForNode(range.commonAncestorContainer);
  if (root?.closest(selector)) return true;
  const scope: ParentNode = root ?? document;
  for (const candidate of Array.from(scope.querySelectorAll<HTMLElement>(selector))) {
    try {
      if (range.intersectsNode(candidate)) return true;
    } catch {
      // Detached/unusual nodes are covered by the ancestor check above.
    }
  }
  return false;
}

function rangeIntersectsSecretField(range: Range | null): boolean {
  return rangeIntersectsInlineElement(range, `.${SECRET_FIELD_CLASS}`);
}

/** The one field both range edges sit in; lets plain-text paste target its label. */
function secretFieldContainingRange(range: Range | null): HTMLElement | null {
  if (!range) return null;
  const startField = closestSecretField(range.startContainer);
  const endField = closestSecretField(range.endContainer);
  return startField && startField === endField ? startField : null;
}

/** Reject selections intersecting inline code, wikilinks or encrypted fields. */
function rangeInsideProtectedInline(range: Range): boolean {
  return rangeIntersectsInlineElement(range, `code.inline-code, a.wikilink, .${SECRET_FIELD_CLASS}`);
}

function safeCommandState(command: string): boolean {
  try {
    return Boolean(document.queryCommandState(command));
  } catch {
    return false;
  }
}

function mergeIntoTextBlock(previous: InlineTextBlock | ListBlock, additionHtml: string): InlineTextBlock | ListBlock {
  if (previous.type === "list") {
    const items = listItemsOf(previous).map((item) => ({ ...item }));
    const last = items[items.length - 1];
    if (last) {
      items[items.length - 1] = { ...last, html: joinInline(last.html, additionHtml) };
      return withListItems(previous as ListBlockModel, items);
    }
  }
  return { ...previous, html: joinInline(previous.html, additionHtml) } as InlineTextBlock | ListBlock;
}

const INLINE_BOUNDARY_TAGS = new Set(["STRONG", "EM", "S", "CODE", "A", "B", "I", "STRIKE", "DEL", "SPAN"]);
const isBlankBoundaryNode = (node: Node): boolean =>
  node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").replace(/[\s\u200b]+/g, "") === "";

/**
 * Remove synthetic soft breaks and zero-width anchors at the trailing edge of
 * a split. Walk into inline wrappers too: a break inserted while the caret is
 * inside <strong> otherwise stays inside it as "<strong>复核<br></strong>",
 * producing an empty styled line when the paragraph is split. Empty wrappers
 * left after trimming are dropped; real text and styling are kept.
 */
function stripTrailingBoundaryNodes(parent: Node): void {
  let last = parent.lastChild;
  while (last) {
    const previous = last.previousSibling;
    if (isBlankBoundaryNode(last) || (last.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR")) {
      parent.removeChild(last);
      last = previous;
      continue;
    }
    if (last.nodeType === Node.ELEMENT_NODE && INLINE_BOUNDARY_TAGS.has((last as HTMLElement).tagName)) {
      const wrapper = last as HTMLElement;
      stripTrailingBoundaryNodes(wrapper);
      if ((wrapper.textContent ?? "").replace(/[\s\u200b]+/g, "") === "" && !wrapper.querySelector("br")) {
        parent.removeChild(wrapper);
        last = previous;
        continue;
      }
    }
    break;
  }
}

function stripLeadingBoundaryNodes(parent: Node): void {
  let first = parent.firstChild;
  while (first) {
    const next = first.nextSibling;
    if (isBlankBoundaryNode(first) || (first.nodeType === Node.ELEMENT_NODE && (first as HTMLElement).tagName === "BR")) {
      parent.removeChild(first);
      first = next;
      continue;
    }
    if (first.nodeType === Node.ELEMENT_NODE && INLINE_BOUNDARY_TAGS.has((first as HTMLElement).tagName)) {
      const wrapper = first as HTMLElement;
      stripLeadingBoundaryNodes(wrapper);
      if ((wrapper.textContent ?? "").replace(/[\s\u200b]+/g, "") === "" && !wrapper.querySelector("br")) {
        parent.removeChild(wrapper);
        first = next;
        continue;
      }
    }
    break;
  }
}

function trimmedHtml(html: string): string {
  if (!html) return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  stripTrailingBoundaryNodes(template.content);
  return cleanInlineHtml(template.innerHTML);
}

function stripLeadingBreaks(html: string): string {
  if (!html) return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  stripLeadingBoundaryNodes(template.content);
  return cleanInlineHtml(template.innerHTML);
}

function splitEditableInline(editable: HTMLElement): { beforeHtml: string; afterHtml: string } {
  const range = currentRange();
  if (!range || !editable.contains(range.commonAncestorContainer)) return { beforeHtml: "", afterHtml: "" };
  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(editable);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const beforeWrap = document.createElement("div");
    beforeWrap.appendChild(beforeRange.cloneContents());
    const afterRange = document.createRange();
    afterRange.selectNodeContents(editable);
    afterRange.setStart(range.endContainer, range.endOffset);
    const afterWrap = document.createElement("div");
    afterWrap.appendChild(afterRange.cloneContents());
    return { beforeHtml: cleanInlineHtml(beforeWrap.innerHTML), afterHtml: cleanInlineHtml(afterWrap.innerHTML) };
  } catch {
    return { beforeHtml: "", afterHtml: "" };
  }
}

function insertSoftLineBreakNow(
  editable: HTMLElement,
): { br: HTMLBRElement; anchorNode: Node; anchorOffset: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const br = document.createElement("br");
  range.insertNode(br);
  const rest = document.createRange();
  rest.selectNodeContents(editable);
  rest.setStartAfter(br);
  const remainder = rest.cloneContents();
  const after = document.createRange();
  after.setStartAfter(br);
  after.collapse(true);
  if (!remainder.textContent && !remainder.querySelector("br")) {
    const anchor = document.createTextNode(ZERO_WIDTH);
    br.parentNode?.insertBefore(anchor, br.nextSibling);
    after.setStart(anchor, 1);
    after.collapse(true);
  }
  selectRange(after);
  const settled = window.getSelection();
  if (!settled || settled.rangeCount === 0 || !settled.anchorNode) return null;
  return { br, anchorNode: settled.anchorNode, anchorOffset: settled.anchorOffset };
}

/**
 * Browser editing commands emit legacy tags (<b>, <i>, <strike>) and
 * zero-width caret anchors. The block model canonicalises those to
 * strong/em/s and drops zero-width characters. Rewrite the live DOM the same
 * way after each inline edit so leaving edit mode never changes the markup
 * the reader sees.
 */
function canonicalizeInlineEditingDom(editor: HTMLElement): void {
  const renames: Array<[string, string]> = [
    ["b", "strong"],
    ["i", "em"],
    ["strike", "s"],
    ["del", "s"],
  ];
  for (const [from, to] of renames) {
    for (const old of Array.from(editor.querySelectorAll(from))) {
      if (!editor.contains(old)) continue;
      const replacement = document.createElement(to);
      for (const attribute of Array.from(old.attributes)) {
        replacement.setAttribute(attribute.name, attribute.value);
      }
      while (old.firstChild) replacement.appendChild(old.firstChild);
      old.replaceWith(replacement);
    }
  }
  const selection = window.getSelection();
  const collapsed = Boolean(selection && selection.rangeCount > 0 && selection.isCollapsed);
  const anchorNode = collapsed ? selection?.anchorNode ?? null : null;
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const value = node.nodeValue ?? "";
    if (value.includes(ZERO_WIDTH)) {
      const cleaned = value.replaceAll(ZERO_WIDTH, "");
      // A zero-width-only node is the caret anchor after a soft line break.
      if (cleaned.length > 0) {
        if (collapsed && selection && anchorNode === node) {
          const rawOffset = selection.anchorOffset;
          const removedBefore = value.slice(0, rawOffset).split(ZERO_WIDTH).length - 1;
          node.nodeValue = cleaned;
          const offset = Math.max(0, Math.min(cleaned.length, rawOffset - removedBefore));
          selection.setBaseAndExtent(node, offset, node, offset);
        } else {
          node.nodeValue = cleaned;
        }
      }
    }
    node = walker.nextNode();
  }
}

/**
 * Remove the temporary zero-width caret anchor used to start an IME composition
 * after a trailing inline element. Keep the visible caret on the committed text
 * (or at the former anchor position when the composition was cancelled).
 */
function cleanupCompositionCaretAnchor(anchor: Text): void {
  if (!anchor.isConnected) return;
  const value = anchor.data;
  if (!value.includes(ZERO_WIDTH)) return;
  const selection = window.getSelection();
  const saved = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
  const startWasAnchor = Boolean(saved && saved.startContainer === anchor);
  const endWasAnchor = Boolean(saved && saved.endContainer === anchor);
  const removedBefore = (offset: number) => value.slice(0, offset).split(ZERO_WIDTH).length - 1;
  const startOffset = saved
    ? Math.max(0, saved.startOffset - (startWasAnchor ? removedBefore(saved.startOffset) : 0))
    : 0;
  const endOffset = saved
    ? Math.max(0, saved.endOffset - (endWasAnchor ? removedBefore(saved.endOffset) : 0))
    : 0;
  const clamp = (node: Node, offset: number) =>
    Math.min(offset, node.nodeType === Node.TEXT_NODE ? (node as Text).data.length : node.childNodes.length);
  const cleaned = value.replaceAll(ZERO_WIDTH, "");
  if (cleaned.length > 0) {
    anchor.data = cleaned;
    if (selection && saved && (startWasAnchor || endWasAnchor)) {
      const next = document.createRange();
      const startNode = startWasAnchor ? anchor : saved.startContainer;
      const endNode = endWasAnchor ? anchor : saved.endContainer;
      try {
        next.setStart(startNode, clamp(startNode, startOffset));
        next.setEnd(endNode, clamp(endNode, endOffset));
        selectRange(next);
      } catch {
        // Detached or non-editable selection: leave the cleaned text untouched.
      }
    }
    return;
  }
  const parent = anchor.parentNode;
  if (!parent) return;
  const index = Array.prototype.indexOf.call(parent.childNodes, anchor);
  anchor.remove();
  if (selection && saved && (startWasAnchor || endWasAnchor)) {
    const next = document.createRange();
    const startNode = startWasAnchor ? parent : saved.startContainer;
    const endNode = endWasAnchor ? parent : saved.endContainer;
    try {
      next.setStart(startNode, startWasAnchor ? index : clamp(startNode, startOffset));
      next.setEnd(endNode, endWasAnchor ? index : clamp(endNode, endOffset));
      selectRange(next);
    } catch {
      // The anchor was cancelled before commit; don't invent a selection.
    }
  }
}

/** Clipboard text for a range crossing editable hosts (kept Markdown-friendly). */
function rangeClipboardText(root: HTMLElement, range: Range): string {
  const lines: string[] = [];
  for (const unit of Array.from(root.querySelectorAll<HTMLElement>(".block-unit"))) {
    if (!range.intersectsNode(unit)) continue;
    const type = unit.dataset.blockType || "";
    if (type === "hr") {
      lines.push("---");
      continue;
    }
    if (type === "tasks") {
      for (const item of Array.from(unit.querySelectorAll<HTMLElement>(".task"))) {
        const textEl = item.querySelector<HTMLElement>(".task-text");
        if (!textEl || !range.intersectsNode(textEl)) continue;
        const clip = clipRangeToElement(textEl, range);
        if (!clip) continue;
        const text = rangePlainText(clip.range).replaceAll(ZERO_WIDTH, "").trim();
        if (text) lines.push(`${item.classList.contains("is-done") ? "- [x]" : "- [ ]"} ${text}`);
      }
      continue;
    }
    if (type === "table") {
      for (const row of Array.from(unit.querySelectorAll<HTMLElement>("table tr"))) {
        const cells: string[] = [];
        for (const cell of Array.from(row.children).filter((el): el is HTMLElement => el instanceof HTMLElement)) {
          if (!range.intersectsNode(cell)) continue;
          const clip = clipRangeToElement(cell, range);
          if (clip) cells.push(rangePlainText(clip.range).replaceAll(ZERO_WIDTH, "").trim());
        }
        if (cells.length) lines.push(`| ${cells.join(" | ")} |`);
      }
      continue;
    }
    const editable = unit.querySelector<HTMLElement>('[data-editable="true"]');
    if (!editable) continue;
    const clip = clipRangeToElement(editable, range);
    if (!clip) continue;
    let text = rangePlainText(clip.range)
      .replaceAll(ZERO_WIDTH, "")
      .replace(/\u00a0/g, " ")
      .replace(/\r\n?/g, "\n")
      .replace(/\n+$/g, "")
      .trim();
    if (!text) continue;
    if (type === "heading") {
      const level = editable.tagName === "H1" ? 1 : editable.tagName === "H3" ? 3 : 2;
      text = `${"#".repeat(level)} ${text.replace(/\s+/g, " ")}`;
    } else if (type === "quote") {
      text = text.split("\n").map((line) => `> ${line}`).join("\n");
    } else if (type === "callout") {
      text = ["> [!NOTE]", ...text.split("\n").map((line) => `> ${line}`)].join("\n");
    } else if (type === "list") {
      const ordered = editable.parentElement?.classList.contains("is-ordered");
      text = text.split("\n").map((line, index) => `${ordered ? `${index + 1}.` : "-"} ${line}`).join("\n");
    } else if (type === "code") {
      const language = unit.dataset.language || "";
      text = `\`\`\`${language}\n${text}\n\`\`\``;
    }
    lines.push(text);
  }
  return lines.join("\n");
}

function focusTargetForBlock(block: Block, position: "start" | "end"): FocusTarget | null {
  if (block.type === "hr") return null;
  if (block.type === "tasks") {
    const item = position === "start" ? block.items[0] : block.items[block.items.length - 1];
    return { blockId: block.id, editableId: item?.id, position };
  }
  if (block.type === "list") {
    const items = listItemsOf(block);
    const item = position === "start" ? items[0] : items[items.length - 1];
    return { blockId: block.id, editableId: item?.id, position };
  }
  if (block.type === "table") {
    const lastRow = Math.max(0, block.rows.length - 1);
    const cols = Math.max(1, block.rows[lastRow]?.length ?? 1);
    return {
      blockId: block.id,
      position,
      cell: { row: position === "start" ? 0 : lastRow, col: position === "start" ? 0 : cols - 1 },
    };
  }
  return { blockId: block.id, position };
}

function focusTargetFor(target: FocusTarget | null): void {
  if (!target) return;
  const unit = target.blockId ? unitFor(target.blockId) : null;
  if (!unit) {
    const first = document.querySelector<HTMLElement>("#blocks [contenteditable='true']");
    if (first) placeCaret(first, "end");
    return;
  }
  let element: HTMLElement | null = null;
  if (target.cell) {
    element = unit.querySelector<HTMLElement>(`[data-table-cell="${target.cell.row}-${target.cell.col}"][contenteditable="true"]`);
  }
  if (!element && target.editableId) {
    element = unit.querySelector<HTMLElement>(
      `[data-id="${CSS.escape(target.editableId)}"][contenteditable="true"], [data-list-id="${CSS.escape(target.editableId)}"][contenteditable="true"], [data-task-id="${CSS.escape(target.editableId)}"][contenteditable="true"]`,
    );
  }
  if (!element) {
    element =
      unit.querySelector<HTMLElement>(".block-code-input[contenteditable='true']") ??
      unit.querySelector<HTMLElement>(".block-heading[contenteditable='true']") ??
      unit.querySelector<HTMLElement>(".block-list-item[contenteditable='true']") ??
      unit.querySelector<HTMLElement>(".task-text[contenteditable='true']") ??
      unit.querySelector<HTMLElement>('[data-editable="true"][contenteditable="true"]');
  }
  if (element) {
    placeCaret(element, target.position ?? "end");
    scheduleEditorCaretReveal();
  }
}

function focusCellNow(blockId: string, row: number, col: number): void {
  const unit = unitFor(blockId);
  const cell = unit?.querySelector<HTMLElement>(`[data-table-cell="${row}-${col}"][contenteditable="true"]`);
  if (cell) {
    placeCaret(cell, "end");
    scheduleEditorCaretReveal();
  }
}

export function PaperEditor({
  note,
  allNotes,
  mode,
  dirty,
  persistedToDisk = false,
  contextOpen,
  utilityOpen,
  contextDisabled = false,
  contextTab,
  activeHeading,
  onModeChange,
  onToggleContext,
  onToggleUtility,
  noteStyle,
  noteStyleOverrides,
  onNoteStyleChange,
  onNoteStyleReset,
  onContextTabChange,
  onActiveHeadingChange,
  onOpenWikilink,
  onOpenBacklink,
  revealLink,
  onRevealLinkHandled,
  onToast,
  onReloadFromDisk,
  onUpdateTitle,
  onUpdateInlineHtml,
  onSecretUnreferenced,
  onUpdateHeadingText,
  onUpdateTaskHtml,
  onToggleTask,
  onUpdateCode,
  onUpdateTableCell,
  onReplaceBlocks,
  onApplySnapshot,
  onSaveNow,
  onResetNote,
  onArchiveNote,
  onRequestConfirm,
  onOpenNoteInfo,
  onOpenTrustReview,
  onOpenMove,
  onAdoptNote,
  onTakeOverLease,
}: PaperEditorProps) {
  const { t } = useI18n();
  const [activeBlockId, setActiveBlockId] = useState<string | null>(note.blocks[0]?.id ?? null);
  const [epoch, setEpoch] = useState(0);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [blockHeadingSubmenuOpen, setBlockHeadingSubmenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [linkInsert, setLinkInsert] = useState<PendingLinkInsertState | null>(null);
  const [inlineEditableActive, setInlineEditableActive] = useState(false);
  const [linkHover, setLinkHover] = useState<LinkHoverState | null>(null);
  const [editLink, setEditLink] = useState<ExistingLinkEditState | null>(null);
  const [secretInsert, setSecretInsert] = useState<SecretInsertState | null>(null);
  const [secretHover, setSecretHover] = useState<SecretHoverState | null>(null);
  const [editSecret, setEditSecret] = useState<ExistingSecretEditState | null>(null);
  const [secretRead, setSecretRead] = useState<SecretReadPreviewState | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [overflowPosition, setOverflowPosition] = useState({ left: 0, top: 0, maxHeight: 0 });
  const [overflowCount, setOverflowCount] = useState(0);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [wiki, setWiki] = useState<WikiState | null>(null);
  const [codeOptions, setCodeOptions] = useState<CodeOptionsState | null>(null);
  const [tableSizePicker, setTableSizePicker] = useState<{
    position: { left: number; top: number };
    trigger: HTMLElement;
    nested: boolean;
  } | null>(null);
  const [context, setContext] = useState<ContextMenuState | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null);
  const [inlinePressed, setInlinePressed] = useState<InlineFormatState>(NO_FORMAT);
  const [richTools, setRichTools] = useState<RichToolState>(NO_RICH_TOOL_STATE);
  const [richMenu, setRichMenu] = useState<{
    kind: RichMenuKind;
    anchor: HTMLElement;
  } | null>(null);
  const [dragging, setDragging] = useState<{ blockId: string; left: number; top: number; width: number } | null>(null);
  const [dragRects, setDragRects] = useState<DragRect[]>([]);
  const [customSelection, setCustomSelection] = useState(false);
  const [, setRichRevision] = useState(0);

  const rich = getRichText();
  const rtStateRef = useRef<{ mode: string; editorSelection: { editable: HTMLElement; range: Range } | null }>({
    mode,
    editorSelection: null,
  });
  rtStateRef.current.mode = mode;
  const rtOpsRef = useRef<Record<string, (...args: any[]) => any>>({});
  const rtCoreRef = useRef<Record<string, unknown> | null>(null);
  const richSelectionRef = useRef<{ editable: HTMLElement; range: Range } | null>(null);

  if (!rtCoreRef.current) {
    const dom = {
      get blocks(): HTMLElement | null {
        return blocksRef.current;
      },
      get sheet(): HTMLElement | null {
        return document.getElementById("sheet");
      },
      get editorToolbar(): HTMLElement | null {
        return toolbarRef.current;
      },
    };
    rtCoreRef.current = {
      state: rtStateRef.current,
      dom,
      activeNote: () => rtOpsRef.current.activeNote?.(),
      blockUnitFor: (blockId: string) => rtOpsRef.current.blockUnitFor?.(blockId) ?? null,
      syncFromDOM: (...args: unknown[]) => rtOpsRef.current.syncFromDOM?.(...args),
      settleInlineEdit: (...args: unknown[]) => rtOpsRef.current.settleInlineEdit?.(...args),
      settleBlockStructure: (...args: unknown[]) => rtOpsRef.current.settleBlockStructure?.(...args),
      updateDirtyUI: () => rtOpsRef.current.updateDirtyUI?.(),
      updateEditorToolbar: () => rtOpsRef.current.updateEditorToolbar?.(),
      changeBlockType: (...args: unknown[]) => rtOpsRef.current.changeBlockType?.(...args),
      focusBlockById: (...args: unknown[]) => rtOpsRef.current.focusBlockById?.(...args),
      focusListItemById: (...args: unknown[]) => rtOpsRef.current.focusListItemById?.(...args),
      rememberEditorSelection: () => rtOpsRef.current.rememberEditorSelection?.(),
      restoreSavedEditorSelection: () => rtOpsRef.current.restoreSavedEditorSelection?.(),
      showToast: (message: string) => rtOpsRef.current.showToast?.(message),
    };
  }

  const toolbarRef = useRef<HTMLDivElement>(null);
  const overflowBtnRef = useRef<HTMLButtonElement>(null);
  const toolbarPickerWidthsRef = useRef<Record<string, number>>({});
  const repositionOverflowMenuRef = useRef<(sync?: boolean) => void>(() => {});
  const blockPickerRef = useRef<HTMLButtonElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const blocksRef = useRef<HTMLDivElement>(null);
  const linkInsertRef = useRef<PendingLinkInsertState | null>(null);
  const linkHoverRef = useRef<LinkHoverState | null>(null);
  const linkHoverBarRef = useRef<HTMLDivElement>(null);
  const linkHoverHideTimerRef = useRef<number | null>(null);
  const linkHoverOverLinkRef = useRef(false);
  const linkHoverOverBarRef = useRef(false);
  const editLinkRef = useRef<ExistingLinkEditState | null>(null);
  const secretInsertRangeRef = useRef<SavedSecretInsertRange | null>(null);
  const secretInsertBusyRef = useRef(false);
  const secretHoverRef = useRef<SecretHoverState | null>(null);
  const secretHoverBarRef = useRef<HTMLDivElement>(null);
  const secretHoverHideTimerRef = useRef<number | null>(null);
  const secretHoverOverFieldRef = useRef(false);
  const secretHoverOverBarRef = useRef(false);
  const editSecretRef = useRef<ExistingSecretEditState | null>(null);
  const secretEditBusyRef = useRef(false);
  const secretReadRef = useRef<SecretReadPreviewState | null>(null);
  const secretReadHideTimerRef = useRef<number | null>(null);
  const secretReadOverFieldRef = useRef(false);
  const secretReadOverPreviewRef = useRef(false);
  const secretReadSeqRef = useRef(0);
  const richMenuRef = useRef<HTMLDivElement>(null);
  const blockHeadingSubmenuRef = useRef<HTMLDivElement>(null);
  const blockHeadingParentRef = useRef<HTMLButtonElement>(null);
  const blockHeadingCloseTimer = useRef<number | null>(null);
  const noteRef = useRef(note);
  const allNotesRef = useRef(allNotes);
  const activeTableCellRef = useRef<{ blockId: string; row: number; col: number } | null>(null);
  const outlineListRef = useRef<HTMLElement>(null);
  const outlineMarqueeFramesRef = useRef(new Map<HTMLElement, number>());
  const outlineLabelTextRef = useRef(new Map<string, string>());

  // The outline stays single-line with an ellipsis at rest. Only a row that
  // hides more than 8px travels, at the library title's 30px/s, and only while
  // hovered or keyboard-focused. A pending frame is cancelled when the row
  // leaves, its rail changes width, or the component unmounts.
  const restOutlineMarquee = (item: HTMLElement | null) => {
    if (!item) return;
    const pending = outlineMarqueeFramesRef.current.get(item);
    if (pending !== undefined) {
      window.cancelAnimationFrame(pending);
      outlineMarqueeFramesRef.current.delete(item);
    }
    delete item.dataset.marquee;
    item.style.removeProperty("--note-marquee-range");
    item.style.removeProperty("--note-marquee-duration");
  };

  const startOutlineMarquee = (
    item: HTMLElement | null,
    { force = false }: { force?: boolean } = {},
  ) => {
    if (!item?.isConnected || item.dataset.marquee !== undefined) return;
    if (outlineMarqueeFramesRef.current.has(item)) return;
    const frame = window.requestAnimationFrame(() => {
      outlineMarqueeFramesRef.current.delete(item);
      if (!item.isConnected) return;
      if (!(force || item.matches(":hover") || item.matches(":focus-visible"))) return;
      if (item.dataset.marquee !== undefined) return;
      const label = item.querySelector<HTMLElement>(".outline-item-label");
      if (!label) return;
      const timing = outlineMarqueeTiming(label.scrollWidth, label.clientWidth);
      if (!timing) return;
      item.style.setProperty("--note-marquee-range", `${timing.range}px`);
      item.style.setProperty("--note-marquee-duration", `${timing.durationMs}ms`);
      item.dataset.marquee = "";
    });
    outlineMarqueeFramesRef.current.set(item, frame);
  };

  const refreshOutlineMarquees = () => {
    const list = outlineListRef.current;
    if (!list) return;
    list.querySelectorAll<HTMLElement>(".outline-item").forEach((item) => {
      const stillRevealed = item.matches(":hover") || item.matches(":focus-visible");
      if (!stillRevealed && item.dataset.marquee === undefined) return;
      restOutlineMarquee(item);
      if (stillRevealed) startOutlineMarquee(item, { force: true });
    });
  };

  // React owns the label text; restart a live marquee only when that text
  // actually changed (e.g. editing a heading), not on unrelated re-renders.
  useLayoutEffect(() => {
    const list = outlineListRef.current;
    const nextLabels = new Map<string, string>();
    list?.querySelectorAll<HTMLElement>(".outline-item").forEach((item) => {
      const target = item.dataset.target;
      if (!target) return;
      const travel = item.querySelector<HTMLElement>(".outline-item-travel");
      const text = travel?.textContent ?? "";
      nextLabels.set(target, text);
      const previous = outlineLabelTextRef.current.get(target);
      if (previous !== undefined && previous !== text) {
        restOutlineMarquee(item);
        startOutlineMarquee(item);
      }
    });
    outlineLabelTextRef.current = nextLabels;
  });

  useEffect(() => {
    const list = outlineListRef.current;
    if (!list || typeof ResizeObserver !== "function") return;
    let lastWidth = list.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = list.clientWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      refreshOutlineMarquees();
    });
    observer.observe(list);
    return () => observer.disconnect();
    // The observer uses the mount-time helper closures, which only touch refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      for (const frame of outlineMarqueeFramesRef.current.values()) {
        window.cancelAnimationFrame(frame);
      }
      outlineMarqueeFramesRef.current.clear();
    },
    [],
  );

  // The title is an uncontrolled contentEditable. External renames (the tree
  // or「重命名 / 移动」) change note.title in App state without changing this
  // editor's mount key, so mirror that value into the DOM whenever the title
  // itself is not the surface being typed in. Typing and undo/redo keep their
  // own DOM and remount behaviour.
  useEffect(() => {
    const titleEl = scrollerRef.current?.querySelector<HTMLElement>(".doc-title");
    if (!titleEl || document.activeElement === titleEl) return;
    const nextTitle = note.title;
    if (titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;
    titleEl.setAttribute("data-empty", nextTitle.length ? "false" : "true");
  }, [note.id, note.title, mode, epoch]);

  // A wikilink or backlink click can switch notes (mounting this editor) or
  // stay in place. Once the target document is on screen, bring the exact
  // occurrence/heading into view and leave a short highlight behind.
  const revealTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const request = revealLink;
    if (!request || request.noteId !== note.id) return;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const root = blocksRef.current;
      let unit: HTMLElement | null = null;
      if (root && request.kind === "occurrence" && request.target != null) {
        const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a.wikilink"));
        const matching = links.filter(
          (link) => (link.dataset.link || link.textContent || "").trim() === request.target,
        );
        const link = matching[request.occurrence ?? 0] ?? matching[0] ?? null;
        unit = link?.closest<HTMLElement>(".block-unit") ?? null;
      } else if (root && request.kind === "anchor") {
        const anchor = (request.anchor ?? "").replace(/^#/, "").trim();
        if (anchor.startsWith("^")) {
          unit = root.querySelector<HTMLElement>(
            `.block-unit[data-block-id="${CSS.escape(anchor.slice(1))}"]`,
          );
        } else if (anchor) {
          const heading = findHeadingForAnchor(note.blocks, anchor);
          if (heading) {
            unit = root.querySelector<HTMLElement>(
              `.block-unit[data-block-id="${CSS.escape(heading.id)}"]`,
            );
          }
        }
      }
      if (unit) {
        root?.querySelectorAll<HTMLElement>(".block-unit.is-link-reveal").forEach((previous) => {
          previous.classList.remove("is-link-reveal");
        });
        unit.classList.add("is-link-reveal");
        const reduceMotion =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        unit.scrollIntoView({
          behavior: reduceMotion ? "auto" : "smooth",
          block: "center",
          inline: "nearest",
        });
        if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current);
        const highlighted = unit;
        revealTimerRef.current = window.setTimeout(() => {
          highlighted.classList.remove("is-link-reveal");
          revealTimerRef.current = null;
        }, 2400);
      }
      onRevealLinkHandled?.(request.id);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
    // The request id is the acknowledgement key; transient prop identities
    // (the blocks array or callback) must not scroll the same request twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealLink?.id, revealLink?.noteId, note.id]);
  useEffect(
    () => () => {
      if (revealTimerRef.current !== null) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
    },
    [],
  );

  const pendingFocusRef = useRef<FocusTarget | null>(null);
  const slashRef = useRef<SlashState | null>(null);
  const wikiRef = useRef<WikiState | null>(null);
  const slashRecentRef = useRef<SlashCommand["id"][]>([]);
  const dragStateRef = useRef<{
    blockId: string;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
    slot: number | null;
  } | null>(null);
  const dragSuppressClickRef = useRef(0);
  const dragSelectionRef = useRef<Range | null>(null);
  const dragPointerRef = useRef<DragPointerState | null>(null);
  const dragRepaintFrameRef = useRef<number | null>(null);
  // Remembers the soft line inserted by the previous plain Enter so that a
  // second consecutive Enter can split in the middle of a paragraph, not only
  // at its trailing empty line. Any typing, caret move or other key clears it.
  const softEnterChainRef = useRef<SoftEnterChain | null>(null);
  // IME preedit needs a temporary zero-width caret anchor after a trailing
  // inline element. Leave it untouched until compositionend so Chromium can
  // replace the preedit normally.
  const compositionActiveRef = useRef(false);
  const compositionCaretAnchorRef = useRef<Text | null>(null);
  const historyRef = useRef<HistoryState>({
    past: [],
    future: [],
    settled: { title: note.title, blocks: cloneBlocks(note.blocks) },
    groupBefore: null,
    groupTimer: null,
  });

  useEffect(() => {
    noteRef.current = note;
    allNotesRef.current = allNotes;
  }, [note, allNotes]);

  /* ───────────────────────── Snapshot + history ───────────────────────── */

  function collectSnapshot(): EditorSnapshot {
    const current = noteRef.current;
    const titleEl = document.querySelector<HTMLElement>(".doc-title");
    const title = titleEl ? (titleEl.textContent ?? "").replace(/\r?\n/g, " ") : current.title;
    const blocks = current.blocks.map((block) => {
      const unit = unitFor(block.id);
      if (!unit) return block;
      switch (block.type) {
        case "lead":
        case "p":
        case "quote":
        case "callout": {
          const el = unit.querySelector<HTMLElement>(`[data-id="${CSS.escape(block.id)}"][contenteditable]`);
          if (!el) return block;
          const html = cleanInlineHtml(el.innerHTML);
          return html === block.html ? block : { ...block, html };
        }
        case "heading": {
          const el = unit.querySelector<HTMLElement>(".block-heading");
          if (!el) return block;
          const text = el.textContent ?? "";
          return text === block.text ? block : { ...block, text };
        }
        case "list": {
          const items = listItemsOf(block);
          let changed = false;
          const nextItems = items.map((item) => {
            const el = unit.querySelector<HTMLElement>(
              `.block-list-item[data-list-id="${CSS.escape(item.id)}"]`,
            );
            if (!el) return item;
            const html = cleanInlineHtml(el.innerHTML);
            if (html === (item.html || "")) return item;
            changed = true;
            return { ...item, html };
          });
          if (!changed) return block;
          return {
            ...block,
            items: nextItems,
            html: nextItems.map((item) => item.html || "").join("<br>"),
          } as Block;
        }
        case "tasks": {
          let changed = false;
          const items = block.items.map((item) => {
            const el = unit.querySelector<HTMLElement>(
              `.task[data-task-id="${CSS.escape(item.id)}"] .task-text`,
            );
            if (!el) return item;
            const html = cleanInlineHtml(el.innerHTML);
            if (html === item.html) return item;
            changed = true;
            return { ...item, html };
          });
          return changed ? { ...block, items } : block;
        }
        case "code": {
          const el = unit.querySelector<HTMLElement>(".block-code-input");
          if (!el) return block;
          const text = stripZeroWidth(el.textContent ?? "");
          if (text === block.text) return block;
          return { ...block, text, html: codeSearchHtml(text) };
        }
        case "table": {
          const trs = Array.from(unit.querySelectorAll<HTMLTableRowElement>("table tr"));
          if (!trs.length) return block;
          const rows = trs.map((tr) =>
            Array.from(tr.children).map((cell) => (cell.textContent ?? "").replace(/\u00a0/g, " ")),
          );
          return { ...block, rows, html: tableSearchHtml(rows) };
        }
        default:
          return block;
      }
    });
    return { title, blocks };
  }

  function refreshHistory(): void {
    const history = historyRef.current;
    const next = { canUndo: history.past.length > 0, canRedo: history.future.length > 0 };
    setHistoryState((previous) => (previous.canUndo === next.canUndo && previous.canRedo === next.canRedo ? previous : next));
  }

  function flushPendingGroup(): void {
    const history = historyRef.current;
    if (history.groupTimer !== null) {
      window.clearTimeout(history.groupTimer);
      history.groupTimer = null;
    }
    if (!history.groupBefore) return;
    const before = history.groupBefore;
    const current = collectSnapshot();
    history.groupBefore = null;
    if (!sameSnapshot(before, current)) {
      history.past.push(before);
      if (history.past.length > 120) history.past.shift();
      history.future = [];
    }
    history.settled = current;
    refreshHistory();
  }

  function recordEdit(): void {
    const history = historyRef.current;
    history.future = [];
    if (!history.groupBefore) history.groupBefore = cloneSnapshot(history.settled);
    if (history.groupTimer !== null) window.clearTimeout(history.groupTimer);
    history.groupTimer = window.setTimeout(() => {
      flushPendingGroup();
    }, 750);
    refreshHistory();
  }

  function prepareStructural(): EditorSnapshot {
    flushPendingGroup();
    return collectSnapshot();
  }

  function commitBlocks(current: EditorSnapshot, nextBlocks: Block[], focus?: FocusTarget): void {
    const history = historyRef.current;
    if (history.groupTimer !== null) {
      window.clearTimeout(history.groupTimer);
      history.groupTimer = null;
    }
    history.groupBefore = null;
    history.past.push(cloneSnapshot(current));
    if (history.past.length > 120) history.past.shift();
    history.future = [];
    const blocks = cloneBlocks(nextBlocks);
    history.settled = { title: current.title, blocks: cloneBlocks(blocks) };
    if (focus) pendingFocusRef.current = focus;
    onReplaceBlocks(blocks);
    setEpoch((value) => value + 1);
    if (focus?.blockId) setActiveBlockId(focus.blockId);
    refreshHistory();
  }

  function currentFocusTarget(): FocusTarget | null {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches('[contenteditable="true"]')) {
      const unit = closestBlockUnit(active);
      if (unit?.dataset.blockId) {
        const isTask = active.classList.contains("task-text");
        return { blockId: unit.dataset.blockId, editableId: isTask ? active.dataset.id : undefined, position: "end" };
      }
    }
    return null;
  }

  /* ───────────────────────── Cross-block selection ───────────────────────── */

  function clearDragSelectionState(): void {
    const saved = dragSelectionRef.current;
    dragSelectionRef.current = null;
    if (saved && !dragPointerRef.current) {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Non-critical: an external selection can only make the next drag less predictable.
      }
    }
    setDragRects([]);
    setCustomSelection(false);
  }

  function paintDragSelection(range: Range | null): void {
    const root = blocksRef.current;
    if (!range || range.collapsed || !root) {
      setDragRects([]);
      return;
    }
    setDragRects(rangeTextRects(range, root));
  }

  function scheduleDragSelectionRepaint(): void {
    if (!dragSelectionRef.current || dragRepaintFrameRef.current !== null) return;
    dragRepaintFrameRef.current = window.requestAnimationFrame(() => {
      dragRepaintFrameRef.current = null;
      const saved = dragSelectionRef.current;
      if (!saved) return;
      if (!saved.startContainer.isConnected || !saved.endContainer.isConnected) {
        clearDragSelectionState();
        return;
      }
      paintDragSelection(saved);
    });
  }

  function beginBlocksPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    softEnterChainRef.current = null;
    if (mode !== "edit" || event.button !== 0 || !event.isPrimary) return;
    const target = event.target as Element | null;
    if (!target) return;
    if (
      target.closest(
        "button, a.wikilink, .task-box, .block-rail, .block-handle, .block-code-head, .block-code-gutter, [data-table-cell]",
      )
    ) {
      return;
    }
    const root = blocksRef.current;
    const editable = target.closest<HTMLElement>('#blocks [contenteditable="true"]');
    if (!root || !editable || !root.contains(editable) || editable.closest("table")) return;
    if (editable.closest(".block-code-head, .block-code-gutter")) return;
    const unit = editable.closest<HTMLElement>(".block-unit");
    const blockId = unit?.dataset.blockId || "";
    if (!blockId) return;
    const caret = caretRangeAtPoint(event.clientX, event.clientY);
    if (!caret || !editable.contains(caret.startContainer)) return;
    clearDragSelectionState();
    dragPointerRef.current = {
      pointerId: event.pointerId,
      startEditable: editable,
      startBlockId: blockId,
      startNode: caret.startContainer,
      startOffset: caret.startOffset,
      startX: event.clientX,
      startY: event.clientY,
      cross: false,
      range: null,
    };
  }

  function markCustomSelection(range: Range): void {
    dragSelectionRef.current = range.cloneRange();
    setCustomSelection(true);
    paintDragSelection(range);
    setSelectionMenu(null);
  }

  /**
   * Model-level delete for a range spanning hosts/styled blocks. It never
   * merges unselected text into another block's style: partially selected
   * blocks keep their own container and remaining inline markup, fully
   * covered blocks disappear, and the caret lands at the anchor block's end.
   */
  function deleteBlocksSelection(range: Range): boolean {
    const root = blocksRef.current;
    if (!root || range.collapsed) return false;
    flushPendingGroup();
    const base = collectSnapshot();
    const blocks = cloneBlocks(base.blocks);
    const units = Array.from(root.querySelectorAll<HTMLElement>(".block-unit")).filter((unit) =>
      range.intersectsNode(unit),
    );
    if (!units.length) return false;
    const firstBlockId = units[0].dataset.blockId || "";
    const firstBlockIndex = Math.max(
      0,
      blocks.findIndex((block) => block.id === firstBlockId),
    );
    const removeIds = new Set<string>();
    const editableForBlock = (unit: HTMLElement): HTMLElement | null =>
      unit.querySelector<HTMLElement>('[data-editable="true"]');
    const beforePart = (editable: HTMLElement, startIn: boolean): string =>
      startIn ? sliceHtmlBetween(editable, 0, range.startContainer, range.startOffset) : "";
    const afterPart = (editable: HTMLElement, endIn: boolean): string =>
      endIn ? sliceHtmlBetween(range.endContainer, range.endOffset, editable, editable.childNodes.length) : "";

    for (const unit of units) {
      const blockId = unit.dataset.blockId || "";
      const index = blocks.findIndex((block) => block.id === blockId);
      if (index < 0) continue;
      const block = blocks[index];
      if (block.type === "hr") {
        removeIds.add(blockId);
        continue;
      }
      if (block.type === "tasks") {
        const nextItems: TaskItem[] = [];
        for (const item of block.items) {
          const textEl = unit.querySelector<HTMLElement>(
            `.task[data-task-id="${CSS.escape(item.id)}"] .task-text`,
          );
          if (!textEl || !range.intersectsNode(textEl)) {
            nextItems.push(item);
            continue;
          }
          const clip = clipRangeToElement(textEl, range);
          if (!clip) {
            nextItems.push(item);
            continue;
          }
          if (clip.full) continue;
          const html = sanitizeInlineHtml(
            `${beforePart(textEl, clip.startIn)}${afterPart(textEl, clip.endIn)}`,
          );
          if (htmlToPlainText(html, true).replace(/\u200b/g, "").trim()) {
            nextItems.push({ ...item, html });
          }
        }
        if (!nextItems.length) removeIds.add(blockId);
        else blocks[index] = { ...block, items: nextItems };
        continue;
      }
      if (block.type === "list") {
        const original = listItemsOf(block);
        const nextItems: ListItemModel[] = [];
        for (const item of original) {
          const textEl = unit.querySelector<HTMLElement>(
            `.block-list-item[data-list-id="${CSS.escape(item.id)}"]`,
          );
          if (!textEl || !range.intersectsNode(textEl)) {
            nextItems.push(item);
            continue;
          }
          const clip = clipRangeToElement(textEl, range);
          if (!clip) {
            nextItems.push(item);
            continue;
          }
          if (clip.full) continue;
          const html = sanitizeInlineHtml(
            `${beforePart(textEl, clip.startIn)}${afterPart(textEl, clip.endIn)}`,
          );
          if (htmlToPlainText(html, true).replace(/\u200b/g, "").trim()) {
            nextItems.push({ ...item, html });
          }
        }
        if (!nextItems.length) removeIds.add(blockId);
        else {
          const firstSurvivor = original.findIndex((item) => nextItems.some((kept) => kept.id === item.id));
          const removedBefore = firstSurvivor > 0 ? firstSurvivor : 0;
          blocks[index] = withListItems(block as ListBlockModel, nextItems, {
            start: block.ordered && removedBefore > 0 ? listStart(block) + removedBefore : undefined,
          });
        }
        continue;
      }
      if (block.type === "table") {
        const rows = block.rows.map((row) => [...row]);
        block.rows.forEach((row, rowIndex) => {
          row.forEach((_value, colIndex) => {
            const cell = unit.querySelector<HTMLElement>(
              `[data-table-cell="${rowIndex}-${colIndex}"]`,
            );
            if (!cell || !range.intersectsNode(cell)) return;
            const clip = clipRangeToElement(cell, range);
            if (!clip) return;
            if (clip.full) {
              rows[rowIndex][colIndex] = "";
              return;
            }
            rows[rowIndex][colIndex] = nodesPlainText(
              (() => {
                const holder = document.createElement("div");
                holder.innerHTML = `${beforePart(cell, clip.startIn)}${afterPart(cell, clip.endIn)}`;
                return holder;
              })(),
            ).replace(/\u200b/g, "").trim();
          });
        });
        if (rows.every((row) => row.every((value) => !String(value).trim()))) {
          removeIds.add(blockId);
        } else {
          blocks[index] = { ...block, rows, html: tableSearchHtml(rows) };
        }
        continue;
      }
      const editable = editableForBlock(unit);
      if (!editable) continue;
      const clip = clipRangeToElement(editable, range);
      if (!clip) continue;
      if (clip.full) {
        if (block.type === "code") {
          blocks[index] = { ...block, text: "", html: codeSearchHtml("") };
        } else {
          removeIds.add(blockId);
        }
        continue;
      }
      const before = beforePart(editable, clip.startIn);
      const after = afterPart(editable, clip.endIn);
      if (block.type === "heading") {
        const text = htmlToPlainText(`${before}${after}`, true).replace(/\s+/g, " ").trim();
        if (!text) removeIds.add(blockId);
        else blocks[index] = { ...block, text };
      } else if (block.type === "code") {
        const holder = document.createElement("div");
        holder.innerHTML = `${before}${after}`;
        const text = nodesPlainText(holder)
          .replaceAll("\u200b", "")
          .replace(/\u00a0/g, " ")
          .replace(/\r\n?/g, "\n")
          .replace(/\n+$/g, "");
        blocks[index] = { ...block, text, html: codeSearchHtml(text) };
      } else {
        const html = sanitizeInlineHtml(`${before}${after}`);
        if (!htmlToPlainText(html, true).replace(/\u200b/g, "").trim()) removeIds.add(blockId);
        else blocks[index] = { ...block, html };
      }
    }

    let next = blocks.filter((block) => !removeIds.has(block.id));
    if (!next.length) {
      const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
      paragraph.html = "";
      next = [paragraph];
    }
    const anchorIndex = Math.max(0, Math.min(firstBlockIndex, next.length - 1));
    let anchor: Block | undefined = next[anchorIndex];
    let cursor = anchorIndex;
    while (anchor && anchor.type === "hr" && cursor < next.length - 1) {
      cursor += 1;
      anchor = next[cursor];
    }
    if (anchor?.type === "hr") {
      anchor = [...next].reverse().find((block) => block.type !== "hr");
    }
    const focus = anchor ? focusTargetForBlock(anchor, "end") : null;
    clearDragSelectionState();
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, focus ?? undefined);
    return true;
  }

  function deleteFullySelectedSpecialBlock(
    blockId: string,
    editable: HTMLElement,
    range: Range,
  ): boolean {
    const selectedText = normalizedSelectionText(range.toString());
    const editableText = normalizedSelectionText(nodesPlainText(editable));
    if (!editableText || selectedText !== editableText) return false;
    const base = collectSnapshot();
    base.blocks = cloneBlocks(base.blocks);
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return false;
    const block = base.blocks[index];
    if (block.type === "list") {
      const items = listItemsOf(block).map((item) => ({ ...item }));
      const itemId = editable.dataset.listId || "";
      const itemIndex = items.findIndex((item) => item.id === itemId);
      if (itemIndex < 0) return false;
      if (items.length > 1) {
        items.splice(itemIndex, 1);
        const nextBlock = withListItems(block as ListBlockModel, items, {
          start: block.ordered && itemIndex === 0 ? listStart(block) + 1 : undefined,
        });
        const next = base.blocks.map((entry, at) => (at === index ? nextBlock : entry));
        const nextItem = items[Math.min(itemIndex, items.length - 1)];
        clearDragSelectionState();
        closeSlashMenu();
        closeWikiMenu();
        commitBlocks(base, next, {
          blockId,
          editableId: nextItem.id,
          position: itemIndex < items.length ? "start" : "end",
        });
        return true;
      }
    }
    const deletable =
      block.type === "list" ||
      block.type === "quote" ||
      block.type === "callout" ||
      block.type === "heading" ||
      (block.type === "tasks" && block.items.length === 1);
    if (!deletable) return false;
    let next = base.blocks.filter((_, at) => at !== index);
    if (!next.length) {
      const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
      paragraph.html = "";
      next = [paragraph];
    }
    const previous = [...next.slice(0, index)].reverse().find((entry) => entry.type !== "hr");
    const following = next.slice(index).find((entry) => entry.type !== "hr");
    const focusBlock = previous ?? following ?? next[0];
    const focus = focusTargetForBlock(focusBlock, previous ? "end" : "start");
    clearDragSelectionState();
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, focus ?? undefined);
    return true;
  }

  function applyHistory(direction: "undo" | "redo"): void {
    if (mode !== "edit") return;
    closeAllMenus();
    flushPendingGroup();
    const history = historyRef.current;
    const source = direction === "undo" ? history.past : history.future;
    if (!source.length) return;
    const target = source.pop()!;
    const current = collectSnapshot();
    if (!sameSnapshot(target, current)) {
      (direction === "undo" ? history.future : history.past).push(current);
    }
    history.settled = cloneSnapshot(target);
    history.groupBefore = null;
    if (history.groupTimer !== null) {
      window.clearTimeout(history.groupTimer);
      history.groupTimer = null;
    }
    const focus = currentFocusTarget();
    pendingFocusRef.current = focus && target.blocks.some((block) => block.id === focus.blockId)
      ? focus
      : { blockId: target.blocks[0]?.id ?? null, position: "end" };
    setActiveBlockId((previous) =>
      target.blocks.some((block) => block.id === previous) ? previous : (target.blocks[0]?.id ?? null),
    );
    onApplySnapshot(cloneSnapshot(target));
    setEpoch((value) => value + 1);
    refreshHistory();
  }

  /* ───────────────────────── Menus / overlays ───────────────────────── */

  function closeBlockHeadingSubmenuNow(): void {
    if (blockHeadingCloseTimer.current !== null) {
      window.clearTimeout(blockHeadingCloseTimer.current);
      blockHeadingCloseTimer.current = null;
    }
    setBlockHeadingSubmenuOpen(false);
  }

  function closeToolbarPopovers(): void {
    setBlockMenuOpen(false);
    closeBlockHeadingSubmenuNow();
    setOverflowOpen(false);
    setTableSizePicker(null);
    setMoreOpen(false);
    closeLinkPopover(false);
    closeSecretInsertPopover(false);
    closeEditSecretForm(false);
    rich.colorPicker?.close?.();
    setRichMenu(null);
  }

  function closeSlashMenu(): void {
    slashRef.current = null;
    setSlash(null);
  }

  function closeWikiMenu(): void {
    wikiRef.current = null;
    setWiki(null);
  }

  function closeAllMenus(): void {
    closeToolbarPopovers();
    closeSlashMenu();
    closeWikiMenu();
    closeEditLinkForm(false);
    hideLinkHoverBar();
    hideSecretHoverBar();
    setCodeOptions(null);
    setTableSizePicker(null);
    setContext(null);
    setSelectionMenu(null);
  }

  function cancelBlockHeadingClose(): void {
    if (blockHeadingCloseTimer.current !== null) {
      window.clearTimeout(blockHeadingCloseTimer.current);
      blockHeadingCloseTimer.current = null;
    }
  }

  function scheduleBlockHeadingClose(): void {
    cancelBlockHeadingClose();
    blockHeadingCloseTimer.current = window.setTimeout(() => {
      blockHeadingCloseTimer.current = null;
      const active = document.activeElement;
      if (
        active instanceof Node &&
        (blockHeadingParentRef.current?.contains(active) || blockHeadingSubmenuRef.current?.contains(active))
      ) {
        return;
      }
      setBlockHeadingSubmenuOpen(false);
    }, 180);
  }

  function openBlockHeadingSubmenu(focusFirst: boolean): void {
    cancelBlockHeadingClose();
    setBlockHeadingSubmenuOpen(true);
    if (focusFirst) {
      window.setTimeout(() => {
        const menu = blockHeadingSubmenuRef.current;
        if (!menu) return;
        const target =
          menu.querySelector<HTMLElement>('[aria-checked="true"]') ??
          menu.querySelector<HTMLElement>('[role^="menuitem"]');
        target?.focus({ preventScroll: true });
      }, 0);
    }
  }

  /* ───────────────────────── Focus after structural render ───────────────────────── */

  useLayoutEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    focusTargetFor(target);
    scheduleEditorCaretReveal();
  }, [epoch]);

  /* ───────────────────────── Approved rich-text controller bridge ───────────────────────── */

  function rtSyncFromDom(notify = true): boolean {
    const snapshot = collectSnapshot();
    const previous = noteRef.current;
    // Capture the model before reconciling. In-place reconciliation keeps
    // command references valid, so comparing after mutation would always see
    // identical objects and never notify App (losing inline formatting on save).
    const beforeBlocks = JSON.stringify(previous.blocks);
    const oldById = new Map(previous.blocks.map((block) => [block.id, block] as const));
    const nextBlocks = snapshot.blocks.map((fresh) => {
      const old = oldById.get(fresh.id);
      if (!old || old.type !== fresh.type) return fresh;
      if (fresh.type === "list" && old.type === "list") {
        const oldItems = listItemsOf(old as any);
        const freshItems = listItemsOf(fresh as any);
        if (oldItems.length === freshItems.length) {
          freshItems.forEach((item, index) => Object.assign(oldItems[index], item));
          Object.assign(old, fresh, { items: oldItems });
          return old;
        }
      }
      Object.assign(old, fresh);
      return old;
    });
    const changed = previous.title !== snapshot.title || beforeBlocks !== JSON.stringify(nextBlocks);
    noteRef.current = { ...previous, title: snapshot.title, blocks: nextBlocks };
    if (changed && notify) onReplaceBlocks(cloneBlocks(nextBlocks));
    return changed;
  }

  function rtSettleInlineEdit(): void {
    // Commands such as line height or indentation also mutate block properties
    // directly before settling. Always publish the reconciled model so App
    // marks the note dirty and schedules its autosave.
    rtSyncFromDom(false);
    recordEdit();
    setRichRevision((value) => value + 1);
    onReplaceBlocks(cloneBlocks(noteRef.current.blocks));
  }

  function rtSettleBlockStructure(): void {
    rtSyncFromDom(false);
    onReplaceBlocks(cloneBlocks(noteRef.current.blocks));
    setEpoch((value) => value + 1);
    setRichRevision((value) => value + 1);
  }

  function rtChangeBlockType(
    blockId: string,
    target: string,
    options: { focus?: boolean } = {},
  ): boolean {
    if (mode !== "edit") return false;
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return false;
    const converted = convertBlock(base.blocks[index], target as BlockTransform, false);
    if (converted === base.blocks[index]) return false;
    const next = base.blocks.map((block, at) => (at === index ? converted : block));
    let focus: FocusTarget | undefined;
    if (converted.type === "hr") focus = focusAroundInsertedDivider(next, index);
    else if (converted.type === "table") {
      focus = { blockId: converted.id, cell: { row: 0, col: 0 }, position: "start" };
    } else if (options.focus !== false) focus = { blockId: converted.id, position: "end" };
    commitBlocks(base, next, focus);
    noteRef.current = { ...noteRef.current, title: base.title, blocks: cloneBlocks(next) };
    return true;
  }

  function rtFocusRequest(blockId: string, editableId?: string, position: "start" | "end" = "end"): boolean {
    pendingFocusRef.current = { blockId, editableId, position };
    setEpoch((value) => value + 1);
    return true;
  }

  function rtRememberSelection(): void {
    const selection = window.getSelection();
    if (!selection?.rangeCount) {
      rtStateRef.current.editorSelection = null;
      richSelectionRef.current = null;
      return;
    }
    const range = selection.getRangeAt(0);
    const editable = elementForNode(range.commonAncestorContainer)?.closest<HTMLElement>(
      '#blocks [contenteditable="true"]',
    );
    if (!editable) {
      // Do not leave an older single-block selection around to be reused for
      // a cross-block or otherwise unsupported selection.
      rtStateRef.current.editorSelection = null;
      richSelectionRef.current = null;
      return;
    }
    rtStateRef.current.editorSelection = { editable, range: range.cloneRange() };
    richSelectionRef.current = { editable, range: range.cloneRange() };
  }

  /** Reapply the selection captured when the rich-text popover opened. */
  function rtRestoreRichSelection(): boolean {
    const saved = richSelectionRef.current;
    if (!saved?.editable?.isConnected || !saved.range?.commonAncestorContainer?.isConnected) return false;
    try {
      saved.editable.focus({ preventScroll: true });
      restoreInlineSelectionRange(saved.editable, saved.range.cloneRange());
      const selection = window.getSelection();
      if (selection?.rangeCount) {
        rtStateRef.current.editorSelection = { editable: saved.editable, range: selection.getRangeAt(0).cloneRange() };
      }
      return true;
    } catch {
      return false;
    }
  }

  function rtRestoreSelection(): boolean {
    const saved = rtStateRef.current.editorSelection;
    if (!saved?.editable?.isConnected || !saved.range) return false;
    const selection = window.getSelection();
    if (!selection) return false;
    try {
      saved.editable.focus({ preventScroll: true });
      restoreInlineSelectionRange(saved.editable, saved.range.cloneRange());
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Live DOM Ranges auto-migrate to a parent boundary when a temporary zero-width
   * caret anchor is removed. If that migration leaves the range at an outside
   * boundary right after a capsule (which Chromium paints inside the capsule),
   * restore the visible outside caret anchor instead of the ambiguous offset.
   */
  function restoreInlineSelectionRange(editable: HTMLElement, range: Range): void {
    if (range.collapsed && editable.contains(range.startContainer)) {
      const inline = precedingInlineAtBoundary(
        range.startContainer,
        range.startOffset,
        editable,
        `a.wikilink, code.inline-code, .${SECRET_FIELD_CLASS}`,
      );
      if (inline && rich?.placeOutsideCaretAfterCapsule?.(inline)) return;
    }
    selectRange(range);
  }

  useLayoutEffect(() => {
    rtOpsRef.current = {
      activeNote: () => noteRef.current,
      blockUnitFor: (blockId: string) => unitFor(blockId),
      syncFromDOM: rtSyncFromDom,
      settleInlineEdit: rtSettleInlineEdit,
      settleBlockStructure: rtSettleBlockStructure,
      updateDirtyUI: () => {},
      updateEditorToolbar: () => {
        setRichRevision((value) => value + 1);
        window.setTimeout(() => updateInlineStateFromSelection(), 0);
      },
      changeBlockType: rtChangeBlockType,
      focusBlockById: (blockId: string, options?: { position?: "start" | "end" }) =>
        rtFocusRequest(blockId, undefined, options?.position ?? "end"),
      focusListItemById: (blockId: string, itemId: string, position: "start" | "end" = "end") =>
        rtFocusRequest(blockId, itemId, position),
      rememberEditorSelection: rtRememberSelection,
      restoreSavedEditorSelection: rtRestoreSelection,
      showToast: (message: string) => onToast?.(message),
      activeNoteId: () => noteRef.current.id,
    };
    if (rich && rtCoreRef.current) {
      rich.attachCore(rtCoreRef.current);
      rich.colorPicker?.mount?.();
    }
  });

  useEffect(() => {
    if (!rich) return;
    if (mode === "read") {
      rich.colorPicker?.close?.();
      rich.resetPending?.();
      rich.cleanupTransientForRead?.();
      rich.clearInlineEditAnchors?.(blocksRef.current);
      setRichMenu(null);
    } else {
      rich.syncInlineEditAnchors?.(blocksRef.current);
    }
    setRichRevision((value) => value + 1);
    // The bridge is a stable singleton; only the mode/epoch decision matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, epoch, note.id]);

  useEffect(
    () => () => {
      if (!rich) return;
      rich.colorPicker?.close?.();
      rich.resetPending?.();
      if (rich.core === rtCoreRef.current) rich.core = null;
    },
    [rich],
  );

  useLayoutEffect(() => {
    if (!richMenu) return;
    const node = richMenuRef.current;
    const anchor = richMenu.anchor;
    if (!node || !anchor?.isConnected) {
      setRichMenu(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const width = node.offsetWidth || 240;
    const height = node.offsetHeight || 220;
    let left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) top = rect.top - height - 6;
    left = Math.round(left);
    top = Math.round(Math.min(Math.max(8, top), Math.max(8, window.innerHeight - height - 8)));
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
  }, [richMenu, richTools, mode]);

  useEffect(() => {
    if (!richMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".rt-popover") || target?.closest(".rt-picker")) return;
      closeRichMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      const anchor = richMenu?.anchor ?? null;
      closeRichMenu();
      // Escape should leave keyboard focus usable. Return to the captured
      // editor selection; only fall back to the trigger when it cannot be
      // restored (for example the note was re-rendered while the menu was open).
      if (!rtRestoreRichSelection()) anchor?.focus?.();
    };
    const onResize = () => closeRichMenu();
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".rt-popover")) return;
      closeRichMenu();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
    // Closing helpers only use stable state setters and the rich-text singleton.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [richMenu]);

  useEffect(() => {
    if (activeBlockId && note.blocks.some((block) => block.id === activeBlockId)) return;
    setActiveBlockId(note.blocks[0]?.id ?? null);
  }, [note.blocks, activeBlockId]);

  const activeBlock = note.blocks.find((block) => block.id === activeBlockId) ?? note.blocks[0] ?? null;
  const headings = noteHeadings(note);
  const characterCount = countNoteCharacters(note);
  const structuralLock = isStructuralBlock(activeBlock);
  const meta = blockMeta(activeBlock);

  /* ───────────────────────── Slash / wiki-link detection ───────────────────────── */

  function slashCommandsFor(query: string): readonly SlashCommand[] {
    const needle = query.trim().toLowerCase();
    const matches = !needle
      ? [...SLASH_COMMANDS]
      : SLASH_COMMANDS.filter((command) => {
          const haystack = `${command.label} ${command.id} ${command.keywords}`.toLowerCase();
          return haystack.includes(needle) || needle.split(/\s+/).every((part) => haystack.includes(part));
        });
    return matches.sort((a, b) => {
      const ai = slashRecentRef.current.indexOf(a.id);
      const bi = slashRecentRef.current.indexOf(b.id);
      if (ai === -1 && bi === -1) return 0;
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }

  function rememberSlashCommand(id: SlashCommand["id"]): void {
    const recent = slashRecentRef.current.filter((entry) => entry !== id);
    recent.unshift(id);
    slashRecentRef.current = recent.slice(0, 4);
  }

  function updateSlashFromEditable(editable: HTMLElement | null, blockId: string): void {
    if (mode !== "edit" || !editable || !editable.isConnected || !editable.matches(SLASH_EDITABLE_SELECTOR)) {
      closeSlashMenu();
      return;
    }
    const before = textBeforeCaret(editable);
    if (before === null) {
      closeSlashMenu();
      return;
    }
    const line = before.slice(before.lastIndexOf("\n") + 1);
    const match = /(^|[\t ])(\/[^\s/]*)$/.exec(line);
    if (!match) {
      closeSlashMenu();
      return;
    }
    const token = match[2];
    const query = token.slice(1);
    const previous = slashRef.current;
    const changed = !previous || previous.blockId !== blockId || previous.query !== query || previous.editable !== editable;
    const commands = slashCommandsFor(query);
    const selected = Math.min(changed ? 0 : previous.selected, Math.max(0, commands.length - 1));
    const next: SlashState = {
      query,
      blockId,
      editable,
      tokenLength: match[0].length,
      selected,
      position: clampMenuPosition(anchorFromCaret(editable), 236, 280),
    };
    slashRef.current = next;
    setSlash(next);
    closeWikiMenu();
  }

  function wikiCandidates(query: string): WikiLinkCandidate[] {
    const needle = query.trim().toLowerCase();
    return Object.values(allNotesRef.current)
      .filter((candidate) => {
        if (!needle) return true;
        const title = (candidate.title.trim() || t("未命名笔记")).toLowerCase();
        return title.includes(needle) || candidate.id.toLowerCase().includes(needle);
      })
      .slice(0, 8)
      .map((candidate) => ({
        id: candidate.id,
        title: candidate.title.trim() || t("未命名笔记"),
        tag: candidate.tag || t("笔记"),
      }));
  }

  function updateWikiFromEditable(editable: HTMLElement | null, blockId: string, itemId?: string): void {
    if (mode !== "edit" || !editable || !editable.isConnected || !editable.matches(WIKI_EDITABLE_SELECTOR)) {
      closeWikiMenu();
      return;
    }
    const before = textBeforeCaret(editable);
    if (before === null) {
      closeWikiMenu();
      return;
    }
    const match = /\[\[([^\[\]\n]*)$/.exec(before);
    if (!match) {
      closeWikiMenu();
      return;
    }
    const query = match[1];
    const previous = wikiRef.current;
    const changed =
      !previous ||
      previous.blockId !== blockId ||
      previous.itemId !== itemId ||
      previous.query !== query ||
      previous.editable !== editable;
    const candidates = wikiCandidates(query);
    const selected = Math.min(changed ? 0 : previous.selected, Math.max(0, candidates.length - 1));
    const next: WikiState = {
      query,
      blockId,
      itemId,
      editable,
      tokenLength: match[0].length,
      selected,
      position: clampMenuPosition(anchorFromCaret(editable), 300, 240),
    };
    wikiRef.current = next;
    setWiki(next);
  }

  function syncInlineCompletionMenus(editable: HTMLElement | null, blockId: string, itemId?: string): void {
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!block) {
      closeSlashMenu();
      closeWikiMenu();
      return;
    }
    if (editable && editable.matches(SLASH_EDITABLE_SELECTOR)) updateSlashFromEditable(editable, blockId);
    else closeSlashMenu();
    if (!slashRef.current) updateWikiFromEditable(editable, blockId, itemId);
  }

  function applySlashCommand(commandId: SlashCommand["id"]): boolean {
    const state = slashRef.current;
    if (!state) return false;
    const editable = state.editable;
    if (!editable.isConnected) {
      closeSlashMenu();
      return false;
    }
    const rawEnd = rawCaretOffset(editable);
    const rawStart = rawEnd - state.tokenLength;
    if (rawStart < 0 || !deleteEditableTextOffsets(editable, rawStart, rawEnd)) {
      closeSlashMenu();
      return false;
    }
    const remainingText = stripZeroWidth(editable.textContent ?? "").trim();
    const wholeBlock = remainingText === "";
    closeSlashMenu();
    closeWikiMenu();
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === state.blockId);
    if (index < 0) return false;
    const current = base.blocks[index];
    const target = slashTarget(commandId);
    const next = [...base.blocks];
    let focus: FocusTarget | undefined;
    if (wholeBlock) {
      if (target === "hr") {
        const hr = createBlock("hr", current.id);
        next.splice(index, 1, hr);
        focus = focusAroundInsertedDivider(next, index);
      } else {
        const replacement = createBlock(target, current.id);
        next.splice(index, 1, replacement);
        focus =
          replacement.type === "table"
            ? { blockId: replacement.id, cell: { row: 0, col: 0 }, position: "start" }
            : { blockId: replacement.id, position: "start" };
      }
    } else {
      const inserted = createBlock(target, nextBlockId(target === "ul" || target === "ol" ? "li" : "block"));
      if (target === "hr") {
        next.splice(index + 1, 0, inserted);
        focus = focusAroundInsertedDivider(next, index + 1);
      } else {
        next.splice(index + 1, 0, inserted);
        focus =
          inserted.type === "table"
            ? { blockId: inserted.id, cell: { row: 0, col: 0 }, position: "start" }
            : { blockId: inserted.id, position: "start" };
      }
    }
    rememberSlashCommand(commandId);
    commitBlocks(base, next, focus);
    return true;
  }

  function commitWikiLink(noteId?: string): boolean {
    const state = wikiRef.current;
    if (!state) return false;
    const editable = state.editable;
    if (!editable.isConnected) {
      closeWikiMenu();
      return false;
    }
    const candidates = wikiCandidates(state.query);
    const chosen = noteId
      ? candidates.find((candidate) => candidate.id === noteId)
      : candidates[Math.min(state.selected, candidates.length - 1)];
    if (!chosen) {
      closeWikiMenu();
      return false;
    }
    const rawEnd = rawCaretOffset(editable);
    const rawStart = rawEnd - state.tokenLength;
    if (rawStart < 0) {
      closeWikiMenu();
      return false;
    }
    deleteEditableTextOffsets(editable, rawStart, rawEnd);
    const range = currentRange();
    if (!range) {
      closeWikiMenu();
      return false;
    }
    const anchor = document.createElement("a");
    anchor.className = "wikilink";
    anchor.setAttribute("href", "#");
    anchor.setAttribute("contenteditable", "false");
    anchor.dataset.link = isStableNoteId(chosen.id) ? noteIdLinkTarget(chosen.id) : chosen.title;
    anchor.textContent = chosen.title;
    range.insertNode(anchor);
    const after = document.createRange();
    after.setStartAfter(anchor);
    after.collapse(true);
    selectRange(after);
    syncEditableEmptyState(editable);
    closeWikiMenu();
    const html = cleanInlineHtml(editable.innerHTML);
    const unit = closestBlockUnit(anchor);
    const blockId = state.blockId ?? unit?.dataset.blockId;
    if (!blockId) return false;
    if (editable.classList.contains("task-text")) {
      onUpdateTaskHtml(blockId, state.itemId ?? editable.dataset.id ?? "", html);
    } else if (editable.classList.contains("block-heading")) {
      onUpdateHeadingText(blockId, editable.textContent ?? "");
    } else if (editable.classList.contains("block-list-item") && editable.dataset.listId) {
      updateListItemHtml(blockId, editable.dataset.listId, html);
    } else {
      onUpdateInlineHtml(blockId, html);
    }
    recordEdit();
    setActiveBlockId(blockId);
    return true;
  }

  /* ───────────────────────── Inline editing sync ───────────────────────── */

  function handleTitleInput(text: string): void {
    onUpdateTitle(text.replace(/\r?\n/g, " "));
    recordEdit();
  }

  /**
   * Defensive DOM fallback for label edits (IME/drag/programmatic input that
   * bypassed the beforeinput guard): fold controls/line separators to spaces,
   * truncate to the 160-code-point contract, keep payload/data-secret intact,
   * restore a usable caret, and surface the limit with a toast.
   */
  function enforceSecretLabelLimits(editor: HTMLElement | null): boolean {
    // Never rewrite a label while an IME composition is active: replacing
    // label.textContent destroys the composition text node and preedit range.
    // The compositionend handler enforces the limit once composition settles.
    if (!editor || compositionActiveRef.current) return false;
    let changed = false;
    let limited = false;
    for (const label of Array.from(editor.querySelectorAll<HTMLElement>(`.${SECRET_LABEL_CLASS}`))) {
      const raw = secretLabelElementText(label);
      const cleaned = cleanSecretLabelText(raw);
      const normalized = normalizeSecretLabelText(raw);
      const hasMarkup = Boolean(label.querySelector("*"));
      const overLimit = Array.from(cleaned).length > SECRET_LABEL_MAX_CHARS;
      if (cleaned === raw && !overLimit && !hasMarkup) continue;
      const selection = window.getSelection();
      let restoreOffset: number | null = null;
      if (
        document.activeElement === editor &&
        selection &&
        selection.rangeCount > 0 &&
        selection.isCollapsed &&
        selection.anchorNode &&
        label.contains(selection.anchorNode)
      ) {
        try {
          const prefix = document.createRange();
          prefix.selectNodeContents(label);
          prefix.setEnd(selection.anchorNode, selection.anchorOffset);
          restoreOffset = prefix.toString().replace(/\u200b/g, "").length;
        } catch {
          restoreOffset = normalized.length;
        }
      }
      if (label.textContent !== normalized || hasMarkup) {
        label.textContent = normalized;
        changed = true;
        if (restoreOffset !== null && label.firstChild?.nodeType === Node.TEXT_NODE) {
          const range = document.createRange();
          range.setStart(label.firstChild, Math.min(restoreOffset, normalized.length));
          range.collapse(true);
          selectRange(range);
        }
      }
      if (overLimit) limited = true;
    }
    if (limited) onToast(t("显示文本最多 {count} 个字符", { count: SECRET_LABEL_MAX_CHARS }));
    return changed;
  }

  /**
   * Keep direct edits inside the outer label single-line and within 160 code
   * points before the browser mutates the DOM. Normal typing takes the default
   * path; control/newline insertion and overflow are folded/blocked here with
   * a visible limit toast, and the editor state is refreshed via a synthetic
   * input event after our explicit DOM insertion.
   */
  function handleSecretLabelBeforeInput(event: InputEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    // IME composition commits are checked by the input fallback instead.
    if (event.inputType === "insertCompositionText") return;
    const target = event.target instanceof Element ? event.target : null;
    const label = target?.closest<HTMLElement>(`.${SECRET_LABEL_CLASS}`) ?? null;
    if (!label || !blocksRef.current?.contains(label)) return;
    const editor = label.closest<HTMLElement>('[data-editable="true"]');
    if (!editor) return;
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range || !label.contains(range.commonAncestorContainer)) return;
    const lineBreak = event.inputType === "insertLineBreak" || event.inputType === "insertParagraph";
    const rawData = lineBreak ? " " : event.data;
    if (typeof rawData !== "string") return;
    const cleanedInsert = cleanSecretLabelText(rawData);
    const currentLength = Array.from(cleanSecretLabelText(secretLabelElementText(label))).length;
    const selectedLength = Array.from(cleanSecretLabelText(range.toString())).length;
    const insertedLength = Array.from(cleanedInsert).length;
    if (currentLength - selectedLength + insertedLength > SECRET_LABEL_MAX_CHARS) {
      event.preventDefault();
      onToast(t("显示文本最多 {count} 个字符", { count: SECRET_LABEL_MAX_CHARS }));
      return;
    }
    if (!lineBreak && cleanedInsert === event.data) return;
    event.preventDefault();
    if (cleanedInsert) {
      insertTextAtCaretPlain(cleanedInsert);
    } else {
      range.deleteContents();
      range.collapse(true);
      selectRange(range);
    }
    editor.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: event.inputType, data: cleanedInsert }),
    );
  }

  /**
   * Detect a link/secret field that ends exactly at a collapsed caret boundary
   * even when the selection sits at offset 0 of the following text node, or
   * inside an inline wrapper after the field. Chromium resolves those positions
   * back to the preceding inline element for IME composition.
   */
  function precedingInlineAtBoundary(
    container: Node,
    offset: number,
    editable: HTMLElement,
    selector: string,
  ): HTMLElement | null {
    const lastInlineIn = (node: Node | null): HTMLElement | null => {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
      const element = node as Element;
      if (element.matches(selector) && editable.contains(element)) return element as HTMLElement;
      if (!INLINE_BOUNDARY_TAGS.has(element.tagName)) return null;
      return lastInlineIn(element.lastChild);
    };
    if (container.nodeType === Node.ELEMENT_NODE && offset > 0) {
      return lastInlineIn(container.childNodes[offset - 1] ?? null);
    }
    if (offset > 0) return null;
    let current: Node | null = container;
    while (current && current !== editable) {
      const previous = current.previousSibling;
      if (previous) return lastInlineIn(previous);
      if (current.parentNode === editable) break;
      current = current.parentNode;
    }
    return null;
  }

  /**
   * Return the capsule that ends immediately before the caret's outside
   * boundary (following text offset 0, wrapper start or parent boundary after
   * a capsule). A caret inside a link/secret label — including its label tail —
   * is not a boundary and stays inside that label for typing and IME.
   */
  function boundaryInlineElementAtCaret(): HTMLElement | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return null;
    const node = range.startContainer;
    const editable = closestEditable(node);
    if (!editable || !editable.closest("#blocks") || !editable.isContentEditable) return null;
    return precedingInlineAtBoundary(
      node,
      range.startOffset,
      editable,
      `a.wikilink, code.inline-code, .${SECRET_FIELD_CLASS}`,
    );
  }

  function handleTrailingInlineBeforeInput(event: InputEvent): void {
    if (event.defaultPrevented) return;
    if (event.inputType !== "insertText" && event.inputType !== "insertReplacementText") return;
    if (typeof event.data !== "string" || !event.data) return;
    const inline = boundaryInlineElementAtCaret();
    if (!inline) return;
    const parent = inline.parentNode;
    const editable = closestEditable(inline);
    if (!parent || !editable || !editable.isContentEditable) return;
    event.preventDefault();
    editable.focus({ preventScroll: true });
    const next = inline.nextSibling;
    let textNode = next && next.nodeType === Node.TEXT_NODE ? (next as Text) : null;
    if (textNode) {
      textNode.insertData(0, event.data);
    } else {
      textNode = document.createTextNode(event.data);
      parent.insertBefore(textNode, next);
    }
    const caret = document.createRange();
    caret.setStart(textNode, event.data.length);
    caret.collapse(true);
    selectRange(caret);
    editable.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: event.inputType, data: event.data }),
    );
  }

  /**
   * A caret at offset 0 of the text node right after a link/secret field is
   * still treated as the inline tail by Chromium's IME. Move the composition
   * target into a real text node beyond a disposable zero-width caret anchor
   * before the IME starts, so preedit and committed text stay outside the tag.
   */
  function escapeTrailingInlineForComposition(): void {
    const inline = boundaryInlineElementAtCaret();
    if (!inline || !inline.parentNode) return;
    const editable = closestEditable(inline);
    if (!editable || !editable.isContentEditable) return;
    const range = currentRange();
    if (!range || !range.collapsed || !editable.contains(range.commonAncestorContainer)) return;
    editable.focus({ preventScroll: true });
    selectRange(range);
    const anchor = document.createTextNode(ZERO_WIDTH);
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const text = range.startContainer as Text;
      const offset = Math.max(0, Math.min(range.startOffset, text.data.length));
      if (offset >= text.data.length) {
        text.parentNode?.insertBefore(anchor, text.nextSibling);
      } else if (offset === 0) {
        text.parentNode?.insertBefore(anchor, text);
      } else {
        const rest = text.splitText(offset);
        rest.parentNode?.insertBefore(anchor, rest);
      }
    } else if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
      const container = range.startContainer as Element;
      container.insertBefore(anchor, container.childNodes[range.startOffset] ?? null);
    }
    if (!anchor.isConnected) {
      inline.parentNode.insertBefore(anchor, inline.nextSibling);
    }
    const caret = document.createRange();
    caret.setStart(anchor, 1);
    caret.collapse(true);
    selectRange(caret);
    compositionCaretAnchorRef.current = anchor;
  }

  function handleInlineInput(blockId: string, raw: string): void {
    softEnterChainRef.current = null;
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!block) return;
    setActiveBlockId(blockId);
    if (block.type === "heading") {
      onUpdateHeadingText(blockId, raw);
      closeSlashMenu();
      closeWikiMenu();
    } else {
      const editor = editorForBlockId(blockId);
      if (editor) {
        enforceSecretLabelLimits(editor);
        // Rewriting the live DOM while an IME is composing (especially removing
        // its zero-width anchor) makes Chromium lose the preedit range and insert
        // the commit at the wrong offset. Defer that cleanup to compositionend.
        if (!compositionActiveRef.current) canonicalizeInlineEditingDom(editor);
      }
      const html = cleanInlineHtml(editor?.innerHTML ?? raw);
      onUpdateInlineHtml(blockId, html);
      syncInlineCompletionMenus(editor, blockId);
    }
    // An IME composition is one edit: record it at compositionend instead of
    // persisting preedit updates as separate undo snapshots.
    if (!compositionActiveRef.current) recordEdit();
  }

  /**
   * Replace one list block's items inside the current in-memory note. The
   * parent only exposes replace-blocks for whole-list updates (list items are
   * not part of App's per-field callbacks), so the editor keeps noteRef in
   * sync before notifying it; rapid keystrokes then never build from stale
   * items while the uncontrolled DOM keeps the caret.
   */
  function updateListBlock(
    blockId: string,
    produce: (items: ListItemModel[], block: ListBlockModel) => ListItemModel[] | null,
    extra: { ordered?: boolean; start?: number } = {},
  ): ListBlockModel | null {
    const current = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!current || current.type !== "list") return null;
    const block = current as ListBlockModel;
    const nextItems = produce(
      listItemsOf(block).map((item) => ({ ...item })),
      block,
    );
    if (!nextItems) return null;
    const nextBlock = withListItems(block, nextItems, extra);
    const nextBlocks = noteRef.current.blocks.map((entry) => (entry.id === blockId ? nextBlock : entry));
    noteRef.current = { ...noteRef.current, blocks: nextBlocks };
    onReplaceBlocks(nextBlocks);
    return nextBlock;
  }

  function updateListItemHtml(blockId: string, itemId: string, html: string): ListBlockModel | null {
    return updateListBlock(blockId, (items) =>
      items.map((item) => (item.id === itemId ? { ...item, html } : item)),
    );
  }

  function handleListInput(blockId: string, itemId: string, raw: string): void {
    softEnterChainRef.current = null;
    const editor = editorForBlockId(blockId, itemId);
    if (editor) {
      enforceSecretLabelLimits(editor);
      if (!compositionActiveRef.current) canonicalizeInlineEditingDom(editor);
    }
    const html = cleanInlineHtml(editor?.innerHTML ?? raw);
    setActiveBlockId(blockId);
    updateListItemHtml(blockId, itemId, html);
    syncInlineCompletionMenus(editor, blockId, itemId);
    if (!compositionActiveRef.current) recordEdit();
  }

  function handleTaskInput(blockId: string, itemId: string, raw: string): void {
    softEnterChainRef.current = null;
    const editor = editorForBlockId(blockId, itemId);
    if (editor) {
      enforceSecretLabelLimits(editor);
      if (!compositionActiveRef.current) canonicalizeInlineEditingDom(editor);
    }
    const html = cleanInlineHtml(editor?.innerHTML ?? raw);
    onUpdateTaskHtml(blockId, itemId, html);
    setActiveBlockId(blockId);
    syncInlineCompletionMenus(editor, blockId, itemId);
    if (!compositionActiveRef.current) recordEdit();
  }

  function handleTableCellInput(blockId: string, row: number, col: number, text: string): void {
    onUpdateTableCell(blockId, row, col, text.replace(/\r?\n/g, " ").replace(/\u00a0/g, " "));
    if (!compositionActiveRef.current) recordEdit();
    setActiveBlockId(blockId);
  }

  function handleCodeInput(blockId: string, raw: string): void {
    const text = stripZeroWidth(raw);
    onUpdateCode(blockId, { text });
    setActiveBlockId(blockId);
    if (!compositionActiveRef.current) recordEdit();
  }

  function handleCodeTitleInput(blockId: string, title: string): void {
    onUpdateCode(blockId, { title: title.slice(0, 80) });
    setActiveBlockId(blockId);
    recordEdit();
  }

  function toggleTaskWithHistory(blockId: string, itemId: string): void {
    if (mode !== "edit") return;
    flushPendingGroup();
    const base = collectSnapshot();
    const history = historyRef.current;
    const block = base.blocks.find((entry) => entry.id === blockId);
    if (!block || block.type !== "tasks") return;
    let changed = false;
    const nextBlocks = base.blocks.map((entry) => {
      if (entry.id !== blockId || entry.type !== "tasks") return entry;
      return {
        ...entry,
        items: entry.items.map((item) => {
          if (item.id !== itemId) return item;
          changed = true;
          return { ...item, done: !item.done };
        }),
      };
    });
    if (!changed) return;
    if (history.groupTimer !== null) {
      window.clearTimeout(history.groupTimer);
      history.groupTimer = null;
    }
    history.groupBefore = null;
    history.past.push(cloneSnapshot(base));
    if (history.past.length > 120) history.past.shift();
    history.future = [];
    history.settled = { title: base.title, blocks: cloneBlocks(nextBlocks) };
    onToggleTask(blockId, itemId);
    setActiveBlockId(blockId);
    refreshHistory();
  }

  /* ───────────────────────── Text structure operations ───────────────────────── */

  function applyTransform(target: BlockTransform, toggle: boolean, blockId?: string | null): void {
    if (mode !== "edit") return;
    const base = prepareStructural();
    const id = blockId ?? activeBlockId ?? base.blocks[0]?.id ?? null;
    const index = base.blocks.findIndex((block) => block.id === id);
    if (index < 0) return;
    const current = base.blocks[index];
    if (isStructuralBlock(current) && (target === "table" || target === "hr")) return;
    const converted = convertBlock(current, target, toggle);
    if (converted === current) return;
    let next = base.blocks.map((block, at) => (at === index ? converted : block));
    let focus: FocusTarget | undefined;
    if (converted.type === "hr") {
      focus = focusAroundInsertedDivider(next, index);
    } else if (converted.type === "table") {
      focus = { blockId: converted.id, cell: { row: 0, col: 0 }, position: "start" };
    } else {
      focus = { blockId: converted.id, position: "end" };
    }
    closeToolbarPopovers();
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, focus);
  }

  function isBlankInsertionTarget(block: Block | null | undefined): boolean {
    if (!block || (block.type !== "p" && block.type !== "lead" && block.type !== "quote" && block.type !== "callout")) {
      return false;
    }
    return plainTextFor(block).replace(/[\u200B\uFEFF]/g, "").replace(/\u00A0/g, " ").trim() === "";
  }

  // Inserting a divider adds only the divider. Prefer the next real editable
  // block (where writing naturally continues), otherwise keep the caret in
  // the preceding editable block. An explicit “在下方添加段落” still adds one.
  function focusAroundInsertedDivider(next: Block[], dividerIndex: number): FocusTarget | undefined {
    for (let at = dividerIndex + 1; at < next.length; at += 1) {
      const target = focusTargetForBlock(next[at], "start");
      if (target) return target;
    }
    for (let at = dividerIndex - 1; at >= 0; at -= 1) {
      const target = focusTargetForBlock(next[at], "end");
      if (target) return target;
    }
    return undefined;
  }

  function insertBelow(
    target: BlockTransform,
    blockId?: string | null,
    { replaceBlank = false }: { replaceBlank?: boolean } = {},
  ): void {
    const base = prepareStructural();
    let index = blockId ? base.blocks.findIndex((block) => block.id === blockId) : -1;
    if (index < 0) index = base.blocks.length - 1;
    const inserted = createBlock(target, nextBlockId(target === "table" ? "table" : target === "ul" || target === "ol" ? "li" : "block"));
    // Toolbar insertion into an untouched paragraph (the visible “输入 / 唤起更多”
    // placeholder) should make that block the new table/divider instead of
    // leaving an empty paragraph above it. Explicit “在下方添加” and insertion
    // beside non-empty content keep the old below-cursor behaviour.
    if (replaceBlank && index >= 0 && isBlankInsertionTarget(base.blocks[index])) {
      const current = base.blocks[index];
      const replacement = createBlock(target, current.id);
      const next = [...base.blocks];
      let focus: FocusTarget | undefined;
      if (target === "hr") {
        next.splice(index, 1, replacement);
        focus = focusAroundInsertedDivider(next, index);
      } else {
        next.splice(index, 1, replacement);
        focus =
          target === "table"
            ? { blockId: replacement.id, cell: { row: 0, col: 0 }, position: "start" }
            : { blockId: replacement.id, position: "start" };
      }
      closeToolbarPopovers();
      commitBlocks(base, next, focus);
      return;
    }
    const next = [...base.blocks];
    let focus: FocusTarget | undefined;
    if (target === "hr") {
      next.splice(index + 1, 0, inserted);
      focus = focusAroundInsertedDivider(next, index + 1);
    } else {
      next.splice(index + 1, 0, inserted);
      focus =
        target === "table"
          ? { blockId: inserted.id, cell: { row: 0, col: 0 }, position: "start" }
          : { blockId: inserted.id, position: "start" };
    }
    closeToolbarPopovers();
    commitBlocks(base, next, focus);
  }

  function deleteBlockFromSnapshot(base: EditorSnapshot, blockId: string): void {
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    let next = base.blocks.filter((block) => block.id !== blockId);
    if (!next.length) next = [createBlock("p", nextBlockId("block"))];
    const nextBlock = next[index];
    const prevBlock = next[index - 1];
    let focus: FocusTarget | null = null;
    if (nextBlock && nextBlock.type !== "hr") focus = focusTargetForBlock(nextBlock, "start");
    else if (prevBlock && prevBlock.type !== "hr") focus = focusTargetForBlock(prevBlock, "end");
    commitBlocks(base, next, focus ?? undefined);
  }

  function requestDeleteBlock(blockId: string, titleOverride?: string): void {
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!block) return;
    closeAllMenus();
    const snippet = plainTextFor(block).replace(/\s+/g, " ").trim().slice(0, 26);
    const title =
      titleOverride ?? (block.type === "hr" ? t("删除这条分割线？") : block.type === "table" ? t("删除这个表格？") : t("删除这个内容块？"));
    const label = metaForBlock(block).label;
    const description = snippet
      ? t("将移除「{label}」：{snippet}。此操作只修改当前界面中的笔记，可用撤销恢复。", {
          label,
          snippet: `${snippet}${snippet.length >= 26 ? "…" : ""}`,
        })
      : t("将移除「{label}」。此操作只修改当前界面中的笔记，可用撤销恢复。", { label });
    const perform = () => {
      const base = prepareStructural();
      deleteBlockFromSnapshot(base, blockId);
      onToast(t("已删除内容块（可撤销）"));
    };
    if (onRequestConfirm) {
      onRequestConfirm({
        title,
        description,
        confirmLabel: t("删除"),
        danger: true,
        onConfirm: () => {
          onRequestConfirm(null);
          perform();
        },
      });
    } else if (window.confirm(`${title}\n${description}`)) {
      perform();
    }
  }

  function metaForBlock(block: Block): { label: string } {
    return blockMeta(block);
  }

  async function copyOrCutBlock(blockId: string, cut: boolean): Promise<void> {
    const snapshot = collectSnapshot();
    const block = snapshot.blocks.find((entry) => entry.id === blockId);
    if (!block) return;
    const markdown = blocksToMarkdownSafe([block]);
    const ok = await writeClipboard(markdown);
    if (!ok) {
      onToast(t("复制失败：无法访问剪贴板"));
      return;
    }
    if (cut) {
      const latest = prepareStructural();
      if (!latest.blocks.some((entry) => entry.id === blockId)) return;
      deleteBlockFromSnapshot(latest, blockId);
      onToast(t("已剪切内容块（Markdown 已复制）"));
    } else {
      onToast(t("已复制内容块 Markdown"));
    }
  }

  function blocksToMarkdownSafe(blocks: Block[]): string {
    return blocksToMarkdown(blocks);
  }

  function copyAllMarkdown(): void {
    const snapshot = collectSnapshot();
    const markdown = blocksToMarkdownSafe(snapshot.blocks);
    void writeClipboard(markdown).then((ok) =>
      onToast(
        ok
          ? t("已复制全文 Markdown（{count} 字符）", { count: markdown.length })
          : t("复制失败：无法访问剪贴板"),
      ),
    );
  }

  function exportHtmlFile(): void {
    const snapshot = collectSnapshot();
    // Neither the HTML body nor the suggested filename may carry an inline
    // secret token/payload from the note title.
    const title = maskInlineSecretSyntax(snapshot.title.trim() || t("未命名笔记"));
    const filename = `${title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60) || t("未命名笔记")}.html`;
    downloadTextFile(filename, buildExportHtml(snapshot.title, snapshot.blocks), "text/html;charset=utf-8");
    onToast(t("已生成 HTML 文件并触发本地下载（未写入 vault）"));
  }

  /* ───────────────────────── Inline formatting ───────────────────────── */

  function readRichToolState(): RichToolState {
    if (mode !== "edit" || !rich?.core) return NO_RICH_TOOL_STATE;
    const context = rich.context?.();
    if (!context) return NO_RICH_TOOL_STATE;
    const inlineActive = Boolean(rich.isInlineEditable?.(context.editable));
    const effective = inlineActive ? rich.effectiveMarks?.(context) : null;
    const marks = effective?.marks ?? rich.DEFAULT_MARKS ?? {};
    const block = context.block;
    const canStyleBlock = Boolean(rich.canStyleBlock?.(block));
    const editable = context.editable as HTMLElement;
    const range = context.range as Range;
    const atNode = (node: Node): Element | null =>
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const startCode = atNode(range.startContainer)?.closest("code.inline-code") ?? null;
    const endCode = atNode(range.endContainer)?.closest("code.inline-code") ?? null;
    const inlineCode = Boolean(
      startCode &&
        startCode === endCode &&
        (!range.collapsed || startCode.contains(range.startContainer)) &&
        editable.contains(startCode),
    );
    let ordered = false;
    let unordered = false;
    let listStyle: RichListStyle = "classic";
    let indentCurrent = 0;
    let indentMax = 4;
    if (canStyleBlock) {
      if (block.type === "list") {
        ordered = Boolean(block.ordered);
        unordered = !ordered;
        listStyle = (rich.normalizeListStyle?.(block) as RichListStyle) ?? "classic";
        const itemId = editable.dataset.listId;
        const item = (block.items || []).find((entry: { id?: string }) => entry.id === itemId);
        indentCurrent = Math.max(0, Math.min(3, Number((item as { depth?: number } | undefined)?.depth) || 0));
        indentMax = 3;
      } else {
        indentCurrent = Math.max(0, Math.min(4, Number((block as { indent?: number }).indent) || 0));
      }
    }
    return {
      inlineActive,
      hasContext: true,
      bold: Boolean(marks.bold),
      italic: Boolean(marks.italic),
      underline: Boolean(marks.underline),
      strike: Boolean(marks.strike),
      sup: Boolean(marks.sup),
      sub: Boolean(marks.sub),
      color: marks.color || null,
      background: marks.background || null,
      inlineCode,
      ordered,
      unordered,
      listStyle,
      indentCurrent,
      indentMax,
      lineHeight: (rich.currentLineHeight?.(context) as number | null) ?? null,
      canStyleBlock,
    };
  }

  function updateRichToolsFromSelection(): void {
    const next = readRichToolState();
    setRichTools((previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
    );
  }

  function updateInlineStateFromSelection(): void {
    updateRichToolsFromSelection();
    if (mode !== "edit") {
      setInlineEditableActive(false);
      setInlinePressed((previous) => (previous === NO_FORMAT ? previous : NO_FORMAT));
      setSelectionMenu((previous) => (previous ? null : previous));
      return;
    }
    if (document.querySelector(".app-modal-backdrop, .dialog-backdrop, .search-backdrop")) {
      setInlineEditableActive(false);
      setSelectionMenu(null);
      return;
    }
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range) {
      setInlineEditableActive(false);
      setSelectionMenu(null);
      return;
    }
    const startEditor = closestEditable(range.startContainer);
    const endEditor = closestEditable(range.endContainer);
    const editor =
      startEditor && startEditor === endEditor && startEditor.closest("#blocks") ? startEditor : null;
    const inlineEditor = editor && editor.matches(INLINE_EDITABLE_SELECTOR) ? editor : null;
    setInlineEditableActive(Boolean(inlineEditor));
    const rangeStartElement =
      range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const rangeEndElement =
      range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
    const startLink = rangeStartElement?.closest<HTMLAnchorElement>("a.wikilink") ?? null;
    const endLink = rangeEndElement?.closest<HTMLAnchorElement>("a.wikilink") ?? null;
    if (startLink && startLink === endLink) {
      setSelectionMenu((previous) => (previous ? null : previous));
      return;
    }
    if (rangeIntersectsSecretField(range)) {
      // The label is plain text: formatting and link actions would be stripped
      // by the sanitiser, so do not advertise them inside an encrypted field.
      setInlinePressed((previous) => (previous === NO_FORMAT ? previous : NO_FORMAT));
      setSelectionMenu((previous) => (previous ? null : previous));
      return;
    }
    let pressed: InlineFormatState = NO_FORMAT;
    if (inlineEditor) {
      const startCode = closestInlineCode(range.startContainer);
      const endCode = closestInlineCode(range.endContainer);
      pressed = {
        bold: safeCommandState("bold"),
        italic: safeCommandState("italic"),
        underline: safeCommandState("underline"),
        strike: safeCommandState("strikeThrough"),
        code: Boolean(startCode && startCode === endCode),
      };
    }
    setInlinePressed((previous) =>
      previous.bold === pressed.bold &&
      previous.italic === pressed.italic &&
      previous.underline === pressed.underline &&
      previous.strike === pressed.strike &&
      previous.code === pressed.code
        ? previous
        : pressed,
    );
    const text = range.toString();
    if (!inlineEditor || range.collapsed || !text.trim()) {
      setSelectionMenu((previous) => (previous ? null : previous));
      return;
    }
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0);
    if (!rects.length) {
      setSelectionMenu(null);
      return;
    }
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    const top = Math.min(...rects.map((rect) => rect.top));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    const width = 208;
    const height = 36;
    let menuLeft = (left + right) / 2 - width / 2;
    menuLeft = Math.min(Math.max(8, menuLeft), Math.max(8, window.innerWidth - width - 8));
    let menuTop = top - height - 8;
    if (menuTop < 8) menuTop = bottom + 8;
    menuTop = Math.min(Math.max(8, menuTop), Math.max(8, window.innerHeight - height - 8));
    const position = { left: Math.round(menuLeft), top: Math.round(menuTop) };
    setSelectionMenu((previous) =>
      previous && previous.position.left === position.left && previous.position.top === position.top && previous.pressed === pressed
        ? previous
        : { position, pressed },
    );
  }

  function closestInlineCode(node: Node): HTMLElement | null {
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    return element?.closest<HTMLElement>("code.inline-code") ?? null;
  }

  function runInline(format: InlineFormat | "clear"): void {
    if (mode !== "edit") return;
    if (rich?.core) {
      if (format === "clear") rich.clearInlineFormatting?.();
      else if (format === "code") rich.toggleInlineCode?.();
      else rich.toggleInlineFormat?.(format);
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      onToast(t("先把光标放进可编辑的正文内容中"));
      return;
    }
    const range = selection.getRangeAt(0);
    if (rangeIntersectsSecretField(range)) {
      onToast(t("加密字段内仅支持纯文本编辑"));
      return;
    }
    const editor = closestEditable(range.commonAncestorContainer);
    const startEditor = closestEditable(range.startContainer);
    const endEditor = closestEditable(range.endContainer);
    if (!editor || editor !== startEditor || editor !== endEditor || !editor.matches(INLINE_EDITABLE_SELECTOR)) {
      onToast(t("请把光标放进正文、引用、待办或列表的文字中"));
      return;
    }
    const unit = closestBlockUnit(editor);
    const blockId = unit?.dataset.blockId;
    if (!blockId) return;
    const isTask = editor.classList.contains("task-text");
    const collapsed = range.collapsed;

    if (format === "clear") {
      if (collapsed) {
        const plain = editor.textContent ?? "";
        editor.textContent = plain;
        placeCaret(editor, "end");
      } else {
        const plain = range.toString();
        range.deleteContents();
        const textNode = document.createTextNode(plain);
        range.insertNode(textNode);
        const after = document.createRange();
        after.setStartAfter(textNode);
        after.collapse(true);
        selectRange(after);
      }
    } else if (collapsed) {
      onToast(t("先选中要设置格式的文字"));
      return;
    } else if (format === "code") {
      const existingStart = closestInlineCode(range.startContainer);
      const existingEnd = closestInlineCode(range.endContainer);
      if (existingStart && existingStart === existingEnd) {
        const parent = existingStart.parentNode;
        if (parent) {
          while (existingStart.firstChild) parent.insertBefore(existingStart.firstChild, existingStart);
          existingStart.remove();
          const after = document.createRange();
          after.selectNodeContents(parent);
        }
      } else {
        const text = escapeHtml(range.toString());
        try {
          const ok = document.execCommand("insertHTML", false, `<code class="inline-code">${text}</code>`);
          if (!ok) {
            range.deleteContents();
            const code = document.createElement("code");
            code.className = "inline-code";
            code.textContent = range.toString();
            range.insertNode(code);
          }
        } catch {
          onToast(t("行内代码应用失败"));
          return;
        }
      }
    } else {
      const command = format === "bold" ? "bold" : format === "italic" ? "italic" : "strikeThrough";
      try {
        if (!document.execCommand(command, false)) {
          onToast(t("格式应用失败，请重试"));
          return;
        }
      } catch {
        onToast(t("格式应用失败，请重试"));
        return;
      }
    }

    canonicalizeInlineEditingDom(editor);
    const cleaned = cleanInlineHtml(editor.innerHTML);
    if (isTask) onUpdateTaskHtml(blockId, editor.dataset.id ?? "", cleaned);
    else if (editor.classList.contains("block-list-item") && editor.dataset.listId) {
      updateListItemHtml(blockId, editor.dataset.listId, cleaned);
    }
    else onUpdateInlineHtml(blockId, cleaned);
    setActiveBlockId(blockId);
    recordEdit();
    window.setTimeout(updateInlineStateFromSelection, 0);
  }

  function resolveInsertLinkTarget(rawTarget: string, chosenNoteId?: string | null): string {
    const target = String(rawTarget || "").trim();
    if (!target) return "";
    const chosen = chosenNoteId && allNotesRef.current[chosenNoteId] ? chosenNoteId : null;
    const resolved = chosen
      ? { noteId: chosen, anchor: "" }
      : resolveWikilinkTarget(Object.values(allNotesRef.current), target);
    return resolved && isStableNoteId(resolved.noteId)
      ? noteIdLinkTarget(resolved.noteId, resolved.anchor)
      : target;
  }

  function syncInsertLinkDraft(draft: LinkEditFormDraft): void {
    const current = linkInsertRef.current;
    const draftLink = current?.draftLink;
    if (!draftLink?.isConnected) return;
    draftLink.textContent = draft.label;
    const raw = draft.targetValue.trim();
    draftLink.dataset.link = raw ? resolveInsertLinkTarget(raw, draft.chosenNoteId) : "";
  }

  function rangeEndpointsInsideWikilink(range: Range): boolean {
    return Boolean(
      elementForNode(range.startContainer)?.closest("a.wikilink") ||
        elementForNode(range.endContainer)?.closest("a.wikilink"),
    );
  }

  function validateInsertLinkRange(): string | null {
    const current = linkInsertRef.current;
    if (!current?.range) return null;
    return rangeEndpointsInsideWikilink(current.range)
      ? t("选区已经在链接内；请把光标移到链接外再插入。")
      : null;
  }

  function openLinkPopover(): void {
    if (mode !== "edit") return;
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range) {
      onToast(t("先把光标放进正文、引用、待办或列表的文字中"));
      return;
    }
    if (rangeIntersectsSecretField(range)) {
      onToast(t("加密字段内仅支持纯文本，无法插入链接"));
      return;
    }
    const editor = closestEditable(range.commonAncestorContainer);
    const unit = editor ? closestBlockUnit(editor) : null;
    const startEditor = closestEditable(range.startContainer);
    const endEditor = closestEditable(range.endContainer);
    if (
      !editor ||
      editor !== startEditor ||
      editor !== endEditor ||
      !editor.matches(INLINE_EDITABLE_SELECTOR) ||
      !unit?.dataset.blockId
    ) {
      onToast(t("先把光标放进正文、引用、待办或列表的文字中"));
      return;
    }
    const selectedText = range.collapsed ? "" : range.toString().replace(/\s+/g, " ").trim();
    if (!selectedText) {
      if (rangeEndpointsInsideWikilink(range)) {
        onToast(t("选区已经在链接内；请把光标移到链接外再插入。"));
        return;
      }
    }
    const blockId = unit.dataset.blockId;
    const itemId = editor.classList.contains("task-text")
      ? editor.dataset.id
      : editor.classList.contains("block-list-item")
        ? editor.dataset.listId
        : undefined;
    closeAllMenus();
    let draftLink: HTMLAnchorElement | null = null;
    let anchor: PopupAnchor;
    if (selectedText) {
      anchor = inlineRangeAnchor(range);
    } else {
      draftLink = document.createElement("a");
      draftLink.className = "wikilink";
      draftLink.dataset.link = "";
      draftLink.dataset.insertLinkDraft = "true";
      draftLink.textContent = t("链接");
      range.deleteContents();
      range.insertNode(draftLink);
      syncEditableEmptyState(editor);
      anchor = rectAnchor(draftLink.getBoundingClientRect());
    }
    const position = placePopup(anchor, 340, 230, { gap: 10, align: "start" });
    const next: PendingLinkInsertState = {
      position,
      editable: editor,
      blockId,
      itemId,
      range: selectedText ? range.cloneRange() : null,
      selectedText,
      draftLink,
    };
    linkInsertRef.current = next;
    setActiveBlockId(blockId);
    setLinkInsert(next);
    if (draftLink) {
      // Keep the draft focused until the form moves focus into its first field.
      const after = document.createRange();
      after.setStartAfter(draftLink);
      after.collapse(true);
      selectRange(after);
    }
  }

  function closeLinkPopover(restoreEditorFocus = false): void {
    const current = linkInsertRef.current;
    linkInsertRef.current = null;
    setLinkInsert(null);
    if (!current) return;
    const draftLink = current.draftLink?.isConnected ? current.draftLink : null;
    let draftCaret: { node: Node; offset: number } | null = null;
    if (draftLink) {
      const parent = draftLink.parentNode;
      if (parent) {
        draftCaret = {
          node: parent,
          offset: Array.prototype.indexOf.call(parent.childNodes, draftLink),
        };
        draftLink.remove();
      }
      if (current.editable.isConnected) syncEditableEmptyState(current.editable);
    }
    if (!restoreEditorFocus || !current.editable.isConnected) return;
    current.editable.focus({ preventScroll: true });
    try {
      if (draftCaret) {
        const caret = document.createRange();
        caret.setStart(draftCaret.node, Math.min(draftCaret.offset, draftCaret.node.childNodes.length));
        caret.collapse(true);
        selectRange(caret);
      } else if (current.range && current.editable.contains(current.range.commonAncestorContainer)) {
        selectRange(current.range.cloneRange());
      } else {
        placeCaret(current.editable, "end");
      }
    } catch {
      placeCaret(current.editable, "end");
    }
  }

  function openLinkPopoverFromToolbar(): void {
    if (linkInsertRef.current) {
      closeLinkPopover(true);
      return;
    }
    openLinkPopover();
  }

  function saveInsertLink(draft: LinkEditFormDraft): void {
    const current = linkInsertRef.current;
    if (!current) return;
    const label = draft.label.trim();
    const target = draft.targetValue.trim();
    if (!label || !target) return;
    if (!current.editable.isConnected) {
      closeLinkPopover(false);
      onToast(t("链接所在内容已变化，请重新插入"));
      return;
    }
    if (!current.draftLink && current.range && rangeEndpointsInsideWikilink(current.range)) {
      onToast(t("选区已经在链接内；请把光标移到链接外再插入。"));
      return;
    }
    const linkTarget = resolveInsertLinkTarget(target, draft.chosenNoteId);
    if (current.draftLink) {
      const draftLink = current.draftLink;
      if (!draftLink.isConnected) {
        closeLinkPopover(false);
        onToast(t("链接占位内容已变化，请重新插入"));
        return;
      }
      draftLink.className = "wikilink";
      draftLink.textContent = label;
      draftLink.dataset.link = linkTarget;
      delete draftLink.dataset.insertLinkDraft;
      current.draftLink = null;
      const targetNode = inlineEditTargetForNode(draftLink);
      current.editable.focus({ preventScroll: true });
      focusAfterEditorNode(draftLink, current.editable);
      commitEditedInlineTarget(targetNode ?? { editable: current.editable, blockId: current.blockId, itemId: current.itemId });
      closeLinkPopover(false);
      updateInlineStateFromSelection();
      return;
    }
    if (!current.range || !current.editable.contains(current.range.commonAncestorContainer)) {
      closeLinkPopover(false);
      onToast(t("原选区已失效，请重新选中文字后再试"));
      return;
    }
    const range = current.range.cloneRange();
    const anchor = document.createElement("a");
    anchor.className = "wikilink";
    anchor.dataset.link = linkTarget;
    anchor.textContent = label;
    range.deleteContents();
    range.insertNode(anchor);
    current.editable.focus({ preventScroll: true });
    focusAfterEditorNode(anchor, current.editable);
    syncEditableEmptyState(current.editable);
    commitEditedInlineTarget({ editable: current.editable, blockId: current.blockId, itemId: current.itemId });
    closeLinkPopover(false);
    updateInlineStateFromSelection();
  }

  /* ───────────────────────── Existing wikilink editing ───────────────────────── */

  function clearLinkHoverTimer(): void {
    if (linkHoverHideTimerRef.current !== null) {
      window.clearTimeout(linkHoverHideTimerRef.current);
      linkHoverHideTimerRef.current = null;
    }
  }

  function hideLinkHoverBar(): void {
    clearLinkHoverTimer();
    linkHoverOverLinkRef.current = false;
    linkHoverOverBarRef.current = false;
    if (linkHoverRef.current) {
      linkHoverRef.current = null;
      setLinkHover(null);
    }
  }

  function scheduleLinkHoverHide(): void {
    clearLinkHoverTimer();
    linkHoverHideTimerRef.current = window.setTimeout(() => {
      linkHoverHideTimerRef.current = null;
      if (linkHoverOverLinkRef.current || linkHoverOverBarRef.current) return;
      hideLinkHoverBar();
    }, 160);
  }

  function placeLinkHoverBar(anchor: HTMLAnchorElement): { left: number; top: number } {
    return placePopup(rectAnchor(anchor.getBoundingClientRect()), 146, 42, {
      gap: 6,
      align: "start",
    });
  }

  function showLinkHoverBar(anchor: HTMLAnchorElement): void {
    if (mode !== "edit" || !anchor.isConnected || editLinkRef.current) return;
    hideSecretHoverBar();
    clearLinkHoverTimer();
    const position = placeLinkHoverBar(anchor);
    linkHoverOverLinkRef.current = true;
    const current = linkHoverRef.current;
    if (
      current &&
      current.anchor === anchor &&
      current.left === position.left &&
      current.top === position.top
    ) {
      return;
    }
    const next: LinkHoverState = { anchor, left: position.left, top: position.top };
    linkHoverRef.current = next;
    setLinkHover(next);
  }

  function openEditLinkForm(anchor: HTMLAnchorElement): void {
    if (mode !== "edit" || !anchor.isConnected) return;
    const target = inlineEditTargetForNode(anchor);
    if (!target) {
      onToast(t("链接所在内容不可编辑"));
      return;
    }
    const notes = Object.values(allNotesRef.current);
    const initialTargetRaw = (anchor.dataset.link || anchor.textContent || "").trim();
    const initialLabel = anchor.textContent ?? "";
    const display = displayLinkTarget(notes, initialTargetRaw);
    const position = placePopup(rectAnchor(anchor.getBoundingClientRect()), 340, 230, {
      gap: 10,
      align: "start",
    });
    closeAllMenus();
    const next: ExistingLinkEditState = {
      anchor,
      editable: target.editable,
      blockId: target.blockId,
      itemId: target.itemId,
      initialLabel,
      initialTargetRaw,
      initialTargetValue: display.value,
      initialTargetTitle: display.title,
      position,
    };
    editLinkRef.current = next;
    setEditLink(next);
  }

  function closeEditLinkForm(restoreFocus = false): void {
    const current = editLinkRef.current;
    editLinkRef.current = null;
    setEditLink(null);
    if (current?.anchor.isConnected) {
      current.anchor.textContent = current.initialLabel;
      current.anchor.dataset.link = current.initialTargetRaw;
    }
    if (restoreFocus && current?.anchor.isConnected && current.editable.isConnected) {
      focusAfterEditorNode(current.anchor, current.editable);
    }
  }

  function syncEditLinkDraft(draft: LinkEditFormDraft): void {
    const current = editLinkRef.current;
    const anchor = current?.anchor;
    if (!current || !anchor?.isConnected) return;
    anchor.textContent = draft.label;
    anchor.dataset.link = draft.targetDirty
      ? resolveEditedLinkTarget(Object.values(allNotesRef.current), current.initialTargetRaw, draft)
      : current.initialTargetRaw;
  }

  function commitEditedInlineTarget(target: InlineEditTarget): void {
    const html = cleanInlineHtml(target.editable.innerHTML);
    syncEditableEmptyState(target.editable);
    if (target.itemId) {
      if (target.editable.classList.contains("block-list-item")) {
        updateListItemHtml(target.blockId, target.itemId, html);
      } else {
        onUpdateTaskHtml(target.blockId, target.itemId, html);
      }
    } else {
      onUpdateInlineHtml(target.blockId, html);
    }
    setActiveBlockId(target.blockId);
    recordEdit();
  }

  function saveEditLinkForm(draft: LinkEditFormDraft): void {
    const current = editLinkRef.current;
    if (!current) return;
    const { anchor, editable, blockId, itemId, initialTargetRaw } = current;
    if (!anchor.isConnected || !editable.isConnected) {
      closeEditLinkForm(false);
      onToast(t("链接所在内容已变化，请重新点击链接再试"));
      return;
    }
    const label = draft.label.trim();
    if (!label) return;
    if (draft.targetDirty && !draft.targetValue.trim()) return;
    const notes = Object.values(allNotesRef.current);
    const linkTarget = resolveEditedLinkTarget(notes, initialTargetRaw, {
      targetDirty: draft.targetDirty,
      targetValue: draft.targetValue,
      chosenNoteId: draft.chosenNoteId,
    });
    if (draft.targetDirty && !linkTarget) return;
    if (label === current.initialLabel.trim() && linkTarget === initialTargetRaw) {
      anchor.textContent = current.initialLabel;
      anchor.dataset.link = initialTargetRaw;
      closeEditLinkForm(false);
      focusAfterEditorNode(anchor, editable);
      return;
    }
    // The form edits the live DOM while composing. Once confirmed, the saved
    // state becomes the new cancel baseline before the popup closes.
    current.initialLabel = label;
    current.initialTargetRaw = linkTarget;
    anchor.className = "wikilink";
    anchor.textContent = label;
    anchor.dataset.link = linkTarget;
    anchor.removeAttribute("contenteditable");
    anchor.removeAttribute("href");
    const target: InlineEditTarget = { editable, blockId, itemId };
    commitEditedInlineTarget(target);
    closeEditLinkForm(false);
    focusAfterEditorNode(anchor, editable);
    updateInlineStateFromSelection();
    const resolved = resolveWikilinkTarget(notes, linkTarget);
    const targetNote = resolved ? allNotesRef.current[resolved.noteId] : null;
    const targetTitle = targetNote ? targetNote.title.trim() || t("未命名笔记") : linkTarget || label;
    onToast(t("已更新链接《{label}》→《{target}》", { label, target: targetTitle }));
  }

  function removeExistingWikilink(anchor: HTMLAnchorElement): void {
    if (!anchor.isConnected) return;
    const target = inlineEditTargetForNode(anchor);
    if (!target) return;
    if (editLinkRef.current?.anchor === anchor) closeEditLinkForm(false);
    const textNode = document.createTextNode(anchor.textContent ?? "");
    anchor.replaceWith(textNode);
    hideLinkHoverBar();
    commitEditedInlineTarget(target);
    focusAfterEditorNode(textNode, target.editable);
    updateInlineStateFromSelection();
    onToast(t("已移除链接，保留文字"));
  }

  function copyExistingWikilinkMarkdown(anchor: HTMLAnchorElement): void {
    const markdown = inlineHtmlToMarkdown(anchor.outerHTML);
    if (!markdown) return;
    void writeClipboard(markdown).then((ok) =>
      onToast(ok ? t("已复制链接 {markdown}", { markdown }) : t("复制链接失败，请稍后再试")),
    );
  }

  function openExistingWikilink(anchor: HTMLAnchorElement, openInNewTab: boolean): void {
    const rawTarget = (anchor.dataset.link || anchor.textContent || "").trim();
    if (!rawTarget) return;
    hideLinkHoverBar();
    if (editLinkRef.current?.anchor === anchor) closeEditLinkForm(false);
    onOpenWikilink(rawTarget, openInNewTab, anchor.textContent?.trim() || undefined);
  }

  function handleBlocksPointerOver(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target instanceof Element ? event.target : null;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    const field = target?.closest<HTMLElement>(`.${SECRET_FIELD_CLASS}`) ?? null;
    if (field && blocksRef.current?.contains(field)) {
      if (related && field.contains(related)) return;
      if (mode === "read") {
        showSecretReadPreview(field);
        return;
      }
      if (mode !== "edit") return;
      // The edit/remove toolbar is edit-only; read mode reveals the plaintext
      // preview instead, so the two overlay families never compete.
      if (editSecretRef.current || editLinkRef.current || secretInsertRangeRef.current) return;
      secretHoverOverFieldRef.current = true;
      showSecretHoverBar(field);
      return;
    }
    if (mode !== "edit" || editLinkRef.current) return;
    const link = target?.closest<HTMLAnchorElement>("a.wikilink");
    if (!link || !blocksRef.current?.contains(link)) return;
    if (related && link.contains(related)) return;
    linkHoverOverLinkRef.current = true;
    showLinkHoverBar(link);
  }

  function handleBlocksPointerOut(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target instanceof Element ? event.target : null;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    const field = target?.closest<HTMLElement>(`.${SECRET_FIELD_CLASS}`) ?? null;
    if (field) {
      if (related && field.contains(related)) return;
      if (mode === "read") {
        const activeRead = secretReadRef.current;
        if (!activeRead || activeRead.field !== field) return;
        secretReadOverFieldRef.current = false;
        scheduleSecretReadHide();
        return;
      }
      const active = secretHoverRef.current;
      if (!active || active.anchor !== field) return;
      secretHoverOverFieldRef.current = false;
      if (related && secretHoverBarRef.current?.contains(related)) return;
      scheduleSecretHoverHide();
      return;
    }
    if (mode !== "edit") return;
    const link = target?.closest<HTMLAnchorElement>("a.wikilink");
    if (!link) return;
    if (related && link.contains(related)) return;
    const active = linkHoverRef.current;
    if (!active || active.anchor !== link) return;
    linkHoverOverLinkRef.current = false;
    if (related && linkHoverBarRef.current?.contains(related)) return;
    scheduleLinkHoverHide();
  }

  function handleBlocksPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (mode !== "read" && mode !== "edit") return;
    const target = event.target instanceof Element ? event.target : null;
    const field = target?.closest<HTMLElement>(`.${SECRET_FIELD_CLASS}`) ?? null;
    if (!field || !blocksRef.current?.contains(field)) return;
    if (mode === "read") {
      showSecretReadPreview(field);
      return;
    }
    // Moving within a field after an overlay was dismissed (for example by a
    // click outside or an inner scroller) reopens the edit/remove bar.
    showSecretHoverBar(field);
  }

  function handleLinkHoverBarEnter(): void {
    if (!linkHoverRef.current) return;
    linkHoverOverBarRef.current = true;
    clearLinkHoverTimer();
  }

  function handleLinkHoverBarLeave(event: ReactPointerEvent<HTMLDivElement>): void {
    linkHoverOverBarRef.current = false;
    if (!linkHoverRef.current) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (related && linkHoverRef.current.anchor.contains(related)) {
      clearLinkHoverTimer();
      return;
    }
    scheduleLinkHoverHide();
  }

  /* ───────────────────────── Inline encrypted fields ───────────────────────── */

  function clearSecretHoverTimer(): void {
    if (secretHoverHideTimerRef.current !== null) {
      window.clearTimeout(secretHoverHideTimerRef.current);
      secretHoverHideTimerRef.current = null;
    }
  }

  function hideSecretHoverBar(): void {
    clearSecretHoverTimer();
    secretHoverOverFieldRef.current = false;
    secretHoverOverBarRef.current = false;
    if (secretHoverRef.current) {
      secretHoverRef.current = null;
      setSecretHover(null);
    }
  }

  function scheduleSecretHoverHide(): void {
    clearSecretHoverTimer();
    secretHoverHideTimerRef.current = window.setTimeout(() => {
      secretHoverHideTimerRef.current = null;
      if (secretHoverOverFieldRef.current || secretHoverOverBarRef.current) return;
      hideSecretHoverBar();
    }, 160);
  }

  function placeSecretHoverBar(anchor: HTMLElement): { left: number; top: number } {
    // Two 32px icon buttons, a 2px gap and the shared toolbar's 6px side padding.
    return placePopup(rectAnchor(anchor.getBoundingClientRect()), 78, 42, {
      gap: 6,
      align: "start",
    });
  }

  function showSecretHoverBar(anchor: HTMLElement): void {
    if (
      mode !== "edit" ||
      !anchor.isConnected ||
      editSecretRef.current ||
      editLinkRef.current ||
      secretInsertRangeRef.current
    ) {
      return;
    }
    clearSecretHoverTimer();
    hideLinkHoverBar();
    const position = placeSecretHoverBar(anchor);
    secretHoverOverFieldRef.current = true;
    const current = secretHoverRef.current;
    if (current && current.anchor === anchor && current.left === position.left && current.top === position.top) {
      return;
    }
    const next: SecretHoverState = { anchor, left: position.left, top: position.top };
    secretHoverRef.current = next;
    setSecretHover(next);
  }

  function handleSecretHoverBarEnter(): void {
    if (!secretHoverRef.current) return;
    secretHoverOverBarRef.current = true;
    clearSecretHoverTimer();
  }

  function handleSecretHoverBarLeave(event: ReactPointerEvent<HTMLDivElement>): void {
    secretHoverOverBarRef.current = false;
    const hover = secretHoverRef.current;
    if (!hover) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (related && hover.anchor.contains(related)) {
      clearSecretHoverTimer();
      return;
    }
    scheduleSecretHoverHide();
  }

  function clearSecretReadHideTimer(): void {
    if (secretReadHideTimerRef.current === null) return;
    window.clearTimeout(secretReadHideTimerRef.current);
    secretReadHideTimerRef.current = null;
  }

  function hideSecretReadPreview(): void {
    clearSecretReadHideTimer();
    secretReadOverFieldRef.current = false;
    secretReadOverPreviewRef.current = false;
    if (secretReadRef.current) {
      secretReadRef.current = null;
      setSecretRead(null);
    }
  }

  function scheduleSecretReadHide(): void {
    clearSecretReadHideTimer();
    secretReadHideTimerRef.current = window.setTimeout(() => {
      secretReadHideTimerRef.current = null;
      if (secretReadOverFieldRef.current || secretReadOverPreviewRef.current) return;
      hideSecretReadPreview();
    }, 160);
  }

  function showSecretReadPreview(field: HTMLElement): void {
    if (mode !== "read" || !field.isConnected) return;
    const block = decodeSecretPayload(field.dataset.secret ?? "");
    if (!block) {
      hideSecretReadPreview();
      return;
    }
    clearSecretReadHideTimer();
    secretReadOverFieldRef.current = true;
    const position = placePopup(rectAnchor(field.getBoundingClientRect()), 260, 90, {
      gap: 10,
      align: "start",
    });
    const current = secretReadRef.current;
    if (current?.field === field) {
      if (position.left !== current.position.left || position.top !== current.position.top) {
        const next = { ...current, position };
        secretReadRef.current = next;
        setSecretRead(next);
      }
      return;
    }
    secretReadSeqRef.current += 1;
    const next: SecretReadPreviewState = {
      field,
      block,
      position,
      token: secretReadSeqRef.current,
    };
    secretReadRef.current = next;
    setSecretRead(next);
  }

  function createSecretFieldElement(label: string, payload: string): HTMLSpanElement {
    const field = document.createElement("span");
    field.className = SECRET_FIELD_CLASS;
    field.dataset.secret = payload;
    const mark = document.createElement("span");
    mark.className = SECRET_MARK_CLASS;
    mark.setAttribute("aria-hidden", "true");
    mark.setAttribute("contenteditable", "false");
    const text = document.createElement("span");
    text.className = SECRET_LABEL_CLASS;
    text.textContent = label;
    field.append(mark, text);
    return field;
  }

  /** Transient caret placeholder; deliberately has no ciphertext payload yet. */
  function createSecretDraftElement(label: string): HTMLSpanElement {
    const field = document.createElement("span");
    field.className = SECRET_FIELD_CLASS;
    field.dataset.secretDraft = "true";
    const text = document.createElement("span");
    text.className = SECRET_LABEL_CLASS;
    text.textContent = label;
    field.append(text);
    return field;
  }

  function syncSecretInsertDraftLabel(display: string): void {
    const draft = secretInsertRangeRef.current?.draftField;
    if (!draft?.isConnected) return;
    const label = draft.querySelector<HTMLElement>(`.${SECRET_LABEL_CLASS}`);
    if (label) label.textContent = display;
  }

  function toggleSecretInsertPopover(trigger: HTMLElement): void {
    if (secretInsertRangeRef.current) {
      if (!secretInsertBusyRef.current) closeSecretInsertPopover(true);
      return;
    }
    if (mode !== "edit") return;
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range) {
      onToast(t("先把光标放进正文、引用、待办或列表的文字中"));
      return;
    }
    if (rangeInsideProtectedInline(range)) {
      onToast(t("不能在链接、行内代码或加密字段内插入加密内容"));
      return;
    }
    const editor = closestEditable(range.commonAncestorContainer);
    const startEditor = closestEditable(range.startContainer);
    const endEditor = closestEditable(range.endContainer);
    const unit = editor ? closestBlockUnit(editor) : null;
    if (
      !editor ||
      editor !== startEditor ||
      editor !== endEditor ||
      !editor.matches(INLINE_EDITABLE_SELECTOR) ||
      !unit?.dataset.blockId
    ) {
      onToast(t("先把光标放进正文、引用、待办或列表的文字中"));
      return;
    }
    const blockId = unit.dataset.blockId;
    const itemId = editor.classList.contains("task-text")
      ? editor.dataset.id
      : editor.classList.contains("block-list-item")
        ? editor.dataset.listId
        : undefined;
    const selectedLabel = range.collapsed ? "" : normalizeSecretLabelText(range.toString()).trim();
    const saved: SavedSecretInsertRange = {
      range: range.cloneRange(),
      editable: editor,
      blockId,
      itemId,
    };
    closeAllMenus();
    let draftField: HTMLSpanElement | null = null;
    let anchor: PopupAnchor;
    let initialDisplay: string;
    if (selectedLabel) {
      initialDisplay = selectedLabel;
      anchor = inlineRangeAnchor(range);
    } else {
      // Like the link insertion flow, a bare caret receives a real inline
      // placeholder at once. It stays DOM-only (no ciphertext payload and not
      // written to the model) until encryption succeeds.
      initialDisplay = t("加密文本");
      draftField = createSecretDraftElement(initialDisplay);
      const draftRange = range.cloneRange();
      draftRange.deleteContents();
      draftRange.insertNode(draftField);
      saved.draftField = draftField;
      syncEditableEmptyState(editor);
      const after = document.createRange();
      after.setStartAfter(draftField);
      after.collapse(true);
      editor.focus({ preventScroll: true });
      selectRange(after);
      anchor = rectAnchor(draftField.getBoundingClientRect());
    }
    const position = placePopup(anchor, 340, 330, { gap: 10, align: "start" });
    secretInsertRangeRef.current = saved;
    secretInsertBusyRef.current = false;
    setActiveBlockId(blockId);
    setSecretInsert({ position, initialDisplay });
    // The trigger argument is kept for the toolbar's overflow-group callers;
    // placement is now deliberately anchored to the caret/selection instead.
    void trigger;
  }

  function closeSecretInsertPopover(restoreEditorFocus = false): void {
    const saved = secretInsertRangeRef.current;
    secretInsertRangeRef.current = null;
    secretInsertBusyRef.current = false;
    setSecretInsert(null);
    if (!saved) return;
    const draft = saved.draftField?.isConnected ? saved.draftField : null;
    let draftCaret: { node: Node; offset: number } | null = null;
    if (draft) {
      const parent = draft.parentNode;
      if (parent) {
        draftCaret = {
          node: parent,
          offset: Array.prototype.indexOf.call(parent.childNodes, draft),
        };
        draft.remove();
      }
      if (saved.editable.isConnected) syncEditableEmptyState(saved.editable);
    }
    if (!restoreEditorFocus || !saved.editable.isConnected) return;
    saved.editable.focus({ preventScroll: true });
    try {
      if (draftCaret) {
        const caret = document.createRange();
        caret.setStart(draftCaret.node, Math.min(draftCaret.offset, draftCaret.node.childNodes.length));
        caret.collapse(true);
        selectRange(caret);
      } else {
        const restored = saved.range.cloneRange();
        if (saved.editable.contains(restored.commonAncestorContainer)) selectRange(restored);
        else placeCaret(saved.editable, "end");
      }
    } catch {
      placeCaret(saved.editable, "end");
    }
  }

  async function submitSecretInsert(display: string, secret: string): Promise<void> {
    const saved = secretInsertRangeRef.current;
    if (!saved || !saved.editable.isConnected) {
      throw new Error(t("原选区已失效，请重新选中文字后再试"));
    }
    const draftField = saved.draftField?.isConnected ? saved.draftField : null;
    let range: Range | null = null;
    if (!draftField) {
      try {
        range = saved.range.cloneRange();
      } catch {
        throw new Error(t("原选区已失效，请重新选中文字后再试"));
      }
      if (!saved.editable.contains(range.commonAncestorContainer)) {
        throw new Error(t("原选区已失效，请重新选中文字后再试"));
      }
    }
    const cleanedDisplay = cleanSecretLabelText(display);
    if (Array.from(cleanedDisplay).length > SECRET_LABEL_MAX_CHARS) {
      throw new Error(t("显示文本最多 {count} 个字符", { count: SECRET_LABEL_MAX_CHARS }));
    }
    const label = cleanedDisplay.trim();
    // Empty labels remain valid encrypted fields; only a missing ciphertext
    // payload is an error. Browser demo mode rejects createSecret and the form
    // shows that error while leaving any placeholder/cancel path intact.
    const block = await createSecret(label, secret);
    const payload = secretPayloadFromBlock(block);
    if (!payload) throw new Error(t("加密服务返回了无效的密文引用"));
    if (secretInsertRangeRef.current !== saved || !saved.editable.isConnected) {
      throw new Error(t("插入窗口已关闭，请重新选择位置后再试"));
    }
    if (draftField) {
      if (!draftField.isConnected) {
        throw new Error(t("加密占位内容已变化，请重新插入"));
      }
      const field = createSecretFieldElement(label, payload);
      draftField.replaceWith(field);
      saved.draftField = null;
      saved.editable.focus({ preventScroll: true });
      focusAfterEditorNode(field, saved.editable);
      syncEditableEmptyState(saved.editable);
      commitEditedInlineTarget({ editable: saved.editable, blockId: saved.blockId, itemId: saved.itemId });
      secretInsertRangeRef.current = null;
      secretInsertBusyRef.current = false;
      setSecretInsert(null);
      updateInlineStateFromSelection();
      return;
    }
    if (!range || !saved.editable.contains(range.commonAncestorContainer)) {
      throw new Error(t("原选区已失效，请重新选中文字后再试"));
    }
    const field = createSecretFieldElement(label, payload);
    range.deleteContents();
    range.insertNode(field);
    saved.editable.focus({ preventScroll: true });
    focusAfterEditorNode(field, saved.editable);
    syncEditableEmptyState(saved.editable);
    commitEditedInlineTarget({ editable: saved.editable, blockId: saved.blockId, itemId: saved.itemId });
    secretInsertRangeRef.current = null;
    secretInsertBusyRef.current = false;
    setSecretInsert(null);
    updateInlineStateFromSelection();
  }

  function openEditSecretForm(field: HTMLElement): void {
    if (!field.isConnected) return;
    const payload = field.dataset.secret ?? "";
    const block = decodeSecretPayload(payload);
    if (!block) {
      onToast(t("加密字段缺少有效的密文信息，无法编辑"));
      return;
    }
    const target = inlineEditTargetForNode(field);
    if (!target) {
      onToast(t("加密字段所在内容不可编辑"));
      return;
    }
    const position = placePopup(rectAnchor(field.getBoundingClientRect()), 330, 280, {
      gap: 10,
      align: "start",
    });
    closeAllMenus();
    hideSecretHoverBar();
    const next: ExistingSecretEditState = {
      field,
      editable: target.editable,
      blockId: target.blockId,
      itemId: target.itemId,
      block,
      payload,
      position,
    };
    editSecretRef.current = next;
    secretEditBusyRef.current = false;
    setEditSecret(next);
  }

  function closeEditSecretForm(restoreFocus = false): void {
    const current = editSecretRef.current;
    editSecretRef.current = null;
    secretEditBusyRef.current = false;
    setEditSecret(null);
    if (
      restoreFocus &&
      current &&
      current.field.isConnected &&
      current.editable.isConnected &&
      current.editable.isContentEditable
    ) {
      focusAfterEditorNode(current.field, current.editable);
    }
  }

  async function saveEditSecretForm(plaintext: string): Promise<void> {
    const current = editSecretRef.current;
    if (!current) throw new Error(t("编辑窗口已关闭"));
    const { field, editable, blockId, itemId, block, payload } = current;
    if (!field.isConnected || !editable.isConnected) {
      closeEditSecretForm(false);
      throw new Error(t("字段所在内容已变化，请重新打开编辑"));
    }
    if ((field.dataset.secret ?? "") !== payload) {
      throw new Error(t("字段已被其他操作更新，请重新打开编辑"));
    }
    // The plaintext stays in the popup and is re-encrypted here; only the new
    // ciphertext reference is written back to data-secret and block HTML.
    const updated = await updateSecret(block, plaintext);
    const nextPayload = secretPayloadFromBlock(updated);
    if (!nextPayload) throw new Error(t("加密服务返回了无效的密文引用"));
    if (!field.isConnected || (field.dataset.secret ?? "") !== payload) {
      throw new Error(t("字段所在内容已变化，无法应用更新"));
    }
    field.dataset.secret = nextPayload;
    commitEditedInlineTarget({ editable, blockId, itemId });
    if (editSecretRef.current === current) closeEditSecretForm(false);
    if (editable.isContentEditable) focusAfterEditorNode(field, editable);
    updateInlineStateFromSelection();
    onToast(t("已保存加密内容"));
  }

  /**
   * Deleting a keystore entry is irreversible. Scrub every undo/redo snapshot
   * that still references the removed id so undo can never restore a field
   * whose secret cannot be decrypted again.
   */
  function scrubRemovedSecretHistory(secretId: string): void {
    const scrubSnapshot = (snapshot: EditorSnapshot): EditorSnapshot => {
      let changed = false;
      const blocks = snapshot.blocks.map((block): Block => {
        switch (block.type) {
          case "lead":
          case "p":
          case "quote":
          case "callout": {
            const html = stripRemovedSecretFromInlineHtml(block.html, secretId);
            if (html === block.html) return block;
            changed = true;
            return { ...block, html };
          }
          case "list": {
            let itemChanged = false;
            const items = listItemsOf(block).map((item) => {
              const html = stripRemovedSecretFromInlineHtml(item.html, secretId);
              if (html === item.html) return item;
              itemChanged = true;
              return { ...item, html };
            });
            if (!itemChanged) return block;
            changed = true;
            return withListItems(block as ListBlockModel, items);
          }
          case "tasks": {
            let taskChanged = false;
            const items = block.items.map((item) => {
              const html = stripRemovedSecretFromInlineHtml(item.html, secretId);
              if (html === item.html) return item;
              taskChanged = true;
              return { ...item, html };
            });
            if (!taskChanged) return block;
            changed = true;
            return { ...block, items };
          }
          default:
            return block;
        }
      });
      return changed ? { title: snapshot.title, blocks } : snapshot;
    };
    const history = historyRef.current;
    history.past = history.past.map(scrubSnapshot);
    history.future = history.future.map(scrubSnapshot);
    history.settled = scrubSnapshot(history.settled);
    history.groupBefore = history.groupBefore ? scrubSnapshot(history.groupBefore) : null;
  }

  function removeSecretField(field: HTMLElement): void {
    if (!field.isConnected) return;
    const payload = field.dataset.secret ?? "";
    const block = decodeSecretPayload(payload);
    if (!block) {
      onToast(t("加密字段缺少有效的密文信息，无法移除"));
      return;
    }
    const target = inlineEditTargetForNode(field);
    if (!target) {
      onToast(t("加密字段所在内容不可编辑"));
      return;
    }
    if (editSecretRef.current?.field === field) closeEditSecretForm(false);
    hideSecretHoverBar();
    // Two-phase removal: the field immediately becomes its outer plain text,
    // while the keystore entry is only a cleanup candidate. App prunes it
    // after this note is durably saved and no other dirty note can still
    // reference the id, so a failed/conflicting save never loses the key.
    const textNode = document.createTextNode(secretFieldLabelText(field));
    scrubRemovedSecretHistory(block.id);
    field.replaceWith(textNode);
    commitEditedInlineTarget(target);
    if (target.editable.isContentEditable) focusAfterEditorNode(textNode, target.editable);
    updateInlineStateFromSelection();
    onSecretUnreferenced?.(block.id);
    onToast(t("已解除加密，保留显示文本；密钥库条目会在笔记保存后清理"));
  }

  /* ───────────────────────── Keyboard: inline + code + table ───────────────────────── */

  function handleInlineKeyDown(event: ReactKeyboardEvent<HTMLElement>, blockId: string, itemId?: string): void {
    if (isComposingKeyboardEvent(event)) return;
    const editable = event.currentTarget;
    const mod = event.ctrlKey || event.metaKey;
    const plainEnter = event.key === "Enter" && !event.shiftKey && !mod && !event.altKey;
    if (!plainEnter) softEnterChainRef.current = null;
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    const secretSelection = currentRange();
    if (
      event.key === "Enter" &&
      secretSelection &&
      closestSecretField(secretSelection.startContainer)
    ) {
      // Display labels are single-line: Enter/Shift+Enter must not split the
      // block or insert a <br> that could duplicate/drop the encrypted field.
      event.preventDefault();
      event.stopPropagation();
      onToast(t("加密字段的显示文本不支持换行"));
      return;
    }

    const slashState = slashRef.current;
    if (slashState && slashState.editable === editable && !mod && !event.altKey) {
      const commands = slashCommandsFor(slashState.query);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        if (!commands.length) return;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const selected = (slashState.selected + delta + commands.length) % commands.length;
        const next = { ...slashState, selected };
        slashRef.current = next;
        setSlash(next);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        const command = commands[Math.min(slashState.selected, commands.length - 1)];
        if (command) applySlashCommand(command.id);
        return;
      }
      if (event.key === "Escape" || event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        closeSlashMenu();
        return;
      }
    }
    const wikiState = wikiRef.current;
    if (wikiState && wikiState.editable === editable && !mod && !event.altKey) {
      const candidates = wikiCandidates(wikiState.query);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        if (!candidates.length) return;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const selected = (wikiState.selected + delta + candidates.length) % candidates.length;
        const next = { ...wikiState, selected };
        wikiRef.current = next;
        setWiki(next);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        const chosen = candidates[Math.min(wikiState.selected, candidates.length - 1)];
        if (chosen) commitWikiLink(chosen.id);
        return;
      }
      if (event.key === "Escape" || event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        closeWikiMenu();
        return;
      }
    }

    if (!block) return;

    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !mod &&
      !event.altKey
    ) {
      const direction = event.key === "ArrowDown" ? "down" : "up";
      if (event.shiftKey) {
        if (extendSelectionAcrossAdjacentBlock(blocksRef.current, direction)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      } else if (moveCaretAcrossEditables(blocksRef.current, direction)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const collapsed = Boolean(range?.collapsed);

    if (
      (event.key === "Backspace" || event.key === "Delete") &&
      !mod &&
      !event.shiftKey &&
      !event.altKey
    ) {
      const saved = dragSelectionRef.current;
      const activeRange =
        saved &&
        !saved.collapsed &&
        saved.startContainer.isConnected &&
        saved.endContainer.isConnected
          ? saved.cloneRange()
          : range && !range.collapsed
            ? range
            : null;
      const root = blocksRef.current;
      if (activeRange && root) {
        if (selectionSpansEditables(activeRange, root)) {
          event.preventDefault();
          event.stopPropagation();
          deleteBlocksSelection(activeRange);
          return;
        }
        if (
          (!itemId || block.type === "list") &&
          editable.contains(activeRange.startContainer) &&
          editable.contains(activeRange.endContainer) &&
          deleteFullySelectedSpecialBlock(blockId, editable, activeRange)
        ) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }

    if (event.key === "Enter") {
      if (event.altKey) return;
      if (block.type === "heading") {
        softEnterChainRef.current = null;
        if (event.shiftKey) return;
        event.preventDefault();
        splitHeadingAtCaret(blockId, editable);
        return;
      }
      if (block.type === "list") {
        softEnterChainRef.current = null;
        if (!itemId) return;
        event.preventDefault();
        if (event.shiftKey && !mod) {
          const inserted = insertSoftLineBreakNow(editable);
          if (inserted) {
            updateListItemHtml(blockId, itemId, cleanInlineHtml(editable.innerHTML));
            recordEdit();
          }
          return;
        }
        if (mod || listItemHasContent(editable)) splitListItemAtCaret(blockId, itemId, editable);
        else exitListToParagraph(blockId, itemId);
        return;
      }
      if (block.type === "tasks") {
        softEnterChainRef.current = null;
        if (!itemId) return;
        event.preventDefault();
        const current = block.items.find((item) => item.id === itemId);
        if (!current) return;
        const textContent = stripZeroWidth(editable.textContent ?? "").replace(/\u200b/g, "").trim();
        if (mod || textContent) splitTaskItemAtCaret(blockId, itemId, editable);
        else exitEmptyTaskItem(blockId, itemId);
        return;
      }
      if (block.type === "p" || block.type === "lead" || block.type === "quote" || block.type === "callout") {
        event.preventDefault();
        if (mod && !event.shiftKey) {
          softEnterChainRef.current = null;
          splitTextBlockAtCaret(blockId, editable);
          return;
        }
        const visuallyEmpty = stripZeroWidth(editable.textContent ?? "").length === 0;
        if (plainEnter) {
          if (visuallyEmpty) {
            softEnterChainRef.current = null;
            splitAtEmptySoftLine(blockId, editable);
            return;
          }
          const chain = softEnterChainRef.current;
          const selection = window.getSelection();
          const caret = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
          const consecutive =
            Boolean(caret?.collapsed) &&
            chain?.blockId === blockId &&
            chain.editable === editable &&
            chain.br.isConnected &&
            editable.contains(chain.br) &&
            caret?.startContainer === chain.anchorNode &&
            caret?.startOffset === chain.anchorOffset;
          if (consecutive) {
            softEnterChainRef.current = null;
            // A second consecutive Enter on the soft line inserted by the
            // first one splits at the caret even when text follows it below.
            // trimmedHtml/stripLeadingBreaks remove the dangling soft breaks,
            // so the two paragraphs meet cleanly at the split.
            splitTextBlockAtCaret(blockId, editable);
            return;
          }
          if (caretOnEmptySoftLine(editable)) {
            softEnterChainRef.current = null;
            splitAtEmptySoftLine(blockId, editable);
            return;
          }
        }
        const inserted = plainEnter ? insertSoftLineBreakNow(editable) : null;
        softEnterChainRef.current =
          inserted && plainEnter
            ? {
                blockId,
                editable,
                br: inserted.br,
                anchorNode: inserted.anchorNode,
                anchorOffset: inserted.anchorOffset,
              }
            : null;
        if (!plainEnter) insertSoftLineBreakNow(editable);
        const clean = cleanInlineHtml(editable.innerHTML);
        onUpdateInlineHtml(blockId, clean);
        recordEdit();
        return;
      }
      return;
    }

    if (event.key === "Tab" && event.shiftKey && block.type === "list") {
      if (!itemId) return;
      event.preventDefault();
      exitListToParagraph(blockId, itemId);
      return;
    }

    if ((event.key === "Backspace" || event.key === "Delete") && !mod && !event.shiftKey && !event.altKey && collapsed) {
      const direction = event.key === "Backspace" ? "backward" : "forward";
      if (block.type === "tasks") {
        if (!itemId) return;
        // A task's text is an ordinary editable string first: Backspace in
        // the middle or at the tail deletes characters, not the checkbox.
        // Only the real start boundary (Backspace) triggers structural
        // behaviour. Forward Delete at a tail must never pull the next task
        // or checkbox into this one.
        const boundary = direction === "backward" ? caretAtStart(editable) : caretAtEnd(editable);
        if (boundary && direction === "backward") {
          event.preventDefault();
          handleBoundaryDelete(blockId, direction, editable, itemId);
        }
        return;
      }
      if (block.type === "list") {
        if (!itemId) return;
        const boundary = direction === "backward" ? caretAtStart(editable) : caretAtEnd(editable);
        if (boundary) {
          event.preventDefault();
          handleBoundaryDelete(blockId, direction, editable, itemId);
        }
        return;
      }
      if (block.type === "heading" || isInlineTextBlock(block)) {
        const boundary = direction === "backward" ? caretAtStart(editable) : caretAtEnd(editable);
        if (boundary) {
          event.preventDefault();
          handleBoundaryDelete(blockId, direction, editable);
        }
      }
    }
  }

  function splitHeadingAtCaret(blockId: string, editable: HTMLElement): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "heading") return;
    const before = (textBeforeCaret(editable) ?? "").replace(/\r?\n/g, " ").trimEnd();
    const after = (textAfterCaret(editable) ?? "").replace(/\r?\n/g, " ").trimStart();
    const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
    paragraph.html = after ? escapeHtml(after) : "";
    const next = base.blocks.map((block, at) => (at === index ? { ...current, text: before } : block));
    next.splice(index + 1, 0, paragraph);
    commitBlocks(base, next, { blockId: paragraph.id, position: "start" });
  }

  function splitTextBlockAtCaret(blockId: string, editable: HTMLElement): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (!isInlineTextBlock(current)) return;
    const { beforeHtml, afterHtml } = splitEditableInline(editable);
    const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
    paragraph.html = stripLeadingBreaks(afterHtml);
    const next = base.blocks.map((block, at) => (at === index ? { ...current, html: trimmedHtml(beforeHtml) } : block));
    next.splice(index + 1, 0, paragraph);
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, { blockId: paragraph.id, position: "start" });
  }

  function splitAtEmptySoftLine(blockId: string, editable: HTMLElement): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (!isInlineTextBlock(current)) return;
    const cleaned = trimmedHtml(editable.innerHTML);
    const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
    const next = base.blocks.map((block, at) => (at === index ? { ...current, html: cleaned } : block));
    next.splice(index + 1, 0, paragraph);
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, { blockId: paragraph.id, position: "start" });
  }

  /**
   * Enter on an empty list item (or Shift+Tab) exits at that exact position:
   * earlier items stay one list, the empty line becomes a paragraph, and
   * following items keep their original numbers through an explicit `start`.
   */
  function exitListToParagraph(blockId: string, itemId?: string): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "list") return;
    const block = current as ListBlockModel;
    const items = listItemsOf(block).map((item) => ({ ...item }));
    const itemIndex = itemId ? items.findIndex((item) => item.id === itemId) : Math.max(0, items.length - 1);
    if (itemIndex < 0) return;
    const item = items[itemIndex];
    const beforeItems = items.slice(0, itemIndex);
    const afterItems = items.slice(itemIndex + 1);
    if (items.length === 1) {
      const paragraph = createBlock("p", block.id) as InlineTextBlock;
      paragraph.html = item.html || "";
      const next = base.blocks.map((entry, at) => (at === index ? paragraph : entry));
      closeSlashMenu();
      closeWikiMenu();
      commitBlocks(base, next, { blockId: paragraph.id, position: "start" });
      return;
    }
    const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
    paragraph.html = item.html || "";
    const replacement: Block[] = [];
    if (beforeItems.length) replacement.push(withListItems(block, beforeItems));
    replacement.push(paragraph);
    if (afterItems.length) {
      const nextStart = listStart(block) + itemIndex + 1;
      const trailing = {
        type: "list",
        id: nextBlockId("li"),
        ordered: block.ordered,
        items: [],
        html: "",
      } as ListBlockModel;
      replacement.push(withListItems(trailing, afterItems, { start: block.ordered ? nextStart : undefined }));
    }
    const next = [...base.blocks.slice(0, index), ...replacement, ...base.blocks.slice(index + 1)];
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, { blockId: paragraph.id, position: "start" });
  }

  function splitListItemAtCaret(blockId: string, itemId: string, editable: HTMLElement): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "list") return;
    const block = current as ListBlockModel;
    const items = listItemsOf(block).map((item) => ({ ...item }));
    const itemIndex = items.findIndex((item) => item.id === itemId);
    if (itemIndex < 0) return;
    const { beforeHtml, afterHtml } = splitEditableInline(editable);
    items[itemIndex] = { ...items[itemIndex], html: trimmedHtml(beforeHtml) };
    const nextItem: ListItemModel = { id: nextListItemId("li"), html: stripLeadingBreaks(afterHtml) };
    items.splice(itemIndex + 1, 0, nextItem);
    const next = base.blocks.map((entry, at) => (at === index ? withListItems(block, items) : entry));
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, { blockId, editableId: nextItem.id, position: "start" });
  }

  function splitTaskItemAtCaret(blockId: string, itemId: string, editable: HTMLElement): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "tasks") return;
    const itemIndex = current.items.findIndex((item) => item.id === itemId);
    if (itemIndex < 0) return;
    const { beforeHtml, afterHtml } = splitEditableInline(editable);
    const newItem = { id: nextBlockId("task-item"), done: false, html: stripLeadingBreaks(afterHtml) };
    const items = current.items.map((item, at) =>
      at === itemIndex ? { ...item, html: trimmedHtml(beforeHtml) } : item,
    );
    items.splice(itemIndex + 1, 0, newItem);
    const next = base.blocks.map((block, at) => (at === index && block.type === "tasks" ? { ...block, items } : block));
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, { blockId, editableId: newItem.id, position: "start" });
  }

  function exitEmptyTaskItem(blockId: string, itemId: string): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "tasks") return;
    const itemIndex = current.items.findIndex((item) => item.id === itemId);
    if (itemIndex < 0) return;
    const beforeItems = current.items.slice(0, itemIndex);
    const afterItems = current.items.slice(itemIndex + 1);
    const paragraph = createBlock("p", nextBlockId("block")) as InlineTextBlock;
    let next: Block[] = [];
    if (!beforeItems.length && !afterItems.length) {
      const replacement = { ...paragraph, id: current.id };
      next = base.blocks.map((block, at) => (at === index ? replacement : block));
    } else {
      for (let at = 0; at < base.blocks.length; at += 1) {
        const block = base.blocks[at];
        if (at !== index) {
          next.push(block);
          continue;
        }
        if (beforeItems.length) next.push({ ...current, items: beforeItems });
        next.push(paragraph);
        if (afterItems.length) next.push({ type: "tasks", id: nextBlockId("tasks"), items: afterItems });
      }
    }
    closeSlashMenu();
    closeWikiMenu();
    commitBlocks(base, next, { blockId: paragraph.id, position: "start" });
  }

  function handleBoundaryDelete(blockId: string, direction: "backward" | "forward", editable: HTMLElement, itemId?: string): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const block = base.blocks[index];
    const isEmpty = stripZeroWidth(editable.textContent ?? "").replace(/\s+/g, "") === "";
    closeSlashMenu();
    closeWikiMenu();

    const finish = (next: Block[], focus: FocusTarget | null): void => {
      if (!focus) return;
      commitBlocks(base, next, focus);
    };

    if (block.type === "tasks") {
      if (!itemId) return;
      const itemIndex = block.items.findIndex((item) => item.id === itemId);
      if (itemIndex < 0) return;
      const item = block.items[itemIndex];
      if (direction === "backward") {
        if (itemIndex > 0) {
          const items = block.items.slice();
          const previousItem = items[itemIndex - 1];
          if (isEmpty) {
            items.splice(itemIndex, 1);
          } else {
            items[itemIndex - 1] = { ...previousItem, html: joinInline(previousItem.html, item.html) };
            items.splice(itemIndex, 1);
          }
          const next = base.blocks.map((entry, at) => (at === index && entry.type === "tasks" ? { ...entry, items } : entry));
          finish(next, { blockId, editableId: items[Math.min(itemIndex - 1, items.length - 1)].id, position: "end" });
          return;
        }
        if (isEmpty) {
          const items = block.items.slice(1);
          const next = items.length
            ? base.blocks.map((entry, at) => (at === index && entry.type === "tasks" ? { ...entry, items } : entry))
            : base.blocks.filter((_, at) => at !== index);
          if (!next.length) return;
          const previous = [...next.slice(0, index)].reverse().find((entry) => entry.type !== "hr");
          if (previous) {
            finish(next, focusTargetForBlock(previous, "end"));
          } else if (items.length) {
            finish(next, { blockId, editableId: items[0].id, position: "start" });
          } else {
            const following = next.slice(index).find((entry) => entry.type !== "hr") ?? next[0];
            finish(next, following ? focusTargetForBlock(following, "end") : null);
          }
          return;
        }
        const previousBlock = base.blocks[index - 1];
        if (!previousBlock) return;
        if (previousBlock.type === "tasks") {
          const prevItems = previousBlock.items.slice();
          const lastItem = prevItems[prevItems.length - 1];
          if (!lastItem) return;
          prevItems[prevItems.length - 1] = { ...lastItem, html: joinInline(lastItem.html, item.html) };
          const remaining = block.items.slice(1);
          const next: Block[] = [];
          for (const entry of base.blocks) {
            if (entry.id === previousBlock.id && entry.type === "tasks") next.push({ ...entry, items: prevItems });
            else if (entry.id === block.id) {
              if (remaining.length) next.push({ ...block, items: remaining });
            } else next.push(entry);
          }
          finish(next, { blockId: previousBlock.id, editableId: lastItem.id, position: "end" });
          return;
        }
        if (isMergeableTextBlock(previousBlock) || previousBlock.type === "heading") {
          const merged =
            previousBlock.type === "heading"
              ? { ...previousBlock, text: `${previousBlock.text}${htmlToPlainText(item.html, true)}` }
              : mergeIntoTextBlock(previousBlock, item.html);
          const remaining = block.items.slice(1);
          const next: Block[] = [];
          for (const entry of base.blocks) {
            if (entry.id === previousBlock.id) next.push(merged);
            else if (entry.id === block.id) {
              if (remaining.length) next.push({ ...block, items: remaining });
            } else next.push(entry);
          }
          finish(next, focusTargetForBlock(merged, "end"));
        }
        return;
      }
      if (itemIndex < block.items.length - 1) {
        const nextItem = block.items[itemIndex + 1];
        const items = block.items.slice();
        if (!nextItem.html) items.splice(itemIndex + 1, 1);
        else {
          items[itemIndex] = { ...item, html: joinInline(item.html, nextItem.html) };
          items.splice(itemIndex + 1, 1);
        }
        const next = base.blocks.map((entry, at) => (at === index && entry.type === "tasks" ? { ...entry, items } : entry));
        finish(next, { blockId, editableId: item.id, position: "end" });
        return;
      }
      const nextBlock = base.blocks[index + 1];
      if (!nextBlock) return;
      if (nextBlock.type === "tasks") {
        const items = [...block.items, ...nextBlock.items];
        const next = base.blocks.flatMap((entry, at) => {
          if (at === index && entry.type === "tasks") return [{ ...entry, items }];
          if (at === index + 1) return [];
          return [entry];
        });
        finish(next, { blockId, editableId: item.id, position: "end" });
        return;
      }
      if (isMergeableTextBlock(nextBlock) || nextBlock.type === "heading") {
        const addition = nextBlock.type === "heading" ? escapeHtml(nextBlock.text) : nextBlock.html;
        const items = block.items.map((entry) => (entry.id === item.id ? { ...entry, html: joinInline(entry.html, addition) } : entry));
        const next = base.blocks.flatMap((entry, at) => {
          if (at === index && entry.type === "tasks") return [{ ...entry, items }];
          if (at === index + 1) return [];
          return [entry];
        });
        finish(next, { blockId, editableId: item.id, position: "end" });
      }
      return;
    }

    if (block.type === "list") {
      if (!itemId) return;
      const list = block as ListBlockModel;
      const originalItems = listItemsOf(list).map((item) => ({ ...item }));
      const itemIndex = originalItems.findIndex((item) => item.id === itemId);
      if (itemIndex < 0) return;
      const item = originalItems[itemIndex];
      const htmlBlank = (html: string | undefined): boolean =>
        !htmlToPlainText(html || "", true).replace(/[\s\u200b\ufeff\r\n]/g, "").length;
      // A single-item list falls through to the shared block-boundary path so
      // it can still merge into a previous paragraph or disappear when empty.
      if (!(direction === "backward" && itemIndex === 0 && originalItems.length === 1)) {
        if (direction === "backward") {
          if (itemIndex > 0) {
            const previousItem = originalItems[itemIndex - 1];
            const items = originalItems.slice();
            if (!isEmpty) {
              items[itemIndex - 1] = {
                ...previousItem,
                html: joinInline(previousItem.html || "", item.html || ""),
              };
            }
            items.splice(itemIndex, 1);
            const next = base.blocks.map((entry, at) => (at === index ? withListItems(list, items) : entry));
            finish(next, { blockId, editableId: previousItem.id, position: "end" });
            return;
          }
          // First item of a multi-item list: merge forward into the previous
          // readable block when possible, otherwise at least drop an empty item.
          const remaining = originalItems.slice(1);
          const restStart = list.ordered ? listStart(list) + 1 : undefined;
          const nextListBlock = withListItems(list, remaining, { start: restStart });
          const previous = base.blocks[index - 1];
          if (previous && previous.type === "tasks" && previous.items.length) {
            const tasks = previous.items.slice();
            const lastTask = tasks[tasks.length - 1];
            if (!isEmpty) {
              tasks[tasks.length - 1] = { ...lastTask, html: joinInline(lastTask.html || "", item.html || "") };
            }
            const next = base.blocks.flatMap((entry, at) => {
              if (at === index - 1 && entry.type === "tasks") return [{ ...entry, items: tasks }];
              if (at === index) return [nextListBlock];
              return [entry];
            });
            finish(next, { blockId: previous.id, editableId: lastTask.id, position: "end" });
            return;
          }
          if (previous && previous.type === "heading") {
            const merged: HeadingBlockModel = {
              ...previous,
              text: isEmpty ? previous.text : joinInline(previous.text, htmlToPlainText(item.html || "", true)),
            };
            const next = base.blocks.flatMap((entry, at) => {
              if (at === index - 1) return [merged];
              if (at === index) return [nextListBlock];
              return [entry];
            });
            finish(next, { blockId: merged.id, position: "end" });
            return;
          }
          if (previous && isMergeableTextBlock(previous)) {
            const merged = isEmpty
              ? previous
              : (mergeIntoTextBlock(previous, item.html || "") as Block);
            const next = base.blocks.flatMap((entry, at) => {
              if (at === index - 1) return [merged];
              if (at === index) return [nextListBlock];
              return [entry];
            });
            finish(next, focusTargetForBlock(merged, "end"));
            return;
          }
          if (isEmpty) {
            const next = base.blocks.map((entry, at) => (at === index ? nextListBlock : entry));
            finish(next, { blockId, editableId: remaining[0].id, position: "start" });
          }
          return;
        }
        if (itemIndex < originalItems.length - 1) {
          const nextItem = originalItems[itemIndex + 1];
          const items = originalItems.slice();
          if (!htmlBlank(nextItem.html)) {
            items[itemIndex] = { ...item, html: joinInline(item.html || "", nextItem.html || "") };
          }
          items.splice(itemIndex + 1, 1);
          const next = base.blocks.map((entry, at) => (at === index ? withListItems(list, items) : entry));
          finish(next, { blockId, editableId: item.id, position: "end" });
          return;
        }
        const nextBlock = base.blocks[index + 1];
        if (!nextBlock) return;
        if (nextBlock.type === "list" && Boolean(nextBlock.ordered) === Boolean(list.ordered)) {
          const mergedItems = [...originalItems, ...listItemsOf(nextBlock).map((entry) => ({ ...entry }))];
          const next = base.blocks.flatMap((entry, at) => {
            if (at === index) return [withListItems(list, mergedItems)];
            if (at === index + 1) return [];
            return [entry];
          });
          finish(next, { blockId, editableId: item.id, position: "end" });
          return;
        }
        if (nextBlock.type === "tasks" && nextBlock.items.length) {
          const firstTask = nextBlock.items[0];
          const restTasks = nextBlock.items.slice(1);
          const items = originalItems.slice();
          if (!htmlBlank(firstTask.html)) {
            items[itemIndex] = { ...item, html: joinInline(item.html || "", firstTask.html || "") };
          }
          const next = base.blocks.flatMap((entry, at) => {
            if (at === index) return [withListItems(list, items)];
            if (at === index + 1 && entry.type === "tasks") {
              return restTasks.length ? [{ ...entry, items: restTasks }] : [];
            }
            return [entry];
          });
          finish(next, { blockId, editableId: item.id, position: "end" });
          return;
        }
        if (nextBlock.type === "code" || nextBlock.type === "table" || nextBlock.type === "hr") return;
        const nextText =
          nextBlock.type === "heading"
            ? nextBlock.text
            : nextBlock.type === "list"
              ? listItemsOf(nextBlock)
                  .map((entry) => htmlToPlainText(entry.html || "", true))
                  .join("")
              : isInlineTextBlock(nextBlock)
                ? htmlToPlainText(nextBlock.html || "", true)
                : "";
        const nextEmpty = !nextText.replace(/[\s\u200b\ufeff\r\n]/g, "").length;
        if (nextEmpty) {
          const next = base.blocks.filter((_, at) => at !== index + 1);
          finish(next, { blockId, editableId: item.id, position: "end" });
          return;
        }
        if (nextBlock.type === "heading" || isMergeableTextBlock(nextBlock)) {
          const addition =
            nextBlock.type === "heading"
              ? escapeHtml(nextBlock.text)
              : nextBlock.type === "list"
                ? listHtml(nextBlock)
                : nextBlock.html;
          const items = originalItems.slice();
          items[itemIndex] = { ...item, html: joinInline(item.html || "", addition || "") };
          const next = base.blocks.flatMap((entry, at) => {
            if (at === index) return [withListItems(list, items)];
            if (at === index + 1) return [];
            return [entry];
          });
          finish(next, { blockId, editableId: item.id, position: "end" });
        }
        return;
      }
    }

    // Inline text blocks, lists and headings share boundary merge rules.
    const heading = block.type === "heading" ? (block as HeadingBlockModel) : null;
    const currentMergeable = isMergeableTextBlock(block) || block.type === "heading";
    if (isEmpty) {
      // Empty blocks disappear before any neighbour is merged; the caret
      // continues at the end of the next readable block (or previous at EOF).
      const next = base.blocks.filter((_, at) => at !== index);
      if (!next.length) return;
      const previousBlock = [...next.slice(0, index)].reverse().find((entry) => entry.type !== "hr");
      const followingBlock = next.slice(index).find((entry) => entry.type !== "hr");
      const target =
        direction === "backward"
          ? previousBlock ?? followingBlock ?? next[0]
          : followingBlock ?? previousBlock ?? next[0];
      finish(next, target ? focusTargetForBlock(target, "end") : null);
      return;
    }
    if (direction === "backward") {
      if (!currentMergeable) return;
      const previous = base.blocks[index - 1];
      if (!previous) return;
      if (previous.type === "tasks") {
        const items = previous.items.slice();
        const lastItem = items[items.length - 1];
        if (!lastItem) return;
        const addition = inlineHtmlForBlock(block);
        items[items.length - 1] = { ...lastItem, html: joinInline(lastItem.html, addition) };
        const next = base.blocks.flatMap((entry, at) => {
          if (at === index - 1 && entry.type === "tasks") return [{ ...entry, items }];
          if (at === index) return [];
          return [entry];
        });
        finish(next, { blockId: previous.id, editableId: lastItem.id, position: "end" });
        return;
      }
      if (previous.type === "heading") {
        const addition = heading ? heading.text : htmlToPlainText(inlineHtmlForBlock(block), true);
        const merged: HeadingBlockModel = { ...previous, text: joinInline(previous.text, addition) };
        const next = base.blocks.filter((_, at) => at !== index).map((entry) => (entry.id === previous.id ? merged : entry));
        finish(next, { blockId: merged.id, position: "end" });
        return;
      }
      if (isMergeableTextBlock(previous)) {
        const addition = heading ? escapeHtml(heading.text) : inlineHtmlForBlock(block);
        const merged = mergeIntoTextBlock(previous, addition);
        const next = base.blocks.filter((_, at) => at !== index).map((entry) => (entry.id === previous.id ? merged : entry));
        finish(next, focusTargetForBlock(merged, "end"));
      }
      return;
    }

    const nextBlock = base.blocks[index + 1];
    if (!nextBlock) return;
    if (!currentMergeable) return;
    if (nextBlock.type === "code" || nextBlock.type === "table" || nextBlock.type === "hr") return;
    if (nextBlock.type === "tasks") {
      if (!nextBlock.items.length) {
        finish(base.blocks.filter((_, at) => at !== index + 1), focusTargetForBlock(block, "end"));
        return;
      }
      const first = nextBlock.items[0];
      const next: Block[] = [];
      for (const entry of base.blocks) {
        if (entry.id === block.id) {
          if (heading) next.push({ ...heading, text: joinInline(heading.text, htmlToPlainText(first.html, true)) });
          else if (isMergeableTextBlock(entry)) next.push(mergeIntoTextBlock(entry, first.html));
          else next.push(entry);
        } else if (entry.id === nextBlock.id && entry.type === "tasks") {
          const rest = entry.items.slice(1);
          if (rest.length) next.push({ ...entry, items: rest });
        } else next.push(entry);
      }
      finish(next, focusTargetForBlock(block, "end"));
      return;
    }
    if (nextBlock.type === "heading") {
      const addition = nextBlock.text;
      const next: Block[] = [];
      for (const entry of base.blocks) {
        if (entry.id === block.id) {
          if (heading) next.push({ ...heading, text: joinInline(heading.text, addition) });
          else if (isMergeableTextBlock(entry)) next.push(mergeIntoTextBlock(entry, escapeHtml(addition)));
          else next.push(entry);
        } else if (entry.id === nextBlock.id) continue;
        else next.push(entry);
      }
      finish(next, focusTargetForBlock(block, "end"));
      return;
    }
    if (isMergeableTextBlock(nextBlock)) {
      const addition = nextBlock.type === "list" ? listHtml(nextBlock) : nextBlock.html;
      const next: Block[] = [];
      for (const entry of base.blocks) {
        if (entry.id === block.id) {
          if (heading) next.push({ ...heading, text: joinInline(heading.text, htmlToPlainText(addition, true)) });
          else if (isMergeableTextBlock(entry)) next.push(mergeIntoTextBlock(entry, addition));
          else next.push(entry);
        } else if (entry.id === nextBlock.id) continue;
        else next.push(entry);
      }
      finish(next, focusTargetForBlock(block, "end"));
    }
  }

  function inlineHtmlForBlock(block: Block): string {
    if (block.type === "heading") return escapeHtml(block.text);
    if (block.type === "list") return listHtml(block);
    if (isInlineTextBlock(block)) return block.html;
    if (block.type === "code") return escapeHtml(block.text).replace(/\n/g, "<br>");
    if (block.type === "table") return block.rows.map((row) => row.map((cell) => escapeHtml(cell)).join(" ")).join("<br>");
    return "";
  }

  /* ───────────────────────── Code block interactions ───────────────────────── */

  function codeBlockById(blockId: string): CodeBlockModel | null {
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    return block?.type === "code" ? block : null;
  }

  function syncCodeFromEditable(blockId: string, editable: HTMLElement): void {
    const text = stripZeroWidth(editable.textContent ?? "");
    onUpdateCode(blockId, { text });
    recordEdit();
  }

  function handleCodeKeyDown(event: ReactKeyboardEvent<HTMLElement>, blockId: string): void {
    if (isComposingKeyboardEvent(event)) return;
    const editable = event.currentTarget;
    const mod = event.ctrlKey || event.metaKey;
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !mod && !event.altKey) {
      const direction = event.key === "ArrowDown" ? "down" : "up";
      const handled = event.shiftKey
        ? extendSelectionAcrossAdjacentBlock(blocksRef.current, direction)
        : moveCaretAcrossEditables(blocksRef.current, direction);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (
      (event.key === "Backspace" || event.key === "Delete") &&
      !mod &&
      !event.shiftKey &&
      !event.altKey
    ) {
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      if (range?.collapsed) {
        const direction = event.key === "Backspace" ? "backward" : "forward";
        const atBoundary = direction === "backward" ? caretAtStart(editable) : caretAtEnd(editable);
        if (atBoundary && stripZeroWidth(editable.textContent ?? "").length === 0) {
          event.preventDefault();
          event.stopPropagation();
          handleBoundaryDelete(blockId, direction, editable);
          return;
        }
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (mod && !event.shiftKey) {
        insertBelow("p", blockId);
        return;
      }
      const before = textBeforeCaret(editable) ?? "";
      const after = textAfterCaret(editable) ?? "";
      const lineStart = before.lastIndexOf("\n") + 1;
      const lineText = before.slice(lineStart);
      const autoIndent = codeBlockById(blockId)?.autoIndent !== false;
      const indent = autoIndent ? (/^[ \t]*/.exec(lineText)?.[0] ?? "") : "";
      const insert = `\n${indent}`;
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(insert);
      range.insertNode(node);
      const caret = document.createRange();
      caret.setStart(node, node.length);
      caret.collapse(true);
      if (indent === "" && after.replace(/[\s\u200b]+/g, "") === "") {
        const anchor = document.createTextNode(ZERO_WIDTH);
        node.parentNode?.insertBefore(anchor, node.nextSibling);
        caret.setStart(anchor, 1);
        caret.collapse(true);
      }
      selectRange(caret);
      syncCodeFromEditable(blockId, editable);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      indentCodeEditable(editable, event.shiftKey);
      syncCodeFromEditable(blockId, editable);
      return;
    }
  }

  function indentCodeEditable(editable: HTMLElement, outdent: boolean): void {
    const raw = stripZeroWidth(editable.textContent ?? "");
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const startOffset = rawOffsetFor(editable, range.startContainer, range.startOffset);
    const endOffset = rawOffsetFor(editable, range.endContainer, range.endOffset);
    const start = Math.min(startOffset, endOffset);
    const end = Math.max(startOffset, endOffset);
    const lines = raw.split("\n");
    const lineStarts: number[] = [];
    let consumed = 0;
    for (const line of lines) {
      lineStarts.push(consumed);
      consumed += line.length + 1;
    }
    const firstLine = Math.max(0, lineIndexAtOffset(lineStarts, start));
    const lastLine = Math.max(0, lineIndexAtOffset(lineStarts, end));
    const modified = lines.map((line, index) => {
      if (index < firstLine || index > lastLine) return line;
      if (outdent) {
        if (line.startsWith("\t")) return line.slice(1);
        if (line.startsWith("  ")) return line.slice(2);
        if (line.startsWith(" ")) return line.slice(1);
        return line;
      }
      return `  ${line}`;
    });
    const newText = modified.join("\n");
    let newStart = startOffset;
    let newEnd = endOffset;
    if (start === end) {
      const line = lines[firstLine] ?? "";
      if (outdent) {
        const removed = line.startsWith("\t") ? 1 : line.startsWith("  ") ? 2 : line.startsWith(" ") ? 1 : 0;
        newStart = Math.max(lineStarts[firstLine], startOffset - removed);
      } else {
        newStart = startOffset + 2;
      }
      newEnd = newStart;
    } else {
      const beforeFirst = lines.slice(0, firstLine).reduce((total, line) => total + line.length + 1, 0);
      const beforeLast = lines.slice(0, lastLine).reduce((total, line) => total + line.length + 1, 0);
      const newBeforeFirst = modified.slice(0, firstLine).reduce((total, line) => total + line.length + 1, 0);
      const newBeforeLast = modified.slice(0, lastLine).reduce((total, line) => total + line.length + 1, 0);
      newStart = newBeforeFirst + Math.max(0, start - beforeFirst);
      newEnd = newBeforeLast + Math.max(0, end - beforeLast);
      if (outdent) newStart = Math.max(newBeforeFirst, newStart - 2);
      newEnd = Math.min(newText.length, newEnd + (outdent ? -2 : 2));
    }
    editable.textContent = newText;
    const restored = rangeFromTextOffsets(editable, Math.max(0, Math.min(newStart, newText.length)), Math.max(0, Math.min(newEnd, newText.length)));
    selectRange(restored);
  }

  function rawOffsetFor(editable: HTMLElement, container: Node, offset: number): number {
    try {
      const range = document.createRange();
      range.selectNodeContents(editable);
      range.setEnd(container, offset);
      return stripZeroWidth(range.toString()).length;
    } catch {
      return 0;
    }
  }

  function lineIndexAtOffset(lineStarts: number[], offset: number): number {
    let index = 0;
    for (let at = 0; at < lineStarts.length; at += 1) {
      if (lineStarts[at] <= offset) index = at;
      else break;
    }
    return index;
  }

  function handleCodePaste(event: ReactClipboardEvent<HTMLElement>, blockId: string): void {
    const editable = event.currentTarget;
    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    event.preventDefault();
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    const caret = document.createRange();
    caret.setStart(node, node.length);
    caret.collapse(true);
    selectRange(caret);
    scheduleEditorCaretReveal();
    syncCodeFromEditable(blockId, editable);
  }

  function handleCodeScroll(event: ReactUIEvent<HTMLElement>): void {
    const input = event.currentTarget;
    const overlay = input.closest(".block-code-stage")?.querySelector<HTMLElement>(".block-code-highlight");
    if (overlay) overlay.style.transform = `translateX(${-Math.max(0, input.scrollLeft || 0)}px)`;
  }

  function handleCodeCollapse(blockId: string): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "code") return;
    const next = base.blocks.map((block, at) => (at === index ? { ...current, collapsed: !current.collapsed } : block));
    commitBlocks(base, next, { blockId, position: "end" });
  }

  function handleCodeCopy(blockId: string): void {
    const block = codeBlockById(blockId);
    if (!block) return;
    void writeClipboard(block.text).then((ok) =>
      onToast(ok ? t("已复制代码") : t("复制失败：无法访问剪贴板")),
    );
  }

  function computeMenuPositionForTrigger(trigger: HTMLElement, width: number, height: number): PopupPosition {
    return placePopup(rectAnchor(trigger.getBoundingClientRect()), width, height);
  }

  function tableBlockById(blockId: string): TableBlockModel | null {
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    return block?.type === "table" ? block : null;
  }

  function openTableSizePicker(trigger: HTMLElement, { nested = false }: { nested?: boolean } = {}): void {
    if (mode !== "edit") return;
    if (tableSizePicker) setTableSizePicker(null);
    if (!nested) closeAllMenus();
    // A nested picker is a second-level submenu of #toolbarMoreMenu: leave the
    // parent menu open and let the picker measure itself against that menu.
    const position = nested ? { left: 0, top: 0 } : computeMenuPositionForTrigger(trigger, 190, 232);
    setTableSizePicker({ position, trigger, nested });
  }

  function toggleTableSizePicker(trigger: HTMLElement, { nested = false }: { nested?: boolean } = {}): void {
    if (tableSizePicker && tableSizePicker.nested === nested) {
      closeTableSizePicker({ restoreFocus: true });
      return;
    }
    openTableSizePicker(trigger, { nested });
  }

  function closeTableSizePicker({ restoreFocus = false }: { restoreFocus?: boolean } = {}): void {
    const trigger = tableSizePicker?.trigger;
    setTableSizePicker(null);
    if (restoreFocus && trigger?.isConnected) {
      window.setTimeout(() => trigger.focus({ preventScroll: true }), 0);
    }
  }

  function insertTableWithSize(rows: number, cols: number): void {
    if (mode !== "edit") return;
    const base = prepareStructural();
    let index = activeBlockId ? base.blocks.findIndex((block) => block.id === activeBlockId) : -1;
    if (index < 0 && base.blocks.length === 1 && isBlankInsertionTarget(base.blocks[0])) index = 0;
    const replaceBlank = index >= 0 && isBlankInsertionTarget(base.blocks[index]);
    const id = replaceBlank ? base.blocks[index].id : nextBlockId("table");
    const inserted = tableBlockModel(id, emptyTableRows(rows, cols));
    const next = [...base.blocks];
    if (replaceBlank) next.splice(index, 1, inserted);
    else next.splice(index + 1, 0, inserted);
    closeToolbarPopovers();
    closeSlashMenu();
    closeWikiMenu();
    setContext(null);
    setCodeOptions(null);
    activeTableCellRef.current = { blockId: id, row: 0, col: 0 };
    commitBlocks(base, next, { blockId: id, cell: { row: 0, col: 0 }, position: "start" });
    onToast(t("已插入 {rows} 行 × {cols} 列表格", { rows, cols }));
  }

  function openTableOptions(blockId: string, trigger: HTMLElement): void {
    if (mode !== "edit") return;
    if (codeOptions?.kind === "table" && codeOptions.blockId === blockId) {
      setCodeOptions(null);
      return;
    }
    const block = tableBlockById(blockId);
    if (!block) return;
    closeToolbarPopovers();
    closeSlashMenu();
    closeWikiMenu();
    setContext(null);
    const position = computeMenuPositionForTrigger(trigger, 228, 300);
    setCodeOptions({ kind: "table", blockId, trigger, position });
  }

  function updateTableStyle(
    blockId: string,
    patch: Partial<Pick<TableBlockModel, "fit" | "headerRow" | "headerCol" | "scheme">>,
    { restoreCell = false }: { restoreCell?: boolean } = {},
  ): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "table") return;
    const next = base.blocks.map((block, at) => (at === index ? { ...current, ...patch } : block));
    if (!restoreCell) {
      commitBlocks(base, next);
      return;
    }
    const columns = Math.max(1, ...current.rows.map((row) => row.length));
    const remembered = activeTableCellRef.current;
    const cell =
      remembered?.blockId === blockId
        ? { row: Math.min(remembered.row, current.rows.length - 1), col: Math.min(remembered.col, columns - 1) }
        : { row: 0, col: 0 };
    commitBlocks(base, next, { blockId, cell, position: "end" });
  }

  function handleTableFit(blockId: string): void {
    const block = tableBlockById(blockId);
    if (!block) return;
    updateTableStyle(blockId, { fit: block.fit !== true }, { restoreCell: true });
  }

  function handleTableQuickInsert(blockId: string, operation: "row-below" | "col-right"): void {
    const block = tableBlockById(blockId);
    if (!block) return;
    const columns = Math.max(1, ...block.rows.map((row) => row.length));
    const remembered = activeTableCellRef.current;
    const cell =
      remembered?.blockId === blockId
        ? { row: Math.min(Math.max(remembered.row, 0), block.rows.length - 1), col: Math.min(Math.max(remembered.col, 0), columns - 1) }
        : { row: Math.max(0, block.rows.length - 1), col: columns - 1 };
    applyTableAction(blockId, operation, cell);
  }

  function openCodeOptions(kind: "language" | "more", blockId: string, trigger: HTMLElement): void {
    if (mode !== "edit") return;
    if (codeOptions && codeOptions.kind === kind && codeOptions.blockId === blockId) {
      setCodeOptions(null);
      return;
    }
    const block = codeBlockById(blockId);
    if (!block) return;
    closeToolbarPopovers();
    closeSlashMenu();
    closeWikiMenu();
    setContext(null);
    const position = computeMenuPositionForTrigger(trigger, 220, kind === "language" ? 340 : 100);
    setCodeOptions({ kind, blockId, trigger, position });
  }

  function updateCodeOption(patch: {
    language?: CodeLanguage | string;
    wrap?: boolean;
    lineNumbers?: boolean;
    autoIndent?: boolean;
    showTitle?: boolean;
    fontSize?: CodeFontSize;
  }): void {
    const state = codeOptions;
    if (!state) return;
    const block = codeBlockById(state.blockId);
    if (!block) return;
    if (patch.language !== undefined) {
      const base = prepareStructural();
      const index = base.blocks.findIndex((entry) => entry.id === state.blockId);
      if (index < 0) return;
      const current = base.blocks[index];
      if (current.type !== "code") return;
      const next = base.blocks.map((entry, at) =>
        at === index ? { ...current, language: patch.language, html: codeSearchHtml(current.text) } : entry,
      );
      setCodeOptions(null);
      commitBlocks(base, next, { blockId: state.blockId, position: "end" });
      onToast(t("代码语言已切换为 {language}", { language: codeLanguageLabel(patch.language) }));
      return;
    }
    onUpdateCode(state.blockId, patch);
    recordEdit();
  }

  function toggleCodeFeature(key: "wrap" | "lineNumbers" | "autoIndent" | "showTitle"): void {
    const state = codeOptions;
    if (!state || state.kind === "table") return;
    const block = codeBlockById(state.blockId);
    if (!block) return;
    const patch =
      key === "wrap"
        ? { wrap: block.wrap !== true }
        : key === "lineNumbers"
          ? { lineNumbers: block.lineNumbers === false }
          : key === "autoIndent"
            ? { autoIndent: block.autoIndent === false }
            : { showTitle: block.showTitle === false };
    onUpdateCode(state.blockId, patch);
    recordEdit();
  }

  function pickCodeFontSize(size: CodeFontSize): void {
    const state = codeOptions;
    if (!state || state.kind === "table") return;
    onUpdateCode(state.blockId, { fontSize: size });
    recordEdit();
    setCodeOptions(null);
  }

  /* ───────────────────────── Table interactions ───────────────────────── */

  function addTableRow(blockId: string, focusCol = 0): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "table") return;
    const columns = Math.max(1, ...current.rows.map((row) => row.length));
    const rows = [...current.rows, Array.from({ length: columns }, () => "")];
    const updated = tableBlockModel(current.id, rows, current);
    activeTableCellRef.current = { blockId, row: rows.length - 1, col: Math.min(focusCol, columns - 1) };
    const next = base.blocks.map((block, at) => (at === index ? updated : block));
    commitBlocks(base, next, { blockId, cell: { row: rows.length - 1, col: Math.min(focusCol, columns - 1) }, position: "end" });
  }

  function exitTable(blockId: string): void {
    const base = collectSnapshot();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const following = base.blocks.slice(index + 1).find((block) => block.type !== "hr");
    if (following) {
      const target = focusTargetForBlock(following, "start");
      if (target) {
        pendingFocusRef.current = null;
        focusTargetFor(target);
        setActiveBlockId(following.id);
        return;
      }
    }
    insertBelow("p", blockId);
  }

  function handleCellKeyDown(event: ReactKeyboardEvent<HTMLElement>, blockId: string, row: number, col: number): void {
    if (isComposingKeyboardEvent(event)) return;
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!block || block.type !== "table") return;
    const columns = Math.max(1, ...block.rows.map((line) => line.length));
    if (event.key === "Escape" || ((event.ctrlKey || event.metaKey) && event.key === "Enter")) {
      event.preventDefault();
      event.stopPropagation();
      closeAllMenus();
      exitTable(blockId);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey || event.altKey) return;
      if (row + 1 < block.rows.length) {
        setActiveBlockId(blockId);
        window.setTimeout(() => focusCellNow(blockId, row + 1, col), 0);
      } else {
        addTableRow(blockId, col);
      }
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      const total = block.rows.length * columns;
      const currentIndex = row * columns + col;
      const targetIndex = currentIndex + (event.shiftKey ? -1 : 1);
      if (targetIndex < 0) {
        focusCellNow(blockId, 0, 0);
        return;
      }
      if (targetIndex >= total) {
        addTableRow(blockId, 0);
        return;
      }
      const targetRow = Math.floor(targetIndex / columns);
      const targetCol = targetIndex % columns;
      setActiveBlockId(blockId);
      window.setTimeout(() => focusCellNow(blockId, targetRow, targetCol), 0);
    }
  }

  function applyTableAction(blockId: string, operation: TableOperation, cell: TableCellPosition): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    if (current.type !== "table") return;
    const updated = applyTableOperation(current, operation, cell);
    if (!updated || updated === current) return;
    const columns = Math.max(1, ...updated.rows.map((line) => line.length));
    let focusRow = cell.row;
    let focusCol = cell.col;
    if (operation === "row-above") focusRow = cell.row;
    else if (operation === "row-below") focusRow = cell.row + 1;
    else if (operation === "delete-row") focusRow = Math.min(cell.row, updated.rows.length - 1);
    else if (operation === "col-left") focusCol = cell.col;
    else if (operation === "col-right") focusCol = cell.col + 1;
    else if (operation === "delete-col") focusCol = Math.min(cell.col, columns - 1);
    focusRow = Math.max(0, Math.min(focusRow, updated.rows.length - 1));
    focusCol = Math.max(0, Math.min(focusCol, columns - 1));
    activeTableCellRef.current = { blockId, row: focusRow, col: focusCol };
    const next = base.blocks.map((block, at) => (at === index ? updated : block));
    commitBlocks(base, next, { blockId, cell: { row: focusRow, col: focusCol }, position: "end" });
  }

  function openContextMenu(blockId: string, anchor: PopupAnchor, gap: number, cell?: TableCellPosition): void {
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!block || mode !== "edit") return;
    closeToolbarPopovers();
    closeSlashMenu();
    closeWikiMenu();
    setCodeOptions(null);
    setActiveBlockId(blockId);
    setContext({
      kind: block.type === "table" && cell ? "table" : block.type === "hr" ? "hr" : "block",
      blockId,
      // Estimate only for first paint; EditorContextMenu settles against its real height.
      position: placePopup(anchor, 236, 206, { gap }),
      cell,
    });
  }

  function handleBlocksContextMenu(event: ReactMouseEvent<HTMLElement>): void {
    if (mode !== "edit") return;
    const target = event.target as Element | null;
    const unit = target?.closest<HTMLElement>(".block-unit");
    if (!unit?.dataset.blockId) return;
    event.preventDefault();
    const block = noteRef.current.blocks.find((entry) => entry.id === unit.dataset.blockId);
    if (!block) return;
    let cell: TableCellPosition | undefined;
    if (block.type === "table") {
      const cellElement = target?.closest<HTMLElement>("th, td");
      if (cellElement) {
        const tr = cellElement.closest("tr");
        const table = cellElement.closest("table");
        if (tr && table) {
          cell = {
            row: Array.from(table.rows).indexOf(tr as HTMLTableRowElement),
            col: (cellElement as HTMLTableCellElement).cellIndex,
          };
        }
      }
    }
    openContextMenu(block.id, pointAnchor(event.clientX, event.clientY), 0, cell);
  }

  function handleContextAction(action: ContextAction, state: ContextMenuState): void {
    setContext(null);
    if (action.startsWith("convert:")) {
      applyTransform(action.slice("convert:".length) as BlockTransform, false, state.blockId);
      return;
    }
    if (action.startsWith("add:")) {
      insertBelow(action.slice("add:".length) as BlockTransform, state.blockId);
      return;
    }
    if (action === "copy" || action === "cut") {
      if (state.kind === "table") {
        const block = noteRef.current.blocks.find((entry) => entry.id === state.blockId);
        if (block) void copyTableMarkdown(block);
        return;
      }
      void copyOrCutBlock(state.blockId, action === "cut");
      return;
    }
    if (action === "delete") {
      requestDeleteBlock(state.blockId);
      return;
    }
    if (action.startsWith("table:")) {
      if (state.cell) applyTableAction(state.blockId, action.slice("table:".length) as TableOperation, state.cell);
      return;
    }
    if (action === "hr:add-paragraph") {
      insertBelow("p", state.blockId);
      return;
    }
    if (action === "hr:delete") {
      requestDeleteBlock(state.blockId, t("删除这条分割线？"));
      return;
    }
  }

  async function copyTableMarkdown(block: Block): Promise<void> {
    const markdown = blocksToMarkdownSafe([block]);
    const ok = await writeClipboard(markdown);
    onToast(ok ? t("已复制表格 Markdown") : t("复制失败：无法访问剪贴板"));
  }

  /* ───────────────────────── Block handle: click menu + drag reorder ───────────────────────── */

  function moveDraggedBlock(blockId: string, slot: number): void {
    const base = prepareStructural();
    const from = base.blocks.findIndex((block) => block.id === blockId);
    if (from < 0) return;
    let insertAt = slot > from ? slot - 1 : slot;
    insertAt = Math.max(0, Math.min(insertAt, base.blocks.length - 1));
    if (insertAt === from) return;
    const next = base.blocks.slice();
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(insertAt, 0, moved);
    commitBlocks(base, next, { blockId, position: "end" });
    onToast(t("已移动内容块"));
  }

  function beginHandlePointerDown(event: ReactPointerEvent<HTMLButtonElement>, blockId: string): void {
    if (mode !== "edit" || event.button !== 0) return;
    const state = {
      blockId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      slot: null as number | null,
    };
    dragStateRef.current = state;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("is-reordering-block");
      unitFor(blockId)?.classList.remove("is-dragging-block");
      dragStateRef.current = null;
      setDragging(null);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== moveEvent.pointerId) return;
      if (!drag.active) {
        if (Math.hypot(moveEvent.clientX - drag.startX, moveEvent.clientY - drag.startY) < 5) return;
        drag.active = true;
        document.body.classList.add("is-reordering-block");
        unitFor(blockId)?.classList.add("is-dragging-block");
        closeToolbarPopovers();
        closeSlashMenu();
        closeWikiMenu();
        setContext(null);
      }
      const root = document.getElementById("blocks");
      const units = Array.from(root?.querySelectorAll<HTMLElement>(".block-unit") ?? []);
      if (!units.length) return;
      const scroller = scrollerRef.current;
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        if (moveEvent.clientY < rect.top + 56) scroller.scrollTop -= 16;
        else if (moveEvent.clientY > rect.bottom - 56) scroller.scrollTop += 16;
      }
      let slot = units.length;
      for (let at = 0; at < units.length; at += 1) {
        const rect = units[at].getBoundingClientRect();
        if (moveEvent.clientY < rect.top + rect.height / 2) {
          slot = at;
          break;
        }
      }
      drag.slot = slot;
      const first = units[0].getBoundingClientRect();
      const last = units[units.length - 1].getBoundingClientRect();
      let lineTop: number;
      if (slot < units.length) {
        lineTop = units[slot].getBoundingClientRect().top - 4;
      } else {
        lineTop = last.bottom + 3;
      }
      setDragging({
        blockId,
        left: Math.round(first.left),
        top: Math.round(Math.max(4, lineTop)),
        width: Math.round(Math.max(40, last.right - first.left)),
      });
    };

    const onUp = (upEvent: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== upEvent.pointerId) return;
      const wasActive = drag.active;
      const slot = drag.slot;
      cleanup();
      if (wasActive) {
        dragSuppressClickRef.current = performance.now() + 360;
        if (slot !== null) moveDraggedBlock(blockId, slot);
      }
    };

    const onCancel = () => {
      cleanup();
      dragSuppressClickRef.current = performance.now() + 360;
    };

    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      dragSuppressClickRef.current = performance.now() + 360;
      cleanup();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    document.addEventListener("keydown", onKey, true);
  }

  function handleBlockHandleClick(event: ReactMouseEvent<HTMLButtonElement>, blockId: string): void {
    if (performance.now() < dragSuppressClickRef.current) {
      event.stopPropagation();
      return;
    }
    event.stopPropagation();
    if (blockMenuOpen || context) {
      closeToolbarPopovers();
      setContext(null);
      return;
    }
    openContextMenu(blockId, rectAnchor(event.currentTarget.getBoundingClientRect()), 4);
  }

  /* ───────────────────────── Global keyboard + outside click + selection ───────────────────────── */

  function handlePaperKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.defaultPrevented) return;
    if (mode !== "edit") return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === "z") {
      event.preventDefault();
      applyHistory(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (key === "y") {
      event.preventDefault();
      applyHistory("redo");
      return;
    }
    if (event.altKey) return;
    if (key === "b") {
      event.preventDefault();
      runInline("bold");
      return;
    }
    if (key === "i") {
      event.preventDefault();
      runInline("italic");
      return;
    }
    if (key === "x" && event.shiftKey) {
      event.preventDefault();
      runInline("strike");
      return;
    }
    if (event.key === "`" || event.code === "Backquote") {
      event.preventDefault();
      runInline("code");
      return;
    }
    if (event.shiftKey && (event.code === "Digit7" || event.key === "&")) {
      event.preventDefault();
      if (mode === "edit" && activeBlock) applyTransform("ol", true, activeBlock.id);
      return;
    }
    if (event.shiftKey && (event.code === "Digit8" || event.key === "*")) {
      event.preventDefault();
      if (mode === "edit" && activeBlock) applyTransform("ul", true, activeBlock.id);
      return;
    }
  }

  useEffect(() => {
    if (mode !== "edit") {
      dragPointerRef.current = null;
      dragSelectionRef.current = null;
      setDragRects([]);
      setCustomSelection(false);
      return;
    }
    const onPointerMove = (event: PointerEvent) => {
      const drag = dragPointerRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if ((event.buttons & 1) === 0) {
        dragPointerRef.current = null;
        return;
      }
      if (!drag.cross && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
      const root = blocksRef.current;
      if (!root) return;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      let target = hit instanceof Element ? hit.closest<HTMLElement>('#blocks [contenteditable="true"]') : null;
      let endRange: Range | null = null;
      if (target && (target.closest("table") || !root.contains(target))) target = null;
      if (target) {
        endRange = caretRangeAtPoint(event.clientX, event.clientY);
        if (endRange && !target.contains(endRange.startContainer)) endRange = null;
      }
      if (!target || !endRange) {
        const nearest = nearestEditableAtPoint(event.clientX, event.clientY, root);
        if (!nearest) return;
        target = nearest.editable;
        endRange = document.createRange();
        if (nearest.y < nearest.rect.top) {
          endRange.setStart(target, 0);
          endRange.collapse(true);
        } else if (nearest.y > nearest.rect.bottom) {
          endRange.selectNodeContents(target);
          endRange.collapse(false);
        } else {
          endRange.selectNodeContents(target);
          endRange.collapse(nearest.y > nearest.rect.top + nearest.rect.height / 2);
        }
      }
      if (target === drag.startEditable) {
        if (drag.cross) {
          drag.cross = false;
          drag.range = null;
          clearDragSelectionState();
        }
        return;
      }
      const startPoint = document.createRange();
      startPoint.setStart(drag.startNode, drag.startOffset);
      startPoint.collapse(true);
      const endPoint = document.createRange();
      endPoint.setStart(endRange.startContainer, endRange.startOffset);
      endPoint.collapse(true);
      let from = startPoint;
      let to = endPoint;
      if (from.compareBoundaryPoints(Range.START_TO_START, to) > 0) {
        from = endPoint;
        to = startPoint;
      }
      const selectionRange = document.createRange();
      selectionRange.setStart(from.startContainer, from.startOffset);
      selectionRange.setEnd(to.startContainer, to.startOffset);
      if (selectionRange.collapsed || !selectionSpansEditables(selectionRange, root)) {
        if (drag.cross) {
          drag.cross = false;
          drag.range = null;
          clearDragSelectionState();
        }
        return;
      }
      drag.cross = true;
      drag.range = selectionRange.cloneRange();
      markCustomSelection(selectionRange);
      event.preventDefault();
    };
    const onPointerUp = (event: PointerEvent) => {
      const drag = dragPointerRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragPointerRef.current = null;
      if (!drag.cross || !drag.range) return;
      const range = drag.range.cloneRange();
      dragSelectionRef.current = range.cloneRange();
      try {
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      } catch {
        // The painted overlay and model-level actions still work if selection is unavailable.
      }
      setCustomSelection(true);
      paintDragSelection(range);
      event.preventDefault();
    };
    const onPointerCancel = () => {
      dragPointerRef.current = null;
      clearDragSelectionState();
    };
    const onDocumentPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".popover")) return;
      if (dragSelectionRef.current) clearDragSelectionState();
    };
    const onScrollOrResize = () => {
      if (dragSelectionRef.current) scheduleDragSelectionRepaint();
    };
    const onSelectionChange = () => {
      if (dragPointerRef.current) return;
      const saved = dragSelectionRef.current;
      if (!saved) return;
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount) return;
      const current = selection.getRangeAt(0);
      if (
        current.startContainer !== saved.startContainer ||
        current.startOffset !== saved.startOffset ||
        current.endContainer !== saved.endContainer ||
        current.endOffset !== saved.endOffset
      ) {
        clearDragSelectionState();
      }
    };
    const onCopyOrCut = (event: ClipboardEvent) => {
      const root = blocksRef.current;
      if (!root) return;
      const saved = dragSelectionRef.current;
      let range: Range | null =
        saved && !saved.collapsed && saved.startContainer.isConnected && saved.endContainer.isConnected
          ? saved.cloneRange()
          : null;
      if (!range) {
        const selection = window.getSelection();
        const native = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        if (!native || native.collapsed) return;
        range = native.cloneRange();
      }
      if (!selectionSpansEditables(range, root)) return;
      const text = rangeClipboardText(root, range);
      const html = htmlFromRange(range);
      event.clipboardData?.setData("text/plain", text);
      event.clipboardData?.setData("text/html", html);
      event.preventDefault();
      if (event.type === "cut") deleteBlocksSelection(range);
    };
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp, { passive: false });
    window.addEventListener("pointercancel", onPointerCancel);
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("copy", onCopyOrCut);
    document.addEventListener("cut", onCopyOrCut);
    document.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      document.removeEventListener("pointerdown", onDocumentPointerDown, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("copy", onCopyOrCut);
      document.removeEventListener("cut", onCopyOrCut);
      document.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
      if (dragRepaintFrameRef.current !== null) {
        window.cancelAnimationFrame(dragRepaintFrameRef.current);
        dragRepaintFrameRef.current = null;
      }
    };
  }, [mode]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (dragSelectionRef.current) {
        event.preventDefault();
        clearDragSelectionState();
        return;
      }
      if (editSecretRef.current) {
        event.preventDefault();
        if (!secretEditBusyRef.current) closeEditSecretForm(true);
        return;
      }
      if (secretInsertRangeRef.current) {
        event.preventDefault();
        if (!secretInsertBusyRef.current) closeSecretInsertPopover(true);
        return;
      }
      if (editLink) {
        event.preventDefault();
        closeEditLinkForm(true);
        return;
      }
      if (selectionMenu) setSelectionMenu(null);
      if (linkInsertRef.current) closeLinkPopover(false);
      if (codeOptions) {
        const trigger = codeOptions.trigger;
        setCodeOptions(null);
        if (trigger?.isConnected) window.setTimeout(() => trigger.focus({ preventScroll: true }), 0);
      }
      if (tableSizePicker) {
        event.preventDefault();
        closeTableSizePicker({ restoreFocus: true });
        // A nested picker closes on the first Escape; its parent menu stays open.
        return;
      }
      if (context) setContext(null);
      if (overflowOpen) {
        setOverflowOpen(false);
        const overflowBtn = document.getElementById("toolbarOverflowBtn");
        if (overflowBtn instanceof HTMLElement) {
          window.setTimeout(() => overflowBtn.focus({ preventScroll: true }), 0);
        }
      }
      if (moreOpen) setMoreOpen(false);
      if (blockMenuOpen) {
        setBlockMenuOpen(false);
        closeBlockHeadingSubmenuNow();
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  });

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (blockMenuOpen && !target.closest(".editor-block-group")) {
        closeBlockHeadingSubmenuNow();
        setBlockMenuOpen(false);
      }
      if (overflowOpen && !target.closest(".editor-overflow-btn") && !target.closest("#toolbarMoreMenu")) {
        setOverflowOpen(false);
      }
      if (moreOpen && !target.closest("#moreBtn") && !target.closest("#moreMenu")) setMoreOpen(false);
      if (editLinkRef.current && !target.closest("[data-link-edit-scope]")) closeEditLinkForm(false);
      if (
        linkInsertRef.current &&
        !target.closest("[data-link-edit-scope]") &&
        !target.closest("[data-link-insert-trigger]")
      ) {
        closeLinkPopover(false);
      }
      if (
        secretInsertRangeRef.current &&
        !secretInsertBusyRef.current &&
        !target.closest("[data-secret-insert-scope]") &&
        !target.closest(".editor-secret-trigger")
      ) {
        closeSecretInsertPopover(false);
      }
      if (
        editSecretRef.current &&
        !secretEditBusyRef.current &&
        !target.closest("[data-secret-edit-scope]")
      ) {
        closeEditSecretForm(false);
      }
      if (
        secretReadRef.current &&
        !target.closest("#secretReadPopover") &&
        !target.closest(`.${SECRET_FIELD_CLASS}`)
      ) {
        hideSecretReadPreview();
      }
      if (
        codeOptions &&
        !target.closest("#codeOptionsMenu") &&
        !target.closest("#tableOptionsMenu") &&
        !target.closest("[data-code-lang], [data-code-more], [data-table-more]")
      ) {
        setCodeOptions(null);
      }
      const pickerTrigger = tableSizePicker?.trigger;
      if (
        tableSizePicker &&
        !target.closest("#tableSizePicker") &&
        !(pickerTrigger && pickerTrigger.contains(target))
      ) {
        setTableSizePicker(null);
      }
      if (context && !target.closest("#editorContextMenu") && !target.closest(".editor-context-submenu")) {
        setContext(null);
      }
      if (slashRef.current && !target.closest("#slashMenu")) closeSlashMenu();
      if (wikiRef.current && !target.closest("#wikiLinkMenu")) closeWikiMenu();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  });

  useEffect(() => {
    const root = blocksRef.current;
    if (!root) return;
    const onBeforeInput = (event: Event) => {
      const inputEvent = event as InputEvent;
      handleTrailingInlineBeforeInput(inputEvent);
      handleSecretLabelBeforeInput(inputEvent);
    };
    const onCompositionStart = (event: CompositionEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !target.closest('[contenteditable="true"]')) return;
      // Flush earlier typing before the composition baseline, so the history
      // timer cannot commit a pinyin preedit snapshot while composition runs.
      flushPendingGroup();
      compositionActiveRef.current = true;
      escapeTrailingInlineForComposition();
    };
    const onCompositionEnd = (event: CompositionEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const wasComposing = compositionActiveRef.current;
      compositionActiveRef.current = false;
      const anchor = compositionCaretAnchorRef.current;
      compositionCaretAnchorRef.current = null;
      if (!target || !root.contains(target)) return;
      if (anchor) cleanupCompositionCaretAnchor(anchor);
      const editable = target.closest<HTMLElement>('[contenteditable="true"]');
      if (editable && root.contains(editable)) {
        canonicalizeInlineEditingDom(editable);
        enforceSecretLabelLimits(editable);
      }
      if (wasComposing && !sameSnapshot(historyRef.current.settled, collectSnapshot())) recordEdit();
    };
    root.addEventListener("beforeinput", onBeforeInput, true);
    root.addEventListener("compositionstart", onCompositionStart, true);
    root.addEventListener("compositionend", onCompositionEnd, true);
    return () => {
      root.removeEventListener("beforeinput", onBeforeInput, true);
      root.removeEventListener("compositionstart", onCompositionStart, true);
      root.removeEventListener("compositionend", onCompositionEnd, true);
    };
    // DOM listener only uses refs/stable helpers; the handler closes over refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const revealForEvent = (event: Event) => {
      if (!(event.target instanceof Node) || !scroller.contains(event.target)) return;
      scheduleEditorCaretReveal();
    };
    const revealForNavigation = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const key = event.key;
      if (
        key === "ArrowUp" ||
        key === "ArrowDown" ||
        key === "ArrowLeft" ||
        key === "ArrowRight" ||
        key === "Home" ||
        key === "End" ||
        key === "PageUp" ||
        key === "PageDown" ||
        key === "Backspace" ||
        key === "Delete" ||
        key === "Enter"
      ) {
        scheduleEditorCaretReveal();
      }
    };
    scroller.addEventListener("input", revealForEvent, true);
    scroller.addEventListener("compositionend", revealForEvent, true);
    scroller.addEventListener("keyup", revealForNavigation, true);
    return () => {
      scroller.removeEventListener("input", revealForEvent, true);
      scroller.removeEventListener("compositionend", revealForEvent, true);
      scroller.removeEventListener("keyup", revealForNavigation, true);
      caretRevealToken += 1;
      if (caretRevealFrame) window.cancelAnimationFrame(caretRevealFrame);
      caretRevealFrame = 0;
    };
  }, []);

  const placeOverflowMenu = (button: HTMLElement, sync = false) => {
    const rect = button.getBoundingClientRect();
    const next = overflowMenuPlacement(
      { right: rect.right, bottom: rect.bottom },
      { width: window.innerWidth, height: window.innerHeight },
    );
    const update = () =>
      setOverflowPosition((previous) =>
        previous.left === next.left &&
        previous.top === next.top &&
        previous.maxHeight === next.maxHeight
          ? previous
          : next,
      );
    if (sync) flushSync(update);
    else update();
  };

  const repositionOverflowMenu = (sync = false) => {
    if (mode !== "edit" || !overflowOpen || overflowCount === 0) return;
    const button = overflowBtnRef.current;
    if (button) placeOverflowMenu(button, sync);
  };
  repositionOverflowMenuRef.current = repositionOverflowMenu;

  const recomputeToolbarOverflow = useCallback((sync = false) => {
    if (mode !== "edit") return;
    const toolbar = toolbarRef.current;
    const blockPicker = blockPickerRef.current;
    if (!toolbar || !blockPicker) return;
    const availableWidth = toolbar.clientWidth;
    const pickerIds: ReadonlyArray<readonly [string, string]> = [
      ["textStyle", "textStyle"],
      ["textColor", "textColor"],
      ["bgColor", "bgColor"],
      ["ol", "listStyle"],
      ["indent", "indent"],
      ["lineHeight", "lineHeight"],
    ];
    for (const [id, widthKey] of pickerIds) {
      // The overflow menu lives inside #editorToolbar and renders full-row
      // clones of these buttons while open. Only the main toolbar control has
      // the compact width we need; measuring a menu row would poison the cache
      // and keep already-fitted controls stuck in overflow.
      const trigger = Array.from(toolbar.querySelectorAll<HTMLElement>(`[data-tool-id="${id}"]`)).find(
        (element) => !element.closest("#toolbarMoreMenu"),
      );
      const measured = trigger?.getBoundingClientRect().width ?? 0;
      if (measured > 0) toolbarPickerWidthsRef.current[widthKey] = measured;
    }
    const widths = {
      blockPicker: blockPicker.getBoundingClientRect().width,
      textStyle: toolbarPickerWidthsRef.current.textStyle,
      textColor: toolbarPickerWidthsRef.current.textColor,
      bgColor: toolbarPickerWidthsRef.current.bgColor,
      listStyle: toolbarPickerWidthsRef.current.listStyle,
      indent: toolbarPickerWidthsRef.current.indent,
      lineHeight: toolbarPickerWidthsRef.current.lineHeight,
    };
    if (availableWidth <= 0 || widths.blockPicker <= 0) return;
    // Read the actual control metrics from the rendered toolbar instead of
    // estimating at 28px. Icon buttons are var(--control-height) (32px at
    // medium), so the old estimate let the overflow trigger drift under the
    // trailing edit/read switch. Picker widths are measured from the DOM, and
    // the remaining values follow the same computed CSS the browser uses.
    const toolbarStyle = window.getComputedStyle(toolbar);
    const group = toolbar.querySelector<HTMLElement>(".editor-tool-group");
    const separator = toolbar.querySelector<HTMLElement>(".editor-tool-sep");
    const separatorStyle = separator ? window.getComputedStyle(separator) : null;
    const groupStyle = group ? window.getComputedStyle(group) : null;
    const overflowButton = overflowBtnRef.current;
    const overflowStyle = overflowButton ? window.getComputedStyle(overflowButton) : null;
    const toolWidth =
      parseFloat(toolbarStyle.getPropertyValue("--control-height")) ||
      DEFAULT_TOOLBAR_METRICS.toolWidth;
    const metrics = {
      toolWidth,
      groupGap:
        parseFloat(groupStyle?.columnGap ?? "") || DEFAULT_TOOLBAR_METRICS.groupGap,
      separatorWidth: separatorStyle
        ? (parseFloat(separatorStyle.width) || 0) +
          (parseFloat(separatorStyle.marginLeft) || 0) +
          (parseFloat(separatorStyle.marginRight) || 0)
        : DEFAULT_TOOLBAR_METRICS.separatorWidth,
      paddingX:
        (parseFloat(toolbarStyle.paddingLeft) || 0) +
        (parseFloat(toolbarStyle.paddingRight) || 0),
      overflowTriggerWidth:
        (overflowButton ? overflowButton.getBoundingClientRect().width : 0) ||
        toolWidth,
      overflowTriggerMargin: overflowStyle?.marginLeft
        ? parseFloat(overflowStyle.marginLeft) || 0
        : DEFAULT_TOOLBAR_METRICS.overflowTriggerMargin,
    };
    const next = chooseToolbarOverflow(availableWidth, widths, metrics).overflowCount;
    const update = () => setOverflowCount((previous) => (previous === next ? previous : next));
    // The workspace grid animates its rail widths, so the toolbar can shrink
    // between React renders. A ResizeObserver must flush the new overflow
    // synchronously before the browser paints that intermediate frame.
    if (sync) {
      flushSync(update);
      repositionOverflowMenuRef.current(true);
    } else {
      update();
    }
  }, [mode]);

  // Re-evaluate after every render before paint: block labels, action widths
  // and the rail-driven paper width can all change the trailing overflow.
  useLayoutEffect(() => {
    if (mode !== "edit") {
      setOverflowCount(0);
      setOverflowOpen(false);
      return;
    }
    recomputeToolbarOverflow();
  });

  // The trigger moves when a rail is dragged or its width is changed with the
  // keyboard. Keep the open menu right-aligned below it and inside the
  // viewport on every render, not only when the window itself resizes.
  useLayoutEffect(() => {
    repositionOverflowMenuRef.current();
  });

  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || typeof ResizeObserver !== "function") return;
    let cancelled = false;
    const syncOverflow = () => recomputeToolbarOverflow(true);
    const observer = new ResizeObserver(syncOverflow);
    observer.observe(toolbar);
    window.addEventListener("resize", syncOverflow);
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) recomputeToolbarOverflow();
      });
    }
    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("resize", syncOverflow);
    };
  }, [recomputeToolbarOverflow]);

  // The nested table picker is a child of the overflow menu; unmount it with
  // its parent whenever the menu closes through any path (item, Esc, outside).
  useEffect(() => {
    if (tableSizePicker?.nested && (!overflowOpen || overflowCount < 2)) {
      setTableSizePicker(null);
    }
  }, [overflowOpen, overflowCount, tableSizePicker]);

  useEffect(() => {
    if (overflowOpen && overflowCount === 0) setOverflowOpen(false);
  }, [overflowCount, overflowOpen]);

  useEffect(() => {
    const hideForScroll = () => {
      setSelectionMenu(null);
      setTableSizePicker(null);
      closeLinkPopover(false);
      closeEditLinkForm(false);
      hideLinkHoverBar();
      closeSecretInsertPopover(false);
      closeEditSecretForm(false);
      hideSecretHoverBar();
      hideSecretReadPreview();
    };
    const scroller = scrollerRef.current;
    // Capture scrolling inside blocks as well as the editor scroller itself:
    // scroll events do not bubble from nested table/code scrollers. Portaled
    // popovers and their own scroll areas live outside the scroller subtree.
    const handleScroll = (event: Event) => {
      const target = event.target;
      if (!scroller || !(target instanceof Node) || !scroller.contains(target)) return;
      hideForScroll();
    };
    if (scroller) document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    const onResize = () => {
      setSelectionMenu(null);
      setContext(null);
      setCodeOptions(null);
      setTableSizePicker(null);
      setOverflowOpen(false);
      closeLinkPopover(false);
      closeEditLinkForm(false);
      hideLinkHoverBar();
      closeSecretInsertPopover(false);
      closeEditSecretForm(false);
      hideSecretHoverBar();
      hideSecretReadPreview();
    };
    window.addEventListener("resize", onResize);
    return () => {
      if (scroller) document.removeEventListener("scroll", handleScroll, { capture: true });
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const handler = () => updateInlineStateFromSelection();
    document.addEventListener("selectionchange", handler);
    document.addEventListener("mouseup", handler);
    document.addEventListener("keyup", handler);
    return () => {
      document.removeEventListener("selectionchange", handler);
      document.removeEventListener("mouseup", handler);
      document.removeEventListener("keyup", handler);
    };
  });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (mode === "edit" && activeBlock) updateInlineStateFromSelection();
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, epoch, activeBlockId]);

  useEffect(() => {
    closeLinkPopover(false);
    closeSecretInsertPopover(false);
    closeEditSecretForm(false);
    hideSecretHoverBar();
    hideSecretReadPreview();
    if (mode === "edit") return;
    closeEditLinkForm(false);
    hideLinkHoverBar();
  }, [mode]);

  useLayoutEffect(() => {
    const root = blocksRef.current;
    if (!root || mode !== "edit") return;
    // Stored link HTML keeps href/contenteditable for reading mode. Before any
    // edit-mode click, strip them so inline text, caret and IME work natively.
    normalizeWikilinkEditingDom(root);
    const currentHover = linkHoverRef.current;
    if (currentHover && !currentHover.anchor.isConnected) {
      hideLinkHoverBar();
    } else if (currentHover) {
      // Inline typing can wrap the link onto another line; keep its toolbar on
      // the link instead of at the old caret line.
      const position = placeLinkHoverBar(currentHover.anchor);
      if (position.left !== currentHover.left || position.top !== currentHover.top) {
        const next = { ...currentHover, left: position.left, top: position.top };
        linkHoverRef.current = next;
        setLinkHover(next);
      }
    }
    if (editLinkRef.current && !editLinkRef.current.anchor.isConnected) closeEditLinkForm(false);
  }, [mode, epoch, note.id, note.blocks]);

  useLayoutEffect(() => {
    const current = editLinkRef.current;
    if (mode !== "edit" || !current || !current.anchor.isConnected) return;
    const position = placePopup(rectAnchor(current.anchor.getBoundingClientRect()), 340, 230, {
      gap: 10,
      align: "start",
    });
    if (position.left !== current.position.left || position.top !== current.position.top) {
      const next = { ...current, position };
      editLinkRef.current = next;
      setEditLink(next);
    }
  });

  // Keep the edit/remove bar, edit popup and read-only plaintext preview
  // anchored while typing wraps the line, and drop overlays whose DOM node
  // was remounted by an external change.
  useLayoutEffect(() => {
    const root = blocksRef.current;
    if (!root) return;
    const hover = secretHoverRef.current;
    if (hover && !hover.anchor.isConnected) {
      hideSecretHoverBar();
    } else if (hover) {
      const position = placeSecretHoverBar(hover.anchor);
      if (position.left !== hover.left || position.top !== hover.top) {
        const next = { ...hover, left: position.left, top: position.top };
        secretHoverRef.current = next;
        setSecretHover(next);
      }
    }
    const current = editSecretRef.current;
    if (current && !current.field.isConnected) {
      closeEditSecretForm(false);
    } else if (current) {
      const position = placePopup(rectAnchor(current.field.getBoundingClientRect()), 330, 280, {
        gap: 10,
        align: "start",
      });
      if (position.left !== current.position.left || position.top !== current.position.top) {
        const next = { ...current, position };
        editSecretRef.current = next;
        setEditSecret(next);
      }
    }
    const readPreview = secretReadRef.current;
    if (readPreview && (mode !== "read" || !readPreview.field.isConnected)) {
      hideSecretReadPreview();
    } else if (readPreview) {
      const position = placePopup(rectAnchor(readPreview.field.getBoundingClientRect()), 260, 90, {
        gap: 10,
        align: "start",
      });
      if (position.left !== readPreview.position.left || position.top !== readPreview.position.top) {
        const next = { ...readPreview, position };
        secretReadRef.current = next;
        setSecretRead(next);
      }
    }
    if (
      secretInsertRangeRef.current &&
      (!secretInsertRangeRef.current.editable.isConnected ||
        (secretInsertRangeRef.current.draftField &&
          !secretInsertRangeRef.current.draftField.isConnected))
    ) {
      closeSecretInsertPopover(false);
    }
  });

  useEffect(() => () => {
    if (historyRef.current.groupTimer !== null) window.clearTimeout(historyRef.current.groupTimer);
    if (blockHeadingCloseTimer.current !== null) window.clearTimeout(blockHeadingCloseTimer.current);
    if (linkHoverHideTimerRef.current !== null) {
      window.clearTimeout(linkHoverHideTimerRef.current);
      linkHoverHideTimerRef.current = null;
    }
    if (secretHoverHideTimerRef.current !== null) {
      window.clearTimeout(secretHoverHideTimerRef.current);
      secretHoverHideTimerRef.current = null;
    }
    if (secretReadHideTimerRef.current !== null) {
      window.clearTimeout(secretReadHideTimerRef.current);
      secretReadHideTimerRef.current = null;
    }
  }, []);

  /* ───────────────────────── Derived menu data + render ───────────────────────── */

  const slashCommands = slash ? slashCommandsFor(slash.query) : [];
  const slashSelected = slash ? Math.min(slash.selected, Math.max(0, slashCommands.length - 1)) : 0;
  const wikiCandidatesList = wiki ? wikiCandidates(wiki.query) : [];
  const wikiSelected = wiki ? Math.min(wiki.selected, Math.max(0, wikiCandidatesList.length - 1)) : 0;
  const contextBlock = context ? (note.blocks.find((block) => block.id === context.blockId) ?? null) : null;
  const optionsBlock = codeOptions
    ? (note.blocks.find((block) => block.id === codeOptions.blockId) ?? null)
    : null;
  const codeOptionsBlock = codeOptions && codeOptions.kind !== "table" && optionsBlock?.type === "code" ? optionsBlock : null;
  const tableOptionsBlock = codeOptions?.kind === "table" && optionsBlock?.type === "table" ? optionsBlock : null;
  const orderedListStarts = listDisplayStarts(note.blocks);
  const richListMarkers = (rich.listMarkersForBlocks?.(note.blocks) ?? new Map()) as Map<
    string,
    { depth: number; label: string; width: number }[]
  >;

  const blockHandlers: BlockHandlers = {
    onActivateBlock: (blockId) => {
      setActiveBlockId(blockId);
      if (note.blocks.find((block) => block.id === blockId)?.type === "heading") onActiveHeadingChange(blockId);
    },
    onInlineInput: (blockId, raw) => handleInlineInput(blockId, raw),
    onListInput: (blockId, itemId, html) => handleListInput(blockId, itemId, html),
    onTaskInput: (blockId, itemId, raw) => handleTaskInput(blockId, itemId, raw),
    onToggleTask: (blockId, itemId) => toggleTaskWithHistory(blockId, itemId),
    onInlineKeyDown: (event, blockId, itemId) => handleInlineKeyDown(event, blockId, itemId),
    onInlinePaste: (event, blockId, itemId) => handleInlinePaste(event, blockId, itemId),
    onCodeInput: (blockId, text) => handleCodeInput(blockId, text),
    onCodeTitleInput: (blockId, title) => handleCodeTitleInput(blockId, title),
    onCodeKeyDown: (event, blockId) => handleCodeKeyDown(event, blockId),
    onCodePaste: (event, blockId) => handleCodePaste(event, blockId),
    onCodeScroll: (event) => handleCodeScroll(event),
    onCodeCollapse: (blockId) => handleCodeCollapse(blockId),
    onCodeLanguage: (blockId, trigger) => openCodeOptions("language", blockId, trigger),
    onCodeCopy: (blockId) => handleCodeCopy(blockId),
    onCodeMore: (blockId, trigger) => openCodeOptions("more", blockId, trigger),
    onCellInput: (blockId, row, col, text) => handleTableCellInput(blockId, row, col, text),
    onCellFocus: (blockId, row, col) => {
      activeTableCellRef.current = { blockId, row, col };
    },
    onCellKeyDown: (event, blockId, row, col) => handleCellKeyDown(event, blockId, row, col),
    onTableFit: (blockId) => handleTableFit(blockId),
    onTableQuickInsert: (blockId, operation) => handleTableQuickInsert(blockId, operation),
    onTableMore: (blockId, trigger) => openTableOptions(blockId, trigger),
  };

  const contextStyle = { "--segment-index": contextTab === "outline" ? 0 : 1, "--segment-count": 2 } as CSSProperties;
  const showContext = contextOpen && !contextDisabled;
  const showUtility = showContext && utilityOpen;
  // Entries are link occurrences; the badge/caption count distinct source notes.
  const backlinkSourceCount = new Set(
    note.backlinks.map((item) => item.sourceId ?? item.source),
  ).size;
  const paperStyle = {
    "--prose-size": `${noteStyle.bodySize}px`,
    "--prose-gap-extra": noteStyle.paragraphSpacing === "relaxed" ? "8px" : "0px",
  } as CSSProperties;
  const headingSubmenuOpen = blockHeadingSubmenuOpen;
  const pressedForToolbar: InlineFormatState = inlinePressed;
  function handleInlinePaste(event: ReactClipboardEvent<HTMLElement>, blockId: string, itemId?: string): void {
    const editable = event.currentTarget;
    const block = noteRef.current.blocks.find((entry) => entry.id === blockId);
    if (!block) return;
    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    event.preventDefault();
    if (!text) return;
    const activeSelection = window.getSelection();
    const activeRange = activeSelection && activeSelection.rangeCount > 0 ? activeSelection.getRangeAt(0) : null;
    const containingField = secretFieldContainingRange(activeRange);
    if (containingField && editable.contains(containingField)) {
      // Outer field text is plain text: never parse pasted Markdown, tokens or
      // line breaks into the label subtree.
      insertTextAtCaretPlain(text.replace(/\r?\n/g, " "));
      enforceSecretLabelLimits(editable);
      syncEditableEmptyState(editable);
      const cleaned = cleanInlineHtml(editable.innerHTML);
      if (editable.classList.contains("task-text") && itemId) onUpdateTaskHtml(blockId, itemId, cleaned);
      else if (editable.classList.contains("block-list-item") && itemId) updateListItemHtml(blockId, itemId, cleaned);
      else onUpdateInlineHtml(blockId, cleaned);
      recordEdit();
      return;
    }
    if (rangeIntersectsSecretField(activeRange)) {
      // A selection that merely crosses or only partially covers a field must
      // not delete/replace it and drop its ciphertext reference.
      onToast(t("所选内容包含加密字段，请先在加密字段外操作或不要跨字段"));
      return;
    }
    scheduleEditorCaretReveal();
    if (block.type === "heading") {
      const plain = text.replace(/\r?\n/g, " ");
      insertTextAtCaretPlain(plain);
      onUpdateHeadingText(blockId, editable.textContent ?? "");
      recordEdit();
      return;
    }
    if (block.type === "p" || block.type === "lead" || block.type === "quote" || block.type === "callout" || block.type === "list" || block.type === "tasks") {
      const normalized = text.replace(/\r\n?/g, "\n");
      if (/^(#{1,3})[ \t]+|^```|^>\s?|^-\s\[[ xX]\]\s|^\s*[-*+]\s+|^\s*\d+[.)]\s+|^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/m.test(normalized) || normalized.trim().includes("\n")) {
        const parsed = parseMarkdownForPaste(normalized);
        if (parsed.length) {
          insertPastedBlocks(blockId, parsed, editable);
          return;
        }
      }
      // Single-line inline Markdown: apply at the caret.
      const html = inlineMarkdownToHtml(text.trim());
      if (html) {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const template = document.createElement("template");
          template.innerHTML = html;
          const fragment = template.content;
          const last = fragment.lastChild;
          range.insertNode(fragment);
          const after = document.createRange();
          if (last) after.setStartAfter(last);
          else after.setStart(range.startContainer, range.startOffset);
          after.collapse(true);
          selectRange(after);
        }
        const cleaned = cleanInlineHtml(editable.innerHTML);
        if (editable.classList.contains("task-text") && itemId) onUpdateTaskHtml(blockId, itemId, cleaned);
        else if (editable.classList.contains("block-list-item") && itemId) updateListItemHtml(blockId, itemId, cleaned);
        else onUpdateInlineHtml(blockId, cleaned);
        recordEdit();
        return;
      }
      insertTextAtCaretPlain(text);
      const cleaned = cleanInlineHtml(editable.innerHTML);
      if (editable.classList.contains("task-text") && itemId) onUpdateTaskHtml(blockId, itemId, cleaned);
      else if (editable.classList.contains("block-list-item") && itemId) updateListItemHtml(blockId, itemId, cleaned);
      else onUpdateInlineHtml(blockId, cleaned);
      recordEdit();
    }
  }

  function insertTextAtCaretPlain(text: string): void {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    selectRange(after);
  }

  function parseMarkdownForPaste(text: string): Block[] {
    return markdownToBlocks(text);
  }

  function insertPastedBlocks(blockId: string, parsed: Block[], editable: HTMLElement): void {
    const base = prepareStructural();
    const index = base.blocks.findIndex((block) => block.id === blockId);
    if (index < 0) return;
    const current = base.blocks[index];
    const next = [...base.blocks];
    let focus: FocusTarget | null = null;
    const currentEmpty = stripZeroWidth(editable.textContent ?? "").replace(/\s+/g, "") === "";
    if (currentEmpty && parsed.length === 1) {
      const replacement = { ...parsed[0], id: current.id };
      next.splice(index, 1, replacement);
      focus = focusTargetForBlock(replacement, "end");
    } else {
      const insertion = parsed.map((entry) => ({ ...entry, id: nextBlockId("pasted") }));
      next.splice(index + 1, 0, ...insertion);
      focus = focusTargetForBlock(insertion[0], "start");
      if (current.type === "list" || current.type === "tasks") {
        // keep the current item untouched; pasted blocks follow the current block
      }
    }
    closeAllMenus();
    if (focus) commitBlocks(base, next, focus);
  }

  const richColorCss = (value: string | null): string => {
    if (!value) return "";
    return String(rich.colorToCss?.(value) ?? value).toLowerCase();
  };

  function closeRichMenu(): void {
    rich.colorPicker?.close?.();
    setRichMenu(null);
  }

  function finishRichMenu(): void {
    const fromOverflow = Boolean(richMenu?.anchor?.closest?.("#toolbarMoreMenu"));
    closeRichMenu();
    if (fromOverflow) setOverflowOpen(false);
  }

  function toggleRichMenu(kind: RichMenuKind, anchor: HTMLElement): void {
    if (richMenu?.kind === kind && richMenu.anchor === anchor) {
      closeRichMenu();
      return;
    }
    rtRememberSelection();
    if (anchor.closest("#toolbarMoreMenu")) {
      rich.colorPicker?.close?.();
      setBlockMenuOpen(false);
      closeBlockHeadingSubmenuNow();
    } else {
      closeToolbarPopovers();
    }
    setRichMenu({ kind, anchor });
  }

  function runRichFormat(kind: string): void {
    finishRichMenu();
    rtRestoreRichSelection();
    if (kind === "inline-code") rich.toggleInlineCode?.();
    else rich.toggleInlineFormat?.(kind);
  }

  function runRichColor(prop: "color" | "background", value: string | null): void {
    finishRichMenu();
    rtRestoreRichSelection();
    rich.applyColor?.(prop, value);
  }

  function runRichListStyle(style: RichListStyle): void {
    finishRichMenu();
    rtRestoreRichSelection();
    rich.setListStyle?.(style, { ordered: true });
  }

  function runRichIndent(delta: number): void {
    finishRichMenu();
    rtRestoreRichSelection();
    rich.changeIndent?.(delta);
  }

  function runRichLineHeight(value: number | null): void {
    finishRichMenu();
    rtRestoreRichSelection();
    rich.setLineHeight?.(value);
  }

  function renderRichMenu(): ReactNode {
    if (!richMenu) return null;
    const { kind } = richMenu;
    let id = "";
    let label = "";
    let widthClass = "";
    let content: ReactNode = null;

    if (kind === "textStyle") {
      id = "rtTextStylePop";
      label = t("文本样式");
      widthClass = "rt-popover--text-style";
      content = (
        <>
          <button
            className="menu-item rt-menu-item"
            type="button"
            role="menuitemradio"
            aria-checked={richTools.sup}
            data-rt-format="sup"
            onClick={() => runRichFormat("sup")}
          >
            <span className="rt-style-sample rt-style-sup" aria-hidden="true">
              x<sup>2</sup>
            </span>
            <span className="menu-label">{t("上标")}</span>
            <Icon name="ic-tabler-check-outline" className="icon rt-item-check" />
          </button>
          <button
            className="menu-item rt-menu-item"
            type="button"
            role="menuitemradio"
            aria-checked={richTools.sub}
            data-rt-format="sub"
            onClick={() => runRichFormat("sub")}
          >
            <span className="rt-style-sample rt-style-sub" aria-hidden="true">
              x<sub>2</sub>
            </span>
            <span className="menu-label">{t("下标")}</span>
            <Icon name="ic-tabler-check-outline" className="icon rt-item-check" />
          </button>
          <button
            className="menu-item rt-menu-item"
            type="button"
            role="menuitemradio"
            aria-checked={richTools.inlineCode}
            data-rt-action="inline-code"
            onClick={() => runRichFormat("inline-code")}
          >
            <span className="rt-style-sample rt-style-code" aria-hidden="true">
              &lt;/&gt;
            </span>
            <span className="menu-label">{t("行内代码")}</span>
            <Icon name="ic-tabler-check-outline" className="icon rt-item-check" />
          </button>
        </>
      );
    } else if (kind === "textColor" || kind === "bgColor") {
      const prop = kind === "textColor" ? "color" : "background";
      id = prop === "color" ? "rtTextColorPop" : "rtBgColorPop";
      label = prop === "color" ? t("字体颜色") : t("背景颜色");
      widthClass = "rt-popover--color";
      const colors = prop === "color" ? RICH_TEXT_COLORS : RICH_BACKGROUND_COLORS;
      const current = prop === "color" ? richTools.color : richTools.background;
      const currentValue = richColorCss(current);
      const light = richColorIsLight;
      content = (
        <>
          <button
            className="menu-item rt-menu-item rt-color-default"
            type="button"
            role="menuitemradio"
            aria-checked={!currentValue}
            data-rt-color-prop={prop}
            data-rt-color-value=""
            onClick={() => runRichColor(prop, null)}
          >
            <span className="rt-swatch rt-swatch--reset" aria-hidden="true" />
            <span className="menu-label">{prop === "color" ? t("默认字体颜色") : t("无背景颜色")}</span>
            <Icon name="ic-tabler-check-outline" className="icon rt-item-check" />
          </button>
          <div className="rt-swatch-grid" role="group" aria-label={prop === "color" ? t("字体色板") : t("背景色板")}>
            {colors.map((value) => (
              <button
                key={value}
                className="rt-swatch"
                type="button"
                role="menuitemradio"
                aria-checked={currentValue === richColorCss(value)}
                data-rt-swatch-light={light(value) ? "true" : undefined}
                data-rt-color-prop={prop}
                data-rt-color-value={value}
                aria-label={`${prop === "color" ? t("字体颜色") : t("背景颜色")} ${value}`}
                title={value}
                style={{ "--rt-swatch": value } as CSSProperties}
                onClick={() => runRichColor(prop, value)}
              />
            ))}
          </div>
          <div className="rt-popover-divider" role="separator" />
          <button
            className="menu-item rt-menu-item rt-color-custom"
            type="button"
            role="menuitem"
            aria-haspopup="dialog"
            aria-controls="rtCustomColorPop"
            data-rt-color-custom={prop}
            onClick={(event) => {
              rtRestoreRichSelection();
              rich.colorPicker?.open?.(event.currentTarget, prop);
            }}
          >
            <span className="rt-color-wheel" aria-hidden="true" />
            <span className="menu-label">{t("自定义颜色…")}</span>
            <Icon name="ic-tabler-chevron-right-outline" className="icon rt-color-custom-arrow" />
          </button>
        </>
      );
    } else if (kind === "listStyle") {
      id = "rtListStylePop";
      label = t("有序列表");
      widthClass = "rt-popover--list";
      content = (
        <div className="rt-list-grid" role="group" aria-label={t("有序编号样式")}>
          {RICH_LIST_CARDS.map((card) => (
            <button
              key={card.style}
              className="rt-list-card"
              type="button"
              role="menuitemradio"
              aria-checked={richTools.ordered && richTools.listStyle === card.style}
              aria-label={t(card.label)}
              data-rt-list-style={card.style}
              data-rt-ordered="true"
              onClick={() => runRichListStyle(card.style)}
            >
              <span className="rt-list-preview" aria-hidden="true">
                {card.rows.map(([marker, level, width], index) => (
                  <span key={`${marker}-${index}`} className={`rt-card-row rt-card-row--${level}`}>
                    <span className="rt-card-marker">{marker}</span>
                    <span className="rt-card-line" style={{ width }} />
                  </span>
                ))}
              </span>
            </button>
          ))}
        </div>
      );
    } else if (kind === "indent") {
      id = "rtIndentPop";
      label = t("缩进");
      widthClass = "rt-popover--indent";
      content = (
        <>
          <button
            className="menu-item rt-menu-item"
            type="button"
            role="menuitem"
            data-rt-indent-action="1"
            disabled={richTools.indentCurrent >= richTools.indentMax}
            onClick={() => runRichIndent(1)}
          >
            <Icon name="ic-tabler-chevron-right-outline" />
            <span className="menu-label">{t("增加缩进")}</span>
          </button>
          <button
            className="menu-item rt-menu-item"
            type="button"
            role="menuitem"
            data-rt-indent-action="-1"
            disabled={richTools.indentCurrent <= 0}
            onClick={() => runRichIndent(-1)}
          >
            <Icon name="ic-tabler-chevron-left-outline" />
            <span className="menu-label">{t("减少缩进")}</span>
          </button>
        </>
      );
    } else if (kind === "lineHeight") {
      id = "rtLineHeightPop";
      label = t("行高");
      widthClass = "rt-popover--lineheight";
      content = RICH_LINE_HEIGHTS.map((item) => (
        <button
          key={item.label}
          className="menu-item rt-menu-item rt-value-item"
          type="button"
          role="menuitemradio"
          aria-checked={richTools.lineHeight === item.value}
          data-rt-lineheight={item.value === null ? "" : String(item.value)}
          onClick={() => runRichLineHeight(item.value)}
        >
          <span className="rt-value-number">{t(item.label)}</span>
          <Icon name="ic-tabler-check-outline" className="icon rt-item-check" />
        </button>
      ));
    }

    return createPortal(
      <div
        ref={richMenuRef}
        id={id}
        className={`popover rt-popover ${widthClass}`}
        role="menu"
        aria-label={label}
        data-rt-menu={kind}
        onMouseDown={(event) => {
          if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
        }}
      >
        {content}
      </div>,
      document.body,
    );
  }

  const overflowedToolIds = overflowedToolbarTools(overflowCount);
  const usesOverflow = overflowCount > 0;
  const styleGroupVisible = TOOLBAR_OVERFLOW_GROUPS[2].tools.some((id) => !overflowedToolIds.has(id));
  const paragraphGroupVisible =
    TOOLBAR_OVERFLOW_GROUPS[3].tools.some((id) => !overflowedToolIds.has(id));
  const insertGroupVisible = TOOLBAR_OVERFLOW_GROUPS[4].tools.some((id) => !overflowedToolIds.has(id));
  const visibleToolCount = (groupIndex: number) =>
    TOOLBAR_OVERFLOW_GROUPS[groupIndex].tools.filter((id) => !overflowedToolIds.has(id)).length;
  const historyToolCount = visibleToolCount(0);
  const formatToolCount = visibleToolCount(1);
  const toolbarButtonVisible = (id: ToolbarToolId, inOverflow: boolean) =>
    inOverflow === overflowedToolIds.has(id);
  const runToolbarAction = (action: () => void, inOverflow: boolean) => {
    if (inOverflow) setOverflowOpen(false);
    action();
  };

  const renderHistoryButtons = (inOverflow: boolean) => {
    const tools: {
      id: ToolbarToolId;
      label: string;
      icon: string;
      title: string;
      disabled: boolean;
      action: () => void;
      preventMouseDown?: boolean;
    }[] = [
      {
        id: "undo",
        label: t("撤销"),
        icon: "ic-tabler-arrow-back-up-outline",
        title: t("撤销 (Ctrl+Z)"),
        disabled: !historyState.canUndo,
        action: () => applyHistory("undo"),
      },
      {
        id: "redo",
        label: t("重做"),
        icon: "ic-tabler-arrow-forward-up-outline",
        title: t("重做 (Ctrl+Shift+Z)"),
        disabled: !historyState.canRedo,
        action: () => applyHistory("redo"),
      },
      {
        id: "clearFormat",
        label: t("清除格式"),
        icon: "ic-tabler-clear-formatting-outline",
        title: t("清除所选文字或当前块的字符格式"),
        disabled: false,
        action: () => runInline("clear"),
        preventMouseDown: true,
      },
    ];
    return tools
      .filter((tool) => toolbarButtonVisible(tool.id, inOverflow))
      .map((tool) => (
        <button
          key={tool.id}
          data-tool-id={tool.id}
          className="editor-tool-button editor-icon-button"
          type="button"
          aria-label={tool.label}
          title={inOverflow ? undefined : tool.title}
          disabled={tool.disabled}
          onMouseDown={tool.preventMouseDown ? (event) => event.preventDefault() : undefined}
          onClick={() => runToolbarAction(tool.action, inOverflow)}
        >
          <Icon name={tool.icon} />
        </button>
      ));
  };

  const renderFormatButtons = (inOverflow: boolean) => {
    const tools = [
      ["bold", t("粗体"), "ic-tabler-bold-outline", "Ctrl+B"],
      ["italic", t("斜体"), "ic-tabler-italic-outline", "Ctrl+I"],
      ["underline", t("下划线"), "", "Ctrl+U"],
      ["strike", t("删除线"), "ic-tabler-strikethrough-outline", "Ctrl+Shift+X"],
    ] as const;
    return tools
      .filter(([format]) => toolbarButtonVisible(format, inOverflow))
      .map(([format, label, icon, shortcut]) => (
        <button
          key={format}
          data-tool-id={format}
          className="editor-tool-button editor-icon-button"
          type="button"
          aria-label={label}
          aria-pressed={pressedForToolbar[format]}
          title={inOverflow ? undefined : `${label} (${shortcut})`}
          disabled={!richTools.inlineActive}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => runToolbarAction(() => runInline(format), inOverflow)}
        >
          {format === "underline" ? <UnderlineGlyph /> : <Icon name={icon} />}
        </button>
      ));
  };

  const renderRichPicker = (
    inOverflow: boolean,
    id: ToolbarToolId,
    buttonId: string,
    kind: RichMenuKind,
    label: string,
    glyph: ReactNode,
    pressed: boolean,
    disabled: boolean,
    extraClass = "",
  ) =>
    toolbarButtonVisible(id, inOverflow) ? (
      <button
        key={id}
        data-tool-id={id}
        className={`editor-tool-button rt-picker${extraClass ? ` ${extraClass}` : ""}`}
        id={buttonId}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={richMenu?.kind === kind}
        aria-controls={
          kind === "textStyle"
            ? "rtTextStylePop"
            : kind === "textColor"
              ? "rtTextColorPop"
              : kind === "bgColor"
                ? "rtBgColorPop"
                : kind === "listStyle"
                  ? "rtListStylePop"
                  : kind === "indent"
                    ? "rtIndentPop"
                    : "rtLineHeightPop"
        }
        aria-pressed={pressed}
        title={inOverflow ? undefined : label}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => toggleRichMenu(kind, event.currentTarget)}
      >
        {glyph}
        <Icon name="ic-tabler-chevron-down-outline" className="icon rt-picker-caret" />
      </button>
    ) : null;

  const renderStyleButtons = (inOverflow: boolean) => (
    <>
      {renderRichPicker(
        inOverflow,
        "textStyle",
        "rtTextStyleBtn",
        "textStyle",
        t("文本样式"),
        <TextStyleGlyph />,
        richTools.sup || richTools.sub || richTools.inlineCode,
        !richTools.inlineActive,
      )}
      {renderRichPicker(
        inOverflow,
        "textColor",
        "rtTextColorBtn",
        "textColor",
        t("字体颜色"),
        <TextColorGlyph color={richTools.color} />,
        Boolean(richTools.color),
        !richTools.inlineActive,
        `rt-color-trigger${richTools.color ? "" : " is-default-color"}`,
      )}
      {renderRichPicker(
        inOverflow,
        "bgColor",
        "rtBgColorBtn",
        "bgColor",
        t("背景颜色"),
        <BackgroundColorGlyph color={richTools.background} />,
        Boolean(richTools.background),
        !richTools.inlineActive,
        `rt-color-trigger${richTools.background ? "" : " is-default-color"}`,
      )}
    </>
  );

  const paragraphDisabled = !richTools.hasContext || !richTools.canStyleBlock;

  const renderParagraphButtons = (inOverflow: boolean) => (
    <>
      {toolbarButtonVisible("ul", inOverflow) ? (
        <button
          key="ul"
          data-tool-id="ul"
          className="editor-tool-button editor-icon-button rt-list-mode-btn"
          id="rtUnorderedListBtn"
          type="button"
          aria-label={t("无序列表")}
          aria-pressed={richTools.unordered}
          title={inOverflow ? undefined : t("无序列表")}
          disabled={paragraphDisabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => runToolbarAction(() => rich.toggleUnorderedList?.(), inOverflow)}
        >
          <Icon name="ic-tabler-list-outline" />
        </button>
      ) : null}
      {renderRichPicker(
        inOverflow,
        "ol",
        "rtListStyleBtn",
        "listStyle",
        t("有序列表"),
        <Icon name="ic-tabler-list-numbers-outline" className="icon rt-list-icon" />,
        richTools.ordered,
        paragraphDisabled,
      )}
      {renderRichPicker(
        inOverflow,
        "indent",
        "rtIndentBtn",
        "indent",
        t("缩进"),
        <IndentGlyph />,
        richTools.indentCurrent > 0,
        paragraphDisabled,
      )}
      {renderRichPicker(
        inOverflow,
        "lineHeight",
        "rtLineHeightBtn",
        "lineHeight",
        t("行高"),
        <LineHeightGlyph />,
        richTools.lineHeight !== null,
        paragraphDisabled,
      )}
    </>
  );

  const renderInsertLinkButton = (inOverflow: boolean) =>
    toolbarButtonVisible("link", inOverflow) ? (
      <button
        key="link"
        data-tool-id="link"
        id="insertLinkBtn"
        data-link-insert-trigger="true"
        className="editor-tool-button editor-icon-button"
        type="button"
        aria-label={t("插入链接")}
        aria-haspopup="dialog"
        aria-expanded={Boolean(linkInsert)}
        aria-controls="insertLinkPopover"
        title={inOverflow ? undefined : t("插入指向其他笔记的链接")}
        disabled={!inlineEditableActive && !linkInsert}
        onMouseDown={(event) => event.preventDefault()}
        onClick={openLinkPopoverFromToolbar}
      >
        <Icon name="ic-tabler-link-plus-outline" />
      </button>
    ) : null;

  const renderInsertSecretButton = (inOverflow: boolean) =>
    toolbarButtonVisible("insertSecret", inOverflow) ? (
      <button
        key="insertSecret"
        data-tool-id="insertSecret"
        className="editor-tool-button editor-icon-button editor-secret-trigger"
        id={inOverflow ? "insertSecretOverflowBtn" : "insertSecretBtn"}
        type="button"
        aria-label={t("插入加密内容")}
          title={inOverflow ? undefined : t("插入加密内容")}
          aria-haspopup="dialog"
          aria-expanded={Boolean(secretInsert)}
          aria-controls={secretInsert ? "secretInsertPopover" : undefined}
          disabled={!inlineEditableActive && !secretInsert}
          onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => toggleSecretInsertPopover(event.currentTarget)}
      >
        <Icon name="ic-tabler-lock-outline" />
      </button>
    ) : null;

  const renderInsertMovableButtons = (inOverflow: boolean) => (
    <>
      {toolbarButtonVisible("insertTable", inOverflow) ? (
        <button
          key="insertTable"
          data-tool-id="insertTable"
          className="editor-tool-button editor-icon-button"
          id="insertTableBtn"
          type="button"
          aria-label={t("插入表格")}
          title={inOverflow ? undefined : t("插入表格")}
          aria-haspopup="dialog"
          aria-controls="tableSizePicker"
          aria-expanded={
            inOverflow
              ? Boolean(overflowOpen && tableSizePicker?.nested)
              : Boolean(tableSizePicker)
          }
          onClick={(event) => {
            if (inOverflow) toggleTableSizePicker(event.currentTarget, { nested: true });
            else toggleTableSizePicker(event.currentTarget);
          }}
          onKeyDown={
            inOverflow
              ? (event) => {
                  if (event.key !== "ArrowRight" || tableSizePicker?.nested) return;
                  event.preventDefault();
                  event.stopPropagation();
                  openTableSizePicker(event.currentTarget, { nested: true });
                }
              : undefined
          }
        >
          <Icon name="ic-tabler-table-outline" />
        </button>
      ) : null}
      {toolbarButtonVisible("insertDivider", inOverflow) ? (
        <button
          key="insertDivider"
          data-tool-id="insertDivider"
          className="editor-tool-button editor-icon-button"
          type="button"
          aria-label={t("插入分割线")}
          title={inOverflow ? undefined : t("插入分割线")}
          onClick={() =>
            runToolbarAction(
              () => insertBelow("hr", activeBlock?.id, { replaceBlank: true }),
              inOverflow,
            )
          }
        >
          <Icon name="ic-tabler-separator-outline" />
        </button>
      ) : null}
      {renderInsertSecretButton(inOverflow)}
    </>
  );

  const renderOverflowMenuGroups = () =>
    TOOLBAR_OVERFLOW_GROUPS.map((group, index) => {
      if (!group.tools.some((id) => overflowedToolIds.has(id))) return null;
      const buttons =
        index === 0
          ? renderHistoryButtons(true)
          : index === 1
            ? renderFormatButtons(true)
            : index === 2
              ? renderStyleButtons(true)
              : index === 3
                ? renderParagraphButtons(true)
                : (
                  <>
                    {renderInsertLinkButton(true)}
                    {renderInsertMovableButtons(true)}
                  </>
                );
      return (
        <Fragment key={group.label}>
          <p className="toolbar-more-heading">{t(group.label)}</p>
          {buttons}
        </Fragment>
      );
    });

  const outlineItemFor = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(".outline-item") : null;
  const handleOutlinePointerOver = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const item = outlineItemFor(event.target);
    if (!item || outlineItemFor(event.relatedTarget) === item) return;
    startOutlineMarquee(item);
  };
  const handleOutlinePointerOut = (event: ReactPointerEvent<HTMLElement>) => {
    const item = outlineItemFor(event.target);
    if (!item || item.matches(":focus-visible")) return;
    if (outlineItemFor(event.relatedTarget) === item) return;
    restOutlineMarquee(item);
  };
  const handleOutlineFocus = (event: ReactFocusEvent<HTMLElement>) => {
    const item = outlineItemFor(event.target);
    if (item?.matches(":focus-visible")) startOutlineMarquee(item, { force: true });
  };
  const handleOutlineBlur = (event: ReactFocusEvent<HTMLElement>) => {
    const item = outlineItemFor(event.target);
    if (!item) return;
    if (outlineItemFor(event.relatedTarget) === item || item.matches(":hover")) return;
    restOutlineMarquee(item);
  };

  return (
    <>
      <main
        className="paper"
        id="paper"
        aria-label={t("笔记编辑器")}
        data-mode={mode}
        data-trust="trusted"
        data-width-mode={noteStyle.pageWidth}
        data-paragraph-spacing={noteStyle.paragraphSpacing}
        data-autospace={noteStyle.autospace ? "on" : "off"}
        style={paperStyle}
        onKeyDown={handlePaperKeyDown}
      >
        <header className="editor-bar">
          <div className="doc-kicker">
            <span className="tag-chip">
              <span className="tag-dot" aria-hidden="true" />
              <span>{note.tag}</span>
            </span>
            <span className="kicker-meta">{note.updated}</span>
          </div>

          <div
            className="editor-toolbar"
            id="editorToolbar"
            role="toolbar"
            aria-label={t("内容编辑快捷操作")}
            hidden={mode !== "edit"}
            ref={toolbarRef}
          >
            {historyToolCount > 0 ? (
              <>
                <div className="editor-tool-group editor-history-group" role="group" aria-label={t("编辑历史")}>
                  {renderHistoryButtons(false)}
                </div>
                <span className="editor-tool-sep" aria-hidden="true" />
              </>
            ) : null}
            <div className="editor-tool-group editor-block-group">
              <button
                ref={blockPickerRef}
                className="editor-tool-button editor-block-picker"
                id="blockTypeBtn"
                type="button"
                aria-haspopup="menu"
                aria-expanded={blockMenuOpen}
                aria-controls="blockTypeMenu"
                title={t("更改当前块类型")}
                disabled={!activeBlock || structuralLock}
                onClick={() => {
                  const next = !blockMenuOpen;
                  setBlockMenuOpen(next);
                  setOverflowOpen(false);
                  setMoreOpen(false);
                  if (next) openBlockHeadingSubmenu(false);
                  else closeBlockHeadingSubmenuNow();
                }}
              >
                <Icon name={meta.icon} />
                <span>{meta.label}</span>
                <Icon name="ic-tabler-chevron-down-outline" className="icon editor-tool-caret" />
              </button>
              <div
                className="popover block-type-menu"
                id="blockTypeMenu"
                role="menu"
                aria-label={t("块类型")}
                hidden={!blockMenuOpen}
              >
                <BlockMenuItem
                  icon="ic-tabler-pilcrow-outline"
                  label={t("正文")}
                  checked={activeBlock?.type === "p" || activeBlock?.type === "lead"}
                  onSelect={() => applyTransform("p", false)}
                />
                <div
                  className="block-heading-submenu-anchor"
                  onPointerEnter={() => openBlockHeadingSubmenu(false)}
                  onPointerLeave={() => scheduleBlockHeadingClose()}
                >
                  <button
                    className={`menu-item block-heading-parent${activeBlock?.type === "heading" ? " is-active" : ""}`}
                    ref={blockHeadingParentRef}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-controls="blockHeadingMenu"
                    aria-expanded={headingSubmenuOpen}
                    onClick={() => openBlockHeadingSubmenu(true)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowRight") {
                        event.preventDefault();
                        openBlockHeadingSubmenu(true);
                      }
                    }}
                  >
                    <Icon name="ic-tabler-heading-outline" />
                    <span className="menu-label">{t("标题")}</span>
                    <Icon name="ic-tabler-check-outline" className="icon menu-check" />
                  </button>
                  <div
                    className="popover block-heading-submenu"
                    id="blockHeadingMenu"
                    role="menu"
                    aria-label={t("标题级别")}
                    hidden={!headingSubmenuOpen}
                    ref={blockHeadingSubmenuRef}
                    onPointerEnter={cancelBlockHeadingClose}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" || event.key === "ArrowLeft") {
                        event.preventDefault();
                        event.stopPropagation();
                        closeBlockHeadingSubmenuNow();
                        blockHeadingParentRef.current?.focus({ preventScroll: true });
                      }
                    }}
                  >
                    {[1, 2, 3].map((level) => (
                      <BlockMenuItem
                        key={level}
                        icon="ic-tabler-heading-outline"
                        label={t("标题 {level}（H{level}）", { level })}
                        checked={activeBlock?.type === "heading" && activeBlock.level === level}
                        onSelect={() => applyTransform(`heading-${level}` as BlockTransform, true)}
                      />
                    ))}
                  </div>
                </div>
                <BlockMenuItem
                  icon="ic-tabler-code-outline"
                  label={t("代码块")}
                  checked={activeBlock?.type === "code"}
                  onSelect={() => applyTransform("code", false)}
                />
                <BlockMenuItem
                  icon="ic-tabler-blockquote-outline"
                  label={t("引用")}
                  checked={activeBlock?.type === "quote"}
                  onSelect={() => applyTransform("quote", false)}
                />
                <BlockMenuItem
                  icon="ic-tabler-list-check-outline"
                  label={t("待办列表")}
                  checked={activeBlock?.type === "tasks"}
                  onSelect={() => applyTransform("tasks", false)}
                />
                <BlockMenuItem
                  icon="ic-tabler-list-outline"
                  label={t("无序列表")}
                  checked={activeBlock?.type === "list" && !activeBlock.ordered}
                  onSelect={() => applyTransform("ul", false)}
                />
                <BlockMenuItem
                  icon="ic-tabler-list-numbers-outline"
                  label={t("有序列表")}
                  checked={activeBlock?.type === "list" && activeBlock.ordered}
                  onSelect={() => applyTransform("ol", false)}
                />
              </div>
            </div>
            {formatToolCount > 0 ? (
              <>
                <span className="editor-tool-sep" aria-hidden="true" />
                <div className="editor-tool-group" role="group" aria-label={t("文字格式")}>
                  {renderFormatButtons(false)}
                </div>
              </>
            ) : null}
            {styleGroupVisible ? (
              <>
                {formatToolCount > 0 ? <span className="editor-tool-sep" aria-hidden="true" /> : null}
                <div className="editor-tool-group rt-style-group" role="group" aria-label={t("文字样式")}>
                  {renderStyleButtons(false)}
                </div>
              </>
            ) : null}
            {paragraphGroupVisible ? (
              <>
                {styleGroupVisible ? <span className="editor-tool-sep" aria-hidden="true" /> : null}
                <div className="editor-tool-group rt-paragraph-group" role="group" aria-label={t("列表与段落")}>
                  {renderParagraphButtons(false)}
                </div>
              </>
            ) : null}
            {insertGroupVisible ? (
              <>
                {paragraphGroupVisible ? <span className="editor-tool-sep" aria-hidden="true" /> : null}
                <div className="editor-tool-group editor-insert-group editor-link-anchor" role="group" aria-label={t("插入")}>
                  {renderInsertLinkButton(false)}
                  {renderInsertMovableButtons(false)}
                </div>
              </>
            ) : null}
            <span className="editor-overflow-spacer" aria-hidden="true" />
            {usesOverflow ? (
              <>
                <button
                  ref={overflowBtnRef}
                  className="editor-tool-button editor-icon-button editor-overflow-btn"
                  id="toolbarOverflowBtn"
                  type="button"
                  aria-label={t("更多编辑操作")}
                  aria-haspopup="dialog"
                  aria-expanded={overflowOpen}
                  title={t("更多编辑操作")}
                  onClick={(event) => {
                    if (!overflowOpen) placeOverflowMenu(event.currentTarget);
                    setOverflowOpen((open) => !open);
                    setBlockMenuOpen(false);
                    closeBlockHeadingSubmenuNow();
                    setMoreOpen(false);
                  }}
                >
                  <Icon name="ic-tabler-dots-outline" />
                </button>
                <div
                  className={`popover toolbar-more-menu${overflowOpen && tableSizePicker?.nested ? " has-table-submenu" : ""}`}
                  id="toolbarMoreMenu"
                  role="dialog"
                  aria-label={t("更多编辑操作")}
                  hidden={!overflowOpen}
                  style={{
                    left: overflowPosition.left,
                    top: overflowPosition.top,
                    maxHeight: overflowPosition.maxHeight,
                  }}
                >
                  {renderOverflowMenuGroups()}
                  {overflowOpen && tableSizePicker?.nested && overflowedToolIds.has("insertTable") ? (
                    <TableSizePicker
                      nested
                      trigger={tableSizePicker.trigger}
                      position={tableSizePicker.position}
                      onPick={(rows, cols) => {
                        setTableSizePicker(null);
                        insertTableWithSize(rows, cols);
                      }}
                      onClose={(restoreFocus) => closeTableSizePicker({ restoreFocus: restoreFocus === true })}
                    />
                  ) : null}
                </div>
              </>
            ) : null}
          </div>

          <div className="editor-actions">
            <div
              className="mode-switch"
              role="tablist"
              aria-label={t("编辑器模式")}
              style={{ "--segment-count": 2, "--segment-index": mode === "edit" ? 0 : 1 } as CSSProperties}
            >
              <span className="segment-indicator" aria-hidden="true" />
              <button
                className={`mode-btn${mode === "edit" ? " is-active" : ""}`}
                type="button"
                role="tab"
                aria-selected={mode === "edit"}
                data-mode="edit"
                title={t("编辑")}
                tabIndex={mode === "edit" ? 0 : -1}
                onClick={() => {
                  onModeChange("edit");
                }}
              >
                <Icon name="ic-tabler-pencil-outline" />
                <span>{t("编辑")}</span>
              </button>
              <button
                className={`mode-btn${mode === "read" ? " is-active" : ""}`}
                type="button"
                role="tab"
                aria-selected={mode === "read"}
                data-mode="read"
                title={t("阅读")}
                tabIndex={mode === "read" ? 0 : -1}
                onClick={() => {
                  onModeChange("read");
                }}
              >
                <Icon name="ic-tabler-eye-outline" />
                <span>{t("阅读")}</span>
              </button>
            </div>
            <button
              className="icon-btn utility-toggle"
              id="utilityToggle"
              type="button"
              aria-label={
                contextDisabled
                  ? t("窗口较窄，暂时无法显示附加功能")
                  : showUtility
                    ? t("关闭附加功能，回到脉络面板")
                    : t("打开附加功能")
              }
              aria-pressed={contextDisabled ? false : showUtility}
              aria-controls="utilityPane"
              aria-disabled={contextDisabled || undefined}
              title={
                contextDisabled
                  ? t("窗口较窄，暂时无法显示附加功能")
                  : showUtility
                    ? t("关闭附加功能，回到脉络")
                    : t("附加功能：当前笔记的排版")
              }
              disabled={contextDisabled}
              onClick={() => {
                if (contextDisabled) return;
                onToggleUtility();
              }}
            >
              <Icon name="ic-vein-sliders" />
            </button>
            <button
              className="icon-btn"
              id="contextToggle"
              type="button"
              aria-label={
                contextDisabled
                  ? t("窗口较窄，暂时无法显示脉络面板")
                  : showUtility
                    ? t("切换到脉络面板")
                    : showContext
                      ? t("隐藏脉络面板")
                      : t("显示脉络面板")
              }
              aria-pressed={contextDisabled ? false : showContext && !showUtility}
              aria-disabled={contextDisabled || undefined}
              title={
                contextDisabled
                  ? t("窗口较窄，暂时无法显示脉络面板")
                  : showUtility
                    ? t("切换到脉络面板")
                    : showContext
                      ? t("隐藏脉络面板")
                      : t("显示脉络面板")
              }
              disabled={contextDisabled}
              onClick={() => {
                if (contextDisabled) return;
                onToggleContext();
              }}
            >
              <svg className="panel-glyph" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3.25" y="4.25" width="17.5" height="15.5" rx="3.5" />
                <path d="M14.75 4.75v14.5" />
                <path d="M7 9h4M7 12.5h2.5" />
              </svg>
            </button>
            <button
              className="icon-btn"
              id="moreBtn"
              type="button"
              aria-label={t("更多笔记操作")}
              aria-expanded={moreOpen}
              aria-controls="moreMenu"
              title={t("更多操作")}
              onClick={() => {
                setMoreOpen((open) => !open);
                setBlockMenuOpen(false);
                closeBlockHeadingSubmenuNow();
                setOverflowOpen(false);
              }}
            >
              <Icon name="ic-tabler-dots-outline" />
            </button>
          </div>
        </header>

        <div className="doc-scroller" id="docScroller" tabIndex={-1} ref={scrollerRef}>
          <article className="sheet" id="sheet">
            <Editable
              key={`${note.id}-title-${mode}-${epoch}`}
              as="h1"
              className="doc-title"
              initialHtml={escapeHtml(note.title)}
              editable={mode === "edit"}
              placeholder={t("未命名笔记")}
              ariaLabel={t("笔记标题")}
              onInput={(_, text) => handleTitleInput(text)}
              onFocus={() => {
                const first = note.blocks[0];
                if (first) setActiveBlockId(first.id);
              }}
              onKeyDown={(event) => {
                if (isComposingKeyboardEvent(event)) return;
                const mod = event.ctrlKey || event.metaKey;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  const first = noteRef.current.blocks[0];
                  if (first) {
                    setActiveBlockId(first.id);
                    const target = focusTargetForBlock(first, "start");
                    focusTargetFor(target);
                  }
                } else if (mod && event.key.toLowerCase() === "z") {
                  event.preventDefault();
                  applyHistory(event.shiftKey ? "redo" : "undo");
                }
              }}
            />

            <div
              className={`blocks${customSelection ? " is-custom-selection" : ""}`}
              id="blocks"
              ref={blocksRef}
              aria-label={t("正文")}
              onContextMenu={handleBlocksContextMenu}
              onPointerDown={beginBlocksPointerDown}
          onPointerOver={handleBlocksPointerOver}
          onPointerMove={handleBlocksPointerMove}
              onPointerOut={handleBlocksPointerOut}
              onClick={(event) => {
                const target = event.target as Element | null;
                const link = target?.closest<HTMLAnchorElement>("a.wikilink");
                if (!link) return;
                const openInNewTab = event.ctrlKey || event.metaKey;
                if (mode === "read" || openInNewTab) {
                  event.preventDefault();
                  openExistingWikilink(link, openInNewTab);
                  return;
                }
                // Edit mode plain click stays inline: the anchor has no href at
                // this point, so the browser places the caret inside its text.
                // The hover toolbar exposes open/edit/copy/remove.
                showLinkHoverBar(link);
              }}
            >
              {note.blocks.map((block) => {
                const active = block.id === activeBlockId;
                const styleable = Boolean(rich.canStyleBlock?.(block));
                const richIndent = styleable
                  ? Math.max(0, Math.min(4, Number((block as { indent?: number }).indent) || 0))
                  : 0;
                const richLineHeight = styleable
                  ? ((rich.normalizeLineHeight?.((block as { lineHeight?: number }).lineHeight) as number | null) ?? null)
                  : null;
                const richStyle = {
                  ...(richIndent > 0 ? { "--rt-indent": String(richIndent) } : {}),
                  ...(richLineHeight ? { "--rt-line-height": String(richLineHeight) } : {}),
                } as CSSProperties;
                return (
                  <div
                    className={`block-unit${active ? " is-editing" : ""}`}
                    data-block-id={block.id}
                    data-block-type={block.type}
                    data-rt-indent={richIndent > 0 ? String(richIndent) : undefined}
                    data-rt-line-height={richLineHeight ? String(richLineHeight) : undefined}
                    style={Object.keys(richStyle).length ? richStyle : undefined}
                    key={block.id}
                  >
                    <div className="block-rail">
                      <button
                        className="block-handle"
                        type="button"
                        aria-label={t("块快捷操作：{label}", { label: blockMeta(block).handleLabel })}
                        aria-haspopup="menu"
                        aria-expanded={context?.blockId === block.id}
                        aria-controls={context?.blockId === block.id ? "editorContextMenu" : undefined}
                        title={t("块快捷操作（拖动可排序）")}
                        onPointerDown={(event) => beginHandlePointerDown(event, block.id)}
                        onClick={(event) => handleBlockHandleClick(event, block.id)}
                      >
                        <Icon name="ic-tabler-grip-vertical-outline" />
                      </button>
                    </div>
                    <BlockContent
                      block={block}
                    editable={mode === "edit"}
                    epoch={epoch + (mode === "read" ? 100_000 : 0)}
                    orderedStart={orderedListStarts.get(block.id)}
                    listMarkers={richListMarkers.get(block.id)}
                    handlers={blockHandlers}
                    />
                  </div>
                );
              })}
            </div>
          </article>
        </div>

        <footer className="doc-footer">
          <div
            className={`save-state${dirty ? " is-dirty" : ""}`}
            aria-live="polite"
            title={persistedToDisk ? t("自动保存会写入本地 vault 的 Markdown 文件（经 vein-core 校验 revision 并原子写入）。") : t("演示模式：自动保存只更新当前进程内的界面快照，不会写入磁盘或真实 vault。")}
          >
            <span className="state-dot" aria-hidden="true" />
            <span>
              {dirty
                ? note.title.trim()
                  ? persistedToDisk
                    ? t("正在自动保存到本地 Markdown…")
                    : t("正在自动保存到界面演示快照（未写盘）…")
                  : persistedToDisk
                    ? t("填写标题后自动保存到本地 Markdown")
                    : t("填写标题后自动保存到界面演示快照（未写盘）")
                : persistedToDisk
                  ? t("已保存到本地 Markdown")
                  : t("已保存到本地界面演示快照（未写盘）")}
            </span>
          </div>
          <div className="doc-meta">
            <span>{t("约 {count} 字", { count: characterCount })}</span>
            <span className="meta-dot" aria-hidden="true">·</span>
            <span>{t("约 {minutes} 分钟", { minutes: Math.max(1, Math.ceil(characterCount / 360)) })}</span>
          </div>
        </footer>

        <div className="popover more-menu" id="moreMenu" role="menu" aria-label={t("更多笔记操作")} hidden={!moreOpen}>
          <button className="menu-item" type="button" role="menuitem" onClick={() => { setMoreOpen(false); onOpenNoteInfo?.(); }}>
            <Icon name="ic-tabler-info-circle-outline" /><span className="menu-label">{t("笔记信息与时效")}</span>
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              onSaveNow();
            }}
          >
            <Icon name="ic-tabler-file-check-outline" /><span className="menu-label">{t("保存当前修改")}</span>
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              copyAllMarkdown();
            }}
          >
            <Icon name="ic-tabler-copy-outline" /><span className="menu-label">{t("复制 Markdown")}</span>
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              exportHtmlFile();
            }}
          >
            <Icon name="ic-tabler-download-outline" /><span className="menu-label">{t("导出为独立 HTML")}</span>
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              onResetNote();
            }}
          >
            <Icon name="ic-tabler-arrow-back-up-outline" /><span className="menu-label">{t("还原到上次保存")}</span>
          </button>
          <div className="menu-separator" role="separator" />
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              onOpenTrustReview?.();
            }}
          >
            <Icon name="ic-tabler-shield-exclamation-outline" /><span className="menu-label">{t("信任状态…")}</span>
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              onReloadFromDisk();
            }}
          >
            <Icon name="ic-tabler-arrow-up-outline" /><span className="menu-label">{t("从磁盘重新加载")}</span>
          </button>
          <button className="menu-item" type="button" role="menuitem" onClick={() => { setMoreOpen(false); onOpenMove?.(); }}>
            <Icon name="ic-tabler-pencil-outline" /><span className="menu-label">{t("重命名 / 移动…")}</span>
          </button>
          <div className="menu-separator" role="separator" />
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreOpen(false);
              if (onArchiveNote) onArchiveNote();
              else onToast(t("请在左侧笔记行使用归档按钮"));
            }}
          >
            <Icon name="ic-vein-archive-outline" /><span className="menu-label">{t("归档（移出笔记树）")}</span>
          </button>
          <button className="menu-item" type="button" role="menuitem" onClick={() => { setMoreOpen(false); onAdoptNote?.(); }}>
            <Icon name="ic-tabler-file-check-outline" /><span className="menu-label">{t("纳管（保留原文）")}</span>
          </button>
          <button className="menu-item" type="button" role="menuitem" onClick={() => { setMoreOpen(false); onTakeOverLease?.(); }}>
            <Icon name="ic-tabler-lock-outline" /><span className="menu-label">{t("接管 AI 租约")}</span>
          </button>
        </div>
      </main>

      <aside
        className={`context${showContext ? "" : " context-off"}`}
        id="context"
        aria-label={showUtility ? t("附加功能") : t("笔记脉络")}
        aria-hidden={!showContext}
      >
        <div className="rail-card context-card" id="contextCard" hidden={showUtility}>
          <div className="context-head">
            <div className="context-title">
              <span>{t("脉络")}</span>
              <span className="context-count">{t("{count} 节", { count: headings.length })}</span>
            </div>
          </div>
          <div className="context-tabs" role="tablist" aria-label={t("脉络内容")} style={contextStyle}>
            <span className="segment-indicator" aria-hidden="true" />
            <button className={`context-tab${contextTab === "outline" ? " is-active" : ""}`} type="button" role="tab" aria-selected={contextTab === "outline"} tabIndex={contextTab === "outline" ? 0 : -1} onClick={() => onContextTabChange("outline")}>{t("大纲")}</button>
            <button className={`context-tab${contextTab === "links" ? " is-active" : ""}`} type="button" role="tab" aria-selected={contextTab === "links"} tabIndex={contextTab === "links" ? 0 : -1} onClick={() => onContextTabChange("links")}>
              {t("反向链接")} <span className="tab-count">{backlinkSourceCount}</span>
            </button>
          </div>
          <div className="context-panel" id="outlinePanel" role="tabpanel" hidden={contextTab !== "outline"}>
            <nav
              className="outline-list"
              aria-label={t("本文大纲")}
              ref={outlineListRef}
              onPointerOver={handleOutlinePointerOver}
              onPointerOut={handleOutlinePointerOut}
              onFocus={handleOutlineFocus}
              onBlur={handleOutlineBlur}
            >
              {headings.length ? (
                headings.map((heading) => (
                  <button
                    className={`outline-item${heading.id === activeHeading ? " is-active" : ""}`}
                    type="button"
                    data-target={heading.id}
                    aria-current={heading.id === activeHeading ? "location" : "false"}
                    key={heading.id}
                    onClick={() => {
                      onActiveHeadingChange(heading.id);
                      unitFor(heading.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                  >
                    <span className="outline-item-label">
                      <span className="outline-item-travel">
                        {heading.text.trim() || t("无标题小节")}
                      </span>
                    </span>
                  </button>
                ))
              ) : (
                <p className="outline-empty">{t("还没有小节标题。写下「## 标题」，或在正文输入 / 插入标题块，它就会出现在这里。")}</p>
              )}
            </nav>
          </div>
          <div className="context-panel links-panel" id="linksPanel" role="tabpanel" hidden={contextTab !== "links"}>
            <p className="panel-caption">{backlinkSourceCount ? t("有 {count} 篇笔记提到了这里", { count: backlinkSourceCount }) : t("还没有笔记提到这里")}</p>
            <div>
              {note.backlinks.map((item) => (
                <button
                  className="backlink"
                  type="button"
                  aria-label={t("打开来源笔记：{source}", { source: item.source })}
                  title={
                    item.target != null
                      ? t("点击定位到来源笔记中的链接位置；Ctrl/⌘+点击在新标签页打开")
                      : t("打开来源笔记；Ctrl/⌘+点击在新标签页打开")
                  }
                  key={`${item.sourceId ?? item.source}-${item.occurrence ?? 0}-${item.type}-${item.quote}`}
                  onClick={(event) => onOpenBacklink(item, event.ctrlKey || event.metaKey)}
                >
                  <div className="backlink-top"><span className="backlink-source">{backlinkSourceLabel(item.source)}</span><span className="backlink-type">{backlinkTypeLabel(item.type)}</span></div>
                  <p className="backlink-quote">{item.quote}</p>
                  <p className="backlink-context">{backlinkContextLabel(item.context)}</p>
                </button>
              ))}
            </div>
          </div>
          <div className="context-spacer" />
        </div>
        <UtilityPane
          noteStyle={noteStyle}
          localOverrides={noteStyleOverrides}
          onChange={onNoteStyleChange}
          onResetField={onNoteStyleReset}
          hidden={!showUtility}
        />
      </aside>

      {slash ? (
        <SlashMenu
          position={slash.position}
          commands={slashCommands}
          selected={slashSelected}
          onHover={(index) => {
            const current = slashRef.current;
            if (!current) return;
            const next = { ...current, selected: index };
            slashRef.current = next;
            setSlash(next);
          }}
          onSelect={(commandId) => {
            applySlashCommand(commandId);
          }}
        />
      ) : null}

      {wiki ? (
        <WikiLinkMenu
          position={wiki.position}
          candidates={wikiCandidatesList}
          selected={wikiSelected}
          onHover={(index) => {
            const current = wikiRef.current;
            if (!current) return;
            const next = { ...current, selected: index };
            wikiRef.current = next;
            setWiki(next);
          }}
          onSelect={(noteId) => {
            commitWikiLink(noteId);
          }}
        />
      ) : null}

      {codeOptions && codeOptionsBlock ? (
        <CodeOptionsMenu
          kind={codeOptions.kind === "more" ? "more" : "language"}
          position={codeOptions.position}
          block={codeOptionsBlock}
          onPickLanguage={(language) => updateCodeOption({ language })}
          onToggleWrap={() => toggleCodeFeature("wrap")}
          onToggleLineNumbers={() => toggleCodeFeature("lineNumbers")}
          onToggleAutoIndent={() => toggleCodeFeature("autoIndent")}
          onToggleShowTitle={() => toggleCodeFeature("showTitle")}
          onPickFontSize={pickCodeFontSize}
        />
      ) : null}

      {codeOptions?.kind === "table" && tableOptionsBlock ? (
        <TableOptionsMenu
          position={codeOptions.position}
          block={tableOptionsBlock}
          onToggleHeaderRow={() =>
            updateTableStyle(codeOptions.blockId, { headerRow: tableOptionsBlock.headerRow === false })
          }
          onToggleHeaderCol={() =>
            updateTableStyle(codeOptions.blockId, { headerCol: tableOptionsBlock.headerCol !== true })
          }
          onPickScheme={(scheme: TableScheme) => updateTableStyle(codeOptions.blockId, { scheme })}
        />
      ) : null}

      {tableSizePicker && !tableSizePicker.nested ? (
        <TableSizePicker
          position={tableSizePicker.position}
          onPick={(rows, cols) => {
            setTableSizePicker(null);
            insertTableWithSize(rows, cols);
          }}
          onClose={(restoreFocus) => closeTableSizePicker({ restoreFocus: restoreFocus === true })}
        />
      ) : null}

      {context && contextBlock ? (
        <EditorContextMenu state={context} block={contextBlock} onClose={() => setContext(null)} onAction={handleContextAction} />
      ) : null}

      {selectionMenu && mode === "edit" ? (
        <SelectionToolbar
          position={selectionMenu.position}
          pressed={selectionMenu.pressed}
          onFormat={(format: InlineFormat) => runInline(format)}
          onLink={() => openLinkPopover()}
          onClear={() => runInline("clear")}
        />
      ) : null}

      {secretHover && mode === "edit" && !editSecret && !secretInsert
        ? createPortal(
            <div
              className="popover link-hover-bar secret-hover-bar"
              id="secretHoverBar"
              role="toolbar"
              aria-label={t("加密内容操作")}
              ref={secretHoverBarRef}
              style={{ left: secretHover.left, top: secretHover.top }}
              onPointerDown={(event) => event.preventDefault()}
              onPointerEnter={handleSecretHoverBarEnter}
              onPointerLeave={handleSecretHoverBarLeave}
            >
              <button
                className="link-hover-btn"
                id="secretHoverEdit"
                type="button"
                aria-label={t("编辑加密内容")}
                title={t("编辑加密内容")}
                onClick={() => openEditSecretForm(secretHover.anchor)}
              >
                <Icon name="ic-tabler-pencil-outline" />
              </button>
              <button
                className="link-hover-btn"
                id="secretHoverRemove"
                type="button"
                aria-label={t("移除加密")}
                title={t("移除加密（解除加密并保留显示文本）")}
                onClick={() => removeSecretField(secretHover.anchor)}
              >
                <Icon name="ic-tabler-link-off-outline" />
              </button>
            </div>,
            document.body,
          )
        : null}

      {secretRead && mode === "read" ? (
        <SecretReadPreview
          key={secretRead.token}
          position={secretRead.position}
          block={secretRead.block}
          onPointerEnter={() => {
            secretReadOverPreviewRef.current = true;
            clearSecretReadHideTimer();
          }}
          onPointerLeave={(event) => {
            secretReadOverPreviewRef.current = false;
            const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
            if (related && secretReadRef.current?.field.contains(related)) {
              clearSecretReadHideTimer();
              return;
            }
            scheduleSecretReadHide();
          }}
        />
      ) : null}

      {linkHover && mode === "edit" && !editLink
        ? createPortal(
            <div
              className="popover link-hover-bar"
              id="linkHoverBar"
              role="toolbar"
              aria-label={t("链接操作")}
              ref={linkHoverBarRef}
              style={{ left: linkHover.left, top: linkHover.top }}
              onPointerDown={(event) => event.preventDefault()}
              onPointerEnter={handleLinkHoverBarEnter}
              onPointerLeave={handleLinkHoverBarLeave}
            >
              <button
                className="link-hover-btn"
                id="linkHoverOpen"
                type="button"
                aria-label={t("打开笔记")}
                title={t("打开笔记")}
                onClick={(event) => openExistingWikilink(linkHover.anchor, event.ctrlKey || event.metaKey)}
              >
                <Icon name="ic-tabler-external-link-outline" />
              </button>
              <button
                className="link-hover-btn"
                id="linkHoverEdit"
                type="button"
                aria-label={t("编辑链接")}
                title={t("编辑链接")}
                onClick={() => openEditLinkForm(linkHover.anchor)}
              >
                <Icon name="ic-tabler-pencil-outline" />
              </button>
              <button
                className="link-hover-btn"
                id="linkHoverCopy"
                type="button"
                aria-label={t("复制链接")}
                title={t("复制链接")}
                onClick={() => copyExistingWikilinkMarkdown(linkHover.anchor)}
              >
                <Icon name="ic-tabler-copy-outline" />
              </button>
              <button
                className="link-hover-btn"
                id="linkHoverRemove"
                type="button"
                aria-label={t("移除链接")}
                title={t("移除链接")}
                onClick={() => removeExistingWikilink(linkHover.anchor)}
              >
                <Icon name="ic-tabler-link-off-outline" />
              </button>
            </div>,
            document.body,
          )
        : null}

      {linkInsert ? (
        <LinkEditForm
          key="insert-link"
          variant="insert"
          position={linkInsert.position}
          notes={Object.values(allNotes)}
          currentNoteId={note.id}
          initialLabel={linkInsert.selectedText || t("链接")}
          initialTargetValue=""
          initialTargetTitle=""
          initialFocus={linkInsert.selectedText ? "label" : "target"}
          onSave={saveInsertLink}
          onClose={closeLinkPopover}
          onDraftChange={syncInsertLinkDraft}
          validateDraft={validateInsertLinkRange}
        />
      ) : null}

      {editLink ? (
        <LinkEditForm
          variant="edit"
          position={editLink.position}
          notes={Object.values(allNotes)}
          currentNoteId={note.id}
          initialLabel={editLink.initialLabel}
          initialTargetValue={editLink.initialTargetValue}
          initialTargetTitle={editLink.initialTargetTitle}
          onSave={saveEditLinkForm}
          onClose={closeEditLinkForm}
          onDraftChange={syncEditLinkDraft}
        />
      ) : null}

      {secretInsert ? (
        <SecretInsertForm
          position={secretInsert.position}
          initialDisplay={secretInsert.initialDisplay}
          onSubmit={submitSecretInsert}
          onClose={closeSecretInsertPopover}
          onDisplayChange={syncSecretInsertDraftLabel}
          onBusyChange={(busy) => {
            secretInsertBusyRef.current = busy;
          }}
        />
      ) : null}

      {editSecret ? (
        <SecretEditForm
          position={editSecret.position}
          block={editSecret.block}
          onSave={saveEditSecretForm}
          onClose={closeEditSecretForm}
          onBusyChange={(busy) => {
            secretEditBusyRef.current = busy;
          }}
        />
      ) : null}

      {renderRichMenu()}

      {dragging
        ? createPortal(
            <span
              className="block-drop-indicator"
              aria-hidden="true"
              style={{ left: dragging.left, top: dragging.top, width: dragging.width }}
            />,
            document.body,
          )
        : null}

      {dragRects.length > 0
        ? createPortal(
            <div className="editor-drag-overlay" aria-hidden="true">
              {dragRects.map((rect, index) => (
                <div
                  className="editor-drag-rect"
                  key={index}
                  style={{
                    left: `${rect.left}px`,
                    top: `${rect.top}px`,
                    width: `${rect.width}px`,
                    height: `${rect.height}px`,
                  }}
                />
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/* ───────────────────────── Small toolbar menu item components ───────────────────────── */

function BlockMenuItem({
  icon,
  label,
  checked,
  onSelect,
}: {
  icon: string;
  label: string;
  checked?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      className="menu-item"
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onSelect}
    >
      <Icon name={icon} />
      <span className="menu-label">{label}</span>
      <Icon name="ic-tabler-check-outline" className="icon menu-check" />
    </button>
  );
}

/** Marker symbol kept for bundlers that tree-shake uppercase helpers. */
const BLOCK_ACTIONS_MARKER: readonly string[] = ADD_MENU_ITEMS.map((item) => item.target);
void BLOCK_ACTIONS_MARKER;
