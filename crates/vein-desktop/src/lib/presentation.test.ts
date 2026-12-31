// @ts-nocheck -- run directly with `node --test src/lib/presentation.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyStoredPresentation,
  setPresentationScope,
  storeNotePresentation,
} from "./presentation.ts";
import { blocksToMarkdown, markdownToBlocks } from "../editor/markdown.ts";

function installStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  return store;
}

function roundTrip(blocks) {
  return markdownToBlocks(blocksToMarkdown(blocks));
}

test("rich presentation restores paragraph indent and line height from text-only fingerprints", () => {
  installStorage();
  setPresentationScope("/vault");
  const blocks = [
    { type: "lead", id: "p1", html: "<strong>正文</strong>", indent: 2, lineHeight: 1.5 },
    { type: "heading", id: "h1", level: 2, text: "小节", indent: 1 },
    { type: "p", id: "p2", html: "收尾" },
  ];
  storeNotePresentation("note-a", blocks);
  const restored = applyStoredPresentation("note-a", roundTrip(blocks));
  assert.equal(restored[0].type, "lead");
  assert.equal(restored[0].indent, 2);
  assert.equal(restored[0].lineHeight, 1.5);
  assert.equal(restored[1].indent, 1);
  assert.equal(restored[1].lineHeight, undefined);
  assert.equal(restored[2].indent, undefined);
  assert.equal(restored[2].lineHeight, undefined);
});

test("identical paragraphs at the same position align by occurrence rather than text alone", () => {
  installStorage();
  setPresentationScope("/vault");
  const blocks = [
    { type: "p", id: "a", html: "同样文字" },
    { type: "p", id: "b", html: "同样文字", indent: 3 },
    { type: "p", id: "c", html: "同样的文字", lineHeight: 1.75 },
  ];
  storeNotePresentation("note-b", blocks);
  const restored = applyStoredPresentation("note-b", roundTrip(blocks));
  assert.equal(restored.length, 3);
  assert.equal(restored[0].indent, undefined);
  assert.equal(restored[0].lineHeight, undefined);
  assert.equal(restored[1].indent, 3);
  assert.equal(restored[1].lineHeight, undefined);
  assert.equal(restored[2].indent, undefined);
  assert.equal(restored[2].lineHeight, 1.75);
});

test("list style and per-item depth restore after Markdown splits a multi-item list", () => {
  installStorage();
  setPresentationScope("/vault");
  const blocks = [
    { type: "p", id: "lead", html: "前文" },
    {
      type: "list",
      id: "l1",
      ordered: true,
      start: 2,
      listStyle: "chinese",
      html: "第一项<br>第二项",
      items: [
        { id: "i1", html: "第一项", depth: 0 },
        { id: "i2", html: "第二项", depth: 2 },
      ],
    },
    { type: "p", id: "tail", html: "后文", indent: 1 },
    {
      type: "list",
      id: "l2",
      ordered: false,
      html: "项目<br>项目",
      items: [
        { id: "u1", html: "项目", depth: 0 },
        { id: "u2", html: "项目", depth: 1 },
      ],
    },
    { type: "p", id: "empty", html: "" },
    { type: "p", id: "dup", html: "收尾" },
    { type: "p", id: "dup2", html: "收尾", indent: 2 },
  ];
  storeNotePresentation("note-c", blocks);
  const reloaded = roundTrip(blocks);
  const restored = applyStoredPresentation("note-c", reloaded);
  const lists = restored.filter((block) => block.type === "list");
  assert.equal(lists.length, 4, "Markdown reloads one block per list item");
  assert.equal(lists[0].ordered, true);
  assert.equal(lists[0].listStyle, "chinese");
  assert.equal(lists[0].items[0].html, "第一项");
  assert.equal(lists[0].items[0].depth, undefined);
  assert.equal(lists[1].listStyle, "chinese");
  assert.equal(lists[1].items[0].html, "第二项");
  assert.equal(lists[1].items[0].depth, 2);
  assert.equal(lists[2].ordered, false);
  assert.equal(lists[2].items[0].depth, undefined);
  assert.equal(lists[2].listStyle, undefined);
  assert.equal(lists[3].items[0].depth, 1);
  assert.equal(lists[3].items[0].html, "项目");
  const paragraphs = restored.filter((block) => block.type === "p" || block.type === "lead");
  assert.equal(paragraphs.length, 4, "the empty paragraph is skipped by Markdown and by presentation");
  assert.equal(paragraphs[0].type, "lead");
  assert.equal(paragraphs[0].indent, undefined);
  assert.equal(paragraphs[1].indent, 1);
  assert.match(paragraphs[1].html, /后文/);
  assert.equal(paragraphs[2].indent, undefined);
  assert.equal(paragraphs[3].indent, 2);
});

test("stale or corrupted rich presentation never decorates a changed note", () => {
  installStorage();
  setPresentationScope("/vault");
  storeNotePresentation("note-d", [{ type: "p", id: "a", html: "原始", indent: 2, lineHeight: 1.5 }]);
  const changed = applyStoredPresentation("note-d", [{ type: "p", id: "x", html: "被外部改写" }]);
  assert.equal(changed[0].indent, undefined);
  assert.equal(changed[0].lineHeight, undefined);

  const key = "vein.desktop.block-presentation.v1";
  const store = JSON.parse(localStorage.getItem(key));
  const recordKey = Object.keys(store).find((entry) => entry.endsWith("\nnote-d"));
  assert.ok(recordKey);
  store[recordKey][0].indent = 99;
  store[recordKey][0].lineHeight = 99;
  store[recordKey].push(null, "not-a-record");
  localStorage.setItem(key, JSON.stringify(store));
  const clamped = applyStoredPresentation("note-d", [{ type: "p", id: "y", html: "原始" }]);
  assert.equal(clamped[0].indent, 4);
  assert.equal(clamped[0].lineHeight, undefined, "out-of-range line height is rejected");
});
