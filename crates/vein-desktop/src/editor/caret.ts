import { rangeTextWithBreaks } from "./dom";

/**
 * Vertical caret travel between editable hosts. Browsers cannot move a caret
 * from one contenteditable element into its neighbour, so ArrowUp/ArrowDown on
 * the first/last visual line of a block (including each list/task item)
 * focuses the previous/next editable at the closest column. Table cells are
 * deliberately skipped (Tab/Enter keep owning table navigation).
 */

function visibleEditableSequence(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"]')).filter((el) => {
    if (el.getAttribute("contenteditable") !== "true") return false;
    if (!root.contains(el)) return false;
    if (el.closest("[hidden], [data-table-cell], table")) return false;
    return el.getClientRects().length > 0;
  });
}

function boundsOf(editable: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const range = document.createRange();
  range.selectNodeContents(editable);
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0.5 && rect.width > 0.5);
  if (rects.length) {
    return {
      top: Math.min(...rects.map((rect) => rect.top)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
      left: Math.min(...rects.map((rect) => rect.left)),
      right: Math.max(...rects.map((rect) => rect.right)),
    };
  }
  const rect = editable.getBoundingClientRect();
  const style = window.getComputedStyle(editable);
  const top = rect.top + (Number.parseFloat(style.paddingTop) || 0);
  const bottom = rect.bottom - (Number.parseFloat(style.paddingBottom) || 0);
  return { top, bottom: Math.max(top + 1, bottom), left: rect.left, right: rect.right };
}

function caretAtVerticalEdge(editable: HTMLElement, direction: "up" | "down", range: Range, caretRect: DOMRect): boolean {
  const bounds = boundsOf(editable);
  const hasCaret = caretRect && caretRect.height > 0.5;
  const clean = (value: string) => value.replace(/[\u200b\u200c\u200d\ufeff\r]/g, "");
  if (!editable.textContent!.replace(/[\u200b\u200c\u200d\ufeff\r\n]/g, "").length) return true;
  if (!hasCaret) {
    // Some programmatic collapses report an all-zero rect. Fall back to the
    // real text before/after the caret so travel still works after focus moves.
    const edge = document.createRange();
    try {
      if (direction === "up") {
        edge.selectNodeContents(editable);
        edge.setEnd(range.startContainer, range.startOffset);
      } else {
        edge.selectNodeContents(editable);
        edge.setStart(range.endContainer, range.endOffset);
      }
    } catch {
      return false;
    }
    return clean(rangeTextWithBreaks(edge)).replace(/\n/g, "") === "";
  }
  const tolerance = 3;
  return direction === "up" ? caretRect.top <= bounds.top + tolerance : caretRect.bottom >= bounds.bottom - tolerance;
}

function currentEditableCaret(root: HTMLElement): { range: Range; editable: HTMLElement } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const node = range.startContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  const editable = element?.closest<HTMLElement>('[contenteditable="true"]') ?? null;
  if (!editable || !root.contains(editable)) return null;
  if (editable.closest("[data-table-cell], table, [hidden]")) return null;
  return { range, editable };
}

/** Focus the vertically adjacent editable at the nearest column. */
export function moveCaretAcrossEditables(root: HTMLElement | null, direction: "up" | "down"): boolean {
  if (!root) return false;
  const current = currentEditableCaret(root);
  if (!current) return false;
  const { range, editable } = current;
  if (!range.collapsed) return false;
  const caretRect = range.getBoundingClientRect();
  if (!caretAtVerticalEdge(editable, direction, range, caretRect)) return false;
  const sequence = visibleEditableSequence(root);
  const index = sequence.indexOf(editable);
  if (index < 0) return false;
  const target = sequence[index + (direction === "down" ? 1 : -1)];
  if (!target) return false;
  target.focus({ preventScroll: false });
  const targetBounds = boundsOf(target);
  const sourceBounds = boundsOf(editable);
  const sourceLeft = caretRect && (caretRect.left || caretRect.width) ? caretRect.left : sourceBounds.left;
  const x = Math.min(Math.max(sourceLeft, targetBounds.left + 1), Math.max(targetBounds.left + 1, targetBounds.right - 1));
  const lineInset = Math.min(10, Math.max(2, (targetBounds.bottom - targetBounds.top) / 2));
  const y = direction === "down" ? targetBounds.top + lineInset : targetBounds.bottom - lineInset;
  let placed: Range | null = null;
  if (typeof document.caretRangeFromPoint === "function") {
    try {
      const hit = document.caretRangeFromPoint(x, y);
      if (hit && hit.collapsed && target.contains(hit.startContainer)) placed = hit;
    } catch {
      placed = null;
    }
  }
  if (!placed) {
    placed = document.createRange();
    placed.selectNodeContents(target);
    placed.collapse(direction === "down");
  }
  const selection = window.getSelection();
  if (!selection) return false;
  placed.collapse(true);
  selection.removeAllRanges();
  selection.addRange(placed);
  return true;
}

/**
 * Shift+Arrow at a real block boundary extends the selection into the
 * previous/next editable. Ordinary Shift+Arrow line navigation inside a
 * multi-line block stays native.
 */
export function extendSelectionAcrossAdjacentBlock(root: HTMLElement | null, direction: "up" | "down"): boolean {
  if (!root) return false;
  const current = currentEditableCaret(root);
  if (!current) return false;
  const { range, editable } = current;
  if (!range.collapsed) return false;
  const caretRect = range.getBoundingClientRect();
  if (!caretAtVerticalEdge(editable, direction, range, caretRect)) return false;
  const sequence = visibleEditableSequence(root);
  const index = sequence.indexOf(editable);
  if (index < 0) return false;
  const target = sequence[index + (direction === "down" ? 1 : -1)];
  if (!target) return false;
  const edge = document.createRange();
  edge.selectNodeContents(target);
  edge.collapse(direction !== "down");
  const extended = document.createRange();
  if (direction === "down") {
    extended.setStart(range.startContainer, range.startOffset);
    extended.setEnd(edge.startContainer, edge.startOffset);
  } else {
    extended.setStart(edge.startContainer, edge.startOffset);
    extended.setEnd(range.endContainer, range.endOffset);
  }
  if (extended.collapsed) return false;
  const selection = window.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(extended);
  return true;
}
