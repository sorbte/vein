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

const pickerWidths = {
  blockPicker: 83,
  textStyle: 44,
  textColor: 42,
  bgColor: 42,
  listStyle: 40,
  indent: 42,
  lineHeight: 42,
};

test("overflow moves trailing tools first and clamps invalid counts", () => {
  assert.deepEqual([...overflowedToolbarTools(0)], []);
  assert.deepEqual([...overflowedToolbarTools(1)], ["insertSecret"]);
  assert.deepEqual(
    [...overflowedToolbarTools(2)].sort(),
    ["insertDivider", "insertSecret"].sort(),
  );
  assert.deepEqual(
    [...overflowedToolbarTools(4)].sort(),
    ["insertDivider", "insertSecret", "insertTable", "link"].sort(),
  );
  assert.deepEqual([...overflowedToolbarTools(5)].sort(), ["insertDivider", "insertSecret", "insertTable", "link", "lineHeight"].sort());
  assert.equal(overflowedToolbarTools(18).size, 18);
  assert.equal(overflowedToolbarTools(99).size, 18);
  assert.deepEqual([...overflowedToolbarTools(-3)], []);
  assert.deepEqual([...overflowedToolbarTools(Number.NaN)], []);
});

test("toolbar natural widths cover the five movable groups and the fixed block picker", () => {
  assert.deepEqual(DEFAULT_TOOLBAR_METRICS, {
    toolWidth: 32,
    groupGap: 2,
    separatorWidth: 8,
    paddingX: 4,
    overflowTriggerWidth: 32,
    overflowTriggerMargin: 2,
  });
  assert.equal(toolbarRequiredWidth(0, pickerWidths), 789);
  assert.equal(toolbarRequiredWidth(1, pickerWidths), 789, "the first moved icon is replaced by the trigger with no net width change");
  assert.equal(toolbarRequiredWidth(2, pickerWidths), 755);
  assert.equal(toolbarRequiredWidth(4, pickerWidths), 681);
  assert.equal(toolbarRequiredWidth(9, pickerWidths), 467);
  assert.equal(toolbarRequiredWidth(15, pickerWidths), 229);
  assert.equal(toolbarRequiredWidth(18, pickerWidths), 121);
  // All groups can overflow while the fixed block picker and the trigger remain.
  assert.ok(toolbarRequiredWidth(18, { ...pickerWidths, blockPicker: 103 }) <= EDITOR_TOOLBAR_MIN_WIDTH);
});

test("overflow uses measured 32px buttons so the trigger never overlaps the mode switch", () => {
  // Moving one icon is absorbed by the overflow trigger; the next move makes
  // the insert group disappear along with another icon.
  assert.equal(chooseToolbarOverflow(790, pickerWidths).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(789, pickerWidths).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(788, pickerWidths).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(755, pickerWidths).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(754, pickerWidths).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(721, pickerWidths).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(720, pickerWidths).overflowCount, 4);
  assert.equal(chooseToolbarOverflow(681, pickerWidths).overflowCount, 4);
  assert.equal(chooseToolbarOverflow(680, pickerWidths).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(637, pickerWidths).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(636, pickerWidths).overflowCount, 6);
  assert.equal(chooseToolbarOverflow(593, pickerWidths).overflowCount, 6);
  assert.equal(chooseToolbarOverflow(592, pickerWidths).overflowCount, 7);
  assert.equal(chooseToolbarOverflow(551, pickerWidths).overflowCount, 7);
  assert.equal(chooseToolbarOverflow(550, pickerWidths).overflowCount, 8);
  assert.equal(chooseToolbarOverflow(511, pickerWidths).overflowCount, 8);
  assert.equal(chooseToolbarOverflow(510, pickerWidths).overflowCount, 9);
  assert.equal(chooseToolbarOverflow(467, pickerWidths).overflowCount, 9);
  assert.equal(chooseToolbarOverflow(466, pickerWidths).overflowCount, 10);
  assert.equal(chooseToolbarOverflow(423, pickerWidths).overflowCount, 10);
  assert.equal(chooseToolbarOverflow(422, pickerWidths).overflowCount, 11);
  assert.equal(chooseToolbarOverflow(371, pickerWidths).overflowCount, 11);
  assert.equal(chooseToolbarOverflow(370, pickerWidths).overflowCount, 12);
  assert.equal(chooseToolbarOverflow(337, pickerWidths).overflowCount, 12);
  assert.equal(chooseToolbarOverflow(336, pickerWidths).overflowCount, 13);
  assert.equal(chooseToolbarOverflow(303, pickerWidths).overflowCount, 13);
  assert.equal(chooseToolbarOverflow(302, pickerWidths).overflowCount, 14);
  assert.equal(chooseToolbarOverflow(269, pickerWidths).overflowCount, 14);
  assert.equal(chooseToolbarOverflow(268, pickerWidths).overflowCount, 15);
  assert.equal(chooseToolbarOverflow(229, pickerWidths).overflowCount, 15);
  assert.equal(chooseToolbarOverflow(228, pickerWidths).overflowCount, 16);
  assert.equal(chooseToolbarOverflow(195, pickerWidths).overflowCount, 16);
  assert.equal(chooseToolbarOverflow(194, pickerWidths).overflowCount, 17);
  assert.equal(chooseToolbarOverflow(161, pickerWidths).overflowCount, 17);
  assert.equal(chooseToolbarOverflow(160, pickerWidths).overflowCount, 18);
  assert.equal(chooseToolbarOverflow(121, pickerWidths).overflowCount, 18);
  assert.equal(chooseToolbarOverflow(0, pickerWidths).overflowCount, 18);

  // A stale 28px-button estimate understates the real 32px requirement and
  // would leave tools hidden under the trailing edit/read switch.
  const legacyMetrics = {
    ...DEFAULT_TOOLBAR_METRICS,
    toolWidth: 28,
    paddingX: 8,
    overflowTriggerWidth: 28,
  };
  const legacyWidth = toolbarRequiredWidth(0, pickerWidths, legacyMetrics);
  assert.ok(legacyWidth < toolbarRequiredWidth(0, pickerWidths));
  assert.equal(chooseToolbarOverflow(legacyWidth, pickerWidths, legacyMetrics).overflowCount, 0);
  assert.ok(chooseToolbarOverflow(legacyWidth, pickerWidths).overflowCount > 0);
});

test("toolbar calculations accept runtime metrics from computed style", () => {
  const wide = { ...DEFAULT_TOOLBAR_METRICS, toolWidth: 40, paddingX: 10 };
  assert.equal(toolbarRequiredWidth(0, pickerWidths, wide), 891);
  assert.equal(toolbarRequiredWidth(18, pickerWidths, wide), 127);
  const spaced = {
    ...DEFAULT_TOOLBAR_METRICS,
    separatorWidth: 12,
    groupGap: 4,
    overflowTriggerWidth: 40,
    overflowTriggerMargin: 4,
  };
  assert.equal(toolbarRequiredWidth(2, pickerWidths, spaced), 807);
  assert.equal(toolbarRequiredWidth(18, pickerWidths, spaced), 131);
  // A smaller available width still picks the compact toolbar for these
  // measured values rather than falling back to fixed literals.
  assert.equal(chooseToolbarOverflow(891, pickerWidths, wide).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(890, pickerWidths, wide).overflowCount, 1);
  assert.equal(chooseToolbarOverflow(883, pickerWidths, wide).overflowCount, 1);
  assert.equal(chooseToolbarOverflow(882, pickerWidths, wide).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(841, pickerWidths, wide).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(840, pickerWidths, wide).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(837, pickerWidths, wide).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(835, pickerWidths, spaced).overflowCount, 0);
  assert.equal(chooseToolbarOverflow(834, pickerWidths, spaced).overflowCount, 2);
  assert.equal(chooseToolbarOverflow(806, pickerWidths, spaced).overflowCount, 3);
  assert.equal(chooseToolbarOverflow(681, pickerWidths, spaced).overflowCount, 5);
  assert.equal(chooseToolbarOverflow(131, pickerWidths, spaced).overflowCount, 18);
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
