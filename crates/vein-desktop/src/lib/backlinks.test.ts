import assert from "node:assert/strict";
import test from "node:test";
import {
  backlinkContextLabel,
  backlinkSourceLabel,
  backlinkTypeLabel,
  deriveBacklinks,
  extractWikilinks,
  findHeadingForAnchor,
  headingSlug,
  isStableNoteId,
  linkIdentityChanged,
  noteIdFromLinkTarget,
  noteIdLinkTarget,
  parseWikilinkTarget,
  resolveWikilinkTarget,
} from "./backlinks.ts";
import { setLocale } from "../i18n/core.ts";
import type { Block } from "../data/workspace.ts";

function wiki(target: string, label = target): string {
  return `<a class="wikilink" href="#" contenteditable="false" data-link="${target}">${label}</a>`;
}

function note(id: string, title: string, blocks: Block[]) {
  return { id, title, blocks };
}

test("extractWikilinks reads wikilinks in any attribute order and decodes entities", () => {
  const links = extractWikilinks(
    `<a data-link="A &amp; B#方法" contenteditable="false" class="inline wikilink">甲乙</a>` +
      `<a class="external" href="#" data-link="忽略">忽略</a>` +
      `<a data-link='单引号' class='wikilink'>单引号</a>`,
  );
  assert.deepEqual(links, [
    { target: "A & B#方法", label: "甲乙" },
    { target: "单引号", label: "单引号" },
  ]);
});

test("deriveBacklinks builds incoming links with source, type, heading context and occurrences", () => {
  const notes = [
    note("source", "来源笔记", [
      { type: "heading", id: "h-1", level: 2 as const, text: "可核实" },
      { type: "p", id: "p-1", html: `先看 ${wiki("目标笔记")}，再看 ${wiki("目标笔记#方法")}。` },
      {
        type: "tasks",
        id: "t-1",
        items: [
          { id: "i-1", done: false, html: `再提一次 ${wiki("目标笔记")}` },
          { id: "i-2", done: true, html: "没有链接" },
        ],
      },
      { type: "code", id: "c-1", html: "[[目标笔记]]", text: "[[目标笔记]]" },
    ]),
    note("target", "目标笔记", []),
    note("other", "别的笔记", []),
  ];
  const map = deriveBacklinks(notes);
  const target = map["target"];
  assert.equal(target.length, 3);
  assert.deepEqual(
    target.map((item) => [item.source, item.sourceId, item.type, item.context, item.occurrence]),
    [
      ["来源笔记", "source", "引用", "来自「可核实」", 0],
      ["来源笔记", "source", "标题引用", "来自「可核实」", 0],
      ["来源笔记", "source", "引用", "来自「可核实」", 1],
    ],
  );
  assert.match(target[0].quote, /先看 目标笔记，再看 目标笔记#方法/);
  assert.equal(target[0].target, "目标笔记");
  assert.equal(target[1].target, "目标笔记#方法");
  assert.equal(map["other"], undefined);
});

test("deriveBacklinks ignores unresolved and ambiguous targets", () => {
  const notes = [
    note("source", "来源", [
      { type: "p", id: "p", html: `${wiki("未解析")}、${wiki("重复标题")}、${wiki("标签 &amp; 链接")}` },
    ]),
    note("one", "重复标题", []),
    note("two", "重复标题", []),
    note("entity", "标签 & 链接", []),
  ];
  const map = deriveBacklinks(notes);
  assert.equal(map["one"], undefined);
  assert.equal(map["two"], undefined);
  assert.equal(map["entity"].length, 1);
  assert.equal(map["entity"][0].target, "标签 & 链接");
});

test("self-links and block references remain available for in-place scrolling", () => {
  const notes = [
    note("self", "自己", [
      {
        type: "list",
        id: "l",
        ordered: false,
        html: `回到 ${wiki("自己#^block-a")}`,
      },
    ]),
  ];
  const links = deriveBacklinks(notes)["self"];
  assert.equal(links.length, 1);
  assert.equal(links[0].type, "块引用");
  assert.equal(links[0].target, "自己#^block-a");
  assert.equal(links[0].context, "提到了这篇笔记");
});

test("wikilink targets split anchors/aliases and resolve by path, stem, title or alias like core", () => {
  assert.deepEqual(parseWikilinkTarget("目标笔记#方法"), { name: "目标笔记", anchor: "方法" });
  assert.deepEqual(parseWikilinkTarget("目标笔记#^block-1|别名"), { name: "目标笔记", anchor: "^block-1" });
  const notes = [
    { id: "01KTARGET", title: "Target Title", path: "notes/target-title.md", aliases: ["T 别名"] },
    { id: "note-b", title: "中文标题", path: "notes/中文标题.md" },
    { id: "note-c", title: "路径目标", path: "notes/sub/路径目标.md" },
    { id: "dup-a", title: "Dup", path: "notes/a/dup.md" },
    { id: "dup-b", title: "Dup", path: "notes/b/dup.md" },
    { id: "alias", title: "另一个标题", path: "notes/real-file.md", aliases: ["别名甲"] },
  ];
  assert.deepEqual(resolveWikilinkTarget(notes, "target title#Heading"), { noteId: "01KTARGET", anchor: "Heading" });
  assert.deepEqual(resolveWikilinkTarget(notes, "target-title"), { noteId: "01KTARGET", anchor: "" });
  assert.deepEqual(resolveWikilinkTarget(notes, "notes/target-title.md#Heading"), { noteId: "01KTARGET", anchor: "Heading" });
  assert.deepEqual(resolveWikilinkTarget(notes, "T 别名"), { noteId: "01KTARGET", anchor: "" });
  assert.deepEqual(resolveWikilinkTarget(notes, "中文标题"), { noteId: "note-b", anchor: "" });
  assert.deepEqual(resolveWikilinkTarget(notes, "notes/中文标题.md"), { noteId: "note-b", anchor: "" });
  assert.deepEqual(resolveWikilinkTarget(notes, "sub/路径目标.md#标题"), { noteId: "note-c", anchor: "标题" });
  assert.equal(resolveWikilinkTarget(notes, "文件夹/路径目标.md"), null);
  assert.deepEqual(resolveWikilinkTarget(notes, "real-file"), { noteId: "alias", anchor: "" });
  assert.deepEqual(resolveWikilinkTarget(notes, "别名甲#小节"), { noteId: "alias", anchor: "小节" });
  assert.deepEqual(resolveWikilinkTarget(notes, "文件夹/01KTARGET.md#^b"), { noteId: "01KTARGET", anchor: "^b" });
  assert.equal(resolveWikilinkTarget(notes, "Dup"), null);
  assert.deepEqual(resolveWikilinkTarget(notes, "a/dup"), { noteId: "dup-a", anchor: "" });
  assert.deepEqual(resolveWikilinkTarget(notes, "notes/b/dup.md"), { noteId: "dup-b", anchor: "" });
  assert.equal(resolveWikilinkTarget(notes, "不存在"), null);
});

test("titles and aliases containing slashes still resolve, matching core", () => {
  const notes = [
    {
      id: "crm",
      title: "CRM 通话记录/录音年度分表与归档定时任务小结",
      path: "notes/crm-通话记录-录音年度分表与归档定时任务小结.md",
    },
    {
      id: "alias",
      title: "年度复盘",
      path: "notes/review.md",
      aliases: ["项目/年度计划"],
    },
    {
      id: "slash-a",
      title: "重名/目标",
      path: "notes/slash-a.md",
    },
    {
      id: "slash-b",
      title: "重名/目标",
      path: "notes/slash-b.md",
    },
  ];
  assert.deepEqual(
    resolveWikilinkTarget(notes, "CRM 通话记录/录音年度分表与归档定时任务小结#一句话结论"),
    { noteId: "crm", anchor: "一句话结论" },
  );
  assert.deepEqual(resolveWikilinkTarget(notes, "项目/年度计划"), {
    noteId: "alias",
    anchor: "",
  });
  // Path-qualified targets still take the Markdown path branch.
  assert.deepEqual(resolveWikilinkTarget(notes, "notes/review.md#方法"), {
    noteId: "alias",
    anchor: "方法",
  });
  assert.equal(resolveWikilinkTarget(notes, "重名/目标"), null);
});

test("identity-bound wikilinks resolve only by note id and refuse ambiguity", () => {
  const idA = "01ARZ3NDEKTSV4RRFFQ69G5FAA";
  const idB = "01ARZ3NDEKTSV4RRFFQ69G5FAB";
  const notes = [
    { id: idA, title: "旧标题", path: "notes/旧标题.md" },
    { id: "other", title: "旧标题", path: "notes/旧标题-2.md" },
  ];
  assert.deepEqual(resolveWikilinkTarget(notes, `id:${idA}#Heading`), {
    noteId: idA,
    anchor: "Heading",
  });
  assert.deepEqual(resolveWikilinkTarget(notes, `id:${idA.toLowerCase()}`), {
    noteId: idA,
    anchor: "",
  });
  assert.deepEqual(resolveWikilinkTarget(notes, `id:${idA}.md#小节`), {
    noteId: idA,
    anchor: "小节",
  });
  // A duplicate title stays ambiguous for legacy links, while the identity
  // link selects exactly the intended note.
  assert.equal(resolveWikilinkTarget(notes, "旧标题"), null);
  assert.equal(resolveWikilinkTarget(notes, `id:${idB}`), null);
  // A missing id must never fall back to a note whose title looks like the marker.
  const decoy = { id: "decoy", title: `id:${idB}`, path: "notes/decoy.md" };
  assert.equal(resolveWikilinkTarget([...notes, decoy], `id:${idB}`), null);
  // Duplicate ids in the candidate list are ambiguous, not silently first-wins.
  assert.equal(
    resolveWikilinkTarget(
      [...notes, { id: idA, title: "重复身份", path: "notes/dup-id.md" }],
      `id:${idA}`,
    ),
    null,
  );
  // Malformed suffixes remain legacy title targets.
  assert.deepEqual(
    resolveWikilinkTarget(
      [{ id: "malformed", title: "id:not-a-ulid", path: "notes/malformed.md" }],
      "id:not-a-ulid",
    ),
    {
      noteId: "malformed",
      anchor: "",
    },
  );
  assert.equal(isStableNoteId(idA), true);
  assert.equal(isStableNoteId("knowledge-web"), false, "demo ids stay legacy targets");
  assert.equal(noteIdLinkTarget(idA, "一句话结论"), `id:${idA}#一句话结论`);
  assert.equal(noteIdLinkTarget(idA), `id:${idA}`);
  assert.equal(noteIdFromLinkTarget(`id:${idB}`), idB);
  assert.equal(noteIdFromLinkTarget("id:not-a-ulid"), null);
});

test("deriveBacklinks resolves id-bound links and slash-containing target titles", () => {
  const idA = "01ARZ3NDEKTSV4RRFFQ69G5FAA";
  const notes = [
    note("source", "来源", [
      {
        type: "p",
        id: "p",
        html: `${wiki(`id:${idA}`, "123456")}、${wiki("CRM 通话记录/录音年度分表")}`,
      },
    ]),
    note(idA, "改名后的标题", []),
    note("other", "同名标题", []),
    { ...note("target", "CRM 通话记录/录音年度分表", []), path: "notes/crm-detail.md" },
  ];
  const map = deriveBacklinks(notes);
  assert.equal(map[idA].length, 1);
  assert.equal(map[idA][0].target, `id:${idA}`);
  assert.equal(map[idA][0].quote, "“123456、 CRM 通话记录/录音年度分表”");
  assert.equal(map.target.length, 1);
  assert.equal(map.other, undefined);
});

test("heading anchors match core slug rules and refuse ambiguous duplicates", () => {
  assert.equal(headingSlug("My Heading"), "my-heading");
  assert.equal(headingSlug("Hello, World!"), "hello-world");
  assert.equal(headingSlug("  A -- B  "), "a-b");
  assert.equal(headingSlug("snake_case 第 1 节"), "snake_case-第-1-节");
  const blocks: Block[] = [
    { type: "heading", id: "h1", level: 2, text: "My Heading" },
    { type: "p", id: "p", html: "普通段落" },
    { type: "heading", id: "h2", level: 2, text: "重复小节" },
    { type: "heading", id: "h3", level: 2, text: "重复小节" },
    { type: "heading", id: "h4", level: 3, text: "Hello, World!" },
  ];
  assert.equal(findHeadingForAnchor(blocks, "My Heading")?.id, "h1");
  assert.equal(findHeadingForAnchor(blocks, "my-heading")?.id, "h1");
  assert.equal(findHeadingForAnchor(blocks, "##my-heading")?.id, "h1");
  assert.equal(findHeadingForAnchor(blocks, "hello-world")?.id, "h4");
  assert.equal(findHeadingForAnchor(blocks, "HELLO WORLD")?.id, "h4");
  assert.equal(findHeadingForAnchor(blocks, "重复小节"), null);
  assert.equal(findHeadingForAnchor(blocks, "myalheading"), null);
  assert.equal(findHeadingForAnchor(blocks, ""), null);
});

test("link identity comparison notices path or alias changes only", () => {
  const base = { id: "n", title: "标题", path: "notes/one.md", aliases: ["别名"] };
  assert.equal(linkIdentityChanged(base, { ...base }), false);
  assert.equal(linkIdentityChanged(base, { ...base, path: "notes/two.md" }), true);
  assert.equal(linkIdentityChanged(base, { ...base, aliases: ["另一个"] }), true);
  assert.equal(linkIdentityChanged({ id: "n", title: "标题" }, { id: "n", title: "标题" }), false);
});

test("backlink render labels localize the empty source fallback and distinguish reference types", () => {
  try {
    setLocale("zh-CN");
    assert.equal(backlinkSourceLabel(""), "未命名笔记");
    assert.equal(backlinkTypeLabel("引用"), "引用");
    assert.equal(backlinkContextLabel("提到了这篇笔记"), "提到了这篇笔记");
    setLocale("en");
    const source = note("s", "", [{ type: "p", id: "p", html: wiki("目标") }]);
    const target = note("t", "目标", []);
    const derived = deriveBacklinks([source, target]);
    assert.equal(derived.t[0].source, "", "derivation keeps an empty title language-neutral");
    assert.equal(backlinkSourceLabel(derived.t[0].source), "Untitled note");
    assert.equal(backlinkSourceLabel("未命名笔记"), "未命名笔记", "a real note with that title is not rewritten");
    assert.equal(backlinkTypeLabel("引用"), "Reference");
    assert.equal(backlinkTypeLabel("块引用"), "Block reference");
    assert.equal(backlinkTypeLabel("标题引用"), "Heading reference");
    assert.equal(backlinkContextLabel(derived.t[0].context), "Mentioned in this note");
    assert.equal(backlinkContextLabel("来自「方法」"), "From “方法”");
  } finally {
    setLocale("zh-CN");
  }
});
