// @ts-nocheck -- ported from the approved rich-text wireframe; DOM algorithms are kept close to the design source.
/* Formatting commands for the rich-text editor design prototype. */
import { t } from "../i18n/core.ts";
(() => {
  "use strict";

  const RT = window.VeinRichText;
  if (!RT) return;
  const BG_CONTRAST = "#17181a";

  const COMMANDS = {
    bold: "bold",
    italic: "italic",
    underline: "underline",
    strike: "strikeThrough",
    sup: "superscript",
    sub: "subscript",
  };

  function core() {
    return RT.core;
  }

  function focusContext(context) {
    if (!context) return false;
    try {
      context.editable.focus({ preventScroll: true });
      const selection = window.getSelection();
      if (!selection) return false;
      selection.removeAllRanges();
      selection.addRange(context.range.cloneRange());
      return true;
    } catch (_error) {
      return false;
    }
  }

  RT.actionContext = ({ restore = true } = {}) => {
    const context = RT.context({ restore });
    if (!context || !restore) return context;
    focusContext(context);
    return context;
  };

  function ensureCanFormat(editable, kind = "inline") {
    if (!editable) {
      core().showToast(
        kind === "code"
          ? t("先把光标放到正文、引用或待办文字中")
          : t("先把光标放到正文、引用或待办文字中")
      );
      return false;
    }
    if (!RT.isInlineEditable(editable)) {
      core().showToast(t("标题、表格和代码块暂不支持行内格式"));
      return false;
    }
    return true;
  }

  // Encrypted labels are plain text in the saved model. A range that touches
  // one (including a collapsed caret inside its label) must not be wrapped,
  // recoloured or unwrapped: the sanitiser would rebuild the field and drop
  // the formatting, which would make the editor and saved note disagree.
  function rejectSecretFieldRange(range) {
    if (!range) return false;
    const elementFor = (node) => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement);
    const root = elementFor(range.commonAncestorContainer);
    if (root?.closest?.(".vein-secret-field")) {
      core().showToast(t("加密字段内仅支持纯文本编辑"));
      return true;
    }
    const scope = root || document;
    for (const field of Array.from(scope.querySelectorAll(".vein-secret-field"))) {
      try {
        if (range.intersectsNode(field)) {
          core().showToast(t("加密字段内仅支持纯文本编辑"));
          return true;
        }
      } catch (_error) {
        // Detached nodes are covered by the ancestor check above.
      }
    }
    return false;
  }

  function markPendingFromContext(context, overrides = {}) {
    if (!context) return;
    const marks = RT.contentMarksAtSelection(context.editable, context.range);
    RT.pending = {
      ...marks,
      lineHeight: RT.pending.lineHeight,
      lineHeightTouched: RT.pending.lineHeightTouched,
      autoColor: false,
      ...overrides,
    };
    RT.pendingActive = true;
  }

  function updateAfterPendingChange({ escapeExplicit = false } = {}) {
    RT.ensureSeedForSelection({ force: true, escapeExplicit });
    core().updateEditorToolbar();
  }

  function togglePendingMark(kind, context) {
    const marks = context
      ? RT.contentMarksAtSelection(context.editable, context.range)
      : { ...RT.DEFAULT_MARKS };
    const previousPending = RT.pendingActive ? RT.pending[kind] : Boolean(marks[kind]);
    if (!RT.pendingActive) {
      RT.pendingActive = true;
      RT.pending = { ...RT.DEFAULT_MARKS };
      if (kind === "sup" || kind === "sub") {
        const other = kind === "sup" ? "sub" : "sup";
        RT.pending[kind] = !marks[kind];
        RT.pending[other] = false;
        return Boolean(marks[kind] || marks[other]);
      } else {
        // The first click reflects what the toolbar was showing: a collapsed
        // caret inside an already-bold run starts with bold "on", so one click
        // turns the pending bold off rather than making it sticky again.
        RT.pending[kind] = !marks[kind];
      }
      return Boolean(marks[kind]);
    }
    if (kind === "sup" || kind === "sub") {
      const next = !RT.pending[kind];
      RT.pending.sup = false;
      RT.pending.sub = false;
      RT.pending[kind] = next;
      return Boolean(previousPending && !next) || Boolean(
        (kind === "sup" ? marks.sub : marks.sup) && next
      );
    }
    RT.pending[kind] = !RT.pending[kind];
    return Boolean(previousPending && !RT.pending[kind]);
  }

  function runExec(command, value = null) {
    try {
      return document.execCommand(command, false, value);
    } catch (_error) {
      return false;
    }
  }

  function styleWithCss(enabled) {
    try {
      document.execCommand("styleWithCSS", false, enabled);
    } catch (_error) {}
  }

  /**
   * Toggle bold / italic / underline / strike / superscript / subscript.
   * With a range, the native inline command updates the selected text. With a
   * collapsed caret it changes pending marks for ordinary/future input; text
   * that already carries its own formatting keeps it and is never rewritten.
   */
  RT.toggleInlineFormat = (kind) => {
    RT.resetIfNoteChanged();
    if (kind === "code") return RT.toggleInlineCode();
    const context = RT.actionContext();
      if (!context) {
        ensureCanFormat(null, kind);
        return false;
      }
      if (!ensureCanFormat(context.editable, kind)) return false;
      if (rejectSecretFieldRange(context.range)) return false;
      if (context.range.collapsed) {
      if (!["bold", "italic", "underline", "strike", "sup", "sub"].includes(kind)) return false;
      const escapeExplicit = togglePendingMark(kind, context);
      updateAfterPendingChange({ escapeExplicit });
      return true;
    }
    const command = COMMANDS[kind];
    if (!command) return false;
    styleWithCss(false);
    const ok = runExec(command);
    if (!ok) {
      core().showToast(t("当前选区无法应用该格式"));
      return false;
    }
    core().settleInlineEdit();
    const next = RT.context();
    if (next) markPendingFromContext(next);
    core().updateEditorToolbar();
    return true;
  };

  RT.applyColor = (prop, value) => {
    if (!["color", "background"].includes(prop)) return false;
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
      if (!context) {
        ensureCanFormat(null);
        return false;
      }
      if (!ensureCanFormat(context.editable)) return false;
      if (rejectSecretFieldRange(context.range)) return false;
      const defaultValue = prop === "color" ? "var(--ink)" : "transparent";
    if (context.range.collapsed) {
      const nativeMarks = RT.contentMarksAtSelection(context.editable, context.range);
      if (!RT.pendingActive) {
        RT.pendingActive = true;
        RT.pending = { ...RT.DEFAULT_MARKS };
      }
      if (prop === "background") {
        const wasAuto = Boolean(RT.pending.autoColor);
        RT.pending.background = value || null;
        if (value) {
          if (!RT.pending.color || wasAuto) {
            // Pastel highlights are light in both themes. Once background is
            // chosen, give otherwise-inherited text a dark foreground so it
            // stays readable on the dark paper too.
            RT.pending.color = BG_CONTRAST;
            RT.pending.autoColor = true;
          }
        } else if (wasAuto) {
          RT.pending.color = null;
          RT.pending.autoColor = false;
        }
      } else {
        RT.pending.color = value || null;
        RT.pending.autoColor = false;
      }
      const escapeExplicit =
        prop === "color"
          ? Boolean(nativeMarks.color) && nativeMarks.color !== (value || null)
          : Boolean(nativeMarks.background) && nativeMarks.background !== (value || null);
      updateAfterPendingChange({ escapeExplicit });
      return true;
    }
    const marksBefore = RT.contentMarksAtSelection(context.editable, context.range);
    const resetInk = prop === "background" && selectionUsesAutoColor(context.editable, context.range);
    if (!value) {
      // "默认颜色" is implemented as a local override instead of removing
      // ancestor spans: this reliably resets only the selected characters.
      if (prop === "color") clearAutoColorMarkers(context.editable, context.range);
      resettableColorSelection(prop, defaultValue, { inkColor: resetInk });
      core().settleInlineEdit();
      const next = RT.context();
      if (next) {
        markPendingFromContext(next, {
          [prop]: null,
          ...(resetInk ? { color: null } : {}),
          autoColor: false,
        });
      }
      else if (RT.pendingActive) RT.pending[prop] = null;
      core().updateEditorToolbar();
      return true;
    }
    // Always wrap the selected text in a controlled span. Chromium's
    // foreColor/hiliteColor commands can instead style an existing semantic
    // wrapper (for example <u style="color:…">), which would lose the colour
    // when the desktop sanitiser keeps colour styles only on span elements.
    if (!resettableColorSelection(prop, value)) {
      core().showToast(t("当前选区无法应用该颜色"));
      return false;
    }
    let autoContrast = false;
    if (prop === "background" && value && !marksBefore.color) {
      // execCommand("foreColor") returns true but is a no-op when the target
      // colour equals the inherited ink. Wrap explicitly so pastel highlights
      // always carry their own dark foreground in both themes.
      applyAutomaticForeground();
      autoContrast = true;
    }
    if (prop === "color") {
      const live = window.getSelection();
      if (live?.rangeCount) clearAutoColorMarkers(context.editable, live.getRangeAt(0));
    }
    core().settleInlineEdit();
    const next = RT.context();
    if (next) {
      markPendingFromContext(
        next,
        prop === "background" && autoContrast
          ? { background: value, color: BG_CONTRAST, autoColor: true }
          : { [prop]: value, autoColor: false }
      );
    } else if (RT.pendingActive) RT.pending[prop] = value;
    core().updateEditorToolbar();
    return true;
  };

  function subrangeWithin(range, editable) {
    const sub = document.createRange();
    sub.selectNodeContents(editable);
    try {
      if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) {
        sub.setStart(range.startContainer, range.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) {
        sub.setEnd(range.endContainer, range.endOffset);
      }
    } catch (_error) {
      return null;
    }
    return sub.collapsed ? null : sub;
  }

  function resettableColorSelection(prop, value, { inkColor = false, autoColor = false } = {}) {
    const context = RT.context({ restore: true });
    if (!context || context.range.collapsed) return false;
    focusContext(context);
    const live = window.getSelection();
    if (!live?.rangeCount) return false;
    const selectionRange = live.getRangeAt(0).cloneRange();
    const editables = Array.from(core().dom.blocks.querySelectorAll(RT.INLINE_EDITABLE_SELECTOR)).filter(
      (editable) => {
        try {
          return selectionRange.intersectsNode(editable);
        } catch (_error) {
          return false;
        }
      }
    );
    const cssProperty = prop === "color" ? "color" : "background-color";
    const targets = [];
    for (const editable of editables) {
      const sub = subrangeWithin(selectionRange, editable);
      if (!sub) continue;
      const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const valueText = node.nodeValue || "";
        if (
          valueText.replace(/[\u200b\ufeff]/g, "") &&
          !node.parentElement?.closest("code.inline-code, .vein-secret-label, .rt-code-empty") &&
          sub.intersectsNode(node)
        ) {
          const start = node === sub.startContainer ? sub.startOffset : 0;
          const end = node === sub.endContainer ? sub.endOffset : valueText.length;
          if (end > start) targets.push({ node, start, end });
        }
        node = walker.nextNode();
      }
    }
    // If the whole content of an existing colour span is selected, update that
    // span in place. Otherwise live colour-picker drags would nest one wrapper
    // per input event, bloating the DOM and the saved HTML.
    const targetsByNode = new Map(targets.map((target) => [target.node, target]));
    const fullySelected = (holder) => {
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      let hasText = false;
      let candidate = walker.nextNode();
      while (candidate) {
        const text = candidate.nodeValue || "";
        if (text) {
          const target = targetsByNode.get(candidate);
          if (!target || target.start > 0 || target.end < text.length) return false;
          hasText = true;
        }
        candidate = walker.nextNode();
      }
      return hasText;
    };
    for (const target of targets) {
      let holder = target.node.parentElement?.closest("span");
      while (holder && !holder.style.getPropertyValue(cssProperty)) {
        holder = holder.parentElement?.closest("span");
      }
      if (holder && core().dom.blocks.contains(holder) && fullySelected(holder)) {
        target.reuse = holder;
      }
    }
    const wrappedNodes = new Array(targets.length);
    for (let index = targets.length - 1; index >= 0; index -= 1) {
      const target = targets[index];
      const { node, start, end } = target;
      if (!node.isConnected) continue;
      if (target.reuse?.isConnected) {
        target.reuse.style.setProperty(cssProperty, value);
        if (inkColor) target.reuse.style.setProperty("color", "var(--ink)");
        if (autoColor) target.reuse.classList.add("rt-auto-color");
        wrappedNodes[index] = node;
        continue;
      }
      let working = node;
      if (end < (working.nodeValue || "").length) working.splitText(end);
      if (start > 0) working = working.splitText(start);
      const wrapper = document.createElement("span");
      wrapper.style.setProperty(cssProperty, value);
      if (inkColor) wrapper.style.setProperty("color", "var(--ink)");
      if (autoColor) wrapper.classList.add("rt-auto-color");
      working.replaceWith(wrapper);
      wrapper.appendChild(working);
      wrappedNodes[index] = working;
    }
    // Wrapping detaches the selected text nodes and collapses Chromium's live
    // selection. Restore a selection over the wrapped characters so chained
    // commands (automatic foreground after a background colour, and the
    // pending-mark read that follows) still see the original non-collapsed
    // selection instead of dropping a zero-width seed at the old caret.
    const first = wrappedNodes.find(Boolean);
    const last = [...wrappedNodes].reverse().find(Boolean);
    if (first && last) {
      try {
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(last, (last.nodeValue || "").length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (RT.pinnedSelection) RT.refreshPinnedSelection?.();
      } catch (_error) {
        // The wrapped nodes stay in the DOM even if selection cannot move.
      }
    }
    return true;
  }

  function applyAutomaticForeground() {
    const previous = new Set(core().dom.blocks.querySelectorAll("span.rt-auto-color"));
    if (!resettableColorSelection("color", BG_CONTRAST, { autoColor: true })) return false;
    const created = Array.from(core().dom.blocks.querySelectorAll("span.rt-auto-color")).filter(
      (span) => !previous.has(span)
    );
    if (!created.length) return true;
    const first = created[0].firstChild;
    const last = created[created.length - 1].lastChild;
    for (const span of created) {
      let parent = span.parentElement;
      if (!parent || !parent.style.backgroundColor) continue;
      // When the background command produced one wrapper around this exact
      // selection, fold the foreground into it instead of leaving redundant
      // nested spans in the saved HTML.
      const extraContent = Array.from(parent.childNodes).some(
        (node) =>
          node !== span &&
          !(node.nodeType === Node.TEXT_NODE && !(node.nodeValue || "").replace(/[\u200b\f]/g, ""))
      );
      if (extraContent) continue;
      parent.style.color = span.style.color || BG_CONTRAST;
      parent.classList.add("rt-auto-color");
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      span.remove();
    }
    if (first?.isConnected && last?.isConnected) {
      try {
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(last, last.nodeType === Node.TEXT_NODE ? (last.nodeValue || "").length : last.childNodes.length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } catch (_error) {}
    }
    return true;
  }

  function selectedContentTextNodes(editable, range) {
    const nodes = [];
    const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = String(node.nodeValue || "").replace(/[\u200b\ufeff]/g, "");
      if (
        text.trim() &&
        range.intersectsNode(node) &&
        !node.parentElement?.closest("code.inline-code, .vein-secret-label")
      ) {
        nodes.push(node);
      }
      node = walker.nextNode();
    }
    return nodes;
  }

  function nearestInlineColorHolder(node, editable) {
    let current = node.parentElement;
    while (current && current !== editable) {
      if (current.style?.color) return current;
      current = current.parentElement;
    }
    return null;
  }

  function selectedEditableRanges(range) {
    if (!range || range.collapsed) return [];
    const pairs = [];
    for (const editable of Array.from(core().dom.blocks.querySelectorAll(RT.INLINE_EDITABLE_SELECTOR))) {
      try {
        if (!range.intersectsNode(editable)) continue;
      } catch (_error) {
        continue;
      }
      const sub = subrangeWithin(range, editable);
      if (sub) pairs.push([editable, sub]);
    }
    return pairs;
  }

  function selectionUsesAutoColor(editable, range) {
    const pairs = selectedEditableRanges(range);
    if (!pairs.length) return false;
    let found = false;
    for (const [target, sub] of pairs) {
      for (const node of selectedContentTextNodes(target, sub)) {
        const holder = nearestInlineColorHolder(node, target);
        if (!holder || !holder.classList.contains("rt-auto-color")) return false;
        if (RT.colorToHex(window.getComputedStyle(node.parentElement).color) !== BG_CONTRAST) return false;
        found = true;
      }
    }
    return found;
  }

  function clearAutoColorMarkers(editable, range) {
    for (const [target] of selectedEditableRanges(range)) {
      for (const span of Array.from(target.querySelectorAll("span.rt-auto-color"))) {
        if (range.intersectsNode(span)) span.classList.remove("rt-auto-color");
      }
    }
  }

  function unwrapElement(element) {
    if (!element?.parentNode) return;
    if (element.matches("code.rt-code-empty")) {
      element.remove();
      return;
    }
    const parent = element.parentNode;
    while (element.firstChild) parent.insertBefore(element.firstChild, element);
    element.remove();
    parent.normalize();
  }

  function lineBreakTextFromDom(node) {
    if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue || "").replace(/\r/g, "\n");
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return "";
    if (node.nodeType === Node.ELEMENT_NODE && node.tagName === "BR") return "\n";
    return Array.from(node.childNodes).map(lineBreakTextFromDom).join("");
  }

  function plainWithBreaks(editable) {
    return lineBreakTextFromDom(editable).replace(/\u200b/g, "").replace(/\u00a0/g, " ");
  }

  function plainFragmentPreservingSecrets(editable) {
    const fragment = document.createDocumentFragment();
    const appendPlain = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.nodeValue || "").replace(/\u200b/g, "").replace(/\u00a0/g, " ");
        text.split("\n").forEach((line, index) => {
          if (index > 0) fragment.appendChild(document.createElement("br"));
          if (line) fragment.appendChild(document.createTextNode(line));
        });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches?.(".vein-secret-field")) {
        // Clear formatting around a field must never flatten its payload into
        // visible label text. Keep the validated field structure for save.
        fragment.appendChild(node.cloneNode(true));
        return;
      }
      if (node.tagName === "BR") {
        fragment.appendChild(document.createElement("br"));
        return;
      }
      if (node.matches?.(".rt-code-empty")) return;
      for (const child of Array.from(node.childNodes)) appendPlain(child);
    };
    for (const child of Array.from(editable.childNodes)) appendPlain(child);
    return fragment;
  }

  const FORMAT_SELECTOR =
    "a.wikilink, code.inline-code, strong, b, em, i, u, s, strike, del, sup, sub, span.rt-lh, .rt-seed, span[style*='color'], span[style*='background']";

  RT.clearInlineFormatting = () => {
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
    if (!context) {
      core().showToast(t("先把光标放到正文、引用、待办或列表文字中"));
      return false;
    }
      if (!ensureCanFormat(context.editable)) {
        core().showToast(t("当前块没有可清除的字符格式"));
        return false;
      }
      if (rejectSecretFieldRange(context.range)) return false;
      const { editable } = context;
    if (context.range.collapsed) {
      const plain = plainWithBreaks(editable);
      const hasSecret = Boolean(editable.querySelector(".vein-secret-field"));
      if (!plain.trim() && !hasSecret) {
        // An emptied block can still hold pending marks or an empty inline
        // code/seed. Clearing format must reset those even when there is no
        // visible character yet.
        const hadFormatting =
          Boolean(RT.pendingActive) ||
          Boolean(
            editable.querySelector(
              ".rt-seed, code.inline-code, strong, b, em, i, u, s, strike, del, sup, sub, span[style], a.wikilink"
            )
          );
        if (!hadFormatting) return false;
        RT.resetPending();
        editable.replaceChildren(document.createElement("br"));
        editable.focus({ preventScroll: true });
        const selection = window.getSelection();
        const caret = document.createRange();
        caret.setStart(editable, 0);
        caret.collapse(true);
        selection?.removeAllRanges();
        selection?.addRange(caret);
        core().settleInlineEdit();
        core().showToast(t("已清除待输入样式"));
        return true;
      }
      editable.replaceChildren(plainFragmentPreservingSecrets(editable));
      editable.normalize();
      editable.focus({ preventScroll: true });
      const selection = window.getSelection();
      const caret = document.createRange();
      caret.selectNodeContents(editable);
      caret.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(caret);
    } else {
      styleWithCss(false);
      runExec("removeFormat");
      const live = window.getSelection();
      const range = live?.rangeCount ? live.getRangeAt(0).cloneRange() : context.range.cloneRange();
      const nodes = Array.from(editable.querySelectorAll(FORMAT_SELECTOR)).filter((node) => {
        const special = node.matches(
          "a.wikilink, code.inline-code, code.rt-code-empty, .rt-seed, span.rt-lh, span[style*='color'], span[style*='background']"
        );
        try {
          return special ? range.intersectsNode(node) : range.containsNode(node, true);
        } catch (_error) {
          return false;
        }
      });
      nodes.reverse().forEach(unwrapElement);
      editable.normalize();
      if (!editable.textContent?.replace(/[\u200b\u00a0\s]/g, "")) {
        editable.replaceChildren(document.createElement("br"));
      }
    }
    RT.resetPending();
    core().settleInlineEdit();
    core().showToast(
      context.range.collapsed ? t("已清除当前块的字符格式") : t("已清除所选文字的字符格式")
    );
    return true;
  };

  function syncBlockUnitAttrs(block) {
    const unit = core().blockUnitFor(block.id);
    if (!unit) return;
    const indent = RT.canIndentBlock(block) ? RT.clamp(block.indent, 0, 4) : 0;
    const lineHeight = RT.canStyleBlock(block) ? RT.normalizeLineHeight(block.lineHeight) : null;
    if (indent > 0) {
      unit.dataset.rtIndent = String(indent);
      unit.style.setProperty("--rt-indent", String(indent));
    } else {
      delete unit.dataset.rtIndent;
      unit.style.removeProperty("--rt-indent");
    }
    if (lineHeight) {
      unit.dataset.rtLineHeight = String(lineHeight);
      unit.style.setProperty("--rt-line-height", String(lineHeight));
    } else {
      delete unit.dataset.rtLineHeight;
      unit.style.removeProperty("--rt-line-height");
    }
    if (!unit.getAttribute("style")) unit.removeAttribute("style");
  }
  RT.syncBlockUnitAttrs = syncBlockUnitAttrs;

  RT.setLineHeight = (value) => {
    RT.resetIfNoteChanged();
    const normalized = RT.normalizeLineHeight(value);
    const context = RT.actionContext();
    if (!context || !RT.canStyleBlock(context.block)) {
      core().showToast(t("当前块不支持行高调整"));
      return false;
    }
    if (!RT.pendingActive) {
      RT.pendingActive = true;
      RT.pending = { ...RT.DEFAULT_MARKS };
    }
    RT.pending.lineHeight = normalized;
    RT.pending.lineHeightTouched = true;
    const note = core().activeNote();
    if (!note) return false;
    const { editable, range, block } = context;
    if (!range.collapsed) {
      // Line height belongs to the empty content it is chosen for. A selected
      // range already has text, so rewriting its blocks would make existing
      // lines jump; keep the choice queued for the next blank line instead.
      core().updateEditorToolbar();
      return true;
    }
    const line = RT.lineContext(editable, range);
    const blankBlock = RT.blockIsCompletelyBlank(block);
    if (blankBlock && line.blank) {
      // A completely empty block may own the line height: it has no existing
      // text to disturb, and the empty line keeps its height until typed in.
      core().syncFromDOM();
      if (normalized) block.lineHeight = normalized;
      else delete block.lineHeight;
      syncBlockUnitAttrs(block);
      core().settleInlineEdit();
      RT.ensureSeedForSelection({ force: true });
      core().updateEditorToolbar();
      return true;
    }
    if (line.blank) {
      // A new blank line inside a block that already has text gets only an
      // inline seed; earlier lines keep their original line boxes.
      RT.ensureSeedForSelection({ force: true });
    }
    core().updateEditorToolbar();
    return true;
  };

  RT.changeIndent = (delta) => {
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
    if (!context || !RT.canStyleBlock(context.block)) {
      core().showToast(t("当前块不支持缩进"));
      return false;
    }
    const amount = Number(delta) || 0;
    if (!amount) return false;
    const block = context.block;
    const note = core().activeNote();
    if (block.type === "list") {
      const itemId = context.editable.dataset.listId || context.editable.closest(".block-list-item")?.dataset.listId;
      let items = Array.isArray(block.items) && block.items.length ? block.items : null;
      if (!items) {
        // Markdown-loaded lists are one block per item with a derived html
        // body, so there is no items array yet. Materialise the single item
        // before changing its visual depth.
        const fallbackId = itemId || `${block.id}-item-1`;
        items = [{ id: fallbackId, html: block.html || "", depth: 0 }];
        block.items = items;
      }
      const item = items.find((entry) => entry.id === itemId) || (items.length === 1 ? items[0] : null);
      if (!item) return false;
      const depth = RT.clamp(item.depth, 0, 3);
      const next = RT.clamp(depth + amount, 0, 3);
      if (next === depth) {
        core().showToast(amount > 0 ? t("已是最深一级缩进") : t("已是最外层列表"));
        return false;
      }
      core().syncFromDOM();
      item.depth = next;
      core().settleBlockStructure();
      core().focusListItemById(block.id, itemId, "end") || core().focusBlockById(block.id, { position: "end" });
      return true;
    }
    const current = RT.clamp(block.indent, 0, 4);
    const next = RT.clamp(current + amount, 0, 4);
    if (next === current) {
      core().showToast(amount > 0 ? t("已达到最大缩进") : t("已是最外层"));
      return false;
    }
    core().syncFromDOM();
    if (next) block.indent = next;
    else delete block.indent;
    syncBlockUnitAttrs(block);
    core().settleInlineEdit();
    core().updateEditorToolbar();
    return true;
  };

  RT.setListStyle = (style, { ordered = true } = {}) => {
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
    if (!context) {
      core().showToast(t("先把光标放到要设置为列表的正文中"));
      return false;
    }
    const note = core().activeNote();
    if (!note) return false;
    const { blockId } = context;
    const itemId = context.editable.dataset.listId || "";
    const validStyle = RT.LIST_STYLES.includes(style) ? style : "classic";
    core().syncFromDOM();
    let block = note.blocks.find((entry) => entry.id === blockId);
    if (!block || ["table", "hr", "code"].includes(block.type)) {
      core().showToast(t("当前块不支持转换为列表"));
      return false;
    }
    if (block.type !== "list") {
      const changed = core().changeBlockType(blockId, ordered ? "ol" : "ul", { focus: false });
      if (!changed) return false;
      block = core().activeNote()?.blocks.find((entry) => entry.id === blockId);
      if (!block) return false;
    } else {
      block.ordered = Boolean(ordered);
      if (!ordered) delete block.start;
    }
    if (block.ordered) {
      // Markdown reloads a list as one block per line, so the chosen style
      // belongs to the whole contiguous ordered run, not only the clicked line.
      const blocks = core().activeNote()?.blocks || note.blocks;
      const index = blocks.findIndex((entry) => entry.id === blockId);
      let first = index;
      while (first > 0 && blocks[first - 1]?.type === "list" && blocks[first - 1].ordered) first -= 1;
      let last = index;
      while (last + 1 < blocks.length && blocks[last + 1]?.type === "list" && blocks[last + 1].ordered) last += 1;
      for (let at = first; at <= last; at += 1) blocks[at].listStyle = validStyle;
    } else {
      delete block.listStyle;
    }
    core().settleBlockStructure();
    if (itemId && block.ordered) core().focusListItemById(blockId, itemId, "end");
    else if (itemId) core().focusListItemById(blockId, itemId, "end");
    else core().focusBlockById(blockId, { position: "end" });
    return true;
  };

  RT.convertCurrentBlockToCode = () => {
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
    if (!context) {
      core().showToast(t("先把光标放到正文或引用中"));
      return false;
    }
    if (["table", "hr", "code"].includes(context.block.type)) {
      core().showToast(
        context.block.type === "code" ? t("当前已经是代码块") : t("当前块不能转为代码块")
      );
      return false;
    }
    core().syncFromDOM();
    const done = core().changeBlockType(context.blockId, "code", { focus: true });
    if (done) core().updateEditorToolbar();
    return done;
  };

  RT.toggleUnorderedList = () => {
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
    if (!context || !RT.canStyleBlock(context.block)) {
      core().showToast(t("当前块不支持转换为无序列表"));
      return false;
    }
    core().syncFromDOM();
    const { block, blockId } = context;
    const itemId = context.editable.dataset.listId || "";
    if (block.type === "list" && !block.ordered) {
      const changed = core().changeBlockType(blockId, "p", { focus: true });
      if (changed) core().updateEditorToolbar();
      return changed;
    }
    if (block.type === "list" && block.ordered) {
      block.ordered = false;
      delete block.start;
      delete block.listStyle;
      core().settleBlockStructure();
      if (itemId) core().focusListItemById(blockId, itemId, "end");
      else core().focusBlockById(blockId, { position: "end" });
      return true;
    }
    const changed = core().changeBlockType(blockId, "ul", { focus: true });
    if (changed) core().updateEditorToolbar();
    return changed;
  };

  /* ─────────────────────────  Inline code  ───────────────────────── */

  RT.isPlaceholderCode = (code) =>
    Boolean(
      code &&
        code.matches?.("code.inline-code") &&
        (code.classList.contains("rt-code-empty") ||
          !String(code.textContent || "").replace(/[\u200b\u00a0\s]/g, ""))
    );

  function makeCodePlaceholder() {
    const code = document.createElement("code");
    code.className = "inline-code rt-code-empty";
    code.dataset.placeholder = t("输入代码");
    code.dataset.rtTyping = "1";
    code.setAttribute("title", t("行内代码：输入内容后继续输入即可回到普通文本"));
    code.appendChild(document.createTextNode("\u200b"));
    return code;
  }

  function caretInsideCode(code) {
    const selection = window.getSelection();
    if (!code || !selection) return;
    code.dataset.rtTyping = "1";
    const editable = code.closest('[contenteditable="true"]');
    const range = document.createRange();
    range.selectNodeContents(code);
    range.collapse(false);
    editable?.focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
    if (editable) core().state.editorSelection = { editable, range: range.cloneRange() };
  }

  function insertCodePlaceholder(context) {
    const { editable, range } = context;
    const seed = RT.closestSeed(range.startContainer, editable);
    if (seed && RT.seedIsEmpty(seed)) {
      // Keep the caret at the seed's position while replacing it with code.
      const parent = seed.parentNode;
      const index = Array.prototype.indexOf.call(parent.childNodes, seed);
      seed.remove();
      const caret = document.createRange();
      caret.setStart(parent, Math.min(index, parent.childNodes.length));
      caret.collapse(true);
      const selection = window.getSelection();
      editable.focus({ preventScroll: true });
      selection?.removeAllRanges();
      selection?.addRange(caret);
      range.setStart(parent, Math.min(index, parent.childNodes.length));
      range.collapse(true);
    }
    const code = makeCodePlaceholder();
    try {
      range.insertNode(code);
    } catch (_error) {
      return false;
    }
    caretInsideCode(code);
    core().rememberEditorSelection();
    core().updateEditorToolbar();
    return true;
  }

  RT.toggleInlineCode = () => {
    RT.resetIfNoteChanged();
    const context = RT.actionContext();
      if (!context) {
        ensureCanFormat(null, "code");
        return false;
      }
      if (!ensureCanFormat(context.editable, "code")) return false;
      if (rejectSecretFieldRange(context.range)) return false;
      const { editable, range } = context;
    const elementFor = (node) => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement);
    if (range.collapsed) {
      const startCode = elementFor(range.startContainer)?.closest("code.inline-code");
      if (startCode && editable.contains(startCode)) {
        const parent = startCode.parentNode;
        const index = Array.prototype.indexOf.call(parent.childNodes, startCode);
        const hadText = !RT.isPlaceholderCode(startCode);
        unwrapElement(startCode);
        const caret = document.createRange();
        caret.setStart(parent, Math.min(index + (hadText ? 1 : 0), parent.childNodes.length));
        caret.collapse(true);
        const selection = window.getSelection();
        editable.focus({ preventScroll: true });
        selection?.removeAllRanges();
        selection?.addRange(caret);
        core().settleInlineEdit();
        return true;
      }
      const inserted = insertCodePlaceholder(context);
      return inserted;
    }
    const selectedCodes = new Set();
    let selectedPlainText = false;
    const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
      if (
        String(textNode.nodeValue || "").replace(/[\u200b\ufeff]/g, "") &&
        range.intersectsNode(textNode)
      ) {
        const owner = textNode.parentElement?.closest("code.inline-code");
        if (owner && editable.contains(owner)) selectedCodes.add(owner);
        else selectedPlainText = true;
      }
      textNode = walker.nextNode();
    }
    if (selectedCodes.size) {
      if (selectedCodes.size === 1 && !selectedPlainText) {
        unwrapElement(Array.from(selectedCodes)[0]);
        core().settleInlineEdit();
        return true;
      }
      core().showToast(t("选区只覆盖部分行内代码；请完整选中这段代码，或避开代码后再设置"));
      return false;
    }
    if (range.startContainer !== range.endContainer) {
      const startEdit = elementFor(range.startContainer)?.closest('[contenteditable="true"]');
      const endEdit = elementFor(range.endContainer)?.closest('[contenteditable="true"]');
      if (startEdit !== endEdit) {
        core().showToast(t("请在同一段文字中选择后再设为行内代码"));
        return false;
      }
    }
    const text = range.toString().replace(/\u200b/g, "");
    if (!text) {
      core().showToast(t("先选择一段文字，再设为行内代码"));
      return false;
    }
    const fragment = range.extractContents();
    const code = document.createElement("code");
    code.className = "inline-code";
    code.textContent = fragment.textContent || "";
    if (!code.textContent) return false;
    range.insertNode(code);
    const after = document.createRange();
    after.setStartAfter(code);
    after.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(after);
    core().settleInlineEdit();
    return true;
  };

  // Text-node cleanup used by the code component in rich-text-events.js.
  RT.unwrapElement = unwrapElement;
})();
