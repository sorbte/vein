import { ZERO_WIDTH } from "./dom";

export interface DragRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EditableClip {
  range: Range;
  startIn: boolean;
  endIn: boolean;
  full: boolean;
}

export interface NearestEditable {
  editable: HTMLElement;
  unit: HTMLElement;
  rect: DOMRect;
  y: number;
}

/** DOM text flattened with <br> and block wrappers represented as newlines. */
export function nodesPlainText(node: Node | null): string {
  if (!node) return "";
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replace(/\u00a0/g, " ");
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return "";
  if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === "BR") return "\n";
  return Array.from(node.childNodes).map((child) => nodesPlainText(child)).join("");
}

export function rangePlainText(range: Range): string {
  const holder = document.createElement("div");
  holder.appendChild(range.cloneContents());
  return nodesPlainText(holder);
}

export function elementOfNode(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

export function editableAncestor(node: Node, root: HTMLElement): HTMLElement | null {
  const element = elementOfNode(node)?.closest<HTMLElement>('[contenteditable="true"]');
  return element && root.contains(element) ? element : null;
}

export function selectionSpansEditables(range: Range | null, root: HTMLElement): boolean {
  if (!range || range.collapsed || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return false;
  }
  const startEditable = editableAncestor(range.startContainer, root);
  const endEditable = editableAncestor(range.endContainer, root);
  return Boolean(startEditable && endEditable && startEditable !== endEditable);
}

/**
 * Clip a document range to one contenteditable host. Whether each boundary
 * lies inside decides if the host is fully, partially, or not selected.
 */
export function clipRangeToElement(editable: HTMLElement, range: Range): EditableClip | null {
  if (!editable || !range || !range.intersectsNode(editable)) return null;
  const startIn = editable.contains(range.startContainer);
  const endIn = editable.contains(range.endContainer);
  const clipped = document.createRange();
  if (startIn) clipped.setStart(range.startContainer, range.startOffset);
  else if (!endIn) clipped.selectNodeContents(editable);
  else clipped.setStart(editable, 0);
  if (startIn) {
    if (endIn) clipped.setEnd(range.endContainer, range.endOffset);
    else clipped.setEnd(editable, editable.childNodes.length);
  } else if (endIn) {
    clipped.setEnd(range.endContainer, range.endOffset);
  }
  if (clipped.collapsed) return null;
  return { range: clipped, startIn, endIn, full: !startIn && !endIn };
}

/** Serialize a document range while dropping editor-only chrome from the clone. */
export function htmlFromRange(range: Range | null): string {
  if (!range || range.collapsed) return "";
  const holder = document.createElement("div");
  holder.appendChild(range.cloneContents());
  holder
    .querySelectorAll(".block-rail, .block-handle, .task-box, .block-code-head, .block-code-gutter, .block-code-highlight")
    .forEach((node) => node.remove());
  return holder.innerHTML;
}

export function sliceHtmlBetween(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
): string {
  try {
    const piece = document.createRange();
    piece.setStart(startNode, startOffset);
    piece.setEnd(endNode, endOffset);
    return htmlFromRange(piece);
  } catch {
    return "";
  }
}

/** Chromium (WebView2 included) caret location at viewport coordinates. */
export function caretRangeAtPoint(x: number, y: number): Range | null {
  const legacy = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof legacy.caretRangeFromPoint === "function") {
    return legacy.caretRangeFromPoint(x, y);
  }
  if (typeof legacy.caretPositionFromPoint === "function") {
    const position = legacy.caretPositionFromPoint(x, y);
    if (!position) return null;
    const range = document.createRange();
    range.setStart(position.offsetNode, position.offset);
    range.collapse(true);
    return range;
  }
  return null;
}

/** Per-line painted-text rectangles for a cross-block selection range. */
export function rangeTextRects(range: Range | null, root: HTMLElement): DragRect[] {
  const rects: DragRect[] = [];
  if (!range || range.collapsed) return rects;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const value = node.nodeValue ?? "";
    const parent = elementOfNode(node);
    if (
      value.trim() &&
      !parent?.closest(
        ".block-rail, .block-handle, .block-code-head, .block-code-gutter, .block-code-highlight, .task-box, .popover, button",
      ) &&
      range.intersectsNode(node)
    ) {
      try {
        if (range.startContainer !== node && range.comparePoint(node, 0) < 0) {
          node = walker.nextNode();
          continue;
        }
        if (range.endContainer !== node && range.comparePoint(node, value.length) > 0) {
          node = walker.nextNode();
          continue;
        }
      } catch {
        node = walker.nextNode();
        continue;
      }
      const startOffset = range.startContainer === node ? range.startOffset : 0;
      const endOffset = range.endContainer === node ? range.endOffset : value.length;
      if (endOffset > startOffset) {
        const piece = document.createRange();
        piece.setStart(node, startOffset);
        piece.setEnd(node, endOffset);
        for (const rect of piece.getClientRects()) {
          if (rect.width > 0.5 && rect.height > 0.5) {
            rects.push({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
          }
        }
      }
    }
    node = walker.nextNode();
  }
  return rects;
}

/** The nearest editable host when the pointer is between/outside blocks. */
export function nearestEditableAtPoint(x: number, y: number, root: HTMLElement): NearestEditable | null {
  let best: NearestEditable | null = null;
  let bestDistance = Infinity;
  for (const unit of Array.from(root.querySelectorAll<HTMLElement>(".block-unit"))) {
    const type = unit.dataset.blockType;
    if (type === "table" || type === "hr") continue;
    const editable = unit.querySelector<HTMLElement>('[data-editable="true"]');
    if (!editable) continue;
    const rect = editable.getBoundingClientRect();
    if (x < rect.left - 60 || x > rect.right + 60 || y < rect.top - 26 || y > rect.bottom + 26) continue;
    const distance = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { editable, unit, rect, y };
    }
  }
  return best;
}

export function stripEditorZeroWidth(value: string): string {
  return value.replaceAll(ZERO_WIDTH, "").replaceAll("\ufeff", "");
}

/** Normalized plain text for "range selects all text of this editable" checks. */
export function normalizedSelectionText(value: string): string {
  return stripEditorZeroWidth(value).replace(/\r\n?/g, "\n").replace(/\n+$/g, "");
}
