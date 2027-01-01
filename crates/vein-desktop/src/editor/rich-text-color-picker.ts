// @ts-nocheck -- ported from the approved rich-text wireframe; DOM algorithms are kept close to the design source.
/* Custom colour picker for the editor toolbar.
   A compact "colour halo" panel: the hue orbit surrounds a saturation/value
   field, an ink ribbon sets opacity, and one readout tray holds the live
   swatch plus HEX/RGB/A values. Every change applies immediately. */
import { subscribeLocale, t } from "../i18n/core.ts";
(() => {
  "use strict";

  const RT = window.VeinRichText;
  if (!RT) return;

  const DEFAULTS = { color: "#1d4ed8", background: "#fde68a" };
  const HEX_INPUT = "#rtCustomHex";
  let popover = null;
  let state = null;
  let bound = false;

  const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));

  function cleanHex(value) {
    const digits = String(value || "").trim().replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(digits)) {
      return digits
        .split("")
        .map((character) => character + character)
        .join("")
        .toLowerCase();
    }
    if (/^[0-9a-f]{6}$/i.test(digits)) return digits.toLowerCase();
    return null;
  }

  function hexToRgb(hex) {
    const digits = cleanHex(hex);
    if (!digits) return [0, 0, 0];
    return [
      Number.parseInt(digits.slice(0, 2), 16),
      Number.parseInt(digits.slice(2, 4), 16),
      Number.parseInt(digits.slice(4, 6), 16),
    ];
  }

  function rgbToHex(channels) {
    return `#${channels
      .map((part) => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, "0"))
      .join("")}`;
  }

  function rgbToHsv(red, green, blue) {
    const r = red / 255;
    const g = green / 255;
    const b = blue / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    let hue = 0;
    if (delta) {
      if (max === r) hue = ((g - b) / delta) % 6;
      else if (max === g) hue = (b - r) / delta + 2;
      else hue = (r - g) / delta + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
    }
    return { h: hue, s: max ? delta / max : 0, v: max };
  }

  function hsvToRgb(hue, saturation, value) {
    const h = ((Number(hue) % 360) + 360) % 360;
    const s = clamp01(saturation);
    const v = clamp01(value);
    const chroma = v * s;
    const part = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
    const match = v - chroma;
    let red = 0;
    let green = 0;
    let blue = 0;
    if (h < 60) [red, green, blue] = [chroma, part, 0];
    else if (h < 120) [red, green, blue] = [part, chroma, 0];
    else if (h < 180) [red, green, blue] = [0, chroma, part];
    else if (h < 240) [red, green, blue] = [0, part, chroma];
    else if (h < 300) [red, green, blue] = [part, 0, chroma];
    else [red, green, blue] = [chroma, 0, part];
    return [(red + match) * 255, (green + match) * 255, (blue + match) * 255];
  }

  function currentChannels() {
    const [red, green, blue] = hsvToRgb(state.hsv.h, state.hsv.s, state.hsv.v).map((part) =>
      Math.round(part)
    );
    return {
      r: red,
      g: green,
      b: blue,
      a: Math.round(state.alpha * 100),
    };
  }

  function currentCss() {
    const { r, g, b, a } = currentChannels();
    if (state.alpha >= 0.999) return rgbToHex([r, g, b]);
    return `rgba(${r}, ${g}, ${b}, ${Number(state.alpha.toFixed(3))})`;
  }

  function popoverMarkup() {
    return (
      `<div class="rt-halo-stage">` +
      `<div class="rt-color-halo">` +
      `<div class="rt-hue-halo" data-rt-hue role="slider" tabindex="0" aria-label="${t("色相")}" aria-valuemin="0" aria-valuemax="360" aria-valuenow="217" aria-valuetext="${t("色相 {hue}°", { hue: 217 })}"></div>` +
      `<div class="rt-sv-field" data-rt-sv-field role="slider" tabindex="0" aria-label="${t("饱和度与明度")}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" aria-valuetext="${t("饱和度 {saturation}%，明度 {brightness}%", { saturation: 100, brightness: 100 })}"><span class="rt-sv-knob" data-rt-sv-knob></span></div>` +
      `<span class="rt-hue-knob" data-rt-hue-thumb aria-hidden="true"></span>` +
      `</div>` +
      `</div>` +
      `<div class="rt-alpha-rail" data-rt-alpha role="slider" tabindex="0" aria-label="${t("透明度")}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" aria-valuetext="${t("透明度 {alpha}%", { alpha: 100 })}">` +
      `<div class="rt-alpha-track"><span class="rt-alpha-thumb" data-rt-alpha-thumb></span></div>` +
      `</div>` +
      `<div class="rt-ink-readout">` +
      `<span class="rt-ink-chip" aria-hidden="true"><i></i></span>` +
      `<div class="rt-ink-fields">` +
      `<label class="rt-ink-field rt-ink-field--hex"><span class="rt-ink-sigil">#</span><input id="rtCustomHex" type="text" maxlength="7" autocomplete="off" spellcheck="false" aria-label="${t("十六进制颜色值")}"></label>` +
      `<label class="rt-ink-field rt-ink-field--alpha"><span class="rt-ink-sigil">A</span><input data-rt-channel="a" type="text" inputmode="numeric" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("透明度百分比")}"><span class="rt-ink-sigil">%</span></label>` +
      `<label class="rt-ink-field"><span class="rt-ink-sigil">R</span><input data-rt-channel="r" type="text" inputmode="numeric" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("红通道")}"></label>` +
      `<label class="rt-ink-field"><span class="rt-ink-sigil">G</span><input data-rt-channel="g" type="text" inputmode="numeric" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("绿通道")}"></label>` +
      `<label class="rt-ink-field"><span class="rt-ink-sigil">B</span><input data-rt-channel="b" type="text" inputmode="numeric" maxlength="3" autocomplete="off" spellcheck="false" aria-label="${t("蓝通道")}"></label>` +
      `</div>` +
      `</div>`
    );
  }

  function ensureMounted() {
    if (popover?.isConnected) return popover;
    popover = document.createElement("section");
    popover.className = "popover rt-popover rt-custom-color-pop rt-ink-picker";
    popover.id = "rtCustomColorPop";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-modal", "false");
    popover.setAttribute("aria-label", t("自定义颜色"));
    popover.hidden = true;
    popover.innerHTML = popoverMarkup();
    applyStaticLabels();
    document.body.appendChild(popover);
    return popover;
  }

  function positionPopover() {
    if (!state || !popover || popover.hidden) return;
    const parentRect = state.parent.getBoundingClientRect();
    const width = popover.offsetWidth || 308;
    const height = popover.offsetHeight || 332;
    const gap = 8;
    const margin = 8;
    let left = parentRect.right + gap;
    let top = parentRect.top;
    if (left + width > window.innerWidth - margin) left = parentRect.left - width - gap;
    if (left < margin) {
      left = Math.min(
        Math.max(margin, parentRect.left),
        Math.max(margin, window.innerWidth - width - margin)
      );
      top = parentRect.bottom + gap;
    }
    left = Math.max(margin, Math.min(left, Math.max(margin, window.innerWidth - width - margin)));
    top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - height - margin)));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function render({ skipField = null } = {}) {
    if (!state || !popover) return;
    const { hsv } = state;
    const channels = currentChannels();
    const solid = rgbToHex([channels.r, channels.g, channels.b]);
    const css = currentCss();
    popover.style.setProperty("--rt-custom-hue", String(hsv.h));
    popover.style.setProperty("--rt-custom-color", css);
    popover.style.setProperty("--rt-custom-solid", solid);

    const svField = popover.querySelector("[data-rt-sv-field]");
    const svKnob = popover.querySelector("[data-rt-sv-knob]");
    if (svField && svKnob) {
      svKnob.style.left = `calc(${(hsv.s * 100).toFixed(2)}% + ${(8 - 16 * hsv.s).toFixed(2)}px)`;
      const inverted = 1 - hsv.v;
      svKnob.style.top = `calc(${(inverted * 100).toFixed(2)}% + ${(8 - 16 * inverted).toFixed(2)}px)`;
      svField.setAttribute("aria-valuenow", String(Math.round(hsv.v * 100)));
      svField.setAttribute(
        "aria-valuetext",
        t("饱和度 {saturation}%，明度 {brightness}%", {
          saturation: Math.round(hsv.s * 100),
          brightness: Math.round(hsv.v * 100),
        })
      );
    }

    const halo = popover.querySelector(".rt-color-halo");
    const hueRing = popover.querySelector("[data-rt-hue]");
    const hueKnob = popover.querySelector("[data-rt-hue-thumb]");
    if (hueRing) {
      hueRing.setAttribute("aria-valuenow", String(Math.round(hsv.h)));
      hueRing.setAttribute("aria-valuetext", t("色相 {hue}°", { hue: Math.round(hsv.h) }));
    }
    if (halo && hueRing && hueKnob) {
      const haloSize = halo.clientWidth || 212;
      const ringSize = hueRing.clientWidth || 196;
      const radius = ringSize / 2 - 6;
      const radians = (hsv.h * Math.PI) / 180;
      hueKnob.style.left = `${(haloSize / 2 + Math.sin(radians) * radius).toFixed(2)}px`;
      hueKnob.style.top = `${(haloSize / 2 - Math.cos(radians) * radius).toFixed(2)}px`;
    }

    const alphaRail = popover.querySelector("[data-rt-alpha]");
    const alphaThumb = popover.querySelector("[data-rt-alpha-thumb]");
    if (alphaRail) {
      alphaRail.setAttribute("aria-valuenow", String(channels.a));
      alphaRail.setAttribute("aria-valuetext", t("透明度 {alpha}%", { alpha: channels.a }));
    }
    if (alphaRail && alphaThumb) {
      alphaThumb.style.left = `calc(${(state.alpha * 100).toFixed(2)}% + ${(8 - 16 * state.alpha).toFixed(2)}px)`;
    }

    const values = {
      hex: solid.slice(1).toUpperCase(),
      r: String(channels.r),
      g: String(channels.g),
      b: String(channels.b),
      a: String(channels.a),
    };
    for (const [key, value] of Object.entries(values)) {
      const input =
        key === "hex"
          ? popover.querySelector(HEX_INPUT)
          : popover.querySelector(`[data-rt-channel="${key}"]`);
      if (!input || input === skipField) continue;
      input.value = value;
      input.removeAttribute("aria-invalid");
    }
  }

  function focusTargetWithSelection(control, selection = null) {
    if (!(control instanceof HTMLElement) || !control.isConnected) return;
    control.focus({ preventScroll: true });
    if (selection && control instanceof HTMLInputElement) {
      try {
        control.setSelectionRange(selection[0], selection[1]);
      } catch (_error) {}
    }
  }

  function applyLive(control = null) {
    if (!state) return;
    const target =
      control ||
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const selection =
      target instanceof HTMLInputElement && target.selectionStart !== null
        ? [target.selectionStart, target.selectionEnd]
        : null;
    RT.applyColor(state.prop, currentCss());
    focusTargetWithSelection(target, selection);
    RT.syncToolbarState?.();
  }

  function commit(control = null) {
    render({ skipField: control instanceof HTMLInputElement ? control : null });
    applyLive(control);
  }

  function bindSlider(control, update) {
    if (!control) return;
    const apply = (event) => {
      if (update(event)) commit(control);
    };
    control.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 && event.pointerType !== "touch") return;
      event.preventDefault();
      control.focus({ preventScroll: true });
      try {
        control.setPointerCapture(event.pointerId);
      } catch (_error) {}
      apply(event);
    });
    control.addEventListener("pointermove", (event) => {
      let captured = false;
      try {
        captured = control.hasPointerCapture(event.pointerId);
      } catch (_error) {}
      if (captured) apply(event);
    });
    const finish = (event) => {
      try {
        if (control.hasPointerCapture(event.pointerId)) {
          control.releasePointerCapture(event.pointerId);
        }
      } catch (_error) {}
    };
    control.addEventListener("pointerup", finish);
    control.addEventListener("pointercancel", finish);
  }

  function normalizedHue(value) {
    const hue = ((Number(value) % 360) + 360) % 360;
    return Number.isFinite(hue) ? hue : 0;
  }

  function bindPickerEvents() {
    if (bound || !popover) return;
    bound = true;
    const hueRing = popover.querySelector("[data-rt-hue]");
    const svField = popover.querySelector("[data-rt-sv-field]");
    const alphaRail = popover.querySelector("[data-rt-alpha]");
    const hexInput = popover.querySelector(HEX_INPUT);
    const channelInput = (key) => popover.querySelector(`[data-rt-channel="${key}"]`);

    bindSlider(hueRing, (event) => {
      if (!state) return false;
      const rect = hueRing.getBoundingClientRect();
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      state.hsv = {
        ...state.hsv,
        h: normalizedHue((Math.atan2(dx, -dy) * 180) / Math.PI),
      };
      return true;
    });

    bindSlider(svField, (event) => {
      if (!state) return false;
      const rect = svField.getBoundingClientRect();
      state.hsv = {
        ...state.hsv,
        s: clamp01((event.clientX - rect.left) / rect.width),
        v: 1 - clamp01((event.clientY - rect.top) / rect.height),
      };
      return true;
    });

    bindSlider(alphaRail, (event) => {
      if (!state) return false;
      const rect = alphaRail.getBoundingClientRect();
      state.alpha = clamp01((event.clientX - rect.left) / rect.width);
      return true;
    });

    hueRing?.addEventListener("keydown", (event) => {
      if (!state) return;
      let hue = state.hsv.h;
      const step = event.shiftKey ? 1 : 5;
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") hue -= step;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp") hue += step;
      else if (event.key === "Home") hue = 0;
      else if (event.key === "End") hue = 360 - 0.01;
      else return;
      event.preventDefault();
      state.hsv = { ...state.hsv, h: normalizedHue(hue) };
      commit(hueRing);
    });

    svField?.addEventListener("keydown", (event) => {
      if (!state) return;
      const step = event.shiftKey ? 0.02 : 0.05;
      let { s, v } = state.hsv;
      if (event.key === "ArrowLeft") s = Math.max(0, s - step);
      else if (event.key === "ArrowRight") s = Math.min(1, s + step);
      else if (event.key === "ArrowUp") v = Math.min(1, v + step);
      else if (event.key === "ArrowDown") v = Math.max(0, v - step);
      else if (event.key === "Home") s = 0;
      else if (event.key === "End") s = 1;
      else return;
      event.preventDefault();
      state.hsv = { ...state.hsv, s, v };
      commit(svField);
    });

    alphaRail?.addEventListener("keydown", (event) => {
      if (!state) return;
      let alpha = state.alpha;
      const step = event.shiftKey ? 0.01 : 0.05;
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") alpha -= step;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp") alpha += step;
      else if (event.key === "Home") alpha = 0;
      else if (event.key === "End") alpha = 1;
      else return;
      event.preventDefault();
      state.alpha = clamp01(alpha);
      commit(alphaRail);
    });

    hexInput?.addEventListener("input", () => {
      if (!state) return;
      const digits = cleanHex(hexInput.value);
      if (!digits) {
        hexInput.setAttribute("aria-invalid", "true");
        return;
      }
      hexInput.removeAttribute("aria-invalid");
      const [red, green, blue] = hexToRgb(digits);
      const next = rgbToHsv(red, green, blue);
      if (next.s === 0) next.h = state.hsv.h;
      state.hsv = next;
      commit(hexInput);
    });

    for (const key of ["r", "g", "b"]) {
      const input = channelInput(key);
      if (!input) continue;
      input.addEventListener("input", () => {
        if (!state) return;
        const raw = input.value.trim();
        if (!/^\d{1,3}$/.test(raw) || Number(raw) > 255) {
          input.setAttribute("aria-invalid", "true");
          return;
        }
        input.removeAttribute("aria-invalid");
        const channels = currentChannels();
        const rgb = [channels.r, channels.g, channels.b];
        rgb[["r", "g", "b"].indexOf(key)] = Number(raw);
        const next = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        if (next.s === 0) next.h = state.hsv.h;
        state.hsv = next;
        commit(input);
      });
    }

    const alphaInput = channelInput("a");
    alphaInput?.addEventListener("input", () => {
      if (!state) return;
      const raw = alphaInput.value.trim();
      if (!/^\d{1,3}$/.test(raw) || Number(raw) > 100) {
        alphaInput.setAttribute("aria-invalid", "true");
        return;
      }
      alphaInput.removeAttribute("aria-invalid");
      state.alpha = Number(raw) / 100;
      commit(alphaInput);
    });

    for (const input of [
      hexInput,
      channelInput("r"),
      channelInput("g"),
      channelInput("b"),
      channelInput("a"),
    ]) {
      if (!input) continue;
      input.addEventListener("blur", () => {
        if (!state) return;
        render();
      });
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        input.blur();
      });
    }

    popover.addEventListener("keydown", (event) => {
      if (!state) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close({ restoreFocus: true });
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableItems();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      if (event.shiftKey) {
        if (current <= 0) {
          event.preventDefault();
          items[items.length - 1].focus({ preventScroll: true });
        }
      } else if (current === -1 || current === items.length - 1) {
        event.preventDefault();
        items[0].focus({ preventScroll: true });
      }
    });
  }

  function focusableItems() {
    if (!popover) return [];
    return Array.from(
      popover.querySelectorAll(
        'input:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(
      (item) => !item.hidden && item.getAttribute("aria-hidden") !== "true" && item.offsetParent !== null
    );
  }

  function mount() {
    const node = ensureMounted();
    bindPickerEvents();
    return node;
  }

  function close({ restoreFocus = false } = {}) {
    if (!state) return false;
    const anchor = state.anchorButton;
    // Put the original editor selection back before releasing the pin so the
    // main palette behind this picker still targets the same characters.
    RT.restorePinnedSelection?.();
    RT.unpinSelection?.();
    state = null;
    if (popover) popover.hidden = true;
    anchor?.setAttribute("aria-expanded", "false");
    if (restoreFocus && anchor?.isConnected && anchor.offsetParent !== null) {
      anchor.focus({ preventScroll: true });
    }
    return true;
  }

  function open(anchorButton, prop) {
    if (!anchorButton || !["color", "background"].includes(prop)) return false;
    const parent = anchorButton.closest(".rt-popover");
    if (!parent) return false;
    close();
    RT.pinSelection?.();
    const node = mount();
    const marks = RT.effectiveMarks?.().marks || {};
    const parsed =
      RT.parseColor(marks[prop]) ||
      RT.parseColor(DEFAULTS[prop]) || { r: 29, g: 78, b: 216, a: 1 };
    state = {
      parent,
      anchorButton,
      prop,
      hsv: rgbToHsv(parsed.r, parsed.g, parsed.b),
      alpha: Number.isFinite(parsed.a) ? clamp01(parsed.a) : 1,
    };
    anchorButton.setAttribute("aria-expanded", "true");
    node.hidden = false;
    render();
    positionPopover();
    window.requestAnimationFrame(() => {
      if (!state || !popover || popover.hidden) return;
      positionPopover();
      const hex = popover.querySelector(HEX_INPUT);
      if (hex) {
        hex.focus({ preventScroll: true });
        hex.select();
      }
    });
    return true;
  }

  RT.colorPicker = {
    mount,
    open,
    close,
    isOpen: () => Boolean(state),
  };

  function applyStaticLabels() {
    if (!popover) return;
    popover.setAttribute("aria-label", t("自定义颜色"));
    const label = (selector, text) =>
      popover.querySelector(selector)?.setAttribute("aria-label", text);
    label("[data-rt-hue]", t("色相"));
    label("[data-rt-sv-field]", t("饱和度与明度"));
    label("[data-rt-alpha]", t("透明度"));
    label(HEX_INPUT, t("十六进制颜色值"));
    label('[data-rt-channel="a"]', t("透明度百分比"));
    label('[data-rt-channel="r"]', t("红通道"));
    label('[data-rt-channel="g"]', t("绿通道"));
    label('[data-rt-channel="b"]', t("蓝通道"));
  }

  subscribeLocale(() => {
    if (!popover) return;
    applyStaticLabels();
    if (state) render();
  });
})();
