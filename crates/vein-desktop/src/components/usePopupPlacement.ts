import { useLayoutEffect, useRef, useState } from "react";

export interface PopupAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export type PopupAlign = "start" | "end";
export type PopupMode = "vertical" | "side-right";

export interface PopupPlacementOptions {
  gap?: number;
  align?: PopupAlign;
  inset?: number;
  mode?: PopupMode;
}

/**
 * Anchor plus the estimated position shown for the very first render. The
 * layout effect then settles the portal against its real rendered box.
 */
export interface PopupPosition {
  left: number;
  top: number;
  anchor?: PopupAnchor;
  gap?: number;
  align?: PopupAlign;
  mode?: PopupMode;
  inset?: number;
}

export const POPUP_INSET = 8;
export const POPUP_GAP = 6;

export function rectAnchor(rect: Pick<DOMRect, "left" | "right" | "top" | "bottom">): PopupAnchor {
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
}

export function pointAnchor(x: number, y: number): PopupAnchor {
  return { left: x, right: x, top: y, bottom: y };
}

/** Pure placement rule: below when it fits, otherwise flip above the anchor. */
export function settlePopupPosition(
  anchor: PopupAnchor,
  width: number,
  height: number,
  { gap = POPUP_GAP, align = "start", inset = POPUP_INSET, mode = "vertical" }: PopupPlacementOptions = {},
): { left: number; top: number } {
  const clampLeft = (candidate: number) =>
    Math.min(Math.max(inset, candidate), Math.max(inset, window.innerWidth - width - inset));
  if (mode === "side-right") {
    let sideLeft = anchor.right + gap;
    if (sideLeft + width > window.innerWidth - inset) sideLeft = anchor.left - width - gap;
    const sideTop = Math.min(Math.max(inset, anchor.top), Math.max(inset, window.innerHeight - height - inset));
    return { left: Math.round(clampLeft(sideLeft)), top: Math.round(sideTop) };
  }
  const rawLeft = align === "end" ? anchor.right - width : anchor.left;
  const left = clampLeft(rawLeft);
  const below = anchor.bottom + gap;
  const above = anchor.top - height - gap;
  const top = below + height <= window.innerHeight - inset ? below : above;
  return {
    left: Math.round(left),
    top: Math.round(Math.min(Math.max(inset, top), Math.max(inset, window.innerHeight - height - inset))),
  };
}

export function placePopup(
  anchor: PopupAnchor,
  estimatedWidth: number,
  estimatedHeight: number,
  options: PopupPlacementOptions = {},
): PopupPosition {
  return {
    ...settlePopupPosition(anchor, estimatedWidth, estimatedHeight, options),
    anchor,
    gap: options.gap ?? POPUP_GAP,
    align: options.align ?? "start",
    mode: options.mode ?? "vertical",
    inset: options.inset,
  };
}

export const POPUP_CLOSED: PopupPosition = { left: 0, top: 0 };

/**
 * Measures the mounted popup's real layout box (unaffected by pop-in scale
 * transforms) and re-runs placement whenever its content changes height.
 */
export function usePopupPlacement<T extends HTMLElement>(position: PopupPosition) {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { left, top } = position;

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [left, top]);

  const style =
    position.anchor && size.width > 0 && size.height > 0
      ? settlePopupPosition(position.anchor, size.width, size.height, {
          gap: position.gap,
          align: position.align,
          mode: position.mode,
          inset: position.inset,
        })
      : { left, top };
  return { ref, style };
}
