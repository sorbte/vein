// @ts-nocheck -- run directly with `node --test src/lib/overlayScrollbars.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  OVERLAY_SCROLLBAR_FADE_MS,
  OVERLAY_SCROLLBAR_HOLD_MS,
  scrollbarThumbMetrics,
} from "./overlayScrollbars.ts";

test("timing constants match the approved overlay scrollbar design", () => {
  assert.equal(OVERLAY_SCROLLBAR_HOLD_MS, 1100);
  assert.equal(OVERLAY_SCROLLBAR_FADE_MS, 140);
});

test("thumb size is proportional to the visible share of the content", () => {
  const metrics = scrollbarThumbMetrics(400, 400, 1600, 0);
  assert.equal(metrics.maxScroll, 1200);
  assert.equal(metrics.thumbSize, 100);
  assert.equal(metrics.travel, 300);
  assert.equal(metrics.thumbPos, 0);
});

test("thumb position maps the scroll ratio onto the available travel", () => {
  const atMiddle = scrollbarThumbMetrics(400, 400, 1600, 600);
  assert.equal(atMiddle.thumbPos, 150);

  const atEnd = scrollbarThumbMetrics(400, 400, 1600, 1200);
  assert.equal(atEnd.thumbPos, 300);

  const beyondEnd = scrollbarThumbMetrics(400, 400, 1600, 99999);
  assert.equal(beyondEnd.thumbPos, 300);

  const beforeStart = scrollbarThumbMetrics(400, 400, 1600, -50);
  assert.equal(beforeStart.thumbPos, 0);
});

test("thumb never shrinks below 28px, nor grows past the track", () => {
  const tiny = scrollbarThumbMetrics(400, 100, 10000, 0);
  assert.equal(tiny.thumbSize, 28);
  assert.equal(tiny.travel, 372);

  const fits = scrollbarThumbMetrics(200, 200, 100, 0);
  assert.equal(fits.thumbSize, 200);
  assert.equal(fits.travel, 0);
  assert.equal(fits.thumbPos, 0);

  const shorterThanMinimum = scrollbarThumbMetrics(20, 100, 500, 100);
  assert.equal(shorterThanMinimum.thumbSize, 20);
  assert.equal(shorterThanMinimum.travel, 0);
  assert.equal(shorterThanMinimum.thumbPos, 0);
});

test("scroll position is clamped to the real scroll range", () => {
  const halfScrolled = scrollbarThumbMetrics(300, 100, 500, 400);
  assert.equal(halfScrolled.maxScroll, 400);
  assert.equal(halfScrolled.thumbSize, 60);
  assert.equal(halfScrolled.travel, 240);
  assert.equal(halfScrolled.thumbPos, 240);

  const emptyViewport = scrollbarThumbMetrics(300, 0, 0, 0);
  assert.equal(emptyViewport.maxScroll, 1);
  assert.equal(emptyViewport.thumbSize, 300);
  assert.equal(emptyViewport.travel, 0);
  assert.equal(emptyViewport.thumbPos, 0);
});
