// @ts-nocheck -- run directly with `node --test src/lib/lazyDesktop.test.ts`:
// Node 24 strips types natively; explicit `.ts` import extensions are required
// by Node's ESM resolver but rejected by tsc's default bundler settings.
import test from "node:test";
import assert from "node:assert/strict";
import {
  hasLoadedRevision,
  needsContentLoad,
  noteContentLoaded,
  wireContentLoaded,
} from "./lazyContent.ts";
import {
  deriveBacklinksFromGraph,
  mergeBacklinks,
} from "./backlinks.ts";
import { brokenLinkNoteIdsFromGraph, matchingNoteIds } from "./review.ts";
import { localSearchEntries } from "./search.ts";
import { buildGraphDatasetFromLinkGraph } from "../graph/dataset.ts";

function note(overrides = {}) {
  return {
    id: "note",
    title: "标题",
    tag: "知识",
    folder: "drafts",
    updated: "",
    reviewRequired: false,
    blocks: [],
    backlinks: [],
    ...overrides,
  };
}

function link(overrides = {}) {
  return {
    source_path: "s.md",
    source_id: "S",
    source_title: "来源",
    source_block_id: null,
    source_heading: null,
    kind: "wikilink",
    raw: "[[目标]]",
    raw_target: "目标",
    target_note: "目标",
    anchor: null,
    resolved: true,
    target_path: "t.md",
    target_block: null,
    target_heading: null,
    ambiguous: false,
    missing_target: false,
    missing_block: false,
    missing_heading: false,
    candidates: [],
    context: "正文 [[目标]]",
    span_start: 0,
    span_end: 8,
    target_span_start: 2,
    target_span_end: 4,
    ...overrides,
  };
}

function graph(links, nodes = []) {
  return { nodes, links, diagnostics: [] };
}

test("contentLoaded compatibility: missing/true stay loaded, false requires vein_read", () => {
  assert.equal(wireContentLoaded({}), true);
  assert.equal(wireContentLoaded({ contentLoaded: true }), true);
  assert.equal(wireContentLoaded({ contentLoaded: false, markdown: "", revision: "" }), false);
  assert.equal(wireContentLoaded(null), true);
  assert.equal(noteContentLoaded({}), true);
  assert.equal(noteContentLoaded({ contentLoaded: false }), false);
  assert.equal(needsContentLoad({ contentLoaded: false }), true);
  assert.equal(needsContentLoad({}), false);
  assert.equal(hasLoadedRevision({ contentLoaded: false }, "blake3:abc"), false);
  assert.equal(hasLoadedRevision({ contentLoaded: true }, ""), false);
  assert.equal(hasLoadedRevision({ contentLoaded: true }, undefined), false);
  assert.equal(hasLoadedRevision({}, "blake3:abc"), true);
  assert.equal(hasLoadedRevision({ contentLoaded: false }, ""), false);
});

test("metadata-only quick search uses the summary and never pretends a note is empty", () => {
  const loaded = note({
    id: "loaded",
    title: "加载完成",
    tag: "知识",
    blocks: [{ type: "p", id: "p1", html: "正文关键词 与 <strong>加粗</strong>" }],
    summary: "摘要",
  });
  const unloaded = note({
    id: "unloaded",
    title: "按需笔记",
    tag: "测试",
    contentLoaded: false,
    blocks: [],
    summary: "摘要关键词尚未打开",
  });
  const notes = { loaded, unloaded };
  const byBody = localSearchEntries(notes, "正文关键词");
  assert.deepEqual(byBody.map((entry) => entry.id), ["loaded"]);
  assert.match(byBody[0].snippet, /正文关键词/);
  const bySummary = localSearchEntries(notes, "摘要关键词");
  assert.deepEqual(bySummary.map((entry) => entry.id), ["unloaded"]);
  assert.equal(bySummary[0].snippet, "摘要关键词尚未打开");
  assert.notEqual(bySummary[0].snippet, "0 字");
  const all = localSearchEntries(notes, "");
  assert.equal(all.length, 2);
  assert.ok(all.every((entry) => entry.title && entry.tag && entry.snippet));
});

test("backend graph backlinks preserve title/anchor occurrence and skip unresolved or standard links", () => {
  const source = note({ id: "A", path: "a.md", title: "来源甲", contentLoaded: false });
  const loadedSource = note({ id: "L", path: "l.md", title: "已加载来源", contentLoaded: true });
  const target = note({ id: "T", path: "t.md", title: "目标" });
  const target2 = note({ id: "T2", path: "t2.md", title: "第二目标" });
  const links = [
    link({
      source_path: "a.md",
      source_id: "A",
      source_title: "来源甲",
      source_heading: "概述",
      raw_target: "目标#小节",
      target_note: "目标",
      anchor: "小节",
      target_path: "t.md",
      context: "  正文里的 [[目标#小节|别名]] 链接  ",
      span_start: 20,
      span_end: 40,
    }),
    link({
      source_path: "a.md",
      source_id: "A",
      source_title: "来源甲",
      source_heading: "概述",
      raw_target: "目标#小节",
      target_note: "目标",
      anchor: "小节",
      target_path: "t.md",
      context: "再次 [[目标#小节]]",
      span_start: 60,
      span_end: 75,
    }),
    link({
      source_path: "a.md",
      source_id: "A",
      source_title: "来源甲",
      raw_target: "第二目标|展示",
      target_note: "第二目标",
      target_path: "t2.md",
      context: "指向 [[第二目标|展示]]",
      span_start: 90,
      span_end: 110,
    }),
    link({
      source_path: "a.md",
      source_id: "A",
      source_title: "来源甲",
      target_note: "不存在",
      target_path: null,
      missing_target: true,
      resolved: false,
      span_start: 120,
    }),
    link({
      source_path: "a.md",
      source_id: "A",
      source_title: "来源甲",
      kind: "standard",
      target_note: "目标",
      target_path: "t.md",
      span_start: 5,
    }),
    link({
      source_path: "archived.md",
      source_id: "AR",
      source_title: "归档来源",
      target_note: "目标",
      target_path: "t.md",
      span_start: 1,
    }),
  ];
  const derived = deriveBacklinksFromGraph(
    graph(links),
    [source, loadedSource, target, target2],
  );
  const toTarget = derived.T ?? [];
  assert.equal(toTarget.length, 2, "only active wiki links to the target are listed");
  assert.deepEqual(toTarget.map((item) => item.occurrence), [0, 1]);
  assert.equal(toTarget[0].sourceId, "A");
  assert.equal(toTarget[0].source, "来源甲");
  assert.equal(toTarget[0].type, "标题引用");
  assert.equal(toTarget[0].target, "目标#小节");
  assert.equal(toTarget[0].context, "来自「概述」");
  assert.match(toTarget[0].quote, /正文里的/);
  assert.equal(toTarget[1].context, "来自「概述」");
  const second = derived.T2 ?? [];
  assert.equal(second.length, 1);
  assert.equal(second[0].type, "引用");
  assert.equal(second[0].target, "第二目标");
  assert.equal(second[0].context, "提到了这篇笔记");
  assert.equal(second[0].occurrence, 0);
  assert.equal(derived["不存在"], undefined, "unresolved targets never become backlinks");
});

test("mergeBacklinks keeps fresh local records for loaded sources and backend records for unloaded ones", () => {
  const local = [{ source: "已加载来源", type: "引用", quote: "", context: "", sourceId: "L", target: "目标", occurrence: 0 }];
  const backend = [
    { source: "已加载来源", type: "引用", quote: "旧", context: "", sourceId: "L", target: "目标", occurrence: 0 },
    { source: "按需来源", type: "引用", quote: "核心图谱", context: "", sourceId: "U", target: "目标", occurrence: 0 },
  ];
  const merged = mergeBacklinks(local, backend, new Set(["L"]));
  assert.deepEqual(merged.map((item) => item.sourceId), ["L", "U"]);
  assert.equal(merged[0].quote, "");
  assert.equal(merged[1].quote, "核心图谱");
});

test("review link category uses local derivation for loaded notes and backend ids for metadata-only notes", () => {
  const loaded = note({
    id: "loaded",
    path: "l.md",
    title: "已加载",
    blocks: [{ type: "p", id: "p", html: '<a class="wikilink" data-link="缺失">缺失</a>' }],
    contentLoaded: true,
  });
  const unloaded = note({ id: "unloaded", path: "u.md", title: "未加载", contentLoaded: false });
  const target = note({ id: "T", path: "t.md", title: "目标" });
  const notes = { loaded, unloaded, T: target };
  const linkGraph = graph([
    link({ source_path: "u.md", source_id: "unloaded", target_note: "缺失", target_path: null, missing_target: true }),
    link({ source_path: "l.md", source_id: "loaded", target_note: "目标", target_path: "t.md" }),
    link({ source_path: "u.md", source_id: "unloaded", target_note: "目标", anchor: "不存在的小节", target_path: "t.md", resolved: false, missing_heading: true }),
    link({ source_path: "u.md", source_id: "unloaded", target_note: "目标", kind: "standard", target_path: null, missing_target: true, resolved: false }),
  ]);
  const backendIds = brokenLinkNoteIdsFromGraph(linkGraph, notes);
  assert.deepEqual([...backendIds].sort(), ["unloaded"]);
  const metadataById = {
    loaded: { summary: "", kind: "knowledge", status: "active", tags: [], appliesTo: [], sources: [], reviewAfter: "", expiresAt: "", supersededBy: "" },
    unloaded: { summary: "", kind: "knowledge", status: "active", tags: [], appliesTo: [], sources: [], reviewAfter: "", expiresAt: "", supersededBy: "" },
    T: { summary: "", kind: "knowledge", status: "active", tags: [], appliesTo: [], sources: [], reviewAfter: "", expiresAt: "", supersededBy: "" },
  };
  const verificationById = {};
  const linkIds = matchingNoteIds(notes, metadataById, verificationById, "link", backendIds);
  assert.deepEqual([...linkIds].sort(), ["loaded", "unloaded"]);
  // Without backend ids a loaded note still uses its local blocks; an unloaded
  // note has no body and simply contributes no link category until the graph loads.
  const withoutBackend = matchingNoteIds(notes, metadataById, verificationById, "link");
  assert.deepEqual([...withoutBackend], ["loaded"]);
});

test("graph dataset consumes the core link graph for edges/ghosts and keeps archived nodes visible", () => {
  const projectTarget = note({ id: "T", path: "t.md", title: "目标笔记", tag: "项目", folder: "projects" });
  const source = note({ id: "S", path: "s.md", title: "来源笔记", tag: "知识", folder: "drafts" });
  const archived = note({ id: "AR", path: "ar.md", title: "归档笔记", tag: "知识", folder: "drafts" });
  const notes = { S: source, T: projectTarget };
  const archivedNotes = { AR: archived };
  const linkGraph = graph([
    link({ source_path: "s.md", source_id: "S", source_title: "来源笔记", target_note: "目标笔记", target_path: "t.md", span_start: 0 }),
    link({
      source_path: "s.md",
      source_id: "S",
      source_title: "来源笔记",
      target_note: "目标笔记",
      anchor: "小节",
      target_path: "t.md",
      span_start: 10,
    }),
    link({
      source_path: "s.md",
      source_id: "S",
      source_title: "来源笔记",
      target_note: "缺失目标",
      target_path: null,
      missing_target: true,
      resolved: false,
      span_start: 20,
    }),
    link({
      source_path: "s.md",
      source_id: "S",
      source_title: "来源笔记",
      target_note: "id:01ARZ3NDEKTSV4RRFFQ69G5FAV",
      target_path: null,
      missing_target: true,
      resolved: false,
      span_start: 30,
    }),
    link({
      source_path: "s.md",
      source_id: "S",
      source_title: "来源笔记",
      target_note: "未纳管",
      target_path: "unmanaged.md",
      resolved: false,
      span_start: 40,
    }),
    link({
      source_path: "ar.md",
      source_id: "AR",
      source_title: "归档笔记",
      target_note: "目标笔记",
      target_path: "t.md",
      span_start: 0,
    }),
    link({
      source_path: "s.md",
      source_id: "S",
      source_title: "来源笔记",
      kind: "standard",
      target_note: "t.md",
      target_path: "t.md",
      span_start: 50,
    }),
  ]);
  const dataset = buildGraphDatasetFromLinkGraph(notes, archivedNotes, linkGraph);
  const realNodes = dataset.nodes.filter((node) => !node.broken);
  assert.equal(realNodes.length, 3);
  assert.equal(dataset.nodes.filter((node) => node.broken).length, 3);
  assert.equal(dataset.brokenCount, 3);
  const archivedNode = dataset.nodes.find((node) => node.id === "AR");
  assert.equal(archivedNode.archived, true);
  assert.equal(archivedNode.openable, false);
  const targetNode = dataset.nodes.find((node) => node.id === "T");
  assert.equal(targetNode.kind, "project");
  assert.equal(targetNode.degree, 2, "two duplicate links and an archived source collapse into two incident edges");
  const sourceNode = dataset.nodes.find((node) => node.id === "S");
  assert.equal(sourceNode.degree, 4, "two resolved targets count once each plus two unresolved notes");
  assert.ok(dataset.nodes.some((node) => node.broken && node.title === "缺失目标"));
  assert.ok(dataset.nodes.some((node) => node.broken && node.title === "id:01ARZ3NDEKTSV4RRFFQ69G5FAV"));
  assert.ok(dataset.nodes.some((node) => node.broken && node.title === "未纳管"));
  assert.equal(dataset.realEdgeCount, 5, "S->T, S->ghost1, S->ghost2, S->ghost3, AR->T");
  const empty = buildGraphDatasetFromLinkGraph({}, {}, graph([]));
  assert.equal(empty.nodes.length, 0);
  assert.equal(empty.realEdgeCount, 0);
});
