// @ts-nocheck -- run directly with `node --test src/lib/editorLayout.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TOOLBAR_METRICS,
  EDITOR_TOOLBAR_MIN_WIDTH,
  chooseToolbarOverflow,
  fitRailWidth,
  maxCombinedRailWidth,
  outlineMarqueeTiming,
  overflowMenuPlacement,
  overflowedToolbarTools,
  toolbarRequiredWidth,
} from "./editorLayout.ts";

const pickerWidths = { blockPicker: 79, headingPicker: 79 };

test("overflow moves trailing tools first and clamps invalid counts", () => {
  assert.deepEqual([...overflowedToolbarTools(0)], []);
  assert.deepEqual([...overflowedToolbarTools(1)], ["insertDivider"]);
  assert.deepEqual(
    [...overflowedToolbarTools(2)].sort(),
    ["insertDivider", "insertTable"].sort(),
  );
  assert.deepEqual(
    [...overflowedToolbarTools(4)].sort(),
    ["insertDivider", "insertSecret", "insertTable", "ol"].sort(),
  );
  assert.equal(overflowedToolbarTools(14).size, 14);
  assert.equal(overflowedToolbarTools(99).size, 14);
  assert.deepEqual([...overflowedToolbarTools(-3)], []);
  assert.deepEqual([...overflowedToolbarTools(Number.NaN)], []);
});

test("toolbar natural widths cover full, compact and worst-label layouts", () => {
  assert.deepEqual(DEFAULT_TOOLBAR_METRICS, {
    toolWidth: 32,
    groupGap: 2,
    separatorWidth: 8,
    paddingX: 4,
    overflowTriggerWidth: 32,
    overflowTriggerMargin: 2,
  });
  assert.equal(toolbarRequiredWidth(0, pickerWidths), 698);
  assert.equal(toolbarRequiredWidth(4, pickerWidths), 596);
  assert.equal(toolbarRequiredWidth(13, pickerWidths), 276);
  assert.equal(toolbarRequiredWidth(14, pickerWidths), 236);
  // Moving just the divider adds the overflow trigger exactly in exchange.
  assert.equal(toolbarRequiredWidth(1, pickerWidths), 698);
  assert.equal(toolbarRequiredWidth(2, pickerWidths), 664);
  assert.equal(toolbarRequiredWidth(3, pickerWidths), 630);
  assert.ok(toolbarRequiredWidth(14, { blockPicker: 103, headingPicker: 79 }) <= EDITOR_TOOLBAR_MIN_WIDTH);
});

test("overflow uses the measured 32px buttons so the trigger never overlaps the mode switch", () => {
  // Regression: the previous 28px estimate reported count 0 at 642px while
  // the real toolbar needs 698px and the overflow trigger would sit beneath
  // the trailing edit/read actions.
  const legacyMetrics = {
    toolWidth: 28,
    groupGap: 2,
    separatorWidth: 8,
    paddingX: 8,
    overflowTriggerWidth: 28,
    overflowTriggerMargin: 2,
  };
  assert.equal(toolbarRequiredWidth(0, pickerWidths, legacyMetrics), 642);
  assert.equal(chooseToolbarOverflow(642, pickerWidths, legacyMetrics).overflowCount, 0);
  assert.equal(toolbarRequiredWidth(0, pickerWidths), 698);
  assert.equal(chooseToolbarOverflow(642, pickerWidths).overflowCount, 3);

  assert.equal(chooseToolbarOverflow(700, pickerWidths).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(698, pickerWidths).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(697, pickerWidths).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(670, pickerWidths).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(664, pickerWidths).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(663, pickerWidths).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(640, pickerWidths).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(612, pickerWidths).overflowCount, 4);
  assert.equal(chooseToolbarOverflow(611, pickerWidths).overflowCount, 4);
  assert.equal(chooseToolbarOverflow(596, pickerWidths).overflowCount, 4);
  assert.equal(chooseToolbarOverflow(595, pickerWidths).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(582, pickerWidths).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(581, pickerWidths).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(562, pickerWidths).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(561, pickerWidths).overflowCount, 6);
  assert.equal(chooseToolbarOverflow(552, pickerWidths).overflowCount, 6);
  assert.equal(chooseToolbarOverflow(521, pickerWidths).overflowCount, 7);
  assert.equal(chooseToolbarOverflow(260, pickerWidths).overflowCount, 14);
  assert.equal(chooseToolbarOverflow(236, pickerWidths).overflowCount, 14);
  assert.equal(chooseToolbarOverflow(232, pickerWidths).overflowCount, 14);
  assert.equal(chooseToolbarOverflow(0, pickerWidths).overflowCount, 14);
});

test("toolbar calculations accept runtime metrics from computed style", () => {
  const wide = { ...DEFAULT_TOOLBAR_METRICS, toolWidth: 40, paddingX: 10 };
  assert.equal(toolbarRequiredWidth(0, pickerWidths, wide), 824);
  assert.equal(toolbarRequiredWidth(14, pickerWidths, wide), 250);
  const spaced = {
    ...DEFAULT_TOOLBAR_METRICS,
    separatorWidth: 12,
    groupGap: 4,
    overflowTriggerWidth: 40,
    overflowTriggerMargin: 4,
  };
  assert.equal(toolbarRequiredWidth(4, pickerWidths, spaced), 638);
  assert.equal(toolbarRequiredWidth(14, pickerWidths, spaced), 250);
  // A smaller available width still picks the compact toolbar for these
  // measured values rather than falling back to fixed literals.
  assert.equal(chooseToolbarOverflow(838, pickerWidths, wide).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(823, pickerWidths, wide).overflowCount, 1);
  assert.equal(chooseToolbarOverflow(815, pickerWidths, wide).overflowCount, 2);
});

test("rail budget uses final gutters and the compact/regular header measurements", () => {
  const desktop = {
    windowWidth: 1285,
    pageGutter: 10,
    edgeGutter: 5,
    barPaddingLeft: 16,
    barPaddingRight: 10,
    barGap: 6,
    actionsWidth: 263,
  };
  assert.equal(maxCombinedRailWidth(desktop, true), 700);
  assert.equal(maxCombinedRailWidth(desktop, false), 715);
  const compact = {
    windowWidth: 1101,
    pageGutter: 10,
    edgeGutter: 5,
    barPaddingLeft: 12,
    barPaddingRight: 6,
    barGap: 4,
    actionsWidth: 218,
  };
  assert.equal(maxCombinedRailWidth(compact, true), 571);
  assert.equal(maxCombinedRailWidth(compact, false), 586);
});

test("rail widths clamp at both bounds and at the layout budget", () => {
  assert.equal(fitRailWidth(300, 180, 340, 260), 260);
  assert.equal(fitRailWidth(150, 180, 340, 260), 180);
  assert.equal(fitRailWidth(420, 228, 360, 300), 300);
  assert.equal(fitRailWidth(300, 228, 360, 500), 300);
  assert.equal(fitRailWidth(400, 228, 360, 500), 360);
});

test("outline marquee ignores tiny overflow and travels at 30px/s", () => {
  assert.equal(outlineMarqueeTiming(220, 220), null);
  assert.equal(outlineMarqueeTiming(228, 220), null);
  assert.deepEqual(outlineMarqueeTiming(229, 220), { range: 9, durationMs: 300 });
  assert.deepEqual(outlineMarqueeTiming(513, 220), { range: 293, durationMs: 9767 });
  assert.equal(outlineMarqueeTiming(Number.NaN, 220), null);
});

test("overflow menu stays anchored to its trigger and capped inside the viewport", () => {
  assert.deepEqual(overflowMenuPlacement({ right: 576, bottom: 76 }, { width: 1101, height: 640 }), {
    left: 352,
    top: 82,
    maxHeight: 550,
  });
  assert.deepEqual(overflowMenuPlacement({ right: 1400, bottom: 76 }, { width: 1442, height: 902 }), {
    left: 1176,
    top: 82,
    maxHeight: 812,
  });
  assert.equal(overflowMenuPlacement({ right: 100, bottom: 76 }, { width: 1000, height: 640 }).left, 8);
  assert.deepEqual(overflowMenuPlacement({ right: 576, bottom: 200 }, { width: 1101, height: 300 }), {
    left: 352,
    top: 206,
    maxHeight: 86,
  });
});
