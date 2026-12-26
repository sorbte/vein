// @ts-nocheck -- run directly with `node --test src/lib/noteView.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import { noteViewDefaults } from "./noteView.ts";

test("existing notes open in read mode with the context rail closed", () => {
  assert.deepEqual(noteViewDefaults("existing"), {
    mode: "read",
    contextOpen: false,
    utilityOpen: false,
    utilityRestoreContext: false,
  });
});

test("new notes open in edit mode with the context rail still closed", () => {
  assert.deepEqual(noteViewDefaults("new"), {
    mode: "edit",
    contextOpen: false,
    utilityOpen: false,
    utilityRestoreContext: false,
  });
});
