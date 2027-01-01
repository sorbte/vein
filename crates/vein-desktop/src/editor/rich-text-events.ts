// @ts-nocheck -- ported from the approved rich-text wireframe; DOM algorithms are kept close to the design source.
/* Input, IME and selection glue for the rich-text prototype. */
import { subscribeLocale, t } from "../i18n/core.ts";
(() => {
  "use strict";

  const RT = window.VeinRichText;
  if (!RT) return;

  let boundBlocks = null;
  let documentBound = false;
  let anchorObserver = null;
  let frame = 0;
  let internalTimer = 0;
  const ZERO_WIDTH_RE = /[\u200b\ufeff\u2060]/g;
  const ZERO_WIDTH_CHARACTERS = new Set(["\u200b", "\ufeff", "\u2060"]);
  const INLINE_BOUNDARY_WRAPPER = "strong, b, em, i, u, s, strike, del, sup, sub, span";
  const PROTECTED_INLINE_SELECTOR =
    "code.inline-code, a.wikilink, .vein-secret-field, .vein-secret-label, .block-rail, button, input, textarea, select";
  const BREAK_UNIT_SELECTOR =
    "br, hr, img, .vein-secret-field, .vein-secret-label, .block-rail, button, input, textarea, select";

  function clearCodeTyping(except = null) {
    if (!RT.core) return;
    for (const code of Array.from(RT.core.dom.blocks.querySelectorAll("code.inline-code"))) {
      if (code === except) continue;
      delete code.dataset.rtTyping;
    }
  }

  /**
   * Note links and encrypted fields get their own "caret is inside" state so
   * their capsule treatment is distinct from a user-painted font colour or
   * background. Only a selection contained by one entity marks it as active;
   * moving to ordinary text clears the marker immediately.
   */
  function syncInlineEntityEditingState() {
    const core = RT.core;
    if (!core?.dom?.blocks) return;
    const blocks = core.dom.blocks;
    let activeLink = null;
    let activeField = null;
    if (core.state.mode === "edit") {
      const focused = document.activeElement;
      const editable = focused instanceof Element ? focused.closest('[contenteditable="true"]') : null;
      if (editable && blocks.contains(editable)) {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (range && blocks.contains(range.startContainer) && blocks.contains(range.endContainer)) {
          const startElement = RT.elementOf(range.startContainer);
          const endElement = RT.elementOf(range.endContainer);
          if (startElement && endElement) {
            const startLink = startElement.closest?.("a.wikilink");
            if (startLink && startLink === endElement.closest?.("a.wikilink")) activeLink = startLink;
            const startField = startElement.closest?.(".vein-secret-field");
            if (startField && startField === endElement.closest?.(".vein-secret-field")) activeField = startField;
          }
        }
      }
    }
    for (const link of Array.from(blocks.querySelectorAll("a.wikilink"))) {
      if (link === activeLink) link.dataset.rtEditing = "1";
      else delete link.dataset.rtEditing;
    }
    for (const field of Array.from(blocks.querySelectorAll(".vein-secret-field"))) {
      if (field === activeField) field.dataset.rtEditing = "1";
      else delete field.dataset.rtEditing;
    }
  }

  function clearInlineEditAnchors(root = RT.core?.dom?.blocks) {
    if (!root) return;
    for (const anchor of Array.from(outsideCaretAnchors)) {
      if (root.contains(anchor)) {
        if ((anchor.nodeValue || "") === "\u200b") removeTrackedAnchorNode(anchor);
        else stripAnchorZeroWidth(anchor);
      } else {
        outsideCaretAnchors.delete(anchor);
      }
    }
    for (const anchor of Array.from(root.querySelectorAll(".rt-entity-icon, .rt-caret-anchor"))) {
      anchor.remove();
    }
  }

  /**
   * Chromium paints a caret at the inline start edge when the first text
   * position follows a generated ::before icon, even when that icon is
   * absolutely positioned. Give edit mode a real, non-editable icon lead-in
   * so the caret paints at the first glyph, after the chain/lock glyph, without
   * changing the label's text or the saved HTML. Inline code uses a zero-width
   * version of the same lead-in so its caret starts after the left padding.
   */
  function ensureInlineAnchorFirst(host, className) {
    const anchors = Array.from(host.children).filter((child) => child.classList.contains(className));
    let anchor = anchors.shift() || null;
    for (const extra of anchors) extra.remove();
    if (!anchor) {
      anchor = document.createElement("span");
      anchor.className = className;
      anchor.setAttribute("contenteditable", "false");
      anchor.setAttribute("aria-hidden", "true");
    }
    if (host.firstChild !== anchor) host.insertBefore(anchor, host.firstChild);
    return anchor;
  }

  function syncInlineEditAnchors() {
    const core = RT.core;
    if (!core || core.state.mode !== "edit") return;
    const blocks = core.dom.blocks;
    for (const anchor of Array.from(blocks.querySelectorAll(".rt-entity-icon, .rt-caret-anchor"))) {
      const parent = anchor.parentElement;
      if (anchor.classList.contains("rt-entity-icon")) {
        if (!parent?.matches("a.wikilink")) anchor.remove();
      } else if (!parent?.matches("code.inline-code")) {
        anchor.remove();
      }
    }
    for (const host of Array.from(blocks.querySelectorAll("a.wikilink"))) {
      ensureInlineAnchorFirst(host, "rt-entity-icon");
    }
    for (const code of Array.from(blocks.querySelectorAll("code.inline-code"))) {
      // The zero-width real lead-in makes Chromium paint the caret after the
      // code pill's left padding instead of at its outer edge. It contributes
      // no width, height or text content of its own.
      ensureInlineAnchorFirst(code, "rt-caret-anchor");
    }
  }

  function codeAtCaretTail() {
    const code = codeAtCaret();
    if (!code) return null;
    const selection = window.getSelection();
    const range = selection.getRangeAt(0);
    try {
      const tail = document.createRange();
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEndAfter(code);
      const remainder = tail.toString().replace(/[\u200b\ufeff\u00a0\s]/g, "");
      return remainder ? null : code;
    } catch (_error) {
      return null;
    }
  }

  function codeAtCaret() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return null;
    const element = RT.elementOf(range.startContainer);
    const code = element?.closest?.("code.inline-code");
    if (!code || !RT.core?.dom.blocks.contains(code)) return null;
    return code;
  }

  function moveCaretAfterCode(code) {
    placeOutsideCaretAfterCapsule(code);
  }

  const INLINE_CAPSULE_SELECTOR = "a.wikilink, code.inline-code, .vein-secret-field";
  const outsideCaretAnchors = new Set();
  let outsideAnchorComposing = false;

  /**
   * Chromium canonicalizes both (followingText, 0) and (parent, childIndexAfter)
   * to the end of the preceding inline capsule: DOM Selection reports the
   * outside node, while the painted caret bar lands inside the capsule and
   * ArrowLeft starts from inside it. A transient zero-width text node after the
   * capsule with the caret at offset 1 paints outside, before the next glyph.
   */
  function placeOutsideCaretAfterCapsule(capsule) {
    if (!capsule?.isConnected) return false;
    const parent = capsule.parentNode;
    const editable = capsule.closest('[contenteditable="true"]');
    if (!parent || !editable) return false;
    pruneOutsideCaretAnchors();
    const next = capsule.nextSibling;
    let anchor = null;
    if (next && outsideCaretAnchors.has(next) && next.nodeType === Node.TEXT_NODE) {
      anchor = next;
    } else {
      anchor = document.createTextNode("\u200b");
      parent.insertBefore(anchor, next);
      outsideCaretAnchors.add(anchor);
    }
    const range = document.createRange();
    range.setStart(anchor, 1);
    range.collapse(true);
    editable.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    RT.core.state.editorSelection = { editable, range: range.cloneRange() };
    syncInlineEntityEditingState();
    clearCodeTyping();
    return true;
  }

  function removeTrackedAnchorNode(anchor) {
    outsideCaretAnchors.delete(anchor);
    if (!anchor.isConnected) return;
    const parent = anchor.parentNode;
    const selection = window.getSelection();
    let mapped = null;
    if (selection?.rangeCount === 1) {
      const live = selection.getRangeAt(0);
      const index = Array.prototype.indexOf.call(parent.childNodes, anchor);
      const startOffset =
        live.startContainer === parent ? (live.startOffset > index ? live.startOffset - 1 : live.startOffset) : live.startOffset;
      const endOffset =
        live.endContainer === parent ? (live.endOffset > index ? live.endOffset - 1 : live.endOffset) : live.endOffset;
      mapped = { startNode: live.startContainer, startOffset, endNode: live.endContainer, endOffset };
    }
    anchor.remove();
    if (selection && mapped) {
      try {
        selection.setBaseAndExtent(mapped.startNode, mapped.startOffset, mapped.endNode, mapped.endOffset);
      } catch (_error) {}
    }
    if (selection?.rangeCount && RT.core) {
      const current = selection.getRangeAt(0);
      const editable = RT.elementOf(current.startContainer)?.closest?.('[contenteditable="true"]');
      if (editable) RT.core.state.editorSelection = { editable, range: current.cloneRange() };
    }
  }

  function stripAnchorZeroWidth(anchor) {
    outsideCaretAnchors.delete(anchor);
    const value = anchor.nodeValue || "";
    if (!value.includes("\u200b")) return;
    const cleaned = value.replaceAll("\u200b", "");
    const selection = window.getSelection();
    if (cleaned.length) {
      let mapped = null;
      if (selection?.rangeCount === 1) {
        const live = selection.getRangeAt(0);
        const mapOffset = (node, offset) => ({
          node,
          offset:
            node === anchor
              ? Math.max(0, Math.min(cleaned.length, offset - (value.slice(0, offset).split("\u200b").length - 1)))
              : offset,
        });
        if (live.startContainer === anchor || live.endContainer === anchor) {
          mapped = {
            start: mapOffset(live.startContainer, live.startOffset),
            end: mapOffset(live.endContainer, live.endOffset),
          };
        }
      }
      anchor.nodeValue = cleaned;
      if (mapped && selection) {
        try {
          selection.setBaseAndExtent(mapped.start.node, mapped.start.offset, mapped.end.node, mapped.end.offset);
        } catch (_error) {}
        const editable = anchor.parentElement?.closest('[contenteditable="true"]');
        if (editable && RT.core && selection.rangeCount) {
          RT.core.state.editorSelection = { editable, range: selection.getRangeAt(0).cloneRange() };
        }
      }
      return;
    }
    removeTrackedAnchorNode(anchor);
  }

  function pruneOutsideCaretAnchors() {
    // Never touch live DOM or selection while an IME composition is active:
    // preedit text lives inside these nodes and rewriting it breaks the
    // browser's composition range (committed text then duplicates preedit).
    if (outsideAnchorComposing) return;
    const selection = window.getSelection();
    for (const anchor of Array.from(outsideCaretAnchors)) {
      if (!anchor.isConnected) {
        outsideCaretAnchors.delete(anchor);
        continue;
      }
      const liveRange = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
      const stillCaretHere = Boolean(
        liveRange?.collapsed && liveRange.startContainer === anchor && liveRange.startOffset === 1
      );
      const value = anchor.nodeValue || "";
      if (!stillCaretHere) {
        if (value === "\u200b") {
          const capsule = anchor.previousSibling;
          const editable = capsule?.closest?.('[contenteditable="true"]');
          // ArrowRight / Home or a click can land on (nextText, 0) or (parent,
          // indexAfterCapsule): DOM-outside coordinates that Chromium paints
          // inside the capsule. Keep the outside anchor for that exact spot.
          if (
            editable &&
            capsule &&
            capsuleAtOutsideStartOfRange(liveRange, editable) === capsule
          ) {
            if (selection && (liveRange.startContainer !== anchor || liveRange.startOffset !== 1)) {
              try {
                selection.setBaseAndExtent(anchor, 1, anchor, 1);
              } catch (_error) {}
            }
          } else {
            removeTrackedAnchorNode(anchor);
          }
        } else {
          stripAnchorZeroWidth(anchor);
        }
        continue;
      }
      if (value !== "\u200b" && !outsideAnchorComposing) {
        stripAnchorZeroWidth(anchor);
      }
    }
  }

  function capsuleAtOutsideStartOfRange(range, editable) {
    if (!range?.collapsed) return null;
    const container = range.startContainer;
    if (container.nodeType === Node.TEXT_NODE) {
      if (range.startOffset !== 0) return null;
      return inlineCapsuleBeforeText(container, editable);
    }
    if (container.nodeType !== Node.ELEMENT_NODE) return null;
    let previous = container.childNodes[range.startOffset - 1] || null;
    while (
      previous &&
      previous.nodeType === Node.TEXT_NODE &&
      !(previous.nodeValue || "").replace(ZERO_WIDTH_RE, "")
    ) {
      previous = previous.previousSibling;
    }
    return previous?.matches?.(INLINE_CAPSULE_SELECTOR) && editable.contains(previous) ? previous : null;
  }

  /**
   * Backspace from the outside anchor before the next glyph moves the caret
   * into the capsule tail and lets Chromium's native Backspace delete there, so
   * deletion happens exactly where the caret subsequently sits (never a silent
   * no-op and never editing a capsule while the caret paints outside).
   */
  function backspaceFromOutsideAnchor(anchor) {
    const capsule = anchor.previousSibling;
    if (!capsule || !capsule.matches?.(INLINE_CAPSULE_SELECTOR)) return false;
    outsideCaretAnchors.delete(anchor);
    anchor.remove();
    const walker = document.createTreeWalker(capsule, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const value = node.nodeValue || "";
      const trimmed = value.replace(/[\u200b\ufeff\u2060]+$/g, "");
      if (trimmed !== value) node.nodeValue = trimmed;
      node = walker.nextNode();
    }
    if (capsule.matches("code.inline-code")) {
      clearCodeTyping(capsule);
      capsule.dataset.rtTyping = "1";
    }
    placeCaretInInlineEntity(capsule, true);
    return true;
  }

  /**
   * Forward Delete at the outside anchor deletes the first following visible
   * character (whether or not a formatting wrapper surrounds it) and keeps the
   * caret on the outside anchor after the capsule.
   */
  function deleteFromOutsideAnchor(event, editable, anchor) {
    const parent = anchor.parentNode;
    const capsule = anchor.previousSibling;
    if (!parent || !capsule) return false;
    event.preventDefault();
    event.stopPropagation();
    const unit = nextVisibleUnit(editable, parent, Array.prototype.indexOf.call(parent.childNodes, anchor) + 1);
    outsideCaretAnchors.delete(anchor);
    anchor.remove();
    if (unit?.kind === "text") {
      try {
        const range = document.createRange();
        range.setStart(unit.node, unit.start);
        range.setEnd(unit.node, unit.end);
        range.deleteContents();
        dispatchManualDelete(editable, "forward");
      } catch (_error) {}
    }
    if (capsule.isConnected && capsule.matches(INLINE_CAPSULE_SELECTOR)) {
      placeOutsideCaretAfterCapsule(capsule);
    }
    return true;
  }

  /**
   * Return the inline capsule that ends immediately before `text` starts
   * ordinary content, optionally inside formatting wrappers. Chromium treats
   * that text offset 0 as the capsule's own tail, so callers use this lookup
   * to keep an explicit caret position outside the capsule.
   */
  function inlineCapsuleBeforeText(text, editable) {
    let node = text;
    while (node && node !== editable) {
      let previous = node.previousSibling;
      while (
        previous &&
        previous.nodeType === Node.TEXT_NODE &&
        !(previous.nodeValue || "").replace(ZERO_WIDTH_RE, "")
      ) {
        previous = previous.previousSibling;
      }
      if (previous) {
        return previous.nodeType === Node.ELEMENT_NODE &&
          previous.matches(INLINE_CAPSULE_SELECTOR) &&
          editable.contains(previous)
          ? previous
          : null;
      }
      node = node.parentNode;
      if (!node || node === editable) return null;
    }
    return null;
  }

  let pendingInlineBoundaryDelete = null;

  /**
   * Deleting the only separator right after a capsule moves Chromium's caret
   * into the capsule tail, where the next keystroke edits its label. Remember
   * that this deletion started at the capsule's following-text boundary so the
   * input handler can restore the outside caret once native editing settles.
   */
  function armInlineBoundaryDelete(event) {
    if (event.defaultPrevented || RT.core?.state.mode !== "edit") return;
    const inputType = event.inputType || "";
    if (!inputType.startsWith("delete")) return;
    const editable = event.target instanceof Element ? event.target.closest('[contenteditable="true"]') : null;
    if (!editable || !RT.core.dom.blocks.contains(editable)) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (
      !editable.contains(range.startContainer) ||
      !editable.contains(range.endContainer) ||
      range.startContainer.nodeType !== Node.TEXT_NODE
    ) {
      return;
    }
    const text = range.startContainer;
    const capsule = inlineCapsuleBeforeText(text, editable);
    if (!capsule) return;
    const deletesFromBoundary = range.collapsed
      ? (inputType === "deleteContentBackward" && range.startOffset === 1) ||
        (inputType === "deleteContentForward" && range.startOffset === 0)
      : range.startOffset <= 1;
    if (!deletesFromBoundary) return;
    pendingInlineBoundaryDelete = { capsule, text, editable };
    window.setTimeout(() => {
      if (pendingInlineBoundaryDelete?.text === text) pendingInlineBoundaryDelete = null;
    }, 0);
  }

  function settleInlineBoundaryDelete() {
    const pending = pendingInlineBoundaryDelete;
    pendingInlineBoundaryDelete = null;
    if (!pending || !pending.text.isConnected || !pending.capsule.isConnected) return false;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return false;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !pending.capsule.contains(range.startContainer)) return false;
    try {
      const tail = document.createRange();
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEnd(pending.capsule, pending.capsule.childNodes.length);
      if (tail.toString().replace(ZERO_WIDTH_RE, "")) return false;
    } catch (_error) {
      return false;
    }
    return placeOutsideCaretAfterCapsule(pending.capsule);
  }

  /**
   * At the first glyph after a capsule, Chromium skips the following text's
   * offset 0 when ArrowLeft moves left and lands inside the capsule tail.
   * Stop at the outside text start instead; a second ArrowLeft can still enter
   * the capsule intentionally.
   */
  function stopArrowLeftBeforeText(event, editable) {
    if (
      event.key !== "ArrowLeft" ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return false;
    }
    const selection = window.getSelection();
    if (!selection?.rangeCount) return false;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) return false;
    const text = range.startContainer;
    if (outsideCaretAnchors.has(text)) return false;
    const value = text.nodeValue || "";
    const capsule = inlineCapsuleBeforeText(text, editable);
    if (!capsule) return false;
    const offset = range.startOffset;
    const firstCharacter = Array.from(value)[0] || "";
    const afterSingleLeadingSpace = offset === 1 && firstCharacter === " ";
    const afterFirstNonSpace =
      Boolean(firstCharacter) &&
      !/[\s\u200b\ufeff\u2060]/.test(firstCharacter) &&
      offset === firstCharacter.length;
    if (offset === 0) {
      // Already at the ambiguous outside start (e.g. via Home): move deliberately
      // into the capsule tail on ArrowLeft rather than letting Chromium pick an
      // inconsistent position.
      event.preventDefault();
      event.stopPropagation();
      if (capsule.matches("code.inline-code")) {
        clearCodeTyping(capsule);
        capsule.dataset.rtTyping = "1";
      }
      placeCaretInInlineEntity(capsule, true);
      scheduleAfterChange(0);
      return true;
    }
    if (!afterSingleLeadingSpace && !afterFirstNonSpace) return false;
    event.preventDefault();
    event.stopPropagation();
    placeOutsideCaretAfterCapsule(capsule);
    scheduleAfterChange(0);
    return true;
  }

  function classifyTextBackward(textNode, limit, editable) {
    const value = textNode.nodeValue || "";
    const prefix = value.slice(0, Math.max(0, Math.min(limit, value.length)));
    const characters = Array.from(prefix);
    let cursor = prefix.length;
    const code = textNode.parentElement?.closest?.("code.inline-code");
    const inCode = Boolean(code && editable.contains(code));
    for (let index = characters.length - 1; index >= 0; index -= 1) {
      const character = characters[index];
      const start = cursor - character.length;
      cursor = start;
      if (ZERO_WIDTH_CHARACTERS.has(character)) continue;
      if (character === "\n" || character === "\r") return { kind: "break" };
      if (inCode) return { kind: "code", code };
      return { kind: "text", node: textNode, start, end: start + character.length };
    }
    return null;
  }

  function classifyTextForward(textNode, offset, editable) {
    const value = textNode.nodeValue || "";
    const startOffset = Math.max(0, Math.min(offset, value.length));
    const suffix = value.slice(startOffset);
    const characters = Array.from(suffix);
    let cursor = startOffset;
    const code = textNode.parentElement?.closest?.("code.inline-code");
    const inCode = Boolean(code && editable.contains(code));
    for (const character of characters) {
      const start = cursor;
      cursor += character.length;
      if (ZERO_WIDTH_CHARACTERS.has(character)) continue;
      if (character === "\n" || character === "\r") return { kind: "break" };
      if (inCode) return { kind: "code", code };
      return { kind: "text", node: textNode, start, end: cursor };
    }
    return null;
  }

  function lastUnitInNode(node, editable) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      const code = node.parentElement?.closest?.("code.inline-code");
      if (code && editable.contains(code)) {
        const text = (node.nodeValue || "").replace(ZERO_WIDTH_RE, "");
        if (!text) return null;
        const unit = classifyTextBackward(node, (node.nodeValue || "").length, editable);
        return unit || null;
      }
      return classifyTextBackward(node, (node.nodeValue || "").length, editable);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    if (node.matches("code.inline-code") && editable.contains(node)) {
      const visible = (node.textContent || "").replace(ZERO_WIDTH_RE, "");
      return { kind: visible ? "code" : "empty-code", code: node };
    }
    if (node.matches(BREAK_UNIT_SELECTOR)) return { kind: "break" };
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      const unit = lastUnitInNode(node.childNodes[index], editable);
      if (unit) return unit;
    }
    return null;
  }

  function firstUnitInNode(node, editable) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      const code = node.parentElement?.closest?.("code.inline-code");
      if (code && editable.contains(code)) {
        const text = (node.nodeValue || "").replace(ZERO_WIDTH_RE, "");
        if (!text) return null;
        const unit = classifyTextForward(node, 0, editable);
        return unit || null;
      }
      return classifyTextForward(node, 0, editable);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    if (node.matches("code.inline-code") && editable.contains(node)) {
      const visible = (node.textContent || "").replace(ZERO_WIDTH_RE, "");
      return { kind: visible ? "code" : "empty-code", code: node };
    }
    if (node.matches(BREAK_UNIT_SELECTOR)) return { kind: "break" };
    for (const child of Array.from(node.childNodes)) {
      const unit = firstUnitInNode(child, editable);
      if (unit) return unit;
    }
    return null;
  }

  function previousVisibleUnit(editable, container, offset) {
    let node = container;
    let position = offset;
    while (node && (node === editable || editable.contains(node))) {
      if (node.nodeType === Node.TEXT_NODE) {
        const unit = classifyTextBackward(node, position, editable);
        if (unit) return unit;
        const parent = node.parentNode;
        if (!parent) return null;
        position = Array.prototype.indexOf.call(parent.childNodes, node);
        node = parent;
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        const parent = node.parentNode;
        if (!parent) return null;
        position = Array.prototype.indexOf.call(parent.childNodes, node);
        node = parent;
        continue;
      }
      for (let index = Math.min(position, node.childNodes.length) - 1; index >= 0; index -= 1) {
        const unit = lastUnitInNode(node.childNodes[index], editable);
        if (unit) return unit;
      }
      if (node === editable) return null;
      const parent = node.parentNode;
      if (!parent) return null;
      position = Array.prototype.indexOf.call(parent.childNodes, node);
      node = parent;
    }
    return null;
  }

  function nextVisibleUnit(editable, container, offset) {
    let node = container;
    let position = offset;
    while (node && (node === editable || editable.contains(node))) {
      if (node.nodeType === Node.TEXT_NODE) {
        const unit = classifyTextForward(node, position, editable);
        if (unit) return unit;
        const parent = node.parentNode;
        if (!parent) return null;
        position = Array.prototype.indexOf.call(parent.childNodes, node) + 1;
        node = parent;
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        const parent = node.parentNode;
        if (!parent) return null;
        position = Array.prototype.indexOf.call(parent.childNodes, node) + 1;
        node = parent;
        continue;
      }
      for (let index = Math.max(0, position); index < node.childNodes.length; index += 1) {
        const unit = firstUnitInNode(node.childNodes[index], editable);
        if (unit) return unit;
      }
      if (node === editable) return null;
      const parent = node.parentNode;
      if (!parent) return null;
      position = Array.prototype.indexOf.call(parent.childNodes, node) + 1;
      node = parent;
    }
    return null;
  }

  function rangeHasVisibleContent(range) {
    const fragment = range.cloneContents();
    if (fragment.querySelector?.("br, hr, img, code.inline-code, .vein-secret-field, .vein-secret-label")) return true;
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if ((node.nodeValue || "").replace(ZERO_WIDTH_RE, "")) return true;
      node = walker.nextNode();
    }
    return false;
  }

  function inlineWrapperBoundary(range, editable, direction) {
    let element = RT.elementOf(
      direction === "backward" ? range.startContainer : range.endContainer
    );
    while (element && element !== editable) {
      if (element.matches(PROTECTED_INLINE_SELECTOR)) return false;
      if (element.matches(INLINE_BOUNDARY_WRAPPER)) {
        const probe = document.createRange();
        try {
          if (direction === "backward") {
            probe.setStart(element, 0);
            probe.setEnd(range.startContainer, range.startOffset);
          } else {
            probe.setStart(range.endContainer, range.endOffset);
            probe.setEnd(element, element.childNodes.length);
          }
          if (!rangeHasVisibleContent(probe)) return true;
        } catch (_error) {}
      }
      element = element.parentElement;
    }
    return false;
  }

  function putCaret(container, offset) {
    const selection = window.getSelection();
    if (!selection) return false;
    try {
      const range = document.createRange();
      range.setStart(container, offset);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      const editable = RT.elementOf(container)?.closest?.('[contenteditable="true"]');
      if (editable && RT.core) {
        RT.core.state.editorSelection = { editable, range: range.cloneRange() };
      }
      return true;
    } catch (_error) {
      return false;
    }
  }

  function setCodeContent(code, text) {
    const empty = !text;
    code.textContent = empty ? "\u200b" : text;
    code.classList.toggle("rt-code-empty", empty);
    if (empty) {
      code.dataset.placeholder = t("输入代码");
      code.setAttribute("title", t("行内代码：输入内容后继续输入即可回到普通文本"));
    } else {
      code.removeAttribute("data-placeholder");
      code.removeAttribute("title");
    }
    syncInlineEditAnchors();
  }

  function placeCaretInCode(code, atEnd) {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    const texts = [];
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      texts.push(node);
      node = walker.nextNode();
    }
    if (texts.length) {
      const target = atEnd ? texts[texts.length - 1] : texts[0];
      range.setStart(target, atEnd ? (target.nodeValue || "").length : 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(code);
      range.collapse(!atEnd);
    }
    const editable = code.closest('[contenteditable="true"]');
    editable?.focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
    if (editable && RT.core) {
      RT.core.state.editorSelection = { editable, range: range.cloneRange() };
    }
  }

  function editCodeFromOutside(code, direction) {
    const characters = Array.from(String(code.textContent || "").replace(ZERO_WIDTH_RE, ""));
    if (!characters.length) return false;
    if (direction === "backward") characters.pop();
    else characters.shift();
    clearCodeTyping(code);
    code.dataset.rtTyping = "1";
    setCodeContent(code, characters.join(""));
    placeCaretInCode(code, direction === "backward");
    return true;
  }

  function removeEmptyCodeBackward(code) {
    const parent = code.parentNode;
    if (!parent) return;
    let anchor = code.previousSibling;
    if (!anchor || anchor.nodeType !== Node.TEXT_NODE) {
      anchor = document.createTextNode("\u200b");
      parent.insertBefore(anchor, code);
    }
    const offset = (anchor.nodeValue || "").length;
    code.remove();
    putCaret(anchor, offset);
  }

  function deleteInlineUnit(unit, direction, editable, savedRange) {
    if (unit.kind === "code") {
      return editCodeFromOutside(unit.code, direction);
    }
    if (unit.kind === "empty-code") {
      clearCodeTyping();
      if (direction === "backward") {
        removeEmptyCodeBackward(unit.code);
      } else {
        unit.code.remove();
        try {
          putCaret(savedRange.startContainer, savedRange.startOffset);
        } catch (_error) {}
      }
      return true;
    }
    if (unit.kind === "text") {
      const range = document.createRange();
      try {
        range.setStart(unit.node, unit.start);
        range.setEnd(unit.node, unit.end);
        range.deleteContents();
        putCaret(savedRange.startContainer, savedRange.startOffset);
        clearCodeTyping();
        return true;
      } catch (_error) {
        return false;
      }
    }
    return false;
  }

  function dispatchManualDelete(editable, direction) {
    try {
      editable.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: direction === "backward" ? "deleteContentBackward" : "deleteContentForward",
        })
      );
    } catch (_error) {
      editable.dispatchEvent(new Event("input", { bubbles: true }));
    }
    RT.core?.rememberEditorSelection?.();
    scheduleAfterChange(0);
  }

  /**
   * Backspace/Delete normally stop at the edge of a formatted wrapper: the
   * empty seed after a code pill blocks the browser from reaching the code.
   * Delete one real unit across that logical boundary instead. Plain text keeps
   * native behavior unless the nearest unit is the inline code itself.
   */
  function handleInlineBoundaryDelete(editable, range, direction) {
    if (!range?.collapsed || codeAtCaret()) return false;
    const container =
      direction === "backward" ? range.startContainer : range.endContainer;
    const offset = direction === "backward" ? range.startOffset : range.endOffset;
    const barrier = inlineWrapperBoundary(range, editable, direction);
    const unit =
      direction === "backward"
        ? previousVisibleUnit(editable, container, offset)
        : nextVisibleUnit(editable, container, offset);
    if (!unit || unit.kind === "break") return false;
    const targetsCode = unit.kind === "code" || unit.kind === "empty-code";
    if (!barrier && !targetsCode) return false;
    if (!deleteInlineUnit(unit, direction, editable, range)) return false;
    dispatchManualDelete(editable, direction);
    return true;
  }

  function caretRangeAtPoint(x, y) {
    try {
      if (typeof document.caretRangeFromPoint === "function") {
        return document.caretRangeFromPoint(x, y);
      }
      if (typeof document.caretPositionFromPoint === "function") {
        const position = document.caretPositionFromPoint(x, y);
        if (!position) return null;
        const range = document.createRange();
        range.setStart(position.offsetNode, position.offset);
        range.collapse(true);
        return range;
      }
    } catch (_error) {}
    return null;
  }

  /**
   * Clicking the empty line area to the right of a code pill makes Chromium
   * resolve the caret at the editable boundary directly after <code>, where
   * typing is still absorbed by the code. Move the caret to a real plain-text
   * anchor after it instead, but never steal clicks on following visible text.
   */
  function handlePostCodePointer(event, editable) {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(PROTECTED_INLINE_SELECTOR)) return false;
    const hit = caretRangeAtPoint(event.clientX, event.clientY);
    if (!hit || !hit.collapsed || !editable.contains(hit.startContainer)) return false;
    const unit = previousVisibleUnit(editable, hit.startContainer, hit.startOffset);
    if (!unit || (unit.kind !== "code" && unit.kind !== "empty-code")) return false;
    const rect = unit.code.getBoundingClientRect();
    if (event.clientX < rect.right - 0.5) return false;
    if (event.clientY < rect.top - 2 || event.clientY > rect.bottom + 2) return false;
    clearCodeTyping();
    delete unit.code.dataset.rtTyping;
    moveCaretAfterCode(unit.code);
    RT.core?.rememberEditorSelection?.();
    scheduleAfterChange(0);
    return true;
  }

  const INLINE_ENTITY_SELECTOR = "a.wikilink, .vein-secret-field";

  function inlineEntityHost(entity) {
    if (!entity) return null;
    return entity.matches("a.wikilink")
      ? entity
      : entity.querySelector(".vein-secret-label") || entity;
  }

  function inlineEntityTextBounds(entity) {
    const host = inlineEntityHost(entity);
    if (!host) return null;
    try {
      const range = document.createRange();
      range.selectNodeContents(host);
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 || rect.height > 0
      );
      if (!rects.length) return null;
      const left = Math.min(...rects.map((rect) => rect.left));
      const right = Math.max(...rects.map((rect) => rect.right));
      const length = Array.from((host.textContent || "").replace(ZERO_WIDTH_RE, "")).length;
      const edge = Math.min(8, ((right - left) / Math.max(1, length)) * 0.55);
      return { left, right, edge };
    } catch (_error) {
      return null;
    }
  }

  function placeCaretInInlineEntity(entity, atEnd) {
    const editable = entity.closest('[contenteditable="true"]');
    const host = inlineEntityHost(entity);
    if (!editable || !host) return;
    editable.focus({ preventScroll: true });
    const range = document.createRange();
    const texts = [];
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if ((node.nodeValue || "").replace(/[\u200b\ufeff\u2060]/g, "")) texts.push(node);
      node = walker.nextNode();
    }
    if (texts.length) {
      // A real text-node offset keeps IME/native typing inside the label; an
      // element-offset 0 at the start of an inline field would make Chromium
      // insert before the field instead.
      const target = atEnd ? texts[texts.length - 1] : texts[0];
      range.setStart(target, atEnd ? target.nodeValue.length : 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(host);
      range.collapse(!atEnd);
    }
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (RT.core) RT.core.state.editorSelection = { editable, range: range.cloneRange() };
    syncInlineEntityEditingState();
  }

  function placeCaretAfterInlineEntity(entity) {
    placeOutsideCaretAfterCapsule(entity);
  }

  function placeCaretBeforeInlineEntity(entity) {
    const editable = entity.closest('[contenteditable="true"]');
    const parent = entity.parentNode;
    if (!editable || !parent) return;
    let anchor = entity.previousSibling;
    let offset = 0;
    if (!anchor || anchor.nodeType !== Node.TEXT_NODE) {
      anchor = document.createTextNode("\u200b");
      parent.insertBefore(anchor, entity);
      offset = 1;
    } else {
      offset = (anchor.nodeValue || "").length;
    }
    editable.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(anchor, offset);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (RT.core) RT.core.state.editorSelection = { editable, range: range.cloneRange() };
    syncInlineEntityEditingState();
  }

  /**
   * The 4px outer margin is plain paper, not part of the capsule. Resolve a
   * click in that gap to an ordinary caret before/after the entity so it can
   * never be mistaken for an inner padding click.
   */
  function inlineEntityMarginHit(event, editable) {
    let best = null;
    for (const entity of Array.from(editable.querySelectorAll("a.wikilink, .vein-secret-field"))) {
      if (!entity.isConnected) continue;
      const style = getComputedStyle(entity);
      const marginLeft = parseFloat(style.marginLeft) || 0;
      const marginRight = parseFloat(style.marginRight) || 0;
      if (!marginLeft && !marginRight) continue;
      const rects = Array.from(entity.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0
      );
      if (!rects.length) continue;
      const first = rects[0];
      const last = rects[rects.length - 1];
      if (
        marginLeft > 0 &&
        event.clientX < first.left - 0.5 &&
        event.clientX >= first.left - marginLeft - 0.5 &&
        event.clientY >= first.top - 2 &&
        event.clientY <= first.bottom + 2
      ) {
        const distance = first.left - event.clientX;
        if (!best || distance < best.distance) best = { entity, after: false, distance };
      }
      if (
        marginRight > 0 &&
        event.clientX > last.right + 0.5 &&
        event.clientX <= last.right + marginRight + 0.5 &&
        event.clientY >= last.top - 2 &&
        event.clientY <= last.bottom + 2
      ) {
        const distance = event.clientX - last.right;
        if (!best || distance < best.distance) best = { entity, after: true, distance };
      }
    }
    return best;
  }

  /**
   * A contenteditable="false" icon or code caret anchor is an atomic lead-in.
   * Native Backspace at the label's first text position would otherwise see
   * that atom and clone or strand the entity instead of deleting the preceding
   * plain-text character. Move the caret into the previous text and let the
   * browser perform its normal backward deletion from there.
   */
  function moveCaretBeforeInlineEntityAtStart(range, editable) {
    if (!range?.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE || range.startOffset !== 0) {
      return false;
    }
    const element = RT.elementOf(range.startContainer);
    const holder = element?.matches?.("a.wikilink, .vein-secret-label, code.inline-code")
      ? element
      : element?.closest?.("a.wikilink, .vein-secret-label, code.inline-code");
    if (!holder || !editable.contains(holder)) return false;
    try {
      const prefix = document.createRange();
      prefix.selectNodeContents(holder);
      prefix.setEnd(range.startContainer, 0);
      if (prefix.toString().replace(ZERO_WIDTH_RE, "")) return false;
    } catch (_error) {
      return false;
    }
    const entity = holder.matches("a.wikilink, code.inline-code")
      ? holder
      : holder.closest(".vein-secret-field");
    const parent = entity?.parentNode;
    if (!parent) return false;
    const offset = Array.prototype.indexOf.call(parent.childNodes, entity);
    if (offset < 0) return false;
    const previous = entity.previousSibling;
    if (previous?.nodeType === Node.TEXT_NODE) {
      // Put the caret in real preceding text rather than at an element
      // boundary; Chromium otherwise treats Backspace before a code pill as
      // part of the pill and does not delete the previous character.
      return putCaret(previous, (previous.nodeValue || "").length);
    }
    return putCaret(parent, offset);
  }

  /**
   * A real icon/anchor lets the caret paint in the right place, but when the
   * entire label is deleted Chromium leaves that atom behind. Native editing
   * removes the whole link/field/code in this case, so remove the now-empty
   * wrapper explicitly and keep the caret at its former position.
   */
  function cleanupEmptyInlineEntities(editable) {
    let changed = false;
    const selection = window.getSelection();
    for (const host of Array.from(editable.querySelectorAll("a.wikilink"))) {
      if (!host.isConnected) continue;
      if ((host.textContent || "").replace(ZERO_WIDTH_RE, "")) continue;
      const entity = host;
      const parent = entity?.parentNode;
      if (!entity || !parent || !editable.contains(entity)) continue;
      let caret = null;
      if (selection?.rangeCount) {
        const range = selection.getRangeAt(0);
        if (range.collapsed && entity.contains(range.startContainer)) {
          const offset = Array.prototype.indexOf.call(parent.childNodes, entity);
          if (offset >= 0) {
            caret = document.createRange();
            caret.setStart(parent, offset);
            caret.collapse(true);
          }
        }
      }
      entity.remove();
      changed = true;
      if (caret) {
        selection.removeAllRanges();
        selection.addRange(caret);
        if (RT.core) RT.core.state.editorSelection = { editable, range: caret.cloneRange() };
      }
    }
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0);
      for (const code of Array.from(editable.querySelectorAll("code.inline-code"))) {
        if (code.classList.contains("rt-code-empty")) continue;
        if ((code.textContent || "").replace(ZERO_WIDTH_RE, "")) continue;
        // Deleting a whole selected code label leaves an empty wrapper only
        // because the non-editable caret anchor cannot be selected. Native
        // deletion removes the wrapper, so drop it when the caret is outside;
        // a caret inside an emptied code keeps the compact placeholder.
        if (code.contains(range.startContainer)) continue;
        code.remove();
        changed = true;
      }
    }
    return changed;
  }

  /**
   * A padded link/encrypted capsule should behave as one coherent inline
   * surface: clicking its glyph or left/right padding keeps the caret inside
   * the label, while clicking the line area just beyond the pill models a real
   * plain-text caret after it (and clears the active capsule treatment).
   */
  function handleInlineEntityPointer(event, editable) {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return false;
    const surface = target.closest("a.wikilink, .vein-secret-field, code.inline-code");
    if (!surface) {
      const marginHit = inlineEntityMarginHit(event, editable);
      if (marginHit) {
        if (marginHit.after) placeCaretAfterInlineEntity(marginHit.entity);
        else placeCaretBeforeInlineEntity(marginHit.entity);
        return true;
      }
    }
    if (surface && editable.contains(surface)) {
      const isCode = surface.matches("code.inline-code");
      const emptyCode = isCode && !String(surface.textContent || "").replace(ZERO_WIDTH_RE, "");
      const bounds = emptyCode ? null : inlineEntityTextBounds(surface);
      let atEnd = null;
      if (emptyCode) {
        atEnd = true;
      } else if (bounds) {
        // Coordinates inside the painted capsule can resolve to the text just
        // before/after it near the first or last glyph bearing. Treat the
        // outer half-glyph zones as padding so a click inside always edits
        // inside, never spilling text to the outside.
        if (event.clientX < bounds.left + bounds.edge) atEnd = false;
        else if (event.clientX > bounds.right - bounds.edge) atEnd = true;
      }
      if (atEnd === null) return false;
      if (surface.matches("code.inline-code")) {
        clearCodeTyping(surface);
        surface.dataset.rtTyping = "1";
      }
      placeCaretInInlineEntity(surface, atEnd);
      return true;
    }
    const hit = caretRangeAtPoint(event.clientX, event.clientY);
    if (!hit || !hit.collapsed || !editable.contains(hit.startContainer)) return false;
    const hitElement = RT.elementOf(hit.startContainer);
    const hitEntity = hitElement?.closest?.(INLINE_ENTITY_SELECTOR);
    if (!hitEntity || !editable.contains(hitEntity)) return false;
    const rect = hitEntity.getBoundingClientRect();
    if (event.clientX < rect.right - 0.5) return false;
    if (event.clientY < rect.top - 2 || event.clientY > rect.bottom + 2) return false;
    placeCaretAfterInlineEntity(hitEntity);
    return true;
  }

  /**
   * Chromium can resolve a click on the first glyph just after a capsule back
   * into the label's final position. The click is outside the painted capsule,
   * so put the caret after the capsule instead; inner right-padding clicks
   * (inside the border) keep their in-label tail position.
   */
  function normalizeInlineEntityTailSelection(event) {
    const core = RT.core;
    if (!core || core.state.mode !== "edit") return;
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !core.dom.blocks.contains(target)) return;
    if (target.closest("a.wikilink, .vein-secret-field, code.inline-code")) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return;
    const outsideEditable = RT.elementOf(range.startContainer)?.closest?.('[contenteditable="true"]');
    if (!outsideEditable || !core.dom.blocks.contains(outsideEditable)) return;
    if (range.startOffset === 0) {
      const text = range.startContainer;
      const boundaryCapsule = inlineCapsuleBeforeText(text, outsideEditable);
      if (boundaryCapsule) {
        const rect = boundaryCapsule.getBoundingClientRect();
        if (event.clientX > rect.right + 0.5 && event.clientY >= rect.top - 2 && event.clientY <= rect.bottom + 2) {
          clearCodeTyping();
          placeOutsideCaretAfterCapsule(boundaryCapsule);
          return;
        }
      }
    }
    if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
      let previous = range.startContainer.childNodes[range.startOffset - 1] || null;
      while (
        previous &&
        previous.nodeType === Node.TEXT_NODE &&
        !(previous.nodeValue || "").replace(ZERO_WIDTH_RE, "")
      ) {
        previous = previous.previousSibling;
      }
      if (previous?.matches?.(INLINE_CAPSULE_SELECTOR)) {
        const rect = previous.getBoundingClientRect();
        if (event.clientX > rect.right + 0.5 && event.clientY >= rect.top - 2 && event.clientY <= rect.bottom + 2) {
          clearCodeTyping();
          placeOutsideCaretAfterCapsule(previous);
          return;
        }
      }
    }
    if (range.startContainer.nodeType !== Node.TEXT_NODE) return;
    const element = RT.elementOf(range.startContainer);
    const holder = element?.matches?.("a.wikilink, .vein-secret-label, code.inline-code")
      ? element
      : element?.closest?.("a.wikilink, .vein-secret-label, code.inline-code");
    if (!holder) return;
    const entity = holder.matches("a.wikilink, code.inline-code")
      ? holder
      : holder.closest(".vein-secret-field");
    if (!entity || !core.dom.blocks.contains(entity)) return;
    const editable = entity.closest('[contenteditable="true"]');
    if (!editable) return;
    const visibleLength = (range.startContainer.nodeValue || "").replace(ZERO_WIDTH_RE, "").length;
    if (range.startOffset < visibleLength) return;
    const rect = entity.getBoundingClientRect();
    if (event.clientX <= rect.right + 0.5) return;
    if (event.clientY < rect.top - 2 || event.clientY > rect.bottom + 2) return;
    placeCaretAfterInlineEntity(entity);
  }

  /**
   * Chromium inserts typed text before an inline link/field when the caret is
   * at the start of its label. Keep that first character inside the capsule
   * (the same way subsequent characters already stay inside), then let the
   * normal input pipeline sync the document.
   */
  function insertAtInlineEntityStart(event) {
    if (event.inputType !== "insertText" || typeof event.data !== "string" || !event.data) return false;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return false;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE || range.startOffset !== 0) {
      return false;
    }
    const text = range.startContainer;
    const element = RT.elementOf(text);
    if (!element) return false;
    const holder = element.matches("a.wikilink, .vein-secret-label, code.inline-code")
      ? element
      : element.closest("a.wikilink, .vein-secret-label, code.inline-code");
    if (!holder) return false;
    const editable = holder.closest('[contenteditable="true"]');
    if (!editable || !RT.core?.dom.blocks.contains(editable)) return false;
    event.preventDefault();
    event.stopPropagation();
    text.insertData(0, event.data);
    const caret = document.createRange();
    caret.setStart(text, event.data.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    RT.core.state.editorSelection = { editable, range: caret.cloneRange() };
    try {
      editable.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: event.data,
        })
      );
    } catch (_error) {
      editable.dispatchEvent(new Event("input", { bubbles: true }));
    }
    syncInlineEntityEditingState();
    return true;
  }

  function insertSoftBreakAtCode(code) {
    const editable = code.closest('[contenteditable="true"]');
    if (!editable) return;
    // The zero-width anchor keeps Chromium from resolving the caret at the
    // plain text node back into the inline code it just left (the same reason
    // IME composition needs an anchor after links in the core editor).
    const lineBreak = document.createTextNode("\n\u200b");
    code.parentNode.insertBefore(lineBreak, code.nextSibling);
    // An empty paragraph keeps a trailing <br> line-box placeholder. With the
    // explicit soft break next to the code it would render as a second blank
    // line, so drop that placeholder when nothing follows it.
    const following = lineBreak.nextSibling;
    if (
      following &&
      following.nodeType === Node.ELEMENT_NODE &&
      following.tagName === "BR" &&
      !following.nextSibling
    ) {
      following.remove();
    }
    delete code.dataset.rtTyping;
    editable.focus({ preventScroll: true });
    const caret = document.createRange();
    caret.setStart(lineBreak, lineBreak.nodeValue.length);
    caret.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(caret);
    RT.core.state.editorSelection = { editable, range: caret.cloneRange() };
    RT.core.settleInlineEdit();
    scheduleAfterChange(0);
  }

  function scheduleAfterChange(delay = 0) {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!RT.core || RT.core.state.mode !== "edit" || RT.internal) return;
      const active = document.activeElement;
      if (active instanceof Element && active.closest(".rt-popover")) return;
      const selection = window.getSelection();
      const selectionElement = selection?.rangeCount ? RT.elementOf(selection.getRangeAt(0).startContainer) : null;
      syncInlineEntityEditingState();
      for (const code of Array.from(RT.core.dom.blocks.querySelectorAll("code.inline-code"))) {
        if (selectionElement && code.contains(selectionElement)) continue;
        delete code.dataset.rtTyping;
      }
      // A soft line break inside a formatted run leaves Chromium's second
      // newline (the caret placeholder) behind once the pending seed becomes
      // that run's sibling. Trim that placeholder, but never touch the wrapper
      // that still owns the caret.
      let trimmedPlaceholder = false;
      for (const seed of Array.from(RT.core.dom.blocks.querySelectorAll(".rt-seed, .rt-lh"))) {
        if (selectionElement && seed.contains(selectionElement)) continue;
        if (!seed.nextSibling?.matches?.(".rt-seed")) continue;
        if (!String(seed.textContent || "").endsWith("\n\n")) continue;
        const walker = document.createTreeWalker(seed, NodeFilter.SHOW_TEXT);
        let latest = null;
        let node = walker.nextNode();
        while (node) {
          if ((node.nodeValue || "").endsWith("\n")) latest = node;
          node = walker.nextNode();
        }
        if (latest) {
          latest.nodeValue = latest.nodeValue.slice(0, -1);
          trimmedPlaceholder = true;
        }
      }
      if (trimmedPlaceholder) {
        RT.core.syncFromDOM();
        RT.core.updateDirtyUI();
      }
      if (RT.pendingActive || RT.core.dom.blocks.querySelector(".rt-seed, code.rt-code-empty")) {
        RT.pruneTransientNodes();
        RT.ensureSeedForSelection();
      }
    });
    if (delay) {
      window.clearTimeout(internalTimer);
      internalTimer = window.setTimeout(() => {
        internalTimer = 0;
        RT.pruneTransientNodes();
      }, delay);
    }
  }

  function cleanActiveInlineCode(editable) {
    const selection = window.getSelection();
    if (!editable || !selection?.rangeCount) return false;
    const range = selection.getRangeAt(0);
    const element = RT.elementOf(range.startContainer);
    if (!element || !editable.contains(element)) return false;
    const code = element.closest("code.inline-code");
    if (!code || !editable.contains(code)) return false;
    const plain = String(code.textContent || "").replace(/[\u200b\ufeff]/g, "");
    let changed = false;
    code.dataset.rtTyping = "1";
    if (!plain) {
      if (!code.classList.contains("rt-code-empty")) {
        code.classList.add("rt-code-empty");
        code.dataset.placeholder = t("输入代码");
        code.setAttribute("title", t("行内代码：输入内容后继续输入即可回到普通文本"));
        changed = true;
      }
      let anchor = Array.from(code.childNodes).find(
        (node) => node.nodeType === Node.TEXT_NODE && (node.nodeValue || "").includes("\u200b")
      );
      if (!anchor) {
        anchor = document.createTextNode("\u200b");
        code.appendChild(anchor);
        changed = true;
      }
      // An emptied code keeps the caret on the right side of its compact pill,
      // even when a trailing zero-width boundary survived the deletion.
      const caret = document.createRange();
      caret.setStart(anchor, anchor.nodeValue.length || 1);
      caret.collapse(true);
      editable.focus({ preventScroll: true });
      selection.removeAllRanges();
      selection.addRange(caret);
      RT.core.state.editorSelection = { editable, range: caret.cloneRange() };
    } else if (code.classList.contains("rt-code-empty")) {
      code.classList.remove("rt-code-empty");
      code.removeAttribute("data-placeholder");
      code.removeAttribute("title");
      changed = true;
    }
    return changed;
  }

  RT.bindEvents = () => {
    if (!RT.core) return;
    const core = RT.core;
    // React remounts the editor for a new note (or a structural epoch). The
    // block listeners belong to that DOM node, while the selection listeners
    // on document are intentionally bound once for the whole page lifetime.
    if (boundBlocks === core.dom.blocks) return;
    boundBlocks = core.dom.blocks;

    if (typeof MutationObserver === "function") {
      if (anchorObserver) anchorObserver.disconnect();
      anchorObserver = new MutationObserver(() => syncInlineEditAnchors());
      anchorObserver.observe(core.dom.blocks, {
        childList: true,
        subtree: true,
      });
    }
    syncInlineEditAnchors();

    if (!documentBound) {
      documentBound = true;
      document.addEventListener("selectionchange", () => {
        if (!RT.core || RT.core.state.mode !== "edit") return;
        syncInlineEntityEditingState();
        pruneOutsideCaretAnchors();
        scheduleAfterChange(260);
      });

      document.addEventListener("focusin", () => {
        if (RT.core?.state.mode === "edit") syncInlineEntityEditingState();
      });

      document.addEventListener("focusout", () => {
        if (RT.core?.state.mode !== "edit") return;
        window.setTimeout(() => syncInlineEntityEditingState(), 0);
      });
    }

    core.dom.blocks.addEventListener("input", (event) => {
      if (RT.core.state.mode !== "edit") return;
      const editable = event.target instanceof Element ? event.target.closest('[contenteditable="true"]') : null;
      if (!editable || !core.dom.blocks.contains(editable)) return;
      settleInlineBoundaryDelete();
      pruneOutsideCaretAnchors();
      const changed = cleanActiveInlineCode(editable);
      const removed = event.isComposing ? false : cleanupEmptyInlineEntities(editable);
      if (changed || removed) core.updateEditorToolbar();
      syncInlineEntityEditingState();
      scheduleAfterChange(0);
    });

    core.dom.blocks.addEventListener("beforeinput", insertAtInlineEntityStart, true);
    core.dom.blocks.addEventListener("beforeinput", armInlineBoundaryDelete);
    core.dom.blocks.addEventListener("pointerup", normalizeInlineEntityTailSelection, true);

    core.dom.blocks.addEventListener(
      "pointerdown",
      (event) => {
        if (RT.core.state.mode !== "edit" || !(event.target instanceof Element)) return;
        const editable = event.target.closest('[contenteditable="true"]');
        if (!editable || !core.dom.blocks.contains(editable)) return;
        if (handlePostCodePointer(event, editable) || handleInlineEntityPointer(event, editable)) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true
    );

    core.dom.blocks.addEventListener("pointerdown", (event) => {
      if (RT.core.state.mode !== "edit" || !(event.target instanceof Element)) return;
      const code = event.target.closest("code.inline-code");
      clearCodeTyping(code || null);
      if (code) code.dataset.rtTyping = "1";
    });

    core.dom.blocks.addEventListener("compositionstart", () => {
      outsideAnchorComposing = true;
    }, true);

    core.dom.blocks.addEventListener("compositionend", () => {
      outsideAnchorComposing = false;
      window.setTimeout(() => {
        if (!outsideAnchorComposing) pruneOutsideCaretAnchors();
      }, 0);
      scheduleAfterChange(0);
    });

    // Pointer code remains captured before the editor's structural Enter logic,
    // which still lives in the bubble phase of core.dom.sheet.
    core.dom.blocks.addEventListener(
      "keydown",
      (event) => {
        if (RT.core.state.mode !== "edit" || event.isComposing || event.keyCode === 229) return;
        const editable = event.target instanceof Element ? event.target.closest('[contenteditable="true"]') : null;
        if (!editable || !core.dom.blocks.contains(editable)) return;
        if (
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          if (event.key === "Backspace") {
            const liveAnchorRange = window.getSelection();
            const liveAnchorSel = liveAnchorRange?.rangeCount ? liveAnchorRange.getRangeAt(0) : null;
            if (
              liveAnchorSel?.collapsed &&
              liveAnchorSel.startContainer.nodeType === Node.TEXT_NODE &&
              outsideCaretAnchors.has(liveAnchorSel.startContainer)
            ) {
              if (backspaceFromOutsideAnchor(liveAnchorSel.startContainer)) return;
            }
          } else if (event.key === "Delete") {
            const liveAnchorRange = window.getSelection();
            const liveAnchorSel = liveAnchorRange?.rangeCount ? liveAnchorRange.getRangeAt(0) : null;
            if (
              liveAnchorSel?.collapsed &&
              liveAnchorSel.startContainer.nodeType === Node.TEXT_NODE &&
              outsideCaretAnchors.has(liveAnchorSel.startContainer)
            ) {
              deleteFromOutsideAnchor(event, editable, liveAnchorSel.startContainer);
              return;
            }
          }
        }
        if (
          event.key === "Backspace" &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          const emptyCode = codeAtCaret();
          if (emptyCode && !String(emptyCode.textContent || "").replace(ZERO_WIDTH_RE, "")) {
            event.preventDefault();
            event.stopPropagation();
            clearCodeTyping();
            removeEmptyCodeBackward(emptyCode);
            dispatchManualDelete(editable, "backward");
            return;
          }
        }
        if (stopArrowLeftBeforeText(event, editable)) return;
        if (event.key === "Backspace") {
          const liveSelection = window.getSelection();
          const liveRange = liveSelection?.rangeCount ? liveSelection.getRangeAt(0) : null;
          if (liveRange && moveCaretBeforeInlineEntityAtStart(liveRange, editable)) return;
        }
        if (
          (event.key === "Backspace" || event.key === "Delete") &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          const liveSelection = window.getSelection();
          const liveRange = liveSelection?.rangeCount ? liveSelection.getRangeAt(0) : null;
          if (
            liveRange?.collapsed &&
            handleInlineBoundaryDelete(editable, liveRange, event.key === "Backspace" ? "backward" : "forward")
          ) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
        const code = codeAtCaret();
        if (!code) return;
        const atTail = codeAtCaretTail() === code;
        if (event.key === "Enter") {
          delete code.dataset.rtTyping;
          if (
            !event.ctrlKey &&
            !event.metaKey &&
            editable.matches(".block-p, .doc-lede, .block-quote, .block-callout")
          ) {
            event.preventDefault();
            event.stopPropagation();
            insertSoftBreakAtCode(code);
            return;
          }
          moveCaretAfterCode(code);
          return;
        }
        if (event.key === "ArrowRight" || event.key === "End") {
          delete code.dataset.rtTyping;
          if (atTail) {
            event.preventDefault();
            event.stopPropagation();
            moveCaretAfterCode(code);
            scheduleAfterChange(0);
          }
          return;
        }
        if (event.key === "Escape") {
          if (document.querySelector(".rt-popover:not([hidden])")) return;
          delete code.dataset.rtTyping;
          event.preventDefault();
          event.stopPropagation();
          moveCaretAfterCode(code);
          scheduleAfterChange(0);
          return;
        }
      },
      true
    );

    core.dom.sheet.addEventListener("keydown", (event) => {
      if (RT.core.state.mode !== "edit" || event.isComposing || event.keyCode === 229) return;
      const editable = event.target instanceof Element ? event.target.closest('[contenteditable="true"]') : null;
      if (!editable || !core.dom.blocks.contains(editable)) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "u") {
        event.preventDefault();
        RT.toggleInlineFormat("underline");
        scheduleAfterChange(0);
        return;
      }
      if (event.key === "Enter") scheduleAfterChange(0);
    });

    core.dom.sheet.addEventListener("focusin", (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[contenteditable="true"]')) return;
      syncInlineEntityEditingState();
      scheduleAfterChange(0);
    });
  };

  RT.syncInlineEditAnchors = syncInlineEditAnchors;
  RT.clearInlineEditAnchors = clearInlineEditAnchors;
  RT.placeOutsideCaretAfterCapsule = placeOutsideCaretAfterCapsule;

  function refreshInlineCodeText() {
    if (typeof document === "undefined") return;
    for (const code of Array.from(document.querySelectorAll("code.inline-code"))) {
      if (!code.dataset.placeholder) continue;
      code.dataset.placeholder = t("输入代码");
      code.setAttribute("title", t("行内代码：输入内容后继续输入即可回到普通文本"));
    }
  }
  subscribeLocale(refreshInlineCodeText);
})();
