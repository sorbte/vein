// @ts-nocheck -- ported from the approved rich-text wireframe; DOM algorithms are kept close to the design source.
/* Shared state and DOM helpers for the rich-text design prototype.
   New formatting capabilities live in components/editor; editor.js only exposes
   its document model and editor commands through window.VeinEditorCore. */
(() => {
  "use strict";

  const RT = (window.VeinRichText = window.VeinRichText || {});
  const INLINE_EDITABLE_SELECTOR =
    ".block-p, .doc-lede, .block-quote, .block-callout, .task-text, .block-list-item";
  const BLOCK_STYLE_TYPES = new Set(["lead", "p", "heading", "quote", "callout", "tasks", "list"]);
  const LINE_HEIGHTS = [1, 1.15, 1.5, 1.75, 2, 2.5, 3];
  const LIST_STYLES = ["classic", "chinese", "outline"];
  const DEFAULT_MARKS = Object.freeze({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    sup: false,
    sub: false,
    color: null,
    background: null,
    lineHeight: null,
    lineHeightTouched: false,
    autoColor: false,
  });

  RT.core = null;
  RT.pending = { ...DEFAULT_MARKS };
  RT.pendingActive = false;
  RT.pinnedSelection = null;
  RT.currentNoteId = null;
  RT.internal = false;
  RT.INLINE_EDITABLE_SELECTOR = INLINE_EDITABLE_SELECTOR;
  RT.LINE_HEIGHTS = LINE_HEIGHTS;
  RT.LIST_STYLES = LIST_STYLES;
  RT.DEFAULT_MARKS = DEFAULT_MARKS;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
  RT.clamp = clamp;

  function elementOf(node) {
    if (!node) return null;
    return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  }
  RT.elementOf = elementOf;

  RT.isInlineEditable = (editable) =>
    Boolean(editable && editable.isConnected && editable.matches(INLINE_EDITABLE_SELECTOR));

  RT.normalizeLineHeight = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0.8 && number <= 4 ? number : null;
  };

  RT.blockType = (block) => (block?.type === "lead" ? "p" : block?.type || "p");
  RT.canStyleBlock = (block) => Boolean(block && BLOCK_STYLE_TYPES.has(block.type));
  RT.canIndentBlock = RT.canStyleBlock;

  RT.blockWrapAttrs = (block) => {
    if (!block || !RT.canStyleBlock(block)) return "";
    const attrs = [];
    const indent = clamp(block.indent, 0, 4);
    const lineHeight = RT.normalizeLineHeight(block.lineHeight);
    const style = [];
    if (indent > 0) {
      attrs.push(`data-rt-indent="${indent}"`);
      style.push(`--rt-indent:${indent}`);
    }
    if (lineHeight) {
      attrs.push(`data-rt-line-height="${lineHeight}"`);
      style.push(`--rt-line-height:${lineHeight}`);
    }
    if (style.length) attrs.push(`style="${style.join(";")}"`);
    return attrs.length ? ` ${attrs.join(" ")}` : "";
  };

  RT.normalizeListStyle = (block) => {
    if (!block?.ordered) return "bullet";
    return LIST_STYLES.includes(block.listStyle) ? block.listStyle : "classic";
  };

  RT.listAttrs = (block) => ` data-rt-list-style="${RT.normalizeListStyle(block)}"`;

  const zhDigits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  function chineseNumber(value) {
    const number = Math.max(1, Math.floor(Number(value) || 1));
    if (number <= 10) return zhDigits[number];
    if (number < 20) return `十${number === 10 ? "" : zhDigits[number - 10]}`;
    if (number < 100) {
      const tens = Math.floor(number / 10);
      const ones = number % 10;
      return `${zhDigits[tens]}十${ones ? zhDigits[ones] : ""}`;
    }
    return String(number);
  }

  function alphaNumber(value) {
    const number = Math.max(1, Math.floor(Number(value) || 1));
    let label = "";
    let current = number;
    while (current > 0) {
      current -= 1;
      label = String.fromCharCode(97 + (current % 26)) + label;
      current = Math.floor(current / 26);
    }
    return label;
  }

  function romanNumber(value) {
    const table = [
      [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
      [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
    ];
    let number = Math.max(1, Math.floor(Number(value) || 1));
    let label = "";
    for (const [amount, token] of table) {
      while (number >= amount) {
        label += token;
        number -= amount;
      }
    }
    return label;
  }

  function markerText(style, counters, depth) {
    const c = counters.map((value) => Math.max(1, value));
    if (style === "bullet") return ["•", "◦", "▪", "•"][Math.min(depth, 3)];
    if (style === "chinese") {
      if (depth === 0) return `${chineseNumber(c[0])}、`;
      if (depth === 1) return `（${chineseNumber(c[1])}）`;
      if (depth === 2) return `${c[2]}.`;
      return `（${c[3]}）`;
    }
    if (style === "outline") {
      if (depth === 0) return `${c[0]}.`;
      return `${c.slice(0, depth + 1).join(".")}`;
    }
    if (depth === 0) return `${c[0]}.`;
    if (depth === 1) return `${alphaNumber(c[1])}.`;
    if (depth === 2) return `${romanNumber(c[2])}.`;
    return `${c[3]}.`;
  }

  function markerWidth(label, style, depth) {
    if (style === "bullet") return 1.05;
    let width = 0.2;
    for (const character of String(label)) {
      if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(character)) width += 1;
      else if (character === ".") width += 0.28;
      else if (character === "（" || character === "）") width += 1;
      else width += 0.58;
    }
    return Math.max(1.25, width + 0.15 * Math.min(depth, 2));
  }

  RT.listMarkers = (block) => {
    const style = RT.normalizeListStyle(block);
    const items = block?.type === "list" ? block.items || [] : [];
    const counters = [0, 0, 0, 0];
    const start = Math.max(1, Number.parseInt(block?.start, 10) || 1);
    if (block?.ordered) counters[0] = start - 1;
    let lastDepth = 0;
    return items.map((item) => {
      const depth = clamp(item?.depth, 0, 3);
      if (depth > lastDepth + 1) {
        // A first nested item without a preceding parent still needs a parent
        // counter so outline labels never render as ".1" or "0.1".
      }
      counters[depth] += 1;
      for (let level = depth + 1; level < counters.length; level += 1) counters[level] = 0;
      for (let level = 0; level < depth; level += 1) {
        if (!counters[level]) counters[level] = 1;
      }
      lastDepth = depth;
      const label = markerText(style, counters, depth);
      return { depth, label, style, width: markerWidth(label, style, depth) };
    });
  };

  /**
   * Desktop notes store each legacy Markdown list line as its own list block
   * (one item), so marker counters must continue across the contiguous list
   * run rather than restarting inside every block. Items inside a multi-item
   * block are numbered in the same pass.
   */
  RT.listMarkersForBlocks = (blocks) => {
    const result = new Map();
    const counters = [0, 0, 0, 0];
    let activeKind = "";
    let previousKind = "";
    let nextOrdered = 1;
    for (const block of Array.isArray(blocks) ? blocks : []) {
      if (!block || block.type !== "list") {
        activeKind = "";
        previousKind = "";
        nextOrdered = 1;
        counters.fill(0);
        continue;
      }
      const kind = block.ordered ? "ol" : "ul";
      const items =
        Array.isArray(block.items) && (block.items.length || !block.html)
          ? block.items
          : [{ html: block.html || "" }];
      const explicit = Number(block.start);
      const hasExplicit = Number.isInteger(explicit) && explicit >= 1;
      let start = 1;
      if (block.ordered) {
        start = hasExplicit ? explicit : previousKind === kind ? nextOrdered : 1;
        nextOrdered = start + Math.max(1, items.length);
      }
      if (kind !== activeKind) {
        counters.fill(0);
        activeKind = kind;
        if (block.ordered) counters[0] = start - 1;
      } else if (block.ordered && hasExplicit) {
        counters.fill(0);
        counters[0] = start - 1;
      }
      const style = RT.normalizeListStyle(block);
      const entries = items.map((item) => {
        const depth = clamp(item?.depth, 0, 3);
        counters[depth] += 1;
        for (let level = depth + 1; level < counters.length; level += 1) counters[level] = 0;
        for (let level = 0; level < depth; level += 1) {
          if (!counters[level]) counters[level] = 1;
        }
        const label = markerText(style, counters, depth);
        return { depth, label, style, width: markerWidth(label, style, depth) };
      });
      result.set(block.id, entries);
      previousKind = kind;
    }
    return result;
  };

  RT.listItemAttrs = (block, item, index, items) => {
    const entry = RT.listMarkers({ ...block, items: items || block.items || [] })[index];
    if (!entry) return "";
    return (
      ` data-rt-depth="${entry.depth}" data-rt-marker="${escapeAttribute(entry.label)}"` +
      ` style="--rt-depth:${entry.depth};--rt-marker-width:${entry.width.toFixed(2)}em"`
    );
  };

  function escapeAttribute(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }
  RT.escapeAttribute = escapeAttribute;

  RT.parseColor = (value) => {
    const text = String(value || "").trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
    if (hex) {
      let digits = hex[1];
      if (digits.length <= 4) digits = digits.split("").map((character) => character + character).join("");
      const red = Number.parseInt(digits.slice(0, 2), 16);
      const green = Number.parseInt(digits.slice(2, 4), 16);
      const blue = Number.parseInt(digits.slice(4, 6), 16);
      const alpha = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1;
      return { r: red, g: green, b: blue, a: alpha };
    }
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i.exec(text);
    if (!match) return null;
    const [red, green, blue] = match.slice(1, 4).map((part) => clamp(Math.round(Number(part)), 0, 255));
    const alpha = match[4] === undefined ? 1 : clamp(Number(match[4]), 0, 1);
    return { r: red, g: green, b: blue, a: Number.isFinite(alpha) ? alpha : 1 };
  };

  RT.colorToCss = (value) => {
    const parsed = RT.parseColor(value);
    if (!parsed) return null;
    const rgb = [parsed.r, parsed.g, parsed.b].map((part) => clamp(Math.round(part), 0, 255));
    if (parsed.a >= 0.999) {
      return `#${rgb.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
    }
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(Number(parsed.a.toFixed(3)), 0, 1)})`;
  };

  RT.colorToHex = (value) => {
    const parsed = RT.parseColor(value);
    if (!parsed) return null;
    return `#${[parsed.r, parsed.g, parsed.b]
      .map((part) => clamp(Math.round(part), 0, 255).toString(16).padStart(2, "0"))
      .join("")}`;
  };

  RT.isTransparentColor = (value) => {
    const text = String(value || "").trim().toLowerCase();
    return !text || text === "transparent" || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(text);
  };

  RT.resetPending = () => {
    RT.pending = { ...DEFAULT_MARKS };
    RT.pendingActive = false;
  };

  RT.resetIfNoteChanged = () => {
    const note = RT.core?.activeNote();
    if (!note) return;
    if (RT.currentNoteId === null) {
      RT.currentNoteId = note.id;
      return;
    }
    if (RT.currentNoteId !== note.id) {
      RT.currentNoteId = note.id;
      RT.resetPending();
    }
  };

  RT.attachCore = (core) => {
    RT.core = core;
    RT.currentNoteId = core.activeNote()?.id || null;
    RT.bindEvents?.();
  };

  RT.blockForEditable = (editable) => {
    const core = RT.core;
    if (!core || !editable) return null;
    const unit = editable.closest(".block-unit");
    const blockId = unit?.dataset.blockId;
    if (!blockId) return null;
    return core.activeNote()?.blocks?.find((block) => block.id === blockId) || null;
  };

  /**
   * Return the editing context for the live selection, falling back to the
   * last selection stored by the editor while a toolbar popup has focus.
   */
  RT.context = ({ restore = false } = {}) => {
    const core = RT.core;
    if (!core) return null;
    const { state, dom } = core;
    if (state.mode !== "edit") return null;
    // A popover that owns focus (the custom colour picker) pins the editor
    // selection it was opened for. Every live colour change then targets that
    // selection instead of a collapsed caret or a transient pending seed.
    const pinned = RT.pinnedSelection;
    if (pinned?.editable?.isConnected && pinned.range?.commonAncestorContainer?.isConnected && dom.blocks.contains(pinned.editable)) {
      const editable = pinned.editable;
      const range = pinned.range.cloneRange();
      const block = RT.blockForEditable(editable);
      if (block) {
        if (restore) {
          try {
            editable.focus({ preventScroll: true });
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range.cloneRange());
          } catch (_error) {
            return null;
          }
        }
        return {
          editable,
          range,
          block,
          blockId: block.id,
          type: RT.blockType(block),
          inlineAllowed: RT.isInlineEditable(editable),
        };
      }
    }
    if (pinned) RT.pinnedSelection = null;
    const selection = window.getSelection();
    let editable = null;
    let range = null;
    let liveSelection = null;
    if (selection?.rangeCount) {
      const live = selection.getRangeAt(0);
      liveSelection = live;
      const candidate = elementOf(live.commonAncestorContainer)?.closest?.('[contenteditable="true"]');
      if (candidate && dom.blocks.contains(candidate)) {
        editable = candidate;
        range = live.cloneRange();
      }
    }
    // A real non-collapsed selection outside one editable (for example a
    // cross-block selection) must be rejected instead of silently replacing
    // the old saved range and formatting the wrong text.
    if (!editable && liveSelection && !liveSelection.collapsed) return null;
    if (!editable) {
      const saved = state.editorSelection;
      if (saved?.editable?.isConnected && dom.blocks.contains(saved.editable) && saved.range?.commonAncestorContainer?.isConnected) {
        editable = saved.editable;
        range = saved.range.cloneRange();
        if (restore) {
          try {
            editable.focus({ preventScroll: true });
            selection.removeAllRanges();
            selection.addRange(range.cloneRange());
          } catch (_error) {
            return null;
          }
        }
      }
    }
    if (!editable || !range) return null;
    const block = RT.blockForEditable(editable);
    if (!block) return null;
    return {
      editable,
      range,
      block,
      blockId: block.id,
      type: RT.blockType(block),
      inlineAllowed: RT.isInlineEditable(editable),
    };
  };

  /**
   * Pin a non-collapsed editor range for the lifetime of a focus-owning colour
   * picker. Collapsed support text is intentionally left unpinned so it keeps
   * flowing through the existing pending-style seed lifecycle.
   */
  RT.pinSelection = () => {
    const core = RT.core;
    if (!core || core.state.mode !== "edit") return false;
    const selection = window.getSelection();
    if (!selection?.rangeCount) {
      RT.pinnedSelection = null;
      return false;
    }
    const live = selection.getRangeAt(0);
    if (live.collapsed) {
      RT.pinnedSelection = null;
      return false;
    }
    const editable = elementOf(live.commonAncestorContainer)?.closest?.('[contenteditable="true"]');
    if (!editable || !core.dom.blocks.contains(editable)) {
      RT.pinnedSelection = null;
      return false;
    }
    RT.pinnedSelection = { editable, range: live.cloneRange() };
    core.state.editorSelection = { editable, range: live.cloneRange() };
    return true;
  };

  RT.unpinSelection = () => {
    RT.pinnedSelection = null;
  };

  RT.restorePinnedSelection = () => {
    const core = RT.core;
    const pinned = RT.pinnedSelection;
    if (!core || !pinned?.editable?.isConnected || !pinned.range?.commonAncestorContainer?.isConnected) {
      RT.pinnedSelection = null;
      return false;
    }
    try {
      pinned.editable.focus({ preventScroll: true });
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(pinned.range.cloneRange());
      core.state.editorSelection = { editable: pinned.editable, range: pinned.range.cloneRange() };
      return true;
    } catch (_error) {
      return false;
    }
  };

  /**
   * Wrapping selected text temporarily detaches its text nodes, which
   * collapses live DOM ranges. After the wrapper restores the visual
   * selection, refresh the pin from that restored range so the next live
   * colour tweak still targets the same characters.
   */
  RT.refreshPinnedSelection = () => {
    if (!RT.pinnedSelection || !RT.core) return false;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return false;
    const live = selection.getRangeAt(0);
    if (live.collapsed) return false;
    const editable = elementOf(live.commonAncestorContainer)?.closest?.('[contenteditable="true"]');
    if (!editable || editable !== RT.pinnedSelection.editable) return false;
    RT.pinnedSelection = { editable, range: live.cloneRange() };
    RT.core.state.editorSelection = { editable, range: live.cloneRange() };
    return true;
  };

  RT.closestSeed = (node, editable) => {
    const element = elementOf(node);
    const seed = element?.closest?.(".rt-seed");
    return seed && (!editable || editable.contains(seed)) ? seed : null;
  };

  function seedIsEmpty(seed) {
    if (!seed) return true;
    return !String(seed.textContent || "").replace(/[\u200b\u00a0\s]/g, "");
  }
  RT.seedIsEmpty = seedIsEmpty;

  function textFromFragment(node, { skipSeedWrapper = false } = {}) {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.nodeValue || "").replace(/\r/g, "\n");
    }
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      return Array.from(node.childNodes).map((child) => textFromFragment(child)).join("");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    if (node.matches(".block-rail, .table-tools, .rt-seed-placeholder")) return "";
    if (node.tagName === "BR") return "\n";
    if (node.matches("code.inline-code") || node.matches(".rt-code-empty, img, hr")) {
      const codeText = String(node.textContent || "").replace(/[\u200b\u00a0\s]/g, "");
      if (!codeText) return "\uFFFC";
    }
    return Array.from(node.childNodes).map((child) => textFromFragment(child)).join("");
  }
  function contextText(editable, range, side) {
    const probe = document.createRange();
    probe.selectNodeContents(editable);
    if (side === "before") probe.setEnd(range.startContainer, range.startOffset);
    else probe.setStart(range.endContainer, range.endOffset);
    return textFromFragment(probe.cloneContents());
  }

  RT.lineContext = (editable, range) => {
    if (!editable || !range) return { blank: false, seed: null };
    const before = contextText(editable, range, "before");
    const after = contextText(editable, range, "after");
    const beforeLine = before.split("\n").pop() || "";
    const afterLine = after.split("\n")[0] || "";
    const visible = `${beforeLine}${afterLine}`.replace(/[\s\u200b\u00a0]/g, "");
    const seed = RT.closestSeed(range.startContainer, editable) || RT.closestSeed(range.endContainer, editable);
    return { blank: !visible, seed, beforeLine, afterLine };
  };

  RT.editableIsCompletelyBlank = (editable) => {
    if (!editable) return false;
    const text = textFromFragment(editable).replace(/[\s\u200b\u00a0\ufffc]/g, "");
    return !text;
  };

  RT.blockIsCompletelyBlank = (block) => {
    if (!block) return false;
    const unit = RT.core?.blockUnitFor?.(block.id);
    const editables = unit ? Array.from(unit.querySelectorAll('[data-editable="true"]')) : [];
    if (!editables.length) return false;
    // List and task blocks share one block-level line height across all their
    // editable items. A single blank item must not restyle older siblings.
    return editables.every((editable) => RT.editableIsCompletelyBlank(editable));
  };

  const TAG_MARKERS = [
    ["bold", "strong,b"],
    ["italic", "em,i"],
    ["underline", "u"],
    ["strike", "s,strike,del"],
    ["sup", "sup"],
    ["sub", "sub"],
  ];

  RT.marksAtNode = (node, editable) => {
    const marks = { ...DEFAULT_MARKS };
    const element = elementOf(node);
    if (!element || !editable || !editable.contains(element)) return marks;
    let current = element;
    let guard = 0;
    while (current && guard < 30) {
      guard += 1;
      for (const [key, selector] of TAG_MARKERS) {
        if (marks[key]) continue;
        if (current.matches?.(selector)) marks[key] = true;
      }
      if (current === editable) break;
      current = current.parentElement;
    }
    const style = window.getComputedStyle(element);
    marks.bold = marks.bold || Number(style.fontWeight) >= 600;
    marks.italic = marks.italic || style.fontStyle === "italic";
    const decoration = `${style.textDecorationLine || ""} ${style.textDecoration || ""}`;
    marks.underline = marks.underline || /underline/.test(decoration);
    marks.strike = marks.strike || /line-through/.test(decoration);
    let colorFound = false;
    let backgroundFound = false;
    let currentStyle = element;
    let styleGuard = 0;
    while (currentStyle && styleGuard < 30 && editable.contains(currentStyle)) {
      styleGuard += 1;
      const inlineColor = currentStyle.style?.color || "";
      if (!colorFound && inlineColor) {
        colorFound = true;
        marks.color = /var\(--ink\)/i.test(inlineColor) ? null : RT.colorToCss(inlineColor);
      }
      const inlineBackground = currentStyle.style?.backgroundColor || "";
      if (!backgroundFound && inlineBackground) {
        backgroundFound = true;
        marks.background = RT.isTransparentColor(inlineBackground)
          ? null
          : RT.colorToCss(inlineBackground);
      }
      if (currentStyle === editable) break;
      currentStyle = currentStyle.parentElement;
    }
    return marks;
  };

  function selectionTextNodes(range, editable) {
    const nodes = [];
    const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const inSeed = RT.closestSeed(node, editable);
      const visible = (node.nodeValue || "").replace(/[\u200b\ufeff]/g, "");
      if (visible && !node.parentElement?.closest("code.rt-code-empty")) {
        if (range.collapsed) {
          if (node === range.startContainer) nodes.push(node);
        } else if (range.intersectsNode(node)) {
          nodes.push(node);
        }
      }
      node = walker.nextNode();
    }
    return nodes;
  }

  RT.contentMarksAtSelection = (editable, range) => {
    if (!editable || !range) return { ...DEFAULT_MARKS };
    if (range.collapsed) {
      let base = range.startContainer;
      if (base.nodeType === Node.ELEMENT_NODE && base.childNodes[range.startOffset]) {
        // At a boundary prefer the element that will receive new input when it
        // is an inline mark wrapper; otherwise use the element itself.
        const candidate = base.childNodes[range.startOffset];
        if (candidate.nodeType === Node.TEXT_NODE) base = candidate;
      }
      return RT.marksAtNode(base, editable);
    }
    const nodes = selectionTextNodes(range, editable);
    if (!nodes.length) return RT.marksAtNode(range.startContainer, editable);
    const result = RT.marksAtNode(nodes[0], editable);
    for (const node of nodes.slice(1)) {
      const next = RT.marksAtNode(node, editable);
      result.bold = result.bold && next.bold;
      result.italic = result.italic && next.italic;
      result.underline = result.underline && next.underline;
      result.strike = result.strike && next.strike;
      result.sup = result.sup && next.sup;
      result.sub = result.sub && next.sub;
      if (result.color !== next.color) result.color = null;
      if (result.background !== next.background) result.background = null;
    }
    return result;
  };

  RT.effectiveMarks = (context = RT.context()) => {
    if (!context) return { marks: { ...DEFAULT_MARKS }, source: "none" };
    if (context.range.collapsed && RT.pendingActive) {
      return { marks: { ...RT.pending }, source: "pending" };
    }
    return {
      marks: RT.contentMarksAtSelection(context.editable, context.range),
      source: "content",
    };
  };

  RT.currentLineHeight = (context = RT.context()) => {
    if (!context) return null;
    if (context.range.collapsed) {
      const line = RT.lineContext(context.editable, context.range);
      // Pending line height is only truthful on an empty line. On existing
      // text the toolbar reports the line's own current height, even while a
      // different height stays queued for the next blank line.
      if (line.blank && RT.pendingActive) {
        if (RT.pending.lineHeightTouched) return RT.pending.lineHeight;
        if (RT.pending.lineHeight) return RT.pending.lineHeight;
      }
    }
    if (!context.range.collapsed) {
      const units = RT.selectedBlockUnits(context.range).filter((unit) => {
        const block = RT.core.activeNote()?.blocks?.find((entry) => entry.id === unit.dataset.blockId);
        return RT.canStyleBlock(block);
      });
      if (units.length) {
        const values = units.map((unit) => RT.normalizeLineHeight(
          RT.core.activeNote()?.blocks?.find((entry) => entry.id === unit.dataset.blockId)?.lineHeight
        ));
        return values.every((value) => value === values[0]) ? values[0] : null;
      }
    }
    const element = elementOf(context.range.startContainer);
    if (element) {
      const lhHolder = element.closest?.(".rt-seed[data-rt-lh], .rt-lh");
      if (lhHolder && context.editable.contains(lhHolder)) {
        const value = RT.normalizeLineHeight(lhHolder.dataset.rtLh || lhHolder.style.lineHeight);
        if (value) return value;
      }
    }
    return RT.normalizeLineHeight(context.block.lineHeight);
  };

  RT.selectedBlockUnits = (range) => {
    const core = RT.core;
    if (!core || !range || range.collapsed) return [];
    return Array.from(core.dom.blocks.querySelectorAll(".block-unit")).filter((unit) => {
      const editables = unit.querySelectorAll('[data-editable="true"]');
      for (const editable of editables) {
        try {
          if (range.intersectsNode(editable)) return true;
        } catch (_error) {}
      }
      return false;
    });
  };

  RT.seedSignature = (marks) =>
    JSON.stringify({
      bold: Boolean(marks.bold),
      italic: Boolean(marks.italic),
      underline: Boolean(marks.underline),
      strike: Boolean(marks.strike),
      sup: Boolean(marks.sup),
      sub: Boolean(marks.sub),
      color: marks.color || "",
      background: marks.background || "",
      lineHeight: marks.lineHeight || "",
    });

  function makeSeed(marks, lineHeight) {
    const root = document.createElement("span");
    root.className = "rt-seed";
    root.dataset.rtSeed = "true";
    if (lineHeight) {
      root.dataset.rtLh = String(lineHeight);
      root.style.lineHeight = String(lineHeight);
    }
    let inner = root;
    const wrap = (tag) => {
      const element = document.createElement(tag);
      inner.appendChild(element);
      inner = element;
    };
    if (marks.bold) wrap("strong");
    if (marks.italic) wrap("em");
    if (marks.underline) wrap("u");
    if (marks.strike) wrap("s");
    if (marks.sup) wrap("sup");
    else if (marks.sub) wrap("sub");
    if (marks.color || marks.background) {
      const color = document.createElement("span");
      if (marks.autoColor && marks.background) color.classList.add("rt-auto-color");
      if (marks.color) color.style.color = marks.color;
      if (marks.background) color.style.backgroundColor = marks.background;
      inner.appendChild(color);
      inner = color;
    }
    inner.appendChild(document.createTextNode("\u200b"));
    root.dataset.rtSignature = RT.seedSignature({ ...marks, lineHeight: lineHeight || null });
    return { root, inner };
  }

  function setCaretInsideSeed(seed, inner) {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(inner);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    const editable = seed.closest('[contenteditable="true"]');
    if (editable && RT.core) {
      RT.core.state.editorSelection = { editable, range: range.cloneRange() };
    }
  }

  const INLINE_ESCAPE_WRAPPERS = new Set([
    "STRONG", "B", "EM", "I", "U", "S", "STRIKE", "DEL", "SUP", "SUB", "SPAN", "CODE", "A",
  ]);

  function outermostInlineWrapper(node, editable) {
    let current = elementOf(node);
    if (!current || current === editable) return null;
    if (!editable.contains(current)) return null;
    let top = null;
    while (current && current !== editable) {
      if (INLINE_ESCAPE_WRAPPERS.has(current.tagName)) {
        if (
          current.matches(".vein-secret-field, .vein-secret-label, .rt-code-empty, .block-list-marker, .rt-seed-placeholder")
        ) {
          return null;
        }
        top = current;
      }
      current = current.parentElement;
    }
    return top;
  }

  const SPLITTABLE_INLINE = new Set([
    "STRONG", "B", "EM", "I", "U", "S", "STRIKE", "DEL", "SUP", "SUB", "SPAN",
  ]);

  function canSplitInlineAncestors(node, editable) {
    let current = elementOf(node);
    while (current && current !== editable) {
      if (!editable.contains(current)) return false;
      if (
        !SPLITTABLE_INLINE.has(current.tagName) ||
        current.matches("a.wikilink, code, .vein-secret-field, .vein-secret-label")
      ) {
        return false;
      }
      current = current.parentElement;
    }
    return current === editable;
  }

  function inlineHasMeaningfulContent(element) {
    if (!element) return false;
    return (
      Boolean(String(element.textContent || "").replace(/[\u200b\u200d\ufeff\u00a0\s]/g, "")) ||
      Boolean(element.querySelector("br, img, code, a.wikilink"))
    );
  }

  /**
   * Split the inline wrappers around a collapsed caret so a fresh seed can sit
   * between the left and right parts without inheriting either side's format.
   * Existing text, including formatted content, is never rewritten: wrappers
   * to the right are cloned and moved, wrappers on the left stay untouched.
   */
  function splitInlineFormattingAtCaret(editable, range) {
    if (!range.collapsed) return null;
    let parent = null;
    let boundary = null;
    const node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!canSplitInlineAncestors(node, editable)) return null;
      parent = node.parentElement;
      const length = (node.nodeValue || "").length;
      const offset = Math.max(0, Math.min(range.startOffset, length));
      if (offset === 0) boundary = node;
      else if (offset < length) boundary = node.splitText(offset);
      else boundary = node.nextSibling;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (node === editable) {
        return {
          container: editable,
          before: node.childNodes[range.startOffset] || null,
        };
      }
      if (!canSplitInlineAncestors(node, editable)) return null;
      parent = node;
      boundary = node.childNodes[range.startOffset] || null;
    } else {
      return null;
    }
    if (!parent || !editable.contains(parent)) return null;
    while (parent && parent !== editable) {
      const upper = parent.parentElement;
      if (!upper) return null;
      let nextBoundary = null;
      if (boundary) {
        const trailing = parent.cloneNode(false);
        while (boundary) {
          const next = boundary.nextSibling;
          trailing.appendChild(boundary);
          boundary = next;
        }
        parent.after(trailing);
        nextBoundary = trailing;
        if (!inlineHasMeaningfulContent(parent)) parent.remove();
      } else {
        nextBoundary = parent.nextSibling;
        if (!inlineHasMeaningfulContent(parent)) parent.remove();
      }
      parent = upper;
      boundary = nextBoundary;
    }
    if (parent !== editable) return null;
    return {
      container: editable,
      before: boundary && boundary.parentNode === editable ? boundary : null,
    };
  }

  function caretAtTailOf(node, range) {
    try {
      const tail = document.createRange();
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEndAfter(node);
      const remainder = tail.toString().replace(/[\s\u200b\u00a0]/g, "");
      return !remainder;
    } catch (_error) {
      return false;
    }
  }

  function trimSoftLinePlaceholder(wrapper) {
    // Chromium leaves a second newline as a caret placeholder after
    // insertLineBreak inside a formatting wrapper. When the seed moves outside
    // that wrapper, the placeholder would become a real extra blank line.
    if (!String(wrapper.textContent || "").endsWith("\n\n")) return false;
    const lastText = (() => {
      const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
      let latest = null;
      let node = walker.nextNode();
      while (node) {
        if ((node.nodeValue || "").endsWith("\n")) latest = node;
        node = walker.nextNode();
      }
      return latest;
    })();
    if (!lastText) return false;
    lastText.nodeValue = lastText.nodeValue.slice(0, -1);
    return true;
  }

  RT.isInsideProtectedInline = (editable, range) => {
    const element = elementOf(range.startContainer);
    const holder = element?.closest?.("code.inline-code, a.wikilink, .vein-secret-field");
    return Boolean(holder && editable.contains(holder));
  };

  RT.hasExplicitCharacterFormatting = (editable, range) => {
    const seed =
      RT.closestSeed(range.startContainer, editable) || RT.closestSeed(range.endContainer, editable);
    if (seed && !seedIsEmpty(seed)) return true;
    const anchor = elementOf(seed && seedIsEmpty(seed) ? seed.parentNode : range.startContainer);
    const protectedHolder = anchor?.closest?.("code.inline-code, a.wikilink, .vein-secret-field");
    if (protectedHolder && editable.contains(protectedHolder)) return true;
    const marksNode = seed && seedIsEmpty(seed) ? seed.parentNode : range.startContainer;
    const marks = RT.marksAtNode(marksNode, editable);
    return Boolean(
      marks.bold ||
        marks.italic ||
        marks.underline ||
        marks.strike ||
        marks.sup ||
        marks.sub ||
        marks.color ||
        marks.background
    );
  };

  function defaultLineHeightRatio(editable) {
    if (!editable) return null;
    const unit = editable.closest(".block-unit");
    const savedAttr = unit?.getAttribute("data-rt-line-height");
    const savedVar = unit?.style.getPropertyValue("--rt-line-height") || "";
    if (savedAttr !== null && unit) {
      unit.removeAttribute("data-rt-line-height");
      unit.style.removeProperty("--rt-line-height");
    }
    const computed = window.getComputedStyle(editable);
    const px = Number.parseFloat(computed.lineHeight);
    const fontSize = Number.parseFloat(computed.fontSize) || 14;
    if (savedAttr !== null && unit) {
      unit.setAttribute("data-rt-line-height", savedAttr);
      unit.style.setProperty("--rt-line-height", savedVar);
    }
    if (!Number.isFinite(px) || !Number.isFinite(fontSize) || fontSize <= 0) return null;
    const ratio = px / fontSize;
    return Number.isFinite(ratio) ? Math.round(ratio * 1000) / 1000 : null;
  }

  RT.ownLineHeightAt = (editable, range) => {
    const node = range.startContainer;
    const seed = RT.closestSeed(node, editable);
    if (seed && !seedIsEmpty(seed)) {
      const seedHeight = RT.normalizeLineHeight(seed.dataset.rtLh || seed.style.lineHeight);
      if (seedHeight) return seedHeight;
    }
    let current = elementOf(seed && seedIsEmpty(seed) ? seed.parentNode : node);
    while (current && current !== editable) {
      if (current.matches(".rt-seed[data-rt-lh], .rt-lh")) {
        const height = RT.normalizeLineHeight(
          current.dataset?.rtLh || current.style?.lineHeight || ""
        );
        if (height) return height;
      }
      current = current.parentElement;
    }
    return null;
  };

  function lineHeightAtEndOfNode(node) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      const visible = String(node.nodeValue || "").replace(/[\u200b\u2060\ufeff]/g, "");
      return visible ? { stop: true } : null;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    if (node.matches("br, hr, img, .vein-secret-field, .block-rail")) return { stop: true };
    if (node.matches(".rt-seed[data-rt-lh], .rt-lh")) {
      const height = RT.normalizeLineHeight(node.dataset?.rtLh || node.style?.lineHeight || "");
      if (height) return { height };
    }
    if (node.matches("code.inline-code, a.wikilink")) {
      return String(node.textContent || "").replace(/[\u200b\u2060\ufeff]/g, "") ? { stop: true } : null;
    }
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      const found = lineHeightAtEndOfNode(node.childNodes[index]);
      if (found) return found;
    }
    return null;
  }

  /**
   * When Chromium leaves the caret at an element boundary directly after a
   * line-height seed (instead of inside its text node), ownLineHeightAt cannot
   * see that seed. Look back over only empty wrappers and zero-width anchors,
   * never across visible text or a line break, so a new formatting seed inherits
   * the height of the line it is actually joining.
   */
  function immediateInlineLineHeightBefore(editable, range) {
    let node = range.startContainer;
    let offset = range.startOffset;
    while (node) {
      const candidates = [];
      if (node.nodeType === Node.TEXT_NODE) {
        if (offset > 0) return null;
        if (node.previousSibling) candidates.push(node.previousSibling);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        for (
          let index = Math.min(offset, node.childNodes.length) - 1;
          index >= 0;
          index -= 1
        ) {
          candidates.push(node.childNodes[index]);
        }
      }
      for (const candidate of candidates) {
        const found = lineHeightAtEndOfNode(candidate);
        if (found?.stop) return null;
        if (found?.height) return found.height;
      }
      if (node === editable) return null;
      offset = node.parentNode
        ? Array.prototype.indexOf.call(node.parentNode.childNodes, node)
        : 0;
      node = node.parentNode;
    }
    return null;
  }

  function insertSeedAtSelection(
    editable,
    range,
    marks,
    lineHeight,
    { escapeBlankLine = false, splitOutsideFormatting = false } = {}
  ) {
    const seedInfo = makeSeed(marks, lineHeight);
    const selection = window.getSelection();
    const currentSeed = RT.closestSeed(range.startContainer, editable);
    let escapedWrapper = null;
    let trimmedPlaceholder = false;
    if (currentSeed && seedIsEmpty(currentSeed)) {
      if (!currentSeed.parentNode) return null;
      currentSeed.replaceWith(seedInfo.root);
    } else {
      // Untouched empty hosts carry a lone <br> line-box placeholder. Replace
      // it while the whole editable is blank so the seed does not add a line.
      const onlyPlaceholders =
        RT.editableIsCompletelyBlank(editable) &&
        Array.from(editable.childNodes).every(
          (child) =>
            (child.nodeType === Node.TEXT_NODE && !(child.nodeValue || "").replace(/[\u200b\u00a0\s]/g, "")) ||
            (child.nodeType === Node.ELEMENT_NODE && child.tagName === "BR")
        );
      if (onlyPlaceholders) {
        editable.replaceChildren(seedInfo.root);
      } else {
        const split =
          splitOutsideFormatting && !currentSeed
            ? splitInlineFormattingAtCaret(editable, range)
            : null;
        if (split) {
          split.container.insertBefore(seedInfo.root, split.before);
          editable.focus({ preventScroll: true });
          setCaretInsideSeed(seedInfo.root, seedInfo.inner);
          return seedInfo.root;
        }
        const wrapper = outermostInlineWrapper(range.startContainer, editable);
        const parent = wrapper?.parentNode;
        if (escapeBlankLine && wrapper && parent && caretAtTailOf(wrapper, range)) {
          // A soft line break typed at the end of a formatted run leaves the
          // caret inside that run. Put the blank-line seed beside the run, not
          // inside it, so new input takes pending marks instead of the bold /
          // italic / colour wrappers of the text above it.
          trimmedPlaceholder = trimSoftLinePlaceholder(wrapper);
          parent.insertBefore(seedInfo.root, wrapper.nextSibling);
          escapedWrapper = wrapper;
        } else {
          try {
            range.insertNode(seedInfo.root);
          } catch (_error) {
            return null;
          }
        }
      }
    }
    editable.focus({ preventScroll: true });
    setCaretInsideSeed(seedInfo.root, seedInfo.inner);
    if (trimmedPlaceholder) {
      RT.core?.syncFromDOM?.();
      RT.core?.updateDirtyUI?.();
    }
    if (escapedWrapper) {
      requestAnimationFrame(() => {
        if (escapedWrapper.isConnected && trimSoftLinePlaceholder(escapedWrapper)) {
          RT.core?.syncFromDOM?.();
          RT.core?.updateDirtyUI?.();
        }
      });
    }
    if (selection) {
      // The DOM Range has already been placed inside the seed.
    }
    return seedInfo.root;
  }

  /**
   * Seed the insertion point with a real, styled wrapper. Pending marks apply
   * at ordinary text positions (blank or already plain) as well as new lines;
   * a position whose content already carries its own formatting is left alone
   * so that its native style wins.
   */
  RT.ensureSeedForSelection = ({ force = false, escapeExplicit = false } = {}) => {
    const core = RT.core;
    if (!core || RT.internal || core.state.mode !== "edit") return;
    RT.resetIfNoteChanged();
    const context = RT.context();
    if (!context || !context.inlineAllowed || !context.range.collapsed) return;
    const { editable, range, block } = context;
    const line = RT.lineContext(editable, range);
    if (!RT.pendingActive) {
      return;
    }
    const hasPendingCharacterMarks = Boolean(
      RT.pending.bold ||
        RT.pending.italic ||
        RT.pending.underline ||
        RT.pending.strike ||
        RT.pending.sup ||
        RT.pending.sub ||
        RT.pending.color ||
        RT.pending.background
    );
    // Line height is an empty-line style. When only a line height is queued,
    // do not insert a seed into existing text: doing so would add an inline
    // line-height box and make the current line jump. Pending character marks
    // still seed ordinary text as before.
    if (!line.blank && !hasPendingCharacterMarks) return;
    const currentSeed = line.seed && seedIsEmpty(line.seed) ? line.seed : null;
    const activeSeed = line.seed && !seedIsEmpty(line.seed) ? line.seed : null;
    if (line.blank) {
      // A soft line break inside code/link surfaces is not an ordinary blank
      // input position; leave those containers to their own Enter handling.
      if (!currentSeed && RT.isInsideProtectedInline(editable, range)) return;
    } else if (
      !activeSeed &&
      !escapeExplicit &&
      RT.hasExplicitCharacterFormatting(editable, range)
    ) {
      return;
    }
    const blockOwnLineHeight = RT.normalizeLineHeight(block.lineHeight);
    let lineOwnLineHeight = RT.ownLineHeightAt(editable, range);
    if (lineOwnLineHeight === null && !line.blank) {
      lineOwnLineHeight = immediateInlineLineHeightBefore(editable, range);
    }
    let seedLineHeight = null;
    if (line.blank) {
      if (RT.pending.lineHeight) {
        seedLineHeight = RT.pending.lineHeight;
      } else if (
        RT.pending.lineHeightTouched &&
        RT.pending.lineHeight === null &&
        blockOwnLineHeight
      ) {
        // Choosing "默认" on a new empty line inside a block that already has a
        // block-level line height needs an explicit default override.
        seedLineHeight = defaultLineHeightRatio(editable);
      }
    } else if (lineOwnLineHeight !== null) {
      // A seed for pending character formatting on an existing line keeps that
      // line's own height so adding the seed never changes its line box.
      seedLineHeight = lineOwnLineHeight;
    }
    const signature = RT.seedSignature({ ...RT.pending, lineHeight: seedLineHeight });
    // A neutral seed is still useful when every mark was toggled off: it gives
    // the insertion point its own wrapper, so native typing neither gets
    // swallowed by a formatted span above it nor unexpectedly applies stale
    // pending marks.
    if (!force && currentSeed && seedIsEmpty(currentSeed) && currentSeed.dataset.rtSignature === signature) {
      return;
    }
    if (activeSeed && activeSeed.dataset.rtSignature === signature) return;
    const shouldSplitOutside = Boolean(
      activeSeed ||
        escapeExplicit ||
        (line.blank &&
          !currentSeed &&
          RT.pending.lineHeight &&
          (blockOwnLineHeight || lineOwnLineHeight !== null))
    );
    RT.internal = true;
    try {
      const inserted = activeSeed
        ? (() => {
            const split = splitInlineFormattingAtCaret(editable, range);
            if (!split) return null;
            const nextSeed = makeSeed(RT.pending, seedLineHeight);
            split.container.insertBefore(nextSeed.root, split.before);
            editable.focus({ preventScroll: true });
            setCaretInsideSeed(nextSeed.root, nextSeed.inner);
            return nextSeed.root;
          })()
        : insertSeedAtSelection(editable, range, RT.pending, seedLineHeight, {
            escapeBlankLine: line.blank,
            splitOutsideFormatting: shouldSplitOutside,
          });
      if (inserted) {
        RT.core.state.editorSelection = {
          editable,
          range: window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0).cloneRange() : range.cloneRange(),
        };
      }
    } finally {
      RT.internal = false;
    }
    RT.core.updateEditorToolbar?.();
  };

  RT.pruneTransientNodes = () => {
    const core = RT.core;
    if (!core) return;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const keep = (node) =>
      Boolean(range && (node.contains(range.startContainer) || node.contains(range.endContainer)));
    for (const seed of Array.from(core.dom.blocks.querySelectorAll(".rt-seed"))) {
      if (!seedIsEmpty(seed) || keep(seed)) continue;
      // Never destroy the seed while its own input wrapper is focused.
      if (document.activeElement === seed.closest('[contenteditable="true"]') && keep(seed)) continue;
      seed.remove();
    }
    for (const code of Array.from(core.dom.blocks.querySelectorAll("code.rt-code-empty"))) {
      if (keep(code)) continue;
      code.remove();
    }
  };

  RT.cleanupTransientForRead = () => {
    const core = RT.core;
    if (!core) return;
    const stripZeroWidth = (root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        if ((node.nodeValue || "").includes("\u200b")) node.nodeValue = node.nodeValue.replace(/\u200b/g, "");
        node = walker.nextNode();
      }
    };
    for (const holder of Array.from(
      core.dom.blocks.querySelectorAll("a.wikilink[data-rt-editing], .vein-secret-field[data-rt-editing]")
    )) {
      delete holder.dataset.rtEditing;
    }
    if (core.state.mode !== "edit") {
      for (const anchor of Array.from(core.dom.blocks.querySelectorAll(".rt-entity-icon, .rt-caret-anchor"))) {
        anchor.remove();
      }
    }
    for (const code of Array.from(core.dom.blocks.querySelectorAll("code.rt-code-empty"))) code.remove();
    for (const code of Array.from(core.dom.blocks.querySelectorAll("code.inline-code"))) {
      delete code.dataset.rtTyping;
      stripZeroWidth(code);
    }
    for (const seed of Array.from(core.dom.blocks.querySelectorAll(".rt-seed"))) {
      if (seedIsEmpty(seed)) {
        seed.remove();
        continue;
      }
      const parent = seed.parentNode;
      if (!parent) continue;
      stripZeroWidth(seed);
      while (seed.firstChild) parent.insertBefore(seed.firstChild, seed);
      seed.remove();
      parent.normalize();
    }
  };

})();
