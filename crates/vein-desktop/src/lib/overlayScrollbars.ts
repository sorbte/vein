// Global overlay scrollbars.
//
// Native scrollbars are hidden in app.css (`scrollbar-width: none`), so they
// never reserve a gutter. This module projects a thin, fading thumb for every
// actually scrollable surface onto a fixed `.overlay-scrollbar-layer`.
// Ported from the approved prototype (design/vein-editor/editor.js,
// `initOverlayScrollbars`).
//
// Two layers are used because the app's stacking contexts differ from the
// prototype's flat document:
//   - Scrollers inside `.app` use a layer mounted INSIDE `.app` (z-index 118).
//     Modals/popovers there sit at 110-118; the toast sits at 120 and must stay
//     on top. A body-level layer would paint over the toast because `.app` has
//     `isolation: isolate`.
//   - Scrollers that are portalled to <body> (editor menus, the date/time
//     picker, update/patrol dialogs, ...) use a body-level layer that outranks
//     those portals.

export type ScrollbarAxis = "x" | "y";

/** How long a scrollbar stays fully visible after the last scroll. */
export const OVERLAY_SCROLLBAR_HOLD_MS = 1100;
/** Fade-out duration; matches the `opacity` transition in app.css. */
export const OVERLAY_SCROLLBAR_FADE_MS = 140;

export interface ScrollbarThumbMetrics {
  /** Pixels of thumb travel along the track. */
  travel: number;
  /** Thumb length in px: at least 28px and never longer than the track. */
  thumbSize: number;
  /** Thumb offset from the start of the track in px. */
  thumbPos: number;
  /** Divisor used to map thumb offsets back to scroll offsets (never below 1). */
  maxScroll: number;
}

export interface OverlayScrollbarsController {
  /** Remove listeners and both overlay layers. The app is left untouched. */
  destroy(): void;
}

type LayerKind = "app" | "body";
type TimerId = number;

interface DragState {
  pointerId: number;
  offset: number;
}

interface TrackGeometry {
  trackStart: number;
  thumbSize: number;
  thumbPos: number;
  travel: number;
  maxScroll: number;
}

interface AxisState {
  target: HTMLElement | null;
  track: Track | null;
  timer: TimerId;
  pointerInZone: boolean;
  drag: DragState | null;
  lastScrollAt: number;
  geometry: TrackGeometry | null;
}

interface Track {
  element: HTMLDivElement;
  thumb: HTMLDivElement;
  axis: ScrollbarAxis;
  layer: Layer;
}

interface Layer {
  kind: LayerKind;
  element: HTMLDivElement;
  tracks: Record<ScrollbarAxis, Track>;
}

const SCROLLBAR_AXES: readonly ScrollbarAxis[] = ["y", "x"];
// Pointer hit zone at a scroller's right/bottom edge that reveals the bar.
const SCROLLBAR_ZONE = 13;
// The track element is 12px wide (transparent rail), positioned 1px inside
// the edge; it exists so 4px/6px thumbs share one generous grab target.
const SCROLLBAR_TRACK_SIZE = 12;
const SCROLLBAR_INSET = 4;
// After a drag ends outside the edge zone the bar lingers briefly, then fades.
const SCROLLBAR_DRAG_RELEASE_MS = 240;

let activeController: OverlayScrollbarsController | null = null;

/** Convert a scroller's scroll position into thumb geometry on the overlay track. */
export function scrollbarThumbMetrics(
  trackLength: number,
  viewportSize: number,
  contentSize: number,
  scrollPos: number,
): ScrollbarThumbMetrics {
  const maxScroll = Math.max(1, contentSize - viewportSize);
  const clampedScroll = Math.min(maxScroll, Math.max(0, scrollPos));
  const visibleProportion = contentSize > 0 ? viewportSize / contentSize : 1;
  const thumbSize = Math.min(trackLength, Math.max(28, trackLength * visibleProportion));
  const travel = Math.max(0, trackLength - thumbSize);
  const thumbPos = travel > 0 ? travel * (clampedScroll / maxScroll) : 0;
  return { travel, thumbSize, thumbPos, maxScroll };
}

/**
 * Install the global overlay scrollbars once per document and return a handle
 * whose `destroy()` removes every listener and overlay node it created.
 * Repeated calls return the existing controller.
 */
export function installOverlayScrollbars(): OverlayScrollbarsController {
  if (activeController) return activeController;

  const layers: Partial<Record<LayerKind, Layer>> = {};
  const states: Record<ScrollbarAxis, AxisState> = {
    y: makeAxisState(),
    x: makeAxisState(),
  };
  const pointer = { x: -1, y: -1 };
  let rafId: number | null = null;

  function makeAxisState(): AxisState {
    return {
      target: null,
      track: null,
      timer: 0,
      pointerInZone: false,
      drag: null,
      lastScrollAt: 0,
      geometry: null,
    };
  }

  function layerRoot(kind: LayerKind): HTMLElement | null {
    if (kind === "body") return document.body;
    return document.querySelector<HTMLElement>(".app");
  }

  function attachLayer(layer: Layer): boolean {
    const root = layerRoot(layer.kind);
    if (!root) return false;
    if (layer.element.parentElement !== root) root.append(layer.element);
    return true;
  }

  function ensureLayer(kind: LayerKind): Layer | null {
    let layer = layers[kind];
    if (!layer) {
      const element = document.createElement("div");
      element.className =
        kind === "app"
          ? "overlay-scrollbar-layer"
          : "overlay-scrollbar-layer overlay-scrollbar-layer-portal";
      element.id = kind === "app" ? "overlayScrollbars" : "overlayScrollbarsPortal";
      element.setAttribute("aria-hidden", "true");
      const created: Layer = {
        kind,
        element,
        tracks: {} as Record<ScrollbarAxis, Track>,
      };
      for (const axis of SCROLLBAR_AXES) {
        const trackElement = document.createElement("div");
        trackElement.className = "overlay-scrollbar";
        trackElement.dataset.axis = axis;
        trackElement.style.left = "-100px";
        trackElement.style.top = "-100px";
        trackElement.style.width = "0";
        trackElement.style.height = "0";
        const thumb = document.createElement("div");
        thumb.className = "overlay-scrollbar-thumb";
        trackElement.append(thumb);
        const track: Track = { element: trackElement, thumb, axis, layer: created };
        trackElement.addEventListener("pointerdown", (event) => startDrag(track, event));
        trackElement.addEventListener("lostpointercapture", () => {
          if (states[axis].drag) finishDrag(null);
        });
        trackElement.addEventListener("wheel", (event) => handleTrackWheel(track, event), {
          passive: false,
        });
        element.append(trackElement);
        created.tracks[axis] = track;
      }
      layer = created;
      layers[kind] = layer;
    }
    if (!attachLayer(layer)) return null;
    return layer;
  }

  function axisAvailable(element: HTMLElement, axis: ScrollbarAxis): boolean {
    if (!element.isConnected) return false;
    // The tab rail must never grow an overlay scrollbar: tabs flex-shrink to
    // fit the available rail, and the viewport clips rather than scrolls.
    if (element.id === "docTabsViewport") return false;
    // The library rail remains wheel-scrollable for long lists, but it has
    // no visible scrollbar chrome on either axis.
    if (element.closest(".library-main")) return false;
    const style = window.getComputedStyle(element);
    if (style.visibility === "hidden" || style.visibility === "collapse") return false;
    const overflow = axis === "y" ? style.overflowY : style.overflowX;
    if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") return false;
    const viewport = axis === "y" ? element.clientHeight : element.clientWidth;
    const content = axis === "y" ? element.scrollHeight : element.scrollWidth;
    return viewport > 0 && content > viewport + 1;
  }

  function clearTimer(state: AxisState): void {
    if (!state.timer) return;
    window.clearTimeout(state.timer);
    state.timer = 0;
  }

  function markHovered(axis: ScrollbarAxis, hovered: boolean): void {
    states[axis].track?.element.classList.toggle("is-hovered", hovered);
  }

  function setScroll(target: HTMLElement, axis: ScrollbarAxis, value: number): void {
    if (axis === "y") target.scrollTop = value;
    else target.scrollLeft = value;
  }

  function pointerInZone(target: HTMLElement, axis: ScrollbarAxis): boolean {
    const rect = target.getBoundingClientRect();
    if (axis === "y") {
      return (
        pointer.x >= rect.right - SCROLLBAR_ZONE &&
        pointer.x <= rect.right &&
        pointer.y >= rect.top &&
        pointer.y <= rect.bottom
      );
    }
    return (
      pointer.y >= rect.bottom - SCROLLBAR_ZONE &&
      pointer.y <= rect.bottom &&
      pointer.x >= rect.left &&
      pointer.x <= rect.right
    );
  }

  function positionAxis(axis: ScrollbarAxis): boolean {
    const state = states[axis];
    const target = state.target;
    const track = state.track;
    if (!target || !track) return false;
    if (!attachLayer(track.layer)) return false;
    if (!axisAvailable(target, axis)) return false;

    const rect = target.getBoundingClientRect();
    if (
      rect.width < 24 ||
      rect.height < 24 ||
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= window.innerWidth ||
      rect.top >= window.innerHeight
    ) {
      return false;
    }
    const isVertical = axis === "y";
    const trackLength = (isVertical ? rect.height : rect.width) - SCROLLBAR_INSET * 2;
    if (trackLength < 24) return false;

    const viewportSize = isVertical ? target.clientHeight : target.clientWidth;
    const contentSize = isVertical ? target.scrollHeight : target.scrollWidth;
    const scrollPos = isVertical ? target.scrollTop : target.scrollLeft;
    const metrics = scrollbarThumbMetrics(trackLength, viewportSize, contentSize, scrollPos);
    const { thumbSize, thumbPos, travel, maxScroll } = metrics;

    if (isVertical) {
      const left = rect.right - SCROLLBAR_TRACK_SIZE - 1;
      const top = rect.top + SCROLLBAR_INSET;
      track.element.style.left = `${left}px`;
      track.element.style.top = `${top}px`;
      track.element.style.width = `${SCROLLBAR_TRACK_SIZE}px`;
      track.element.style.height = `${trackLength}px`;
      track.thumb.style.height = `${thumbSize}px`;
      track.thumb.style.top = `${thumbPos}px`;
      state.geometry = { trackStart: top, thumbSize, thumbPos, travel, maxScroll };
    } else {
      const left = rect.left + SCROLLBAR_INSET;
      const top = rect.bottom - SCROLLBAR_TRACK_SIZE - 1;
      track.element.style.left = `${left}px`;
      track.element.style.top = `${top}px`;
      track.element.style.width = `${trackLength}px`;
      track.element.style.height = `${SCROLLBAR_TRACK_SIZE}px`;
      track.thumb.style.width = `${thumbSize}px`;
      track.thumb.style.left = `${thumbPos}px`;
      state.geometry = { trackStart: left, thumbSize, thumbPos, travel, maxScroll };
    }
    return true;
  }

  function startFrames(): void {
    if (rafId !== null) return;
    const tick = (): void => {
      rafId = null;
      let keepGoing = false;
      for (const axis of SCROLLBAR_AXES) {
        if (!states[axis].target) continue;
        if (positionAxis(axis)) keepGoing = true;
        else hideAxis(axis);
      }
      if (keepGoing) rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
  }

  function scheduleHide(axis: ScrollbarAxis, delay: number): void {
    const state = states[axis];
    clearTimer(state);
    state.timer = window.setTimeout(() => {
      state.timer = 0;
      if (state.drag || state.pointerInZone) return;
      hideAxis(axis);
    }, Math.max(0, delay));
  }

  function hideAxis(axis: ScrollbarAxis): void {
    const state = states[axis];
    clearTimer(state);
    // A drag can outlive its target (hidden panel, removed DOM). Cancel it so
    // the stale track cannot linger or keep capturing the pointer.
    if (state.drag) finishDrag(null, axis);
    clearTimer(state);
    state.target = null;
    state.pointerInZone = false;
    state.lastScrollAt = 0;
    state.geometry = null;
    if (state.track) {
      state.track.element.classList.remove("is-visible", "is-hovered", "is-dragging");
      state.track = null;
    }
  }

  function openAxis(axis: ScrollbarAxis, element: HTMLElement): boolean {
    const state = states[axis];
    // Anything inside `.app` stacks with its modals and the toast; everything
    // else was portalled to <body> and needs the outranking portal layer.
    const kind: LayerKind = element.closest(".app") ? "app" : "body";
    const layer = ensureLayer(kind);
    if (!layer) return false;
    const track = layer.tracks[axis];
    if (state.target !== element) {
      state.target = element;
      state.geometry = null;
    }
    if (state.track && state.track !== track) {
      state.track.element.classList.remove("is-visible", "is-hovered", "is-dragging");
    }
    state.track = track;
    if (!positionAxis(axis)) {
      hideAxis(axis);
      return false;
    }
    track.element.classList.add("is-visible");
    track.element.classList.toggle("is-hovered", state.pointerInZone);
    startFrames();
    return true;
  }

  function findHoverTargets(event: PointerEvent): Partial<Record<ScrollbarAxis, HTMLElement>> {
    const hits: Partial<Record<ScrollbarAxis, HTMLElement>> = {};
    for (const entry of event.composedPath()) {
      if (!(entry instanceof HTMLElement)) continue;
      if (entry === document.documentElement || entry === document.body) break;
      if (entry.closest(".overlay-scrollbar-layer")) continue;
      const rect = entry.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      ) {
        continue;
      }
      if (
        !hits.x &&
        event.clientY >= rect.bottom - SCROLLBAR_ZONE &&
        axisAvailable(entry, "x")
      ) {
        hits.x = entry;
      }
      if (!hits.y && event.clientX >= rect.right - SCROLLBAR_ZONE && axisAvailable(entry, "y")) {
        hits.y = entry;
      }
      if (hits.x && hits.y) break;
    }
    return hits;
  }

  function handlePointerMove(event: PointerEvent): void {
    if (states.x.drag || states.y.drag) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;

    const eventTarget = event.target instanceof Element ? event.target : null;
    const onLayer = eventTarget ? eventTarget.closest(".overlay-scrollbar-layer") : null;
    const hovered: Partial<Record<ScrollbarAxis, HTMLElement>> = {};
    if (onLayer) {
      const trackElement = eventTarget?.closest<HTMLElement>(".overlay-scrollbar") ?? null;
      const rawAxis = trackElement?.dataset.axis;
      const axis: ScrollbarAxis | null = rawAxis === "y" || rawAxis === "x" ? rawAxis : null;
      const state = axis ? states[axis] : null;
      if (
        axis &&
        state?.target &&
        state.track?.element === trackElement &&
        trackElement?.classList.contains("is-visible")
      ) {
        hovered[axis] = state.target;
      }
    } else {
      Object.assign(hovered, findHoverTargets(event));
    }

    for (const axis of SCROLLBAR_AXES) {
      const state = states[axis];
      if (state.drag) continue;
      const element = hovered[axis];
      if (element) {
        clearTimer(state);
        if (state.target !== element) state.lastScrollAt = 0;
        state.pointerInZone = true;
        if (!openAxis(axis, element)) {
          state.pointerInZone = false;
          markHovered(axis, false);
          continue;
        }
        markHovered(axis, true);
      } else if (state.pointerInZone) {
        state.pointerInZone = false;
        markHovered(axis, false);
        if (state.target) {
          const now = performance.now();
          const remaining = state.lastScrollAt
            ? Math.max(OVERLAY_SCROLLBAR_FADE_MS, OVERLAY_SCROLLBAR_HOLD_MS - (now - state.lastScrollAt))
            : OVERLAY_SCROLLBAR_FADE_MS;
          scheduleHide(axis, remaining);
        }
      }
    }
  }

  function releasePointerIfAny(): void {
    pointer.x = -1;
    pointer.y = -1;
    finishDrag(null);
    for (const axis of SCROLLBAR_AXES) {
      const state = states[axis];
      if (!state.pointerInZone) continue;
      state.pointerInZone = false;
      markHovered(axis, false);
      if (state.target) scheduleHide(axis, OVERLAY_SCROLLBAR_FADE_MS);
    }
  }

  function handleWindowBlur(): void {
    releasePointerIfAny();
  }

  function handlePointerGone(): void {
    pointer.x = -1;
    pointer.y = -1;
    for (const axis of SCROLLBAR_AXES) {
      const state = states[axis];
      if (state.drag || !state.pointerInZone) continue;
      state.pointerInZone = false;
      markHovered(axis, false);
      if (state.target) scheduleHide(axis, OVERLAY_SCROLLBAR_FADE_MS);
    }
  }

  function handleScroll(event: Event): void {
    const element = event.target;
    if (
      !(element instanceof HTMLElement) ||
      element === document.documentElement ||
      element === document.body
    ) {
      return;
    }
    if (element.closest(".overlay-scrollbar-layer")) return;
    const now = performance.now();
    for (const axis of SCROLLBAR_AXES) {
      if (!axisAvailable(element, axis)) continue;
      const state = states[axis];
      if (state.drag) {
        if (state.target === element) state.lastScrollAt = now;
        continue;
      }
      if (state.pointerInZone && state.target && state.target !== element) continue;
      const wasPointerInZone = state.pointerInZone && state.target === element;
      state.pointerInZone = wasPointerInZone || pointerInZone(element, axis);
      if (!openAxis(axis, element)) continue;
      state.lastScrollAt = now;
      if (state.pointerInZone) {
        clearTimer(state);
        markHovered(axis, true);
      } else {
        scheduleHide(axis, OVERLAY_SCROLLBAR_HOLD_MS);
      }
    }
  }

  function startDrag(track: Track, event: PointerEvent): void {
    const axis = track.axis;
    const state = states[axis];
    const geometry = state.geometry;
    const target = state.target;
    if (!geometry || !target || state.drag || state.track !== track) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!track.element.classList.contains("is-visible")) return;
    event.preventDefault();
    event.stopPropagation();

    const coord = axis === "y" ? event.clientY : event.clientX;
    const raw = coord - geometry.trackStart;
    // A press on the rail (outside the thumb) jumps the thumb under the
    // pointer, centered, then continues as a normal drag.
    let offset = raw - geometry.thumbPos;
    if (raw < geometry.thumbPos || raw > geometry.thumbPos + geometry.thumbSize) {
      offset = geometry.thumbSize / 2;
    }
    state.drag = { pointerId: event.pointerId, offset };
    state.pointerInZone = true;
    state.lastScrollAt = performance.now();
    clearTimer(state);
    track.element.classList.add("is-hovered", "is-dragging");
    const nextThumb = Math.min(geometry.travel, Math.max(0, raw - offset));
    setScroll(target, axis, geometry.travel > 0 ? (nextThumb / geometry.travel) * geometry.maxScroll : 0);
    try {
      track.element.setPointerCapture(event.pointerId);
    } catch {
      // Capture is best-effort; the window move handler still receives the drag.
    }
  }

  function handleDragMove(event: PointerEvent): void {
    let dragging = false;
    for (const axis of SCROLLBAR_AXES) {
      const state = states[axis];
      const drag = state.drag;
      if (!drag || drag.pointerId !== event.pointerId) continue;
      const geometry = state.geometry;
      const target = state.target;
      if (!geometry || !target) continue;
      const coord = axis === "y" ? event.clientY : event.clientX;
      const thumbPos = Math.min(geometry.travel, Math.max(0, coord - geometry.trackStart - drag.offset));
      state.lastScrollAt = performance.now();
      setScroll(target, axis, geometry.travel > 0 ? (thumbPos / geometry.travel) * geometry.maxScroll : 0);
      dragging = true;
    }
    if (dragging && event.cancelable) event.preventDefault();
  }

  function handleTrackWheel(track: Track, event: WheelEvent): void {
    const axis = track.axis;
    const state = states[axis];
    const target = state.target;
    if (!target) return;
    const rawDelta = axis === "y" ? event.deltaY || event.deltaX : event.deltaX || event.deltaY;
    if (!rawDelta) return;
    event.preventDefault();
    const unit =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (axis === "y" ? target.clientHeight : target.clientWidth) : 1;
    const current = axis === "y" ? target.scrollTop : target.scrollLeft;
    state.lastScrollAt = performance.now();
    setScroll(target, axis, current + rawDelta * unit);
  }

  function finishDrag(event: PointerEvent | null, onlyAxis?: ScrollbarAxis): void {
    for (const axis of SCROLLBAR_AXES) {
      if (onlyAxis && axis !== onlyAxis) continue;
      const state = states[axis];
      const drag = state.drag;
      if (!drag) continue;
      if (event && event.pointerId !== drag.pointerId) continue;
      const track = state.track;
      state.drag = null;
      if (track) {
        track.element.classList.remove("is-dragging");
        const pointerId = event ? event.pointerId : drag.pointerId;
        if (track.element.hasPointerCapture(pointerId)) {
          try {
            track.element.releasePointerCapture(pointerId);
          } catch {
            // Capture may already be gone.
          }
        }
      }
      if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        pointer.x = event.clientX;
        pointer.y = event.clientY;
      }
      const cancelled = !event || event.type === "pointercancel" || event.type === "lostpointercapture";
      const inZone =
        !cancelled && state.target !== null && track !== null
          ? pointerInZone(state.target, axis)
          : false;
      state.pointerInZone = inZone;
      state.lastScrollAt = 0;
      if (track) track.element.classList.toggle("is-hovered", inZone);
      if (inZone) clearTimer(state);
      else scheduleHide(axis, SCROLLBAR_DRAG_RELEASE_MS);
    }
  }

  document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
  document.addEventListener("pointermove", handlePointerMove, { passive: true });
  window.addEventListener("pointermove", handleDragMove, { passive: false });
  window.addEventListener("pointerup", finishDrag);
  window.addEventListener("pointercancel", finishDrag);
  document.documentElement.addEventListener("pointerleave", handlePointerGone);
  window.addEventListener("blur", handleWindowBlur);

  function destroy(): void {
    if (activeController === controller) activeController = null;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    for (const axis of SCROLLBAR_AXES) {
      const state = states[axis];
      clearTimer(state);
      const track = state.track;
      if (state.drag && track) {
        const pointerId = state.drag.pointerId;
        if (track.element.hasPointerCapture(pointerId)) {
          try {
            track.element.releasePointerCapture(pointerId);
          } catch {
            // Capture may already be gone.
          }
        }
      }
      state.drag = null;
      state.target = null;
      state.track = null;
      state.geometry = null;
    }
    document.removeEventListener("scroll", handleScroll, true);
    document.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointermove", handleDragMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    document.documentElement.removeEventListener("pointerleave", handlePointerGone);
    window.removeEventListener("blur", handleWindowBlur);
    for (const kind of Object.keys(layers) as LayerKind[]) {
      layers[kind]?.element.remove();
      delete layers[kind];
    }
  }

  const controller: OverlayScrollbarsController = { destroy };
  activeController = controller;
  return controller;
}
