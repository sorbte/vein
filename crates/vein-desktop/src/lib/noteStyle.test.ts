// @ts-nocheck -- run directly with `node --test src/lib/noteStyle.test.ts`.
// Node 24 strips types natively; explicit `.ts` imports are required by Node's
// ESM resolver but rejected by tsc's default bundler settings.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_NOTE_STYLE,
  hasNoteStylePatch,
  noteStyleFromBackend,
  noteStyleToBackend,
  normalizeNoteStyle,
  normalizeNoteStylePatch,
  omitNoteStyleField,
  resolveNoteStyle,
} from "./noteStyle.ts";

test("omitNoteStyleField clears only the requested local field", () => {
  const local = { pageWidth: "wide", bodySize: 16, paragraphSpacing: "relaxed", autospace: true };
  assert.deepEqual(omitNoteStyleField(local, "pageWidth"), {
    bodySize: 16,
    paragraphSpacing: "relaxed",
    autospace: true,
  });
  assert.deepEqual(omitNoteStyleField(local, "bodySize"), {
    pageWidth: "wide",
    paragraphSpacing: "relaxed",
    autospace: true,
  });
});

test("omitNoteStyleField removes the last local field without inventing defaults", () => {
  const onlyWidth = { pageWidth: "wide" };
  const cleared = omitNoteStyleField(onlyWidth, "pageWidth");
  assert.deepEqual(cleared, {});
  assert.equal(hasNoteStylePatch(cleared), false);
  assert.deepEqual(onlyWidth, { pageWidth: "wide" });
});

test("cleared local field follows a changed global value while kept local fields win", () => {
  const local = { pageWidth: "wide", bodySize: 16 };
  const patchedLocal = omitNoteStyleField(local, "pageWidth");
  const globalBefore = { ...DEFAULT_NOTE_STYLE };
  const globalAfter = { ...globalBefore, pageWidth: "standard", bodySize: 18, paragraphSpacing: "relaxed" };
  const before = resolveNoteStyle(globalBefore, patchedLocal);
  const after = resolveNoteStyle(globalAfter, patchedLocal);
  assert.deepEqual(before, { pageWidth: "standard", bodySize: 16, paragraphSpacing: "normal", autospace: false });
  assert.deepEqual(after, { pageWidth: "standard", bodySize: 16, paragraphSpacing: "relaxed", autospace: false });
});

test("omitNoteStyleField ignores non-finite values and malformed patches", () => {
  assert.deepEqual(omitNoteStyleField(null, "autospace"), {});
  assert.deepEqual(omitNoteStyleField({ bodySize: Number.NaN, pageWidth: "wide" }, "pageWidth"), {});
  assert.deepEqual(omitNoteStyleField({ bodySize: 99, autospace: true }, "autospace"), { bodySize: 18 });
});

test("normalization keeps the pure patch/complete shapes safe", () => {
  assert.deepEqual(normalizeNoteStylePatch({ pageWidth: "narrow", paragraphSpacing: "loose" }), {});
  assert.deepEqual(normalizeNoteStylePatch({ pageWidth: "wide", bodySize: 16 }), { pageWidth: "wide", bodySize: 16 });
  assert.deepEqual(normalizeNoteStyle(null), DEFAULT_NOTE_STYLE);
});

test("backend note style defaults, validation and round-trip stay aligned", () => {
  assert.deepEqual(noteStyleFromBackend(undefined), DEFAULT_NOTE_STYLE);
  assert.deepEqual(noteStyleFromBackend({ page_width: "wide", body_size: 18, paragraph_spacing: "relaxed", autospace: true }), {
    pageWidth: "wide",
    bodySize: 18,
    paragraphSpacing: "relaxed",
    autospace: true,
  });
  assert.deepEqual(noteStyleToBackend({ ...DEFAULT_NOTE_STYLE }), {
    page_width: "standard",
    body_size: 14,
    paragraph_spacing: "normal",
    autospace: false,
  });
});
