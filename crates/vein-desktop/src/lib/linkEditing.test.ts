import assert from "node:assert/strict";
import test from "node:test";
import {
  displayLinkTarget,
  pendingLinkCandidate,
  resolveEditedLinkTarget,
  searchLinkCandidates,
} from "./linkEditing.ts";

const ID_A = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ID_B = "01ARZ3NDEKTSV4RRFFQ69G5FAW";

const notes = [
  { id: "current", title: "当前笔记", tag: "项目", updated: "今天" },
  { id: ID_A, title: "项目复盘", tag: "项目", updated: "今天 10:24" },
  { id: ID_B, title: "发布检查清单", tag: "工作方式" },
  { id: "design", title: "设计决策记录", tag: "项目" },
];

test("link target search excludes the current note and ranks title matches before tag/id", () => {
  assert.deepEqual(searchLinkCandidates(notes, "current", "   "), []);
  assert.deepEqual(
    searchLinkCandidates(notes, "current", "项目").map((item) => item.title),
    ["项目复盘", "设计决策记录"],
  );
  assert.deepEqual(searchLinkCandidates(notes, "current", "工作").map((item) => item.id), [ID_B]);
  assert.deepEqual(searchLinkCandidates(notes, "current", ID_B.toLowerCase()).map((item) => item.title), ["发布检查清单"]);
  assert.deepEqual(searchLinkCandidates(notes, "current", "清单"), [
    { id: ID_B, title: "发布检查清单", tag: "工作方式", meta: "工作方式" },
  ]);
  assert.deepEqual(searchLinkCandidates(notes, "current", "当前笔记"), []);
});

test("link target search caps results at six and reads missing metadata safely", () => {
  const many = Array.from({ length: 9 }, (_, index) => ({
    id: `note-${index}`,
    title: `研究 ${index}`,
    tag: "记录",
  }));
  assert.equal(searchLinkCandidates(many, "current", "研究").length, 6);
  assert.deepEqual(searchLinkCandidates([{ id: "x", title: "   " }], "current", "未命名"), [
    { id: "x", title: "未命名笔记", tag: "未分组", meta: "未分组" },
  ]);
});

test("displayLinkTarget resolves stable ids and keeps anchors visible", () => {
  assert.deepEqual(displayLinkTarget(notes, `id:${ID_A}#结论`), {
    title: "项目复盘",
    anchor: "结论",
    value: "项目复盘#结论",
  });
  assert.deepEqual(displayLinkTarget(notes, "旧标题#小节"), {
    title: "旧标题#小节",
    anchor: "",
    value: "旧标题#小节",
  });
});

test("resolveEditedLinkTarget preserves untouched raw targets and writes stable ids", () => {
  const raw = `id:${ID_A}#结论`;
  assert.equal(
    resolveEditedLinkTarget(notes, raw, { targetDirty: false, targetValue: "", chosenNoteId: null }),
    raw,
  );
  assert.equal(
    resolveEditedLinkTarget(notes, raw, { targetDirty: true, targetValue: "发布检查清单", chosenNoteId: ID_B }),
    `id:${ID_B}`,
  );
  assert.equal(
    resolveEditedLinkTarget(notes, raw, { targetDirty: true, targetValue: "项目复盘#新小节", chosenNoteId: null }),
    `id:${ID_A}#新小节`,
  );
  assert.equal(
    resolveEditedLinkTarget(notes, raw, { targetDirty: true, targetValue: "未写完的笔记", chosenNoteId: null }),
    "未写完的笔记",
  );
  assert.equal(
    resolveEditedLinkTarget(notes, raw, { targetDirty: true, targetValue: "  ", chosenNoteId: null }),
    "",
  );
});

test("pendingLinkCandidate only commits a highlighted result after loading settles", () => {
  const matches = searchLinkCandidates(notes, "current", "项目");
  assert.equal(matches.length, 2);
  assert.deepEqual(
    pendingLinkCandidate({ menuOpen: true, loading: false, selected: 1, matches }),
    matches[1],
  );
  assert.equal(pendingLinkCandidate({ menuOpen: true, loading: true, selected: 1, matches }), null);
  assert.equal(pendingLinkCandidate({ menuOpen: false, loading: false, selected: 1, matches }), null);
  assert.equal(pendingLinkCandidate({ menuOpen: true, loading: false, selected: -1, matches }), null);
  assert.equal(pendingLinkCandidate({ menuOpen: true, loading: false, selected: 9, matches }), null);
});

test("resolveEditedLinkTarget keeps stable identity when a # or | title returns to its initial display", () => {
  const special = "C# 入门";
  const pipe = "A|B 备忘";
  const specialNotes = [
    { id: ID_A, title: special },
    { id: ID_B, title: pipe },
  ];
  assert.deepEqual(displayLinkTarget(specialNotes, `id:${ID_A}`), {
    title: special,
    anchor: "",
    value: special,
  });
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_A}`, {
      targetDirty: true,
      targetValue: `  ${special}  `,
      chosenNoteId: null,
    }),
    `id:${ID_A}`,
  );
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_B}`, {
      targetDirty: true,
      targetValue: pipe,
      chosenNoteId: null,
    }),
    `id:${ID_B}`,
  );
  // Choosing a different real note still wins even though the typed value was
  // identical to the old display (ambiguous same-title library case).
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_A}`, {
      targetDirty: true,
      targetValue: special,
      chosenNoteId: ID_B,
    }),
    `id:${ID_B}`,
  );
});

test("resolveEditedLinkTarget edits or clears anchors on # and | titles without losing stable identity", () => {
  const special = "C# 入门";
  const pipe = "A|B 备忘";
  const specialNotes = [
    { id: ID_A, title: special },
    { id: ID_B, title: pipe },
  ];
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_A}#旧结论`, {
      targetDirty: true,
      targetValue: `${special}#新结论`,
      chosenNoteId: null,
    }),
    `id:${ID_A}#新结论`,
  );
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_A}#旧结论`, {
      targetDirty: true,
      targetValue: special,
      chosenNoteId: null,
    }),
    `id:${ID_A}`,
  );
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_B}#旧节`, {
      targetDirty: true,
      targetValue: `${pipe}#新节`,
      chosenNoteId: null,
    }),
    `id:${ID_B}#新节`,
  );
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_B}#旧节`, {
      targetDirty: true,
      targetValue: pipe,
      chosenNoteId: null,
    }),
    `id:${ID_B}`,
  );
  // Clearing the suffix after "#" removes the anchor, not the note binding.
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_A}#旧结论`, {
      targetDirty: true,
      targetValue: `${special}#`,
      chosenNoteId: null,
    }),
    `id:${ID_A}`,
  );
  // A completely unrelated typed target still stays a manual legacy target.
  assert.equal(
    resolveEditedLinkTarget(specialNotes, `id:${ID_A}#旧结论`, {
      targetDirty: true,
      targetValue: "尚未写完的笔记",
      chosenNoteId: null,
    }),
    "尚未写完的笔记",
  );
});
