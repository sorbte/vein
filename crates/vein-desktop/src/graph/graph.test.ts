// @ts-nocheck -- run directly with `node --test src/graph/graph.test.ts`:
// Node 24 strips the types natively; the explicit `.ts` import extensions below
// are required by Node's ESM resolver but rejected by tsc's default bundler
// settings, so semantic checking is skipped for this test-only file.
//
// The fixture mirrors the real sample notes in data/workspace.ts. Since the
// graph is now built only from actual notes, these tests also lock in that no
// synthetic demo nodes/edges can reappear in a production dataset.
import test from "node:test";
import assert from "node:assert/strict";
import { graphArchivedSummary, graphNodeDisplayName, graphNodeLabel } from "./archived.ts";
import {
  GRAPH_SPARSE_THRESHOLD,
  buildGraphDataset,
  buildGraphViewData,
  extractLinkTargetsFromHtml,
  neighborIds,
  normalizeTitleKey,
  visibleNodeDegree,
} from "./dataset.ts";
import {
  GRAPH_DUST,
  GRAPH_DUST_COUNT,
  GRAPH_INITIAL_PITCH,
  GRAPH_INITIAL_YAW,
  GRAPH_MAX_NODES_DEFAULT,
  GRAPH_MAX_NODES_MAX,
  GRAPH_MAX_NODES_MIN,
  GRAPH_MODE_CLASSIC,
  GRAPH_MODE_WANDER,
  GRAPH_SMALL_WORLD_SCALE,
  GRAPH_ZOOM_MAX,
  GRAPH_ZOOM_MIN,
  GRAPH_ZOOM_STEP,
  clampPitch,
  clampZoom,
  createDust,
  freeChainCoords,
  getCoords,
  homeCamera,
  isValidGraphMaxNodes,
  isValidGraphMode,
  normalizeGraphMode,
  normalizeGraphMaxNodes,
  panCamera,
  pickGraphNode,
  projectVisiblePoints,
} from "./layout.ts";
import { findGraphNodeByQuery, normalizeGraphSearchQuery } from "./search.ts";
import { buildGraphPalette, mixRgb, parseCssColor } from "./palette.ts";
import { brokenLinkTargets } from "../lib/review.ts";

function note(id, title, tag, folder, blocks = [], backlinks = []) {
  return { id, title, tag, folder, updated: "", reviewRequired: false, blocks, backlinks };
}

function sampleNotes() {
  return {
    "knowledge-web": note("knowledge-web", "把知识写进一张网", "设计原则", "principles", [
      {
        type: "p",
        id: "p-network",
        html: '知识彼此连接。<a class="wikilink" href="#" data-link="索引只是缓存">索引只是缓存</a>',
      },
      {
        type: "p",
        id: "p-links",
        html: '写下 <a class="wikilink" href="#" data-link="可信，才值得被检索">可信，才值得被检索</a>。',
      },
      { type: "tasks", id: "tasks", items: [{ id: "t1", done: false, html: "没有链接的任务文本" }] },
    ], [
      { source: "每周回顾", type: "引用", quote: "", context: "" },
      { source: "设计决策记录", type: "块引用", quote: "", context: "" },
    ]),
    trusted: note("trusted", "可信，才值得被检索", "设计原则", "principles", [], [
      { source: "把知识写进一张网", type: "引用", quote: "", context: "" },
    ]),
    "ai-first": note("ai-first", "让 AI 先搜索，再回答", "工作方式", "craft", [], [
      { source: "把知识写进一张网", type: "引用", quote: "", context: "" },
    ]),
    decisions: note("decisions", "设计决策记录", "项目 · 工作方式", "projects"),
    desktop: note("desktop", "桌面端改版", "项目", "projects"),
    release: note("release", "发布检查清单", "项目", "projects"),
  };
}

function archivedWeekly() {
  return {
    weekly: note("weekly", "每周回顾", "记录", "projects", [], [
      { source: "把知识写进一张网", type: "引用", quote: "", context: "" },
    ]),
  };
}

function pairSet(dataset) {
  return new Set(Array.from(dataset.edgeA, (a, index) => {
    const left = dataset.nodes[a].title;
    const right = dataset.nodes[dataset.edgeB[index]].title;
    return left < right ? `${left}|${right}` : `${right}|${left}`;
  }));
}

test("graph contains only real notes plus unresolved targets — never synthetic demo nodes", () => {
  const dataset = buildGraphDataset(sampleNotes());
  assert.equal(dataset.nodes.length, 8);
  assert.equal(dataset.nodes.filter((node) => node.broken).length, 2);
  assert.equal(dataset.brokenCount, 2);
  assert.ok(dataset.nodes.every((node) => !node.id.startsWith("demo-graph-") && !node.title.startsWith("演示节点")));
  assert.ok(dataset.nodes.every((node) => node.broken === (node.kind === "unresolved")));
  assert.equal(dataset.edgeA.length, 5);
  assert.equal(dataset.realEdgeCount, 5);
  assert.equal(dataset.realEdgeTypes.filter((type) => type.includes("未解析")).length, 2);
  assert.equal(dataset.freePositions.length, dataset.nodes.length * 3);
  assert.ok(Array.from(dataset.freePositions).every(Number.isFinite));

  const byTitle = Object.fromEntries(dataset.nodes.map((node) => [node.title, node]));
  assert.equal(byTitle["索引只是缓存"].broken, true);
  assert.equal(byTitle["索引只是缓存"].openable, false);
  assert.equal(byTitle["索引只是缓存"].noteId, undefined);
  assert.equal(byTitle["索引只是缓存"].kind, "unresolved");
  assert.equal(byTitle["每周回顾"].broken, true, "a missing backlink source is a ghost, not a fabricated note");
  assert.equal(byTitle["把知识写进一张网"].degree, 5);
  assert.equal(byTitle["把知识写进一张网"].isHot, true);
  assert.equal(byTitle["把知识写进一张网"].kind, "knowledge");
  assert.equal(byTitle["设计决策记录"].kind, "project");
  assert.deepEqual(byTitle["设计决策记录"].tags, ["项目", "工作方式"]);
  assert.equal(byTitle["桌面端改版"].isolated, true);
  assert.equal(byTitle["发布检查清单"].isolated, true);

  const pairs = pairSet(dataset);
  for (const [left, right] of [
    ["把知识写进一张网", "索引只是缓存"],
    ["把知识写进一张网", "可信，才值得被检索"],
    ["把知识写进一张网", "让 AI 先搜索，再回答"],
    ["设计决策记录", "把知识写进一张网"],
    ["把知识写进一张网", "每周回顾"],
  ]) {
    assert.ok(pairs.has(left < right ? `${left}|${right}` : `${right}|${left}`), `${left} ↔ ${right}`);
  }
  assert.ok(dataset.realEdgeTypes.includes("块引用"));
});

test("id-bound wikilinks resolve in graph and review even when titles collide", () => {
  const idA = "01ARZ3NDEKTSV4RRFFQ69G5FAA";
  const idB = "01ARZ3NDEKTSV4RRFFQ69G5FAB";
  const idMissing = "01ARZ3NDEKTSV4RRFFQ69G5FAC";
  const notes = {
    source: note("source", "来源", "设计原则", "principles", [
      {
        type: "p",
        id: "p-id",
        html:
          `<a class="wikilink" data-link="id:${idA}">显示文字</a>` +
          ` <a class="wikilink" data-link="id:${idA}.md#小节">带后缀</a>` +
          ` <a class="wikilink" data-link="id:${idMissing}">缺失</a>` +
          ` <a class="wikilink" data-link="重名目标#小节">旧式标题</a>`,
      },
    ]),
    [idA]: note(idA, "重名目标", "设计原则", "principles"),
    [idB]: note(idB, "另一篇", "项目", "projects"),
    other: note("other", "重名目标", "项目", "projects"),
  };
  const dataset = buildGraphDataset(notes);
  const broken = dataset.nodes.filter((node) => node.broken);
  assert.equal(dataset.brokenCount, 1);
  assert.equal(broken.length, 1);
  assert.equal(broken[0].title, `id:${idMissing}`, "only the missing id is unresolved");
  assert.ok(!broken.some((node) => node.title === "id:"), "no truncated id target");
  assert.ok(pairSet(dataset).has("来源|重名目标"), "id link resolves to the intended duplicate-title note");
  assert.equal(dataset.realEdgeTypes.filter((type) => type.includes("未解析")).length, 1);
  assert.deepEqual(brokenLinkTargets(notes.source, notes), [`id:${idMissing}`]);
  assert.ok((dataset.nodes.find((node) => node.noteId === idA)?.degree ?? 0) >= 1);
});

test("archived real notes are included once, marked archived/non-openable, and resolve their backlinks", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  assert.equal(dataset.nodes.length, 8, "6 active + 1 real archived + 1 unresolved target");
  assert.equal(dataset.nodes.filter((node) => node.broken).length, 1);
  const weekly = dataset.nodes.find((node) => node.id === "weekly");
  assert.ok(weekly);
  assert.equal(weekly.archived, true);
  assert.equal(weekly.openable, false);
  assert.equal(weekly.broken, false);
  assert.equal(weekly.kind, "log");
  assert.equal(weekly.degree, 1);
  const summary = dataset.nodes.find((node) => node.title === "把知识写进一张网");
  assert.equal(summary.degree, 5);
  const pairs = pairSet(dataset);
  assert.ok(pairs.has("把知识写进一张网|每周回顾"));
  assert.equal(dataset.edgeA.length, 5);
  const withArchivedProject = buildGraphDataset(sampleNotes(), {
    ...archivedWeekly(),
    "old-project": note("old-project", "旧项目笔记", "项目", "projects"),
  });
  assert.equal(withArchivedProject.nodes.find((node) => node.id === "old-project").kind, "project", "archiving does not turn a project note into a log");
  assert.equal(withArchivedProject.nodes.find((node) => node.id === "old-project").archived, true);
});

test("empty libraries have an empty real graph (no padding to a demo total)", () => {
  const empty = buildGraphDataset({});
  assert.equal(empty.nodes.length, 0);
  assert.equal(empty.edgeA.length, 0);
  assert.equal(empty.edgeB.length, 0);
  assert.equal(empty.brokenCount, 0);
  assert.equal(empty.freePositions.length, 0);
  const view = buildGraphViewData(empty, { showIsolated: true, showBroken: true, focusId: null });
  assert.equal(view.totalNodes, 0);
  assert.equal(view.edgeCount, 0);
  assert.equal(view.hottestIndex, -1);
  assert.equal(getCoords(view).length, 0);
});

test("raw HTML without wikilinks and plain task/table/code text never creates fake edges", () => {
  const notes = {
    a: note("a", "普通笔记", "草稿", "drafts", [
      { type: "p", id: "p1", html: "只有普通文本和 <a href='https://example.com'>外链</a>，不是 wikilink" },
      { type: "tasks", id: "t", items: [{ id: "i", done: false, html: "任务里没有链接" }] },
      { type: "code", id: "c", html: "const wiki = '[[看起来像双链]]';", text: "const wiki = '[[看起来像双链]]';" },
    ]),
  };
  const dataset = buildGraphDataset(notes);
  assert.equal(dataset.nodes.length, 1);
  assert.equal(dataset.brokenCount, 0);
  assert.equal(dataset.edgeA.length, 0);
  assert.equal(dataset.nodes[0].isolated, true);
});

test("heading and block anchors resolve to their target note and same-note anchors never create ghosts", () => {
  const notes = {
    source: note("source", "来源笔记", "项目", "projects", [
      { type: "p", id: "p1", html: '<a class="wikilink" data-link="目标笔记#重要小节">目标笔记#重要小节</a>' },
      { type: "p", id: "p2", html: '<a class="wikilink" data-link="目标笔记#^块标识">块</a>' },
      { type: "p", id: "p3", html: '<a class="wikilink" data-link="#本页标题">本页</a>' },
      { type: "p", id: "p4", html: '<a class="wikilink" data-link="不存在的笔记#某节">缺失</a>' },
    ]),
    target: note("target", "目标笔记", "项目", "projects"),
  };
  const dataset = buildGraphDataset(notes);
  const source = dataset.nodes.find((node) => node.id === "source");
  const target = dataset.nodes.find((node) => node.id === "target");
  assert.equal(source.degree, 2, "two anchors to the same real target dedupe; the unresolved ghost still counts as one incident edge");
  assert.equal(target.degree, 1);
  assert.equal(dataset.brokenCount, 1);
  assert.equal(dataset.brokenCount, dataset.nodes.filter((node) => node.broken).length);
  assert.ok(dataset.nodes.some((node) => node.broken && node.title === "不存在的笔记"));
  const ghost = dataset.nodes.find((node) => node.broken);
  assert.equal(ghost.degree, 1);
  assert.equal(dataset.edgeA.length, 2, "one resolved anchor edge + one unresolved ghost edge");
});

test("showBroken and showIsolated filter real graph nodes and recalculate visible degrees", () => {
  const dataset = buildGraphDataset(sampleNotes());
  const focusId = "knowledge-web";
  const all = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId });
  assert.equal(all.totalNodes, 8);
  assert.equal(all.edgeCount, 5);
  assert.equal(all.brokenCount, 2);
  assert.equal(all.hiddenBroken, 0);
  assert.equal(all.nodes[all.indexById.get(focusId)].degree, 5);
  assert.equal(all.nodes[all.indexById.get(focusId)].isFocus, true);
  const neighbors = neighborIds(all, all.indexById.get(focusId));
  assert.deepEqual(new Set(neighbors), new Set(["trusted", "ai-first", "decisions", "unresolved:索引只是缓存", "unresolved:每周回顾"]));

  const noBroken = buildGraphViewData(dataset, { showIsolated: true, showBroken: false, focusId: null });
  assert.equal(noBroken.totalNodes, 6);
  assert.equal(noBroken.edgeCount, 3);
  assert.equal(noBroken.brokenCount, 0);
  assert.equal(noBroken.hiddenBroken, 2);
  assert.ok(noBroken.nodes.every((node) => !node.broken));
  assert.equal(noBroken.nodes[noBroken.indexById.get(focusId)].degree, 3, "hidden broken edges no longer inflate degree");
  assert.equal(noBroken.nodes[noBroken.indexById.get(focusId)].isHot, false);

  const connectedOnly = buildGraphViewData(dataset, { showIsolated: false, showBroken: true, focusId: null });
  assert.equal(connectedOnly.totalNodes, 6);
  assert.equal(connectedOnly.hiddenIsolated, 2);
  assert.equal(connectedOnly.edgeCount, 5);
  assert.equal(connectedOnly.indexById.has("desktop"), false);
  assert.equal(connectedOnly.indexById.has("release"), false);

  const connectedNoBroken = buildGraphViewData(dataset, { showIsolated: false, showBroken: false, focusId: null });
  assert.equal(connectedNoBroken.totalNodes, 4);
  assert.equal(connectedNoBroken.edgeCount, 3);
  assert.equal(connectedNoBroken.hiddenBroken, 2);
  assert.equal(connectedNoBroken.hiddenIsolated, 2, "isolated real notes are still counted independently of hidden ghosts");

  assert.equal(all.freeCoords, null, "small real graphs use the sparse deterministic force solver");
  assert.equal(all.keyboardOrder[0], focusId);
});

test("a real note whose only link is unresolved becomes isolated after hiding broken refs and is filtered/counted", () => {
  const notes = {
    "only-ghost": note("only-ghost", "只连向缺失笔记", "草稿", "drafts", [
      { type: "p", id: "p1", html: '<a class="wikilink" data-link="尚未写好">尚未写好</a>' },
    ]),
    b: note("b", "乙", "项目", "projects", [{ type: "p", id: "p2", html: '<a class="wikilink" data-link="丙">丙</a>' }]),
    c: note("c", "丙", "项目", "projects"),
    isolated: note("isolated", "本来就孤立", "草稿", "drafts"),
  };
  const dataset = buildGraphDataset(notes);
  const onlyIndex = dataset.nodes.findIndex((node) => node.id === "only-ghost");
  const isolatedIndex = dataset.nodes.findIndex((node) => node.id === "isolated");
  assert.equal(dataset.nodes.length, 5, "4 real notes + 1 ghost");
  assert.equal(visibleNodeDegree(dataset, onlyIndex, true), 1);
  assert.equal(visibleNodeDegree(dataset, onlyIndex, false), 0);
  assert.equal(visibleNodeDegree(dataset, isolatedIndex, true), 0);

  const withBroken = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: null });
  assert.equal(withBroken.totalNodes, 5);
  assert.equal(withBroken.nodes[withBroken.indexById.get("only-ghost")].degree, 1);
  const connectedWithBroken = buildGraphViewData(dataset, { showIsolated: false, showBroken: true, focusId: null });
  assert.equal(connectedWithBroken.totalNodes, 4);
  assert.equal(connectedWithBroken.hiddenIsolated, 1);
  assert.equal(connectedWithBroken.indexById.has("only-ghost"), true);
  assert.equal(connectedWithBroken.indexById.has("isolated"), false);

  const allWithGhostHidden = buildGraphViewData(dataset, { showIsolated: true, showBroken: false, focusId: null });
  assert.equal(allWithGhostHidden.totalNodes, 4);
  assert.equal(allWithGhostHidden.hiddenBroken, 1);
  assert.equal(allWithGhostHidden.hiddenIsolated, 0);
  assert.equal(allWithGhostHidden.nodes[allWithGhostHidden.indexById.get("only-ghost")].degree, 0);
  assert.equal(allWithGhostHidden.nodes[allWithGhostHidden.indexById.get("only-ghost")].isolated, true);

  const connectedNoBroken = buildGraphViewData(dataset, { showIsolated: false, showBroken: false, focusId: null });
  assert.equal(connectedNoBroken.totalNodes, 2, "only b ↔ c remains connected after ghost removal");
  assert.equal(connectedNoBroken.hiddenBroken, 1);
  assert.equal(connectedNoBroken.hiddenIsolated, 2, "only-ghost becomes isolated and is counted with the originally isolated note");
  assert.equal(connectedNoBroken.edgeCount, 1);
  assert.equal(connectedNoBroken.indexById.has("only-ghost"), false);
  assert.equal(connectedNoBroken.indexById.has("isolated"), false);
  assert.equal(connectedNoBroken.indexById.has("b"), true);
  assert.equal(connectedNoBroken.indexById.has("c"), true);
});

test("real link extraction understands data-link, wikilink anchors and entities", () => {
  assert.deepEqual(
    extractLinkTargetsFromHtml('<a class="wikilink" href="#" data-link="A &amp; B">A &amp; B</a>'),
    ["A & B"],
  );
  assert.deepEqual(extractLinkTargetsFromHtml('<a class="wikilink" href="#">纯文本链接</a>'), ["纯文本链接"]);
  assert.deepEqual(
    extractLinkTargetsFromHtml('<a class="wikilink" data-link="一">1</a><a data-link="二">2</a>'),
    ["一", "二"],
  );
  assert.deepEqual(extractLinkTargetsFromHtml('<a href="https://example.com">外链</a><a data-x="data-link=no">无</a>'), []);
  assert.equal(normalizeTitleKey("  把知识   写进一张网 "), "把知识 写进一张网");
});

test("search finds real titles, archived notes and unresolved targets, with exact and substring matches", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  assert.equal(findGraphNodeByQuery(dataset.nodes, "把知识写进一张网")?.id, "knowledge-web");
  assert.equal(findGraphNodeByQuery(dataset.nodes, "  可信，才值得被检索  ")?.id, "trusted");
  assert.equal(findGraphNodeByQuery(dataset.nodes, "每周回顾")?.id, "weekly");
  assert.equal(findGraphNodeByQuery(dataset.nodes, "索引只是缓存")?.kind, "unresolved");
  assert.equal(findGraphNodeByQuery(dataset.nodes, "桌面")?.id, "desktop");
  assert.equal(findGraphNodeByQuery(dataset.nodes, "不存在的节点"), null);
  assert.equal(normalizeGraphSearchQuery("  演示节点   18000 "), "演示节点18000");
  assert.equal(findGraphNodeByQuery(dataset.nodes, "演示节点 18000"), null, "demo search matches must never appear");
});

test("sparse real graph projects all actual nodes, marks the current note and respects zoom/cap", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  const view = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: "knowledge-web" });
  const coords = getCoords(view);
  assert.equal(coords.length, view.nodes.length * 3);
  assert.equal(getCoords(view), coords, "cached per view");
  const home = homeCamera(view, coords);
  assert.deepEqual(home, { x: 0, y: 0, z: 0 });
  const project = (width, height, zoom = 1) => projectVisiblePoints(view, coords, {
    width, height, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom, cam: home,
  });
  const at1440 = project(1440, 900);
  const at1280 = project(1280, 800);
  assert.equal(at1440.length, view.totalNodes, "default 8-note graph is fully visible at 1440×900");
  assert.equal(at1280.length, view.totalNodes);
  assert.ok(at1440.length <= GRAPH_MAX_NODES_DEFAULT);
  for (const point of [...at1440, ...at1280]) {
    assert.ok(point.x >= -60 && point.x <= 1500 && point.y >= -60 && point.y <= 960);
    assert.ok(Math.abs(point.radius - (2 + Math.sqrt(point.node.degree)) * point.s) < 1e-9);
    assert.ok(Number.isFinite(point.depth) && Number.isFinite(point.s) && point.s > 0);
  }
  for (let index = 1; index < at1440.length; index += 1) {
    assert.ok(at1440[index - 1].depth >= at1440[index].depth, "points are painted far → near");
  }
  assert.ok(at1440.some((point) => point.node.id === "knowledge-web" && point.node.isFocus));
  assert.ok(at1440.some((point) => point.node.broken && point.node.title === "索引只是缓存"));
  assert.ok(at1440.some((point) => point.node.id === "weekly" && point.node.archived));
});

test("graph interaction mode defaults to 经典星团 and validates persisted values", () => {
  assert.equal(GRAPH_MODE_CLASSIC, "classic");
  assert.equal(GRAPH_MODE_WANDER, "wander");
  assert.equal(normalizeGraphMode(undefined), "classic");
  assert.equal(normalizeGraphMode("classic"), "classic");
  assert.equal(normalizeGraphMode("wander"), "wander");
  assert.equal(normalizeGraphMode("grid"), "classic");
  assert.equal(isValidGraphMode("classic"), true);
  assert.equal(isValidGraphMode("wander"), true);
  assert.equal(isValidGraphMode("grid"), false);
  assert.equal(isValidGraphMode(undefined), false);
});

test("无界漫游 projects nodes by the viewport window instead of the 420-unit sphere and keeps priority/cap", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  const view = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: "knowledge-web" });
  const count = view.nodes.length;
  const coords = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    coords[index * 3] = 600 + index * 2;
  }
  const options = {
    width: 1440,
    height: 900,
    yaw: GRAPH_INITIAL_YAW,
    pitch: GRAPH_INITIAL_PITCH,
    zoom: 0.6,
    cam: { x: 0, y: 0, z: 0 },
  };
  assert.equal(projectVisiblePoints(view, coords, options).length, 0, "classic culls nodes outside 420 units");
  const wander = projectVisiblePoints(view, coords, { ...options, mode: GRAPH_MODE_WANDER });
  assert.equal(wander.length, count, "wander keeps nodes that project inside the window");
  for (const point of wander) {
    assert.ok(point.x >= -60 && point.x <= 1500 && point.y >= -60 && point.y <= 960);
  }

  const capped = projectVisiblePoints(view, coords, { ...options, mode: GRAPH_MODE_WANDER, priorityIds: ["trusted"] }, 2);
  assert.equal(capped.length, 2);
  assert.deepEqual(new Set(capped.map((point) => point.node.id)), new Set(["trusted", "knowledge-web"]));
  const single = projectVisiblePoints(view, coords, { ...options, mode: GRAPH_MODE_WANDER, priorityIds: ["trusted"] }, 1);
  assert.deepEqual(single.map((point) => point.node.id), ["trusted"], "explicit selection survives limit 1");

  const offscreen = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) offscreen[index * 3 + 1] = 5000;
  assert.equal(projectVisiblePoints(view, offscreen, { ...options, mode: GRAPH_MODE_WANDER }).length, 0);
});

test("larger real libraries use deterministic clustered world coordinates and the same capped renderer", () => {
  const notes = {};
  const total = GRAPH_SPARSE_THRESHOLD + 70;
  for (let index = 0; index < total; index += 1) {
    const next = (index + 1) % total;
    notes[`n-${index}`] = note(
      `n-${index}`,
      `真实笔记 ${String(index).padStart(3, "0")}`,
      index % 3 === 0 ? "项目" : index % 3 === 1 ? "设计原则" : `主题 ${index % 7}`,
      "drafts",
      [{ type: "p", id: `p-${index}`, html: `<a class="wikilink" data-link="真实笔记 ${String(next).padStart(3, "0")}">下一笔</a>` }],
    );
  }
  const dataset = buildGraphDataset(notes);
  assert.equal(dataset.nodes.length, total);
  assert.equal(dataset.nodes.filter((node) => node.broken).length, 0);
  assert.equal(dataset.edgeA.length, total);
  assert.equal(dataset.freePositions.length, total * 3);
  assert.ok(Array.from(dataset.freePositions).every(Number.isFinite));
  let maxRadius = 0;
  const unique = new Set();
  for (let index = 0; index < total; index += 1) {
    const x = dataset.freePositions[index * 3];
    const y = dataset.freePositions[index * 3 + 1];
    const z = dataset.freePositions[index * 3 + 2];
    maxRadius = Math.max(maxRadius, Math.hypot(x, y, z));
    unique.add(`${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`);
  }
  assert.ok(maxRadius <= GRAPH_SMALL_WORLD_SCALE + 1, `compact world radius, got ${maxRadius}`);
  assert.equal(unique.size, total, "real nodes occupy distinct world positions");
  const again = buildGraphDataset(notes);
  assert.deepEqual(Array.from(again.freePositions), Array.from(dataset.freePositions), "layout is deterministic");
  const view = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: "n-0" });
  assert.ok(view.freeCoords instanceof Float32Array);
  assert.equal(view.freeCoords.length, total * 3);
  assert.equal(getCoords(view), view.freeCoords);
  const home = homeCamera(view, view.freeCoords);
  assert.deepEqual(home, {
    x: view.freeCoords[view.hottestIndex * 3],
    y: view.freeCoords[view.hottestIndex * 3 + 1],
    z: view.freeCoords[view.hottestIndex * 3 + 2],
  });
  const points = projectVisiblePoints(view, view.freeCoords, {
    width: 1440, height: 900, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1, cam: home,
  });
  assert.ok(points.length > 0 && points.length <= GRAPH_MAX_NODES_DEFAULT);
  assert.ok(points.some((point) => point.node.id === "n-0"));
});

test("a high-degree hub in a large real graph stays stable instead of collapsing the whole cloud", () => {
  const total = GRAPH_SPARSE_THRESHOLD + 70; // 320 real notes
  const notes = {
    hub: note("hub", "真实笔记 000", "项目", "projects"),
  };
  for (let index = 1; index < total; index += 1) {
    notes[`leaf-${index}`] = note(
      `leaf-${index}`,
      `真实笔记 ${String(index).padStart(3, "0")}`,
      "项目",
      "projects",
      [{ type: "p", id: `p-${index}`, html: '<a class="wikilink" data-link="真实笔记 000">索引</a>' }],
    );
  }
  const dataset = buildGraphDataset(notes);
  assert.equal(dataset.nodes.length, total);
  assert.equal(dataset.edgeA.length, total - 1);
  assert.equal(dataset.nodes[0].degree, total - 1);
  assert.ok(Array.from(dataset.freePositions).every(Number.isFinite));
  const unique = new Set();
  let maxRadius = 0;
  for (let index = 0; index < total; index += 1) {
    const x = dataset.freePositions[index * 3];
    const y = dataset.freePositions[index * 3 + 1];
    const z = dataset.freePositions[index * 3 + 2];
    unique.add(`${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`);
    maxRadius = Math.max(maxRadius, Math.hypot(x, y, z));
  }
  assert.ok(unique.size >= total - 1, `high-degree hub must not collapse leaves together, unique=${unique.size}/${total}`);
  assert.ok(Math.abs(maxRadius - GRAPH_SMALL_WORLD_SCALE) <= 1, `cloud is normalised to the compact world radius both ways, got ${maxRadius}`);
  const hubIndex = dataset.nodes.findIndex((node) => node.id === "hub");
  const hubOffset = hubIndex * 3;
  const hubRadius = Math.hypot(dataset.freePositions[hubOffset], dataset.freePositions[hubOffset + 1], dataset.freePositions[hubOffset + 2]);
  assert.ok(hubRadius <= GRAPH_SMALL_WORLD_SCALE + 1, "hub remains inside the cloud instead of being thrown out");
  // Selecting/seeking a low-degree leaf in a >200-node graph must keep that
  // node projected even though the visible cap otherwise sorts by degree.
  const view = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: null });
  const baseProjectOptions = { width: 1440, height: 900, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1 };
  let missedLeaf = null;
  for (const node of view.nodes) {
    if (!node.id.startsWith("leaf-")) continue;
    const index = view.indexById.get(node.id);
    const offset = index * 3;
    const cam = { x: view.freeCoords[offset], y: view.freeCoords[offset + 1], z: view.freeCoords[offset + 2] };
    const points = projectVisiblePoints(view, view.freeCoords, { ...baseProjectOptions, cam });
    if (!points.some((point) => point.node.id === node.id)) {
      missedLeaf = { id: node.id, cam };
      break;
    }
  }
  assert.ok(missedLeaf, "a plain degree-ranked cap over a large hub graph omits at least one low-degree leaf");
  const withPriority = projectVisiblePoints(view, view.freeCoords, { ...baseProjectOptions, cam: missedLeaf.cam, priorityIds: [missedLeaf.id] });
  assert.ok(withPriority.length <= GRAPH_MAX_NODES_DEFAULT);
  assert.ok(withPriority.some((point) => point.node.id === missedLeaf.id), "priority selected/focus node survives the visible cap");
  const leafIndex = view.indexById.get("leaf-319");
  const leafOffset = leafIndex * 3;
  const leafCam = { x: view.freeCoords[leafOffset], y: view.freeCoords[leafOffset + 1], z: view.freeCoords[leafOffset + 2] };
  const projectOptions = { ...baseProjectOptions, cam: leafCam };
  const focusedView = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: "leaf-319" });
  const focusedPoints = projectVisiblePoints(focusedView, focusedView.freeCoords, projectOptions);
  assert.ok(focusedPoints.length <= GRAPH_MAX_NODES_DEFAULT);
  assert.ok(focusedPoints.some((point) => point.node.id === "leaf-319"), "current-note focus is preserved even without an explicit selection");
  const onePoint = projectVisiblePoints(view, view.freeCoords, {
    ...baseProjectOptions, cam: missedLeaf.cam, priorityIds: [missedLeaf.id],
  }, 1);
  assert.equal(onePoint.length, 1, "limit 1 draws exactly one node");
  assert.equal(onePoint[0].node.id, missedLeaf.id, "priority node survives the tightest configured cap");
  const expanded = projectVisiblePoints(view, view.freeCoords, { ...baseProjectOptions, cam: leafCam }, 5000);
  assert.ok(expanded.length > GRAPH_MAX_NODES_DEFAULT && expanded.length <= GRAPH_MAX_NODES_MAX, `raising the cap draws more nodes (${expanded.length})`);
  const again = buildGraphDataset(notes);
  assert.deepEqual(Array.from(again.freePositions), Array.from(dataset.freePositions));
});

test("node limit constants and normalization cover defaults, boundaries and bad input", () => {
  assert.equal(GRAPH_MAX_NODES_DEFAULT, 200);
  assert.equal(GRAPH_MAX_NODES_MIN, 1);
  assert.equal(GRAPH_MAX_NODES_MAX, 5000);
  assert.equal(normalizeGraphMaxNodes(undefined), 200);
  assert.equal(normalizeGraphMaxNodes(null), 200);
  assert.equal(normalizeGraphMaxNodes("not-a-number"), 200);
  assert.equal(normalizeGraphMaxNodes(Infinity), 200);
  assert.equal(normalizeGraphMaxNodes(0), 1);
  assert.equal(normalizeGraphMaxNodes(-8), 1);
  assert.equal(normalizeGraphMaxNodes(1), 1);
  assert.equal(normalizeGraphMaxNodes(200.9), 200);
  assert.equal(normalizeGraphMaxNodes(5000), 5000);
  assert.equal(normalizeGraphMaxNodes(5001), 5000);
  assert.equal(normalizeGraphMaxNodes("2001"), 2001);
  assert.equal(isValidGraphMaxNodes(1), true);
  assert.equal(isValidGraphMaxNodes(200), true);
  assert.equal(isValidGraphMaxNodes(5000), true);
  assert.equal(isValidGraphMaxNodes(0), false);
  assert.equal(isValidGraphMaxNodes(5001), false);
  assert.equal(isValidGraphMaxNodes(1.5), false);
  assert.equal(isValidGraphMaxNodes("200"), false);
  assert.equal(isValidGraphMaxNodes(undefined), false);
});

test("configured node limit changes the drawn set without changing the fixed free-chain coordinates", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  const view = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: null });
  const coords = getCoords(view);
  assert.equal(coords.length, view.nodes.length * 3);
  assert.equal(getCoords(view), coords, "only the free-chain coordinates are cached per view");
  assert.ok(coords.every(Number.isFinite), "free-chain coordinates remain finite");
  for (const cap of [1, 5, 200, 5000]) {
    const points = projectVisiblePoints(view, coords, {
      width: 1280, height: 800, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1, cam: homeCamera(view, coords),
    }, cap);
    assert.ok(points.length <= Math.min(cap, view.totalNodes), `cap ${cap} drew ${points.length}`);
  }
});

test("explicit selection survives limit 1 even when another note is the current-note focus", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  const focusedView = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: "knowledge-web" });
  const coords = getCoords(focusedView);
  const options = {
    width: 1280, height: 800, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1,
    cam: homeCamera(focusedView, coords),
  };
  const auto = projectVisiblePoints(focusedView, coords, options, 1);
  assert.equal(auto.length, 1);
  assert.equal(auto[0].node.id, "knowledge-web", "without an explicit target the current-note focus is kept");
  const selected = projectVisiblePoints(focusedView, coords, { ...options, priorityIds: ["trusted"] }, 1);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].node.id, "trusted", "an explicitly selected node outranks the current-note focus");
  const ordered = projectVisiblePoints(focusedView, coords, { ...options, priorityIds: ["trusted", "ai-first"] }, 1);
  assert.equal(ordered.length, 1);
  assert.equal(ordered[0].node.id, "trusted", "priority ids are honored in the caller's selected > keyboard > hover order");
  const currentWithExplicit = projectVisiblePoints(focusedView, coords, { ...options, priorityIds: ["knowledge-web", "trusted"] }, 1);
  assert.equal(currentWithExplicit.length, 1);
  assert.equal(currentWithExplicit[0].node.id, "knowledge-web");
});

test("sparse free-chain solver produces a bounded centroid-zero cloud", () => {
  const nodes = Array.from({ length: 30 }, (_, index) => ({
    id: `s-${String(index).padStart(2, "0")}`, title: `节点 ${index}`, tags: [index < 15 ? "甲组" : "乙组"], degree: index === 0 || index === 29 ? 1 : 2,
    isolated: false, isFocus: false, isHot: false, broken: false, archived: false, kind: "knowledge", group: index < 15 ? "甲组" : "乙组", openable: true,
  }));
  const edgeA = new Int32Array(29);
  const edgeB = new Int32Array(29);
  for (let index = 0; index < 29; index += 1) {
    edgeA[index] = index;
    edgeB[index] = index + 1;
  }
  const coords = freeChainCoords(nodes, edgeA, edgeB);
  assert.equal(coords.length, 90);
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let index = 0; index < 30; index += 1) {
    assert.ok(Number.isFinite(coords[index * 3]) && Number.isFinite(coords[index * 3 + 1]) && Number.isFinite(coords[index * 3 + 2]));
    cx += coords[index * 3] / 30;
    cy += coords[index * 3 + 1] / 30;
    cz += coords[index * 3 + 2] / 30;
  }
  assert.ok(Math.hypot(cx, cy, cz) < 0.08, "centroid is moved to the origin");
  let maxRadius = 0;
  for (let index = 0; index < 30; index += 1) {
    maxRadius = Math.max(maxRadius, Math.hypot(coords[index * 3], coords[index * 3 + 1], coords[index * 3 + 2]));
  }
  assert.ok(Math.abs(maxRadius - 1.12) < 0.12, "cloud radius normalised to ~1.12");
  const tinyView = {
    nodes, indexById: new Map(nodes.map((node, index) => [node.id, index])), edgeA, edgeB, edgeCount: 29,
    keyboardOrder: nodes.map((node) => node.id), hottestIndex: 0, totalNodes: 30, hiddenIsolated: 0, hiddenBroken: 0,
    brokenCount: 0, freeCoords: null,
  };
  const scaled = getCoords(tinyView);
  assert.equal(scaled.length, 90);
  assert.equal(getCoords(tinyView), scaled);
  assert.ok(Math.abs(scaled[0]) <= 1.12 * GRAPH_SMALL_WORLD_SCALE + 1e-3);
  assert.deepEqual(homeCamera(tinyView, scaled), { x: 0, y: 0, z: 0 });
  assert.equal(freeChainCoords([], new Int32Array(0), new Int32Array(0)).length, 0);
  assert.deepEqual([...freeChainCoords([nodes[0]], new Int32Array(0), new Int32Array(0))], [0, 0, 0]);
});

test("ray picking prefers the nearest real node inside radius + 6px", () => {
  const dataset = buildGraphDataset(sampleNotes(), archivedWeekly());
  const view = buildGraphViewData(dataset, { showIsolated: true, showBroken: true, focusId: null });
  const coords = getCoords(view);
  const points = projectVisiblePoints(view, coords, {
    width: 1280, height: 800, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1, cam: homeCamera(view, coords),
  });
  assert.ok(points.length > 0);
  const target = points[0];
  assert.equal(pickGraphNode(points, target.x, target.y)?.node.id, target.node.id);
  assert.equal(pickGraphNode(points, target.x + target.radius + 5.5, target.y)?.node.id, target.node.id);
  assert.equal(pickGraphNode(points, target.x + target.radius + 6.2, target.y), null);
  assert.equal(pickGraphNode(points, 99999, 99999), null);
  const a = { index: 0, node: view.nodes[0], x: 10, y: 10, radius: 2, depth: 0, s: 1, perspective: 1 };
  const b = { ...a, index: 1, node: view.nodes[1], x: 14, y: 10 };
  assert.equal(pickGraphNode([a, b], 13.5, 10)?.index, 1);
  assert.equal(pickGraphNode([a, b], 10.5, 10)?.index, 0);
  assert.equal(pickGraphNode([a, b], 17, 10)?.index, 1, "b reaches within radius+6, a does not");
  assert.equal(pickGraphNode([], 0, 0), null);
});

test("camera math: zoom 0.6–3.0, zoom steps, pitch clamp, pan bounds", () => {
  assert.equal(GRAPH_ZOOM_MIN, 0.6);
  assert.equal(GRAPH_ZOOM_MAX, 3.0);
  assert.equal(GRAPH_ZOOM_STEP, 1.25);
  assert.equal(clampZoom(0.1), 0.6);
  assert.equal(clampZoom(5), 3);
  assert.equal(clampZoom(Number.NaN), 0.6);
  assert.equal(clampZoom(1.234), 1.234);
  let zoomOut = 1;
  const sequence = [];
  for (let step = 0; step < 4; step += 1) {
    zoomOut = clampZoom(zoomOut / GRAPH_ZOOM_STEP);
    sequence.push(Number(zoomOut.toFixed(2)));
  }
  assert.deepEqual(sequence, [0.8, 0.64, 0.6, 0.6]);
  let zoomIn = 1;
  for (let step = 0; step < 6; step += 1) zoomIn = clampZoom(zoomIn * GRAPH_ZOOM_STEP);
  assert.equal(zoomIn, 3);
  assert.equal(clampPitch(2), 1.256637);
  assert.equal(clampPitch(-2), -1.256637);
  assert.equal(clampPitch(0.3), 0.3);
  const cam = { x: 0, y: 0, z: 0 };
  const options = { width: 1280, height: 800, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1 };
  panCamera(cam, -200, 0, options);
  assert.ok(cam.x > 0 || cam.z > 0, "dragging left moves the camera toward the right in world space");
  assert.ok(Math.abs(cam.y) < 1e-9, "pure horizontal pan does not change y");
  panCamera(cam, 1e6, 1e6, options);
  assert.equal(cam.x, -260);
  assert.equal(cam.y, -260);
  assert.equal(cam.z, 2180);
  panCamera(cam, -1e6, -1e6, options);
  assert.equal(cam.x, 2820);
  assert.equal(cam.y, 2820);
  assert.equal(cam.z, -260);
  panCamera(cam, 1e6, 1e6, options);
  assert.deepEqual(cam, { x: -260, y: -260, z: 2180 });
  for (const [dx, dy] of [[1e7, 0], [0, 1e7], [-1e7, 0], [0, -1e7], [3e6, -2e6]]) {
    panCamera(cam, dx, dy, options);
    assert.ok(cam.x >= -260 && cam.x <= 2820);
    assert.ok(cam.y >= -260 && cam.y <= 2820);
    assert.ok(cam.z >= -260 && cam.z <= 2180);
  }
  const noop = { x: 1, y: 2, z: 3 };
  panCamera(noop, 10, 10, { ...options, width: 0, height: 0 });
  assert.deepEqual(noop, { x: 1, y: 2, z: 3 }, "too-small zoom factor does not pan");
});

test("无界漫游 panning is unbounded while 经典星团 stays clamped to the original range", () => {
  const options = { width: 1280, height: 800, yaw: GRAPH_INITIAL_YAW, pitch: GRAPH_INITIAL_PITCH, zoom: 1 };
  const classic = { x: 0, y: 0, z: 0 };
  panCamera(classic, 1e6, 1e6, options);
  assert.deepEqual(classic, { x: -260, y: -260, z: 2180 });
  const wander = { x: 0, y: 0, z: 0 };
  panCamera(wander, 1e6, 1e6, { ...options, mode: GRAPH_MODE_WANDER });
  assert.ok(wander.x < -260 && wander.y < -260 && wander.z > 2180);
  assert.ok(Number.isFinite(wander.x) && Number.isFinite(wander.y) && Number.isFinite(wander.z));
});

test("81 camera-relative dust motes stay inside their documented ranges and are not graph nodes", () => {
  assert.equal(GRAPH_DUST_COUNT, 81);
  assert.equal(GRAPH_DUST.length, 81);
  const first = GRAPH_DUST[0];
  for (const mote of GRAPH_DUST) {
    assert.ok(mote.x >= -2.35 && mote.x <= 2.35);
    assert.ok(mote.y >= -1.7 && mote.y <= 1.7);
    assert.ok(mote.z >= -1.6 && mote.z <= 1.6);
    assert.ok(mote.size >= 0.5 && mote.size <= 1.5);
    assert.ok(mote.alpha >= 0.1 && mote.alpha <= 0.32);
    assert.ok(mote.phase >= 0 && mote.phase <= Math.PI * 2);
    assert.ok(mote.speed >= 0.38 && mote.speed <= 0.68);
    assert.ok(mote.drift >= 2 && mote.drift <= 5.6);
    assert.ok(mote.breath >= 1.1 && mote.breath <= 2.0);
  }
  assert.deepEqual(createDust(), GRAPH_DUST, "fixed seed 0x9e3779b9");
  assert.deepEqual(createDust(0x9e3779b9, 3), GRAPH_DUST.slice(0, 3));
  assert.notEqual(createDust(123, 1)[0].x, first.x);
  const view = buildGraphViewData(buildGraphDataset(sampleNotes()), { showIsolated: true, showBroken: true, focusId: null });
  for (const mote of GRAPH_DUST) assert.equal(view.indexById.has(`dust-${mote.x}`), false);
});

test("palette helpers stay opaque and theme-aware", () => {
  assert.deepEqual(parseCssColor("#61666b", [0, 0, 0]), [97, 102, 107]);
  assert.deepEqual(parseCssColor("#fff", [0, 0, 0]), [255, 255, 255]);
  assert.deepEqual(parseCssColor("rgb(27, 28, 31)", [0, 0, 0]), [27, 28, 31]);
  assert.deepEqual(parseCssColor("rgba(65, 118, 230, 0.5)", [0, 0, 0]), [65, 118, 230]);
  assert.deepEqual(parseCssColor("not-a-colour", [1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(mixRgb([255, 255, 255], [15, 17, 21], 0), [255, 255, 255]);
  assert.deepEqual(mixRgb([255, 255, 255], [15, 17, 21], 1), [15, 17, 21]);
  assert.deepEqual(mixRgb([255, 255, 255], [15, 17, 21], 2), [15, 17, 21]);
  assert.deepEqual(mixRgb([255, 255, 255], [15, 17, 21], 0.5), [135, 136, 138]);
  const light = buildGraphPalette("light", { background: "#FEFFFF", textSoft: "#17181A", fontUi: "system-ui, sans-serif", text2xs: "11px" });
  assert.equal(light.light, true);
  assert.deepEqual(light.background, [254, 255, 255]);
  assert.deepEqual(light.ink, [23, 24, 26]);
  assert.deepEqual(light.text, [23, 24, 26]);
  assert.deepEqual(light.edge, [23, 24, 26]);
  assert.deepEqual(light.dotIdle, [23, 24, 26]);
  assert.deepEqual(light.dotActive, [23, 24, 26]);
  assert.deepEqual(light.dotIsolated, [23, 24, 26]);
  assert.deepEqual(light.labelSoft, [23, 24, 26]);
  assert.deepEqual(light.glow, [65, 118, 230]);
  assert.equal(light.labelSize, 11);
  assert.deepEqual(light.ringSelected, mixRgb([254, 255, 255], [23, 24, 26], 0.66));
  const lightDefaults = buildGraphPalette("light", {});
  assert.deepEqual(lightDefaults.background, [254, 255, 255]);
  assert.deepEqual(lightDefaults.labelSoft, [23, 24, 26]);
  assert.deepEqual(lightDefaults.dotIdle, [23, 24, 26]);
  const dark = buildGraphPalette("dark", {});
  assert.equal(dark.light, false);
  assert.deepEqual(dark.background, [23, 24, 26]);
  assert.deepEqual(dark.ink, [254, 255, 255]);
  assert.deepEqual(dark.text, [254, 255, 255]);
  assert.deepEqual(dark.edge, [254, 255, 255]);
  assert.deepEqual(dark.dotIdle, [254, 255, 255]);
  assert.deepEqual(dark.dotActive, [254, 255, 255]);
  assert.deepEqual(dark.dotIsolated, [254, 255, 255]);
  assert.deepEqual(dark.glow, [122, 170, 255]);
  assert.deepEqual(dark.labelSoft, [254, 255, 255]);
  assert.deepEqual(dark.ringSelected, mixRgb([23, 24, 26], [254, 255, 255], 0.66));
  const darkTokens = buildGraphPalette("dark", { background: "#17181A", textSoft: "#FEFFFF" });
  assert.deepEqual(darkTokens.background, [23, 24, 26]);
  assert.deepEqual(darkTokens.labelSoft, [254, 255, 255]);
});

test("archived graph notes are explicitly labelled and summarized, active notes are unchanged", () => {
  assert.equal(graphNodeLabel("每周回顾", true), "已归档 · 每周回顾");
  assert.equal(graphNodeLabel("把知识写进一张网", false), "把知识写进一张网");
  assert.equal(graphNodeDisplayName("每周回顾", true), "每周回顾（已归档）");
  assert.equal(graphNodeDisplayName("把知识写进一张网", false), "把知识写进一张网");
  assert.equal(graphArchivedSummary(2), "含 2 篇已归档（空心圆）");
  assert.equal(graphArchivedSummary(0), "");
});
