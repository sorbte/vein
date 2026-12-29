// @ts-nocheck -- run directly with `node --test src/editor/emptyState.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import { editableEmptyState, syncEditableEmptyState } from "./emptyState.ts";

test("empty editable state ignores zero-width caret helpers", () => {
  assert.equal(editableEmptyState(""), "true");
  assert.equal(editableEmptyState(null), "true");
  assert.equal(editableEmptyState("\u200b\ufeff"), "true");
  assert.equal(editableEmptyState(" "), "false");
  assert.equal(editableEmptyState("标题"), "false");
});

test("syncing after a programmatic link insertion clears the placeholder state", () => {
  const attributes = new Map<string, string>();
  const node = {
    textContent: "\u200b",
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
  };
  syncEditableEmptyState(node);
  assert.equal(attributes.get("data-empty"), "true");

  // The link was inserted directly into the DOM (no input event): the block
  // now has visible text, so the placeholder must disappear.
  node.textContent = "123456";
  syncEditableEmptyState(node);
  assert.equal(attributes.get("data-empty"), "false");

  // Unlinking restores plain text and never makes a non-empty block empty.
  node.textContent = "123456";
  syncEditableEmptyState(node);
  assert.equal(attributes.get("data-empty"), "false");
});
