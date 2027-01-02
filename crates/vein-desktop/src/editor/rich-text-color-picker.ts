// @ts-nocheck -- unified colour picker ported from the approved image-2 prototype.
import { t } from "../i18n/core.ts";
/* Unified colour picker engine shared by prototype and desktop wrappers. */
(function (global) {
  "use strict";

  const PRESET_ROWS = [
    ["#ecf2fe", "#d4e3fc", "#bbd3fb", "#96bbf8", "#699ef5", "#4787f0", "#266fe8", "#0052d9", "#0034b5", "#001f97"],
    ["#fdecee", "#f9d7d9", "#f8b9be", "#f78d94", "#f36d78", "#e34d59", "#c9353f", "#b11f26", "#951114", "#680506"],
    ["#fef3e6", "#f9e0c7", "#f7c797", "#f2995f", "#ed7b2f", "#d35a21", "#ba431b", "#9e3610", "#842b0b", "#5a1907"],
    ["#e8f8f2", "#bcebdc", "#85dbbe", "#48c79c", "#00a870", "#078d5c", "#067945", "#056334", "#044f2a", "#033017"],
  ];
  const PRESETS = PRESET_ROWS.flat();
  const RECENT_LIMIT = 10;
  const RECENT_KEY = "vein.rt.recentColors.v1";
  const FORMAT_KEY = "vein.rt.colorFormat.v1";
  const CHECK_SVG = '<svg class="icon rt-cp-check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const CARET_SVG = '<svg class="icon rt-cp-caret-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const PLUS_SVG = '<svg class="icon rt-cp-plus-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const clamp01 = (v) => clamp(Number(v) || 0, 0, 1);

  function cleanHex(value) {
    const digits = String(value || "").trim().replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(digits)) {
      return digits.split("").map((c) => c + c).join("").toLowerCase();
    }
    if (/^[0-9a-f]{6}$/i.test(digits)) return digits.toLowerCase();
    return null;
  }

  function hexToRgb(hex) {
    const clean = cleanHex(hex) || "000000";
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }

  function rgbToHex(channels) {
    return `#${channels.map((part) => clamp(Math.round(part), 0, 255).toString(16).padStart(2, "0")).join("")}`;
  }

  function rgbToHsv(red, green, blue) {
    const r = red / 255, g = green / 255, b = blue / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
    let h = 0;
    if (delta) {
      if (max === r) h = ((g - b) / delta) % 6;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s: max ? delta / max : 0, v: max };
  }

  function hsvToRgb(hue, saturation, value) {
    const h = ((Number(hue) % 360) + 360) % 360;
    const s = clamp01(saturation), v = clamp01(value);
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  }

  function parseRgbText(raw) {
    let text = String(raw || "").trim();
    const fn = /^rgba?\((.*)\)$/i.exec(text);
    if (fn) text = fn[1];
    else if (/[a-z]/i.test(text)) return null;
    const parts = text.split(/[\s,/]+/).filter(Boolean);
    if (parts.length !== 3) return null;
    const rgb = parts.map((p) => {
      if (!/^\d{1,3}$/.test(p)) return NaN;
      return Number(p);
    });
    if (rgb.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
    return rgb;
  }

  function createEngine(deps = {}) {
    const t = deps.t || ((str, params) => String(str).replace(/\{(\w+)\}/g, (_, k) => params?.[k] ?? ""));
    const parseColor = deps.parseColor || ((v) => {
      const hex = cleanHex(v);
      if (hex) { const [r, g, b] = hexToRgb(hex); return { r, g, b, a: 1 }; }
      const rgb = parseRgbText(v);
      return rgb ? { r: rgb[0], g: rgb[1], b: rgb[2], a: 1 } : null;
    });
    const storage = deps.storage || {
      get(key) { try { return global.localStorage?.getItem(key) ?? null; } catch { return null; } },
      set(key, value) { try { global.localStorage?.setItem(key, value); } catch {} },
    };
    const panels = new Set();
    let activePanel = null;
    let pinnedByUs = false;
    let lastHue = 212;
    let formatMenuSeq = 0;

    function getFormat() {
      return storage.get(FORMAT_KEY) === "rgb" ? "rgb" : "hex";
    }

    function getRecentColors() {
      try {
        const raw = JSON.parse(storage.get(RECENT_KEY) || "[]");
        if (!Array.isArray(raw)) return [];
        const out = [];
        for (const item of raw) {
          const parsed = typeof item === "string" ? parseColor(item) : null;
          if (!parsed) continue;
          const hex = rgbToHex([parsed.r, parsed.g, parsed.b]);
          if (!out.includes(hex)) out.push(hex);
          if (out.length >= RECENT_LIMIT) break;
        }
        return out;
      } catch { return []; }
    }

    function saveRecentColors(list) {
      storage.set(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_LIMIT)));
    }

    function addRecentColor(value) {
      const parsed = value ? parseColor(value) : null;
      if (!parsed) return false;
      const hex = rgbToHex([parsed.r, parsed.g, parsed.b]);
      const next = [hex, ...getRecentColors().filter((c) => c !== hex)].slice(0, RECENT_LIMIT);
      saveRecentColors(next);
      for (const panel of panels) renderRecent(panel);
      return true;
    }

    function isLightHex(hex) {
      const [r, g, b] = hexToRgb(hex);
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
    }

    function swatchHtml(hex, prop, groupKind) {
      const light = isLightHex(hex);
      return (
        `<button class="rt-cp-swatch" type="button" role="radio" aria-checked="false" tabindex="-1"` +
        `${light ? ' data-rt-swatch-light="true"' : ""}` +
        ` data-rt-color-prop="${prop}" data-rt-color-value="${hex}" data-rt-cp-group="${groupKind}"` +
        ` aria-label="${prop === "color" ? t("字体颜色") : t("背景颜色")} ${hex}" title="${hex}"` +
        ` style="--rt-swatch:${hex}"></button>`
      );
    }

    function markup(panel) {
      const resetLabel = panel.prop === "color" ? t("默认字体颜色") : t("无背景颜色");
      const inputLabel = panel.format === "rgb" ? t("RGB 颜色值") : t("十六进制颜色值");
      const presetHtml = PRESETS.map((hex) => swatchHtml(hex, panel.prop, "preset")).join("");
      return (
        `<div class="rt-cp" data-rt-cp-root>` +
          `<button class="rt-cp-reset" type="button" aria-checked="false" data-rt-cp-reset>` +
            `<span class="rt-cp-reset-swatch" aria-hidden="true"></span>` +
            `<span class="rt-cp-reset-label">${resetLabel}</span>` +
            `<span class="rt-cp-reset-check" aria-hidden="true">${CHECK_SVG}</span>` +
          `</button>` +
          `<div class="rt-cp-sv" data-rt-cp-sv role="slider" tabindex="0" aria-label="${t("饱和度与明度")}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">` +
            `<span class="rt-cp-sv-knob" data-rt-cp-sv-knob aria-hidden="true"></span>` +
          `</div>` +
          `<div class="rt-cp-hue" data-rt-cp-hue role="slider" tabindex="0" aria-label="${t("色相")}" aria-valuemin="0" aria-valuemax="360" aria-valuenow="0">` +
            `<span class="rt-cp-hue-track" aria-hidden="true"></span>` +
            `<span class="rt-cp-hue-thumb" data-rt-cp-hue-thumb aria-hidden="true"></span>` +
          `</div>` +
          `<div class="rt-cp-format-row" data-rt-cp-format-row>` +
            `<div class="rt-cp-format-wrap">` +
              `<button class="rt-cp-format rt-cp-format-trigger" type="button" data-rt-cp-format-trigger aria-haspopup="listbox" aria-expanded="false" aria-controls="${panel.formatMenuId}" aria-label="${t("颜色格式")}：${panel.format === "rgb" ? "RGB" : "HEX"}">` +
                `<span class="rt-cp-format-value" data-rt-cp-format-value>${panel.format === "rgb" ? "RGB" : "HEX"}</span>${CARET_SVG}` +
              `</button>` +
              `<div class="rt-cp-format-menu" id="${panel.formatMenuId}" data-rt-cp-format-menu role="listbox" aria-label="${t("颜色格式")}" hidden>` +
                `<button class="rt-cp-format-option" type="button" role="option" data-rt-cp-format-option="hex" aria-selected="${panel.format === "hex" ? "true" : "false"}" tabindex="-1"><span class="rt-cp-format-option-label">HEX</span>${CHECK_SVG}</button>` +
                `<button class="rt-cp-format-option" type="button" role="option" data-rt-cp-format-option="rgb" aria-selected="${panel.format === "rgb" ? "true" : "false"}" tabindex="-1"><span class="rt-cp-format-option-label">RGB</span>${CHECK_SVG}</button>` +
              `</div>` +
            `</div>` +
            `<input class="rt-cp-input" data-rt-cp-input type="text" maxlength="18" autocomplete="off" spellcheck="false" aria-label="${t("十六进制颜色值")}">` +
            `<div class="rt-cp-rgb" data-rt-cp-rgb role="group" aria-label="${t("RGB 颜色值")}" hidden>` +
              `<input class="rt-cp-rgb-field" data-rt-cp-rgb-field="r" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("红")}">` +
              `<input class="rt-cp-rgb-field" data-rt-cp-rgb-field="g" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("绿")}">` +
              `<input class="rt-cp-rgb-field" data-rt-cp-rgb-field="b" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("蓝")}">` +
            `</div>` +
          `</div>` +
          `<div class="rt-cp-section">` +
            `<div class="rt-cp-section-head">` +
              `<span class="rt-cp-section-title">${t("最近使用颜色")}</span>` +
              `<button class="rt-cp-add" type="button" data-rt-cp-add aria-label="${t("将当前颜色加入最近使用")}" title="${t("将当前颜色加入最近使用")}">${PLUS_SVG}</button>` +
            `</div>` +
            `<div class="rt-cp-recent" data-rt-cp-recent role="radiogroup" aria-label="${t("最近使用颜色")}"></div>` +
          `</div>` +
          `<div class="rt-cp-section">` +
            `<div class="rt-cp-section-head">` +
              `<span class="rt-cp-section-title">${t("系统预设颜色")}</span>` +
            `</div>` +
            `<div class="rt-cp-presets" data-rt-cp-presets role="radiogroup" aria-label="${t("系统预设颜色")}">${presetHtml}</div>` +
          `</div>` +
          `<span class="rt-cp-sr-status" data-rt-cp-status role="status" aria-live="polite"></span>` +
        `</div>`
      );
    }

    function currentHex(panel) {
      return rgbToHex(hsvToRgb(panel.hsv.h, panel.hsv.s, panel.hsv.v));
    }

    function formatInputValue(panel) {
      const [r, g, b] = hsvToRgb(panel.hsv.h, panel.hsv.s, panel.hsv.v).map((n) => Math.round(n));
      return panel.format === "rgb" ? `${r}, ${g}, ${b}` : rgbToHex([r, g, b]);
    }

    function currentRgb(panel) {
      return hsvToRgb(panel.hsv.h, panel.hsv.s, panel.hsv.v).map((n) => clamp(Math.round(n), 0, 255));
    }

    function formatOptions(panel) {
      return panel.root ? Array.from(panel.root.querySelectorAll("[data-rt-cp-format-option]")) : [];
    }

    function syncFormatControl(panel) {
      if (!panel.root) return;
      const trigger = panel.root.querySelector("[data-rt-cp-format-trigger]");
      const menu = panel.root.querySelector("[data-rt-cp-format-menu]");
      if (trigger) {
        trigger.setAttribute("aria-expanded", String(Boolean(panel.formatMenuOpen)));
        const formatLabel = panel.format === "rgb" ? "RGB" : "HEX";
        trigger.setAttribute("aria-label", `${t("颜色格式")}：${formatLabel}`);
        const value = trigger.querySelector("[data-rt-cp-format-value]");
        if (value) value.textContent = formatLabel;
      }
      if (menu) menu.hidden = !panel.formatMenuOpen;
      for (const option of formatOptions(panel)) {
        const selected = option.dataset.rtCpFormatOption === panel.format;
        option.setAttribute("aria-selected", String(selected));
        if (!panel.formatMenuOpen) option.tabIndex = selected ? 0 : -1;
      }
    }

    function focusFormatOption(panel, option) {
      if (!option) return;
      for (const item of formatOptions(panel)) item.tabIndex = item === option ? 0 : -1;
      option.focus({ preventScroll: true });
    }

    function openFormatMenu(panel, { focus = "selected" } = {}) {
      if (!panel.root) return;
      panel.formatMenuOpen = true;
      syncFormatControl(panel);
      const options = formatOptions(panel);
      if (!options.length) return;
      let target = options.find((option) => option.dataset.rtCpFormatOption === panel.format) || options[0];
      if (focus === "first") target = options[0];
      else if (focus === "last") target = options[options.length - 1];
      focusFormatOption(panel, target);
    }

    function closeFormatMenu(panel, { restoreFocus = false } = {}) {
      if (!panel.root) return;
      panel.formatMenuOpen = false;
      syncFormatControl(panel);
      if (restoreFocus) panel.root.querySelector("[data-rt-cp-format-trigger]")?.focus({ preventScroll: true });
    }

    function moveFormatFocus(panel, key) {
      const options = formatOptions(panel);
      if (!options.length) return false;
      const doc = panel.root.ownerDocument;
      const current = options.indexOf(doc.activeElement);
      let next = current < 0 ? 0 : current;
      if (key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % options.length;
      else if (key === "ArrowUp") next = current < 0 ? options.length - 1 : (current - 1 + options.length) % options.length;
      else if (key === "Home") next = 0;
      else if (key === "End") next = options.length - 1;
      else return false;
      focusFormatOption(panel, options[next]);
      return true;
    }

    function focusActiveField(panel) {
      if (!panel.root) return;
      const target = panel.format === "rgb"
        ? panel.root.querySelector("[data-rt-cp-rgb-field]")
        : panel.root.querySelector("[data-rt-cp-input]");
      if (!target) return;
      target.focus({ preventScroll: true });
      if (typeof target.select === "function") target.select();
    }

    function chooseFormat(panel, value) {
      const next = value === "rgb" ? "rgb" : "hex";
      panel.format = next;
      panel.formatMenuOpen = false;
      storage.set(FORMAT_KEY, next);
      renderVisual(panel);
      focusActiveField(panel);
    }

    function initPresetRoving(panel) {
      const wrap = panel.root.querySelector("[data-rt-cp-presets]");
      if (!wrap) return;
      const items = Array.from(wrap.querySelectorAll(".rt-cp-swatch"));
      const hex = currentHex(panel).toLowerCase();
      const match = !panel.isDefault ? items.find((el) => el.dataset.rtColorValue.toLowerCase() === hex) : null;
      for (const el of items) el.tabIndex = el === (match || items[0]) ? 0 : -1;
    }

    function renderRecent(panel) {
      if (!panel.root || !panel.root.isConnected) return;
      const wrap = panel.root.querySelector("[data-rt-cp-recent]");
      if (!wrap) return;
      const list = getRecentColors();
      wrap.innerHTML = list.map((hex) => swatchHtml(hex, panel.prop, "recent")).join("");
      syncChecked(panel);
      const swatches = Array.from(wrap.querySelectorAll(".rt-cp-swatch"));
      const hex = panel.isDefault ? null : currentHex(panel).toLowerCase();
      const match = hex ? swatches.find((el) => el.dataset.rtColorValue.toLowerCase() === hex) : null;
      swatches.forEach((el) => { el.tabIndex = el === (match || swatches[0]) ? 0 : -1; });
    }

    function syncChecked(panel) {
      if (!panel.root) return;
      const hex = currentHex(panel).toLowerCase();
      panel.currentHex = hex;
      for (const sw of panel.root.querySelectorAll(".rt-cp-swatch")) {
        const checked = !panel.isDefault && sw.dataset.rtColorValue?.toLowerCase() === hex;
        sw.setAttribute("aria-checked", String(checked));
      }
      const reset = panel.root.querySelector("[data-rt-cp-reset]");
      if (reset) {
        reset.setAttribute("aria-checked", String(Boolean(panel.isDefault)));
        reset.classList.toggle("is-active", Boolean(panel.isDefault));
      }
    }

    function renderVisual(panel, { skipInput = false } = {}) {
      if (!panel.root) return;
      const { hsv } = panel;
      const hex = currentHex(panel);
      panel.currentHex = hex;
      panel.root.style.setProperty("--rt-cp-hue", String(Math.round(hsv.h * 100) / 100));
      panel.root.style.setProperty("--rt-cp-solid", hex);
      const knob = panel.root.querySelector("[data-rt-cp-sv-knob]");
      if (knob) {
        knob.style.left = `calc(${(hsv.s * 100).toFixed(3)}% + ${(7 - 14 * hsv.s).toFixed(2)}px)`;
        const inv = 1 - hsv.v;
        knob.style.top = `calc(${(inv * 100).toFixed(3)}% + ${(7 - 14 * inv).toFixed(2)}px)`;
      }
      const sv = panel.root.querySelector("[data-rt-cp-sv]");
      if (sv) {
        sv.setAttribute("aria-valuenow", String(Math.round(hsv.v * 100)));
        sv.setAttribute("aria-valuetext", t("饱和度 {saturation}%，明度 {brightness}%", { saturation: Math.round(hsv.s * 100), brightness: Math.round(hsv.v * 100) }));
      }
      const hue = panel.root.querySelector("[data-rt-cp-hue]");
      if (hue) {
        hue.setAttribute("aria-valuenow", String(Math.round(hsv.h)));
        hue.setAttribute("aria-valuetext", t("色相 {hue}°", { hue: Math.round(hsv.h) }));
      }
      const thumb = panel.root.querySelector("[data-rt-cp-hue-thumb]");
      if (thumb) {
        const tRatio = clamp(hsv.h, 0, 360) / 360;
        thumb.style.left = `calc(${(tRatio * 100).toFixed(3)}% + ${(8 - 16 * tRatio).toFixed(2)}px)`;
      }
      syncFormatControl(panel);
      const formatRow = panel.root.querySelector("[data-rt-cp-format-row]");
      if (formatRow) formatRow.dataset.format = panel.format;
      const input = panel.root.querySelector("[data-rt-cp-input]");
      if (input) input.hidden = panel.format === "rgb";
      if (input && !skipInput && panel.format === "hex") {
        input.value = formatInputValue(panel);
        input.removeAttribute("aria-invalid");
      }
      const rgb = panel.root.querySelector("[data-rt-cp-rgb]");
      if (rgb) {
        rgb.hidden = panel.format !== "rgb";
        if (!skipInput && panel.format === "rgb") {
          const channels = currentRgb(panel);
          const fields = rgb.querySelectorAll("[data-rt-cp-rgb-field]");
          fields.forEach((field, index) => {
            field.value = String(channels[index]);
            field.removeAttribute("aria-invalid");
          });
        }
      }
      if (input) input.setAttribute("aria-label", t("十六进制颜色值"));
      syncChecked(panel);
    }

    function applyLive(panel, { skipInput = false } = {}) {
      panel.isDefault = false;
      renderVisual(panel, { skipInput });
      // Applying a colour to a text range can refocus the editor and fire a
      // blur on the field being typed in. Keep the picker's focus and caret
      // where the user is editing, and ignore that internal blur as a commit.
      const doc = panel.root?.ownerDocument;
      const active = doc?.activeElement;
      const restoreFocus = Boolean(active && panel.root?.contains(active));
      let selection = null;
      if (restoreFocus) {
        try {
          if (typeof active.selectionStart === "number" && typeof active.selectionEnd === "number") {
            selection = [active.selectionStart, active.selectionEnd, active.selectionDirection || "none"];
          }
        } catch (_error) {
          selection = null;
        }
      }
      panel.applyingLive = true;
      try {
        deps.applyLiveColor?.(panel.prop, panel.currentHex);
      } finally {
        panel.applyingLive = false;
        if (restoreFocus && active.isConnected && doc.activeElement !== active) {
          active.focus({ preventScroll: true });
          if (selection) {
            try {
              active.setSelectionRange(selection[0], selection[1], selection[2]);
            } catch (_error) {}
          }
        }
      }
    }

    function scheduleRecentRecord(panel, delay = 450) {
      if (panel.recentTimer) clearTimeout(panel.recentTimer);
      panel.recentTimer = setTimeout(() => {
        panel.recentTimer = null;
        if (panel.root?.isConnected && panel.root.offsetParent !== null) addRecentColor(panel.currentHex);
      }, delay);
    }

    function commitRecentNow(panel) {
      if (panel.recentTimer) { clearTimeout(panel.recentTimer); panel.recentTimer = null; }
      addRecentColor(panel.currentHex);
    }

    function bindSlider(panel, el, updateFromEvent) {
      if (!el) return;
      const win = el.ownerDocument.defaultView || global;
      let dragging = false;
      let pointerId = null;
      let frame = 0;
      let dirty = false;

      const flush = () => {
        if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
        if (dirty) {
          dirty = false;
          applyLive(panel);
        }
      };
      const scheduleApply = () => {
        dirty = true;
        if (!frame) frame = win.requestAnimationFrame(() => { frame = 0; flush(); });
      };

      const onDown = (event) => {
        if (event.button !== 0 && event.pointerType !== "touch") return;
        event.preventDefault();
        el.focus({ preventScroll: true });
        dragging = true;
        pointerId = event.pointerId;
        deps.beginBatch?.();
        try { el.setPointerCapture(event.pointerId); } catch {}
        updateFromEvent(event);
        scheduleApply();
      };
      const onMove = (event) => {
        if (!dragging) return;
        if (pointerId !== null && event.pointerId !== pointerId) return;
        updateFromEvent(event);
        scheduleApply();
      };
      const finish = (event, cancelled = false) => {
        if (!dragging) return;
        if (!cancelled && event && updateFromEvent) updateFromEvent(event);
        dirty = true;
        flush();
        dragging = false;
        const pid = pointerId;
        pointerId = null;
        try { if (pid !== null) el.releasePointerCapture(pid); } catch {}
        deps.endBatch?.();
        commitRecentNow(panel);
      };
      const onUp = (e) => finish(e, false);
      const onCancel = (e) => finish(e, true);
      const onLost = () => { if (dragging) finish(null, true); };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onCancel);
      el.addEventListener("lostpointercapture", onLost);
      panel.cleanups.push(() => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onCancel);
        el.removeEventListener("lostpointercapture", onLost);
        if (frame) win.cancelAnimationFrame(frame);
        if (dragging) { dragging = false; deps.endBatch?.(); }
      });
    }

    function moveFocusInGrid(panel, sw, key, toGridEdge = false) {
      const wrap = sw.closest("[data-rt-cp-presets], [data-rt-cp-recent]");
      if (!wrap) return false;
      const items = Array.from(wrap.querySelectorAll(".rt-cp-swatch"));
      const idx = items.indexOf(sw);
      if (idx < 0) return false;
      const cols = 10;
      const isPreset = wrap.hasAttribute("data-rt-cp-presets");
      let next = idx;
      if (key === "ArrowRight") next = Math.min(items.length - 1, idx + 1);
      else if (key === "ArrowLeft") next = Math.max(0, idx - 1);
      else if (key === "ArrowDown" && isPreset) {
        next = Math.min(items.length - 1, idx + cols);
      } else if (key === "ArrowUp") {
        if (!isPreset) return false;
        const col = idx % cols;
        if (idx - cols < 0) {
          const recentItems = Array.from(panel.root.querySelectorAll("[data-rt-cp-recent] .rt-cp-swatch"));
          if (recentItems.length) {
            const target = recentItems[Math.min(col, recentItems.length - 1)];
            recentItems.forEach((el) => { el.tabIndex = el === target ? 0 : -1; });
            target.focus({ preventScroll: true });
          } else {
            const target = panel.format === "rgb"
              ? panel.root.querySelector("[data-rt-cp-rgb-field]")
              : panel.root.querySelector("[data-rt-cp-input]");
            target?.focus({ preventScroll: true });
          }
          return true;
        }
        next = idx - cols;
      } else if (key === "Home") next = isPreset && !toGridEdge ? Math.floor(idx / cols) * cols : 0;
      else if (key === "End") next = isPreset && !toGridEdge ? Math.min(items.length - 1, Math.floor(idx / cols) * cols + cols - 1) : items.length - 1;
      else return false;
      for (const el of items) el.tabIndex = el === items[next] ? 0 : -1;
      items[next]?.focus({ preventScroll: true });
      return true;
    }

    function bindPanel(panel) {
      const root = panel.root;
      const on = (target, type, fn, opts) => {
        if (!target) return;
        target.addEventListener(type, fn, opts);
        panel.cleanups.push(() => target.removeEventListener(type, fn, opts));
      };

      bindSlider(panel, root.querySelector("[data-rt-cp-sv]"), (event) => {
        const el = root.querySelector("[data-rt-cp-sv]");
        const rect = el.getBoundingClientRect();
        const spanX = Math.max(1, rect.width - 14);
        const spanY = Math.max(1, rect.height - 14);
        panel.hsv = {
          ...panel.hsv,
          s: clamp01((event.clientX - rect.left - 7) / spanX),
          v: 1 - clamp01((event.clientY - rect.top - 7) / spanY),
        };
      });
      bindSlider(panel, root.querySelector("[data-rt-cp-hue]"), (event) => {
        const el = root.querySelector("[data-rt-cp-hue]");
        const rect = el.getBoundingClientRect();
        const spanX = Math.max(1, rect.width - 16);
        const ratio = clamp01((event.clientX - rect.left - 8) / spanX);
        const h = clamp(ratio * 360, 0, 359.99);
        panel.hsv = { ...panel.hsv, h };
        lastHue = h;
      });

      on(root.querySelector("[data-rt-cp-sv]"), "keydown", (event) => {
        const step = event.shiftKey ? 0.1 : 0.02;
        let { s, v } = panel.hsv;
        if (event.key === "ArrowLeft") s = clamp01(s - step);
        else if (event.key === "ArrowRight") s = clamp01(s + step);
        else if (event.key === "ArrowUp") v = clamp01(v + step);
        else if (event.key === "ArrowDown") v = clamp01(v - step);
        else if (event.key === "Home") s = 0;
        else if (event.key === "End") s = 1;
        else return;
        event.preventDefault();
        deps.beginBatch?.();
        panel.hsv = { ...panel.hsv, s, v };
        applyLive(panel);
        deps.endBatch?.();
        scheduleRecentRecord(panel);
      });

      on(root.querySelector("[data-rt-cp-hue]"), "keydown", (event) => {
        const step = event.shiftKey ? 10 : 1;
        let h = panel.hsv.h;
        if (event.key === "ArrowLeft" || event.key === "ArrowDown") h -= step;
        else if (event.key === "ArrowRight" || event.key === "ArrowUp") h += step;
        else if (event.key === "Home") h = 0;
        else if (event.key === "End") h = 359.99;
        else return;
        event.preventDefault();
        h = ((h % 360) + 360) % 360;
        deps.beginBatch?.();
        panel.hsv = { ...panel.hsv, h };
        lastHue = h;
        applyLive(panel);
        deps.endBatch?.();
        scheduleRecentRecord(panel);
      });

      const formatTrigger = root.querySelector("[data-rt-cp-format-trigger]");
      const formatMenu = root.querySelector("[data-rt-cp-format-menu]");
      const formatMenuKeys = ["Enter", " ", "Spacebar", "ArrowDown", "ArrowUp"];
      const formatOptionFromEvent = (event) => {
        const target = event.target instanceof global.Element ? event.target : null;
        return target ? target.closest("[data-rt-cp-format-option]") : null;
      };
      on(formatTrigger, "click", (event) => {
        event.preventDefault();
        if (panel.formatMenuOpen) closeFormatMenu(panel, { restoreFocus: true });
        else openFormatMenu(panel, { focus: "selected" });
      });
      on(formatTrigger, "keydown", (event) => {
        const key = event.key;
        if (!panel.formatMenuOpen) {
          if (key === "Escape" || key === "Tab") return;
          if (!formatMenuKeys.includes(key)) return;
          event.preventDefault();
          event.stopPropagation();
          openFormatMenu(panel, { focus: key === "ArrowUp" ? "last" : "selected" });
          return;
        }
        if (key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeFormatMenu(panel, { restoreFocus: true });
          return;
        }
        if (key === "Tab") {
          closeFormatMenu(panel);
          return;
        }
        if (!formatMenuKeys.includes(key)) return;
        event.preventDefault();
        event.stopPropagation();
        openFormatMenu(panel, { focus: key === "ArrowUp" ? "last" : "selected" });
      });
      on(formatMenu, "click", (event) => {
        const option = formatOptionFromEvent(event);
        if (!option) return;
        event.preventDefault();
        chooseFormat(panel, option.dataset.rtCpFormatOption);
      });
      on(formatMenu, "keydown", (event) => {
        const option = formatOptionFromEvent(event);
        if (!option) return;
        const key = event.key;
        if (key === "Tab") {
          closeFormatMenu(panel);
          return;
        }
        if (key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeFormatMenu(panel, { restoreFocus: true });
          return;
        }
        if (key === "Enter" || key === " " || key === "Spacebar") {
          event.preventDefault();
          event.stopPropagation();
          chooseFormat(panel, option.dataset.rtCpFormatOption);
          return;
        }
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
          event.preventDefault();
          event.stopPropagation();
          moveFormatFocus(panel, key);
        }
      });
      on(root.ownerDocument, "pointerdown", (event) => {
        if (!panel.formatMenuOpen) return;
        const target = event.target instanceof global.Element ? event.target : null;
        if (target && target.closest(".rt-cp-format-wrap") && root.contains(target)) return;
        closeFormatMenu(panel);
      }, true);

      const input = root.querySelector("[data-rt-cp-input]");
      on(input, "input", () => {
        if (panel.format !== "hex") return;
        const raw = input.value;
        const clean = cleanHex(raw);
        const rgb = clean ? hexToRgb(clean) : null;
        if (!rgb) {
          input.setAttribute("aria-invalid", "true");
          return;
        }
        input.removeAttribute("aria-invalid");
        const next = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        if (next.s === 0) next.h = panel.hsv.h;
        else lastHue = next.h;
        panel.hsv = next;
        applyLive(panel, { skipInput: true });
        scheduleRecentRecord(panel, 600);
      });
      on(input, "blur", () => {
        if (panel.applyingLive) return;
        renderVisual(panel);
        if (panel.root?.offsetParent !== null) commitRecentNow(panel);
      });
      on(input, "keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (input.getAttribute("aria-invalid") !== "true") {
            renderVisual(panel);
            commitRecentNow(panel);
          }
        }
      });

      const rgbFields = Array.from(root.querySelectorAll("[data-rt-cp-rgb-field]"));
      rgbFields.forEach((field, index) => {
        on(field, "input", () => {
          if (panel.format !== "rgb") return;
          const raw = field.value;
          if (!/^\d{1,3}$/.test(raw) || Number(raw) > 255) {
            field.setAttribute("aria-invalid", "true");
            return;
          }
          field.removeAttribute("aria-invalid");
          const channels = currentRgb(panel);
          channels[index] = Number(raw);
          const next = rgbToHsv(channels[0], channels[1], channels[2]);
          if (next.s === 0) next.h = panel.hsv.h;
          else lastHue = next.h;
          panel.hsv = next;
          applyLive(panel, { skipInput: true });
          scheduleRecentRecord(panel, 600);
        });
        on(field, "blur", () => {
          if (panel.applyingLive) return;
          renderVisual(panel);
          if (panel.root?.offsetParent !== null) commitRecentNow(panel);
        });
        on(field, "keydown", (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (!rgbFields.some((item) => item.getAttribute("aria-invalid") === "true")) {
            renderVisual(panel);
            commitRecentNow(panel);
          }
        });
      });

      on(root.querySelector("[data-rt-cp-add]"), "click", (event) => {
        event.preventDefault();
        addRecentColor(panel.currentHex);
        const first = root.querySelector("[data-rt-cp-recent] .rt-cp-swatch");
        if (first) {
          first.classList.add("is-just-added");
          setTimeout(() => first.classList.remove("is-just-added"), 550);
          const status = root.querySelector("[data-rt-cp-status]");
          if (status) status.textContent = t("已加入最近使用颜色");
        }
      });

      on(root, "click", (event) => {
        const target = event.target instanceof global.Element ? event.target : null;
        if (!target) return;
        const reset = target.closest("[data-rt-cp-reset]");
        if (reset) {
          event.preventDefault();
          panel.isDefault = true;
          renderVisual(panel);
          syncChecked(panel);
          deps.selectPreset?.(panel.prop, null);
          return;
        }
        const sw = target.closest(".rt-cp-swatch[data-rt-color-value]");
        if (sw) {
          event.preventDefault();
          const hex = sw.dataset.rtColorValue;
          const [red, green, blue] = hexToRgb(hex);
          const next = rgbToHsv(red, green, blue);
          if (next.s === 0) next.h = panel.hsv.h;
          else lastHue = next.h;
          panel.isDefault = false;
          panel.hsv = next;
          renderVisual(panel);
          syncChecked(panel);
          deps.selectPreset?.(panel.prop, hex);
        }
      });

      on(root, "keydown", (event) => {
        const sw = event.target instanceof global.Element ? event.target.closest(".rt-cp-swatch") : null;
        if (sw && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          if (event.metaKey || event.altKey) return;
          event.preventDefault();
          moveFocusInGrid(panel, sw, event.key, event.ctrlKey || event.metaKey);
        }
      });
    }

    function destroyContainer(container) {
      const panel = container?.__rtCpPanel;
      if (!panel) return;
      for (const off of panel.cleanups || []) off();
      panels.delete(panel);
      if (activePanel === panel) activePanel = null;
      container.__rtCpPanel = null;
    }

    function computeInitialHsv(prop, isDefault) {
      const marks = deps.getMarks?.() || {};
      const value = prop === "color" ? marks.color : marks.background;
      const parsed = !isDefault && value ? parseColor(value) : null;
      if (parsed) {
        const hsv = rgbToHsv(parsed.r, parsed.g, parsed.b);
        if (hsv.s === 0) hsv.h = lastHue;
        else lastHue = hsv.h;
        return hsv;
      }
      if (prop === "color") {
        return { h: lastHue, s: 1, v: 0.85 };
      }
      const def = parseColor("#0052d9");
      return rgbToHsv(def.r, def.g, def.b);
    }

    function renderPanel(container, prop, options = {}) {
      if (!container || !["color", "background"].includes(prop)) return null;
      destroyContainer(container);
      const panel = {
        prop,
        format: getFormat(),
        hsv: { h: lastHue, s: 1, v: 0.85 },
        isDefault: true,
        currentHex: "",
        root: null,
        recentTimer: null,
        applyingLive: false,
        formatMenuId: "rt-cp-format-menu-" + (++formatMenuSeq),
        formatMenuOpen: false,
        cleanups: [],
        options: { ...options, prop },
      };
      container.innerHTML = markup(panel);
      panel.root = container.querySelector("[data-rt-cp-root]");
      container.setAttribute("role", "dialog");
      container.setAttribute("aria-label", prop === "color" ? t("字体颜色") : t("背景颜色"));
      container.__rtCpPanel = panel;
      panels.add(panel);
      bindPanel(panel);

      const marks = deps.getMarks?.() || {};
      const initialValue = prop === "color" ? marks.color : marks.background;
      panel.isDefault = !initialValue || (panel.prop === "background" && !parseColor(initialValue));
      panel.hsv = computeInitialHsv(prop, panel.isDefault);
      renderVisual(panel);
      renderRecent(panel);
      initPresetRoving(panel);

      if (options.activate !== false) activatePanel(container, options);
      return panel;
    }

    function activatePanel(container, options = {}) {
      const panel = container?.__rtCpPanel;
      if (!panel) return false;
      if (options && Object.keys(options).length) {
        panel.options = { ...panel.options, ...options, prop: panel.prop };
      }
      const marks = deps.getMarks?.() || {};
      const value = panel.prop === "color" ? marks.color : marks.background;
      const parsed = value ? parseColor(value) : null;
      panel.isDefault = !parsed;
      panel.hsv = computeInitialHsv(panel.prop, panel.isDefault);
      renderVisual(panel);
      renderRecent(panel);
      initPresetRoving(panel);
      activePanel = panel;
      if (!pinnedByUs) {
        pinnedByUs = Boolean(deps.pinSelection?.());
      }
      return true;
    }

    function close() {
      for (const panel of Array.from(panels)) {
        if (panel.formatMenuOpen) closeFormatMenu(panel);
        if (panel.recentTimer) { clearTimeout(panel.recentTimer); panel.recentTimer = null; }
      }
      if (pinnedByUs) {
        deps.restoreAndUnpinSelection?.();
        pinnedByUs = false;
      }
      activePanel = null;
    }

    function refreshLocale() {
      for (const panel of Array.from(panels)) {
        const container = panel.root?.closest("[data-rt-color-panel]") || panel.root?.parentElement;
        if (!container || !container.isConnected) {
          if (container) destroyContainer(container);
          continue;
        }
        const opts = { ...panel.options, activate: activePanel === panel };
        renderPanel(container, panel.prop, opts);
      }
    }

    return {
      PRESETS,
      PRESET_ROWS,
      RECENT_LIMIT,
      renderPanel,
      activatePanel,
      destroyPanel: destroyContainer,
      close,
      addRecentColor,
      getRecentColors,
      clearRecentColors() { saveRecentColors([]); for (const p of panels) renderRecent(p); },
      refreshLocale,
    };
  }

  global.RTColorPickerEngine = { createEngine, PRESETS, PRESET_ROWS };
})(typeof window !== "undefined" ? window : globalThis);


(() => {
  const RT = window.VeinRichText;
  if (!RT) return;
  const Engine = window.RTColorPickerEngine;
  if (!Engine) return;
  const engine = Engine.createEngine({
    t: (source, params) => t(source, params),
    parseColor: RT.parseColor,
    getMarks: () => RT.effectiveMarks?.().marks || {},
    applyLiveColor: (prop, value) => {
      RT.applyColor?.(prop, value);
      RT.core?.updateEditorToolbar?.();
    },
    selectPreset: (prop, value) => {
      RT.applyColor?.(prop, value);
      RT.core?.updateEditorToolbar?.();
    },
    beginBatch: () => RT.core?.beginHistoryBatch?.(),
    endBatch: () => RT.core?.endHistoryBatch?.(),
    pinSelection: () => Boolean(RT.pinSelection?.()),
    restoreAndUnpinSelection: () => {
      RT.restorePinnedSelection?.();
      RT.unpinSelection?.();
    },
  });
  function renderPanel(popover) {
    if (!popover) return false;
    const host = popover.querySelector("[data-rt-color-panel]");
    if (!host || host.offsetParent === null) return false;
    if (host.__rtCpPanel && host.querySelector(".rt-cp")) return true;
    const prop = popover.id === "rtBgColorPop" ? "background" : "color";
    engine.renderPanel(host, prop, { activate: true });
    const input = host.querySelector("[data-rt-cp-input]");
    const target = input && !input.hidden ? input : host.querySelector("[data-rt-cp-rgb-field]");
    if (target) {
      target.focus({ preventScroll: true });
      target.select?.();
    }
    return true;
  }
  RT.colorPicker = {
    mount() {},
    renderPanel,
    open(anchor, prop) {
      const pop = document.getElementById(prop === "background" ? "rtBgColorPop" : "rtTextColorPop");
      return renderPanel(pop);
    },
    close() {
      engine.close();
    },
    isOpen() {
      return Boolean(document.querySelector(".rt-color-panel-host .rt-cp"));
    },
    addRecentColor(value) { return engine.addRecentColor(value); },
    getRecentColors() { return engine.getRecentColors(); },
  };
})();
