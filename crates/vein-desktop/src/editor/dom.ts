/** DOM + Selection helpers for the uncontrolled contentEditable surfaces. */

export const ZERO_WIDTH = "\u200b";

export function isEditableElement(node: Node | null | undefined): node is HTMLElement {
  if (!node) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return Boolean(el?.closest('[data-editable="true"]'));
}

export function closestEditable(node: Node | null | undefined): HTMLElement | null {
  if (!node) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return el?.closest<HTMLElement>('[data-editable="true"]') ?? null;
}

export function closestBlockUnit(node: Node | null | undefined): HTMLElement | null {
  if (!node) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return el?.closest<HTMLElement>(".block-unit") ?? null;
}

export function currentRange(): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  return selection.getRangeAt(0);
}

export function selectRange(range: Range): void {
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

export function collapseCaret(node: Node, offset: number): void {
  const range = document.createRange();
  try {
    range.setStart(node, offset);
  } catch {
    return;
  }
  range.collapse(true);
  selectRange(range);
}

/** Flatten a cloned range into text, turning <br> and block wrappers into newlines. */
export function rangeTextWithBreaks(range: Range): string {
  const fragment = range.cloneContents();
  const container = document.createElement("div");
  container.appendChild(fragment);
  container.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode("\n")));
  container.querySelectorAll("div, p, li").forEach((block) => {
    // Browsers occasionally wrap new lines in block elements.
    if (block.parentElement === container || block.parentElement?.parentElement === container) {
      block.prepend(document.createTextNode("\n"));
    }
  });
  return (container.textContent ?? "").replaceAll(ZERO_WIDTH, "").replace(/\u00a0/g, " ");
}

export function textBeforeCaret(editable: HTMLElement): string | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!range.collapsed || !editable.contains(range.startContainer)) return null;
  const before = document.createRange();
  try {
    before.selectNodeContents(editable);
    before.setEnd(range.startContainer, range.startOffset);
  } catch {
    return null;
  }
  return rangeTextWithBreaks(before);
}

/** Caret offset counted in raw DOM text characters (includes zero-width anchors). */
export function rawCaretOffset(editable: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return 0;
  const range = selection.getRangeAt(0);
  try {
    const before = document.createRange();
    before.selectNodeContents(editable);
    before.setEnd(range.startContainer, range.startOffset);
    return before.toString().length;
  } catch {
    return 0;
  }
}

export function textAfterCaret(editable: HTMLElement): string | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!range.collapsed || !editable.contains(range.startContainer)) return null;
  const after = document.createRange();
  try {
    after.selectNodeContents(editable);
    after.setStart(range.startContainer, range.startOffset);
  } catch {
    return null;
  }
  return rangeTextWithBreaks(after);
}

/** True on a trailing empty soft line produced by a previous in-block Enter. */
export function caretOnEmptySoftLine(editable: HTMLElement): boolean {
  const before = textBeforeCaret(editable);
  const after = textAfterCaret(editable);
  if (before === null || after === null) return false;
  if (!before.includes("\n")) return false;
  const currentLine = before.slice(before.lastIndexOf("\n") + 1);
  if (currentLine.replaceAll(ZERO_WIDTH, "").length > 0) return false;
  return after.replace(/[\s\u200b]+/g, "").length === 0;
}

export function caretAtStart(editable: HTMLElement): boolean {
  const before = textBeforeCaret(editable);
  return before !== null && before.replace(/[\s\u200b]+/g, "").length === 0;
}

export function caretAtEnd(editable: HTMLElement): boolean {
  const after = textAfterCaret(editable);
  return after !== null && after.replace(/[\s\u200b]+/g, "").length === 0;
}

export function rangeFromTextOffsets(editable: HTMLElement, start: number, end: number = start): Range {
  const range = document.createRange();
  let consumed = 0;
  let startSet = false;
  let endSet = false;
  const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue ?? "";
    const length = text.length;
    if (!startSet && start <= consumed + length) {
      range.setStart(node, Math.max(0, start - consumed));
      startSet = true;
    }
    if (startSet && end <= consumed + length) {
      range.setEnd(node, Math.max(0, end - consumed));
      endSet = true;
      break;
    }
    consumed += length;
    node = walker.nextNode();
  }
  if (!startSet || !endSet) {
    range.selectNodeContents(editable);
    if (endSet) range.collapse(false);
  }
  return range;
}

export function deleteEditableTextOffsets(editable: HTMLElement, start: number, end: number): boolean {
  if (!editable || end < start) return false;
  if (end === start) return true;
  const range = rangeFromTextOffsets(editable, start, end);
  if (range.collapsed) return false;
  range.deleteContents();
  const caret = document.createRange();
  caret.setStart(range.startContainer, range.startOffset);
  caret.collapse(true);
  selectRange(caret);
  return true;
}

export function insertHtmlAtRange(range: Range, html: string): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  const last = fragment.lastChild;
  range.deleteContents();
  range.insertNode(fragment);
  if (last) {
    const after = document.createRange();
    after.setStartAfter(last);
    after.collapse(true);
    selectRange(after);
  }
}

export function insertHtmlAtCaret(html: string): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  insertHtmlAtRange(range, html);
  return true;
}

export function insertTextAtCaret(text: string): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  if (!range.collapsed) range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  const after = document.createRange();
  after.setStartAfter(node);
  after.collapse(true);
  selectRange(after);
  return true;
}

export function placeCaret(element: HTMLElement, position: "start" | "end" = "end"): void {
  element.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(position === "start");
  selectRange(range);
}

export function caretRect(): DOMRect | null {
  const range = currentRange();
  if (!range) return null;
  const rect = range.getBoundingClientRect();
  if (rect && (rect.width > 0 || rect.height > 0)) return rect;
  if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
    const el = range.startContainer as HTMLElement;
    const child = el.childNodes[Math.min(range.startOffset, el.childNodes.length - 1)];
    if (child) {
      const childRect = (child.nodeType === Node.ELEMENT_NODE ? (child as HTMLElement) : child.parentElement)?.getBoundingClientRect();
      if (childRect) return childRect;
    }
    return el.getBoundingClientRect();
  }
  return range.startContainer.parentElement?.getBoundingClientRect() ?? null;
}

export function clampMenuPosition(anchor: { left: number; right: number; bottom: number; top: number }, width: number, height: number): { left: number; top: number; anchor: { left: number; right: number; bottom: number; top: number }; gap: number; align: "start" } {
  let left = anchor.left;
  left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8));
  let top = anchor.bottom + 6;
  if (top + height > window.innerHeight - 8) top = anchor.top - height - 6;
  top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - height - 8));
  return { left: Math.round(left), top: Math.round(top), anchor: { ...anchor }, gap: 6, align: "start" };
}

export function isComposingKeyboardEvent(event: { nativeEvent?: { isComposing?: boolean; keyCode?: number }; keyCode?: number }): boolean {
  return Boolean(event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229 || event.keyCode === 229);
}

/** Caret anchor for a fixed menu, derived from the current selection or an element. */
export function anchorFromCaret(editable: HTMLElement | null): { left: number; right: number; bottom: number; top: number } {
  const rect = caretRect();
  if (rect && editable && editable.contains(currentRange()?.startContainer ?? null)) {
    return { left: rect.left, right: rect.right, bottom: rect.bottom, top: rect.top };
  }
  const fallback = editable?.getBoundingClientRect();
  if (fallback) return { left: fallback.left, right: fallback.right, bottom: fallback.bottom, top: fallback.top };
  return { left: 24, right: 26, bottom: 96, top: 72 };
}
