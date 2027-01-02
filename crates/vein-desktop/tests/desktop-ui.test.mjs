// Browser interaction regression tests for the desktop link editor and controls.
//
// Build first (`pnpm build`), then run `pnpm test:ui`. The suite serves the
// production `dist/` bundle from a loopback-only HTTP server and drives a
// local headless Chrome through the raw DevTools protocol, so it needs no DOM
// test runner dependency. Chrome is resolved from CHROME_PATH or the usual
// platform install locations; CI's Ubuntu runner provides Google Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(packageRoot, "dist");
const LINK_TEXT = "可信，才值得被检索";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
let baseUrl = "";
let chrome;
let ws;
let profileDir = "";
let send;
let evaluate;
let visit = 0;
let runtimeErrors = [];

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

async function freeDebugPort() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitFor(expression, { timeout = 5000, interval = 25, label = expression } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function gotoFresh() {
  visit += 1;
  const query = `?ui-test=${visit}`;
  runtimeErrors = [];
  await send("Page.navigate", { url: baseUrl + query });
  await waitFor(
    `location.search === ${JSON.stringify(query)} && document.readyState === "complete" && Boolean(document.querySelector('.mode-btn[data-mode="edit"]'))`,
    { timeout: 15000, label: "application mount" },
  );
  await evaluate(
    `document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))`,
  );
  await sleep(280);
  // Inline entities carry real, non-editable icon nodes before their labels in
  // edit mode. Test gestures target the first visible text node, not child 0.
  await evaluate(`window.__veinTextNode = (root) => {
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if ((node.nodeValue || "").replace(/[\\u200b]/g, "").length > 0) return node;
      node = walker.nextNode();
    }
    return null;
  }`);
}

async function enterEdit() {
  await evaluate(`(() => {
    const paper = document.querySelector(".paper");
    if (paper?.getAttribute("data-mode") !== "edit") document.querySelector('.mode-btn[data-mode="edit"]').click();
  })()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "edit"`, { label: "edit mode" });
  await sleep(320);
}

async function rect(selector) {
  const value = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
  })()`);
  assert.ok(value, `missing element ${selector}`);
  return value;
}

async function movePointer(x, y, steps = 1) {
  const start = steps > 1 ? await evaluate("({ x: window.__uiPointerX ?? 0, y: window.__uiPointerY ?? 0 })") : { x, y };
  for (let step = 1; step <= steps; step += 1) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: start.x + ((x - start.x) * step) / steps,
      y: start.y + ((y - start.y) * step) / steps,
    });
    await evaluate(`window.__uiPointerX = ${start.x + ((x - start.x) * step) / steps}; window.__uiPointerY = ${start.y + ((y - start.y) * step) / steps}`);
    await sleep(steps > 1 ? 25 : 0);
  }
  await evaluate(`window.__uiPointerX = ${x}; window.__uiPointerY = ${y}`);
}

async function clickPoint(x, y) {
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await sleep(80);
}

async function setInput(selector, value) {
  await evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error(${JSON.stringify(`missing input ${selector}`)});
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(20);
}

async function setTextarea(selector, value) {
  await evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error(${JSON.stringify(`missing textarea ${selector}`)});
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(20);
}

async function selectLeadPrefix(length = 4) {
  return evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    if (!editor) throw new Error("missing lead paragraph");
    editor.focus();
    let text = null;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if ((node.nodeValue || "").replace(/[\\u200b]/g, "").length > 0) {
        text = node;
        break;
      }
      node = walker.nextNode();
    }
    if (!text) throw new Error("missing lead text");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(${length}, text.nodeValue.length));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return range.toString();
  })()`);
}

async function placeCaret(selector, position = "end") {
  await evaluate(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    if (!host) throw new Error("missing caret host");
    host.focus();
    const text = window.__veinTextNode(host);
    const range = document.createRange();
    if (!text) {
      range.selectNodeContents(host);
      range.collapse(${JSON.stringify(position)} === "start");
    } else if (${JSON.stringify(position)} === "start") {
      range.setStart(text, 0);
      range.collapse(true);
    } else {
      range.setStart(text, text.nodeValue.length);
      range.collapse(true);
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await sleep(180);
}

async function keydown(selector, key, options = {}) {
  await evaluate(`(() => {
    const element = ${selector === null ? "document.activeElement" : `document.querySelector(${JSON.stringify(selector)})`};
    if (!element) throw new Error(${JSON.stringify(`missing key target ${selector ?? "(activeElement)"}`)});
    element.dispatchEvent(new KeyboardEvent("keydown", Object.assign({ key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }, ${JSON.stringify(options)})));
  })()`);
}

async function pressNativeKey(key, code, virtualKeyCode) {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
    });
  }
  await sleep(160);
}

/**
 * Measure where Chromium actually paints the blinking caret bar (in page CSS px).
 * Programmatic Range rects and Selection anchors can claim an outside position
 * while the caret bar is painted inside an adjacent inline capsule; diffing
 * consecutive screenshots finds the oscillating caret bar pixels directly.
 */
async function measurePaintedCaretX(clip) {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", { type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
  }
  const frames = [];
  for (let index = 0; index < 5; index += 1) {
    const shot = await send("Page.captureScreenshot", {
      format: "png",
      clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 2 },
    });
    frames.push(shot.data);
    await sleep(200);
  }
  const width = Math.round(clip.width * 2);
  const height = Math.round(clip.height * 2);
  return evaluate(`(async () => {
    const frames = ${JSON.stringify(frames)};
    const layers = [];
    for (const b64 of frames) {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = ${width};
      canvas.height = ${height};
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, ${width}, ${height});
      layers.push(ctx.getImageData(0, 0, ${width}, ${height}).data);
    }
    const scores = new Array(${width}).fill(0);
    for (let row = 0; row < ${height}; row += 1) {
      for (let col = 0; col < ${width}; col += 1) {
        const at = (row * ${width} + col) * 4;
        let min = 255;
        let max = 0;
        for (const layer of layers) {
          const value = layer[at];
          if (value < min) min = value;
          if (value > max) max = value;
        }
        if (max - min > 60) scores[col] += 1;
      }
    }
    const active = [];
    for (let col = 0; col < ${width}; col += 1) if (scores[col] >= 3) active.push(col);
    if (!active.length) return null;
    // Group oscillating columns into contiguous clusters (gap > 12 canvas px
    // starts a new cluster) so unrelated animations elsewhere in the clip can
    // never be averaged with the caret bar into a fake position.
    const clusters = [];
    let current = [active[0]];
    for (let index = 1; index < active.length; index += 1) {
      if (active[index] - active[index - 1] > 12) {
        clusters.push(current);
        current = [active[index]];
      } else {
        current.push(active[index]);
      }
    }
    clusters.push(current);
    const ranked = clusters
      .map((cols) => {
        const score = cols.reduce((sum, col) => sum + scores[col], 0);
        return { cols, score };
      })
      .filter((cluster) => cluster.score >= 20)
      .sort((a, b) => b.score - a.score);
    if (!ranked.length) return null;
    const best = ranked[0];
    const second = ranked[1];
    return {
      x: ${clip.x} + best.cols.reduce((sum, col) => sum + col, 0) / best.cols.length / 2,
      width: (best.cols[best.cols.length - 1] - best.cols[0]) / 2,
      ambiguous: Boolean(second && second.score > best.score * 0.25),
    };
  })()`);
}

async function openFormFromHover() {
  const link = await rect("#blocks a.wikilink");
  await movePointer(link.cx, link.cy);
  await waitFor(`Boolean(document.getElementById("linkHoverBar"))`, { label: "link hover toolbar" });
  const editButton = await rect("#linkHoverEdit");
  await movePointer(editButton.cx, editButton.cy, 3);
  await clickPoint(editButton.cx, editButton.cy);
  await waitFor(`Boolean(document.getElementById("editLinkPopover"))`, { label: "link edit form" });
  await sleep(80);
}

async function assertNoRuntimeErrors() {
  assert.deepEqual(runtimeErrors, [], `unexpected browser errors: ${runtimeErrors.join(" | ")}`);
}

before(async () => {
  assert.ok(
    existsSync(path.join(distDir, "index.html")),
    "dist/index.html is missing; run `pnpm build` before `pnpm test:ui`",
  );
  server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
      const file = path.resolve(distDir, `.${pathname === "/" ? "/index.html" : pathname}`);
      if (file !== distDir && !file.startsWith(`${distDir}${path.sep}`)) {
        response.writeHead(403);
        response.end("forbidden");
        return;
      }
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/`;

  const executable = findChrome();
  assert.ok(executable, "Google Chrome was not found; set CHROME_PATH to a local Chrome/Chromium executable");
  profileDir = await mkdtemp(path.join(os.tmpdir(), "vein-ui-test-"));
  const chromeProfile = path.join(profileDir, "chrome-profile");
  await mkdir(chromeProfile);
  const debugPort = await freeDebugPort();
  chrome = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-dev-shm-usage",
      ...(typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : []),
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${chromeProfile}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );

  let targets = null;
  for (let attempt = 0; attempt < 160; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (response.ok) {
        const list = await response.json();
        if (list.some((target) => target.type === "page")) {
          targets = list;
          break;
        }
      }
    } catch {
      // Chrome is still starting.
    }
    await sleep(150);
  }
  assert.ok(targets, "headless Chrome did not expose a DevTools page target");
  const page = targets.find((target) => target.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") {
      runtimeErrors.push(message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text ?? "exception");
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
      runtimeErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
    }
    if (!message.id) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message || JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  });
  send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      sequence += 1;
      pending.set(sequence, { resolve, reject });
      ws.send(JSON.stringify({ id: sequence, method, params }));
    });
  evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(`Browser JS failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
});

after(async () => {
  if (send) {
    try {
      await Promise.race([send("Browser.close"), sleep(1000)]);
    } catch {
      // Chrome may already have closed the socket.
    }
  }
  try {
    ws?.close();
  } catch {
    // Already closed.
  }
  try {
    if (chrome && chrome.exitCode === null) chrome.kill("SIGKILL");
  } catch {
    // Already exited.
  }
  await sleep(400);
  if (server) {
    server.closeAllConnections?.();
    await Promise.race([
      new Promise((resolve) => server.close(resolve)),
      sleep(1000),
    ]);
  }
  if (profileDir) {
    try {
      await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
    } catch {
      // Chrome can briefly hold its profile on Windows; the OS temp cleaner handles a straggler.
    }
  }
});

test("hover toolbar follows the pointer into the toolbar, copies Markdown and hides after leaving", async () => {
  await gotoFresh();
  await enterEdit();
  await evaluate(`Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__uiCopied = text; } },
    configurable: true,
  })`);
  const link = await rect("#blocks a.wikilink");
  await movePointer(link.cx, link.cy, 3);
  await waitFor(`Boolean(document.getElementById("linkHoverBar"))`, { label: "toolbar after hover" });
  const copy = await rect("#linkHoverCopy");
  await movePointer(copy.cx, copy.cy, 5);
  await sleep(240);
  assert.equal(await evaluate(`Boolean(document.getElementById("linkHoverBar"))`), true, "toolbar stays while pointer is inside");
  await clickPoint(copy.cx, copy.cy);
  await waitFor(`window.__uiCopied === "[[可信，才值得被检索]]"`, { label: "copied markdown" });
  assert.match(await evaluate(`document.getElementById("toast")?.textContent?.trim() ?? ""`), /复制链接/);
  await movePointer(40, 700, 3);
  await sleep(280);
  assert.equal(await evaluate(`Boolean(document.getElementById("linkHoverBar"))`), false, "toolbar hides after leaving");
  await assertNoRuntimeErrors();
});

test("a native click places the caret inside link text and typing preserves the target through undo/redo", async () => {
  await gotoFresh();
  await enterEdit();
  const link = await rect("#blocks a.wikilink");
  await movePointer(link.cx, link.cy, 2);
  await clickPoint(link.cx, link.cy);
  await sleep(120);
  const clickState = await evaluate(`(() => {
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    return {
      activeTab: document.querySelector(".doc-tab.is-active")?.textContent?.trim(),
      activeClass: document.activeElement?.className,
      collapsed: selection?.isCollapsed,
      insideLink: Boolean(element?.closest("a.wikilink")),
      href: document.querySelector("#blocks a.wikilink")?.getAttribute("href"),
      barShown: Boolean(document.getElementById("linkHoverBar")),
    };
  })()`);
  assert.equal(clickState.activeTab, "全功能展示 · 编辑与阅读对照");
  assert.equal(clickState.activeClass, "block-p");
  assert.equal(clickState.collapsed, true);
  assert.equal(clickState.insideLink, true);
  assert.equal(clickState.href, null);
  assert.equal(clickState.barShown, true);

  await send("Input.insertText", { text: "测" });
  await sleep(220);
  const typed = await evaluate(`(() => { const link = document.querySelector("#blocks a.wikilink"); return { text: link.textContent, target: link.dataset.link }; })()`);
  assert.equal(typed.target, LINK_TEXT);
  assert.equal(typed.text.length, LINK_TEXT.length + 1);
  assert.match(typed.text, /测/);

  await keydown(null, "z", { code: "KeyZ", ctrlKey: true });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.textContent === ${JSON.stringify(LINK_TEXT)}`, { label: "undo inline link text" });
  await keydown(null, "Z", { code: "KeyZ", ctrlKey: true, shiftKey: true });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.textContent !== ${JSON.stringify(LINK_TEXT)}`, { label: "redo inline link text" });
  assert.equal(await evaluate(`document.querySelector("#blocks a.wikilink")?.dataset.link`), LINK_TEXT);
  await assertNoRuntimeErrors();
});

test("link form ignores Enter while loading, commits the highlighted candidate on confirm, and undoes/redoes", async () => {
  await gotoFresh();
  await enterEdit();
  await openFormFromHover();
  await setInput("#editLinkTargetInput", "项目");
  await sleep(25);
  assert.equal(await evaluate(`document.getElementById("editLinkSave").disabled`), true);
  assert.match(await evaluate(`document.getElementById("editLinkSuggestions")?.textContent ?? ""`), /正在搜索笔记/);
  await keydown("#editLinkTargetInput", "Enter");
  await sleep(50);
  assert.equal(await evaluate(`Boolean(document.getElementById("editLinkPopover"))`), true, "early Enter must not submit");
  assert.equal(await evaluate(`document.getElementById("editLinkTargetInput")?.value`), "项目");
  await waitFor(`document.querySelectorAll("#editLinkSuggestions .remote-search-option").length === 2`, { label: "link search results" });
  assert.equal(await evaluate(`document.getElementById("editLinkSave").disabled`), false);
  assert.equal(
    await evaluate(`document.querySelectorAll('#editLinkSuggestions .remote-search-option[aria-selected="true"]').length`),
    0,
    "edit-link results are not preselected either",
  );
  assert.equal(await evaluate(`document.getElementById("editLinkTargetInput")?.getAttribute("aria-activedescendant")`), null);
  await keydown("#editLinkTargetInput", "ArrowDown");
  await waitFor(`document.getElementById("editLinkTargetInput")?.getAttribute("aria-activedescendant") === "editLinkOption-0"`, { label: "first highlighted candidate" });
  await keydown("#editLinkTargetInput", "ArrowDown");
  await waitFor(`document.getElementById("editLinkTargetInput")?.getAttribute("aria-activedescendant") === "editLinkOption-1"`, { label: "second highlighted candidate" });
  await evaluate(`document.getElementById("editLinkSave").click()`);
  await waitFor(`!document.getElementById("editLinkPopover")`, { label: "form closes after confirm" });
  const saved = await evaluate(`(() => { const link = document.querySelector("#blocks a.wikilink"); return { text: link.textContent, target: link.dataset.link }; })()`);
  assert.deepEqual(saved, { text: "桌面端改版", target: "桌面端改版" });

  await keydown(null, "z", { code: "KeyZ", ctrlKey: true });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.dataset.link === ${JSON.stringify(LINK_TEXT)}`, { label: "undo form save" });
  await keydown(null, "Z", { code: "KeyZ", ctrlKey: true, shiftKey: true });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.dataset.link === "桌面端改版"`, { label: "redo form save" });
  await assertNoRuntimeErrors();
});

test("empty label validation, Esc layers and form-area pointer dismissal keep the form usable", async () => {
  await gotoFresh();
  await enterEdit();
  await openFormFromHover();
  await setInput("#editLinkLabelInput", "   ");
  await evaluate(`document.getElementById("editLinkSave").click()`);
  await waitFor(`!document.getElementById("editLinkError")?.hidden`, { label: "empty label error" });
  assert.equal(await evaluate(`document.getElementById("editLinkError")?.textContent?.trim()`), "显示文字不能为空");
  assert.equal(await evaluate(`document.activeElement?.id`), "editLinkLabelInput");
  assert.equal(await evaluate(`document.getElementById("editLinkLabelInput")?.getAttribute("aria-invalid")`), "true");

  await setInput("#editLinkLabelInput", LINK_TEXT);
  await setInput("#editLinkTargetInput", "项目");
  await waitFor(`document.querySelectorAll("#editLinkSuggestions .remote-search-option").length === 2`, { label: "search results for Esc check" });
  await evaluate(`document.getElementById("editLinkTargetInput").focus()`);
  await keydown("#editLinkTargetInput", "Escape");
  await waitFor(`!document.getElementById("editLinkSuggestions")`, { label: "first Esc dismisses suggestions" });
  assert.equal(await evaluate(`Boolean(document.getElementById("editLinkPopover"))`), true);
  assert.equal(await evaluate(`document.activeElement?.id`), "editLinkTargetInput");

  await setInput("#editLinkTargetInput", "项目复盘");
  await waitFor(`Boolean(document.getElementById("editLinkSuggestions"))`, { label: "search reopens" });
  await evaluate(`document.getElementById("editLinkLabelInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1 }))`);
  await waitFor(`!document.getElementById("editLinkSuggestions")`, { label: "clicking form area closes suggestions" });
  assert.equal(await evaluate(`Boolean(document.getElementById("editLinkPopover"))`), true);
  await keydown("#editLinkLabelInput", "Escape");
  await waitFor(`!document.getElementById("editLinkPopover")`, { label: "second Esc closes form" });
  assert.equal(await evaluate(`document.activeElement?.className`), "block-p");
  assert.equal(await evaluate(`document.querySelector("#blocks a.wikilink")?.textContent`), LINK_TEXT);
  await assertNoRuntimeErrors();
});

test("dismissing a no-match list exposes and saves a manual legacy target, while outside click cancels", async () => {
  await gotoFresh();
  await enterEdit();
  await openFormFromHover();
  await setInput("#editLinkTargetInput", "不存在的笔记");
  await waitFor(`/没有匹配的笔记/.test(document.getElementById("editLinkSuggestions")?.textContent ?? "")`, { label: "no-match status" });
  const save = await rect("#editLinkSave");
  assert.equal(
    await evaluate(`Boolean(document.elementFromPoint(${save.cx}, ${save.cy})?.closest("#editLinkSave"))`),
    false,
    "the candidate popup covers the action while open",
  );
  await evaluate(`document.getElementById("editLinkLabelInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1 }))`);
  await waitFor(`!document.getElementById("editLinkSuggestions")`, { label: "no-match list dismissed" });
  assert.equal(await evaluate(`Boolean(document.getElementById("editLinkPopover"))`), true);
  assert.equal(
    await evaluate(`Boolean(document.elementFromPoint(${save.cx}, ${save.cy})?.closest("#editLinkSave"))`),
    true,
  );
  await movePointer(save.cx, save.cy, 2);
  await clickPoint(save.cx, save.cy);
  await waitFor(`!document.getElementById("editLinkPopover")`, { label: "form closes after manual save" });
  assert.equal(await evaluate(`document.querySelector("#blocks a.wikilink")?.dataset.link`), "不存在的笔记");

  await gotoFresh();
  await enterEdit();
  await openFormFromHover();
  await setInput("#editLinkLabelInput", "未保存的文本");
  await evaluate(`document.querySelector(".doc-title").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1 }))`);
  await waitFor(`!document.getElementById("editLinkPopover")`, { label: "outside click closes form" });
  assert.equal(await evaluate(`document.querySelector("#blocks a.wikilink")?.textContent`), LINK_TEXT);
  await assertNoRuntimeErrors();
});

test("insert-link rejects a selection inside an existing link without nesting or rewriting it", async () => {
  await gotoFresh();
  await enterEdit();
  const original = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const editor = link?.closest("[contenteditable='true']");
    const text = window.__veinTextNode(link);
    if (!link || !editor || !text) throw new Error("missing existing link fixture");
    editor.focus();
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 2);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return {
      selected: range.toString(),
      linkCount: document.querySelectorAll("#blocks a.wikilink").length,
      linkText: link.textContent,
      linkTarget: link.dataset.link ?? "",
      ledeText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    };
  })()`);
  assert.equal(original.selected, "可信");
  assert.ok(original.linkTarget, "existing link fixture has a stored target");
  await waitFor(`document.getElementById("insertLinkBtn")?.disabled === false`, { label: "insert-link enabled for a selection inside a link" });
  const insertButton = await rect("#insertLinkBtn");
  await movePointer(insertButton.cx, insertButton.cy, 2);
  await clickPoint(insertButton.cx, insertButton.cy);
  await waitFor(`Boolean(document.getElementById("insertLinkPopover")) && !document.getElementById("insertLinkPopover").hidden`, {
    label: "insert-link form for a selection inside a link",
  });
  await sleep(100);
  assert.equal(await evaluate(`document.getElementById("insertLinkLabelInput")?.value`), "可信");
  assert.equal(await evaluate(`document.getElementById("insertLinkInput")?.value`), "");

  // Change both fields, choose a real note target, then confirm. The selection
  // is still inside the existing link, so the note must remain untouched and
  // the form must show the rejection instead of silently flattening nested A.
  await setInput("#insertLinkLabelInput", "新标签");
  await setInput("#insertLinkInput", "可信");
  await waitFor(
    `document.querySelectorAll("#insertLinkSuggestions .remote-search-option").length > 0 && document.getElementById("insertLinkConfirm")?.disabled === false`,
    { label: "insert-link results for existing-link rejection" },
  );
  await keydown("#insertLinkInput", "ArrowDown");
  await keydown("#insertLinkInput", "Enter");
  await waitFor(`!document.getElementById("insertLinkSuggestions")`, { label: "chosen target closed insert suggestions" });
  const confirm = await rect("#insertLinkConfirm");
  await movePointer(confirm.cx, confirm.cy, 2);
  await clickPoint(confirm.cx, confirm.cy);
  await waitFor(
    `document.getElementById("insertLinkError")?.hidden === false && document.getElementById("insertLinkError")?.textContent?.includes("选区已经在链接内")`,
    { label: "inline rejection for selection inside a link" },
  );
  const rejected = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const error = document.getElementById("insertLinkError");
    const popover = document.getElementById("insertLinkPopover");
    return {
      error: error?.textContent?.trim() ?? "",
      errorHidden: error?.hidden,
      popoverOpen: Boolean(popover) && !popover.hidden,
      targetInvalid: document.getElementById("insertLinkInput")?.getAttribute("aria-invalid"),
      focused: document.activeElement?.id,
      linkCount: document.querySelectorAll("#blocks a.wikilink").length,
      nestedCount: document.querySelectorAll("#blocks a.wikilink a.wikilink").length,
      draftCount: document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length,
      linkText: link?.textContent ?? "",
      linkTarget: link?.dataset.link ?? "",
      ledeText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    };
  })()`);
  assert.equal(rejected.error, "选区已经在链接内；请把光标移到链接外再插入。");
  assert.equal(rejected.errorHidden, false);
  assert.equal(rejected.popoverOpen, true);
  assert.equal(rejected.targetInvalid, "true");
  assert.equal(rejected.focused, "insertLinkInput");
  assert.equal(rejected.linkCount, original.linkCount);
  assert.equal(rejected.nestedCount, 0);
  assert.equal(rejected.draftCount, 0);
  assert.equal(rejected.linkText, original.linkText);
  assert.equal(rejected.linkTarget, original.linkTarget);
  assert.equal(rejected.ledeText, original.ledeText);

  // Cancelling the rejected form restores the original range and keeps the
  // pre-existing link and its target intact.
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "rejected insert-link form cancelled" });
  await sleep(100);
  const cancelled = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return {
      selected: window.getSelection()?.toString() ?? "",
      activeEditable: Boolean(document.activeElement?.closest?.("#blocks [contenteditable='true']")),
      linkCount: document.querySelectorAll("#blocks a.wikilink").length,
      linkText: link?.textContent ?? "",
      linkTarget: link?.dataset.link ?? "",
    };
  })()`);
  assert.equal(cancelled.selected, original.selected);
  assert.equal(cancelled.activeEditable, true);
  assert.equal(cancelled.linkCount, original.linkCount);
  assert.equal(cancelled.linkText, original.linkText);
  assert.equal(cancelled.linkTarget, original.linkTarget);
  await assertNoRuntimeErrors();
});

test("remove preserves the text and undoes/redoes, and a read-mode click opens the target note", async () => {
  await gotoFresh();
  await enterEdit();
  const link = await rect("#blocks a.wikilink");
  await movePointer(link.cx, link.cy, 2);
  await waitFor(`Boolean(document.getElementById("linkHoverBar"))`, { label: "hover toolbar for remove" });
  const remove = await rect("#linkHoverRemove");
  await movePointer(remove.cx, remove.cy, 3);
  await clickPoint(remove.cx, remove.cy);
  await waitFor(`document.querySelectorAll("#blocks a.wikilink").length === 0`, { label: "link removed" });
  assert.match(await evaluate(`document.querySelector("#blocks .block-p")?.textContent ?? ""`), /可信，才值得被检索/);
  assert.match(await evaluate(`document.getElementById("toast")?.textContent?.trim() ?? ""`), /已移除链接，保留文字/);
  await keydown(null, "z", { code: "KeyZ", ctrlKey: true });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.textContent === ${JSON.stringify(LINK_TEXT)}`, { label: "undo link removal" });
  await keydown(null, "Z", { code: "KeyZ", ctrlKey: true, shiftKey: true });
  await waitFor(`document.querySelectorAll("#blocks a.wikilink").length === 0`, { label: "redo link removal" });

  await gotoFresh();
  assert.equal(await evaluate(`document.querySelector(".paper")?.getAttribute("data-mode")`), "read");
  const readLink = await rect("#blocks a.wikilink");
  await movePointer(readLink.cx, readLink.cy, 2);
  await clickPoint(readLink.cx, readLink.cy);
  await waitFor(`document.querySelector(".doc-tab.is-active")?.textContent?.trim() === "可信，才值得被检索"`, { label: "read-mode link opens note" });
  assert.equal(await evaluate(`Boolean(document.getElementById("linkHoverBar"))`), false);
  await assertNoRuntimeErrors();
});

test("desktop control scale defaults to medium and keeps compact modules on small", async () => {
  await gotoFresh();
  await enterEdit();
  const editor = await evaluate(`(() => {
    const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const measure = (el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const icon = el.querySelector(".icon");
      return { h: Math.round(box.height), w: Math.round(box.width), font: parseFloat(style.fontSize), icon: icon ? parseFloat(getComputedStyle(icon).width) : null, radius: style.borderRadius };
    };
    const first = (selector) => measure(document.querySelector(selector));
    const dataSize = (selector) => document.querySelector(selector)?.getAttribute("data-size") ?? null;
    const pageAction = document.querySelector("#newNoteBtn");
    const css = (selector) => getComputedStyle(document.querySelector(selector));
    const probe = document.createElement("button");
    probe.className = "page-action is-primary";
    probe.innerHTML = '<svg class="icon"><use href="/icons.svg#ic-tabler-check-outline"></use></svg><span>probe</span>';
    probe.style.cssText = "position:fixed;left:2px;top:2px;z-index:9999";
    const probes = {};
    document.body.appendChild(probe);
    for (const size of ["small", "medium", "large"]) {
      if (size === "medium") probe.removeAttribute("data-size");
      else probe.dataset.size = size;
      probes[size] = measure(probe);
    }
    probe.remove();
    return {
      pageAction: measure(pageAction),
      toolButton: first(".editor-bar .editor-tool-button.editor-icon-button"),
      toolbar: first(".editor-toolbar"),
      iconButton: first(".editor-actions .icon-btn"),
      modeTrack: first(".mode-switch"),
      modeButton: first(".mode-switch .mode-btn"),
      taskBox: first(".task-box"),
      codeHead: dataSize(".block-code-head"),
      codeTitle: first(".block-code-title-input"),
      codeLang: first(".block-code-lang"),
      codeIconButton: first(".block-code-icon-btn"),
      folderButtons: Array.from(document.querySelectorAll(".folder-action-btn, .folder-new-btn")).filter(visible).slice(0, 2).map((el) => ({ size: el.getAttribute("data-size"), ...measure(el) })),
      probes,
      rootProbes: (() => {
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none";
        host.innerHTML = '<button class="desktop-window-btn">p</button><span class="secret-pop-actions"><button class="page-action">p</button></span><button class="onboarding-button small">p</button><button class="settings-details-toggle">p</button>';
        document.body.appendChild(host);
        const radii = {
          desktopWindow: getComputedStyle(host.querySelector(".desktop-window-btn")).borderRadius,
          secretAction: getComputedStyle(host.querySelector(".secret-pop-actions .page-action")).borderRadius,
          onboardingSmall: getComputedStyle(host.querySelector(".onboarding-button.small")).borderRadius,
          settingsDetails: getComputedStyle(host.querySelector(".settings-details-toggle")).borderRadius,
        };
        host.remove();
        return radii;
      })(),
      spacing: (() => {
        const bar = css(".paper .editor-bar");
        const sheet = css(".paper .sheet");
        const scroller = css(".paper .doc-scroller");
        const title = css(".paper .doc-title");
        const footer = css(".paper .doc-footer");
        const empty = document.querySelector(".paper .empty-page") ? css(".paper .empty-page") : null;
        return {
          bar: { top: bar.paddingTop, right: bar.paddingRight, bottom: bar.paddingBottom, left: bar.paddingLeft },
          sheet: { top: sheet.paddingTop, right: sheet.paddingRight, bottom: sheet.paddingBottom, left: sheet.paddingLeft },
          scrollerBottom: scroller.paddingBottom,
          titleMarginBottom: title.marginBottom,
          footer: { top: footer.paddingTop, right: footer.paddingRight, bottom: footer.paddingBottom, left: footer.paddingLeft },
          empty: empty ? { top: empty.paddingTop, right: empty.paddingRight, bottom: empty.paddingBottom, left: empty.paddingLeft } : null,
        };
      })(),
      noHorizontalScroll: document.documentElement.scrollWidth === innerWidth,
    };
  })()`);
  assert.equal(editor.pageAction.h, 32);
  assert.equal(editor.pageAction.font, 13);
  assert.equal(editor.pageAction.icon, 16);
  assert.equal(editor.probes.small.h, 28);
  assert.equal(editor.probes.small.font, 12);
  assert.equal(editor.probes.small.icon, 14);
  assert.equal(editor.probes.small.radius, "8px");
  assert.equal(editor.probes.medium.h, 32);
  assert.equal(editor.probes.medium.font, 13);
  assert.equal(editor.probes.medium.icon, 16);
  assert.equal(editor.probes.medium.radius, "8px");
  assert.equal(editor.probes.large.h, 40);
  assert.equal(editor.probes.large.font, 14);
  assert.equal(editor.probes.large.icon, 18);
  assert.equal(editor.probes.large.radius, "8px");
  for (const control of [editor.toolButton, editor.iconButton]) {
    assert.deepEqual({ h: control.h, icon: control.icon }, { h: 32, icon: 16 });
    assert.equal(control.radius, "8px");
  }
  assert.deepEqual({ h: editor.toolbar.h, font: editor.toolbar.font }, { h: 32, font: 13 });
  assert.deepEqual({ h: editor.modeTrack.h, font: editor.modeButton.font, hBtn: editor.modeButton.h }, { h: 32, font: 13, hBtn: 26 });
  assert.equal(editor.modeButton.radius, "8px");
  assert.deepEqual({ h: editor.taskBox.h, icon: editor.taskBox.icon }, { h: 24, icon: 12 });
  assert.equal(editor.taskBox.radius, "6px", "checkbox keeps its own non-button radius");
  assert.deepEqual(editor.rootProbes, {
    desktopWindow: "8px",
    secretAction: "8px",
    onboardingSmall: "8px",
    settingsDetails: "8px",
  }, "desktop-only and onboarding action buttons share the 8px radius");
  assert.deepEqual(
    { head: editor.codeHead, h: editor.codeTitle.h, font: editor.codeTitle.font, langH: editor.codeLang.h, langFont: editor.codeLang.font, langIcon: editor.codeLang.icon, btn: editor.codeIconButton.h, btnIcon: editor.codeIconButton.icon },
    { head: "small", h: 28, font: 12, langH: 28, langFont: 12, langIcon: 14, btn: 28, btnIcon: 14 },
  );
  for (const folderControl of editor.folderButtons) {
    assert.deepEqual({ size: folderControl.size, h: folderControl.h, icon: folderControl.icon }, { size: "small", h: 28, icon: 14 });
    assert.equal(folderControl.radius, "8px");
  }
  assert.equal(editor.codeIconButton.radius, "8px");
  assert.deepEqual(editor.spacing.bar, { top: "6px", right: "16px", bottom: "6px", left: "16px" });
  assert.deepEqual(editor.spacing.sheet, { top: "16px", right: "0px", bottom: "16px", left: "0px" });
  assert.equal(editor.spacing.scrollerBottom, "0px");
  assert.equal(editor.spacing.titleMarginBottom, "16px");
  assert.deepEqual(editor.spacing.footer, { top: "8px", right: "16px", bottom: "8px", left: "16px" });
  if (editor.spacing.empty) {
    assert.deepEqual(editor.spacing.empty, { top: "16px", right: "32px", bottom: "16px", left: "32px" });
  }
  assert.equal(editor.noHorizontalScroll, true);

  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("外观"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("外观")`, { label: "appearance settings tab" });
  await sleep(360);
  const settings = await evaluate(`(() => {
    const modal = document.querySelector(".settings-modal");
    const measure = (selector) => {
      const el = modal.querySelector(selector);
      if (!el) return null;
      const box = el.getBoundingClientRect();
      const icon = el.querySelector(".icon");
      return { h: Math.round(box.height), font: parseFloat(getComputedStyle(el).fontSize), icon: icon ? parseFloat(getComputedStyle(icon).width) : null, radius: getComputedStyle(el).borderRadius };
    };
    return {
      action: measure(".page-action"),
      close: measure(".modal-close-btn"),
      track: measure(".theme-mode-control"),
      themeButton: measure(".theme-mode-btn"),
      segmented: measure(".segmented-btn"),
      toggle: measure(".switch"),
      layout: (() => {
        const modalBox = modal.getBoundingClientRect();
        const card = modal.querySelector(".settings-card")?.getBoundingClientRect();
        const modalStyle = getComputedStyle(modal);
        const nav = modal.querySelector(".settings-nav")?.getBoundingClientRect();
        const content = modal.querySelector(".settings-content")?.getBoundingClientRect();
        const navItem = modal.querySelector(".settings-nav-item")?.getBoundingClientRect();
        const panelHead = modal.querySelector(".settings-panel-head")?.getBoundingClientRect();
        return {
          padding: modalStyle.padding,
          gap: modalStyle.gap,
          modalWidth: Math.round(modalBox.width),
          navWidth: Math.round(nav?.width ?? 0),
          contentWidth: Math.round(content?.width ?? 0),
          cardWidth: Math.round(card?.width ?? 0),
          headHeight: Math.round(modal.querySelector(".settings-modal-head")?.getBoundingClientRect().height ?? 0),
          navPaddingTop: getComputedStyle(modal.querySelector(".settings-nav")).paddingTop,
          contentPadding: getComputedStyle(modal.querySelector(".settings-content")).padding,
          navItemHeight: Math.round(navItem?.height ?? 0),
          panelHeadHeight: Math.round(panelHead?.height ?? 0),
          navLeftInset: Math.round(nav ? nav.left - modalBox.left : 0),
          contentRightInset: Math.round(content ? modalBox.right - content.right : 0),
          cardLeftInset: Math.round(card ? card.left - modalBox.left : 0),
          cardRightInset: Math.round(card ? modalBox.right - card.right : 0),
        };
      })(),
      overflowX: modal.scrollWidth - modal.clientWidth,
      overflowY: modal.scrollHeight - modal.clientHeight,
    };
  })()`);
  assert.deepEqual({ h: settings.action.h, font: settings.action.font }, { h: 32, font: 13 });
  assert.deepEqual({ h: settings.close.h, icon: settings.close.icon }, { h: 32, icon: 16 });
  assert.deepEqual({ h: settings.track.h, font: settings.themeButton.font, icon: settings.themeButton.icon, btn: settings.themeButton.h }, { h: 32, font: 13, icon: 14, btn: 26 });
  assert.deepEqual({ h: settings.segmented.h, font: settings.segmented.font }, { h: 26, font: 13 });
  assert.deepEqual({ h: settings.toggle.h }, { h: 20 });
  assert.equal(settings.action.radius, "8px");
  assert.equal(settings.close.radius, "8px");
  assert.equal(settings.themeButton.radius, "8px");
  assert.equal(settings.segmented.radius, "8px");
  assert.equal(settings.toggle.radius, "999px");
  assert.equal(settings.layout.padding, "24px");
  assert.equal(settings.layout.gap, "16px");
  assert.equal(settings.layout.headHeight, 32);
  assert.equal(settings.layout.navPaddingTop, "0px");
  assert.equal(settings.layout.contentPadding, "0px");
  assert.equal(settings.layout.navItemHeight, 40);
  assert.equal(settings.layout.panelHeadHeight, 40);
  assert.equal(settings.layout.navLeftInset, 24);
  assert.equal(settings.layout.contentRightInset, 24);
  assert.equal(settings.layout.cardLeftInset, 244);
  assert.equal(settings.layout.cardRightInset, 24);
  assert.equal(settings.layout.modalWidth, 840);
  assert.equal(settings.layout.navWidth, 196);
  assert.equal(settings.layout.contentWidth, 572);
  assert.equal(settings.layout.cardWidth, 572);
  assert.equal(settings.overflowX, 0);
  assert.equal(settings.overflowY, 0);
  await assertNoRuntimeErrors();
});

test("write-permission multi-select keeps every option label readable beside its hint", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("AI 与 MCP"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("AI 与 MCP")`, { label: "MCP settings tab" });
  await sleep(360);
  await evaluate(`(() => {
    if (!document.getElementById("stdioModeSelectTrigger")) document.querySelector("#stdioCard .switch")?.click();
  })()`);
  await waitFor(`Boolean(document.getElementById("stdioModeSelectTrigger"))`, { label: "stdio write-permission select" });
  await sleep(400);
  const trigger = await rect("#stdioModeSelectTrigger");
  await movePointer(trigger.cx, trigger.cy, 2);
  await clickPoint(trigger.cx, trigger.cy);
  await waitFor(`!document.getElementById("stdioModeSelectMenu")?.hidden`, { label: "write-permission listbox" });
  await sleep(360);

  const menu = await evaluate(`(() => {
    const trigger = document.getElementById("stdioModeSelectTrigger");
    const listbox = document.getElementById("stdioModeSelectMenu");
    const value = document.getElementById("stdioModeValue");
    const valueStyle = getComputedStyle(value);
    const optionBox = (selector) => {
      const element = selector;
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, width: box.width, height: box.height };
    };
    const options = Array.from(listbox.querySelectorAll(".info-select-option")).map((option) => {
      const label = option.querySelector(".info-select-option-text");
      const hint = option.querySelector(".info-select-option-hint");
      const travel = option.querySelector(".info-select-option-travel");
      return {
        label: travel.textContent,
        hint: hint?.textContent ?? null,
        labelClient: label.clientWidth,
        labelScroll: label.scrollWidth,
        labelBox: optionBox(label),
        travelBox: optionBox(travel),
        hintBox: hint ? optionBox(hint) : null,
        optionBox: optionBox(option),
        optionClient: option.clientWidth,
        optionScroll: option.scrollWidth,
      };
    });
    const listBox = optionBox(listbox);
    return {
      triggerWidth: trigger.getBoundingClientRect().width,
      triggerSummary: value.textContent?.trim() ?? "",
      triggerTitle: trigger.title,
      triggerValueOverflow: valueStyle.overflow,
      triggerValueOverflowX: valueStyle.overflowX,
      triggerValueTextOverflow: valueStyle.textOverflow,
      triggerValueWhiteSpace: valueStyle.whiteSpace,
      triggerValueClient: value.clientWidth,
      triggerValueScroll: value.scrollWidth,
      triggerRight: trigger.getBoundingClientRect().right,
      chevronRight: trigger.querySelector(".info-select-chevron")?.getBoundingClientRect().right,
      menuWidth: listBox.width,
      menuClient: listbox.clientWidth,
      menuScroll: listbox.scrollWidth,
      overflowX: document.querySelector(".settings-modal").scrollWidth - document.querySelector(".settings-modal").clientWidth,
      options,
    };
  })()`);

  assert.equal(menu.options.length, 4);
  // The trigger keeps the standard 200px settings control width; only the
  // with-hint listbox expands independently so every hint stays readable.
  assert.equal(menu.triggerWidth, 200);
  assert.equal(menu.menuWidth, 240);
  assert.equal(menu.triggerSummary, "创建、修改");
  assert.equal(menu.triggerTitle, "创建、修改");
  assert.equal(menu.triggerValueOverflow, "hidden");
  assert.equal(menu.triggerValueOverflowX, "hidden");
  assert.equal(menu.triggerValueTextOverflow, "ellipsis");
  assert.equal(menu.triggerValueWhiteSpace, "nowrap");
  assert.ok(menu.triggerValueScroll <= menu.triggerValueClient, "the two-permission summary should fit");
  assert.ok(menu.chevronRight <= menu.triggerRight - 8, "the chevron must stay inside the 200px trigger");
  assert.equal(menu.menuScroll, menu.menuClient);
  assert.equal(menu.overflowX, 0);
  assert.deepEqual(menu.options.map((option) => option.label), ["创建", "修改", "删除", "加密"]);
  for (const option of menu.options) {
    assert.ok(option.hint, `${option.label} should keep its hint`);
    assert.ok(
      option.labelClient >= option.labelScroll,
      `option label ${option.label} is clipped: ${option.labelClient}px available for ${option.labelScroll}px`,
    );
    assert.ok(option.travelBox.right <= option.hintBox.left, `${option.label} overlaps its hint`);
    assert.ok(
      option.hintBox.right <= option.optionBox.right - 8 + 0.5,
      `${option.label} hint overflows the option`,
    );
    assert.ok(option.optionScroll <= option.optionClient, `${option.label} option overflows horizontally`);
  }
  await assertNoRuntimeErrors();
});

test("toggling a write permission changes only that permission", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("AI 与 MCP"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("AI 与 MCP")`, { label: "MCP settings tab" });
  await sleep(360);
  await evaluate(`(() => {
    if (!document.getElementById("stdioModeSelectTrigger")) document.querySelector("#stdioCard .switch")?.click();
  })()`);
  await waitFor(`Boolean(document.getElementById("stdioModeSelectTrigger"))`, { label: "stdio write-permission select" });
  await evaluate(`document.getElementById("stdioModeSelectTrigger").click()`);
  await waitFor(`!document.getElementById("stdioModeSelectMenu")?.hidden`, { label: "write-permission listbox" });
  await sleep(360);

  // Record the in-flight DOM synchronously: the demo write settles after
  // 120ms, so polling alone could miss the pending state on a loaded machine.
  await evaluate(`(() => {
    window.__uiPermissionPending = [];
    const menu = document.getElementById("stdioModeSelectMenu");
    const snapshots = () => {
      const option = menu.querySelector('[data-info-select-value="encrypt"]');
      if (!option?.classList.contains("is-pending")) return;
      if (window.__uiPermissionPending.some((entry) => entry.value === "encrypt")) return;
      const spinner = getComputedStyle(option, "::after");
      window.__uiPermissionPending.push({
        value: "encrypt",
        busy: option.getAttribute("aria-busy"),
        disabled: option.disabled,
        selected: option.getAttribute("aria-selected"),
        spinnerContent: spinner.content,
        spinnerWidth: spinner.width,
        spinnerAnimation: spinner.animationName,
        othersEnabled: Array.from(menu.querySelectorAll(".info-select-option:not(.is-pending)")).every((item) => !item.disabled),
        othersCount: menu.querySelectorAll(".info-select-option:not(.is-pending)").length,
      });
    };
    window.__uiPermissionObserver = new MutationObserver(snapshots);
    window.__uiPermissionObserver.observe(menu, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "aria-busy", "aria-selected", "disabled"],
    });
    snapshots();
  })()`);
  const selectedValues = () =>
    evaluate(`Array.from(document.querySelectorAll('#stdioModeSelectMenu .info-select-option[aria-selected="true"]')).map((el) => el.dataset.infoSelectValue).join(",")`);
  const summary = () => evaluate(`document.getElementById("stdioModeValue")?.textContent?.trim()`);
  const toggle = async (permission, expected) => {
    await evaluate(`document.querySelector('#stdioModeSelectMenu [data-info-select-value="${permission}"]').click()`);
    await waitFor(`Array.from(document.querySelectorAll('#stdioModeSelectMenu .info-select-option[aria-selected="true"]')).map((el) => el.dataset.infoSelectValue).join(",") === ${JSON.stringify(expected)}`, {
      label: `${permission} toggle => ${expected}`,
    });
    // A pending option is deliberately locked until its real write settles.
    await waitFor(
      `(() => {
        const option = document.querySelector('#stdioModeSelectMenu [data-info-select-value="${permission}"]');
        return option && !option.classList.contains("is-pending") && option.getAttribute("aria-busy") === null && !option.disabled;
      })()`,
      { label: `${permission} write settles` },
    );
  };

  assert.equal(await selectedValues(), "create,modify");
  // Encrypt permission is independent too: selecting it names it explicitly
  // and unselecting it restores the original read-write set.
  await toggle("encrypt", "create,modify,encrypt");
  const pendingEncrypt = await evaluate(`window.__uiPermissionPending.find((entry) => entry.value === "encrypt") ?? null`);
  assert.ok(pendingEncrypt, "the encrypt permission must expose an in-flight state");
  assert.equal(pendingEncrypt.busy, "true");
  assert.equal(pendingEncrypt.disabled, true);
  assert.equal(pendingEncrypt.selected, "true");
  assert.equal(pendingEncrypt.spinnerContent, '""');
  assert.equal(pendingEncrypt.spinnerWidth, "11px");
  assert.equal(pendingEncrypt.spinnerAnimation, "page-spin");
  assert.equal(pendingEncrypt.othersEnabled, true, "only the pending permission row is locked");
  assert.equal(pendingEncrypt.othersCount, 3);
  assert.equal(await summary(), "创建、修改、加密");
  assert.equal(await evaluate(`document.getElementById("stdioModeSelectTrigger").title`), "创建、修改、加密");
  await toggle("encrypt", "create,modify");

  // Unchecking create must leave modify and delete selected; neither adding
  // nor removing one permission implies another.
  await toggle("delete", "create,modify,delete");
  await toggle("create", "modify,delete");
  assert.equal(await summary(), "修改、删除");
  assert.equal(await evaluate(`document.getElementById("stdioModeSelectTrigger").title`), "修改、删除");

  await toggle("modify", "delete");
  assert.equal(await summary(), "删除");
  await toggle("delete", "");
  assert.equal(await summary(), "只读");

  // Adding modify alone and then create alone also stays independent.
  await toggle("modify", "modify");
  assert.equal(await summary(), "修改");
  await toggle("create", "create,modify");
  assert.equal(await summary(), "创建、修改");
  assert.equal(await evaluate(`document.getElementById("stdioModeSelectTrigger").getAttribute("aria-expanded")`), "true");
  assert.equal(await evaluate(`document.getElementById("stdioModeSelectMenu").hidden`), false);
  await evaluate(`window.__uiPermissionObserver?.disconnect(); delete window.__uiPermissionObserver;`);
  await assertNoRuntimeErrors();
});

test("encrypted keys settings renders the demo card after AI 与 MCP and disables key operations", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  const navLabels = await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).map((el) => el.textContent.trim())`);
  assert.deepEqual(navLabels, ["AI 与 MCP", "加密密钥", "巡检与通知", "数据与索引", "图谱", "外观", "更新与关于"]);
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("加密密钥"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("加密密钥")`, { label: "encrypted keys settings tab" });
  await waitFor(`Boolean(document.querySelector('[data-settings-panel="keys"] .key-hero'))`, { label: "encrypted keys card" });

  const keys = await evaluate(`(() => {
    const modal = document.querySelector(".settings-modal");
    const panel = modal.querySelector('[data-settings-panel="keys"]');
    const buttons = Array.from(panel.querySelectorAll(".key-buttons .page-action"));
    return {
      title: panel.querySelector(".key-hero h3")?.textContent?.trim(),
      status: panel.querySelector(".key-status")?.textContent?.trim(),
      badge: document.getElementById("keyStatusBadge")?.textContent?.trim(),
      demoNotice: panel.querySelector(".key-demo-notice")?.textContent?.trim() ?? "",
      description: panel.querySelector(".key-hero .setting-copy p")?.textContent?.trim(),
      facts: Array.from(panel.querySelectorAll(".key-fact")).map((el) => ({
        label: el.querySelector(".key-label")?.textContent?.trim(),
        value: (el.querySelector(".key-mono") ?? el.querySelector(".key-value"))?.textContent?.trim(),
      })),
      buttons: buttons.map((button) => ({ label: button.textContent.trim(), disabled: button.disabled })),
      notes: Array.from(panel.querySelectorAll(".key-note, .enc-keys-note")).map((el) => el.textContent.trim()),
      overflowX: modal.scrollWidth - modal.clientWidth,
    };
  })()`);

  assert.equal(keys.title, "主密钥已由系统自动生成");
  assert.equal(keys.status, "示例");
  assert.equal(keys.badge, "界面演示");
  assert.match(keys.demoNotice, /未连接本机密钥库/);
  assert.match(keys.description, /已为 3 个秘密块加密/);
  assert.deepEqual(keys.facts.map((fact) => fact.label), ["密钥指纹", "保护方式", "创建时间", "最近轮换"]);
  assert.equal(keys.facts[1].value, "系统凭据");
  assert.equal(keys.facts[3].value, "尚未轮换");
  assert.deepEqual(keys.buttons.map((button) => button.label), ["更换主密钥", "导出恢复备份", "导入恢复"]);
  assert.ok(keys.buttons.every((button) => button.disabled), "browser demo must not fake keystore operations");
  assert.deepEqual(keys.notes, [], "the redundant security notes below the key card must stay removed");
  assert.equal(keys.overflowX, 0);
  await assertNoRuntimeErrors();
});

test("insert secret popup prefills the selection, restores it on Esc and reports demo-backend errors inline", async () => {
  await gotoFresh();
  await enterEdit();
  const selected = await selectLeadPrefix(4);
  assert.equal(selected.length, 4);
  const selectedBox = await evaluate(`(() => {
    const box = window.getSelection().getRangeAt(0).getBoundingClientRect();
    return { left: box.left, bottom: box.bottom };
  })()`);

  let lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "secret insert popup" });
  await waitFor(`document.activeElement?.id === "secretInsertDisplay"`, { label: "insert display focus" });
  const opened = await evaluate(`(() => ({
    display: document.getElementById("secretInsertDisplay")?.value,
    placeholder: document.getElementById("secretInsertDisplay")?.placeholder,
    secret: document.getElementById("secretInsertPlaintext")?.value,
    secretPlaceholder: document.getElementById("secretInsertPlaintext")?.placeholder,
    title: document.getElementById("secretInsertTitle")?.textContent?.trim(),
    hint: document.getElementById("secretInsertHint")?.textContent?.trim(),
    labels: Array.from(document.querySelectorAll("#secretInsertPopover .secret-pop-label")).map((el) => el.textContent.trim()),
    actions: Array.from(document.querySelectorAll("#secretInsertPopover .secret-pop-actions button")).map((el) => el.textContent.trim()),
    hasTypeOrPolicy: Boolean(document.querySelector("#secretInsertPopover select, #secretInsertPopover [role=combobox]")),
    backdrops: document.querySelectorAll(".app-modal-backdrop, .dialog-backdrop, .search-backdrop").length,
  }))()`);
  assert.deepEqual(opened, {
    display: selected,
    placeholder: "输入自定义显示文本…",
    secret: "",
    secretPlaceholder: "输入要加密保存的内容…",
    title: "插入加密内容",
    hint: "选中文字会成为显示文本；未选中时可自定义显示文本。",
    labels: ["显示文本", "加密内容"],
    actions: ["取消", "加密并插入"],
    hasTypeOrPolicy: false,
    backdrops: 0,
  });
  await sleep(240);
  const insertAnchor = await evaluate(`(() => {
    const box = document.getElementById("secretInsertPopover")?.getBoundingClientRect();
    return box ? { left: box.left, top: box.top } : null;
  })()`);
  assert.ok(Math.abs(insertAnchor.top - selectedBox.bottom - 10) <= 1.5, "secret insert popup should sit 10px below the selection");
  assert.ok(Math.abs(insertAnchor.left - selectedBox.left) <= 1.5, "secret insert popup should align with the selection");

  // Esc closes the popup and restores the editor selection it captured.
  await keydown(null, "Escape");
  await waitFor(`!document.getElementById("secretInsertPopover")`, { label: "insert popup closes on Esc" });
  const restored = await evaluate(`({
    text: window.getSelection()?.toString() ?? "",
    activeClass: document.activeElement?.className ?? "",
  })`);
  assert.equal(restored.text, selected);
  assert.match(restored.activeClass, /\bdoc-lede\b/);

  // Reopen with the same selection: the shared popup still prefills it.
  lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "insert popup reopened" });
  assert.equal(await evaluate(`document.getElementById("secretInsertDisplay")?.value`), selected);
  await setInput("#secretInsertDisplay", "登录口令");
  await setTextarea("#secretInsertPlaintext", "s3cr3t!");
  await evaluate(`document.getElementById("secretInsertConfirm").click()`);
  await waitFor(`!document.getElementById("secretInsertError")?.hidden`, { label: "inline demo-backend error" });
  const failed = await evaluate(`(() => ({
    error: document.getElementById("secretInsertError")?.textContent?.trim(),
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    stillOpen: Boolean(document.getElementById("secretInsertPopover")),
    display: document.getElementById("secretInsertDisplay")?.value,
    secret: document.getElementById("secretInsertPlaintext")?.value,
    confirmDisabled: document.getElementById("secretInsertConfirm")?.disabled,
    invalid: document.getElementById("secretInsertDisplay")?.getAttribute("aria-invalid"),
  }))()`);
  assert.match(failed.error, /加密功能仅在桌面应用中可用/);
  assert.equal(failed.fieldCount, 0, "demo mode must not fake a created field");
  assert.equal(failed.stillOpen, true);
  assert.equal(failed.display, "登录口令");
  assert.equal(failed.secret, "s3cr3t!");
  assert.equal(failed.confirmDisabled, false);
  assert.equal(failed.invalid, "true");

  await evaluate(`document.getElementById("secretInsertCancel").click()`);
  await waitFor(`!document.getElementById("secretInsertPopover")`, { label: "insert popup cancelled" });
  assert.equal(await evaluate(`window.getSelection()?.toString() ?? ""`), selected);

  // With a collapsed caret (no selection) clicking the lock first creates a
  // real red inline placeholder with the default text 加密文本 at the caret.
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "insert popup without a selection" });
  assert.equal(await evaluate(`document.getElementById("secretInsertDisplay")?.value`), "加密文本");
  assert.equal(await evaluate(`document.getElementById("secretInsertDisplay")?.placeholder`), "输入自定义显示文本…");
  const caretDraft = await evaluate(`(() => {
    const field = document.querySelector("#blocks .doc-lede .vein-secret-field");
    const label = field?.querySelector(".vein-secret-label");
    return {
      exists: Boolean(field),
      draft: field?.getAttribute("data-secret-draft"),
      payload: field?.getAttribute("data-secret"),
      label: label?.textContent,
      fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
      displayFocused: document.activeElement?.id === "secretInsertDisplay",
      displaySelected: document.activeElement?.selectionStart === 0 && document.activeElement?.selectionEnd === 4,
      ledeText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    };
  })()`);
  assert.equal(caretDraft.exists, true);
  assert.equal(caretDraft.draft, "true");
  assert.equal(caretDraft.payload, null);
  assert.equal(caretDraft.label, "加密文本");
  assert.equal(caretDraft.fieldCount, 1);
  assert.equal(caretDraft.displayFocused, true);
  assert.equal(caretDraft.displaySelected, true);
  assert.ok(caretDraft.ledeText.endsWith("加密文本"), caretDraft.ledeText);
  await setInput("#secretInsertDisplay", "自定义密文");
  await waitFor(`document.querySelector("#blocks .doc-lede .vein-secret-label")?.textContent === "自定义密文"`, {
    label: "placeholder label follows display input",
  });
  assert.equal(await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`), `${caretDraft.ledeText.slice(0, -4)}自定义密文`);
  await setInput("#secretInsertDisplay", "加密文本");
  await keydown(null, "Escape");
  await waitFor(`!document.getElementById("secretInsertPopover")`, { label: "custom-display popup closes" });
  const caretDraftCancelled = await evaluate(`(() => ({
    fieldCount: document.querySelectorAll("#blocks .doc-lede .vein-secret-field").length,
    draftCount: document.querySelectorAll("#blocks .doc-lede .vein-secret-field[data-secret-draft]").length,
    activeEditable: Boolean(document.activeElement?.closest?.("#blocks [contenteditable='true']")),
    collapsed: Boolean(window.getSelection()?.isCollapsed),
    textRestored: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
  }))()`);
  assert.equal(caretDraftCancelled.fieldCount, 0);
  assert.equal(caretDraftCancelled.draftCount, 0);
  assert.equal(caretDraftCancelled.activeEditable, true);
  assert.equal(caretDraftCancelled.collapsed, true);
  assert.equal(caretDraftCancelled.textRestored, caretDraft.ledeText.slice(0, -4));

  // Clicking the same toolbar lock again is another cancel path: it removes
  // the placeholder and uniquely returns keyboard focus/caret to the editor.
  lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "caret secret insert popup reopened for toolbar toggle" });
  await sleep(100);
  assert.equal(await evaluate(`document.querySelectorAll("#blocks .doc-lede .vein-secret-field[data-secret-draft]").length`), 1);
  lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`!document.getElementById("secretInsertPopover")`, { label: "second toolbar lock click removed the secret form" });
  await sleep(120);
  const secretToggled = await evaluate(`(() => ({
    fieldCount: document.querySelectorAll("#blocks .doc-lede .vein-secret-field").length,
    draftCount: document.querySelectorAll("#blocks .doc-lede .vein-secret-field[data-secret-draft]").length,
    activeEditable: Boolean(document.activeElement?.closest?.("#blocks [contenteditable='true']")),
    collapsed: Boolean(window.getSelection()?.isCollapsed),
    textRestored: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    expanded: document.getElementById("insertSecretBtn")?.getAttribute("aria-expanded"),
  }))()`);
  assert.equal(secretToggled.fieldCount, 0);
  assert.equal(secretToggled.draftCount, 0);
  assert.equal(secretToggled.activeEditable, true);
  assert.equal(secretToggled.collapsed, true);
  assert.equal(secretToggled.textRestored, caretDraft.ledeText.slice(0, -4));
  assert.equal(secretToggled.expanded, "false");
  await assertNoRuntimeErrors();
});

test("inline encrypted fields insert, edit/copy, update Markdown, edit outer text directly and unencrypt via hover actions", async () => {
  await gotoFresh();
  await enterEdit();
  // Mock only the Tauri secret invokes after the app mounted in demo mode, so
  // the real UI paths for create/decrypt/update can be exercised; removal is
  // deferred and must not invoke secret_remove at all.
  await evaluate(`(() => {
    window.__secretCalls = [];
    window.__secretStore = new Map();
    window.__allowTauri = false;
    window.__secretDecryptGate = null;
    Object.defineProperty(globalThis, "isTauri", {
      configurable: true,
      get: () => Boolean(window.__allowTauri),
    });
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    let seq = 0;
    let callbackId = 0;
    const b64url = (text) => btoa(text).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
    window.__TAURI_INTERNALS__ = {
      // A transient shell-aware render can install a native window listener
      // while __allowTauri is true; give the mock the same minimal window
      // metadata/event bridge a real Tauri runtime provides.
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => {
        callbackId += 1;
        return callbackId;
      },
      unregisterCallback: () => {},
      invoke: async (cmd, args) => {
        if (!String(cmd).startsWith("secret_")) {
          // Only the secret backend is under test; other shell commands a
          // transient desktop-shell check might probe stay inert.
          if (cmd === "window_is_maximized") return false;
          if (cmd === "plugin:event|listen") {
            callbackId += 1;
            return callbackId;
          }
          if (cmd === "plugin:event|unlisten") return null;
          return null;
        }
        window.__secretCalls.push({ cmd, args });
        if (cmd === "secret_create") {
          seq += 1;
          const id = "sec_test_" + seq;
          window.__secretStore.set(id, args.plaintext);
          return { v: 1, id, alg: "chacha20-poly1305", nonce: b64url("nonce-" + seq), ciphertext: b64url("cipher-" + args.plaintext + "-" + seq) };
        }
        if (cmd === "secret_decrypt") {
          const gate = window.__secretDecryptGate;
          if (gate) await gate;
          if (!window.__secretStore.has(args.block.id)) throw "密钥库里没有这个秘密";
          return window.__secretStore.get(args.block.id);
        }
        if (cmd === "secret_update") {
          seq += 1;
          window.__secretStore.set(args.block.id, args.plaintext);
          return { ...args.block, nonce: b64url("nonce-" + seq), ciphertext: b64url("cipher-" + args.plaintext + "-" + seq) };
        }
        if (cmd === "secret_remove") {
          window.__secretStore.delete(args.id);
          return null;
        }
        if (cmd === "secret_prune") {
          // Mock backend: only ids absent after scanning would be returned.
          const cleared = [];
          for (const id of Array.isArray(args.ids) ? args.ids : []) {
            if (window.__secretStore.has(id)) {
              window.__secretStore.delete(id);
              cleared.push(id);
            }
          }
          return cleared;
        }
        throw "unexpected command: " + cmd;
      },
    };
  })()`);

  const leadBefore = await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`);
  const selected = await selectLeadPrefix(4);
  assert.ok(selected.length > 0);
  assert.ok(leadBefore.startsWith(selected));
  const lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "secret insert popup" });
  await setInput("#secretInsertDisplay", "登录口令");
  await setTextarea("#secretInsertPlaintext", "s3cr3t!");
  // isTauri() is only true for the synchronous secret invoke, so unrelated
  // shell-aware components stay in their demo-mode path.
  await evaluate(`(() => {
    window.__allowTauri = true;
    try { document.getElementById("secretInsertConfirm").click(); } finally { window.__allowTauri = false; }
  })()`);
  await waitFor(`!document.getElementById("secretInsertPopover") && Boolean(document.querySelector("#blocks .vein-secret-field"))`, {
    label: "secret field inserted",
  });

  const readField = () =>
    evaluate(`(() => {
      const field = document.querySelector("#blocks .vein-secret-field");
      if (!field) return null;
      const payload = field.dataset.secret ?? "";
      const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "===".slice(0, (4 - (payload.length % 4)) % 4);
      const body = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))));
      return {
        payload,
        body,
        label: field.querySelector(".vein-secret-label")?.textContent,
        markHidden: field.querySelector(".vein-secret-mark")?.getAttribute("aria-hidden"),
        markEditable: field.querySelector(".vein-secret-mark")?.getAttribute("contenteditable"),
        fieldEditable: field.getAttribute("contenteditable"),
        labelEditable: field.querySelector(".vein-secret-label")?.getAttribute("contenteditable"),
        leadText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
        leadHtml: document.querySelector("#blocks .doc-lede")?.innerHTML ?? "",
        calls: window.__secretCalls,
      };
    })()`);
  const inserted = await readField();
  const nonce1 = Buffer.from("nonce-1").toString("base64url");
  const cipher1 = Buffer.from("cipher-s3cr3t!-1").toString("base64url");
  assert.equal(inserted.label, "登录口令");
  assert.deepEqual(inserted.body, {
    v: 1,
    id: "sec_test_1",
    alg: "chacha20-poly1305",
    nonce: nonce1,
    ciphertext: cipher1,
  });
  assert.equal(
    inserted.payload,
    Buffer.from(
      `{"v":1,"id":"sec_test_1","alg":"chacha20-poly1305","nonce":"${nonce1}","ciphertext":"${cipher1}"}`,
    ).toString("base64url"),
  );
  assert.equal(inserted.markHidden, "true");
  assert.equal(inserted.markEditable, "false");
  assert.equal(inserted.fieldEditable, null, "the whole field must stay editable");
  assert.equal(inserted.labelEditable, null, "the label must accept typing without leaving edit mode");
  assert.equal(inserted.leadText, `登录口令${leadBefore.slice(selected.length)}`, "the selected source text is replaced");
  assert.equal(inserted.leadHtml.includes("data-secret"), true);
  assert.deepEqual(inserted.calls, [{ cmd: "secret_create", args: { display: "登录口令", plaintext: "s3cr3t!" } }]);
  assert.equal(await evaluate(`window.__secretStore.get("sec_test_1")`), "s3cr3t!");
  assert.equal(await evaluate(`document.getElementById("blocks").textContent.includes("s3cr3t!")`), false);

  // Undoing a successful insertion removes the field visually but must never
  // enqueue/delete its keystore entry: only an explicit remove action may.
  await keydown(null, "z", { code: "KeyZ", ctrlKey: true });
  await waitFor(`document.querySelectorAll("#blocks .vein-secret-field").length === 0`, {
    label: "undo removes the inserted field",
  });
  assert.equal(
    await evaluate(`window.__secretCalls.some((call) => call.cmd === "secret_remove" || call.cmd === "secret_prune")`),
    false,
    "undoing an insert must not prune or delete its secret entry",
  );
  assert.equal(await evaluate(`window.__secretStore.has("sec_test_1")`), true);
  await keydown(null, "Z", { code: "KeyZ", ctrlKey: true, shiftKey: true });
  await waitFor(`document.querySelector("#blocks .vein-secret-field")?.dataset.secret === ${JSON.stringify(inserted.payload)}`, {
    label: "redo restores the inserted field",
  });
  assert.equal(
    await evaluate(`window.__secretCalls.some((call) => call.cmd === "secret_remove" || call.cmd === "secret_prune")`),
    false,
  );
  assert.equal(await evaluate(`document.querySelector("#blocks .vein-secret-label")?.textContent`), "登录口令");

  await evaluate(`Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__uiCopied = text; } },
    configurable: true,
  })`);
  const copyMarkdown = async () => {
    await evaluate(`window.__uiCopied = undefined`);
    await evaluate(`document.getElementById("moreBtn").click()`);
    await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for Markdown copy" });
    await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("复制 Markdown"))?.click()`);
    await waitFor(`typeof window.__uiCopied === "string"`, { label: "copied Markdown" });
    return evaluate(`window.__uiCopied`);
  };
  const markdown = await copyMarkdown();
  assert.ok(markdown.includes(`[登录口令](vein-secret:${inserted.payload})`), markdown);
  assert.equal(markdown.includes("s3cr3t!"), false, "plaintext must never enter Markdown");
  assert.equal(markdown.includes("data-secret"), false);

  // Hover toolbar only over the field and only two icon actions.
  let fieldRect = await rect("#blocks .vein-secret-field");
  await movePointer(fieldRect.cx, fieldRect.cy, 3);
  await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, { label: "secret hover toolbar" });
  const hover = await evaluate(`(() => ({
    buttons: Array.from(document.querySelectorAll("#secretHoverBar button")).map((button) => ({
      id: button.id,
      label: button.getAttribute("aria-label"),
    })),
    linkBar: Boolean(document.getElementById("linkHoverBar")),
  }))()`);
  assert.deepEqual(hover.buttons, [
    { id: "secretHoverEdit", label: "编辑加密内容" },
    { id: "secretHoverRemove", label: "移除加密" },
  ]);
  assert.equal(hover.linkBar, false);

  const openEditFromHover = async ({ waitForDecrypted = true, holdTauri = false } = {}) => {
    const bar = await rect("#secretHoverEdit");
    await movePointer(bar.cx, bar.cy, 3);
    await evaluate(`window.__allowTauri = true`);
    try {
      await clickPoint(bar.cx, bar.cy);
      await waitFor(`Boolean(document.getElementById("secretEditPopover"))`, { label: "secret edit popup" });
      if (waitForDecrypted) {
        await waitFor(`document.getElementById("secretEditPlaintext")?.disabled === false`, { label: "decrypted secret textarea" });
      }
    } finally {
      if (!holdTauri) await evaluate(`window.__allowTauri = false`);
    }
  };
  await openEditFromHover();
  await sleep(240);
  const editGap = await evaluate(`(() => {
    const pop = document.getElementById("secretEditPopover")?.getBoundingClientRect();
    const field = document.querySelector("#blocks .vein-secret-field")?.getBoundingClientRect();
    return pop && field ? { gap: pop.top - field.bottom, leftDelta: pop.left - field.left } : null;
  })()`);
  assert.ok(editGap && Math.abs(editGap.gap - 10) <= 1.5, `secret edit popup should sit 10px below the field, got ${editGap?.gap}`);
  assert.ok(Math.abs(editGap.leftDelta) <= 1.5, `secret edit popup should align with the field, got ${editGap.leftDelta}`);
  assert.equal(await evaluate(`document.getElementById("secretEditPlaintext").value`), "s3cr3t!");
  assert.equal(await evaluate(`document.getElementById("secretEditTitle")?.textContent?.trim()`), "编辑加密内容");
  assert.equal(await evaluate(`Boolean(document.getElementById("secretHoverBar"))`), false, "hover bar hides while editing");
  assert.equal(await evaluate(`document.querySelectorAll("#secretEditPopover select, #secretEditPopover [role=combobox]").length`), 0);

  await evaluate(`window.__uiCopied = undefined`);
  await evaluate(`document.getElementById("secretEditCopy").click()`);
  await waitFor(`window.__uiCopied === "s3cr3t!"`, { label: "copied decrypted secret" });
  await waitFor(`document.querySelector("#secretEditCopy")?.textContent?.trim() === "已复制"`, { label: "copied state label" });
  assert.equal(await evaluate(`document.getElementById("secretEditCopy")?.getAttribute("aria-label")`), "已复制加密内容");

  // Cancel discards textarea edits and never calls updateSecret.
  await setTextarea("#secretEditPlaintext", "discard-me");
  await keydown(null, "Escape");
  await waitFor(`!document.getElementById("secretEditPopover")`, { label: "edit popup closes on Esc" });
  assert.match(await evaluate(`document.activeElement?.className ?? ""`), /\bdoc-lede\b/, "Esc restores the editor focus");
  assert.equal(await evaluate(`window.__secretCalls.some((call) => call.cmd === "secret_update")`), false);
  assert.equal(await evaluate(`document.querySelector("#blocks .vein-secret-field")?.dataset.secret`), inserted.payload);

  // Reopen: the plaintext is decrypted again, then saved through updateSecret.
  await movePointer(40, 700, 3);
  await sleep(240);
  fieldRect = await rect("#blocks .vein-secret-field");
  await movePointer(fieldRect.cx, fieldRect.cy, 3);
  await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, { label: "secret hover toolbar reopened" });
  await evaluate(`(() => { window.__secretDecryptGate = new Promise((resolve) => { window.__releaseSecretEditDecrypt = resolve; }); })()`);
  await openEditFromHover({ waitForDecrypted: false, holdTauri: true });
  await waitFor(`Boolean(document.querySelector("#secretEditPopover .secret-pop-status:not([hidden])"))`, {
    label: "edit decrypting status",
  });
  const editLoading = await evaluate(`(() => {
    const popover = document.getElementById("secretEditPopover");
    const status = popover.querySelector(".secret-pop-status");
    const textarea = document.getElementById("secretEditPlaintext");
    const spinner = getComputedStyle(status, "::before");
    return {
      busy: popover.getAttribute("aria-busy"),
      statusText: status.textContent.trim(),
      statusDisplay: getComputedStyle(status).display,
      spinnerContent: spinner.content,
      spinnerWidth: spinner.width,
      spinnerHeight: spinner.height,
      spinnerAnimation: spinner.animationName,
      textareaDisabled: textarea.disabled,
      placeholder: textarea.placeholder,
      copyDisabled: document.getElementById("secretEditCopy").disabled,
      saveDisabled: document.getElementById("secretEditSave").disabled,
      cancelDisabled: document.getElementById("secretEditCancel").disabled,
    };
  })()`);
  assert.equal(editLoading.busy, "true");
  assert.equal(editLoading.statusText, "正在解密…");
  assert.match(editLoading.statusDisplay, /^(inline-)?flex$/);
  assert.equal(editLoading.spinnerContent, '""');
  assert.equal(editLoading.spinnerWidth, "11px");
  assert.equal(editLoading.spinnerHeight, "11px");
  assert.equal(editLoading.spinnerAnimation, "page-spin");
  assert.equal(editLoading.textareaDisabled, true);
  assert.equal(editLoading.placeholder, "正在解密…");
  assert.equal(editLoading.copyDisabled, true);
  assert.equal(editLoading.saveDisabled, true);
  assert.equal(editLoading.cancelDisabled, false, "cancel stays available while decrypting");
  await evaluate(`window.__releaseSecretEditDecrypt(); window.__secretDecryptGate = null;`);
  await waitFor(`document.getElementById("secretEditPlaintext")?.disabled === false && document.getElementById("secretEditPlaintext")?.value === "s3cr3t!"`, {
    label: "decrypted secret fills textarea after gate",
  });
  await evaluate(`window.__allowTauri = false`);
  assert.equal(await evaluate(`document.getElementById("secretEditPopover")?.getAttribute("aria-busy")`), null);
  assert.equal(await evaluate(`document.getElementById("secretEditPlaintext").value`), "s3cr3t!");
  await setTextarea("#secretEditPlaintext", "new-pass-2");
  await evaluate(`(() => {
    window.__allowTauri = true;
    try { document.getElementById("secretEditSave").click(); } finally { window.__allowTauri = false; }
  })()`);
  await waitFor(`!document.getElementById("secretEditPopover")`, { label: "edit popup closes after save" });
  await waitFor(`document.querySelector("#blocks .vein-secret-field")?.dataset.secret !== ${JSON.stringify(inserted.payload)}`, {
    label: "ciphertext reference updated",
  });
  const updated = await readField();
  const nonce2 = Buffer.from("nonce-2").toString("base64url");
  const cipher2 = Buffer.from("cipher-new-pass-2-2").toString("base64url");
  assert.equal(updated.label, "登录口令", "saving re-encrypted content keeps the outer display text");
  assert.deepEqual(updated.body, {
    v: 1,
    id: "sec_test_1",
    alg: "chacha20-poly1305",
    nonce: nonce2,
    ciphertext: cipher2,
  });
  assert.equal(updated.leadText.includes("new-pass-2"), false, "plaintext never enters the editor DOM");
  const updateCall = updated.calls.filter((call) => call.cmd === "secret_update").pop();
  assert.equal(updateCall.args.plaintext, "new-pass-2");
  assert.equal(updateCall.args.block.id, "sec_test_1");
  assert.equal(updateCall.args.block.ciphertext, cipher1, "the existing ciphertext reference is sent for re-encryption");
  assert.equal(await evaluate(`window.__secretStore.get("sec_test_1")`), "new-pass-2");
  assert.match(await evaluate(`document.getElementById("toast")?.textContent?.trim() ?? ""`), /已保存加密内容/);

  const markdownAfterUpdate = await copyMarkdown();
  assert.ok(markdownAfterUpdate.includes(`[登录口令](vein-secret:${updated.payload})`), markdownAfterUpdate);
  assert.equal(markdownAfterUpdate.includes("new-pass-2"), false);
  assert.equal(markdownAfterUpdate.includes("s3cr3t!"), false);

  // Read mode shows a read-only plaintext preview instead of the edit toolbar.
  // Decryption stays local to the preview, the copy icon copies that plaintext,
  // and moving onto the card keeps it open while leaving dismisses it.
  await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode" });
  await sleep(320);
  await movePointer(40, 700, 3);
  fieldRect = await rect("#blocks .vein-secret-field");
  await evaluate(`window.__allowTauri = true; window.__uiCopied = undefined;`);
  await evaluate(`(() => { window.__secretDecryptGate = new Promise((resolve) => { window.__releaseSecretReadDecrypt = resolve; }); })()`);
  await movePointer(fieldRect.cx, fieldRect.cy, 3);
  await waitFor(`Boolean(document.getElementById("secretReadPopover"))`, { label: "read-mode secret plaintext preview" });
  await waitFor(`Boolean(document.querySelector("#secretReadPopover .secret-read-status"))`, {
    label: "read preview decrypting status",
  });
  const readLoading = await evaluate(`(() => {
    const status = document.querySelector("#secretReadPopover .secret-read-status");
    const spinner = getComputedStyle(status, "::before");
    return {
      statusText: status.textContent.trim(),
      statusDisplay: getComputedStyle(status).display,
      spinnerContent: spinner.content,
      spinnerWidth: spinner.width,
      spinnerHeight: spinner.height,
      spinnerAnimation: spinner.animationName,
      copyDisabled: document.getElementById("secretReadCopy").disabled,
      plaintextVisible: (document.getElementById("secretReadText")?.textContent ?? "").includes("new-pass-2"),
    };
  })()`);
  assert.equal(readLoading.statusText, "正在解密…");
  assert.match(readLoading.statusDisplay, /^(inline-)?flex$/);
  assert.equal(readLoading.spinnerContent, '""');
  assert.equal(readLoading.spinnerWidth, "11px");
  assert.equal(readLoading.spinnerHeight, "11px");
  assert.equal(readLoading.spinnerAnimation, "page-spin");
  assert.equal(readLoading.copyDisabled, true);
  assert.equal(readLoading.plaintextVisible, false, "no plaintext may render before decryption resolves");
  await evaluate(`window.__releaseSecretReadDecrypt(); window.__secretDecryptGate = null;`);
  await waitFor(`document.getElementById("secretReadText")?.textContent === "new-pass-2"`, { label: "preview decrypted plaintext" });
  await sleep(240);
  const readPreview = await evaluate(`(() => {
    const pop = document.getElementById("secretReadPopover");
    const field = document.querySelector("#blocks .vein-secret-field");
    const text = document.getElementById("secretReadText");
    const p = pop.getBoundingClientRect();
    const f = field.getBoundingClientRect();
    const ts = getComputedStyle(text);
    return {
      mode: document.querySelector(".paper")?.getAttribute("data-mode"),
      title: document.getElementById("secretReadTitle")?.textContent?.trim(),
      role: pop.getAttribute("role"),
      text: text.textContent,
      width: Math.round(p.width),
      gap: Math.round((p.top - f.bottom) * 100) / 100,
      leftDelta: Math.round((p.left - f.left) * 100) / 100,
      textBackground: ts.backgroundColor,
      textRadius: ts.borderRadius,
      textOverflowY: ts.overflowY,
      copyDisabled: document.getElementById("secretReadCopy")?.disabled,
      copyLabelHidden: document.getElementById("secretReadCopyLabel")?.hidden,
      editPopup: Boolean(document.getElementById("secretEditPopover")),
      hoverBar: Boolean(document.getElementById("secretHoverBar")),
    };
  })()`);
  assert.equal(readPreview.mode, "read");
  assert.equal(readPreview.title, "加密内容");
  assert.equal(readPreview.role, "dialog");
  assert.equal(readPreview.text, "new-pass-2");
  assert.equal(readPreview.width, 260);
  assert.ok(Math.abs(readPreview.gap - 10) <= 1.5, `read preview gap was ${readPreview.gap}`);
  assert.ok(Math.abs(readPreview.leftDelta) <= 1.5, `read preview left delta was ${readPreview.leftDelta}`);
  assert.equal(readPreview.textBackground, "rgba(23, 24, 26, 0.07)");
  assert.equal(readPreview.textRadius, "8px");
  assert.equal(readPreview.textOverflowY, "auto");
  assert.equal(readPreview.copyDisabled, false);
  assert.equal(readPreview.copyLabelHidden, true);
  assert.equal(readPreview.editPopup, false);
  assert.equal(readPreview.hoverBar, false, "read mode never exposes the edit/remove toolbar");

  // A non-bubbling scroll from inside the blocks subtree closes the preview;
  // with the pointer still resting on the field, a small move reopens it via
  // pointermove even though no new pointerover event fires.
  await evaluate(`document.querySelector("#blocks .doc-lede")?.dispatchEvent(new Event("scroll"))`);
  await waitFor(`!document.getElementById("secretReadPopover")`, { label: "nested block scroll closes read preview" });
  await movePointer(fieldRect.cx + 2, fieldRect.cy + 1, 2);
  await waitFor(`Boolean(document.getElementById("secretReadPopover"))`, { label: "pointermove reopens read preview while over field" });
  await waitFor(`document.getElementById("secretReadText")?.textContent === "new-pass-2"`, { label: "reopened read preview plaintext" });

  const readPreviewRect = await rect("#secretReadPopover");
  await movePointer(readPreviewRect.cx, readPreviewRect.cy, 3);
  await sleep(300);
  assert.equal(await evaluate(`Boolean(document.getElementById("secretReadPopover"))`), true, "preview stays while pointer is on the card");
  const readCopyButton = await rect("#secretReadCopy");
  await movePointer(readCopyButton.cx, readCopyButton.cy, 2);
  await clickPoint(readCopyButton.cx, readCopyButton.cy);
  await waitFor(`window.__uiCopied === "new-pass-2"`, { label: "read preview copied decrypted plaintext" });
  await waitFor(`document.getElementById("secretReadCopyLabel")?.textContent === "已复制"`, { label: "read preview copied label" });
  const copiedPreview = await evaluate(`(() => ({
    aria: document.getElementById("secretReadCopy")?.getAttribute("aria-label"),
    title: document.getElementById("secretReadCopy")?.getAttribute("title"),
    labelHidden: document.getElementById("secretReadCopyLabel")?.hidden,
    stillOpen: Boolean(document.getElementById("secretReadPopover")),
  }))()`);
  assert.equal(copiedPreview.aria, "已复制加密明文");
  assert.equal(copiedPreview.title, "已复制");
  assert.equal(copiedPreview.labelHidden, false);
  assert.equal(copiedPreview.stillOpen, true);
  await movePointer(40, 700, 3);
  await sleep(320);
  assert.equal(await evaluate(`Boolean(document.getElementById("secretReadPopover"))`), false, "leaving the card dismisses it");
  assert.equal(await evaluate(`Boolean(document.getElementById("secretHoverBar"))`), false);
  await evaluate(`window.__allowTauri = false;`);
  await evaluate(`document.querySelector('.mode-btn[data-mode="edit"]').click()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "edit"`, { label: "edit mode restored" });
  await sleep(320);

  // Clicking the outer label edits it natively: no re-encryption, payload intact.
  await movePointer(40, 700, 3);
  await sleep(260);
  const labelRect = await rect("#blocks .vein-secret-label");
  const callsBeforeLabelEdit = await evaluate(`window.__secretCalls.length`);
  const payloadBeforeLabelEdit = await evaluate(`document.querySelector("#blocks .vein-secret-field")?.dataset.secret`);
  await movePointer(labelRect.cx, labelRect.cy, 3);
  await clickPoint(labelRect.cx, labelRect.cy);
  await sleep(120);
  await send("Input.insertText", { text: "X" });
  await waitFor(`document.querySelector("#blocks .vein-secret-label")?.textContent.includes("X")`, { label: "outer label typed" });
  const edited = await evaluate(`(() => ({
    label: document.querySelector("#blocks .vein-secret-label")?.textContent,
    payload: document.querySelector("#blocks .vein-secret-field")?.dataset.secret,
    calls: window.__secretCalls.length,
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    editOpen: Boolean(document.getElementById("secretEditPopover")),
  }))()`);
  assert.ok(edited.label.includes("X"), edited.label);
  assert.equal(edited.payload, payloadBeforeLabelEdit, "typing the outer label must not touch the ciphertext");
  assert.equal(edited.calls, callsBeforeLabelEdit, "outer label typing must not decrypt or re-encrypt");
  assert.equal(edited.fieldCount, 1);
  assert.equal(edited.editOpen, false, "clicking the field text never opens the edit popup");

  // Repeated sanitising while typing keeps the payload and writes the new
  // label into Markdown; independent HTML export must never carry the payload.
  const markdownAfterLabelEdit = await copyMarkdown();
  assert.ok(
    markdownAfterLabelEdit.includes(`[${edited.label}](vein-secret:${payloadBeforeLabelEdit})`),
    markdownAfterLabelEdit,
  );
  assert.equal(markdownAfterLabelEdit.includes("data-secret"), false);
  assert.equal(markdownAfterLabelEdit.includes("new-pass-2"), false);

  await evaluate(`(() => {
    window.__exportedBlob = null;
    window.__originalCreateObjectURL = URL.createObjectURL;
    window.__originalRevokeObjectURL = URL.revokeObjectURL;
    window.__originalAnchorClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { window.__exportedBlob = blob; return "blob:vein-ui-export"; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
  })()`);
  await evaluate(`document.getElementById("moreBtn").click()`);
  await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for HTML export" });
  await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("导出为独立 HTML"))?.click()`);
  await waitFor(`window.__exportedBlob instanceof Blob`, { label: "exported HTML blob" });
  const exported = await evaluate(`window.__exportedBlob.text()`);
  assert.ok(exported.includes(edited.label), "exported HTML keeps only the visible outer label");
  assert.equal(exported.includes("data-secret"), false, "exported HTML drops the secret attribute");
  assert.equal(exported.includes(payloadBeforeLabelEdit), false, "exported HTML never carries the ciphertext payload");
  assert.equal(
    /class=["'][^"']*vein-secret-(?:field|label|mark)\b/i.test(exported),
    false,
    "exported HTML contains no encrypted-field elements",
  );
  assert.equal(exported.includes("new-pass-2"), false);
  assert.equal(exported.includes("s3cr3t!"), false);
  await evaluate(`(() => {
    URL.createObjectURL = window.__originalCreateObjectURL;
    URL.revokeObjectURL = window.__originalRevokeObjectURL;
    HTMLAnchorElement.prototype.click = window.__originalAnchorClick;
    window.__exportedBlob = null;
  })()`);

  // Remove = unencrypt without confirmation: the field becomes plain text
  // immediately, but the keystore entry stays pending until a successful
  // note save confirms no persisted note references it. Demo mode never runs
  // the backend prune.
  await movePointer(40, 700, 3);
  await sleep(260);
  fieldRect = await rect("#blocks .vein-secret-field");
  await movePointer(fieldRect.cx, fieldRect.cy, 3);
  await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, { label: "hover toolbar before remove" });
  const removeButton = await rect("#secretHoverRemove");
  await movePointer(removeButton.cx, removeButton.cy, 3);
  await clickPoint(removeButton.cx, removeButton.cy);
  await waitFor(`document.querySelectorAll("#blocks .vein-secret-field").length === 0`, { label: "field unencrypted" });
  await waitFor(`/密钥库条目会在笔记保存后清理/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "deferred cleanup toast",
  });
  const removed = await evaluate(`(() => ({
    text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    html: document.querySelector("#blocks .doc-lede")?.innerHTML ?? "",
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    storeHas: window.__secretStore.has("sec_test_1"),
    storeValue: window.__secretStore.get("sec_test_1"),
    deleteCalls: window.__secretCalls.filter((entry) => entry.cmd === "secret_remove" || entry.cmd === "secret_prune"),
    calls: window.__secretCalls.length,
    toast: document.getElementById("toast")?.textContent?.trim() ?? "",
  }))()`);
  assert.ok(removed.text.includes(edited.label), removed.text);
  assert.equal(removed.fieldCount, 0);
  assert.equal(removed.html.includes("data-secret"), false);
  assert.equal(removed.storeHas, true, "a removed field must not delete its key before the note is durably saved");
  assert.equal(removed.storeValue, "new-pass-2");
  assert.deepEqual(removed.deleteCalls, [], "remove must not call secret_remove or secret_prune directly");
  assert.equal(removed.calls, callsBeforeLabelEdit, "remove itself performs no secret backend call");
  assert.match(removed.toast, /已解除加密，保留显示文本；密钥库条目会在笔记保存后清理/);
  assert.equal(await evaluate(`Boolean(document.getElementById("secretEditPopover"))`), false);
  assert.equal(await evaluate(`document.querySelectorAll(".app-modal-backdrop, .dialog-backdrop, .search-backdrop").length`), 0);
  // Undo must never resurrect the removed field (history snapshots with the id
  // were scrubbed); no backend call happens either.
  await keydown(null, "z", { code: "KeyZ", ctrlKey: true });
  await sleep(160);
  const afterUndo = await evaluate(`(() => ({
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    html: document.querySelector("#blocks")?.innerHTML ?? "",
    calls: window.__secretCalls.length,
  }))()`);
  assert.equal(afterUndo.fieldCount, 0, "undo must not restore a removed field");
  assert.equal(afterUndo.html.includes("data-secret"), false);
  assert.equal(afterUndo.calls, removed.calls, "undo must not call the secret backend");

  // Caret insertion uses the same DOM-only 加密文本 draft, mirrors the display
  // input into it, and replaces it with the real encrypted field on success.
  await movePointer(40, 700, 3);
  await sleep(200);
  const caretTextBefore = await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await waitFor(`document.getElementById("insertSecretBtn")?.disabled === false`, { label: "secret insert enabled by caret" });
  await evaluate(`document.getElementById("insertSecretBtn").click()`);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "caret secret insert popup" });
  await waitFor(`document.activeElement?.id === "secretInsertDisplay"`, { label: "caret secret display focus" });
  const caretDraftBefore = await evaluate(`(() => {
    const draft = document.querySelector("#blocks .doc-lede .vein-secret-field[data-secret-draft='true']");
    return {
      exists: Boolean(draft),
      label: draft?.querySelector(".vein-secret-label")?.textContent,
      payload: draft?.getAttribute("data-secret"),
      display: document.getElementById("secretInsertDisplay")?.value,
      displaySelected: document.activeElement?.selectionStart === 0 && document.activeElement?.selectionEnd === 4,
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      fieldCount: document.querySelectorAll("#blocks .doc-lede .vein-secret-field").length,
      editToolbar: Boolean(document.getElementById("secretHoverBar")),
    };
  })()`);
  assert.equal(caretDraftBefore.exists, true);
  assert.equal(caretDraftBefore.label, "加密文本");
  assert.equal(caretDraftBefore.payload, null);
  assert.equal(caretDraftBefore.display, "加密文本");
  assert.equal(caretDraftBefore.displaySelected, true);
  assert.equal(caretDraftBefore.text, `${caretTextBefore}加密文本`);
  assert.equal(caretDraftBefore.fieldCount, 1);
  assert.equal(caretDraftBefore.editToolbar, false);
  await setInput("#secretInsertDisplay", "占位确认");
  await waitFor(`document.querySelector("#blocks .doc-lede .vein-secret-label")?.textContent === "占位确认"`, {
    label: "caret draft label live sync",
  });
  assert.equal(await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`), `${caretTextBefore}占位确认`);
  await setTextarea("#secretInsertPlaintext", "caret-secret");
  await evaluate(`(() => {
    window.__allowTauri = true;
    try { document.getElementById("secretInsertConfirm").click(); } finally { window.__allowTauri = false; }
  })()`);
  await waitFor(`!document.getElementById("secretInsertPopover") && document.querySelectorAll("#blocks .doc-lede .vein-secret-field").length === 1 && !document.querySelector("#blocks .doc-lede .vein-secret-field[data-secret-draft]")`, {
    label: "caret draft replaced by real encrypted field",
  });
  const caretConfirmed = await evaluate(`(() => {
    const field = document.querySelector("#blocks .doc-lede .vein-secret-field");
    const createCall = window.__secretCalls.filter((entry) => entry.cmd === "secret_create").pop();
    return {
      label: field?.querySelector(".vein-secret-label")?.textContent,
      payload: field?.dataset.secret ?? "",
      draftMarker: field?.hasAttribute("data-secret-draft"),
      fieldCount: document.querySelectorAll("#blocks .doc-lede .vein-secret-field").length,
      markCount: field?.querySelectorAll(".vein-secret-mark").length,
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      displayInput: Boolean(document.getElementById("secretInsertDisplay")),
      createCall,
      allCreateDisplays: window.__secretCalls.filter((entry) => entry.cmd === "secret_create").map((entry) => entry.args.display),
      toast: document.getElementById("toast")?.textContent?.trim() ?? "",
    };
  })()`);
  assert.equal(caretConfirmed.label, "占位确认");
  assert.ok(caretConfirmed.payload.length > 20, "the draft is replaced by a real ciphertext reference");
  assert.equal(caretConfirmed.draftMarker, false);
  assert.equal(caretConfirmed.fieldCount, 1);
  assert.equal(caretConfirmed.markCount, 1);
  assert.equal(caretConfirmed.text, `${caretTextBefore}占位确认`);
  assert.equal(caretConfirmed.displayInput, false);
  assert.deepEqual(caretConfirmed.createCall, { cmd: "secret_create", args: { display: "占位确认", plaintext: "caret-secret" } });
  assert.deepEqual(caretConfirmed.allCreateDisplays, ["登录口令", "占位确认"]);
  assert.equal(await evaluate(`window.__secretStore.get("sec_test_3")`), "caret-secret");
  await evaluate(`delete globalThis.isTauri; delete window.__TAURI_INTERNALS__; delete window.__allowTauri;`);
  await assertNoRuntimeErrors();
});

test("secret field sanitising strips injected markup, protects cross-field selections and removes without immediate keystore calls", async () => {
  await gotoFresh();
  await enterEdit();
  const payload = Buffer.from(
    '{"v":1,"id":"sec_test_ui","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const injected =
    `<span class="vein-secret-field" data-secret="${payload}" onclick="window.__secretXss = 1" contenteditable="false">` +
    `<span class="vein-secret-mark" aria-hidden="true" contenteditable="false"><img src="data:," onclick="window.__secretXss = 2"></span>` +
    `<b>注入</b><span class="vein-secret-label">测试<strong>字段</strong><svg><circle r="1"></circle></svg></span>` +
    `<script>window.__secretXss = 3</script></span>`;
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    if (!editor) throw new Error("missing lead paragraph");
    window.__secretXss = undefined;
    editor.innerHTML = ${JSON.stringify(`前文 ${injected} 后文`)};
    editor.focus();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(80);
  const remount = async () => {
    await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode for sanitize remount" });
    await sleep(320);
    await evaluate(`document.querySelector('.mode-btn[data-mode="edit"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "edit"`, { label: "edit mode for sanitize remount" });
    await sleep(320);
  };
  const readSanitized = () =>
    evaluate(`(() => {
      const field = document.querySelector("#blocks .vein-secret-field");
      return {
        outerHTML: field?.outerHTML ?? "",
        payload: field?.dataset.secret ?? "",
        label: field?.querySelector(".vein-secret-label")?.textContent ?? "",
        marks: field?.querySelectorAll(".vein-secret-mark").length ?? 0,
        labels: field?.querySelectorAll(".vein-secret-label").length ?? 0,
        injected: Boolean(field?.querySelector("img, svg, script, b, strong")),
        fieldEditable: field?.getAttribute("contenteditable"),
        fieldOnclick: field?.getAttribute("onclick"),
        markEditable: field?.querySelector(".vein-secret-mark")?.getAttribute("contenteditable"),
        markHidden: field?.querySelector(".vein-secret-mark")?.getAttribute("aria-hidden"),
        leadText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
        xss: window.__secretXss,
      };
    })()`);

  await remount();
  const sanitized = await readSanitized();
  assert.equal(sanitized.payload, payload);
  assert.equal(sanitized.label, "测试字段");
  assert.equal(sanitized.marks, 1);
  assert.equal(sanitized.labels, 1);
  assert.equal(sanitized.injected, false, "injected markup inside a field must be stripped");
  assert.equal(sanitized.fieldEditable, null, "the field wrapper must not become non-editable");
  assert.equal(sanitized.fieldOnclick, null);
  assert.equal(sanitized.markEditable, "false");
  assert.equal(sanitized.markHidden, "true");
  assert.equal(sanitized.leadText, "前文 测试字段 后文");
  assert.equal(sanitized.xss, undefined);
  await remount();
  const sanitizedAgain = await readSanitized();
  assert.equal(sanitizedAgain.outerHTML, sanitized.outerHTML, "sanitising/remounting must be idempotent");

  // Visual styling comes from secrets.css: a red capsule with a visible lock
  // glyph, thin inset ring, generous horizontal padding and no underline.
  const visual = await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const markStyle = getComputedStyle(field.querySelector(".vein-secret-mark"));
    const labelStyle = getComputedStyle(field.querySelector(".vein-secret-label"));
    const fieldStyle = getComputedStyle(field);
    const mark = field.querySelector(".vein-secret-mark").getBoundingClientRect();
    return {
      display: fieldStyle.display,
      background: fieldStyle.backgroundColor,
      color: fieldStyle.color,
      radius: fieldStyle.borderRadius,
      paddingLeft: fieldStyle.paddingLeft,
      boxShadow: fieldStyle.boxShadow,
      markDisplay: markStyle.display,
      markWidth: Math.round(mark.width),
      markOpacity: markStyle.opacity,
      labelUnderline: labelStyle.textDecorationLine,
      labelCursor: labelStyle.cursor,
    };
  })()`);
  assert.equal(visual.display, "inline");
  assert.match(visual.background, /^(?:color\(srgb .+ \/ 0\.07\)|rgba\(220, 38, 38, 0\.07\))$/);
  assert.equal(visual.color, "rgb(220, 38, 38)");
  assert.equal(visual.radius, "6px");
  assert.equal(visual.paddingLeft, "6.16px");
  assert.notEqual(visual.boxShadow, "none", "the capsule draws a thin inset ring");
  assert.equal(visual.markDisplay, "inline-block");
  assert.ok(visual.markWidth >= 10, `lock glyph should be visible, got ${visual.markWidth}px`);
  assert.equal(visual.markOpacity, "0.82");
  assert.equal(visual.labelUnderline, "none");
  assert.equal(visual.labelCursor, "text");

  // Edit in demo mode: decryptSecret rejects and the failure stays inline.
  let fieldRect = await rect("#blocks .vein-secret-field");
  await movePointer(fieldRect.cx, fieldRect.cy, 3);
  await sleep(220);
  const hovered = await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const fieldStyle = getComputedStyle(field);
    const markStyle = getComputedStyle(field.querySelector(".vein-secret-mark"));
    return { background: fieldStyle.backgroundColor, boxShadow: fieldStyle.boxShadow, markOpacity: markStyle.opacity };
  })()`);
  assert.notEqual(hovered.background, visual.background, "hover deepens the capsule tint");
  assert.notEqual(hovered.boxShadow, visual.boxShadow, "hover strengthens the inset ring");
  assert.equal(hovered.markOpacity, "1");
  await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, { label: "hover toolbar for failing edit" });
  const editButton = await rect("#secretHoverEdit");
  await movePointer(editButton.cx, editButton.cy, 3);
  await clickPoint(editButton.cx, editButton.cy);
  await waitFor(`Boolean(document.getElementById("secretEditPopover"))`, { label: "edit popup in demo mode" });
  await waitFor(`!document.getElementById("secretEditError")?.hidden`, { label: "inline decrypt error" });
  const failedEdit = await evaluate(`(() => ({
    error: document.getElementById("secretEditError")?.textContent?.trim(),
    textareaDisabled: document.getElementById("secretEditPlaintext")?.disabled,
    textareaInvalid: document.getElementById("secretEditPlaintext")?.getAttribute("aria-invalid"),
    saveDisabled: document.getElementById("secretEditSave")?.disabled,
    copyDisabled: document.getElementById("secretEditCopy")?.disabled,
    saveLabel: document.getElementById("secretEditSave")?.textContent?.trim(),
    payload: document.querySelector("#blocks .vein-secret-field")?.dataset.secret,
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    backdrops: document.querySelectorAll(".app-modal-backdrop, .dialog-backdrop, .search-backdrop").length,
  }))()`);
  assert.match(failedEdit.error, /无法解密：加密功能仅在桌面应用中可用/);
  assert.equal(failedEdit.textareaDisabled, true);
  assert.equal(failedEdit.textareaInvalid, "true");
  assert.equal(failedEdit.saveDisabled, true);
  assert.equal(failedEdit.copyDisabled, true);
  assert.equal(failedEdit.saveLabel, "保存");
  assert.equal(failedEdit.payload, payload, "a failed decrypt never changes the ciphertext reference");
  assert.equal(failedEdit.fieldCount, 1);
  assert.equal(failedEdit.backdrops, 0);

  await keydown(null, "Escape");
  await waitFor(`!document.getElementById("secretEditPopover")`, { label: "failed edit popup closes on Esc" });
  assert.equal(await evaluate(`document.querySelector("#blocks .vein-secret-field")?.dataset.secret`), payload);

  // Selections that cross the encrypted field from outside to outside must be
  // rejected by every inline operation that would delete or rebuild the range.
  const initialLeadText = "前文 测试字段 后文";
  const selectAcrossField = async () => {
    await evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    const selected = await evaluate(`window.getSelection()?.toString() ?? ""`);
    // Selection.toString() inserts visual newlines around the inline-flex
    // field; collapse whitespace for the comparison only.
    return selected.replace(/\s+/g, " ").trim();
  };
  const readProtectedField = () =>
    evaluate(`(() => ({
      fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
      payload: document.querySelector("#blocks .vein-secret-field")?.dataset.secret,
      leadText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      leadHtml: document.querySelector("#blocks .doc-lede")?.innerHTML ?? "",
    }))()`);
  const assertFieldIntact = async (reason) => {
    const state = await readProtectedField();
    assert.equal(state.fieldCount, 1, reason);
    assert.equal(state.payload, payload, reason);
    assert.equal(state.leadText, initialLeadText, reason);
    assert.equal(state.leadHtml.includes("<strong>"), false, reason);
  };

  assert.equal(await selectAcrossField(), initialLeadText, "the selection spans from before to after the field");
  await evaluate(`document.querySelector('[data-tool-id="clearFormat"]').click()`);
  await waitFor(`/加密字段内仅支持纯文本编辑/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "clear-format rejection toast",
  });
  await assertFieldIntact("clear format must not rewrite a cross-field selection");

  assert.equal(await selectAcrossField(), initialLeadText);
  await evaluate(`document.querySelector('[data-tool-id="bold"]').click()`);
  await sleep(80);
  await assertFieldIntact("bold must not wrap/rewrite a cross-field selection");

  assert.equal(await selectAcrossField(), initialLeadText);
  await evaluate(`document.querySelector('.editor-insert-group button[aria-label="插入链接"]')?.click()`);
  await waitFor(`/无法插入链接/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "cross-field link rejection",
  });
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkPopover"))`), false);
  await assertFieldIntact("inserting a link must reject a range that crosses the field");

  assert.equal(await selectAcrossField(), initialLeadText);
  await evaluate(`document.getElementById("insertSecretBtn").click()`);
  await waitFor(`/不能在链接、行内代码或加密字段内插入加密内容/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "cross-field insert-secret rejection",
  });
  assert.equal(await evaluate(`Boolean(document.getElementById("secretInsertPopover"))`), false);
  await assertFieldIntact("inserting a new secret must reject a range that crosses an existing field");

  assert.equal(await selectAcrossField(), initialLeadText);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    const data = new DataTransfer();
    data.setData("text/plain", "破坏内容");
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
    return event.defaultPrevented;
  })()`);
  await waitFor(`/所选内容包含加密字段/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "cross-field paste rejection",
  });
  await assertFieldIntact("pasting across the field must not delete it or drop its payload");

  // Pasting inside the outer label stays plain text even when it looks like
  // Markdown or another encrypted token; line breaks fold to spaces.
  const pasted = await evaluate(`(() => {
    const label = document.querySelector("#blocks .vein-secret-label");
    const range = document.createRange();
    range.selectNodeContents(label);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify("**B** [假](vein-secret:bad)\n第二行")});
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    label.dispatchEvent(event);
    return { prevented: event.defaultPrevented };
  })()`);
  assert.equal(pasted.prevented, true);
  await waitFor(`document.querySelector("#blocks .vein-secret-label")?.textContent.includes("**B**")`, {
    label: "plain-text paste inside label",
  });
  const afterPaste = await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const label = field?.querySelector(".vein-secret-label");
    return {
      label: label?.textContent,
      labelHtml: label?.innerHTML ?? "",
      labelChildren: label?.querySelectorAll("*").length ?? 0,
      fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
      payload: field?.dataset.secret,
      leadText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      leadHtml: document.querySelector("#blocks .doc-lede")?.innerHTML ?? "",
    };
  })()`);
  assert.equal(afterPaste.label, "测试字段**B** [假](vein-secret:bad) 第二行");
  assert.equal(afterPaste.labelChildren, 0, "pasted Markdown must not create elements inside the label");
  assert.equal(afterPaste.labelHtml.includes("<strong>"), false);
  assert.equal(afterPaste.labelHtml.includes("</"), false);
  assert.equal(afterPaste.fieldCount, 1);
  assert.equal(afterPaste.payload, payload);
  assert.equal(afterPaste.leadText, `前文 ${afterPaste.label} 后文`);
  assert.equal(afterPaste.leadHtml.includes("<strong>"), false);

  // Remove in demo mode succeeds without any Tauri call: the field becomes its
  // outer plain text immediately while keystore cleanup is deferred to a save.
  await movePointer(40, 700, 3);
  await sleep(260);
  fieldRect = await rect("#blocks .vein-secret-field");
  await movePointer(fieldRect.cx, fieldRect.cy, 3);
  await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, {
    label: "hover toolbar before deferred-cleanup removal",
  });
  const finalRemove = await rect("#secretHoverRemove");
  await movePointer(finalRemove.cx, finalRemove.cy, 3);
  await clickPoint(finalRemove.cx, finalRemove.cy);
  await waitFor(`document.querySelectorAll("#blocks .vein-secret-field").length === 0`, {
    label: "unencrypted field becomes plain text",
  });
  await waitFor(`/密钥库条目会在笔记保存后清理/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "deferred cleanup toast",
  });
  const removed = await evaluate(`(() => ({
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    payloadAttrs: document.querySelector("#blocks")?.innerHTML.includes("data-secret") ?? false,
    leadText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    toast: document.getElementById("toast")?.textContent?.trim() ?? "",
    editOpen: Boolean(document.getElementById("secretEditPopover")),
    backdrops: document.querySelectorAll(".app-modal-backdrop, .dialog-backdrop, .search-backdrop").length,
  }))()`);
  assert.equal(removed.fieldCount, 0);
  assert.equal(removed.payloadAttrs, false);
  assert.equal(removed.leadText, `前文 ${afterPaste.label} 后文`);
  assert.match(removed.toast, /已解除加密，保留显示文本；密钥库条目会在笔记保存后清理/);
  assert.equal(removed.editOpen, false);
  assert.equal(removed.backdrops, 0);
  await assertNoRuntimeErrors();
});

test("pasting a secret Markdown token renders an editable field, while token-shaped code stays literal", async () => {
  const payload = Buffer.from(
    '{"v":1,"id":"sec_paste_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const token = `[粘贴字段](vein-secret:${payload})`;
  const pasteInto = async (selector, text) => {
    const prevented = await evaluate(`(() => {
      const editor = document.querySelector(${JSON.stringify(selector)});
      if (!editor) throw new Error("missing editor ${selector}");
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const data = new DataTransfer();
      data.setData("text/plain", ${JSON.stringify(text)});
      const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      editor.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    await sleep(60);
    return prevented;
  };

  await gotoFresh();
  await enterEdit();
  assert.equal(await pasteInto("#blocks .block-p", token), true);
  await waitFor(`Boolean(document.querySelector("#blocks .block-p .vein-secret-field"))`, {
    label: "field rendered from pasted Markdown token",
  });
  const pastedField = await evaluate(`(() => {
    const field = document.querySelector("#blocks .block-p .vein-secret-field");
    return {
      tag: field?.tagName,
      label: field?.querySelector(".vein-secret-label")?.textContent,
      payload: field?.dataset.secret,
      marks: field?.querySelectorAll(".vein-secret-mark").length ?? 0,
      fieldEditable: field?.getAttribute("contenteditable"),
      markEditable: field?.querySelector(".vein-secret-mark")?.getAttribute("contenteditable"),
    };
  })()`);
  assert.equal(pastedField.tag, "SPAN");
  assert.equal(pastedField.label, "粘贴字段");
  assert.equal(pastedField.payload, payload);
  assert.equal(pastedField.marks, 1);
  assert.equal(pastedField.fieldEditable, null);
  assert.equal(pastedField.markEditable, "false");

  await evaluate(`Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__uiCopied = text; } },
    configurable: true,
  })`);
  await evaluate(`window.__uiCopied = undefined`);
  await evaluate(`document.getElementById("moreBtn").click()`);
  await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for pasted-field Markdown" });
  await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("复制 Markdown"))?.click()`);
  await waitFor(`typeof window.__uiCopied === "string"`, { label: "copied Markdown after token paste" });
  const markdown = await evaluate(`window.__uiCopied`);
  assert.ok(markdown.includes(token), markdown);
  assert.equal(markdown.includes("data-secret"), false);
  await assertNoRuntimeErrors();

  // A token inside inline code must stay literal code text, not a field.
  await gotoFresh();
  await enterEdit();
  const codeText = `\`[唯一字段](vein-secret:${payload})\``;
  assert.equal(await pasteInto("#blocks .block-p", codeText), true);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .block-p code.inline-code")).some((code) => code.textContent.includes("唯一字段"))`,
    { label: "inline code with literal secret token" },
  );
  const codeState = await evaluate(`(() => ({
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    codeText: Array.from(document.querySelectorAll("#blocks .block-p code.inline-code")).find((code) => code.textContent.includes("唯一字段"))?.textContent,
  }))()`);
  assert.equal(codeState.fieldCount, 0, "a token-shaped string in inline code must not become a field");
  assert.equal(codeState.codeText, `[唯一字段](vein-secret:${payload})`);
  await assertNoRuntimeErrors();
});

test("empty display labels load, survive sanitising/remount and stay empty Markdown fields", async () => {
  const payload = Buffer.from(
    '{"v":1,"id":"sec_empty_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const pasteInto = async (selector, text) => {
    const prevented = await evaluate(`(() => {
      const editor = document.querySelector(${JSON.stringify(selector)});
      if (!editor) throw new Error("missing editor ${selector}");
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const data = new DataTransfer();
      data.setData("text/plain", ${JSON.stringify(text)});
      const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      editor.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    await sleep(60);
    return prevented;
  };
  const installClipboard = async () => {
    await evaluate(`Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => { window.__uiCopied = text; } },
      configurable: true,
    })`);
  };
  const copyMarkdown = async () => {
    await evaluate(`window.__uiCopied = undefined`);
    await evaluate(`document.getElementById("moreBtn").click()`);
    await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for empty-label Markdown" });
    await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("复制 Markdown"))?.click()`);
    await waitFor(`typeof window.__uiCopied === "string"`, { label: "copied empty-label Markdown" });
    return evaluate(`window.__uiCopied`);
  };
  const remount = async () => {
    await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode for empty-label remount" });
    await sleep(320);
    await evaluate(`document.querySelector('.mode-btn[data-mode="edit"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "edit"`, { label: "edit mode for empty-label remount" });
    await sleep(320);
  };
  const readEmptyField = () =>
    evaluate(`(() => {
      const fields = document.querySelectorAll("#blocks .block-p .vein-secret-field");
      const field = fields[0];
      const label = field?.querySelector(".vein-secret-label");
      return {
        fieldCount: fields.length,
        label: label?.textContent,
        payload: field?.dataset.secret,
        labelChildren: label?.querySelectorAll("*").length ?? 0,
        labelDisplay: label ? getComputedStyle(label).display : "",
        labelWidth: Math.round(label?.getBoundingClientRect().width ?? 0),
        placeholder: label ? getComputedStyle(label, "::before").content : "",
        fieldWidth: Math.round(field?.getBoundingClientRect().width ?? 0),
        text: field?.parentElement?.textContent ?? "",
        html: field?.parentElement?.innerHTML ?? "",
      };
    })()`);

  await gotoFresh();
  await enterEdit();
  await installClipboard();
  assert.equal(await pasteInto("#blocks .block-p", `[](vein-secret:${payload})`), true);
  await waitFor(`Boolean(document.querySelector("#blocks .block-p .vein-secret-field"))`, {
    label: "empty-label token renders as a field",
  });
  let empty = await readEmptyField();
  assert.equal(empty.fieldCount, 1);
  assert.equal(empty.label, "");
  assert.equal(empty.payload, payload);
  assert.equal(empty.labelChildren, 0);
  assert.equal(empty.labelDisplay, "inline-block", "the empty label keeps a hit-testable placeholder box");
  assert.ok(empty.labelWidth > 0, "empty label keeps a clickable placeholder area");
  assert.ok(empty.placeholder.includes("加密内容"), empty.placeholder);
  assert.ok(empty.fieldWidth > 0, "empty-label field keeps a clickable placeholder area");
  assert.equal(empty.html.includes("data-secret"), true);
  let markdown = await copyMarkdown();
  assert.ok(markdown.includes(`[](vein-secret:${payload})`), markdown);
  await remount();
  empty = await readEmptyField();
  assert.equal(empty.fieldCount, 1, "sanitising/remounting must not discard an empty-label field");
  assert.equal(empty.label, "");
  assert.equal(empty.payload, payload);
  const beforeSecondRemount = empty.html;
  await remount();
  assert.equal((await readEmptyField()).html, beforeSecondRemount, "empty-label field rebuild must be idempotent");

  // The empty label keeps a clickable placeholder area; typing into it gives
  // the field a new outer label without touching its ciphertext reference.
  const emptyLabelRect = await rect("#blocks .block-p .vein-secret-label");
  await movePointer(emptyLabelRect.cx, emptyLabelRect.cy, 2);
  await clickPoint(emptyLabelRect.cx, emptyLabelRect.cy);
  await send("Input.insertText", { text: "补回文案" });
  await waitFor(`document.querySelector("#blocks .block-p .vein-secret-label")?.textContent.includes("补回文案")`, {
    label: "typing into an empty-label field",
  });
  const retyped = await readEmptyField();
  assert.equal(retyped.label, "补回文案");
  assert.equal(retyped.payload, payload);

  // Clearing an existing outer label stays a field and serialises as `[](...)`.
  await gotoFresh();
  await enterEdit();
  await installClipboard();
  assert.equal(await pasteInto("#blocks .block-p", `[将被清空](vein-secret:${payload})`), true);
  await waitFor(`document.querySelector("#blocks .block-p .vein-secret-label")?.textContent === "将被清空"`, {
    label: "labelled field before clearing",
  });
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    const label = editor.querySelector(".vein-secret-label");
    label.textContent = "";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(80);
  await remount();
  const cleared = await readEmptyField();
  assert.equal(cleared.fieldCount, 1, "clearing the outer label must not destroy the encrypted field");
  assert.equal(cleared.label, "");
  assert.equal(cleared.payload, payload);
  assert.equal(cleared.text.includes("将被清空"), false);
  markdown = await copyMarkdown();
  assert.ok(markdown.includes(`[](vein-secret:${payload})`), markdown);
  assert.equal(markdown.includes("将被清空"), false);
  await assertNoRuntimeErrors();
});

test("Markdown serialization guards a field after odd trailing backslashes without leaking its payload", async () => {
  await gotoFresh();
  await enterEdit();
  const payload = Buffer.from(
    '{"v":1,"id":"sec_bs_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const fieldHtml =
    `<span class="vein-secret-field" data-secret="${payload}">` +
    `<span class="vein-secret-mark" aria-hidden="true" contenteditable="false"></span>` +
    `<span class="vein-secret-label">转义字段</span></span>`;
  const token = `[转义字段](vein-secret:${payload})`;
  await evaluate(`Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__uiCopied = text; } },
    configurable: true,
  })`);
  const copyMarkdown = async () => {
    await evaluate(`window.__uiCopied = undefined`);
    await evaluate(`document.getElementById("moreBtn").click()`);
    await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for backslash Markdown" });
    await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("复制 Markdown"))?.click()`);
    await waitFor(`typeof window.__uiCopied === "string"`, { label: "copied backslash Markdown" });
    return evaluate(`window.__uiCopied`);
  };
  for (const count of [1, 2, 3, 4]) {
    await evaluate(`(() => {
      const editor = document.querySelector("#blocks .block-p");
      editor.innerHTML = ${JSON.stringify(`前文${"\\".repeat(count)}${fieldHtml}`)};
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(60);
    const markdown = await copyMarkdown();
    const line = markdown.split("\n").find((entry) => entry.includes("转义字段"));
    const guardedSlashes = count % 2 === 1 ? count + 1 : count;
    assert.equal(line, `前文${"\\".repeat(guardedSlashes)}${token}`, `trailing backslashes=${count}: ${markdown}`);
    // The payload exists only inside the recognized field token, never as
    // text escaped out of the token by the preceding backslashes.
    assert.equal(line.split(payload).length - 1, 1);
  }
  await assertNoRuntimeErrors();
});

test("desktop HTML export masks ciphertext in headings, table cells, inline code and code fences", async () => {
  await gotoFresh();
  await enterEdit();
  const payload = Buffer.from(
    '{"v":1,"id":"sec_export_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const tokens = {
    heading: `[标题显示](vein-secret:${payload})`,
    table: `[单元格显示](vein-secret:${payload})`,
    inlineCode: `[代码显示](vein-secret:${payload})`,
    codeBlock: `[代码块显示](vein-secret:${payload})`,
    real: `[真实字段](vein-secret:${payload})`,
  };
  const markdown = [
    `## 普通标题与 ${tokens.heading}`,
    "",
    "| 普通列 | 加密列 |",
    "| --- | --- |",
    `| 普通数据 ${tokens.table} | 值 |`,
    "",
    `行内代码 \`${tokens.inlineCode}\` 与真实字段 ${tokens.real} 后文`,
    "",
    "```markdown",
    `示例 ${tokens.codeBlock} 结束`,
    "```",
    "",
    "```vein-secret",
    '{"v":1,"id":"sec_legacy","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"LEAKME-legacy"}',
    "```",
    "",
    "```rust",
    'fn main() { println!("普通代码"); }',
    "```",
  ].join("\n");
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    if (!editor) throw new Error("missing paragraph");
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(markdown)});
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
  })()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks h2")).some((el) => el.textContent.includes("普通标题与")) && Array.from(document.querySelectorAll("#blocks table th")).some((el) => el.textContent.includes("加密列")) && Array.from(document.querySelectorAll("#blocks .block-code")).some((el) => el.textContent.includes("普通代码")) && Array.from(document.querySelectorAll("#blocks .block-code")).some((el) => el.textContent.includes("sec_legacy"))`,
    { label: "pasted export fixture blocks" },
  );
  assert.equal(
    await evaluate(`document.querySelectorAll("#blocks .vein-secret-field .vein-secret-label").length`),
    1,
    "only the real paragraph field outside inline code becomes an editable field",
  );
  assert.equal(await evaluate(`document.querySelector("#blocks .vein-secret-label")?.textContent`), "真实字段");
  // A raw token in the note title is also unrendered source text and must be
  // masked in both <title> and the visible <h1>.
  await evaluate(`(() => {
    const title = document.querySelector(".doc-title");
    if (!title) throw new Error("missing title");
    title.textContent = ${JSON.stringify(`导出标题 ${tokens.heading}`)};
  })()`);

  await evaluate(`(() => {
    window.__exportedBlob = null;
    window.__originalCreateObjectURL = URL.createObjectURL;
    window.__originalRevokeObjectURL = URL.revokeObjectURL;
    window.__originalAnchorClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { window.__exportedBlob = blob; return "blob:vein-ui-export"; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
  })()`);
  await evaluate(`document.getElementById("moreBtn").click()`);
  await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for masked export" });
  await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("导出为独立 HTML"))?.click()`);
  await waitFor(`window.__exportedBlob instanceof Blob`, { label: "masked export HTML blob" });
  const exported = await evaluate(`window.__exportedBlob.text()`);

  // Heading, table and inline-code examples keep only their display text.
  assert.ok(exported.includes("<title>导出标题 标题显示</title>"), exported);
  assert.ok(exported.includes("<h1>导出标题 标题显示</h1>"), exported);
  assert.ok(exported.includes("<h2>普通标题与 标题显示</h2>"), exported);
  assert.ok(exported.includes("<th>普通列</th><th>加密列</th>"), exported);
  assert.ok(exported.includes("<td>普通数据 单元格显示</td><td>值</td>"), exported);
  assert.ok(exported.includes('<code class="inline-code">代码显示</code>'), exported);
  assert.ok(exported.includes("行内代码 ") && exported.includes("与真实字段 真实字段 后文"), exported);
  // Regular markdown code masks the inline-token example; the legacy secret
  // fence is a placeholder; ordinary code keeps its text and escaping.
  assert.ok(exported.includes('<pre><code class="language-markdown">示例 代码块显示 结束</code></pre>'), exported);
  assert.ok(
    exported.includes('<p class="secret-placeholder">此处原有一块加密内容，独立 HTML 导出不包含密文。</p>'),
    exported,
  );
  assert.ok(
    exported.includes('<pre><code class="language-rust">fn main() { println!(&quot;普通代码&quot;); }</code></pre>'),
    exported,
  );
  assert.equal(exported.includes("](vein-secret:"), false);
  assert.equal(exported.includes("vein-secret:"), false);
  assert.equal(exported.includes(payload), false, "the inline token payload must never be exported");
  assert.equal(exported.includes("LEAKME-legacy"), false, "the legacy fence body must never be exported");
  assert.ok(
    exported.includes(".wikilink{color:#7aaaff;text-decoration:none;border-radius:3px}"),
    "standalone HTML keeps note links blue without underline",
  );
  assert.ok(
    exported.includes(".wikilink:hover{color:#a9c9ff;background:rgba(122,170,255,.16)}"),
    "standalone HTML keeps the blue link hover feedback",
  );
  await evaluate(`(() => {
    URL.createObjectURL = window.__originalCreateObjectURL;
    URL.revokeObjectURL = window.__originalRevokeObjectURL;
    HTMLAnchorElement.prototype.click = window.__originalAnchorClick;
    window.__exportedBlob = null;
  })()`);
  await assertNoRuntimeErrors();
});

test("multi-backtick and multiline code spans keep tokens literal while real fields still render", async () => {
  await gotoFresh();
  await enterEdit();
  const payload = Buffer.from(
    '{"v":1,"id":"sec_span_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const example = `[示例](vein-secret:${payload})`;
  const field = (label) => `[${label}](vein-secret:${payload})`;
  const markdown = [
    "``跨行 `示例` " + example,
    "仍为代码`` 后文 " + field("真实"),
    "",
    "前文 ``内含 ` 单反引号与 " + example + " 后`` " + field("多行字段"),
    "",
    "未闭合 ` 之后 " + field("未闭合后字段"),
    "",
    "转义反引号 \\` 之后 " + field("转义反引号后"),
    "",
    "普通第一行 " + field("多行真一"),
    "普通第二行 " + field("多行真二"),
    "",
    "> 引用 ``跨行 " + example,
    "> 仍为代码`` 后文 " + field("引用字段"),
  ].join("\n");
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    if (!editor) throw new Error("missing paragraph");
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(markdown)});
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
  })()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .vein-secret-field .vein-secret-label")).map((el) => el.textContent).join("|") === ${JSON.stringify(
      ["真实", "多行字段", "未闭合后字段", "转义反引号后", "多行真一", "多行真二", "引用字段"].join("|"),
    )}`,
    { label: "seven real fields rendered from multiline markdown" },
  );
  const labels = await evaluate(
    `Array.from(document.querySelectorAll("#blocks .vein-secret-field .vein-secret-label")).map((el) => el.textContent)`,
  );
  assert.deepEqual(labels, ["真实", "多行字段", "未闭合后字段", "转义反引号后", "多行真一", "多行真二", "引用字段"]);
  assert.equal(labels.includes("示例"), false, "tokens inside code spans must not become fields");

  const codeTexts = await evaluate(
    `Array.from(document.querySelectorAll("#blocks code.inline-code")).map((el) => el.textContent)`,
  );
  assert.ok(
    codeTexts.includes(`跨行 \`示例\` ${example} 仍为代码`),
    `multiline double-backtick span must stay literal code: ${JSON.stringify(codeTexts)}`,
  );
  assert.ok(codeTexts.includes(`内含 \` 单反引号与 ${example} 后`), JSON.stringify(codeTexts));
  assert.ok(codeTexts.includes(`跨行 ${example} 仍为代码`), JSON.stringify(codeTexts));
  assert.equal(
    codeTexts.some((text) => text.includes("未闭合") || text.includes("转义反引号")),
    false,
    "an unmatched or escaped backtick opener is literal, not a code span",
  );

  const layout = await evaluate(`(() => {
    const states = {};
    const forLabel = (text) => Array.from(document.querySelectorAll("#blocks .vein-secret-label")).find((el) => el.textContent === text);
    const p1 = forLabel("真实")?.closest(".block-p, .doc-lede");
    states.firstCodeParagraphHtml = p1?.innerHTML ?? "";
    const p2 = forLabel("多行字段")?.closest(".block-p, .doc-lede");
    states.multiTickParagraphHtml = p2?.innerHTML ?? "";
    const p3 = forLabel("未闭合后字段")?.closest(".block-p, .doc-lede");
    states.unmatchedText = p3?.textContent ?? "";
    const p4 = forLabel("转义反引号后")?.closest(".block-p, .doc-lede");
    states.escapedText = p4?.textContent ?? "";
    const p5 = forLabel("多行真一")?.closest(".block-p, .doc-lede");
    states.plainMultilineHtml = p5?.innerHTML ?? "";
    states.plainMultilineText = p5?.textContent ?? "";
    const quote = forLabel("引用字段")?.closest(".block-quote");
    states.quoteHtml = quote?.innerHTML ?? "";
    states.quoteText = quote?.textContent ?? "";
    return states;
  })()`);
  assert.ok(layout.firstCodeParagraphHtml.includes('<code class="inline-code">'), JSON.stringify(layout));
  assert.equal(
    layout.firstCodeParagraphHtml.includes("<br>"),
    false,
    "the line break inside the code span becomes a space, not a <br>",
  );
  assert.ok(layout.multiTickParagraphHtml.includes(`内含 \` 单反引号`), layout.multiTickParagraphHtml);
  assert.ok(layout.unmatchedText.includes("未闭合 ` 之后 未闭合后字段"), layout.unmatchedText);
  assert.ok(layout.escapedText.includes("转义反引号 \\` 之后 转义反引号后"), layout.escapedText);
  assert.ok(layout.plainMultilineHtml.includes("<br>"), "ordinary multi-line paragraphs keep their <br>");
  assert.ok(layout.plainMultilineText.includes("多行真一") && layout.plainMultilineText.includes("多行真二"));
  assert.ok(layout.quoteHtml.includes('<code class="inline-code">'), layout.quoteHtml);
  assert.equal(layout.quoteHtml.includes("<br>"), false, "the multiline code span inside a quote consumes the line break");
  assert.ok(layout.quoteText.includes("引用字段"));

  // Serialization with the new scanner keeps multi-backtick code spans intact
  // (including inner backticks and the literal token), and emits real fields
  // only outside code spans.
  await evaluate(`Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__uiCopied = text; } },
    configurable: true,
  })`);
  await evaluate(`window.__uiCopied = undefined`);
  await evaluate(`document.getElementById("moreBtn").click()`);
  await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for code-span Markdown" });
  await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("复制 Markdown"))?.click()`);
  await waitFor(`typeof window.__uiCopied === "string"`, { label: "copied code-span Markdown" });
  const serializedMarkdown = await evaluate(`window.__uiCopied`);
  const firstLine = serializedMarkdown.split("\n").find((line) => line.includes(`[真实](vein-secret:${payload})`));
  assert.equal(
    firstLine,
    `\`\`跨行 \`示例\` ${example} 仍为代码\`\` 后文 [真实](vein-secret:${payload})`,
    serializedMarkdown,
  );
  const multiLine = serializedMarkdown.split("\n").find((line) => line.includes(`[多行字段](vein-secret:${payload})`));
  assert.equal(
    multiLine,
    `前文 \`\`内含 \` 单反引号与 ${example} 后\`\` [多行字段](vein-secret:${payload})`,
    serializedMarkdown,
  );
  await assertNoRuntimeErrors();
});

test("display labels enforce 160 code points and single-line controls in insert and direct edits", async () => {
  await gotoFresh();
  await enterEdit();
  const selected = await selectLeadPrefix(4);
  assert.ok(selected.length > 0);
  const lock = await rect("#insertSecretBtn");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "insert popup for label limits" });
  assert.equal(await evaluate(`document.getElementById("secretInsertDisplay")?.maxLength`), 160);
  // Simulate a programmatic overlong value past the input's maxLength guard;
  // the submit validation must still reject it (before trim and before API).
  await evaluate(`document.getElementById("secretInsertDisplay")?.removeAttribute("maxlength")`);
  const overlong = "A".repeat(161);
  await setInput("#secretInsertDisplay", overlong);
  await setTextarea("#secretInsertPlaintext", "内容");
  await evaluate(`document.getElementById("secretInsertConfirm").click()`);
  await waitFor(`!document.getElementById("secretInsertError")?.hidden`, { label: "overlong display error" });
  const formState = await evaluate(`(() => ({
    error: document.getElementById("secretInsertError")?.textContent?.trim(),
    fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
    popupOpen: Boolean(document.getElementById("secretInsertPopover")),
    displayLength: Array.from(document.getElementById("secretInsertDisplay")?.value ?? "").length,
    disabled: document.getElementById("secretInsertConfirm")?.disabled,
  }))()`);
  assert.match(formState.error, /显示文本最多 160 个字符/);
  assert.equal(formState.fieldCount, 0);
  assert.equal(formState.popupOpen, true);
  assert.equal(formState.displayLength, 161, "the validation sees the untrimmed raw value");
  assert.equal(formState.disabled, false);

  await gotoFresh();
  await enterEdit();
  const payload = Buffer.from(
    '{"v":1,"id":"sec_limit_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(`[初始](vein-secret:${payload})`)});
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
  })()`);
  await waitFor(`Boolean(document.querySelector("#blocks .block-p .vein-secret-field"))`, {
    label: "field for label-limit editing",
  });
  await evaluate(`Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__uiCopied = text; } },
    configurable: true,
  })`);
  const copyMarkdown = async () => {
    await evaluate(`window.__uiCopied = undefined`);
    await evaluate(`document.getElementById("moreBtn").click()`);
    await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for label-limit Markdown" });
    await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("复制 Markdown"))?.click()`);
    await waitFor(`typeof window.__uiCopied === "string"`, { label: "copied label-limit Markdown" });
    return evaluate(`window.__uiCopied`);
  };
  const remount = async () => {
    await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode for label-limit remount" });
    await sleep(320);
    await evaluate(`document.querySelector('.mode-btn[data-mode="edit"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "edit"`, { label: "edit mode for label-limit remount" });
    await sleep(320);
  };
  const readLabel = () =>
    evaluate(`(() => {
      const field = document.querySelector("#blocks .block-p .vein-secret-field");
      const label = field?.querySelector(".vein-secret-label");
      return {
        text: label?.textContent ?? "",
        codePoints: Array.from(label?.textContent ?? "").length,
        payload: field?.dataset.secret,
        fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
      };
    })()`);

  // Simulated direct input with 161 characters: the input fallback truncates
  // to 160, keeps the payload, and shows the visible limit toast.
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    const label = editor.querySelector(".vein-secret-label");
    label.textContent = "A".repeat(161);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(`Array.from(document.querySelector("#blocks .vein-secret-label")?.textContent ?? "").length === 160`, {
    label: "outer label truncated to 160",
  });
  await waitFor(`/显示文本最多 160 个字符/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "label limit toast",
  });
  let labelState = await readLabel();
  assert.equal(labelState.text, "A".repeat(160));
  assert.equal(labelState.codePoints, 160);
  assert.equal(labelState.payload, payload);
  assert.equal(labelState.fieldCount, 1);
  await remount();
  labelState = await readLabel();
  assert.equal(labelState.text, "A".repeat(160), "reload/remount must keep the defensive truncation");
  assert.equal(labelState.payload, payload, "truncating a label must never drop the ciphertext reference");
  let markdown = await copyMarkdown();
  assert.ok(markdown.includes(`[${"A".repeat(160)}](vein-secret:${payload})`), markdown);
  assert.equal(markdown.includes("A".repeat(161)), false);

  // Typing one more character at the 160 limit is blocked/folded by the
  // beforeinput guard (or the input fallback) and stays serializable.
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    editor.focus();
    const label = editor.querySelector(".vein-secret-label");
    const range = document.createRange();
    range.selectNodeContents(label);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await send("Input.insertText", { text: "X" });
  await sleep(160);
  labelState = await readLabel();
  assert.equal(labelState.codePoints, 160, "a 161st character must not remain in the label");
  assert.equal(labelState.text, "A".repeat(160));
  assert.equal(labelState.payload, payload);

  // Controls, line breaks and Unicode line separators fold to spaces; the
  // field and payload survive input, remount and Markdown round-trip.
  const controlLabel = "前\u0007中\u2028后\n尾";
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .block-p");
    const label = editor.querySelector(".vein-secret-label");
    label.textContent = ${JSON.stringify(controlLabel)};
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(`document.querySelector("#blocks .vein-secret-label")?.textContent === "前 中 后 尾"`, {
    label: "control characters folded to spaces",
  });
  labelState = await readLabel();
  assert.equal(labelState.text, "前 中 后 尾");
  assert.equal(labelState.payload, payload);
  await remount();
  labelState = await readLabel();
  assert.equal(labelState.text, "前 中 后 尾");
  assert.equal(labelState.payload, payload);
  assert.equal(labelState.fieldCount, 1);
  markdown = await copyMarkdown();
  assert.ok(markdown.includes(`[前 中 后 尾](vein-secret:${payload})`), markdown);
  assert.equal(/[\u0007\u2028]/.test(markdown), false);
  await assertNoRuntimeErrors();
});

test("the insert-secret lock follows the toolbar overflow and opens the anchored popup from the more menu", async () => {
  await gotoFresh();
  await enterEdit();
  const selected = await selectLeadPrefix(4);
  await evaluate(`(() => {
    const toolbar = document.getElementById("editorToolbar");
    toolbar.style.flex = "0 0 360px";
    toolbar.style.width = "360px";
    window.dispatchEvent(new Event("resize"));
  })()`);
  await waitFor(
    `Boolean(document.getElementById("toolbarOverflowBtn")) && !document.getElementById("insertSecretBtn")`,
    { label: "secret lock moved into toolbar overflow" },
  );
  const overflowButton = await rect("#toolbarOverflowBtn");
  await movePointer(overflowButton.cx, overflowButton.cy, 2);
  await clickPoint(overflowButton.cx, overflowButton.cy);
  await waitFor(
    `!document.getElementById("toolbarMoreMenu")?.hidden && Boolean(document.getElementById("insertSecretOverflowBtn"))`,
    { label: "overflow menu exposes the secret lock" },
  );
  assert.equal(
    await evaluate(`document.getElementById("insertSecretOverflowBtn")?.getAttribute("aria-label")`),
    "插入加密内容",
  );
  const overflowSecret = await rect("#insertSecretOverflowBtn");
  await movePointer(overflowSecret.cx, overflowSecret.cy, 3);
  await clickPoint(overflowSecret.cx, overflowSecret.cy);
  await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, {
    label: "insert popup opened from overflow menu",
  });
  assert.equal(
    await evaluate(`document.getElementById("secretInsertDisplay")?.value`),
    selected,
    "the captured editor selection survives opening the overflow menu",
  );
  await keydown(null, "Escape");
  await waitFor(`!document.getElementById("secretInsertPopover")`, { label: "overflow-opened insert popup closes" });
  assert.equal(await evaluate(`window.getSelection()?.toString() ?? ""`), selected);

  await evaluate(`(() => {
    const toolbar = document.getElementById("editorToolbar");
    toolbar.removeAttribute("style");
    window.dispatchEvent(new Event("resize"));
  })()`);
  await waitFor(`Boolean(document.getElementById("insertSecretBtn"))`, { label: "secret lock back on the toolbar" });
  await assertNoRuntimeErrors();
});

test("unreadable key status keeps import recovery reachable and only refreshes after a valid import", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });

  // Simulate the Tauri shell after boot and mock only the key commands. A
  // failing status read is the real-world corrupt/foreign-keystore case.
  await evaluate(`(() => {
    window.__uiKeyCalls = [];
    window.__uiKeyState = { importFails: true, releaseStatus: null };
    let callbackId = 0;
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => {
        callbackId += 1;
        return callbackId;
      },
      unregisterCallback: () => {},
      invoke: async (cmd, args) => {
        window.__uiKeyCalls.push({ cmd, args });
        if (cmd === "window_is_maximized") return false;
        if (cmd === "plugin:event|listen") {
          callbackId += 1;
          return callbackId;
        }
        if (cmd === "plugin:event|unlisten") return null;
        if (cmd === "secret_key_status") {
          if (window.__uiKeyState.releaseStatus) await window.__uiKeyState.releaseStatus;
          throw new Error("密钥库无法解锁：当前系统凭据不匹配");
        }
        if (cmd === "secret_key_import") {
          if (window.__uiKeyState.importFails) {
            throw new Error("failed to decrypt secret backup: wrong passphrase or corrupted backup");
          }
          return {
            initialized: true,
            fingerprint: "MK-7C4E19B2A6D0",
            protection: "windows-dpapi",
            secrets_count: 1,
            created_at: "2026-12-29 14:32",
            rotated_at: null,
          };
        }
        throw new Error("unexpected command: " + cmd);
      },
    };
  })()`);

  await evaluate(`(() => { window.__uiKeyState.releaseStatus = new Promise((resolve) => { window.__uiKeyState.releaseKeyStatus = resolve; }); })()`);
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("加密密钥"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("加密密钥")`, { label: "encrypted keys settings tab" });
  await waitFor(`Boolean(document.querySelector('[data-settings-panel="keys"] .key-status.is-loading'))`, {
    label: "key status loading pill",
  });
  const keyLoading = await evaluate(`(() => {
    const panel = document.querySelector('[data-settings-panel="keys"]');
    const status = panel.querySelector(".key-status.is-loading");
    const spinner = getComputedStyle(status, "::before");
    return {
      badge: document.getElementById("keyStatusBadge")?.textContent?.trim(),
      title: panel.querySelector(".key-state-card .key-hero h3")?.textContent?.trim(),
      copy: panel.querySelector(".key-state-card .key-hero .setting-copy p")?.textContent?.trim(),
      statusText: status.textContent?.trim(),
      spinnerContent: spinner.content,
      spinnerWidth: spinner.width,
      spinnerHeight: spinner.height,
      spinnerAnimation: spinner.animationName,
      spinnerRadius: spinner.borderRadius,
    };
  })()`);
  assert.equal(keyLoading.badge, "正在读取…");
  assert.equal(keyLoading.title, "正在读取密钥状态…");
  assert.equal(keyLoading.copy, "正在确认当前笔记库的密钥库与保护方式。");
  assert.equal(keyLoading.statusText, "读取中");
  assert.equal(keyLoading.spinnerContent, '""');
  assert.equal(keyLoading.spinnerWidth, "11px");
  assert.equal(keyLoading.spinnerHeight, "11px");
  assert.equal(keyLoading.spinnerAnimation, "page-spin");
  assert.equal(keyLoading.spinnerRadius, "50%");
  await evaluate(`window.__uiKeyState.releaseKeyStatus()`);
  await waitFor(`/无法读取密钥库状态/.test(document.querySelector('[data-settings-panel="keys"] .key-load-error')?.textContent ?? "")`, {
    label: "unreadable key status notice",
  });

  const failed = await evaluate(`(() => {
    const panel = document.querySelector('[data-settings-panel="keys"]');
    const action = (name) => panel.querySelector('[data-key-action="' + name + '"]');
    return {
      badge: document.getElementById("keyStatusBadge")?.textContent?.trim(),
      error: panel.querySelector(".key-load-error")?.textContent?.trim() ?? "",
      title: panel.querySelector(".key-state-card .key-hero h3")?.textContent?.trim(),
      copy: panel.querySelector(".key-state-card .key-hero .setting-copy p")?.textContent?.trim(),
      rotateDisabled: action("rotate")?.disabled,
      exportDisabled: action("export")?.disabled,
      importDisabled: action("import")?.disabled,
      importLabel: action("import")?.textContent?.trim(),
      statusCalls: window.__uiKeyCalls.filter((call) => call.cmd === "secret_key_status").length,
    };
  })()`);
  assert.equal(failed.badge, "读取失败");
  assert.match(failed.error, /无法读取密钥库状态/);
  assert.equal(failed.title, "无法读取本机密钥库");
  assert.match(failed.copy, /密钥库无法读取时可导入恢复备份覆盖/);
  assert.equal(failed.rotateDisabled, true, "rotate needs a readable key status");
  assert.equal(failed.exportDisabled, true, "export needs a readable key status");
  assert.equal(failed.importDisabled, false, "import recovery must remain available without a readable key status");
  assert.equal(failed.importLabel, "导入恢复");
  assert.ok(failed.statusCalls >= 1, "opening the keys tab reads native key status");

  await evaluate(`document.querySelector('[data-settings-panel="keys"] [data-key-action="import"]').click()`);
  await waitFor(`Boolean(document.getElementById("subKeyImportModal"))`, { label: "import recovery dialog from failed status" });
  await evaluate(`(() => {
    const input = document.querySelector('#subKeyImportModal input[type="file"]');
    if (!input) throw new Error("missing import file input");
    const transfer = new DataTransfer();
    transfer.items.add(new File(
      ['{"format":"vein-key-backup","version":1}'],
      "vein-key-backup-2026-12-29.veinkey",
      { type: "application/json" },
    ));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(`document.querySelector('#subKeyImportModal .key-file-name')?.textContent?.includes("vein-key-backup-2026-12-29.veinkey")`, {
    label: "selected backup filename",
  });
  await setInput("#keyImportPassphrase", "test-passphrase-2026");
  await evaluate(`document.getElementById("keyImportConfirm").click()`);
  await waitFor(`/导入恢复失败/.test(document.querySelector("#subKeyImportModal .settings-inline-notice.is-error")?.textContent ?? "")`, {
    label: "inline import failure",
  });
  const importFailed = await evaluate(`(() => ({
    modalOpen: Boolean(document.getElementById("subKeyImportModal")),
    error: document.querySelector("#subKeyImportModal .settings-inline-notice.is-error")?.textContent?.trim() ?? "",
    fileName: document.querySelector("#subKeyImportModal .key-file-name")?.textContent?.trim(),
    passphrase: document.getElementById("keyImportPassphrase")?.value,
    importCalls: window.__uiKeyCalls.filter((call) => call.cmd === "secret_key_import").length,
    failedStatusCard: Boolean(document.querySelector('[data-settings-panel="keys"] .key-state-card')),
  }))()`);
  assert.equal(importFailed.modalOpen, true, "a failed import must keep the dialog open");
  assert.match(importFailed.error, /导入恢复失败/);
  assert.equal(importFailed.fileName, "vein-key-backup-2026-12-29.veinkey");
  assert.equal(importFailed.passphrase, "test-passphrase-2026", "the passphrase stays available for correction");
  assert.equal(importFailed.importCalls, 1);
  assert.equal(importFailed.failedStatusCard, true, "background key status stays unchanged after a failed import");

  await evaluate(`window.__uiKeyState.importFails = false`);
  await evaluate(`document.getElementById("keyImportConfirm").click()`);
  await waitFor(`!document.getElementById("subKeyImportModal")`, { label: "import recovery dialog closes after success" });
  await waitFor(`document.getElementById("keyStatusBadge")?.textContent?.trim() === "已启用"`, { label: "restored key status badge" });
  await waitFor(`Boolean(document.querySelector('[data-settings-panel="keys"] .key-grid'))`, { label: "restored key card" });
  await waitFor(`/已导入恢复备份/.test(document.getElementById("toast")?.textContent ?? "")`, { label: "import success toast" });

  const restored = await evaluate(`(() => {
    const panel = document.querySelector('[data-settings-panel="keys"]');
    return {
      fingerprint: panel.querySelector(".key-mono")?.textContent?.trim(),
      description: panel.querySelector(".key-hero .setting-copy p")?.textContent?.trim(),
      badge: document.getElementById("keyStatusBadge")?.textContent?.trim(),
      errorGone: !panel.querySelector(".key-load-error"),
      importDisabled: panel.querySelector('[data-key-action="import"]')?.disabled,
      importCalls: window.__uiKeyCalls.filter((call) => call.cmd === "secret_key_import").length,
      importedBackup: window.__uiKeyCalls.find((call) => call.cmd === "secret_key_import")?.args?.backup,
    };
  })()`);
  assert.equal(restored.fingerprint, "MK-7C4E19B2A6D0");
  assert.match(restored.description, /已为 1 个秘密块加密/);
  assert.equal(restored.badge, "已启用");
  assert.equal(restored.errorGone, true);
  assert.equal(restored.importDisabled, false);
  assert.equal(restored.importCalls, 2);
  assert.equal(restored.importedBackup, '{"format":"vein-key-backup","version":1}');
  await assertNoRuntimeErrors();
});

test("native autosave retries deferred secret cleanup only after the note is durable", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource });
  try {
    await gotoFresh();
    await waitFor(`Boolean(window.__backend) && Boolean(document.querySelector(".paper"))`, {
      timeout: 15000,
      label: "native-mock app mount",
    });
    await enterEdit();
    assert.equal(await evaluate(`typeof window.__allowTauri`), "undefined", "native mode must not need the dynamic isTauri override");
    assert.match(await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`), /保存前的正文/);
    assert.equal(
      await evaluate(`document.querySelector("#blocks .doc-lede")?.getAttribute("contenteditable")`),
      "true",
    );

    const selected = await selectLeadPrefix(4);
    assert.ok(selected.length > 0);
    const lock = await rect("#insertSecretBtn");
    await movePointer(lock.cx, lock.cy, 2);
    await clickPoint(lock.cx, lock.cy);
    await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "insert popup in native mock" });
    await setInput("#secretInsertDisplay", "保存口令");
    await setTextarea("#secretInsertPlaintext", "持久化内容");
    await evaluate(`document.getElementById("secretInsertConfirm").click()`);
    await waitFor(
      `!document.getElementById("secretInsertPopover") && Boolean(document.querySelector("#blocks .vein-secret-field"))`,
      { label: "secret field inserted in native mock" },
    );
    const created = await evaluate(`(() => ({
      id: window.__backend.secrets.size === 1 ? Array.from(window.__backend.secrets.keys())[0] : null,
      calls: window.__backend.calls.map((entry) => entry.cmd),
      fieldCount: document.querySelectorAll("#blocks .vein-secret-field").length,
      fieldPayload: document.querySelector("#blocks .vein-secret-field")?.dataset.secret,
    }))()`);
    assert.equal(created.fieldCount, 1);
    assert.equal(created.id, "sec_backend_1");
    assert.deepEqual(created.calls, ["secret_create"]);

    // Autosave persists the encrypted token while the field is still present.
    await waitFor(
      `window.__backend.calls.some((entry) => entry.cmd === "vein_save" && typeof entry.args.request.markdown === "string" && entry.args.request.markdown.includes("vein-secret:"))`,
      { timeout: 6000, label: "autosave persisted the encrypted field" },
    );
    const savedWithField = await evaluate(`(() => ({
      markdown: window.__backend.notes[0].markdown,
      storeHas: window.__backend.secrets.has("sec_backend_1"),
      pruneCount: window.__backend.calls.filter((entry) => entry.cmd === "secret_prune").length,
      removeCount: window.__backend.calls.filter((entry) => entry.cmd === "secret_remove").length,
    }))()`);
    assert.ok(savedWithField.markdown.includes("vein-secret:"), savedWithField.markdown);
    assert.equal(savedWithField.storeHas, true);
    assert.equal(savedWithField.pruneCount, 0);
    assert.equal(savedWithField.removeCount, 0);

    // Remove the field, then force the next autosave to conflict. The key must
    // survive: at this moment the persisted Markdown still references it.
    await movePointer(40, 700, 3);
    await sleep(260);
    const fieldRect = await rect("#blocks .vein-secret-field");
    await movePointer(fieldRect.cx, fieldRect.cy, 3);
    await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, { label: "hover toolbar in native mock" });
    const removeButton = await rect("#secretHoverRemove");
    await movePointer(removeButton.cx, removeButton.cy, 3);
    await evaluate(`window.__backend.failSave = true`);
    await clickPoint(removeButton.cx, removeButton.cy);
    await waitFor(`document.querySelectorAll("#blocks .vein-secret-field").length === 0`, {
      label: "field unencrypted in native mock",
    });
    const removed = await evaluate(`(() => ({
      storeHas: window.__backend.secrets.has("sec_backend_1"),
      calls: window.__backend.calls.map((entry) => entry.cmd),
      persisted: window.__backend.notes[0].markdown,
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    }))()`);
    assert.equal(removed.storeHas, true, "remove must keep the key until a save succeeds");
    assert.equal(removed.calls.includes("secret_remove"), false, "the editor never calls removeSecret directly");
    assert.equal(removed.calls.includes("secret_prune"), false, "no prune before the save finishes");
    assert.ok(removed.persisted.includes("vein-secret:"), "persisted Markdown still references the secret");
    assert.ok(removed.text.includes("保存口令"), removed.text);

    await waitFor(`/保存冲突/.test(document.getElementById("toast")?.textContent ?? "")`, {
      timeout: 6000,
      label: "conflicting autosave reports failure",
    });
    const afterFailure = await evaluate(`(() => ({
      storeHas: window.__backend.secrets.has("sec_backend_1"),
      calls: window.__backend.calls.map((entry) => entry.cmd),
      persisted: window.__backend.notes[0].markdown,
    }))()`);
    assert.equal(afterFailure.storeHas, true, "a failed save must not prune the keystore entry");
    assert.equal(afterFailure.calls.includes("secret_prune"), false);
    assert.equal(afterFailure.calls.includes("secret_remove"), false);
    assert.ok(afterFailure.persisted.includes("vein-secret:"), "failed save left persisted Markdown untouched");

    // Manual retry saves successfully; only then does prune run and return the
    // unreferenced id, which App removes from its pending set and the keystore.
    await evaluate(`window.__backend.failSave = false`);
    await evaluate(`document.getElementById("moreBtn").click()`);
    await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "more menu for manual save" });
    await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("保存当前修改"))?.click()`);
    await waitFor(`window.__backend.calls.some((entry) => entry.cmd === "secret_prune")`, {
      timeout: 6000,
      label: "deferred secret_prune after successful manual save",
    });
    await waitFor(`!window.__backend.secrets.has("sec_backend_1")`, {
      label: "keystore entry pruned after durable save",
    });
    const final = await evaluate(`(() => {
      const calls = window.__backend.calls;
      const saveIndex = calls.map((entry, index) => (entry.cmd === "vein_save" ? index : -1)).filter((index) => index >= 0).pop();
      const pruneIndex = calls.findIndex((entry) => entry.cmd === "secret_prune");
      const pruneCalls = calls.filter((entry) => entry.cmd === "secret_prune");
      return {
        saveIndex,
        pruneIndex,
        pruneIds: pruneCalls.map((entry) => entry.args.ids),
        lastSaveMarkdown: calls[saveIndex].args.request.markdown ?? "",
        storeHas: window.__backend.secrets.has("sec_backend_1"),
        persisted: window.__backend.notes.map((entry) => entry.markdown).join("\\n"),
        removeCalls: calls.filter((entry) => entry.cmd === "secret_remove").length,
      };
    })()`);
    assert.ok(final.saveIndex >= 0 && final.pruneIndex > final.saveIndex, JSON.stringify(final));
    assert.deepEqual(final.pruneIds, [["sec_backend_1"]]);
    assert.equal(final.storeHas, false);
    assert.equal(final.lastSaveMarkdown.includes("vein-secret:"), false);
    assert.equal(final.persisted.includes("vein-secret:"), false);
    assert.equal(final.removeCalls, 0);
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("metadata-only bootstrap keeps the editor unmounted until vein_read and saves the loaded body", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const lazyPreload = `
    window.__backend.lazyNotes.add("backend-secret-note");
    (() => {
      const originalInvoke = window.__TAURI_INTERNALS__.invoke;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      window.__releaseLazyRead = release;
      window.__lazyReadStarted = false;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === "vein_read") {
          window.__lazyReadStarted = true;
          await gate;
        }
        return originalInvoke(cmd, args);
      };
    })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource + lazyPreload });
  try {
    visit += 1;
    const query = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + query });
    await waitFor(
      `location.search === ${JSON.stringify(query)} && document.readyState === "complete" && Boolean(document.querySelector(".launch-screen"))`,
      { timeout: 15000, label: "metadata-first launch screen" },
    );
    await waitFor(`window.__lazyReadStarted === true`, { timeout: 10000, label: "on-demand vein_read starts" });
    const pending = await evaluate(`(() => ({
      launchVisible: Boolean(document.querySelector(".launch-screen")),
      paper: Boolean(document.querySelector(".paper")),
      editable: document.querySelectorAll('#blocks [contenteditable="true"], .doc-title[contenteditable="true"]').length,
      calls: window.__backend.calls.map((entry) => entry.cmd),
      markdown: window.__backend.notes[0].markdown,
    }))()`);
    assert.equal(pending.launchVisible, true, "launch screen stays while the first note body is pending");
    assert.equal(pending.paper, false, "no editable editor mounts before vein_read resolves");
    assert.equal(pending.editable, 0);
    assert.equal(pending.calls.includes("vein_save"), false, "bootstrap never autosaves an empty body");
    assert.equal(pending.markdown, "保存前的正文，用于后端保存与延迟清理回归。", "persisted Markdown is untouched while loading");

    await evaluate(`window.__releaseLazyRead()`);
    await waitFor(`Boolean(document.querySelector("#blocks .doc-lede"))`, {
      timeout: 15000,
      label: "editor mounts after vein_read",
    });
    const loaded = await evaluate(`(() => ({
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      contenteditable: document.querySelector("#blocks .doc-lede")?.getAttribute("contenteditable"),
      calls: window.__backend.calls.map((entry) => entry.cmd),
      revision: window.__backend.notes[0].revision,
    }))()`);
    assert.match(loaded.text, /保存前的正文/);
    assert.equal(loaded.contenteditable, "false", "existing notes still open in read mode");
    assert.ok(loaded.calls.includes("vein_read"));
    assert.equal(loaded.calls.includes("vein_save"), false);
    assert.ok(loaded.revision);

    // Editing and autosaving now carries the loaded body + revision, not an
    // empty replacement produced from a blank bootstrap placeholder.
    await enterEdit();
    await selectLeadPrefix(0);
    await send("Input.insertText", { text: "懒加载" });
    await waitFor(
      `window.__backend.calls.some((entry) => entry.cmd === "vein_save" && typeof entry.args.request.markdown === "string")`,
      { timeout: 6000, label: "autosave after lazy load" },
    );
    const saved = await evaluate(`(() => {
      const calls = window.__backend.calls;
      const save = calls.filter((entry) => entry.cmd === "vein_save").pop();
      return {
        markdown: save?.args?.request?.markdown ?? "",
        expectedRevision: save?.args?.request?.expectedRevision,
        persisted: window.__backend.notes[0].markdown,
        readIndex: calls.findIndex((entry) => entry.cmd === "vein_read"),
        firstSaveIndex: calls.findIndex((entry) => entry.cmd === "vein_save"),
      };
    })()`);
    assert.ok(saved.markdown.includes("保存前的正文"), saved.markdown);
    assert.ok(saved.markdown.includes("懒加载"), saved.markdown);
    assert.equal(saved.expectedRevision, loaded.revision);
    assert.equal(saved.persisted, saved.markdown);
    assert.ok(saved.readIndex >= 0 && saved.firstSaveIndex > saved.readIndex, "body load precedes every save");
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("a successful prune retires still-referenced ids from the pending queue without repeating scans", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource });
  try {
    await gotoFresh();
    await waitFor(`Boolean(window.__backend) && Boolean(document.querySelector(".paper"))`, {
      timeout: 15000,
      label: "native-mock app mount for retained prune",
    });
    await enterEdit();
    const selected = await selectLeadPrefix(4);
    assert.ok(selected.length > 0);
    const lock = await rect("#insertSecretBtn");
    await movePointer(lock.cx, lock.cy, 2);
    await clickPoint(lock.cx, lock.cy);
    await waitFor(`Boolean(document.getElementById("secretInsertPopover"))`, { label: "insert popup for retained prune" });
    await setInput("#secretInsertDisplay", "保持引用");
    await setTextarea("#secretInsertPlaintext", "保持内容");
    await evaluate(`document.getElementById("secretInsertConfirm").click()`);
    await waitFor(
      `!document.getElementById("secretInsertPopover") && Boolean(document.querySelector("#blocks .vein-secret-field"))`,
      { label: "field inserted before kept-reference prune" },
    );
    // Simulate a backend scan that still finds the id referenced somewhere:
    // success returns an empty cleared list and keeps the keystore entry.
    await evaluate(`window.__backend.keepPrune = true`);

    await movePointer(40, 700, 3);
    await sleep(260);
    const fieldRect = await rect("#blocks .vein-secret-field");
    await movePointer(fieldRect.cx, fieldRect.cy, 3);
    await waitFor(`Boolean(document.getElementById("secretHoverBar"))`, { label: "hover toolbar before retained prune remove" });
    const removeButton = await rect("#secretHoverRemove");
    await movePointer(removeButton.cx, removeButton.cy, 3);
    await clickPoint(removeButton.cx, removeButton.cy);
    await waitFor(`document.querySelectorAll("#blocks .vein-secret-field").length === 0`, {
      label: "field removed before kept-reference prune",
    });
    await waitFor(`window.__backend.calls.some((entry) => entry.cmd === "secret_prune")`, {
      timeout: 6000,
      label: "first deferred secret_prune with still-referenced id",
    });
    const first = await evaluate(`(() => {
      const calls = window.__backend.calls;
      return {
        pruneCalls: calls.filter((entry) => entry.cmd === "secret_prune").map((entry) => entry.args.ids),
        saveCount: calls.filter((entry) => entry.cmd === "vein_save").length,
        storeHas: window.__backend.secrets.has("sec_backend_1"),
        removeCalls: calls.filter((entry) => entry.cmd === "secret_remove").length,
      };
    })()`);
    assert.deepEqual(first.pruneCalls, [["sec_backend_1"]]);
    assert.equal(first.storeHas, true, "a still-referenced id reported as not cleared stays in the keystore");
    assert.equal(first.removeCalls, 0);
    assert.ok(first.saveCount >= 1);

    // Another successful save must not scan the full vault again for the same
    // id: the successful invoke already retired the requested batch.
    await evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await send("Input.insertText", { text: "续" });
    await waitFor(
      `window.__backend.calls.filter((entry) => entry.cmd === "vein_save").length > ${first.saveCount}`,
      { timeout: 6000, label: "second autosave after retiring the pending batch" },
    );
    await sleep(450);
    const second = await evaluate(`(() => ({
      pruneCalls: window.__backend.calls.filter((entry) => entry.cmd === "secret_prune").map((entry) => entry.args.ids),
      saveCount: window.__backend.calls.filter((entry) => entry.cmd === "vein_save").length,
      storeHas: window.__backend.secrets.has("sec_backend_1"),
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
    }))()`);
    assert.ok(second.saveCount > first.saveCount);
    assert.deepEqual(
      second.pruneCalls,
      [["sec_backend_1"]],
      "a successful prune retires the batch even when the backend returned no cleared ids",
    );
    assert.equal(second.storeHas, true, "the still-referenced keystore entry must remain available");
    assert.ok(second.text.includes("保持引用"), second.text);
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("insert-link uses the shared remote-search portal, loading state and keyboard selection", async () => {
  await gotoFresh();
  await enterEdit();
  const selectedPrefix = await selectLeadPrefix(4);
  const firstSelectionRect = await evaluate(`(() => {
    const box = window.getSelection().getRangeAt(0).getBoundingClientRect();
    return { left: box.left, bottom: box.bottom };
  })()`);
  const openInsertLink = async () => {
    await waitFor(`document.getElementById("insertLinkBtn")?.disabled === false`, { label: "insert-link button enabled by the editor caret" });
    await evaluate(`document.getElementById("insertLinkBtn").click()`);
    await waitFor(
      `Boolean(document.getElementById("insertLinkPopover")) && !document.getElementById("insertLinkPopover").hidden`,
      { label: "insert-link popover" },
    );
    await sleep(80);
  };
  await openInsertLink();

  const initial = await evaluate(`(() => {
    const popover = document.getElementById("insertLinkPopover");
    const trigger = document.getElementById("insertLinkTrigger");
    const input = document.getElementById("insertLinkInput");
    const label = document.getElementById("insertLinkLabelInput");
    const confirm = document.getElementById("insertLinkConfirm");
    return {
      className: popover?.className,
      parentIsBody: popover?.parentElement === document.body,
      insideToolbar: Boolean(popover?.closest(".editor-toolbar")),
      dialogLabel: popover?.getAttribute("aria-label"),
      triggerClass: trigger?.className,
      inputClass: input?.className,
      labelClass: label?.className,
      rootId: trigger?.closest(".remote-search")?.id,
      placeholder: input?.getAttribute("placeholder"),
      clearCount: document.querySelectorAll(".remote-search-clear").length,
      labelValue: label?.value,
      labelFocused: document.activeElement === label,
      labelSelected: label?.selectionStart === 0 && label?.selectionEnd === label?.value?.length,
      targetValue: input?.value,
      targetFocused: document.activeElement === input,
      actions: [...popover.querySelectorAll(".link-edit-actions button")].map((button) => button.textContent?.trim()),
      confirmClass: confirm?.className,
      primaryBackground: confirm ? getComputedStyle(confirm).backgroundColor : "",
      oldHead: Boolean(popover.querySelector(".editor-link-head")),
      oldHint: Boolean(popover.querySelector(".editor-link-hint")),
      oldStatus: Boolean(popover.querySelector(".editor-link-status")),
      oldCancel: Boolean(document.getElementById("insertLinkCancel")),
      oldSuggestions: Boolean(document.querySelector(".editor-link-suggestions")),
      menuNow: Boolean(document.getElementById("insertLinkSuggestions")),
      ariaControls: input?.getAttribute("aria-controls"),
      expanded: input?.getAttribute("aria-expanded"),
      popupBox: (() => { const r = popover.getBoundingClientRect(); return { left: r.left, top: r.top }; })(),
    };
  })()`);
  assert.equal(initial.className, "popover link-edit-form");
  assert.equal(initial.parentIsBody, true);
  assert.equal(initial.insideToolbar, false);
  assert.equal(initial.dialogLabel, "插入链接");
  assert.equal(initial.triggerClass, "remote-search-trigger");
  assert.equal(initial.inputClass, "remote-search-input");
  assert.equal(initial.labelClass, "link-edit-input");
  assert.equal(initial.rootId, "insertLinkSearch");
  assert.equal(initial.placeholder, "搜索笔记标题或标签…");
  assert.equal(initial.clearCount, 0);
  assert.equal(initial.labelValue, selectedPrefix);
  assert.equal(initial.labelFocused, true);
  assert.equal(initial.labelSelected, true);
  assert.equal(initial.targetValue, "");
  assert.equal(initial.targetFocused, false);
  assert.deepEqual(initial.actions, ["确定"]);
  assert.match(initial.confirmClass, /page-action/);
  assert.match(initial.confirmClass, /is-primary/);
  assert.notEqual(initial.primaryBackground, "rgba(0, 0, 0, 0)");
  assert.equal(initial.oldHead, false);
  assert.equal(initial.oldHint, false);
  assert.equal(initial.oldStatus, false);
  assert.equal(initial.oldCancel, false);
  assert.equal(initial.oldSuggestions, false);
  assert.equal(initial.menuNow, false);
  assert.equal(initial.ariaControls, "insertLinkSuggestions");
  assert.equal(initial.expanded, "false");
  assert.ok(Math.abs(initial.popupBox.top - firstSelectionRect.bottom - 10) <= 1.5, "insert form should sit 10px below the selection");
  assert.ok(Math.abs(initial.popupBox.left - firstSelectionRect.left) <= 1.5, "insert form should align with the selection");

  await setInput("#insertLinkInput", "可信");
  const loading = await evaluate(`(() => {
    const popover = document.getElementById("insertLinkPopover");
    const trigger = document.getElementById("insertLinkTrigger");
    const input = document.getElementById("insertLinkInput");
    const menu = document.getElementById("insertLinkSuggestions");
    return {
      parentIsBody: menu?.parentElement === document.body,
      menuClass: menu?.className,
      insidePopover: popover.contains(menu),
      spinner: Boolean(menu?.querySelector(".remote-search-spinner")),
      copy: menu?.textContent?.trim() ?? "",
      dataOpen: trigger?.getAttribute("data-open"),
      expanded: input?.getAttribute("aria-expanded"),
      activeDescendant: input?.getAttribute("aria-activedescendant"),
      options: menu?.querySelectorAll(".remote-search-option").length ?? 0,
    };
  })()`);
  assert.equal(loading.parentIsBody, true);
  assert.equal(loading.menuClass, "popover info-select-menu remote-search-menu");
  assert.equal(loading.insidePopover, false);
  assert.equal(loading.spinner, true);
  assert.match(loading.copy, /正在搜索笔记…/);
  assert.equal(loading.dataOpen, "true");
  assert.equal(loading.expanded, "true");
  assert.equal(loading.activeDescendant, null);
  assert.equal(loading.options, 0);

  await waitFor(`document.querySelectorAll("#insertLinkSuggestions .remote-search-option").length > 0`, {
    label: "insert-link remote results",
  });
  await sleep(230);
  const results = await evaluate(`(() => {
    const popover = document.getElementById("insertLinkPopover");
    const trigger = document.getElementById("insertLinkTrigger");
    const input = document.getElementById("insertLinkInput");
    const menu = document.getElementById("insertLinkSuggestions");
    const options = [...menu.querySelectorAll(".remote-search-option")];
    const first = options[0];
    const menuRect = menu.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const oldCopy = first?.querySelector(".editor-link-option-copy");
    return {
      parentIsBody: menu.parentElement === document.body,
      insidePopover: popover.contains(menu),
      menuClass: menu.className,
      options: options.map((option) => ({
        className: option.className,
        role: option.getAttribute("role"),
        selected: option.getAttribute("aria-selected"),
        title: option.querySelector(".remote-search-option-title")?.textContent?.trim(),
        meta: option.querySelector(".remote-search-option-meta")?.textContent?.trim(),
        check: Boolean(option.querySelector(".info-select-check")),
        oldCopy: Boolean(oldCopy),
      })),
      activeDescendant: input.getAttribute("aria-activedescendant"),
      display: document.getElementById("insertLinkTrigger")?.getAttribute("data-open"),
      gap: Math.round((menuRect.top - triggerRect.bottom) * 100) / 100,
      widthDelta: Math.abs(menuRect.width - triggerRect.width),
      placeholder: input.getAttribute("placeholder"),
    };
  })()`);
  assert.equal(results.parentIsBody, true);
  assert.equal(results.insidePopover, false);
  assert.equal(results.menuClass, "popover info-select-menu remote-search-menu");
  assert.equal(results.placeholder, "搜索笔记标题或标签…");
  assert.equal(results.options.length, 1);
  assert.match(results.options[0].className, /info-select-option/);
  assert.match(results.options[0].className, /remote-search-option/);
  assert.equal(results.options[0].role, "option");
  assert.equal(results.options[0].selected, "false");
  assert.doesNotMatch(results.options[0].className, /is-selected/);
  assert.equal(results.options[0].title, "可信，才值得被检索");
  assert.ok(results.options[0].meta);
  assert.equal(results.options[0].check, false);
  assert.equal(results.options[0].oldCopy, false);
  assert.equal(results.activeDescendant, null);
  assert.equal(results.display, "true");
  assert.ok(results.gap >= 5 && results.gap <= 9, `remote-search menu gap was ${results.gap}px`);
  assert.ok(results.widthDelta <= 1, `remote-search menu width differed by ${results.widthDelta}px`);

  // Nothing is selected until the user explicitly navigates. ArrowDown picks
  // the first result; only then do the active row, check and status appear.
  await keydown("#insertLinkInput", "ArrowDown");
  await waitFor(`document.querySelector('#insertLinkSuggestions .remote-search-option')?.getAttribute('aria-selected') === 'true'`, {
    label: "ArrowDown selects the first insert-link result",
  });
  const keyboardSelected = await evaluate(`(() => {
    const option = document.querySelector("#insertLinkSuggestions .remote-search-option");
    return {
      selectedCount: document.querySelectorAll('#insertLinkSuggestions .remote-search-option[aria-selected="true"]').length,
      className: option?.className,
      check: Boolean(option?.querySelector(".info-select-check")),
      activeDescendant: document.getElementById("insertLinkInput")?.getAttribute("aria-activedescendant"),
    };
  })()`);
  assert.equal(keyboardSelected.selectedCount, 1);
  assert.match(keyboardSelected.className, /is-selected/);
  assert.equal(keyboardSelected.check, true);
  assert.equal(keyboardSelected.activeDescendant, "insertLinkOption-0");

  // A real pointer click on the portaled option must not dismiss the parent
  // link popover through its global pointerdown handler.
  const beforeLinks = await evaluate(`document.querySelectorAll("#blocks a.wikilink").length`);
  const option = await rect("#insertLinkSuggestions .remote-search-option");
  await movePointer(option.cx, option.cy, 2);
  await clickPoint(option.cx, option.cy);
  await waitFor(`!document.getElementById("insertLinkSuggestions")`, { label: "remote-search menu closes after choose" });
  const chosen = await evaluate(`(() => {
    const input = document.getElementById("insertLinkInput");
    const popover = document.getElementById("insertLinkPopover");
    return {
      open: Boolean(popover) && !popover.hidden,
      value: input.value,
      label: document.getElementById("insertLinkLabelInput")?.value,
      focused: document.activeElement === input,
      caret: input.selectionStart,
      valueLength: input.value.length,
    };
  })()`);
  assert.equal(chosen.open, true, "the parent insert-link popover stays open after choosing a portaled option");
  assert.equal(chosen.value, "可信，才值得被检索");
  assert.equal(chosen.label, selectedPrefix, "choosing a target must not rewrite the display text");
  assert.equal(chosen.focused, true);
  assert.equal(chosen.caret, chosen.valueLength);
  await evaluate(`document.getElementById("insertLinkConfirm").click()`);
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "insert link committed" });
  const inserted = await evaluate(`(() => ({
    count: document.querySelectorAll("#blocks a.wikilink").length,
    added: (() => {
      const link = [...document.querySelectorAll("#blocks a.wikilink")].find((entry) => entry.textContent?.trim() === ${JSON.stringify(selectedPrefix)});
      return link ? {
        text: link.textContent?.trim(),
        target: link.dataset.link,
        draft: link.hasAttribute("data-insert-link-draft"),
      } : null;
    })(),
  }))()`);
  assert.equal(inserted.count, beforeLinks + 1);
  assert.deepEqual(inserted.added, { text: selectedPrefix, target: "可信，才值得被检索", draft: false });

  // With several matches nothing is preselected either. First ArrowUp selects
  // the last result; a following ArrowDown wraps to the first.
  await selectLeadPrefix(4);
  await openInsertLink();
  await setInput("#insertLinkInput", "项目");
  await waitFor(`document.querySelectorAll("#insertLinkSuggestions .remote-search-option").length > 1`, {
    timeout: 3000,
    label: "multiple insert-link results",
  });
  await sleep(220);
  const multipleInitial = await evaluate(`(() => ({
    count: document.querySelectorAll("#insertLinkSuggestions .remote-search-option").length,
    selectedCount: document.querySelectorAll('#insertLinkSuggestions .remote-search-option[aria-selected="true"]').length,
    checkCount: document.querySelectorAll("#insertLinkSuggestions .info-select-check").length,
    activeDescendant: document.getElementById("insertLinkInput")?.getAttribute("aria-activedescendant"),
  }))()`);
  assert.ok(multipleInitial.count > 1);
  assert.equal(multipleInitial.selectedCount, 0);
  assert.equal(multipleInitial.checkCount, 0);
  assert.equal(multipleInitial.activeDescendant, null);
  const lastOptionId = `insertLinkOption-${multipleInitial.count - 1}`;
  await keydown("#insertLinkInput", "ArrowUp");
  await waitFor(`document.querySelector('#insertLinkSuggestions .remote-search-option[aria-selected="true"]')?.id === ${JSON.stringify(lastOptionId)}`, {
    label: "first ArrowUp selects the last insert-link result",
  });
  const upward = await evaluate(`(() => ({
    selectedId: document.querySelector('#insertLinkSuggestions .remote-search-option[aria-selected="true"]')?.id,
    checkCount: document.querySelectorAll("#insertLinkSuggestions .info-select-check").length,
    activeDescendant: document.getElementById("insertLinkInput")?.getAttribute("aria-activedescendant"),
  }))()`);
  assert.equal(upward.selectedId, lastOptionId);
  assert.equal(upward.checkCount, 1);
  assert.equal(upward.activeDescendant, lastOptionId);
  await keydown("#insertLinkInput", "ArrowDown");
  await waitFor(`document.querySelector('#insertLinkSuggestions .remote-search-option[aria-selected="true"]')?.id === "insertLinkOption-0"`, {
    label: "ArrowDown wraps to the first insert-link result",
  });
  assert.equal(
    await evaluate(`document.querySelectorAll('#insertLinkSuggestions .remote-search-option[aria-selected="true"]').length`),
    1,
  );
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkSuggestions")`, { label: "first Esc closes the insert-link suggestion layer" });
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkPopover"))`), true, "the insert-link form stays open after its first Esc");
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "Esc closes multi-result insert-link popover" });

  // No-match state uses the shared empty-result row inside the body portal.
  await selectLeadPrefix(4);
  await openInsertLink();
  await setInput("#insertLinkInput", "zzzzz");
  await waitFor(`document.querySelector("#insertLinkSuggestions .remote-search-status-copy")`, {
    label: "insert-link no-match row",
  });
  const empty = await evaluate(`(() => {
    const menu = document.getElementById("insertLinkSuggestions");
    const copy = menu?.querySelector(".remote-search-status-copy");
    return {
      parentIsBody: menu?.parentElement === document.body,
      options: menu?.querySelectorAll(".remote-search-option").length ?? 0,
      copy: copy?.textContent?.replace(/\\s+/g, " ").trim() ?? "",
      spinner: Boolean(menu?.querySelector(".remote-search-spinner")),
      activeDescendant: document.getElementById("insertLinkInput")?.getAttribute("aria-activedescendant"),
    };
  })()`);
  assert.equal(empty.parentIsBody, true);
  assert.equal(empty.options, 0);
  assert.match(empty.copy, /没有匹配的笔记/);
  assert.match(empty.copy, /仍可按当前文字插入链接/);
  assert.equal(empty.spinner, false);
  assert.equal(empty.activeDescendant, null);
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkSuggestions")`, { label: "first Esc closes the no-match suggestion layer" });
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkPopover"))`), true, "the insert-link form stays open after closing the no-match list");
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "Esc closes insert-link popover" });

  // A stale debounce result from the previous query must not replace the
  // current query's results.
  await selectLeadPrefix(4);
  await openInsertLink();
  await setInput("#insertLinkInput", "设计");
  await sleep(60);
  await setInput("#insertLinkInput", "可信");
  await waitFor(`document.querySelectorAll("#insertLinkSuggestions .remote-search-option").length > 0`, {
    timeout: 3000,
    label: "second insert-link query results",
  });
  await sleep(140);
  const stale = await evaluate(`[...document.querySelectorAll("#insertLinkSuggestions .remote-search-option-title")].map((el) => el.textContent?.trim() ?? "")`);
  assert.deepEqual(stale, ["可信，才值得被检索"]);
  assert.equal(await evaluate(`document.getElementById("insertLinkInput")?.getAttribute("aria-activedescendant")`), null);
  assert.equal(await evaluate(`document.querySelectorAll('#insertLinkSuggestions .remote-search-option[aria-selected="true"]').length`), 0);
  await assertNoRuntimeErrors();
});

test("insert-link caret draft stays live, cancels cleanly and confirms the selected target", async () => {
  await gotoFresh();
  await enterEdit();

  // Both insert buttons are disabled until there is a real inline caret.
  await waitFor(`Boolean(document.getElementById("insertLinkBtn")) && Boolean(document.getElementById("insertSecretBtn"))`, {
    label: "insert toolbar buttons",
  });
  await sleep(120);
  const noCaret = await evaluate(`(() => ({
    linkDisabled: document.getElementById("insertLinkBtn")?.disabled,
    secretDisabled: document.getElementById("insertSecretBtn")?.disabled,
    popover: Boolean(document.getElementById("insertLinkPopover")),
    draftCount: document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length,
  }))()`);
  assert.equal(noCaret.linkDisabled, true);
  assert.equal(noCaret.secretDisabled, true);
  const disabledLinkButton = await rect("#insertLinkBtn");
  await movePointer(disabledLinkButton.cx, disabledLinkButton.cy, 2);
  await clickPoint(disabledLinkButton.cx, disabledLinkButton.cy);
  await sleep(120);
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkPopover"))`), false);
  assert.equal(await evaluate(`document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length`), 0);

  const originalText = await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    if (!editor) throw new Error("missing lead paragraph");
    editor.focus();
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode();
    if (!text) throw new Error("missing lead text");
    const range = document.createRange();
    range.setStart(text, 8);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await waitFor(`document.getElementById("insertLinkBtn")?.disabled === false`, { label: "insert-link enabled by caret" });
  await sleep(100);
  const linkButton = await rect("#insertLinkBtn");
  await movePointer(linkButton.cx, linkButton.cy, 2);
  await clickPoint(linkButton.cx, linkButton.cy);
  await waitFor(`Boolean(document.getElementById("insertLinkPopover")) && !document.getElementById("insertLinkPopover").hidden`, {
    label: "caret insert-link form",
  });
  await sleep(160);

  const caretOpen = await evaluate(`(() => {
    const popover = document.getElementById("insertLinkPopover");
    const draft = document.querySelector("#blocks a.wikilink[data-insert-link-draft]");
    const label = document.getElementById("insertLinkLabelInput");
    const target = document.getElementById("insertLinkInput");
    if (!popover || !draft) return null;
    const pr = popover.getBoundingClientRect();
    const dr = draft.getBoundingClientRect();
    return {
      className: popover.className,
      label: label?.value,
      target: target?.value,
      focused: document.activeElement?.id,
      draftCount: document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length,
      draftText: draft.textContent,
      draftTarget: draft.dataset.link,
      draftMarker: draft.getAttribute("data-insert-link-draft"),
      draftHref: draft.getAttribute("href"),
      draftEditable: draft.getAttribute("contenteditable"),
      ledeText: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      gap: Math.round((pr.top - dr.bottom) * 100) / 100,
      leftDelta: Math.round((pr.left - dr.left) * 100) / 100,
      expanded: document.getElementById("insertLinkBtn")?.getAttribute("aria-expanded"),
    };
  })()`);
  assert.ok(caretOpen, "caret should create a real draft link");
  assert.equal(caretOpen.className, "popover link-edit-form");
  assert.equal(caretOpen.label, "链接");
  assert.equal(caretOpen.target, "");
  assert.equal(caretOpen.focused, "insertLinkInput");
  assert.equal(caretOpen.draftCount, 1);
  assert.equal(caretOpen.draftText, "链接");
  assert.equal(caretOpen.draftTarget, "");
  assert.equal(caretOpen.draftMarker, "true");
  assert.equal(caretOpen.draftHref, null);
  assert.equal(caretOpen.draftEditable, null);
  assert.equal(caretOpen.ledeText, `${originalText.slice(0, 8)}链接${originalText.slice(8)}`);
  assert.ok(Math.abs(caretOpen.gap - 10) <= 1.5, `caret draft form gap was ${caretOpen.gap}`);
  assert.ok(Math.abs(caretOpen.leftDelta) <= 1.5, `caret draft form left delta was ${caretOpen.leftDelta}`);
  assert.equal(caretOpen.expanded, "true");

  // Both fields mirror into the placeholder live while the form is composing.
  await setInput("#insertLinkLabelInput", "我的链接");
  await waitFor(`document.querySelector("#blocks a.wikilink[data-insert-link-draft]")?.textContent === "我的链接"`, {
    label: "draft label follows 文本 input",
  });
  assert.equal(
    await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent ?? ""`),
    `${originalText.slice(0, 8)}我的链接${originalText.slice(8)}`,
  );
  await setInput("#insertLinkInput", "可信，才值得被检索");
  await waitFor(`document.querySelector("#blocks a.wikilink[data-insert-link-draft]")?.dataset.link === "可信，才值得被检索"`, {
    label: "draft target follows 链接 input",
  });
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkSuggestions"))`), true, "search popup opens for the typed target");

  // The first Esc only closes the suggestion layer; the second removes the
  // draft and restores both the original body text and the editor caret.
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkSuggestions")`, { label: "caret form first Esc" });
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkPopover"))`), true);
  assert.equal(await evaluate(`document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length`), 1);
  await keydown("#insertLinkInput", "Escape");
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "caret form closed on second Esc" });
  const afterCancel = await evaluate(`(() => {
    const selection = window.getSelection();
    return {
      draftCount: document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length,
      linkCount: document.querySelectorAll("#blocks a.wikilink").length,
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      activeEditable: Boolean(document.activeElement?.closest?.("#blocks [contenteditable='true']")),
      collapsed: Boolean(selection?.isCollapsed),
      expanded: document.getElementById("insertLinkBtn")?.getAttribute("aria-expanded"),
    };
  })()`);
  assert.equal(afterCancel.draftCount, 0);
  assert.equal(afterCancel.linkCount, 1);
  assert.equal(afterCancel.text, originalText);
  assert.equal(afterCancel.activeEditable, true);
  assert.equal(afterCancel.collapsed, true);
  assert.equal(afterCancel.expanded, "false");

  // Clicking the toolbar insert button again is also a cancel path: it closes
  // the form, removes the draft and restores editor focus/caret.
  await waitFor(`document.getElementById("insertLinkBtn")?.disabled === false`, { label: "insert-link enabled after cancel" });
  await evaluate(`document.getElementById("insertLinkBtn").click()`);
  await waitFor(`Boolean(document.getElementById("insertLinkPopover")) && !document.getElementById("insertLinkPopover").hidden`, {
    label: "caret link reopened for toolbar toggle",
  });
  await sleep(80);
  assert.equal(await evaluate(`document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length`), 1);
  const toggleLinkButton = await rect("#insertLinkBtn");
  await movePointer(toggleLinkButton.cx, toggleLinkButton.cy, 2);
  await clickPoint(toggleLinkButton.cx, toggleLinkButton.cy);
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "second toolbar click removed the link form" });
  await sleep(120);
  const afterLinkToggle = await evaluate(`(() => {
    const selection = window.getSelection();
    return {
      draftCount: document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length,
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      activeEditable: Boolean(document.activeElement?.closest?.("#blocks [contenteditable='true']")),
      collapsed: Boolean(selection?.isCollapsed),
      expanded: document.getElementById("insertLinkBtn")?.getAttribute("aria-expanded"),
    };
  })()`);
  assert.equal(afterLinkToggle.draftCount, 0);
  assert.equal(afterLinkToggle.text, originalText);
  assert.equal(afterLinkToggle.activeEditable, true);
  assert.equal(afterLinkToggle.collapsed, true);
  assert.equal(afterLinkToggle.expanded, "false");

  // Reopen at the same caret: an empty target is rejected, then a target
  // confirms the draft in place and leaves the display text independent.
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    editor.focus();
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(text, 8);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await waitFor(`document.getElementById("insertLinkBtn")?.disabled === false`, { label: "insert-link enabled again" });
  await evaluate(`document.getElementById("insertLinkBtn").click()`);
  await waitFor(`!document.getElementById("insertLinkPopover")?.hidden`, { label: "caret insert form reopened" });
  await sleep(80);
  await evaluate(`document.getElementById("insertLinkConfirm").click()`);
  await waitFor(`!document.getElementById("insertLinkError")?.hidden`, { label: "empty insert target error" });
  assert.equal(await evaluate(`document.getElementById("insertLinkError")?.textContent?.trim()`), "请选择或输入要链接到的笔记");
  assert.equal(await evaluate(`Boolean(document.getElementById("insertLinkPopover"))`), true);
  assert.equal(await evaluate(`document.activeElement?.id`), "insertLinkInput");
  await setInput("#insertLinkLabelInput", "我的链接");
  await setInput("#insertLinkInput", "可信，才值得被检索");
  await waitFor(`document.querySelector("#blocks a.wikilink[data-insert-link-draft]")?.textContent === "我的链接" && document.querySelector("#blocks a.wikilink[data-insert-link-draft]")?.dataset.link === "可信，才值得被检索"`, {
    label: "draft live values before confirmation",
  });
  await waitFor(`document.getElementById("insertLinkConfirm")?.disabled === false`, { label: "insert target loading settled" });
  await evaluate(`document.getElementById("insertLinkConfirm").click()`);
  await waitFor(`!document.getElementById("insertLinkPopover")`, { label: "caret insert link confirmed" });
  const confirmed = await evaluate(`(() => {
    const draft = document.querySelector("#blocks a.wikilink[data-insert-link-draft]");
    const link = [...document.querySelectorAll("#blocks a.wikilink")].find((entry) => entry.textContent?.trim() === "我的链接");
    return {
      draftCount: document.querySelectorAll("#blocks a.wikilink[data-insert-link-draft]").length,
      linkCount: document.querySelectorAll("#blocks a.wikilink").length,
      link: link ? { text: link.textContent?.trim(), target: link.dataset.link } : null,
      text: document.querySelector("#blocks .doc-lede")?.textContent ?? "",
      draftExists: Boolean(draft),
    };
  })()`);
  assert.equal(confirmed.draftCount, 0);
  assert.equal(confirmed.draftExists, false);
  assert.equal(confirmed.linkCount, 2);
  assert.deepEqual(confirmed.link, { text: "我的链接", target: "可信，才值得被检索" });
  assert.equal(confirmed.text, `${originalText.slice(0, 8)}我的链接${originalText.slice(8)}`);
  await assertNoRuntimeErrors();
});

test("edit-link form mirrors text and target live, cancels back, and has no clear or cancel controls", async () => {
  await gotoFresh();
  await enterEdit();
  await openFormFromHover();
  const initial = await evaluate(`(() => ({
    className: document.getElementById("editLinkPopover")?.className,
    clearCount: document.querySelectorAll("#editLinkPopover .remote-search-clear").length + document.querySelectorAll(".remote-search-clear").length,
    saveClass: document.getElementById("editLinkSave")?.className,
    actions: [...document.querySelectorAll("#editLinkPopover .link-edit-actions button")].map((button) => button.textContent?.trim()),
    savePrimary: getComputedStyle(document.getElementById("editLinkSave")).backgroundColor,
    label: document.getElementById("editLinkLabelInput")?.value,
    target: document.getElementById("editLinkTargetInput")?.value,
  }))()`);
  assert.equal(initial.className, "popover link-edit-form");
  assert.equal(initial.clearCount, 0);
  assert.match(initial.saveClass, /is-primary/);
  assert.deepEqual(initial.actions, ["确定"]);
  assert.notEqual(initial.savePrimary, "rgba(0, 0, 0, 0)");
  assert.equal(initial.label, LINK_TEXT);
  assert.equal(initial.target, LINK_TEXT);

  await setInput("#editLinkLabelInput", "临时文案");
  await waitFor(`document.querySelector("#blocks a.wikilink")?.textContent === "临时文案"`, { label: "edit form live label" });
  await setInput("#editLinkTargetInput", "桌面端改版");
  await waitFor(`document.querySelector("#blocks a.wikilink")?.dataset.link === "桌面端改版"`, { label: "edit form live target" });
  assert.equal(await evaluate(`document.querySelector("#blocks a.wikilink")?.textContent`), "临时文案");

  // Outside pointerdown cancels the live draft and restores both original fields.
  await evaluate(`document.querySelector(".doc-title").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1 }))`);
  await waitFor(`!document.getElementById("editLinkPopover")`, { label: "edit form cancelled" });
  const restored = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return { text: link?.textContent, target: link?.dataset.link };
  })()`);
  assert.deepEqual(restored, { text: LINK_TEXT, target: LINK_TEXT });

  // Confirming keeps the new live values and writes them into the note.
  await openFormFromHover();
  await setInput("#editLinkLabelInput", "确定文案");
  await setInput("#editLinkTargetInput", "桌面端改版");
  await waitFor(`document.querySelector("#blocks a.wikilink")?.dataset.link === "桌面端改版"`, { label: "second live target" });
  await evaluate(`document.getElementById("editLinkLabelInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1 }))`);
  await waitFor(`!document.getElementById("editLinkSuggestions")`, { label: "dismiss list before save" });
  await evaluate(`document.getElementById("editLinkSave").click()`);
  await waitFor(`!document.getElementById("editLinkPopover")`, { label: "edit form saved" });
  const saved = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return { text: link?.textContent, target: link?.dataset.link };
  })()`);
  assert.deepEqual(saved, { text: "确定文案", target: "桌面端改版" });
  await assertNoRuntimeErrors();
});

test("wikilinks and inline encryption use the token colors, no underline, label typing stays inside and boundary typing outside", async () => {
  await gotoFresh();
  await enterEdit();
  await evaluate(`document.documentElement.dataset.theme = "light"`);
  await sleep(160);
  const readStyle = () =>
    evaluate(`(() => {
      const link = document.querySelector("#blocks a.wikilink");
      const ls = getComputedStyle(link);
      const icon = link?.querySelector(".rt-entity-icon");
      const field = document.querySelector("#blocks .vein-secret-field");
      const fs = field ? getComputedStyle(field) : null;
      const mark = field?.querySelector(".vein-secret-mark");
      const markStyle = mark ? getComputedStyle(mark) : null;
      return {
        linkColor: ls.color,
        linkDecoration: ls.textDecorationLine,
        linkBackground: ls.backgroundColor,
        linkRadius: ls.borderRadius,
        linkPaddingLeft: ls.paddingLeft,
        iconDisplay: icon ? getComputedStyle(icon).display : null,
        iconWidth: icon ? Math.round(icon.getBoundingClientRect().width) : null,
        iconOpacity: icon ? getComputedStyle(icon).opacity : null,
        fieldColor: fs?.color,
        fieldDecoration: fs?.textDecorationLine,
        fieldBackground: fs?.backgroundColor,
        fieldRadius: fs?.borderRadius,
        fieldPaddingLeft: fs?.paddingLeft,
        fieldBoxShadow: fs?.boxShadow,
        fieldCursor: fs?.cursor,
        fieldCaretColor: fs?.caretColor,
        markDisplay: markStyle?.display ?? null,
        markWidth: mark ? Math.round(mark.getBoundingClientRect().width) : null,
        markOpacity: markStyle?.opacity ?? null,
      };
    })()`);
  let style = await readStyle();
  assert.equal(style.linkColor, "rgb(31, 111, 235)");
  assert.equal(style.linkDecoration, "none");
  assert.match(style.linkBackground, /^(?:color\(srgb .+ \/ 0\.08\)|rgba\(31, 111, 235, 0\.08\))$/);
  assert.equal(style.linkRadius, "6px");
  assert.equal(style.linkPaddingLeft, "6.16px");
  assert.equal(style.iconDisplay, "inline-block");
  assert.ok(style.iconWidth >= 10, `link glyph should be visible, got ${style.iconWidth}px`);
  assert.equal(style.iconOpacity, "0.78");
  const linkBox = await rect("#blocks a.wikilink");
  await movePointer(linkBox.cx, linkBox.cy, 2);
  await sleep(220);
  style = await readStyle();
  assert.match(style.linkBackground, /^(?:color\(srgb .+ \/ 0\.14\)|rgba\(31, 111, 235, 0\.14\))$/);
  assert.equal(style.linkDecoration, "none");
  await movePointer(40, 700, 3);
  await sleep(220);

  // Add a real encrypted field to the lead paragraph without needing the native backend.
  const payload = Buffer.from(
    '{"v":1,"id":"sec_tail_ui","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    const field = document.createElement("span");
    field.className = "vein-secret-field";
    field.dataset.secret = ${JSON.stringify(payload)};
    const mark = document.createElement("span");
    mark.className = "vein-secret-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.setAttribute("contenteditable", "false");
    const label = document.createElement("span");
    label.className = "vein-secret-label";
    label.textContent = "敏感字段";
    field.append(mark, label);
    editor.textContent = "前文 ";
    editor.append(field, document.createTextNode(" 后文"));
    editor.focus();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector("#blocks .vein-secret-field .vein-secret-label"))`, { label: "tail test secret field" });
  style = await readStyle();
  assert.equal(style.fieldColor, "rgb(220, 38, 38)");
  assert.equal(style.fieldDecoration, "none");
  assert.match(style.fieldBackground, /^(?:color\(srgb .+ \/ 0\.07\)|rgba\(220, 38, 38, 0\.07\))$/);
  assert.equal(style.fieldRadius, "6px");
  assert.equal(style.fieldPaddingLeft, "6.16px");
  assert.notEqual(style.fieldBoxShadow, "none");
  assert.equal(style.markDisplay, "inline-block");
  assert.ok(style.markWidth >= 10, `lock glyph should be visible, got ${style.markWidth}px`);
  assert.equal(style.markOpacity, "0.82");
  const restingFieldBackground = style.fieldBackground;
  const restingFieldShadow = style.fieldBoxShadow;
  const fieldBox = await rect("#blocks .vein-secret-field");
  await movePointer(fieldBox.cx, fieldBox.cy, 2);
  await sleep(220);
  style = await readStyle();
  assert.notEqual(style.fieldBackground, restingFieldBackground, "hover deepens the capsule tint");
  assert.notEqual(style.fieldBoxShadow, restingFieldShadow, "hover strengthens the inset ring");
  assert.equal(style.markOpacity, "1");
  assert.equal(style.fieldDecoration, "none");
  await movePointer(40, 700, 3);
  await sleep(220);

  // Link label tail (inside the anchor) extends its label; the parent boundary
  // immediately after the link stays outside the anchor.
  const linkTail = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    link.closest('[contenteditable="true"]').focus();
    return { inside: Boolean(selection.anchorNode?.parentElement?.closest?.("a.wikilink")) };
  })()`);
  assert.equal(linkTail.inside, true);
  await send("Input.insertText", { text: " 123 456" });
  await sleep(160);
  const afterLinkTail = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const next = link.nextSibling;
    return {
      text: link.textContent,
      next: next?.nodeType === Node.TEXT_NODE ? next.nodeValue : null,
      parent: link.parentElement?.textContent,
    };
  })()`);
  assert.equal(afterLinkTail.text, `${LINK_TEXT} 123 456`, "typing inside the link tail extends its label");
  assert.equal(afterLinkTail.next, " 与普通文本。", "link tail typing must not insert outside text");
  assert.equal(
    await evaluate(`document.querySelector("#blocks a.wikilink")?.dataset.link`),
    LINK_TEXT,
    "editing link label text keeps its link target",
  );
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const parent = link.parentNode;
    const range = document.createRange();
    range.setStart(parent, Array.prototype.indexOf.call(parent.childNodes, link) + 1);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    link.closest('[contenteditable="true"]').focus();
  })()`);
  await send("Input.insertText", { text: " 789" });
  await sleep(160);
  const afterLinkBoundary = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const next = link.nextSibling;
    return { text: link.textContent, next: next?.nodeType === Node.TEXT_NODE ? next.nodeValue : null, parent: link.parentElement?.textContent };
  })()`);
  assert.equal(afterLinkBoundary.text, `${LINK_TEXT} 123 456`, "typing at outside boundary must not touch link label");
  assert.equal(afterLinkBoundary.next, " 789 与普通文本。", "boundary typing must land in text after the link");

  // Typing in the middle of the link label still edits that label inline.
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    link.closest('[contenteditable="true"]').focus();
  })()`);
  await send("Input.insertText", { text: "X" });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.textContent.includes("X")`, { label: "link middle inline edit" });
  assert.equal(await evaluate(`document.querySelector("#blocks a.wikilink")?.dataset.link`), LINK_TEXT);

  // Encrypted label tail (inside the label) and parent boundary after the field.
  await evaluate(`(() => {
    const label = document.querySelector("#blocks .vein-secret-label");
    const text = window.__veinTextNode(label);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector("#blocks .doc-lede").focus();
  })()`);
  await send("Input.insertText", { text: " 456" });
  await sleep(160);
  const afterSecretTail = await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const label = field?.querySelector(".vein-secret-label");
    return { label: label?.textContent, parent: field?.parentElement?.textContent, next: field?.nextSibling?.nodeType === Node.TEXT_NODE ? field.nextSibling.nodeValue : null };
  })()`);
  assert.equal(afterSecretTail.label, "敏感字段 456", "typing inside encrypted label tail extends its label");
  assert.equal(afterSecretTail.next, " 后文", "encrypted label tail typing must not insert outside text");
  assert.ok(afterSecretTail.parent?.includes("敏感字段 456 后文"), afterSecretTail.parent);
  await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const parent = field.parentNode;
    const range = document.createRange();
    range.setStart(parent, Array.prototype.indexOf.call(parent.childNodes, field) + 1);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector("#blocks .doc-lede").focus();
  })()`);
  await send("Input.insertText", { text: " 789" });
  await sleep(160);
  const afterSecretBoundary = await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    return { label: field?.querySelector(".vein-secret-label")?.textContent, parent: field?.parentElement?.textContent };
  })()`);
  assert.equal(afterSecretBoundary.label, "敏感字段 456", "typing at outside boundary must not touch encrypted label");
  assert.ok(afterSecretBoundary.parent?.includes("敏感字段 456 789 后文"), afterSecretBoundary.parent);
  await evaluate(`(() => {
    const label = document.querySelector("#blocks .vein-secret-label");
    const text = window.__veinTextNode(label);
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector("#blocks .doc-lede").focus();
  })()`);
  await send("Input.insertText", { text: "X" });
  await waitFor(`document.querySelector("#blocks .vein-secret-label")?.textContent.includes("X")`, { label: "secret label middle edit" });
  assert.equal(await evaluate(`document.querySelector("#blocks .vein-secret-label")?.textContent`), "敏感X字段 456");

  // The caret is still inside the label, so the capsule stays in its active
  // edit state; leaving the entity restores the resting token colour.
  assert.equal(
    await evaluate(`document.querySelector("#blocks .vein-secret-field")?.getAttribute("data-rt-editing")`),
    "1",
  );
  await evaluate(`document.documentElement.dataset.theme = "dark"`);
  await sleep(160);
  let darkStyle = await readStyle();
  assert.equal(darkStyle.linkColor, "rgb(122, 170, 255)");
  assert.equal(darkStyle.linkDecoration, "none");
  assert.equal(darkStyle.fieldColor, "rgb(255, 128, 128)");
  assert.equal(darkStyle.fieldDecoration, "none");
  assert.match(darkStyle.fieldBackground, /^(?:color\(srgb .+ \/ 0\.15\)|rgba\(242, 90, 90, 0\.15\))$/);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.focus();
  })()`);
  await sleep(220);
  assert.equal(
    await evaluate(`document.querySelector("#blocks .vein-secret-field")?.getAttribute("data-rt-editing")`),
    null,
  );
  darkStyle = await readStyle();
  assert.equal(darkStyle.linkColor, "rgb(122, 170, 255)");
  assert.equal(darkStyle.fieldColor, "rgb(242, 90, 90)");
  assert.match(darkStyle.fieldBackground, /^(?:color\(srgb .+ \/ 0\.07\)|rgba\(242, 90, 90, 0\.07\))$/);
  assert.equal(darkStyle.fieldDecoration, "none");
  await assertNoRuntimeErrors();
});

test("Chinese IME composition inside wikilink and encrypted labels stays inside, and at outside boundaries stays outside", async () => {
  await gotoFresh();
  await enterEdit();
  const payload = Buffer.from(
    '{"v":1,"id":"sec_ime_tail_ui","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    const field = document.createElement("span");
    field.className = "vein-secret-field";
    field.dataset.secret = ${JSON.stringify(payload)};
    const mark = document.createElement("span");
    mark.className = "vein-secret-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.setAttribute("contenteditable", "false");
    const label = document.createElement("span");
    label.className = "vein-secret-label";
    label.textContent = "敏感字段";
    field.append(mark, label);
    editor.textContent = "前文 ";
    editor.append(field, document.createTextNode(" 后文"));
    editor.focus();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector("#blocks .vein-secret-field .vein-secret-label"))`, {
    label: "IME tail test secret field",
  });

  const ime = async (text) => {
    await send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    await sleep(110);
  };
  const commit = async (text) => {
    await send("Input.insertText", { text });
    await sleep(150);
  };
  const readLink = () =>
    evaluate(`(() => {
      const link = document.querySelector("#blocks a.wikilink");
      const selection = window.getSelection();
      return {
        label: link?.textContent,
        target: link?.dataset.link,
        next: link?.nextSibling?.nodeType === Node.TEXT_NODE ? link.nextSibling.nodeValue : null,
        parent: link?.closest('[contenteditable="true"]')?.textContent,
        selectionInLink: Boolean(selection?.anchorNode?.parentElement?.closest?.("a.wikilink")),
      };
    })()`);
  const readField = () =>
    evaluate(`(() => {
      const field = document.querySelector("#blocks .vein-secret-field");
      const selection = window.getSelection();
      return {
        label: field?.querySelector(".vein-secret-label")?.textContent,
        secret: field?.dataset.secret,
        next: field?.nextSibling?.nodeType === Node.TEXT_NODE ? field.nextSibling.nodeValue : null,
        parent: field?.parentElement?.textContent,
        selectionInField: Boolean(selection?.anchorNode?.parentElement?.closest?.(".vein-secret-field")),
      };
    })()`);

  // Link label tail: composition happens inside the label when the caret is
  // visibly inside the capsule, extending its label while keeping its target.
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const editor = link.closest('[contenteditable="true"]');
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    editor.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("zhong");
  const linkComposing = await readLink();
  assert.equal(linkComposing.label, `${LINK_TEXT}zhong`, "link label absorbs IME preedit when caret is inside it");
  assert.equal(linkComposing.next, " 与普通文本。", "link tail IME preedit must not leak into following text");
  assert.equal(linkComposing.selectionInLink, true, "preedit caret stays inside the link");
  await commit("中");
  await ime("wen");
  await commit("文");
  await ime("，");
  await commit("，");
  const linkAfterTail = await readLink();
  assert.equal(linkAfterTail.label, `${LINK_TEXT}中文，`);
  assert.equal(linkAfterTail.target, LINK_TEXT);
  assert.equal(linkAfterTail.next, " 与普通文本。");
  assert.ok(linkAfterTail.parent?.includes(`${LINK_TEXT}中文， 与普通文本。`), linkAfterTail.parent);
  assert.equal(linkAfterTail.parent?.includes("\u200b"), false, "zero-width caret anchor must not persist");

  // The parent boundary immediately after the link is outside the label and
  // must escape to the ordinary text after it.
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const parent = link.parentNode;
    const range = document.createRange();
    range.setStart(parent, Array.prototype.indexOf.call(parent.childNodes, link) + 1);
    range.collapse(true);
    link.closest('[contenteditable="true"]').focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("hao");
  await commit("好");
  const linkAfterBoundary = await readLink();
  assert.equal(linkAfterBoundary.label, `${LINK_TEXT}中文，`);
  assert.ok(linkAfterBoundary.parent?.includes(`${LINK_TEXT}中文，好 与普通文本。`), linkAfterBoundary.parent);

  // A caret at offset 0 of the following text node is the same Chromium
  // boundary and must escape instead of composing inside the link.
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const next = link.nextSibling;
    if (!next || next.nodeType !== Node.TEXT_NODE) throw new Error("missing text node after link");
    const range = document.createRange();
    range.setStart(next, 0);
    range.collapse(true);
    link.closest('[contenteditable="true"]').focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("qian");
  const linkComposingAtNextText = await readLink();
  assert.equal(linkComposingAtNextText.label, `${LINK_TEXT}中文，`, "text-node boundary must not absorb preedit");
  assert.equal(linkComposingAtNextText.next?.replaceAll("\u200b", ""), "qian");
  assert.equal(linkComposingAtNextText.selectionInLink, false);
  await commit("前");
  const linkAfterNextText = await readLink();
  assert.equal(linkAfterNextText.label, `${LINK_TEXT}中文，`);
  assert.ok(linkAfterNextText.parent?.includes(`${LINK_TEXT}中文，前好 与普通文本。`), linkAfterNextText.parent);

  // Encrypted field label tail: composition extends its display label while
  // keeping the payload attached; outside boundaries stay outside.
  await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const label = field.querySelector(".vein-secret-label");
    const text = window.__veinTextNode(label);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    document.querySelector("#blocks .doc-lede").focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("ni");
  const fieldComposing = await readField();
  assert.equal(fieldComposing.label, "敏感字段ni", "encrypted label absorbs preedit when caret is inside label");
  assert.equal(fieldComposing.secret, payload, "encrypted payload must stay attached to the field");
  assert.equal(fieldComposing.next, " 后文", "field tail preedit must not leak into following text");
  assert.equal(fieldComposing.selectionInField, true, "preedit caret sits inside the field");
  await commit("你");
  await ime("hao");
  await commit("好");
  await ime("，");
  await commit("，");
  await ime("shi");
  await commit("世");
  await ime("jie");
  await commit("界");
  const fieldAfterTail = await readField();
  assert.equal(fieldAfterTail.label, "敏感字段你好，世界");
  assert.equal(fieldAfterTail.secret, payload);
  assert.equal(fieldAfterTail.next, " 后文");
  assert.ok(fieldAfterTail.parent?.includes("前文 敏感字段你好，世界 后文"), fieldAfterTail.parent);
  assert.equal(fieldAfterTail.parent?.includes("\u200b"), false, "zero-width caret anchor must not persist");

  // Parent boundary immediately after the field.
  await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const parent = field.parentNode;
    const range = document.createRange();
    range.setStart(parent, Array.prototype.indexOf.call(parent.childNodes, field) + 1);
    range.collapse(true);
    document.querySelector("#blocks .doc-lede").focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("xia");
  await commit("下");
  const fieldAfterBoundary = await readField();
  assert.equal(fieldAfterBoundary.label, "敏感字段你好，世界");
  assert.equal(fieldAfterBoundary.secret, payload);
  assert.ok(fieldAfterBoundary.parent?.includes("敏感字段你好，世界下 后文"), fieldAfterBoundary.parent);

  // Text-node offset 0 immediately after the encrypted field.
  await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const next = field.nextSibling;
    if (!next || next.nodeType !== Node.TEXT_NODE) throw new Error("missing text node after field");
    const range = document.createRange();
    range.setStart(next, 0);
    range.collapse(true);
    document.querySelector("#blocks .doc-lede").focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("qian");
  const fieldComposingAtNextText = await readField();
  assert.equal(fieldComposingAtNextText.label, "敏感字段你好，世界", "field text-node boundary must not absorb preedit");
  assert.equal(fieldComposingAtNextText.secret, payload);
  assert.equal(fieldComposingAtNextText.next?.replaceAll("\u200b", ""), "qian");
  assert.equal(fieldComposingAtNextText.selectionInField, false);
  await commit("前");
  const fieldAfterNextText = await readField();
  assert.equal(fieldAfterNextText.label, "敏感字段你好，世界");
  assert.equal(fieldAfterNextText.secret, payload);
  assert.ok(fieldAfterNextText.parent?.includes("敏感字段你好，世界前下 后文"), fieldAfterNextText.parent);

  // Mid-label composition still edits the label inline for both element types.
  await evaluate(`(() => {
    const field = document.querySelector("#blocks .vein-secret-field");
    const label = field.querySelector(".vein-secret-label");
    const text = window.__veinTextNode(label);
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    document.querySelector("#blocks .doc-lede").focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("hao");
  await commit("好");
  assert.equal((await readField()).label, "敏感好字段你好，世界");

  // Task and list items share the same inside-label composition behavior for
  // link tails, and outside-boundary composition stays outside (checked below).
  await evaluate(`(() => {
    const task = document.querySelector("#blocks .task-list .task-text");
    if (!task) throw new Error("missing task fixture");
    task.innerHTML = '待办尾部 <a class="wikilink" data-link="id:01MB161NNTAT6X5NQHW8S7CXP9">任务链接</a> 后文';
    task.focus();
    task.dispatchEvent(new Event("input", { bubbles: true }));
    const link = task.querySelector("a.wikilink");
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("zhong");
  const taskComposing = await evaluate(`(() => {
    const task = document.querySelector("#blocks .task-list .task-text");
    const link = task?.querySelector("a.wikilink");
    const selection = window.getSelection();
    return {
      label: link?.textContent,
      next: link?.nextSibling?.nodeType === Node.TEXT_NODE ? link.nextSibling.nodeValue : null,
      selectionInLink: Boolean(selection?.anchorNode?.parentElement?.closest?.("a.wikilink")),
    };
  })()`);
  assert.equal(taskComposing.label, "任务链接zhong");
  assert.equal(taskComposing.next, " 后文");
  assert.equal(taskComposing.selectionInLink, true);
  await commit("中");
  const taskAfter = await evaluate(`(() => {
    const task = document.querySelector("#blocks .task-list .task-text");
    const link = task?.querySelector("a.wikilink");
    return link?.textContent === "任务链接中" && link.nextSibling?.nodeValue === " 后文" && link.dataset.link === "id:01MB161NNTAT6X5NQHW8S7CXP9";
  })()`);
  assert.equal(taskAfter, true, "task link tail composition must extend the label and keep its target");

  await evaluate(`(() => {
    const item = document.querySelector("#blocks .block-list-item");
    if (!item) throw new Error("missing list fixture");
    item.innerHTML = '列表尾部 <a class="wikilink" data-link="id:01MB161NNTAT6X5NQHW8S7CXP9">列表链接</a> 后文';
    item.focus();
    item.dispatchEvent(new Event("input", { bubbles: true }));
    const link = item.querySelector("a.wikilink");
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("wen");
  const listComposing = await evaluate(`(() => {
    const item = document.querySelector("#blocks .block-list-item");
    const link = item?.querySelector("a.wikilink");
    const selection = window.getSelection();
    return {
      label: link?.textContent,
      next: link?.nextSibling?.nodeType === Node.TEXT_NODE ? link.nextSibling.nodeValue : null,
      selectionInLink: Boolean(selection?.anchorNode?.parentElement?.closest?.("a.wikilink")),
    };
  })()`);
  assert.equal(listComposing.label, "列表链接wen");
  assert.equal(listComposing.next, " 后文");
  assert.equal(listComposing.selectionInLink, true);
  await commit("文");
  const listAfter = await evaluate(`(() => {
    const item = document.querySelector("#blocks .block-list-item");
    const link = item?.querySelector("a.wikilink");
    return link?.textContent === "列表链接文" && link.nextSibling?.nodeValue === " 后文" && link.dataset.link === "id:01MB161NNTAT6X5NQHW8S7CXP9";
  })()`);
  assert.equal(listAfter, true, "list link tail composition must extend the label and keep its target");

  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    link.closest('[contenteditable="true"]').focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("hao");
  await commit("好");
  const linkMiddle = await readLink();
  assert.equal(linkMiddle.label, "可信好，才值得被检索中文，");
  assert.equal(linkMiddle.target, LINK_TEXT);

  // A wrapped inline label followed by text at offset 0 must still resolve the
  // real trailing link inside the wrapper.
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const parent = link.parentNode;
    const strong = document.createElement("strong");
    parent.insertBefore(strong, link);
    strong.appendChild(link);
    link.closest('[contenteditable="true"]').dispatchEvent(new Event("input", { bubbles: true }));
    const next = strong.nextSibling;
    if (!next || next.nodeType !== Node.TEXT_NODE) throw new Error("missing text node after wrapped link");
    const range = document.createRange();
    range.setStart(next, 0);
    range.collapse(true);
    link.closest('[contenteditable="true"]').focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await ime("wai");
  const wrappedComposing = await readLink();
  assert.equal(wrappedComposing.label, "可信好，才值得被检索中文，");
  await commit("外");
  const wrappedAfter = await readLink();
  assert.equal(wrappedAfter.label, "可信好，才值得被检索中文，");
  assert.ok(wrappedAfter.parent?.includes("可信好，才值得被检索中文，外"), wrappedAfter.parent);
  await assertNoRuntimeErrors();
});

test("delayed Chinese IME composition records one edit and undo keeps the direct input before it", async () => {
  await gotoFresh();
  await enterEdit();
  await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const text = window.__veinTextNode(link);
    const range = document.createRange();
    range.setStart(text, text.nodeValue.length);
    range.collapse(true);
    link.closest('[contenteditable="true"]').focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  // Direct input is still inside its 750 ms history grouping window when the
  // Chinese composition begins. Pausing over the group timer must not promote
  // the pinyin preedit into an undo snapshot.
  await send("Input.insertText", { text: "X" });
  await sleep(80);
  await send("Input.imeSetComposition", {
    text: "zhong",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await sleep(950);
  const composing = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return {
      label: link?.textContent,
      parent: link?.closest('[contenteditable="true"]')?.textContent,
    };
  })()`);
  assert.equal(composing.label, `${LINK_TEXT}Xzhong`, "composition inside link tail extends the link label");
  assert.ok(composing.parent?.includes(`${LINK_TEXT}Xzhong 与普通文本。`), composing.parent);
  await send("Input.insertText", { text: "中" });
  await sleep(160);
  const committed = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return {
      label: link?.textContent,
      parent: link?.closest('[contenteditable="true"]')?.textContent,
    };
  })()`);
  assert.equal(committed.label, `${LINK_TEXT}X中`);
  assert.ok(committed.parent?.includes(`${LINK_TEXT}X中 与普通文本。`), committed.parent);

  await keydown(null, "z", { code: "KeyZ", ctrlKey: true });
  await waitFor(
    `document.querySelector("#blocks a.wikilink")?.textContent === ${JSON.stringify(`${LINK_TEXT}X`)}`,
    { label: "undo removes only the Chinese composition" },
  );
  const undone = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return {
      label: link?.textContent,
      parent: link?.closest('[contenteditable="true"]')?.textContent,
    };
  })()`);
  assert.equal(undone.label, `${LINK_TEXT}X`);
  assert.ok(undone.parent?.includes(`${LINK_TEXT}X 与普通文本。`), undone.parent);
  assert.equal(undone.parent?.includes("zhong"), false, "undo must not reveal the pinyin preedit");
  assert.equal(undone.parent?.includes(`${LINK_TEXT}X中`), false);
  await assertNoRuntimeErrors();
});

test("Enter inside a task wikilink keeps the link in the original item and leaves the next item empty", async () => {
  await gotoFresh();
  await enterEdit();
  await evaluate(`(() => {
    const task = document.querySelector("#blocks .task-list .task-text");
    if (!task) throw new Error("missing task item");
    task.focus();
    const range = document.createRange();
    range.selectNodeContents(task);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await send("Input.insertText", { text: " [[" });
  await waitFor(`Boolean(document.getElementById("wikiLinkMenu"))`, { label: "task wikilink completion menu" });
  await keydown(null, "Enter");
  await waitFor(`Boolean(document.querySelector("#blocks .task-list .task-text a.wikilink"))`, {
    label: "task wikilink inserted",
  });
  // Native notes use a stable id target; reproduce that exact data-link while
  // keeping the visible title, then put the caret inside the link at its end.
  const linked = await evaluate(`(() => {
    const task = document.querySelector("#blocks .task-list .task-text");
    const anchor = task.querySelector("a.wikilink");
    anchor.dataset.link = "id:01MB161NNTAT6X5NQHW8S7CXP9";
    anchor.textContent = "未命名笔记";
    task.focus();
    const range = document.createRange();
    range.setStart(anchor, anchor.childNodes.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return {
      count: document.querySelectorAll("#blocks .task-list .task-text").length,
      anchorCount: task.querySelectorAll("a.wikilink").length,
      startIsLink: range.startContainer === anchor,
    };
  })()`);
  assert.deepEqual(linked, { count: 3, anchorCount: 1, startIsLink: true });

  await keydown("#blocks .task-list .task-text", "Enter");
  await waitFor(`document.querySelectorAll("#blocks .task-list .task-text").length === 4`, {
    label: "task split after linked text",
  });
  await sleep(180);
  const split = await evaluate(`(() => {
    const tasks = [...document.querySelectorAll("#blocks .task-list .task-text")];
    return tasks.map((task) => ({
      html: task.innerHTML,
      text: task.textContent ?? "",
      linkCount: task.querySelectorAll("a.wikilink").length,
      linkLabel: task.querySelector("a.wikilink")?.textContent ?? "",
      linkTarget: task.querySelector("a.wikilink")?.dataset.link ?? "",
    }));
  })()`);
  assert.equal(split.length, 4);
  assert.equal(split[0].linkCount, 1);
  assert.equal(split[0].linkLabel, "未命名笔记");
  assert.equal(split[0].linkTarget, "id:01MB161NNTAT6X5NQHW8S7CXP9");
  assert.ok(split[0].text.includes("未命名笔记"));
  assert.equal(split[1].html, "<br>");
  assert.equal(split[1].text, "");
  assert.equal(split[1].linkCount, 0);
  assert.ok(split[2].text.includes("未完成的待办项"));
  assert.ok(split[3].text.includes("第三条待办"));
  assert.equal(split.some((task) => task.text.includes("id:01MB161NNTAT6X5NQHW8S7CXP9")), false);
  assert.equal(split[1].html.includes("wikilink"), false);
  await assertNoRuntimeErrors();
});

test("note-info selects portal to body, right-align the check, and settings match the design", async () => {
  const DESIGN_HINT = "四项彼此独立，可任意勾选；全不选为只读；读取与检索始终允许。勾选「加密」后，AI 才能使用加密内容。";
  await gotoFresh();
  await evaluate(`document.getElementById("moreBtn").click()`);
  await waitFor(`!document.getElementById("moreMenu")?.hidden`, { label: "note more menu" });
  await evaluate(`Array.from(document.querySelectorAll("#moreMenu .menu-item")).find((el) => el.textContent.includes("笔记信息与时效"))?.click()`);
  await waitFor(`Boolean(document.getElementById("infoModal")) && Boolean(document.getElementById("infoKindTrigger"))`, {
    label: "note info modal",
  });
  // Let the modal's pop-in animation settle before opening the anchored list,
  // as a normal user would; otherwise the captured trigger rect is scaled.
  await sleep(340);
  await evaluate(`document.getElementById("infoKindTrigger").click()`);
  await waitFor(`!document.getElementById("infoKindMenu")?.hidden`, { label: "note-info kind listbox" });
  await sleep(280);
  const info = await evaluate(`(() => {
    const trigger = document.getElementById("infoKindTrigger");
    const menu = document.getElementById("infoKindMenu");
    const modal = document.getElementById("infoModal");
    const selected = menu.querySelector('.info-select-option[aria-selected="true"]');
    const check = selected?.querySelector(".info-select-check");
    const label = selected?.querySelector(".info-select-option-text");
    const optionRect = selected.getBoundingClientRect();
    const checkRect = check.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const dialog = modal.querySelector(".info-modal");
    const dialogRect = dialog.getBoundingClientRect();
    const title = dialog.querySelector(".info-modal-title");
    const titleRect = title.getBoundingClientRect();
    const summary = document.getElementById("infoSummary");
    const summaryRect = summary.getBoundingClientRect();
    const save = dialog.querySelector('.info-actions button[type="submit"]');
    const saveRect = save.getBoundingClientRect();
    return {
      inset: {
        titleLeft: Math.round(titleRect.left - dialogRect.left),
        titleTop: Math.round(titleRect.top - dialogRect.top),
        fieldLeft: Math.round(summaryRect.left - dialogRect.left),
        fieldRight: Math.round(dialogRect.right - summaryRect.right),
        actionRight: Math.round(dialogRect.right - saveRect.right),
        actionBottom: Math.round(dialogRect.bottom - saveRect.bottom),
      },
      persistentMenusOnBody: ["infoKind", "infoStatus", "infoSupersededBy"].map(
        (id) => document.getElementById(id + "Menu")?.parentElement === document.body,
      ),
      menuInModal: modal.contains(menu),
      menuClass: menu.className,
      menuGap: Math.round((menuRect.top - triggerRect.bottom) * 100) / 100,
      optionClass: selected?.className,
      labelClass: label?.className,
      labelText: label?.textContent?.trim(),
      labelWidth: labelRect.width,
      oldCheck: Boolean(selected?.querySelector(".menu-check")),
      checkClass: check?.getAttribute("class") ?? "",
      checkRightGap: Math.round((optionRect.right - checkRect.right) * 100) / 100,
      checkBetweenLabelAndRightEdge: checkRect.left > labelRect.right && checkRect.left > optionRect.left + optionRect.width / 2,
    };
  })()`);
  assert.deepEqual(info.inset, { titleLeft: 24, titleTop: 24, fieldLeft: 24, fieldRight: 24, actionRight: 24, actionBottom: 24 });
  assert.deepEqual(info.persistentMenusOnBody, [true, true, true]);
  assert.equal(info.menuInModal, false);
  assert.equal(info.menuClass, "popover info-select-menu");
  assert.ok(info.menuGap >= 5 && info.menuGap <= 9, `info-select gap was ${info.menuGap}px`);
  assert.equal(info.optionClass, "info-select-option");
  assert.equal(info.labelClass, "info-select-option-text");
  assert.ok(info.labelText);
  assert.ok(info.labelWidth > 100, `info-select label column was only ${info.labelWidth}px`);
  assert.equal(info.oldCheck, false);
  assert.match(info.checkClass, /info-select-check/);
  assert.ok(info.checkRightGap >= 4 && info.checkRightGap <= 24, `info-select check right gap was ${info.checkRightGap}px`);
  assert.equal(info.checkBetweenLabelAndRightEdge, true, "the check should sit at the right edge, not after the label text");

  const nextOptionValue = await evaluate(`(() => {
    const option = document.querySelector('#infoKindMenu .info-select-option[aria-selected="false"]');
    if (!option) return null;
    const value = option.dataset.infoSelectValue;
    return { value, label: option.querySelector(".info-select-option-text")?.textContent?.trim() ?? "" };
  })()`);
  assert.ok(nextOptionValue, "the kind listbox must have another option to choose");
  const kindOption = await rect(`#infoKindMenu .info-select-option[data-info-select-value="${nextOptionValue.value}"]`);
  await movePointer(kindOption.cx, kindOption.cy, 2);
  await clickPoint(kindOption.cx, kindOption.cy);
  await waitFor(`document.getElementById("infoKindMenu")?.hidden === true`, { label: "info-select option commits" });
  const chosenKind = await evaluate(`(() => ({
    label: document.getElementById("infoKindValue")?.textContent?.trim() ?? document.getElementById("infoKindTrigger")?.textContent?.trim() ?? "",
    value: document.getElementById("infoKindValue")?.textContent?.trim() ?? "",
    modalOpen: Boolean(document.getElementById("infoModal")),
    activeTrigger: document.activeElement?.id,
  }))()`);
  assert.ok(chosenKind.modalOpen);
  // The chosen option label is rendered in the trigger. Different notes can
  // have different defaults; assert the selected trigger label equals the
  // option that was clicked.
  assert.match(chosenKind.label, new RegExp(nextOptionValue.label));

  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("AI 与 MCP"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("AI 与 MCP")`, {
    label: "MCP settings tab",
  });
  await sleep(360);
  await evaluate(`(() => {
    if (!document.getElementById("stdioModeSelectTrigger")) document.querySelector("#stdioCard .switch")?.click();
  })()`);
  await waitFor(`Boolean(document.getElementById("stdioModeSelectTrigger"))`, { label: "stdio write-permission select" });
  await evaluate(`(() => {
    if (!document.getElementById("httpWriteModeRow")) document.querySelector("#httpServiceCard .switch")?.click();
    if (!document.getElementById("httpsWriteModeRow")) document.querySelector("#httpsServiceCard .switch")?.click();
  })()`);
  await waitFor(`Boolean(document.getElementById("httpWriteModeRow")) && Boolean(document.getElementById("httpsWriteModeRow"))`, {
    label: "all MCP protocol cards expanded",
  });
  const hints = await evaluate(`(() => ({
    stdio: document.querySelector("#stdioModeRow .setting-copy p")?.textContent?.trim(),
    http: document.querySelector("#httpWriteModeRow .setting-copy p")?.textContent?.trim(),
    https: document.querySelector("#httpsWriteModeRow .setting-copy p")?.textContent?.trim(),
    oldSentencePresent: ["#stdioModeRow", "#httpWriteModeRow", "#httpsWriteModeRow"].some(
      (selector) => document.querySelector(selector + " .setting-copy p")?.textContent?.includes("勾选或取消任一项都只影响该项"),
    ),
  }))()`);
  assert.equal(hints.stdio, DESIGN_HINT);
  assert.equal(hints.http, DESIGN_HINT);
  assert.equal(hints.https, DESIGN_HINT);
  assert.equal(hints.oldSentencePresent, false);

  await evaluate(`document.querySelector("#stdioClientConfigRow button").click()`);
  await waitFor(`Boolean(document.getElementById("subStdioModal"))`, { label: "stdio client config modal" });
  await sleep(220);
  const stdio = await evaluate(`(() => {
    const code = document.getElementById("stdioConfigCode")?.textContent?.trim() ?? "";
    const copy = document.getElementById("stdioConfigCopyBtn");
    let parsed = null;
    try { parsed = JSON.parse(code); } catch {}
    return {
      code,
      lines: code.split("\\n"),
      parsedArgs: parsed?.mcpServers?.vein?.args ?? null,
      copyClass: copy?.className ?? "",
      modalHeight: document.getElementById("subStdioModal")?.getBoundingClientRect().height ?? null,
    };
  })()`);
  assert.equal(
    stdio.code,
    [
      "{",
      '  "mcpServers": {',
      '    "vein": {',
      '      "command": "vein",',
      '      "args": ["mcp", "--vault", "<VAULT_PATH>"]',
      "    }",
      "  }",
      "}",
    ].join("\n"),
  );
  assert.deepEqual(stdio.parsedArgs, ["mcp", "--vault", "<VAULT_PATH>"]);
  assert.deepEqual(stdio.lines.slice(4, 5), ['      "args": ["mcp", "--vault", "<VAULT_PATH>"]']);
  assert.match(stdio.copyClass, /is-primary/);
  assert.ok(stdio.modalHeight && stdio.modalHeight < 400, `stdio config modal should be compact, was ${stdio.modalHeight}px`);
  await assertNoRuntimeErrors();
});

test("archive management preserves source folder grouping/order and uses the design delete copy", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('button[aria-label="归档笔记"]').click()`);
  await waitFor(`Boolean(document.getElementById("archiveModal"))`, { label: "archive management modal" });
  await sleep(240);
  const archiveInset = await evaluate(`(() => {
    const modal = document.getElementById("archiveModal");
    const dialog = modal.querySelector(".archive-modal");
    const box = dialog.getBoundingClientRect();
    const title = dialog.querySelector("#archiveModalTitle").getBoundingClientRect();
    const close = dialog.querySelector(".archive-modal-head .modal-close-btn").getBoundingClientRect();
    const action = dialog.querySelector(".archive-actions button:last-child").getBoundingClientRect();
    return {
      titleLeft: Math.round(title.left - box.left),
      titleTop: Math.round(title.top - box.top),
      closeRight: Math.round(box.right - close.right),
      closeTop: Math.round(close.top - box.top),
      actionRight: Math.round(box.right - action.right),
      actionBottom: Math.round(box.bottom - action.bottom),
    };
  })()`);
  assert.deepEqual(archiveInset, { titleLeft: 24, titleTop: 24, closeRight: 24, closeTop: 24, actionRight: 24, actionBottom: 24 });
  const initial = await evaluate(`(() => ({
    groups: [...document.querySelectorAll("#archiveTree .archive-folder-name")].map((el) => el.textContent?.trim() ?? ""),
    notes: [...document.querySelectorAll("#archiveTree .archive-note-title")].map((el) => el.textContent?.trim() ?? ""),
  }))()`);
  assert.deepEqual(initial.groups, ["记录"]);
  assert.deepEqual(initial.notes, ["每周回顾"]);
  await evaluate(`document.querySelector("#archiveModal .modal-close-btn").click()`);
  await waitFor(`!document.getElementById("archiveModal")`, { label: "archive modal closes" });

  const archiveButton = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="归档：把知识写进一张网"]');
    if (button) button.click();
    return Boolean(button);
  })()`);
  assert.equal(archiveButton, true, "the library should offer an archive button for 把知识写进一张网");
  await waitFor(`!document.querySelector('button[aria-label="归档：把知识写进一张网"]')`, {
    label: "知识写进一张网 leaves the active library",
  });
  await evaluate(`document.querySelector('button[aria-label="归档笔记"]').click()`);
  await waitFor(`Boolean(document.getElementById("archiveModal"))`, { label: "archive modal after archiving" });
  await sleep(240);
  const afterArchive = await evaluate(`(() => ({
    groups: [...document.querySelectorAll("#archiveTree .archive-group")].map((group) => ({
      label: group.querySelector(".archive-folder-name")?.textContent?.trim() ?? "",
      notes: [...group.querySelectorAll(".archive-note-title")].map((el) => el.textContent?.trim() ?? ""),
    })),
    selectedButtonsDisabled: document.getElementById("archiveDeleteBtn")?.disabled,
  }))()`);
  assert.deepEqual(afterArchive.groups, [
    { label: "原则", notes: ["把知识写进一张网"] },
    { label: "记录", notes: ["每周回顾"] },
  ]);
  assert.equal(afterArchive.selectedButtonsDisabled, true);

  // Single archived note: design's singular title, description and button.
  await evaluate(`document.querySelector('#archiveTree .archive-note-row [role="checkbox"]').click()`);
  await waitFor(`document.getElementById("archiveDeleteBtn")?.disabled === false`, { label: "archive selection enables delete" });
  await evaluate(`document.getElementById("archiveDeleteBtn").click()`);
  await waitFor(`Boolean(document.getElementById("dialogTitle"))`, { label: "single archive delete confirmation" });
  const single = await evaluate(`(() => ({
    title: document.getElementById("dialogTitle")?.textContent?.trim(),
    description: document.getElementById("dialogDesc")?.textContent?.trim(),
    buttons: [...document.querySelectorAll(".dialog-actions .page-action")].map((el) => el.textContent?.trim() ?? ""),
  }))()`);
  assert.equal(single.title, "删除这篇归档笔记？");
  assert.equal(single.description, "将永久删除，无法恢复。");
  assert.deepEqual(single.buttons, ["取消", "直接删除"]);
  await evaluate(`document.querySelector(".dialog-actions .page-action").click()`);
  await waitFor(`!document.getElementById("dialogTitle")`, { label: "delete confirmation cancels" });
  assert.equal(await evaluate(`Boolean(document.getElementById("archiveModal"))`), true);

  // Two selected archived notes: plural wording and count-specific confirm.
  await evaluate(`document.querySelectorAll('#archiveTree .archive-note-row [role="checkbox"]')[1].click()`);
  await waitFor(`document.getElementById("archiveDeleteBtn")?.textContent?.includes("2")`, { label: "two archived notes selected" });
  await evaluate(`document.getElementById("archiveDeleteBtn").click()`);
  await waitFor(`Boolean(document.getElementById("dialogTitle"))`, { label: "plural archive delete confirmation" });
  const plural = await evaluate(`(() => ({
    title: document.getElementById("dialogTitle")?.textContent?.trim(),
    description: document.getElementById("dialogDesc")?.textContent?.trim(),
    buttons: [...document.querySelectorAll(".dialog-actions .page-action")].map((el) => el.textContent?.trim() ?? ""),
  }))()`);
  assert.equal(plural.title, "删除这 2 篇归档笔记？");
  assert.equal(plural.description, "将永久删除，无法恢复。");
  assert.deepEqual(plural.buttons, ["取消", "删除 2 篇"]);
  await assertNoRuntimeErrors();
});

test("notification inspection action matches the design wording", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('button[aria-label="通知"]').click()`);
  await waitFor(`Boolean(document.querySelector('.notice-item[data-notice-id="notice-inspection"]'))`, {
    label: "inspection notification card",
  });
  const action = await evaluate(`document.querySelector('.notice-item[data-notice-id="notice-inspection"] .quiet-link span')?.textContent?.trim()`);
  assert.equal(action, "查看评审笔记");
  const other = await evaluate(`document.querySelector('.notice-item[data-notice-id="notice-recheck"] .quiet-link span')?.textContent?.trim()`);
  assert.equal(other, "打开笔记");
  await assertNoRuntimeErrors();
});

test("onboarding footer follows the design baseline without a top divider", async () => {
  const css = await readFile(path.join(packageRoot, "src", "styles", "onboarding.css"), "utf8");
  const footer = css.match(/\.onboarding-footer\s*\{([^}]*)\}/);
  assert.ok(footer, "missing .onboarding-footer rule");
  assert.doesNotMatch(footer[1], /border-top\s*:/, "the design onboarding footer has no divider");
  assert.match(footer[1], /padding\s*:/);
});

test("slow launch copy activates when native bootstrap takes longer than the threshold", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const hold = `(() => {
    const originalInvoke = window.__TAURI_INTERNALS__.invoke;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    window.__releaseBackendBootstrap = release;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "workspace_bootstrap") await gate;
      return originalInvoke(cmd, args);
    };
    const nativeSetTimeout = window.setTimeout;
    window.setTimeout = (handler, timeout, ...args) => {
      const delay = Number(timeout);
      // Compress only the multi-second slow-launch thresholds for this test.
      return nativeSetTimeout(handler, delay >= 3000 && delay <= 6000 ? 140 : timeout, ...args);
    };
  })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource + "\n" + hold });
  try {
    visit += 1;
    const query = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + query });
    await waitFor(
      `location.search === ${JSON.stringify(query)} && document.readyState === "complete" && Boolean(document.querySelector(".launch-screen"))`,
      { timeout: 15000, label: "native launch screen" },
    );
    await waitFor(`document.getElementById("launchMessage")?.textContent === "知识库有点大，正在整理本地索引与连接…"`, {
      timeout: 3000,
      label: "slow launch message",
    });
    await waitFor(
      `document.querySelector(".launch-art img")?.complete === true && document.querySelector(".launch-art img")?.naturalWidth === 812`,
      { timeout: 5000, label: "launch artwork loaded" },
    );
    const launchSnapshot = `(() => {
      const box = (selector) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
      };
      const img = document.querySelector(".launch-art img");
      const source = document.querySelector(".launch-art source");
      const progress = document.querySelector(".launch-progress");
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        message: document.getElementById("launchMessage")?.textContent?.trim(),
        launchVisible: Boolean(document.querySelector(".launch-screen")),
        appMounted: Boolean(document.querySelector(".paper")),
        inlineLogo: Boolean(document.querySelector(".launch-logo")),
        logo: img ? {
          src: img.getAttribute("src"),
          currentSrc: img.currentSrc,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          alt: img.getAttribute("alt"),
          draggable: img.getAttribute("draggable"),
        } : null,
        pictureSource: source ? { srcset: source.getAttribute("srcset"), media: source.getAttribute("media") } : null,
        marks: box(".launch-mark-wrap"),
        wordmark: box(".launch-wordmark"),
        copy: box(".launch-copy"),
        progressBox: box(".launch-progress"),
        trailPath: document.querySelector(".launch-trail path")?.getAttribute("d"),
        progressLabel: progress?.getAttribute("aria-label"),
        progressValueText: progress?.getAttribute("aria-valuetext"),
        comets: [...document.querySelectorAll(".launch-comet")].map((element) => {
          const style = getComputedStyle(element);
          return { animationName: style.animationName, offsetDistance: style.offsetDistance, display: style.display };
        }),
        animations: [...new Set(document.getAnimations().map((animation) => animation.animationName).filter(Boolean))].sort(),
      };
    })()`;
    const during = await evaluate(launchSnapshot);
    assert.equal(during.message, "知识库有点大，正在整理本地索引与连接…");
    assert.equal(during.launchVisible, true);
    assert.equal(during.appMounted, false);
    assert.equal(during.inlineLogo, false, "launch artwork must use the external logo-loading asset instead of the old inline logo");
    assert.ok(during.logo && during.logo.complete, "launch screen must load the approved animated logo asset");
    assert.equal(during.logo.src, "/brand/vein-logo-loading.svg");
    assert.match(during.logo.currentSrc, /\/brand\/vein-logo-loading\.svg$/);
    assert.equal(during.logo.naturalWidth, 812);
    assert.equal(during.logo.naturalHeight, 812);
    assert.equal(during.logo.alt, "");
    assert.equal(during.logo.draggable, "false");
    assert.deepEqual(during.pictureSource, {
      srcset: "/brand/vein-logo-loading-still.svg",
      media: "(prefers-reduced-motion: reduce)",
    });
    assert.ok(during.marks && during.wordmark && during.copy && during.progressBox);
    const expectedMark = Math.min(176, Math.max(164, during.viewport.width * 0.12));
    assert.ok(Math.abs(during.marks.width - expectedMark) < 0.5, `launch mark stage width should follow clamp(164px, 12vw, 176px), got ${during.marks.width}`);
    assert.ok(Math.abs(during.marks.height - expectedMark) < 0.5, `launch mark stage height should follow clamp(164px, 12vw, 176px), got ${during.marks.height}`);
    assert.ok(Math.abs(during.copy.width - 244) < 0.5, "the copy column should stay 244px wide");
    assert.ok(Math.abs((during.copy.left - during.marks.right) - 2) < 0.5, "the mark and copy column should be 2px apart");
    const visibleTop = during.marks.top + during.marks.height * ((434 - 132) / 812);
    const visibleHeight = during.marks.height * ((908 - 434) / 812);
    assert.ok(during.wordmark.top >= visibleTop - 1, "the software name must not sit above the logo's visible top");
    assert.ok(during.wordmark.top - visibleTop <= 4, "the software name should start level with the logo's visible top");
    assert.ok(Math.abs(during.copy.height - visibleHeight) <= 8, "the copy column height should stay close to the logo's visible height");
    assert.ok(Math.abs(during.progressBox.width - 244) < 0.5);
    assert.ok(Math.abs(during.progressBox.height - 22) < 0.5);
    assert.equal(during.progressLabel, "正在启动知脉");
    assert.equal(during.progressValueText, null, "indeterminate launch progress should not expose a static aria-valuetext");
    assert.equal(during.trailPath, "M -72 24 Q 122 -12 316 24");
    assert.equal(during.comets.length, 2, "the arc should carry two staggered comet tails");
    for (const comet of during.comets) {
      assert.equal(comet.animationName, "launch-comet");
      assert.equal(comet.display, "block");
    }
    const offsets = during.comets.map((comet) => Number.parseFloat(comet.offsetDistance));
    assert.ok(offsets.every(Number.isFinite), "both comets should report a live offset-distance");
    assert.ok(Math.abs(Math.abs(offsets[0] - offsets[1]) - 50) < 5, `comet tails should travel half a cycle apart, got ${offsets.join(" / ")}`);
    assert.ok(during.animations.includes("launch-comet"));
    for (const animation of ["launch-halo", "launch-logo-breathe", "launch-sheen", "launch-progress"]) {
      assert.equal(during.animations.includes(animation), false, `retired launch animation ${animation} must not return`);
    }
    await evaluate(`window.__releaseBackendBootstrap()`);
    await waitFor(`Boolean(document.querySelector(".paper")) && !document.querySelector(".launch-screen")`, {
      timeout: 15000,
      label: "app mounts after bootstrap is released",
    });
    await assertNoRuntimeErrors();

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    visit += 1;
    const reducedQuery = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + reducedQuery });
    await waitFor(
      `location.search === ${JSON.stringify(reducedQuery)} && document.readyState === "complete" && matchMedia("(prefers-reduced-motion: reduce)").matches && Boolean(document.querySelector(".launch-screen")) && document.querySelector(".launch-art img")?.complete === true && document.querySelector(".launch-art img")?.naturalWidth === 812`,
      { timeout: 15000, label: "reduced-motion launch screen" },
    );
    const reduced = await evaluate(launchSnapshot);
    assert.ok(reduced.launchVisible);
    assert.equal(reduced.inlineLogo, false);
    assert.ok(reduced.logo && reduced.logo.complete);
    assert.match(reduced.logo.currentSrc, /\/brand\/vein-logo-loading-still\.svg$/);
    assert.equal(reduced.logo.naturalWidth, 812);
    assert.equal(reduced.comets.length, 2);
    assert.equal(reduced.comets[0].animationName, "none");
    assert.equal(reduced.comets[0].offsetDistance, "50%");
    assert.equal(reduced.comets[1].display, "none");
    assert.equal(reduced.animations.includes("launch-comet"), false, "reduced motion must leave the comet progress static");
    await evaluate(`window.__releaseBackendBootstrap()`);
    await waitFor(`Boolean(document.querySelector(".paper")) && !document.querySelector(".launch-screen")`, {
      timeout: 15000,
      label: "app mounts after the reduced-motion launch",
    });
    await assertNoRuntimeErrors();
  } finally {
    await send("Emulation.setEmulatedMedia", { features: [] });
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("About dialog contains only product facts and the GitHub link", async () => {
  await gotoFresh();
  await evaluate(`document.getElementById("appMenuBtn")?.click()`);
  await waitFor(`Boolean(document.getElementById("appMenuPopover"))`, { label: "application menu open" });
  const menuVersion = await evaluate(`document.querySelector("#appMenuPopover .app-menu-note")?.textContent?.trim()`);
  assert.match(menuVersion, /^v\d+\.\d+\.\d+-preview\.\d+$/);
  await evaluate(`Array.from(document.querySelectorAll("#appMenuPopover .app-menu-item")).find((item) => item.textContent.includes("关于知脉"))?.click()`);
  await waitFor(`Boolean(document.getElementById("aboutModal"))`, { label: "about dialog open" });
  await sleep(320);
  const about = await evaluate(`(() => {
    const modal = document.getElementById("aboutModal");
    const dialog = modal.querySelector(".about-dialog");
    const box = dialog.getBoundingClientRect();
    const style = getComputedStyle(dialog);
    const repo = dialog.querySelector(".about-repo");
    const heading = dialog.querySelector(".about-heading");
    const headingStyle = heading ? getComputedStyle(heading) : null;
    const close = dialog.querySelector(".about-head .app-modal-head-actions .modal-close-btn");
    const closeBox = close?.getBoundingClientRect();
    const closeIconBox = close?.querySelector("svg")?.getBoundingClientRect();
    const accent = dialog.querySelector(".about-accent");
    const facts = dialog.querySelector(".about-facts");
    const factsBox = facts?.getBoundingClientRect();
    return {
      images: modal.querySelectorAll("img").length,
      logoNodes: modal.querySelectorAll(".about-app-icon, .about-logo, .about-mark, [class*='logo']").length,
      width: Math.round(box.width),
      height: Math.round(box.height),
      padding: style.padding,
      eyebrow: dialog.querySelector(".about-eyebrow")?.textContent?.trim(),
      heading: heading?.textContent?.trim(),
      headingFontSize: headingStyle?.fontSize,
      headingFontWeight: headingStyle?.fontWeight,
      closeBox: closeBox ? { width: Math.round(closeBox.width), height: Math.round(closeBox.height), position: getComputedStyle(close).position } : null,
      closeIconBox: closeIconBox ? { width: Math.round(closeIconBox.width), height: Math.round(closeIconBox.height) } : null,
      closeRightInset: Math.round(box.right - closeBox.right),
      closeTopInset: Math.round(closeBox.top - box.top),
      closeInHeader: Boolean(close?.closest(".about-head .app-modal-head-actions")),
      headingLeftInset: Math.round(heading.getBoundingClientRect().left - box.left),
      factsInsets: factsBox ? {
        left: Math.round(factsBox.left - box.left),
        right: Math.round(box.right - factsBox.right),
        bottom: Math.round(box.bottom - factsBox.bottom),
      } : null,
      title: document.getElementById("aboutTitle")?.textContent?.trim(),
      wordmark: Array.from(dialog.querySelector(".about-wordmark")?.children ?? []).map((element) => element.textContent?.trim() ?? "").join(" "),
      taglineSeparated: Boolean(dialog.querySelector(".about-accent[aria-hidden='true']")),
      accent: accent ? { width: Math.round(accent.getBoundingClientRect().width), height: Math.round(accent.getBoundingClientRect().height) } : null,
      tagline: dialog.querySelector(".about-tagline")?.textContent?.trim(),
      version: dialog.querySelector(".about-version-pill")?.textContent?.trim(),
      labels: Array.from(dialog.querySelectorAll(".about-facts dt")).map((dt) => dt.textContent?.trim()),
      repoText: repo?.textContent?.trim(),
      href: repo?.getAttribute("href"),
      target: repo?.getAttribute("target"),
      rel: repo?.getAttribute("rel"),
      buttons: Array.from(dialog.querySelectorAll("button")).map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
      text: dialog.innerText,
    };
  })()`);
  assert.equal(about.images, 0);
  assert.equal(about.logoNodes, 0);
  assert.equal(about.width, 440);
  assert.ok(about.height >= 300 && about.height <= 325, `expected the colophon About dialog, got ${about.height}px`);
  assert.equal(about.padding, "0px");
  assert.equal(about.eyebrow, undefined);
  assert.equal(about.heading, "关于知脉");
  assert.equal(about.headingFontSize, "16px");
  assert.equal(about.headingFontWeight, "500");
  assert.equal(about.title, "关于知脉");
  assert.equal(about.wordmark, "知脉 Vein");
  assert.equal(about.taglineSeparated, true);
  assert.deepEqual(about.accent, { width: 52, height: 3 });
  assert.deepEqual(about.closeBox, { width: 32, height: 32, position: "static" });
  assert.deepEqual(about.closeIconBox, { width: 16, height: 16 });
  assert.equal(about.closeInHeader, true);
  assert.equal(about.closeRightInset, 24);
  assert.equal(about.closeTopInset, 24);
  assert.equal(about.headingLeftInset, 24);
  assert.deepEqual(about.factsInsets, { left: 24, right: 24, bottom: 24 });
  assert.equal(about.tagline, "本地优先的 Markdown 个人知识库");
  assert.equal(about.version, menuVersion);
  assert.deepEqual(about.labels, ["版本", "GitHub"]);
  assert.equal(about.repoText, "sorbte/vein");
  assert.equal(about.href, "https://github.com/sorbte/vein");
  assert.equal(about.target, "_blank");
  assert.equal(about.rel, "noopener");
  assert.deepEqual(about.buttons, ["关闭关于知脉"]);
  assert.equal(/检查更新|立即更新|下载更新/.test(about.text), false, "About links out but does not embed update actions");
  await assertNoRuntimeErrors();
});

test("editor toolbar overflow never reaches under the edit/read actions", async () => {
  await gotoFresh();
  await enterEdit();
  await evaluate(`(() => {
    const app = document.getElementById("app");
    if (app.classList.contains("context-hidden")) document.getElementById("utilityToggle")?.click();
  })()`);
  await waitFor(`!document.getElementById("app")?.classList.contains("context-hidden")`, {
    label: "utility rail open",
  });
  await sleep(350);
  try {
    for (const [width, height] of [[1440, 900], [1280, 800], [1200, 800], [1101, 640]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await waitFor(`window.innerWidth === ${width} && window.innerHeight === ${height}`, {
        label: `${width}x${height} viewport`,
      });
      await sleep(420);
      const fit = await evaluate(`(() => {
        const app = document.getElementById("app");
        const toolbar = document.getElementById("editorToolbar");
        const actions = document.querySelector(".editor-actions");
        const overflow = document.getElementById("toolbarOverflowBtn");
        if (!toolbar || !actions || !overflow) return null;
        const tb = toolbar.getBoundingClientRect();
        const ar = actions.getBoundingClientRect();
        const buttons = Array.from(toolbar.querySelectorAll(".editor-tool-button")).filter((button) => {
          const style = getComputedStyle(button);
          return button.getClientRects().length > 0 && style.visibility !== "hidden" && style.display !== "none";
        });
        const maxButtonRight = Math.max(...buttons.map((button) => button.getBoundingClientRect().right));
        return {
          contextHidden: app.classList.contains("context-hidden"),
          toolbarWidth: Math.round(tb.width),
          toolbarRight: tb.right,
          actionsLeft: ar.left,
          maxButtonRight,
          buttons: buttons.length,
          overflowWidth: Math.round(overflow.getBoundingClientRect().width),
        };
      })()`);
      assert.ok(fit, `toolbar geometry missing at ${width}`);
      assert.equal(fit.contextHidden, false, `utility rail must stay open at ${width}`);
      assert.ok(fit.toolbarWidth > 0);
      assert.ok(fit.buttons >= 6, `expected visible toolbar tools at ${width}, got ${fit.buttons}`);
      assert.ok(fit.overflowWidth > 0, `the overflow trigger must remain visible with the utility rail at ${width}`);
      assert.ok(
        fit.maxButtonRight <= fit.toolbarRight + 0.5,
        `visible toolbar content overflows its box at ${width}: ${fit.maxButtonRight} > ${fit.toolbarRight}`,
      );
      assert.ok(
        fit.maxButtonRight <= fit.actionsLeft - 1,
        `overflow trigger overlaps edit/read actions at ${width}: ${fit.maxButtonRight} >= ${fit.actionsLeft}`,
      );
    }
  } finally {
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }
  await assertNoRuntimeErrors();
});

test("narrow library rail hides its title so all four tools stay visible", async () => {
  await gotoFresh();
  const measure = () => evaluate(`(() => {
    const library = document.querySelector(".library").getBoundingClientRect();
    const header = document.querySelector(".workspace-header");
    const headerBox = header.getBoundingClientRect();
    const title = header.querySelector(".workspace-title");
    const titleStyle = getComputedStyle(title);
    const buttons = Array.from(header.querySelectorAll(".workspace-tools .workspace-tool-btn")).map((button) => {
      const box = button.getBoundingClientRect();
      return {
        width: Math.round(box.width),
        height: Math.round(box.height),
        right: box.right,
        visible: button.getClientRects().length > 0 && getComputedStyle(button).visibility !== "hidden",
        label: button.getAttribute("aria-label"),
      };
    });
    return {
      value: document.querySelector(".library-resizer")?.getAttribute("aria-valuenow"),
      libraryRight: library.right,
      headerRight: headerBox.right,
      headerClient: header.clientWidth,
      headerScroll: header.scrollWidth,
      containerType: getComputedStyle(header).containerType,
      titleDisplay: titleStyle.display,
      titleWidth: title.getBoundingClientRect().width,
      titleText: title.textContent?.trim(),
      maxToolRight: Math.max(...buttons.map((button) => button.right)),
      buttons,
    };
  })()`);

  await evaluate(`document.querySelector(".library-resizer").focus()`);
  await keydown(null, "Home");
  await waitFor(`document.querySelector(".library-resizer")?.getAttribute("aria-valuenow") === "180"`, {
    label: "library rail at minimum width",
  });
  await sleep(220);
  const narrow = await measure();
  assert.equal(narrow.value, "180");
  assert.equal(narrow.containerType, "inline-size");
  assert.equal(narrow.titleDisplay, "none");
  assert.equal(Math.round(narrow.titleWidth), 0);
  assert.equal(narrow.buttons.length, 4);
  assert.ok(narrow.buttons.every((button) => button.visible && button.width === 32 && button.height === 32));
  assert.deepEqual(narrow.buttons.map((button) => button.label), ["搜索笔记", "归档笔记", "筛选笔记", "新建文件夹"]);
  assert.ok(narrow.maxToolRight <= narrow.headerRight + 0.5, `library tools clip past header: ${narrow.maxToolRight} > ${narrow.headerRight}`);
  assert.ok(narrow.maxToolRight <= narrow.libraryRight + 0.5);
  assert.ok(narrow.headerScroll <= narrow.headerClient + 1, `library header overflows: ${narrow.headerScroll} > ${narrow.headerClient}`);

  await evaluate(`document.querySelector(".library-resizer").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }))`);
  await waitFor(`document.querySelector(".library-resizer")?.getAttribute("aria-valuenow") === "220"`, {
    label: "library rail restored to default width",
  });
  await sleep(220);
  const restored = await measure();
  assert.equal(restored.value, "220");
  assert.equal(restored.titleDisplay, "block");
  assert.equal(restored.titleText, "笔记库");
  assert.ok(restored.titleWidth > 30);
  assert.equal(restored.buttons.length, 4);
  assert.ok(restored.buttons.every((button) => button.visible && button.width === 32 && button.height === 32));
  assert.ok(restored.maxToolRight <= restored.headerRight + 0.5);
  assert.ok(restored.headerScroll <= restored.headerClient + 1);
  await assertNoRuntimeErrors();
});

test("appearance theme applies immediately without a pending loading stage", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("外观"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("外观")`, { label: "appearance settings tab" });
  await sleep(180);

  const chooseTheme = async (label, resolved) => evaluate(`new Promise((resolve) => {
    const control = document.querySelector(".theme-mode-control");
    const target = Array.from(control.querySelectorAll(".theme-mode-btn")).find((button) => button.textContent.includes(${JSON.stringify(label)}));
    if (!target) throw new Error("missing theme button");
    let pendingSeen = false;
    const inspect = () => {
      if (control.querySelector(".is-pending, .is-switching") || control.hasAttribute("aria-busy")) pendingSeen = true;
    };
    const observer = new MutationObserver(inspect);
    observer.observe(control, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "aria-busy"] });
    const started = performance.now();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      inspect();
      observer.disconnect();
      resolve({
        elapsed: Math.round((performance.now() - started) * 10) / 10,
        theme: document.documentElement.dataset.theme,
        controlBusy: control.getAttribute("aria-busy"),
        controlSwitching: control.classList.contains("is-switching"),
        pendingNow: control.querySelectorAll(".is-pending").length,
        pendingSeen,
        targetChecked: target.getAttribute("aria-checked"),
        targetActive: target.classList.contains("is-active"),
        activeButtons: control.querySelectorAll(".theme-mode-btn.is-active").length,
        checkedButtons: control.querySelectorAll('.theme-mode-btn[aria-checked="true"]').length,
      });
    };
    target.click();
    const poll = () => {
      if (document.documentElement.dataset.theme === ${JSON.stringify(resolved)} && target.getAttribute("aria-checked") === "true") {
        window.setTimeout(finish, 80);
        return;
      }
      if (performance.now() - started > 350) {
        finish();
        return;
      }
      window.setTimeout(poll, 4);
    };
    window.setTimeout(poll, 0);
  })`);

  try {
    const dark = await chooseTheme("暗色", "dark");
    assert.equal(dark.theme, "dark");
    assert.equal(dark.targetChecked, "true");
    assert.equal(dark.targetActive, true);
    assert.equal(dark.activeButtons, 1);
    assert.equal(dark.checkedButtons, 1);
    assert.equal(dark.controlBusy, null);
    assert.equal(dark.controlSwitching, false);
    assert.equal(dark.pendingNow, 0);
    assert.equal(dark.pendingSeen, false, "theme selection must never enter a pending/loading state");
    assert.ok(dark.elapsed < 250, `theme should apply immediately, took ${dark.elapsed}ms`);
    await sleep(480);
    const later = await evaluate(`(() => {
      const control = document.querySelector(".theme-mode-control");
      return {
        theme: document.documentElement.dataset.theme,
        busy: control.getAttribute("aria-busy"),
        switching: control.classList.contains("is-switching"),
        pending: control.querySelectorAll(".is-pending").length,
        darkChecked: Array.from(control.querySelectorAll(".theme-mode-btn")).find((button) => button.textContent.includes("暗色"))?.getAttribute("aria-checked"),
      };
    })()`);
    assert.deepEqual(later, { theme: "dark", busy: null, switching: false, pending: 0, darkChecked: "true" });

    const light = await chooseTheme("亮色", "light");
    assert.equal(light.theme, "light");
    assert.equal(light.targetChecked, "true");
    assert.equal(light.pendingSeen, false);
    assert.ok(light.elapsed < 250, `switching back should also apply immediately, took ${light.elapsed}ms`);
  } finally {
    await evaluate(`(() => {
      if (document.documentElement.dataset.theme !== "light") {
        Array.from(document.querySelectorAll(".theme-mode-btn")).find((button) => button.textContent.includes("亮色"))?.click();
      }
    })()`);
    await waitFor(`document.documentElement.dataset.theme === "light"`, { label: "light theme restored" });
  }
  await assertNoRuntimeErrors();
});

test("persisted setting switches show an in-thumb spinner until their write settles", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("巡检与通知"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("巡检与通知")`, { label: "patrol settings tab" });
  await waitFor(`Boolean(document.querySelector('[data-settings-panel="inspect"] .switch[aria-label="系统通知"]'))`, {
    label: "system notification switch",
  });
  await sleep(200);
  const initialChecked = await evaluate(`document.querySelector('[data-settings-panel="inspect"] .switch[aria-label="系统通知"]').getAttribute("aria-checked")`);
  await evaluate(`(() => {
    window.__uiSwitchPending = [];
    const panel = document.querySelector('[data-settings-panel="inspect"]');
    const snapshot = () => {
      const target = panel.querySelector('.switch[aria-label="系统通知"]');
      if (!target || !target.classList.contains("is-pending") || window.__uiSwitchPending.length) return;
      const ring = getComputedStyle(target, "::before");
      const neighbour = panel.querySelector('.switch[aria-label="应用内通知"]');
      const targetStyle = getComputedStyle(target);
      window.__uiSwitchPending.push({
        busy: target.getAttribute("aria-busy"),
        disabled: target.disabled,
        checked: target.getAttribute("aria-checked"),
        opacity: Number(targetStyle.opacity),
        pointerEvents: targetStyle.pointerEvents,
        ringContent: ring.content,
        ringWidth: ring.width,
        ringHeight: ring.height,
        ringAnimation: ring.animationName,
        neighbourPending: Boolean(neighbour?.classList.contains("is-pending")),
        neighbourBusy: neighbour?.getAttribute("aria-busy"),
      });
    };
    window.__uiSwitchObserver = new MutationObserver(snapshot);
    window.__uiSwitchObserver.observe(panel, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "aria-busy", "disabled", "aria-checked"],
    });
    snapshot();
  })()`);
  await evaluate(`document.querySelector('[data-settings-panel="inspect"] .switch[aria-label="系统通知"]').click()`);
  await waitFor(`window.__uiSwitchPending.length > 0`, { label: "switch pending captured" });
  const pending = await evaluate(`window.__uiSwitchPending[0]`);
  assert.equal(pending.busy, "true");
  assert.equal(pending.disabled, true);
  assert.equal(pending.checked, initialChecked === "true" ? "false" : "true");
  assert.ok(pending.opacity >= 0.89, `pending switch must stay visible, got opacity ${pending.opacity}`);
  assert.equal(pending.pointerEvents, "none");
  assert.equal(pending.ringContent, '""');
  assert.equal(pending.ringWidth, "10px");
  assert.equal(pending.ringHeight, "10px");
  assert.equal(pending.ringAnimation, "page-spin");
  assert.equal(pending.neighbourPending, false, "unrelated switches are not locked by one write");
  assert.equal(pending.neighbourBusy, null);
  await waitFor(
    `(() => {
      const target = document.querySelector('[data-settings-panel="inspect"] .switch[aria-label="系统通知"]');
      return target && !target.classList.contains("is-pending") && !target.disabled && target.getAttribute("aria-busy") === null;
    })()`,
    { label: "switch write settles" },
  );
  const settled = await evaluate(`(() => {
    const target = document.querySelector('[data-settings-panel="inspect"] .switch[aria-label="系统通知"]');
    return {
      checked: target.getAttribute("aria-checked"),
      busy: target.getAttribute("aria-busy"),
      disabled: target.disabled,
      pendingCount: document.querySelectorAll(".settings-modal .switch.is-pending").length,
    };
  })()`);
  assert.equal(settled.checked, initialChecked === "true" ? "false" : "true");
  assert.equal(settled.busy, null);
  assert.equal(settled.disabled, false);
  assert.equal(settled.pendingCount, 0);
  await evaluate(`window.__uiSwitchObserver?.disconnect(); delete window.__uiSwitchObserver;`);
  await assertNoRuntimeErrors();
});

test("auto-update switch stays pending until its native write resolves", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const updateMock = `(() => {
    const originalInvoke = window.__TAURI_INTERNALS__.invoke;
    window.__uiUpdateCalls = [];
    window.__uiUpdateRelease = null;
    let autoUpdate = false;
    const state = {
      status: "up_to_date",
      currentVersion: "0.2.0-preview.4",
      channel: "preview",
      autoUpdate: false,
      lastCheckedAt: null,
      release: null,
      progress: { downloadedBytes: 0, totalBytes: 0, percent: 0 },
      error: null,
      errorStage: null,
      verified: false,
    };
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "update_status") {
        window.__uiUpdateCalls.push({ cmd, args });
        return { ...state, release: null, progress: { ...state.progress } };
      }
      if (cmd === "update_set_auto_update") {
        window.__uiUpdateCalls.push({ cmd, args });
        await new Promise((resolve) => { window.__uiUpdateRelease = resolve; });
        autoUpdate = Boolean(args.enabled);
        return { ...state, autoUpdate, release: null, progress: { ...state.progress } };
      }
      if (cmd === "update_check") {
        window.__uiUpdateCalls.push({ cmd, args });
        return { ...state, autoUpdate, lastCheckedAt: "2026-12-30T15:00:00Z", release: null, progress: { ...state.progress } };
      }
      return originalInvoke(cmd, args);
    };
  })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource + "\n" + updateMock });
  try {
    visit += 1;
    const query = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + query });
    await waitFor(`location.search === ${JSON.stringify(query)} && Boolean(window.__backend) && Boolean(document.querySelector(".paper"))`, {
      timeout: 15000,
      label: "native-mock app mount for auto-update",
    });
    await waitFor(`window.__uiUpdateCalls.some((call) => call.cmd === "update_status")`, {
      label: "native update status loaded",
    });
    await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
    await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
    await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("更新与关于"))?.click()`);
    await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("更新与关于")`, { label: "update settings tab" });
    await waitFor(`Boolean(document.querySelector('[data-settings-panel="update"] .switch[aria-label="自动更新"]'))`, {
      label: "auto-update switch",
    });
    await evaluate(`(() => {
      window.__uiAutoUpdatePending = [];
      const panel = document.querySelector('[data-settings-panel="update"]');
      const snapshot = () => {
        const target = panel.querySelector('.switch[aria-label="自动更新"]');
        if (!target || !target.classList.contains("is-pending") || window.__uiAutoUpdatePending.length) return;
        const ring = getComputedStyle(target, "::before");
        window.__uiAutoUpdatePending.push({
          busy: target.getAttribute("aria-busy"),
          disabled: target.disabled,
          checked: target.getAttribute("aria-checked"),
          ringContent: ring.content,
          ringWidth: ring.width,
          ringAnimation: ring.animationName,
          pendingCount: panel.querySelectorAll(".switch.is-pending").length,
        });
      };
      window.__uiAutoUpdateObserver = new MutationObserver(snapshot);
      window.__uiAutoUpdateObserver.observe(panel, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["class", "aria-busy", "disabled", "aria-checked"],
      });
      snapshot();
    })()`);
    await evaluate(`document.querySelector('[data-settings-panel="update"] .switch[aria-label="自动更新"]').click()`);
    await waitFor(`window.__uiAutoUpdatePending.length > 0`, { label: "auto-update pending captured" });
    const pending = await evaluate(`window.__uiAutoUpdatePending[0]`);
    assert.equal(pending.busy, "true");
    assert.equal(pending.disabled, true);
    assert.equal(pending.checked, "true");
    assert.equal(pending.ringContent, '""');
    assert.equal(pending.ringWidth, "10px");
    assert.equal(pending.ringAnimation, "page-spin");
    assert.equal(pending.pendingCount, 1);
    const callsWhilePending = await evaluate(`window.__uiUpdateCalls.map((call) => ({ cmd: call.cmd, enabled: call.args?.enabled }))`);
    assert.deepEqual(callsWhilePending, [
      { cmd: "update_status" },
      { cmd: "update_set_auto_update", enabled: true },
    ]);
    assert.ok(
      await evaluate(`document.querySelector('[data-settings-panel="update"] .switch[aria-label="自动更新"]').classList.contains("is-pending")`),
      "the switch must remain pending while the native promise is unsettled",
    );
    await evaluate(`window.__uiUpdateRelease()`);
    await waitFor(
      `(() => {
        const target = document.querySelector('[data-settings-panel="update"] .switch[aria-label="自动更新"]');
        return target && !target.classList.contains("is-pending") && !target.disabled && target.getAttribute("aria-busy") === null;
      })()`,
      { label: "auto-update write settles" },
    );
    const settled = await evaluate(`(() => {
      const target = document.querySelector('[data-settings-panel="update"] .switch[aria-label="自动更新"]');
      return {
        checked: target.getAttribute("aria-checked"),
        busy: target.getAttribute("aria-busy"),
        disabled: target.disabled,
        pendingCount: document.querySelectorAll(".settings-modal .switch.is-pending").length,
      };
    })()`);
    assert.deepEqual(settled, { checked: "true", busy: null, disabled: false, pendingCount: 0 });
    await evaluate(`window.__uiAutoUpdateObserver?.disconnect(); delete window.__uiAutoUpdateObserver;`);
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("graph mode setting and immersive fullscreen stay in sync with the control cluster", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="graph"]').click()`);
  await waitFor(`Boolean(document.querySelector('#graphRender')) && /当前显示/.test(document.querySelector('#graphSummary')?.textContent || "")`, {
    label: "graph page mounted",
  });
  const normal = await evaluate(`(() => {
    const zoom = document.querySelector('.graph-zoom').getBoundingClientRect();
    return {
      rightGap: Math.round(window.innerWidth - zoom.right),
      bottomGap: Math.round(window.innerHeight - zoom.bottom),
      canvasWidth: Math.round(document.querySelector('#graphRender').getBoundingClientRect().width),
      enterIcon: document.querySelector('#graphFullscreenBtn .graph-fullscreen-enter use')?.getAttribute('href'),
      exitVisible: getComputedStyle(document.querySelector('#graphFullscreenBtn .graph-fullscreen-exit')).display,
    };
  })()`);
  assert.equal(normal.rightGap, 25);
  assert.equal(normal.bottomGap, 25);
  assert.equal(normal.enterIcon, "/icons.svg#ic-tabler-arrows-maximize-outline");
  assert.equal(normal.exitVisible, "none");

  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("图谱"))?.click()`);
  await waitFor(`Boolean(document.querySelector("#graphModeControl"))`, { label: "graph settings mode control" });
  const modes = await evaluate(`(() => {
    const classic = document.querySelector('[data-graph-mode="classic"]');
    const wander = document.querySelector('[data-graph-mode="wander"]');
    return {
      help: document.querySelector("#graphModeHelp")?.textContent || "",
      classic: classic?.getAttribute("aria-checked"),
      wander: wander?.getAttribute("aria-checked"),
      classicTitle: classic?.getAttribute("title"),
      wanderTitle: wander?.getAttribute("title"),
    };
  })()`);
  assert.equal(modes.help, "图谱的浏览与缩放方式。");
  assert.equal(modes.classic, "true");
  assert.equal(modes.wander, "false");
  assert.equal(modes.classicTitle, "经典星团（原版）");
  assert.equal(modes.wanderTitle, "无界漫游（当前）");
  await evaluate(`document.querySelector('[data-graph-mode="wander"]').click()`);
  await waitFor(`document.querySelector('[data-graph-mode="wander"]').getAttribute("aria-checked") === "true"`, {
    label: "graph mode switches to wander",
  });
  assert.equal(await evaluate(`document.querySelector('[data-graph-mode="classic"]').getAttribute("aria-checked")`), "false");
  await evaluate(`document.querySelector(".settings-modal .modal-close-btn").click()`);
  await waitFor(`!document.querySelector("#settingsModal")`, { label: "settings modal closed" });

  await evaluate(`document.querySelector("#graphFullscreenBtn").click()`);
  await waitFor(`document.querySelector('.app')?.classList.contains('graph-fullscreen')`, { label: "graph fullscreen class" });
  await waitFor(`Math.round(document.querySelector('#graphRender').getBoundingClientRect().width) === 1440`, {
    label: "graph canvas expands to the full window",
  });
  const fullscreen = await evaluate(`(() => {
    const canvas = document.querySelector('#graphRender').getBoundingClientRect();
    const zoom = document.querySelector('.graph-zoom').getBoundingClientRect();
    const display = (selector) => getComputedStyle(document.querySelector(selector)).display;
    const button = document.querySelector('#graphFullscreenBtn');
    return {
      canvasWidth: Math.round(canvas.width),
      canvasHeight: Math.round(canvas.height),
      rightGap: Math.round(window.innerWidth - zoom.right),
      bottomGap: Math.round(window.innerHeight - zoom.bottom),
      titlebar: display('.titlebar'),
      library: display('.library'),
      topbar: display('.graph-topbar'),
      hint: display('.graph-hint'),
      zoomDisplay: display('.graph-zoom'),
      buttonLabel: button.getAttribute('aria-label'),
      buttonPressed: button.getAttribute('aria-pressed'),
      buttonActive: button.classList.contains('is-active'),
      enterIcon: button.querySelector('.graph-fullscreen-enter use')?.getAttribute('href'),
      exitIcon: button.querySelector('.graph-fullscreen-exit use')?.getAttribute('href'),
      visibleIcon: [...button.querySelectorAll('svg')].find((svg) => getComputedStyle(svg).display !== 'none')?.getAttribute('class'),
    };
  })()`);
  assert.equal(fullscreen.canvasWidth, 1440);
  assert.equal(fullscreen.canvasHeight, 900);
  assert.equal(fullscreen.rightGap, normal.rightGap);
  assert.equal(fullscreen.bottomGap, normal.bottomGap);
  assert.equal(fullscreen.titlebar, "none");
  assert.equal(fullscreen.library, "none");
  assert.equal(fullscreen.topbar, "none");
  assert.equal(fullscreen.hint, "none");
  assert.equal(fullscreen.zoomDisplay, "flex");
  assert.equal(fullscreen.buttonLabel, "退出全屏图谱");
  assert.equal(fullscreen.buttonPressed, "true");
  assert.equal(fullscreen.buttonActive, true);
  assert.equal(fullscreen.enterIcon, "/icons.svg#ic-tabler-arrows-maximize-outline");
  assert.equal(fullscreen.exitIcon, "/icons.svg#ic-tabler-arrows-minimize-outline");
  assert.equal(fullscreen.visibleIcon, "icon graph-fullscreen-exit");

  await keydown("#graphFullscreenBtn", "Escape");
  await waitFor(`!document.querySelector('.app')?.classList.contains('graph-fullscreen')`, { label: "Escape exits graph fullscreen" });
  await waitFor(`Math.round(document.querySelector('#graphRender').getBoundingClientRect().width) === ${normal.canvasWidth}`, {
    label: "graph canvas returns to its card width",
  });
  const restored = await evaluate(`(() => {
    const canvas = document.querySelector('#graphRender').getBoundingClientRect();
    const zoom = document.querySelector('.graph-zoom').getBoundingClientRect();
    return {
      titlebar: getComputedStyle(document.querySelector('.titlebar')).display,
      canvasWidth: Math.round(canvas.width),
      rightGap: Math.round(window.innerWidth - zoom.right),
      bottomGap: Math.round(window.innerHeight - zoom.bottom),
      buttonLabel: document.querySelector('#graphFullscreenBtn').getAttribute('aria-label'),
    };
  })()`);
  assert.equal(restored.titlebar, "flex");
  assert.equal(restored.canvasWidth, normal.canvasWidth);
  assert.equal(restored.rightGap, normal.rightGap);
  assert.equal(restored.bottomGap, normal.bottomGap);
  assert.equal(restored.buttonLabel, "全屏图谱");
  await assertNoRuntimeErrors();
});

test("settings feedback stays toast-only and redundant helper copy remains removed", async () => {
  await gotoFresh();
  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, {
    label: "desktop settings modal for copy cleanup",
  });

  const tabs = [
    { label: "AI 与 MCP", cores: ["#stdioCard", "#httpServiceCard", "#httpsServiceCard", "#mcpDetailsToggle"] },
    { label: "加密密钥", cores: [".key-hero", ".key-buttons"] },
    { label: "巡检与通知", cores: ["#runInspectBtn", "#patrolLastSummary"] },
    { label: "数据与索引", cores: ["#rebuildIndexBtn", ".index-overview", ".runtime-status"] },
    { label: "图谱", cores: ["#graphModeControl", ".settings-graph-mode-control", "#graphModeHelp", "#graphMaxNodesInput", ".graph-limit-control"] },
    { label: "外观", cores: [".theme-mode-control", "#settingsWidthControl", "#settingsAutospace"] },
    { label: "更新与关于", cores: [".switch", ".update-about-row", ".update-about-version"] },
  ];
  const removedSelectors = [
    "#mcpNotice",
    "#mcpStatusText",
    "#backgroundFootnote",
    "#backgroundSummary",
    "#inspectNotice",
    "#indexNoticeRow",
    "#indexNoticeText",
    ".settings-footnote",
    ".settings-footnote-block",
    ".settings-row-notice",
    ".setting-row-notice",
    ".key-note",
    ".enc-keys-note",
  ];
  const removedCopy = [
    "已即时生效",
    "已写入 .vein/config.toml",
    "当前：托盘驻留",
    "节点上限只控制当前画面绘制",
    "全局默认用于未单独调整",
    "预览版更新来自官方 GitHub Releases",
    "界面不展示真实密钥",
    "AI 默认不向对话返回明文",
    "本次只读检查已完成",
    "索引重建完成",
    "缓存重建演示完成",
  ];

  for (const tab of tabs) {
    await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.trim() === ${JSON.stringify(tab.label)})?.click()`);
    await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.trim() === ${JSON.stringify(tab.label)}`, {
      label: `${tab.label} settings tab`,
    });
    const state = await evaluate(`(() => {
      const panel = document.querySelector('.settings-modal [data-settings-panel]');
      const removedSelectors = ${JSON.stringify(removedSelectors)};
      const removedCopy = ${JSON.stringify(removedCopy)};
      const cores = ${JSON.stringify(tab.cores)};
      return {
        tab: panel?.getAttribute("data-settings-panel") ?? null,
        forbiddenDom: removedSelectors
          .map((selector) => ({ selector, count: document.querySelectorAll(selector).length }))
          .filter((entry) => entry.count > 0),
        forbiddenCopy: removedCopy.filter((copy) => (panel?.innerText ?? "").includes(copy)),
        missingCores: cores.filter((selector) => !panel?.querySelector(selector)),
        // 密钥页在浏览器演示态保留明确的 key-demo-notice；隐藏的校验错误槽不计。
        // 其余可见内联条不应在任何 tab 尚未操作时预先出现。
        inlineNotices: panel
          ? Array.from(panel.querySelectorAll(".settings-inline-notice:not(.key-demo-notice)"))
              .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden")
              .length
          : -1,
      };
    })()`);
    assert.ok(state.tab, `${tab.label} settings panel should be mounted`);
    assert.deepEqual(state.forbiddenDom, [], `${tab.label} still renders removed helper elements`);
    assert.deepEqual(state.forbiddenCopy, [], `${tab.label} still renders removed helper copy`);
    assert.deepEqual(state.missingCores, [], `${tab.label} lost core settings content`);
    assert.equal(state.inlineNotices, 0, `${tab.label} must not show an inline action or result notice before any action`);
  }

  // AI 与 MCP：stdio 成功只出现顶部 Toast，页面内没有“已即时生效”或状态脚注。
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.trim() === "AI 与 MCP")?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.trim() === "AI 与 MCP"`, {
    label: "AI 与 MCP tab before toast-only checks",
  });
  await evaluate(`document.querySelector("#stdioCard .switch").click()`);
  await waitFor(`document.querySelector("#stdioCard .switch")?.getAttribute("aria-checked") === "true"`, {
    label: "stdio optimistic target",
  });
  await waitFor(`/本地 stdio 已即时开启（界面演示）/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "stdio success toast",
  });
  await waitFor(`(() => {
    const target = document.querySelector("#stdioCard .switch");
    return target && !target.disabled && !target.classList.contains("is-pending") && target.getAttribute("aria-busy") === null;
  })()`, { label: "stdio pending clears after success toast" });
  const stdioSuccess = await evaluate(`(() => {
    const panel = document.querySelector('[data-settings-panel="mcp"]');
    return {
      toast: document.getElementById("toast")?.textContent?.trim() ?? "",
      inlineNotices: panel.querySelectorAll(".settings-inline-notice").length,
      oldNotice: Boolean(document.getElementById("mcpNotice")),
      copies: panel.innerText,
      footnoteCount: panel.querySelectorAll(".settings-footnote, .settings-row-notice").length,
    };
  })()`);
  assert.equal(stdioSuccess.toast, "本地 stdio 已即时开启（界面演示）");
  assert.equal(stdioSuccess.inlineNotices, 0);
  assert.equal(stdioSuccess.oldNotice, false);
  assert.equal(stdioSuccess.footnoteCount, 0);
  assert.equal(/已即时生效/.test(stdioSuccess.copies), false);
  assert.equal(stdioSuccess.copies.includes(".vein/config.toml"), false);

  // 仍保留错误内联：把已开启 HTTP 服务的 token 改成空值并在失焦时提交，触发校验错误。
  // 只改表单当前值、不派发 input 事件，使 onBlur 提交的空值走到真实的校验失败路径。
  await evaluate(`document.querySelector("#httpServiceCard .switch").click()`);
  await waitFor(`document.querySelector("#httpServiceCard .switch")?.getAttribute("aria-checked") === "true"`, {
    label: "HTTP enabled",
  });
  await waitFor(`/本机 HTTP 服务已开启（界面演示）/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "HTTP success toast before token validation",
  });
  await waitFor(`(() => {
    const target = document.querySelector("#httpServiceCard .switch");
    return target && !target.disabled && !target.classList.contains("is-pending") && target.getAttribute("aria-busy") === null;
  })()`, { label: "HTTP pending clears before validation" });
  await evaluate(`(() => {
    const input = document.getElementById("mcpTokenInput");
    if (!input) throw new Error("missing HTTP token input");
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "");
    // React's onBlur listens for bubbling focusout; dispatch explicitly because
    // the raw CDP page is not the OS-focused tab in this headless harness.
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[data-settings-panel="mcp"] .settings-inline-notice[role="alert"]'))`, {
    label: "HTTP token validation error inline",
  });
  const mcpError = await evaluate(`(() => {
    const panel = document.querySelector('[data-settings-panel="mcp"]');
    return {
      error: panel.querySelector(".settings-inline-notice[role=alert]")?.textContent?.trim() ?? "",
      inlineSuccess: panel.querySelectorAll(".settings-inline-notice:not([role=alert])").length,
    };
  })()`);
  assert.match(mcpError.error, /请填写或生成访问令牌/);
  assert.equal(mcpError.inlineSuccess, 0);

  // 巡检：结果只通过 Toast，最近一次巡检卡片更新，不再有行内结果。
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.trim() === "巡检与通知")?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.trim() === "巡检与通知"`, {
    label: "patrol tab",
  });
  const patrolBefore = await evaluate(`document.getElementById("patrolLastSummary")?.innerText ?? ""`);
  await evaluate(`document.getElementById("runInspectBtn").click()`);
  await waitFor(`/巡检完成（界面演示）；真实后台只读巡检待接入/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "patrol completion toast",
  });
  await waitFor(`(() => {
    const button = document.getElementById("runInspectBtn");
    return button && !button.disabled && !button.classList.contains("is-busy") && button.getAttribute("aria-busy") !== "true";
  })()`, { label: "patrol run settles" });
  const patrolAfter = await evaluate(`(() => ({
    summary: document.getElementById("patrolLastSummary")?.innerText ?? "",
    rowNotices: document.querySelectorAll(".settings-row-notice, .setting-row-notice").length,
    oldNotice: Boolean(document.getElementById("inspectNotice")),
    copy: document.querySelector('[data-settings-panel="inspect"]')?.innerText ?? "",
    footnote: document.querySelectorAll('[data-settings-panel="inspect"] .settings-footnote').length,
  }))()`);
  assert.notEqual(patrolAfter.summary, patrolBefore);
  assert.match(patrolAfter.summary, /今天 \d{2}:\d{2} · 检查 7 篇笔记/);
  assert.equal(patrolAfter.rowNotices, 0);
  assert.equal(patrolAfter.oldNotice, false);
  assert.equal(patrolAfter.footnote, 0);
  assert.equal(patrolAfter.copy.includes("本次只读检查已完成"), false);

  // 重建索引：Toast 显示结果，下方没有结果行；generation 与最近校验仍更新。
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.trim() === "数据与索引")?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.trim() === "数据与索引"`, {
    label: "data and index tab",
  });
  const indexBefore = await evaluate(`(() => ({
    generation: document.getElementById("indexGeneration")?.textContent?.trim() ?? "",
    overview: Array.from(document.querySelectorAll(".index-overview strong")).map((el) => el.textContent?.trim() ?? ""),
  }))()`);
  await evaluate(`document.getElementById("rebuildIndexBtn").click()`);
  await waitFor(`/索引缓存已重建（界面演示）/.test(document.getElementById("toast")?.textContent ?? "")`, {
    label: "index rebuild completion toast",
  });
  await waitFor(`(() => {
    const button = document.getElementById("rebuildIndexBtn");
    return button && !button.disabled && !button.classList.contains("is-busy") && button.getAttribute("aria-busy") !== "true";
  })()`, { label: "index rebuild settles" });
  const indexAfter = await evaluate(`(() => ({
    generation: document.getElementById("indexGeneration")?.textContent?.trim() ?? "",
    overview: Array.from(document.querySelectorAll(".index-overview strong")).map((el) => el.textContent?.trim() ?? ""),
    rowNotices: document.querySelectorAll(".settings-row-notice, .setting-row-notice").length,
    oldNotice: Boolean(document.getElementById("indexNoticeRow") || document.getElementById("indexNoticeText")),
    copy: document.querySelector('[data-settings-panel="data"]')?.innerText ?? "",
    footnote: document.querySelectorAll('[data-settings-panel="data"] .settings-footnote').length,
  }))()`);
  assert.equal(Number(indexAfter.generation), Number(indexBefore.generation) + 1);
  assert.equal(indexAfter.overview[1], "刚刚重建");
  assert.equal(indexAfter.rowNotices, 0);
  assert.equal(indexAfter.oldNotice, false);
  assert.equal(indexAfter.footnote, 0);
  assert.equal(indexAfter.copy.includes("重建完成"), false);
  assert.equal(indexAfter.copy.includes("缓存重建演示完成"), false);

  // AI 与 MCP：底部摘要小字已移除，但诊断详情按钮贴右且仍可展开。
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.trim() === "AI 与 MCP")?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.trim() === "AI 与 MCP"`, {
    label: "AI 与 MCP tab for diagnostics",
  });
  const diagnosticsLayout = await evaluate(`(() => {
    const panel = document.querySelector('[data-settings-panel="mcp"]');
    const button = document.getElementById("mcpDetailsToggle");
    return {
      panelRight: panel.getBoundingClientRect().right,
      buttonRight: button.getBoundingClientRect().right,
      statusText: Boolean(document.getElementById("mcpStatusText")),
      footnote: panel.querySelectorAll(".settings-footnote").length,
    };
  })()`);
  assert.equal(diagnosticsLayout.statusText, false);
  assert.equal(diagnosticsLayout.footnote, 0);
  assert.ok(Math.abs(diagnosticsLayout.panelRight - diagnosticsLayout.buttonRight) <= 1, "diagnostics toggle should align to the panel's right edge");
  await evaluate(`document.getElementById("mcpDetailsToggle").click()`);
  await waitFor(`Boolean(document.getElementById("mcpDetailsPanel"))`, { label: "MCP diagnostics expand" });
  const diagnostics = await evaluate(`(() => ({
    text: document.getElementById("mcpDetailsPanel")?.innerText ?? "",
    toggle: document.getElementById("mcpDetailsToggle")?.textContent?.trim() ?? "",
    expanded: document.getElementById("mcpDetailsToggle")?.getAttribute("aria-expanded") ?? null,
  }))()`);
  assert.match(diagnostics.text, /当前生效/);
  assert.equal(diagnostics.toggle, "收起详情");
  assert.equal(diagnostics.expanded, "true");

  // AI 访问弹窗：只保留摘要/事实/按钮，不再有底部安心注记。
  await evaluate(`document.querySelector(".settings-modal .modal-close-btn").click()`);
  await waitFor(`!document.querySelector(".settings-modal")`, { label: "settings modal closed" });
  await evaluate(`document.getElementById("aiAccessBtn").click()`);
  await waitFor(`Boolean(document.getElementById("aiAccessModal"))`, { label: "AI access modal open" });
  const aiAccess = await evaluate(`(() => {
    const modal = document.getElementById("aiAccessModal");
    const dialog = modal.querySelector(".ai-access-modal");
    return {
      padding: getComputedStyle(dialog).padding,
      footnoteCount: modal.querySelectorAll(".ai-access-footnote").length,
      oldCopy: modal.textContent.includes("所有内容都保存在这台设备上"),
      title: modal.querySelector(".ai-access-title")?.textContent?.trim() ?? "",
      summaryTitle: modal.querySelector(".ai-access-summary-title")?.textContent?.trim() ?? "",
      summaryText: modal.querySelector(".ai-access-summary-text")?.textContent?.trim() ?? "",
      facts: Array.from(modal.querySelectorAll(".ai-access-facts > div")).map((row) => [
        row.querySelector("dt")?.textContent?.trim() ?? "",
        row.querySelector("dd")?.textContent?.trim() ?? "",
      ]),
      buttons: Array.from(modal.querySelectorAll("button")).map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim() ?? ""),
      images: modal.querySelectorAll("img").length,
    };
  })()`);
  assert.equal(aiAccess.padding, "24px");
  assert.equal(aiAccess.footnoteCount, 0);
  assert.equal(aiAccess.oldCopy, false);
  assert.equal(aiAccess.title, "AI 访问");
  assert.equal(aiAccess.summaryTitle, "只读访问");
  assert.equal(aiAccess.summaryText, "AI 只能搜索和阅读。");
  assert.deepEqual(aiAccess.facts, [["访问入口", "本机 MCP"], ["权限", "只读"]]);
  assert.deepEqual(aiAccess.buttons, ["关闭 AI 访问", "知道了"]);
  assert.equal(aiAccess.images, 0);
  await assertNoRuntimeErrors();
});

test("notification bulk actions are text-only and mark all notices read", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const seed = `(() => {
    window.__backend.notifications = ${JSON.stringify([
      {
        id: "notice-unread",
        group: "今天",
        kind: "巡检",
        time: "09:30",
        title: "未读巡检摘要",
        body: "一条未读通知。",
        action: "查看",
        target: "patrol:link",
        unread: true,
      },
      {
        id: "notice-read",
        group: "更早",
        kind: "巡检",
        time: "昨天 18:00",
        title: "已读巡检摘要",
        body: "一条已读通知。",
        action: "查看",
        target: "patrol:link",
        unread: false,
      },
    ])};
  })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: mockSource + "\n" + seed,
  });
  try {
    visit += 1;
    const query = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + query });
    await waitFor(
      `location.search === ${JSON.stringify(query)} && Boolean(window.__backend) && Boolean(document.querySelector('.nav-item[data-view="notifications"]'))`,
      { timeout: 15000, label: "native-mock app mount for notification bulk actions" },
    );
    await sleep(180);
    await evaluate(`document.querySelector('.nav-item[data-view="notifications"]').click()`);
    await waitFor(`document.querySelectorAll("#notificationsModal .notice-item").length === 2`, {
      label: "seeded notifications visible",
    });
    const header = await evaluate(`(() => {
      const modal = document.getElementById("notificationsModal");
      const dialog = modal.querySelector(".notifications-modal");
      const title = modal.querySelector(".notifications-modal-title");
      const headActions = modal.querySelectorAll(".app-modal-head .app-modal-head-actions .modal-close-btn");
      const close = headActions[0];
      const closeIcon = close?.querySelector("svg");
      const dialogBox = dialog.getBoundingClientRect();
      const closeBox = close?.getBoundingClientRect();
      const iconBox = closeIcon?.getBoundingClientRect();
      const actions = Array.from(modal.querySelectorAll(".notice-toolbar-actions button"));
      const card = modal.querySelector(".notice-item");
      const cardBox = card?.getBoundingClientRect();
      return {
        title: title?.textContent?.trim(),
        titleFontSize: getComputedStyle(title).fontSize,
        titleWeight: getComputedStyle(title).fontWeight,
        headButtonCount: headActions.length,
        moreButton: Boolean(modal.querySelector("#notificationsMoreBtn")),
        moreMenu: Boolean(modal.querySelector("#notificationsMoreMenu, .notifications-more-menu")),
        closeLabel: close?.getAttribute("aria-label"),
        closeBox: closeBox ? { width: Math.round(closeBox.width), height: Math.round(closeBox.height) } : null,
        closeIconBox: iconBox ? { width: Math.round(iconBox.width), height: Math.round(iconBox.height) } : null,
        closeRightInset: Math.round(dialogBox.right - closeBox.right),
        closeTopInset: Math.round(closeBox.top - dialogBox.top),
        cardInsets: cardBox ? { left: Math.round(cardBox.left - dialogBox.left), right: Math.round(dialogBox.right - cardBox.right) } : null,
        actions: actions.map((button) => ({
          text: button.textContent.trim(),
          className: button.className,
          iconCount: button.querySelectorAll("svg, img").length,
          disabled: button.disabled,
        })),
      };
    })()`);
    assert.equal(header.title, "通知");
    assert.equal(header.titleFontSize, "16px");
    assert.equal(header.titleWeight, "500");
    assert.equal(header.headButtonCount, 1);
    assert.equal(header.moreButton, false);
    assert.equal(header.moreMenu, false);
    assert.equal(header.closeLabel, "关闭通知中心");
    assert.deepEqual(header.closeBox, { width: 32, height: 32 });
    assert.deepEqual(header.closeIconBox, { width: 16, height: 16 });
    assert.equal(header.closeRightInset, 24);
    assert.equal(header.closeTopInset, 24);
    assert.deepEqual(header.cardInsets, { left: 24, right: 24 });
    assert.deepEqual(header.actions, [
      { text: "全部删除", className: "page-action is-danger", iconCount: 0, disabled: false },
      { text: "全部已读", className: "page-action", iconCount: 0, disabled: false },
    ]);

    await evaluate(`document.getElementById("notificationsReadAllBtn").click()`);
    await waitFor(
      `window.__backend.notifications.every((item) => !item.unread) && document.querySelectorAll("#notificationsModal .notice-item.is-unread").length === 0`,
      { label: "all notifications marked read" },
    );
    const afterReadAll = await evaluate(`(() => {
      const modal = document.getElementById("notificationsModal");
      return {
        visible: modal.querySelectorAll(".notice-item").length,
        allCount: document.getElementById("noticeAllCount")?.textContent,
        unreadCount: document.getElementById("noticeUnreadCount")?.textContent,
        readAllDisabled: document.getElementById("notificationsReadAllBtn")?.disabled,
        deleteDisabled: document.getElementById("notificationsDeleteAllBtn")?.disabled,
        toast: document.getElementById("toast")?.textContent,
      };
    })()`);
    assert.deepEqual(afterReadAll, {
      visible: 2,
      allCount: "2",
      unreadCount: "0",
      readAllDisabled: true,
      deleteDisabled: false,
      toast: "已将全部通知标为已读",
    });
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("delete-all removes both read and unread notifications and shows the all-clear empty state", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const seed = `(() => {
    window.__backend.notifications = ${JSON.stringify([
      {
        id: "notice-unread",
        group: "今天",
        kind: "巡检",
        time: "09:30",
        title: "未读巡检摘要",
        body: "一条未读通知。",
        action: "查看",
        target: "patrol:link",
        unread: true,
      },
      {
        id: "notice-read",
        group: "更早",
        kind: "巡检",
        time: "昨天 18:00",
        title: "已读巡检摘要",
        body: "一条已读通知。",
        action: "查看",
        target: "patrol:link",
        unread: false,
      },
    ])};
  })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: mockSource + "\n" + seed,
  });
  try {
    visit += 1;
    const query = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + query });
    await waitFor(
      `location.search === ${JSON.stringify(query)} && Boolean(window.__backend) && Boolean(document.querySelector('.nav-item[data-view="notifications"]'))`,
      { timeout: 15000, label: "native-mock app mount for delete-all notifications" },
    );
    await sleep(180);
    await evaluate(`document.querySelector('.nav-item[data-view="notifications"]').click()`);
    await waitFor(
      `document.querySelectorAll("#notificationsModal .notice-item").length === 2 && document.getElementById("notificationsDeleteAllBtn")?.disabled === false`,
      { label: "read and unread notifications visible" },
    );
    const before = await evaluate(`(() => ({
      read: window.__backend.notifications.filter((item) => !item.unread).length,
      unread: window.__backend.notifications.filter((item) => item.unread).length,
    }))()`);
    assert.deepEqual(before, { read: 1, unread: 1 });
    await evaluate(`document.getElementById("notificationsDeleteAllBtn").click()`);
    await waitFor(
      `window.__backend.notifications.length === 0 && document.querySelectorAll("#notificationsModal .notice-item").length === 0 && Boolean(document.querySelector("#notificationsModal .notice-empty"))`,
      { label: "all notifications deleted" },
    );
    const after = await evaluate(`(() => {
      const modal = document.getElementById("notificationsModal");
      const empty = modal.querySelector(".notice-empty");
      const icon = empty?.querySelector(".icon use");
      return {
        hiddenItems: window.__backend.notifications.length,
        clearCalls: window.__backend.calls.filter((call) => call.cmd === "runtime_clear_all_notifications").length,
        allCount: document.getElementById("noticeAllCount")?.textContent,
        unreadCount: document.getElementById("noticeUnreadCount")?.textContent,
        emptyTitle: empty?.querySelector("h2")?.textContent?.trim(),
        emptyCopy: empty?.querySelector("p")?.textContent?.trim(),
        emptyIcon: icon?.getAttribute("href")?.split("#").at(-1),
        emptyButtons: empty?.querySelectorAll("button").length,
        deleteDisabled: document.getElementById("notificationsDeleteAllBtn")?.disabled,
        readAllDisabled: document.getElementById("notificationsReadAllBtn")?.disabled,
        toast: document.getElementById("toast")?.textContent,
      };
    })()`);
    assert.equal(after.hiddenItems, 0);
    assert.equal(after.clearCalls, 1);
    assert.equal(after.allCount, "0");
    assert.equal(after.unreadCount, "0");
    assert.equal(after.emptyTitle, "还没有通知");
    assert.equal(after.emptyCopy, "巡检与复核提醒会出现在这里。");
    assert.equal(after.emptyIcon, "ic-tabler-bell-outline");
    assert.equal(after.emptyButtons, 0);
    assert.equal(after.deleteDisabled, true);
    assert.equal(after.readAllDisabled, true);
    assert.equal(after.toast, "已删除全部通知");
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("a legacy patrol notification keeps its own details instead of borrowing the latest run", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const legacyRuntime = `(() => {
    const originalInvoke = window.__TAURI_INTERNALS__.invoke;
    let read = false;
    const latestRun = {
      id: "run-new",
      started_at: "2026-12-30T07:55:43.064Z",
      finished_at: "2026-12-30T07:55:43.072Z",
      findings: [],
      new_findings: 0,
      total_findings: 0,
      summary: "巡检完成：未发现问题。",
      notified_system: false,
      system_notification_error: null,
    };
    const legacyNotice = {
      id: "notice-legacy",
      group: "更早",
      kind: "巡检",
      time: "2026-12-26 15:07",
      title: "巡检发现 1 个新问题",
      body: "巡检完成：共发现 1 个问题，其中新增 1 个。",
      action: "查看",
      target: "patrol:link",
      unread: true,
    };
    const runtimePatch = (base) => ({
      ...base,
      recentPatrol: { ...latestRun, findings: [] },
      notifications: [{ ...legacyNotice, unread: !read }],
    });
    window.__uiLegacyPatrol = { legacyNotice, latestRun, readCalls: [] };
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "workspace_bootstrap") {
        const base = await originalInvoke(cmd, args);
        return { ...base, runtime: runtimePatch(base.runtime) };
      }
      if (cmd === "runtime_snapshot") {
        const base = await originalInvoke(cmd, args);
        return runtimePatch(base);
      }
      if (cmd === "runtime_mark_notification_read") {
        window.__uiLegacyPatrol.readCalls.push(args?.id ?? null);
        read = true;
        return runtimePatch(await originalInvoke("runtime_snapshot", {}));
      }
      return originalInvoke(cmd, args);
    };
  })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: mockSource + "\n" + legacyRuntime,
  });
  try {
    visit += 1;
    const query = `?ui-test=${visit}`;
    runtimeErrors = [];
    await send("Page.navigate", { url: baseUrl + query });
    await waitFor(
      `location.search === ${JSON.stringify(query)} && Boolean(window.__backend) && Boolean(document.querySelector(".paper")) && Boolean(document.querySelector('.nav-item[data-view="notifications"]'))`,
      { timeout: 15000, label: "native-mock app mount for legacy patrol notification" },
    );
    await sleep(180);
    await evaluate(`document.querySelector('.nav-item[data-view="notifications"]').click()`);
    await waitFor(`Boolean(document.getElementById("notificationsModal"))`, {
      label: "notification center open",
    });
    await waitFor(
      `Boolean(document.querySelector('#notificationsModal [data-notice-id="notice-legacy"] .quiet-link'))`,
      { label: "legacy notification row" },
    );
    const row = await evaluate(`(() => {
      const item = document.querySelector('#notificationsModal [data-notice-id="notice-legacy"]');
      return {
        title: item.querySelector("h2")?.textContent?.trim() ?? "",
        meta: item.querySelector(".notice-meta")?.textContent?.replace(/\\s+/g, " ").trim() ?? "",
        action: item.querySelector(".quiet-link")?.textContent?.trim() ?? "",
      };
    })()`);
    assert.equal(row.title, "巡检发现 1 个新问题");
    assert.match(row.meta, /巡检.*2026-12-26 15:07/);
    assert.equal(row.action, "查看");

    await evaluate(`document.querySelector('#notificationsModal [data-notice-id="notice-legacy"] .quiet-link').click()`);
    await waitFor(`Boolean(document.getElementById("patrolDetailModal"))`, {
      label: "legacy patrol detail open",
    });
    await sleep(160);
    const detail = await evaluate(`(() => {
      const modal = document.getElementById("patrolDetailModal");
      const dialog = modal.querySelector(".patrol-detail-dialog");
      const heading = modal.querySelector("#patrolDetailTitle");
      const close = modal.querySelector(".patrol-detail-head .app-modal-head-actions .modal-close-btn");
      const closeBox = close?.getBoundingClientRect();
      const closeIconBox = close?.querySelector("svg")?.getBoundingClientRect();
      const dialogBox = dialog.getBoundingClientRect();
      return {
        heading: heading?.textContent?.trim() ?? "",
        headingFontSize: heading ? getComputedStyle(heading).fontSize : "",
        headingOutsideBody: Boolean(modal.querySelector(".patrol-detail-head .patrol-dialog-heading")),
        closeBox: closeBox ? { width: Math.round(closeBox.width), height: Math.round(closeBox.height) } : null,
        closeIconBox: closeIconBox ? { width: Math.round(closeIconBox.width), height: Math.round(closeIconBox.height) } : null,
        closeRightInset: Math.round(dialogBox.right - closeBox.right),
        closeTopInset: Math.round(closeBox.top - dialogBox.top),
        eyebrow: modal.querySelector(".patrol-eyebrow")?.textContent?.trim() ?? null,
        reportTitle: modal.querySelector("#patrolReportTitle")?.textContent?.trim() ?? "",
        metaParts: Array.from(modal.querySelectorAll(".patrol-run-meta > span:not(.dot)")).map((span) => span.textContent?.trim() ?? ""),
        summary: modal.querySelector(".patrol-summary-band span")?.textContent?.trim() ?? "",
        findings: modal.querySelectorAll(".patrol-finding").length,
        empty: modal.querySelector(".patrol-empty")?.textContent?.trim() ?? "",
        text: dialog.innerText,
        readCalls: window.__uiLegacyPatrol.readCalls.slice(),
      };
    })()`);
    assert.equal(detail.heading, "巡检详情");
    assert.equal(detail.headingFontSize, "16px");
    assert.equal(detail.headingOutsideBody, true);
    assert.deepEqual(detail.closeBox, { width: 32, height: 32 });
    assert.deepEqual(detail.closeIconBox, { width: 16, height: 16 });
    assert.equal(detail.closeRightInset, 24);
    assert.equal(detail.closeTopInset, 24);
    assert.equal(detail.eyebrow, null);
    assert.equal(detail.reportTitle, "巡检发现 1 个新问题");
    assert.deepEqual(detail.metaParts, ["2026-12-26 15:07", "只读巡检", "历史通知"]);
    assert.equal(detail.summary, "巡检完成：共发现 1 个问题，其中新增 1 个。");
    assert.equal(detail.findings, 0);
    assert.equal(detail.empty, "这条历史通知未保存逐项发现明细。");
    assert.deepEqual(detail.readCalls, ["notice-legacy"]);
    assert.equal(detail.text.includes("2026-12-30 15:55"), false, "must not borrow the latest run's timestamp");
    assert.equal(detail.text.includes("共 0 项"), false, "must not borrow the latest run's zero count");
    assert.equal(detail.text.includes("巡检完成：未发现问题。"), false, "must not borrow the latest run's summary");
    assert.equal(detail.text.includes("本次巡检没有列出具体问题。"), false, "legacy detail must not claim the old run had no findings");
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("wide editor keeps equal paper gutters while the floating drag handle stays inside the page", async () => {
  await gotoFresh();
  await enterEdit();
  await evaluate(`(() => {
    const app = document.getElementById("app");
    if (app.classList.contains("context-hidden")) document.getElementById("utilityToggle")?.click();
  })()`);
  await waitFor(`!document.getElementById("app")?.classList.contains("context-hidden")`, {
    label: "utility rail open for editor width checks",
  });
  await sleep(350);

  const measure = () => evaluate(`(() => {
    const box = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    };
    const paper = document.getElementById("paper");
    const sheet = paper.querySelector(".sheet");
    const blocks = paper.querySelector(".blocks");
    const scroller = paper.querySelector(".doc-scroller");
    const unit = paper.querySelector(".block-unit");
    const rail = unit?.querySelector(".block-rail");
    const handle = unit?.querySelector(".block-handle");
    const sheetStyle = getComputedStyle(sheet);
    return {
      widthMode: paper.getAttribute("data-width-mode"),
      paper: box(paper),
      sheet: box(sheet),
      blocks: box(blocks),
      scroller: box(scroller),
      rail: box(rail),
      handle: box(handle),
      paddingLeft: sheetStyle.paddingLeft,
      paddingRight: sheetStyle.paddingRight,
      scrollerOverflowX: scroller.scrollWidth - scroller.clientWidth,
      documentOverflowX: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);

  try {
    for (const [width, height, expectedBlank] of [[1440, 900, 64], [1280, 800, 64], [1100, 640, 56]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await waitFor(`window.innerWidth === ${width} && window.innerHeight === ${height}`, {
        label: `${width}x${height} editor viewport`,
      });
      await sleep(500);
      if (await evaluate(`document.querySelector("#paper")?.getAttribute("data-width-mode") !== "wide"`)) {
        await evaluate(`document.querySelector('.utility-width-option[data-width-mode="wide"]')?.click()`);
      }
      await waitFor(`document.querySelector("#paper")?.getAttribute("data-width-mode") === "wide"`, {
        label: `wide editor mode at ${width}`,
      });
      await sleep(300);

      const wide = await measure();
      assert.equal(wide.widthMode, "wide");
      assert.deepEqual({ left: wide.paddingLeft, right: wide.paddingRight }, { left: "32px", right: "32px" });
      assert.equal(Math.round(wide.handle.width), 24);
      assert.equal(Math.round(wide.handle.height), 24);

      const leftBlank = wide.blocks.left - wide.paper.left;
      const rightBlank = wide.paper.right - wide.blocks.right;
      assert.ok(
        Math.abs(leftBlank - rightBlank) <= 1,
        `wide paper blank space must be symmetric at ${width}: left=${leftBlank}px right=${rightBlank}px`,
      );
      assert.ok(
        Math.abs(leftBlank - expectedBlank) <= 1,
        `expected ${expectedBlank}px paper gutter + padding at ${width}, got left=${leftBlank}px`,
      );
      assert.ok(
        Math.abs(wide.handle.left - wide.sheet.left) <= 0.5,
        `the 32px wide padding must reserve the drag-handle lane at ${width}: handle=${wide.handle.left}px sheet=${wide.sheet.left}px`,
      );
      assert.ok(
        Math.abs(wide.handle.right - (wide.blocks.left - 8)) <= 0.5,
        `handle must keep its 8px gap before text at ${width}`,
      );
      assert.ok(
        Math.abs(wide.rail.right - wide.blocks.left) <= 0.5,
        `the rail hit area must still reach the block edge at ${width}`,
      );
      assert.ok(
        wide.handle.left >= wide.scroller.left - 0.5 && wide.handle.right <= wide.scroller.right + 0.5,
        `drag handle must remain inside the unclipped paper scroller at ${width}`,
      );
      assert.ok(
        wide.handle.left >= wide.paper.left + 23.5,
        `drag handle must stay inside the paper at ${width}: ${wide.handle.left} < ${wide.paper.left}+24`,
      );
      assert.ok(wide.scrollerOverflowX <= 1, `wide editor scroller overflows horizontally at ${width}`);
      assert.ok(wide.documentOverflowX <= 1, `document overflows horizontally at ${width}`);
    }

    // The drag affordance still appears on hover after the gutter change.
    const handleBox = await rect("#blocks .block-unit .block-handle");
    await movePointer(handleBox.cx, handleBox.cy, 2);
    await waitFor(`getComputedStyle(document.querySelector("#blocks .block-unit .block-handle")).opacity === "1"`, {
      label: "wide drag handle visible on hover",
    });
    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector("#blocks .block-unit .block-handle")).pointerEvents`),
      "auto",
    );

    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1440 && window.innerHeight === 900`, { label: "1440 viewport restored" });
    await sleep(400);
    await evaluate(`document.querySelector('.utility-width-option[data-width-mode="standard"]')?.click()`);
    await waitFor(`document.querySelector("#paper")?.getAttribute("data-width-mode") === "standard"`, {
      label: "standard editor width restored",
    });
    await sleep(250);
    const standard = await measure();
    assert.deepEqual({ left: standard.paddingLeft, right: standard.paddingRight }, { left: "0px", right: "0px" });
    assert.ok(
      standard.handle.left >= standard.paper.left - 0.5 && standard.handle.right <= standard.scroller.right + 0.5,
      "standard mode must keep its existing unclipped handle geometry",
    );
    await assertNoRuntimeErrors();
  } finally {
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    await evaluate(`document.querySelector('[data-follow-global="pageWidth"]')?.click()`);
  }
});

test("rich-text controller formats, colors, pending seeds and block styles", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);

  await selectLeadPrefix(4);
  await evaluate(`window.VeinRichText.toggleInlineFormat("underline")`);
  await sleep(180);
  let info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return {
      html: lead.innerHTML.slice(0, 260),
      uText: lead.querySelector("u")?.textContent || "",
      model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 260) || "",
    };
  })()`);
  assert.equal(info.uText, "这一页把", JSON.stringify(info));
  assert.ok(info.model.includes("<u>这一页把</u>"), info.model);

  await selectLeadPrefix(4);
  await evaluate(`window.VeinRichText.applyColor("color", "#dc2626")`);
  await sleep(180);
  info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const colored = Array.from(lead.querySelectorAll("span")).find((span) => span.style.color);
    return { html: lead.innerHTML.slice(0, 320), color: colored?.style.color || "", text: colored?.textContent || "" };
  })()`);
  assert.equal(info.color, "rgb(220, 38, 38)", JSON.stringify(info));
  assert.equal(info.text, "这一页把");

  await selectLeadPrefix(4);
  await evaluate(`window.VeinRichText.applyColor("background", "#fef3c7")`);
  await sleep(180);
  info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const bg = Array.from(lead.querySelectorAll("span")).find((span) => span.style.backgroundColor);
    return {
      html: lead.innerHTML.slice(0, 380),
      bg: bg?.style.backgroundColor || "",
      color: bg?.style.color || "",
      auto: Boolean(bg?.classList.contains("rt-auto-color")),
      text: bg?.textContent || "",
    };
  })()`);
  assert.equal(info.bg, "rgb(254, 243, 199)", JSON.stringify(info));
  assert.equal(info.auto, false, JSON.stringify(info));

  await gotoFresh();
  await enterEdit();
  await sleep(220);
  info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    lead.focus();
    const walker = document.createTreeWalker(lead, NodeFilter.SHOW_TEXT);
    let last = null;
    while (walker.nextNode()) last = walker.currentNode;
    const range = document.createRange();
    range.setStart(last, last.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    window.VeinRichText.toggleInlineFormat("bold");
    return { seed: Boolean(lead.querySelector(".rt-seed")), html: lead.innerHTML.slice(-200) };
  })()`);
  assert.equal(info.seed, true, JSON.stringify(info));
  await send("Input.insertText", { text: "AB" });
  await sleep(180);
  info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return { html: lead.innerHTML.slice(-260), model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(-260) };
  })()`);
  assert.ok(info.html.includes("AB"), JSON.stringify(info));
  assert.ok(/<strong>AB<\/strong>/.test(info.model), JSON.stringify(info));

  await evaluate(`window.VeinRichText.toggleInlineFormat("italic")`);
  await sleep(80);
  await send("Input.insertText", { text: "CD" });
  await sleep(180);
  info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return { html: lead.innerHTML.slice(-320), model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(-320), seeds: lead.querySelectorAll(".rt-seed").length };
  })()`);
  assert.ok(info.html.includes("<em>CD</em>") || (info.html.includes("<em>") && info.html.includes("CD")), JSON.stringify(info));
  assert.ok(/<em>CD<\/em>/.test(info.model), JSON.stringify(info));

  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await selectLeadPrefix(4);
  await evaluate(`window.VeinRichText.toggleInlineFormat("bold")`);
  await sleep(120);
  await selectLeadPrefix(3);
  await evaluate(`window.VeinRichText.toggleInlineFormat("sup")`);
  await sleep(150);
  info = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return { html: lead.innerHTML.slice(0, 320), sup: lead.querySelector("sup")?.textContent || "", model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 320) };
  })()`);
  assert.equal(info.sup, "这一页", JSON.stringify(info));
  assert.ok(info.model.includes("<sup>这一页</sup>"), JSON.stringify(info));

  await assertNoRuntimeErrors();
});

test("ordered and unordered list markers render across split Markdown list blocks", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  const read = () =>
    evaluate(`(() => ({
      ordered: Array.from(document.querySelectorAll("#blocks ol.block-list")).map((list) => ({
        id: list.dataset.id,
        start: list.getAttribute("start"),
        style: list.dataset.rtListStyle,
        items: Array.from(list.querySelectorAll(":scope > .block-list-item")).map((item) => ({
          html: item.innerHTML.slice(0, 80),
          marker: item.dataset.rtMarker,
          depth: item.dataset.rtDepth,
          before: getComputedStyle(item, "::before").content,
        })),
      })),
      unordered: Array.from(document.querySelectorAll("#blocks ul.block-list")).map((list) => ({
        id: list.dataset.id,
        style: list.dataset.rtListStyle,
        markers: Array.from(list.querySelectorAll(":scope > .block-list-item")).map((item) => item.dataset.rtMarker),
      })),
      model: window.VeinRichText.core.activeNote().blocks.filter((block) => block.type === "list").map((block) => ({
        id: block.id,
        ordered: block.ordered,
        listStyle: block.listStyle,
        items: block.items,
      })),
    }))()`);
  const initial = await read();
  assert.deepEqual(initial.ordered.map((list) => list.start), [null, "2"]);
  assert.deepEqual(initial.ordered.map((list) => list.items[0].marker), ["1.", "2."]);
  assert.deepEqual(initial.unordered.map((list) => list.markers[0]), ["•", "•"]);

  const placeCaretIn = async (selector) => {
    await evaluate(`(() => {
      const host = document.querySelector(${JSON.stringify(selector)});
      if (!host) throw new Error("missing caret host");
      host.focus();
      const text = window.__veinTextNode(host);
      if (!text) throw new Error("missing caret text");
      const range = document.createRange();
      range.setStart(text, text.nodeValue.length);
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await sleep(180);
  };

  // The style picker applies to the contiguous ordered run, not only the
  // clicked Markdown line, and markers switch to the chosen numbering system.
  const firstOrderedItem = '#blocks ol.block-list[data-id="sc-ol-1"] > .block-list-item';
  const secondOrderedItem = '#blocks ol.block-list[data-id="sc-ol-2"] > .block-list-item';
  await placeCaretIn(firstOrderedItem);
  await evaluate(`document.querySelector("#rtListStyleBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtListStylePop"))`, { label: "ordered list style popover" });
  assert.equal(await evaluate(`document.querySelector("#rtListStyleBtn")?.getAttribute("aria-expanded")`), "true");
  assert.equal(await evaluate(`document.querySelectorAll("#rtListStylePop .rt-list-card").length`), 3);
  await evaluate(`document.querySelector('#rtListStylePop [data-rt-list-style="chinese"]').click()`);
  await waitFor(
    `document.querySelector('#blocks ol.block-list[data-id="sc-ol-2"]')?.dataset.rtListStyle === "chinese"`,
    { label: "ordered list style applied to the run" },
  );
  await sleep(180);
  let styled = await read();
  assert.deepEqual(styled.ordered.map((list) => list.style), ["chinese", "chinese"]);
  assert.deepEqual(styled.ordered.map((list) => list.items[0].marker), ["一、", "二、"]);
  assert.deepEqual(styled.ordered.map((list) => list.items[0].before), ['"一、"', '"二、"']);
  assert.deepEqual(
    styled.model.filter((block) => block.ordered).map((block) => block.listStyle),
    ["chinese", "chinese"],
  );
  assert.equal(await evaluate(`Boolean(document.querySelector("#rtListStylePop"))`), false);

  // Indenting a legacy one-item Markdown list block materialises its item,
  // deepens the marker and keeps the run's numbering context.
  await placeCaretIn(secondOrderedItem);
  await evaluate(`document.querySelector("#rtIndentBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtIndentPop"))`, { label: "indent popover for list item" });
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll("#rtIndentPop .menu-label")).map((el) => el.textContent)`),
    ["增加缩进", "减少缩进"],
  );
  assert.equal(
    await evaluate(`document.querySelector('#rtIndentPop [data-rt-indent-action="-1"]')?.disabled`),
    true,
    "depth 0 cannot decrease indentation",
  );
  await evaluate(`document.querySelector('#rtIndentPop [data-rt-indent-action="1"]').click()`);
  await waitFor(
    `document.querySelector('#blocks ol.block-list[data-id="sc-ol-2"] > .block-list-item')?.dataset.rtDepth === "1"`,
    { label: "nested ordered list item" },
  );
  await sleep(200);
  styled = await read();
  assert.equal(styled.ordered[1].items[0].marker, "（一）");
  assert.equal(styled.ordered[1].items[0].depth, "1");
  assert.equal(styled.ordered[1].style, "chinese", "indent keeps the run's list style");
  const nestedModel = styled.model.find((block) => block.id === "sc-ol-2");
  assert.equal(nestedModel.items[0].id, "sc-ol-2-item-1");
  assert.equal(nestedModel.items[0].depth, 1);
  assert.equal(nestedModel.items[0].html, styled.ordered[1].items[0].html || nestedModel.items[0].html);
  assert.equal(await evaluate(`document.querySelector("#rtIndentBtn")?.getAttribute("aria-pressed")`), "true");

  // Ordinary paragraphs use the same picker for block-level indentation and
  // return to the unindented layout when decreased.
  const paragraph = await evaluate(`(() => {
    const block = window.VeinRichText.core.activeNote().blocks.find(
      (entry) => entry.type === "p" && (entry.html || "").includes("普通段落"),
    );
    if (!block) throw new Error("missing ordinary paragraph fixture");
    return { id: block.id, unit: document.querySelector(\`.block-unit[data-block-id="\${block.id}"]\`).dataset.rtIndent || "" };
  })()`);
  const paragraphSelector = `.block-unit[data-block-id="${paragraph.id}"] > .block-p`;
  await placeCaretIn(paragraphSelector);
  const baseParagraph = await evaluate(`(() => {
    const block = document.querySelector(${JSON.stringify(paragraphSelector)});
    return { padding: getComputedStyle(block).paddingLeft, indent: block.closest(".block-unit").dataset.rtIndent || "" };
  })()`);
  assert.equal(baseParagraph.indent, "");
  await evaluate(`document.querySelector("#rtIndentBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtIndentPop"))`, { label: "indent popover for paragraph" });
  await evaluate(`document.querySelector('#rtIndentPop [data-rt-indent-action="1"]').click()`);
  await waitFor(
    `document.querySelector('.block-unit[data-block-id=${JSON.stringify(paragraph.id)}]')?.dataset.rtIndent === "1"`,
    { label: "ordinary paragraph indentation" },
  );
  await sleep(180);
  const indentedParagraph = await evaluate(`(() => ({
    padding: getComputedStyle(document.querySelector(${JSON.stringify(paragraphSelector)})).paddingLeft,
    indent: document.querySelector('.block-unit[data-block-id=${JSON.stringify(paragraph.id)}]').dataset.rtIndent,
    model: window.VeinRichText.core.activeNote().blocks.find((entry) => entry.id === ${JSON.stringify(paragraph.id)})?.indent,
  }))()`);
  assert.equal(indentedParagraph.indent, "1");
  assert.equal(indentedParagraph.model, 1);
  assert.notEqual(indentedParagraph.padding, baseParagraph.padding);
  assert.equal(indentedParagraph.padding, "24px");

  await evaluate(`document.querySelector("#rtIndentBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtIndentPop"))`, { label: "indent popover reopen" });
  await evaluate(`document.querySelector('#rtIndentPop [data-rt-indent-action="-1"]').click()`);
  await waitFor(
    `!document.querySelector('.block-unit[data-block-id=${JSON.stringify(paragraph.id)}]')?.dataset.rtIndent`,
    { label: "ordinary paragraph indentation removed" },
  );
  await sleep(120);
  assert.equal(
    await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(paragraphSelector)})).paddingLeft`),
    baseParagraph.padding,
  );
  await assertNoRuntimeErrors();
});

test("rich-text toolbar exposes the approved groups and the text-style menu", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(320);
  const layout = await evaluate(`(() => {
    const toolbar = document.querySelector("#editorToolbar");
    const actions = document.querySelector(".editor-actions").getBoundingClientRect();
    const overflow = document.querySelector("#toolbarOverflowBtn");
    const tools = Array.from(toolbar.querySelectorAll("[data-tool-id]"))
      .filter((button) => !button.closest("#toolbarMoreMenu"))
      .map((button) => button.dataset.toolId);
    const visible = Array.from(toolbar.querySelectorAll("button")).filter(
      (button) => !button.hidden && button.offsetParent !== null,
    );
    const groups = Array.from(toolbar.querySelectorAll(":scope > .editor-tool-group")).map(
      (group) => group.getAttribute("aria-label") || "",
    );
    return {
      tools,
      groups,
      clientWidth: toolbar.clientWidth,
      scrollWidth: toolbar.scrollWidth,
      overflowHidden: overflow ? overflow.hidden : true,
      overflowRect: overflow && !overflow.hidden ? overflow.getBoundingClientRect().toJSON() : null,
      actionsLeft: actions.left,
      lastVisibleRight: visible.length ? visible[visible.length - 1].getBoundingClientRect().right : 0,
      spacerGrow: toolbar.querySelector(".editor-overflow-spacer")
        ? getComputedStyle(toolbar.querySelector(".editor-overflow-spacer")).flexGrow
        : null,
    };
  })()`);
  assert.deepEqual(layout.tools, [
    "undo",
    "redo",
    "clearFormat",
    "bold",
    "italic",
    "underline",
    "strike",
    "textStyle",
    "textColor",
    "bgColor",
    "ul",
    "ol",
    "indent",
    "lineHeight",
    "link",
    "insertTable",
    "insertDivider",
    "insertSecret",
  ]);
  assert.deepEqual(layout.groups, ["编辑历史", "", "文字格式", "文字样式", "列表与段落", "插入"]);
  assert.equal(layout.clientWidth, layout.scrollWidth, "the default toolbar must not scroll horizontally");
  assert.equal(layout.overflowHidden, true, "all 18 tools fit at 1440px");
  assert.ok(layout.lastVisibleRight <= layout.actionsLeft, "the toolbar must not run under the edit/read switch");
  assert.equal(layout.spacerGrow, "1");
  assert.equal(await evaluate(`Boolean(document.getElementById("rtCodeStyleBtn"))`), false);
  assert.equal(await evaluate(`Boolean(document.getElementById("rtCodeStylePop"))`), false);

  await selectLeadPrefix(4);
  await waitFor(
    `!document.getElementById("rtTextStyleBtn")?.disabled && !document.querySelector('#editorToolbar [data-tool-id="bold"]')?.disabled`,
    { label: "inline controls enable for a text selection" },
  );
  await evaluate(`document.querySelector('#editorToolbar [data-tool-id="bold"]').click()`);
  await waitFor(`Boolean(document.querySelector("#blocks .doc-lede strong"))`, { label: "toolbar bold applied" });
  await sleep(200);
  let state = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return {
      boldText: lead.querySelector("strong")?.textContent || "",
      pressed: document.querySelector('#editorToolbar [data-tool-id="bold"]')?.getAttribute("aria-pressed"),
      model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 120) || "",
    };
  })()`);
  assert.equal(state.boldText, "这一页把", JSON.stringify(state));
  assert.ok(state.model.includes("<strong>这一页把</strong>"), state.model);
  assert.equal(state.pressed, "true");

  // Native execCommand collapses the selection after applying, so select the
  // same characters again before toggling the mark off.
  await selectLeadPrefix(4);
  await evaluate(`document.querySelector('#editorToolbar [data-tool-id="bold"]').click()`);
  await waitFor(`!document.querySelector("#blocks .doc-lede strong")`, { label: "toolbar bold toggled off" });
  await sleep(160);
  assert.equal(
    await evaluate(`window.VeinRichText.core.activeNote().blocks[0].html?.includes("<strong>")`),
    false,
  );
  await selectLeadPrefix(4);
  await evaluate(`document.querySelector("#rtTextStyleBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextStylePop"))`, { label: "text style popover" });
  const menu = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextStylePop");
    const rect = popover.getBoundingClientRect();
    return {
      labels: Array.from(popover.querySelectorAll("button .menu-label")).map((el) => el.textContent),
      role: popover.getAttribute("role"),
      withinViewport:
        rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
      expanded: document.querySelector("#rtTextStyleBtn")?.getAttribute("aria-expanded"),
    };
  })()`);
  assert.deepEqual(menu.labels, ["上标", "下标", "行内代码"]);
  assert.equal(menu.role, "menu");
  assert.equal(menu.withinViewport, true);
  assert.equal(menu.expanded, "true");
  await evaluate(`document.querySelector('#rtTextStylePop [data-rt-format="sup"]').click()`);
  await waitFor(`Boolean(document.querySelector("#blocks .doc-lede sup"))`, { label: "toolbar superscript applied" });
  await sleep(160);
  state = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return {
      sup: lead.querySelector("sup")?.textContent || "",
      popoverClosed: !document.querySelector("#rtTextStylePop"),
      model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 160) || "",
      pressed: document.querySelector("#rtTextStyleBtn")?.getAttribute("aria-pressed"),
    };
  })()`);
  assert.equal(state.sup, "这一页把", JSON.stringify(state));
  assert.ok(state.model.includes("<sup>这一页把</sup>"), state.model);
  assert.equal(state.popoverClosed, true);
  assert.equal(state.pressed, "true");
  await assertNoRuntimeErrors();
});

test("rich-text colour panel, automatic foreground and unified image-2 picker update the selection", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`(() => { try { localStorage.removeItem("vein.rt.recentColors.v1"); localStorage.removeItem("vein.rt.colorFormat.v1"); } catch {} })()`);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text color enabled" });
  await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop"))`, { label: "text color panel" });
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`, { label: "unified colour panel rendered" });
  let palette = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    const rect = popover.getBoundingClientRect();
    const style = getComputedStyle(popover);
    return {
      swatches: popover.querySelectorAll(".rt-cp-presets .rt-cp-swatch").length,
      resets: popover.querySelectorAll("[data-rt-cp-reset]").length,
      width: Math.round(rect.width),
      padding: style.padding,
      radius: style.borderRadius,
      withinViewport:
        rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
      expanded: document.querySelector("#rtTextColorBtn")?.getAttribute("aria-expanded"),
    };
  })()`);
  assert.equal(palette.swatches, 40);
  assert.equal(palette.resets, 1);
  assert.equal(palette.padding, "12px");
  assert.equal(palette.radius, "8px");
  assert.equal(palette.withinViewport, true);
  assert.equal(palette.expanded, "true");
  assert.ok(palette.width >= 250 && palette.width <= 260, `picker width ${palette.width}`);
  await evaluate(`document.querySelector('#rtTextColorPop .rt-cp-presets .rt-cp-swatch[data-rt-color-value="#0052d9"]').click()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(0, 82, 217)")`,
    { label: "preset colour applies live" },
  );
  assert.equal(await evaluate(`Boolean(document.querySelector("#rtTextColorPop"))`), true, "preset click keeps the panel open for continued tuning");
  assert.equal(
    await evaluate(`document.querySelector('#rtTextColorPop .rt-cp-presets .rt-cp-swatch[data-rt-color-value="#0052d9"]')?.getAttribute("aria-checked")`),
    "true",
  );
  await keydown(null, "Escape");
  await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "text color panel closes with Escape" });
  await sleep(160);
  let colored = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const span = Array.from(lead.querySelectorAll("span")).find(
      (node) => node.style.color && !node.closest(".rt-seed"),
    );
    return {
      color: span?.style.color || "",
      text: span?.textContent || "",
      model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 180) || "",
      pressed: document.querySelector("#rtTextColorBtn")?.getAttribute("aria-pressed"),
    };
  })()`);
  assert.equal(colored.color, "rgb(0, 82, 217)", JSON.stringify(colored));
  assert.equal(colored.text, "这一页把", JSON.stringify(colored));
  assert.ok(colored.model.includes("color: rgb(0, 82, 217)"), colored.model);
  assert.equal(colored.pressed, "true");

  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtBgColorBtn")?.disabled`, { label: "background color enabled" });
  await evaluate(`document.querySelector("#rtBgColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtBgColorPop .rt-cp"))`, { label: "background panel" });
  assert.equal(
    await evaluate(`document.querySelectorAll("#rtBgColorPop .rt-cp-presets .rt-cp-swatch").length`),
    40,
  );
  await evaluate(`document.querySelector('#rtBgColorPop .rt-cp-presets .rt-cp-swatch[data-rt-color-value="#fef3e6"]').click()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.backgroundColor === "rgb(254, 243, 230)")`,
    { label: "background preset applies live" },
  );
  await keydown(null, "Escape");
  await waitFor(`!document.querySelector("#rtBgColorPop")`, { label: "background panel closes after Escape" });
  await sleep(180);
  colored = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const span = Array.from(lead.querySelectorAll("span")).find(
      (node) => node.style.backgroundColor && !node.closest(".rt-seed"),
    );
    return {
      background: span?.style.backgroundColor || "",
      color: span?.style.color || "",
      computedColor: span ? getComputedStyle(span).color : "",
      computedBackground: span ? getComputedStyle(span).backgroundColor : "",
      auto: Boolean(span?.classList.contains("rt-auto-color")),
      text: span?.textContent || "",
      model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 240) || "",
    };
  })()`);
  assert.equal(colored.background, "rgb(254, 243, 230)", JSON.stringify(colored));
  assert.equal(colored.auto, false, "an explicit blue foreground must not be replaced by automatic dark ink");
  assert.equal(colored.text, "这一页把");
  assert.equal(colored.computedColor, "rgb(0, 82, 217)");
  assert.equal(colored.computedBackground, "rgb(254, 243, 230)");
  assert.ok(colored.model.includes("background-color: rgb(254, 243, 230)"), colored.model);

  // A fresh highlight without a custom text colour gets readable dark ink.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtBgColorBtn")?.disabled`, { label: "background color enabled on fresh page" });
  await evaluate(`document.querySelector("#rtBgColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtBgColorPop .rt-cp"))`, { label: "background panel on fresh page" });
  await evaluate(`document.querySelector('#rtBgColorPop .rt-cp-presets .rt-cp-swatch[data-rt-color-value="#fef3e6"]').click()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.backgroundColor === "rgb(254, 243, 230)")`,
    { label: "background picked on fresh page" },
  );
  await keydown(null, "Escape");
  await waitFor(`!document.querySelector("#rtBgColorPop")`, { label: "background picked on fresh page closes" });
  await sleep(180);
  colored = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const span = Array.from(lead.querySelectorAll("span")).find(
      (node) => node.style.backgroundColor && !node.closest(".rt-seed"),
    );
    const parentSpan = span?.parentElement?.closest("span");
    return {
      background: span?.style.backgroundColor || "",
      color: span?.style.color || "",
      auto: Boolean(span?.classList.contains("rt-auto-color") || parentSpan?.classList.contains("rt-auto-color")),
      autoAnywhere: Boolean(lead.querySelector(".rt-auto-color")),
      computedColor: span ? getComputedStyle(span).color : "",
      text: span?.textContent || "",
      model: window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 260) || "",
    };
  })()`);
  assert.equal(colored.background, "rgb(254, 243, 230)", JSON.stringify(colored));
  assert.equal(colored.autoAnywhere, true);
  assert.equal(colored.computedColor, "rgb(23, 24, 26)");
  assert.ok(colored.model.includes("rt-auto-color"), JSON.stringify(colored));
  assert.ok(colored.model.includes("background-color: rgb(254, 243, 230)"), colored.model);

  // Unified panel: live HEX / RGB input, invalid feedback, recent-colour pin,
  // and one Escape closes the whole panel returning focus to the editor.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`(() => { try { localStorage.removeItem("vein.rt.recentColors.v1"); localStorage.removeItem("vein.rt.colorFormat.v1"); } catch {} })()`);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text color enabled for unified panel" });
  await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`, { label: "unified colour panel opens" });
  await sleep(60);
  const picker = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    const node = popover.querySelector(".rt-cp");
    const rect = popover.getBoundingClientRect();
    return {
      inputs: popover.querySelectorAll("input").length,
      hasInput: Boolean(popover.querySelector("[data-rt-cp-input]")),
      nativeSelects: popover.querySelectorAll("select").length,
      formatText: popover.querySelector("[data-rt-cp-format-value]")?.textContent?.trim(),
      formatLabel: popover.querySelector("[data-rt-cp-format-trigger]")?.getAttribute("aria-label"),
      menuHidden: popover.querySelector("[data-rt-cp-format-menu]")?.hidden,
      sliders: Array.from(popover.querySelectorAll("[role=slider]")).map((slider) => slider.getAttribute("aria-label")),
      recentAdd: Boolean(popover.querySelector("[data-rt-cp-add]")),
      recentCount: popover.querySelectorAll("[data-rt-cp-recent] .rt-cp-swatch").length,
      mainPaletteOpen: Boolean(document.querySelector("#rtTextColorPop")),
      panelWidth: Math.round(rect.width),
      withinViewport:
        rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
      activeIsInput: document.activeElement?.matches?.("[data-rt-cp-input]") === true,
      nodeConnected: Boolean(node),
    };
  })()`);
  assert.equal(picker.inputs, 4, "HEX input plus the three RGB channel fields exist in the rendered panel");
  assert.equal(picker.hasInput, true);
  assert.equal(picker.nativeSelects, 0, "format choice is self-drawn, not a native select");
  assert.equal(picker.formatText, "HEX");
  assert.equal(picker.formatLabel, "颜色格式：HEX");
  assert.equal(picker.menuHidden, true);
  assert.deepEqual(picker.sliders, ["饱和度与明度", "色相"]);
  assert.equal(picker.recentAdd, true);
  assert.equal(picker.recentCount, 0);
  assert.equal(picker.mainPaletteOpen, true);
  assert.ok(picker.panelWidth >= 250 && picker.panelWidth <= 260, `picker width ${picker.panelWidth}`);
  assert.equal(picker.withinViewport, true);
  assert.equal(picker.activeIsInput, true);
  assert.equal(picker.nodeConnected, true);

  await setInput("#rtTextColorPop [data-rt-cp-input]", "0EA5E9");
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(14, 165, 233)")`,
    { label: "custom hex colour applies live" },
  );
  assert.equal(await evaluate(`document.querySelector("#rtTextColorPop") !== null`), true);
  assert.equal(await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-input]")?.getAttribute("aria-invalid")`), null);
  await setInput("#rtTextColorPop [data-rt-cp-input]", "ZZ");
  await sleep(100);
  assert.equal(await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-input]")?.getAttribute("aria-invalid")`), "true");
  assert.equal(
    await evaluate(`Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(14, 165, 233)")`),
    true,
    "invalid hex leaves the last valid colour applied",
  );
  await setInput("#rtTextColorPop [data-rt-cp-input]", "0EA5E9");
  await sleep(80);
  await evaluate(`(() => {
    document.querySelector("#rtTextColorPop [data-rt-cp-format-trigger]").click();
    document.querySelector('#rtTextColorPop [data-rt-cp-format-option="rgb"]').click();
  })()`);
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-value]")?.textContent?.trim() === "RGB"`, { label: "format menu switches to RGB" });
  await sleep(80);
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll("#rtTextColorPop [data-rt-cp-rgb-field]")).map((field) => field.value)`),
    ["14", "165", "233"],
  );
  assert.equal(await evaluate(`getComputedStyle(document.querySelector("#rtTextColorPop [data-rt-cp-input]")).display`), "none");
  await setInput('#rtTextColorPop [data-rt-cp-rgb-field="r"]', "300");
  await sleep(80);
  assert.equal(await evaluate(`document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="r"]')?.getAttribute("aria-invalid")`), "true");
  assert.equal(await evaluate(`document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="g"]')?.getAttribute("aria-invalid")`), null);
  assert.equal(
    await evaluate(`Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(14, 165, 233)")`),
    true,
    "an out-of-range RGB channel leaves the last valid colour applied",
  );
  await setInput('#rtTextColorPop [data-rt-cp-rgb-field="r"]', "14");
  await sleep(80);
  assert.equal(await evaluate(`document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="r"]')?.getAttribute("aria-invalid")`), null);
  const customModel = await evaluate(`window.VeinRichText.core.activeNote().blocks[0].html?.slice(0, 200) || ""`);
  assert.ok(customModel.includes("color: rgb(14, 165, 233)"), customModel);
  await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-add]").click()`);
  assert.equal(await evaluate(`document.querySelectorAll("#rtTextColorPop [data-rt-cp-recent] .rt-cp-swatch").length`), 1);
  assert.equal(await evaluate(`document.querySelector('#rtTextColorPop [data-rt-cp-recent] .rt-cp-swatch')?.getAttribute("data-rt-color-value")`), "#0ea5e9");
  await keydown('#rtTextColorPop [data-rt-cp-input]', "Escape");
  await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "Escape closes the unified colour panel" });
  await sleep(100);
  assert.equal(await evaluate(`Boolean(document.querySelector("#rtCustomColorPop"))`), false, "legacy secondary ring picker is gone");
  assert.equal(
    await evaluate(`Boolean(document.activeElement?.closest?.("#blocks .doc-lede"))`),
    true,
    "closing the colour panel with Escape returns keyboard focus to the editor selection",
  );
  await assertNoRuntimeErrors();
});

test("DSH menu density keeps menu cards at 4px, non-menu popups at 8px and bars at 4px", async () => {
  await gotoFresh();
  const result = await evaluate(`(() => {
    const cards = [
      ["menu", "toolbar overflow menu", "popover toolbar-more-menu"],
      ["menu", "block type menu", "popover block-type-menu"],
      ["menu", "heading level menu", "popover heading-level-menu"],
      ["menu", "block heading submenu", "popover block-heading-submenu"],
      ["menu", "more note menu", "popover more-menu"],
      ["menu", "tab context menu", "popover tab-context-menu"],
      ["menu", "editor context menu", "popover editor-context-menu"],
      ["menu", "graph options menu", "popover graph-options-menu"],
      ["menu", "workspace filter", "popover workspace-filter-pop"],
      ["menu", "filter submenu", "popover filter-sub-pop"],
      ["menu", "remote search menu", "popover info-select-menu remote-search-menu"],
      ["menu", "info select menu", "popover info-select-menu"],
      ["menu", "slash menu", "popover slash-menu"],
      ["menu", "code options menu", "popover code-options-menu"],
      ["menu", "folder action menu", "popover folder-action-menu"],
      ["menu", "note row menu", "popover note-row-menu"],
      ["menu", "app menu", "app-menu-popover"],
      ["menu", "text style popover", "popover rt-popover rt-popover--text-style"],
      ["menu", "indent popover", "popover rt-popover rt-popover--indent"],
      ["menu", "line height popover", "popover rt-popover rt-popover--lineheight"],
      ["nonmenu", "anchored link form", "popover link-edit-form"],
      ["nonmenu", "table size picker", "popover table-size-picker"],
      ["nonmenu", "date time panel", "popover date-time-pop is-time"],
      ["nonmenu", "date picker panel", "popover date-time-pop is-date"],
      ["nonmenu", "secret insert form", "popover secret-popover secret-insert-popover"],
      ["nonmenu", "secret edit form", "popover secret-popover secret-edit-popover"],
      ["nonmenu", "secret read card", "popover secret-popover secret-read-popover"],
      ["nonmenu", "colour panel", "popover rt-popover rt-popover--color rt-color-panel-pop"],
      ["nonmenu", "list style popover", "popover rt-popover rt-popover--list"],
      ["modal", "confirmation dialog", "dialog"],
      ["bar", "link hover bar", "popover link-hover-bar"],
      ["bar", "secret hover bar", "popover link-hover-bar secret-hover-bar"],
      ["bar", "selection toolbar", "popover selection-toolbar"],
    ];
    const root = document.createElement("div");
    root.style.cssText = "position:fixed;left:-10000px;top:0;width:320px";
    document.body.appendChild(root);
    const rows = cards.map(([kind, name, className]) => {
      const el = document.createElement("div");
      el.className = className;
      root.appendChild(el);
      const style = getComputedStyle(el);
      return {
        kind,
        name,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        radius: style.borderRadius,
        gap: style.gap,
      };
    });
    root.remove();
    const css = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const key of [
      "--popup-pad",
      "--popup-gap",
      "--date-time-wheel-gap",
      "--button-radius",
      "--popup-radius",
      "--hover-bar-radius",
      "--popup-item-height",
      "--popup-item-px",
      "--popup-item-radius",
      "--popup-caption-pad",
      "--popup-menu-pad",
      "--popup-menu-row-gap",
      "--popup-menu-row-pad-block",
      "--popup-menu-icon-gap",
      "--popup-menu-icon-size",
      "--popup-menu-line-height",
      "--popup-menu-separator-height",
    ]) tokens[key] = css.getPropertyValue(key).trim();
    return { rows, tokens };
  })()`);
  assert.equal(result.tokens["--popup-pad"], "12px");
  assert.equal(result.tokens["--popup-gap"], "0px");
  assert.equal(result.tokens["--date-time-wheel-gap"], "2px");
  assert.equal(result.tokens["--button-radius"], "8px");
  assert.equal(result.tokens["--popup-radius"], "8px");
  assert.equal(result.tokens["--hover-bar-radius"], "12px");
  assert.equal(result.tokens["--popup-item-height"], "30px");
  assert.equal(result.tokens["--popup-item-px"], "8px");
  assert.equal(result.tokens["--popup-item-radius"], "6px");
  assert.equal(result.tokens["--popup-caption-pad"], "8px");
  assert.equal(result.tokens["--popup-menu-pad"], "4px");
  assert.equal(result.tokens["--popup-menu-row-gap"], "4px");
  assert.equal(result.tokens["--popup-menu-row-pad-block"], "4px");
  assert.equal(result.tokens["--popup-menu-icon-gap"], "6px");
  assert.equal(result.tokens["--popup-menu-icon-size"], "14px");
  assert.equal(result.tokens["--popup-menu-line-height"], "20px");
  assert.match(result.tokens["--popup-menu-separator-height"], /^(?:0?\.5)px$/);
  const expected = {
    menu: { padding: "4px", radius: "8px", gap: "0px" },
    nonmenu: { padding: "12px", radius: "8px" },
    modal: { padding: "24px", radius: "16px" },
    bar: { padding: "4px", radius: "12px" },
  };
  const counts = { menu: 0, nonmenu: 0, modal: 0, bar: 0 };
  for (const row of result.rows) {
    counts[row.kind] += 1;
    const want = expected[row.kind];
    assert.deepEqual(row.padding, Array(4).fill(want.padding), `${row.name} four-side padding`);
    assert.equal(row.radius, want.radius, `${row.name} radius`);
    if (want.gap) assert.equal(row.gap, want.gap, `${row.name} layout gap`);
  }
  assert.deepEqual(counts, { menu: 20, nonmenu: 9, modal: 1, bar: 3 });
  await assertNoRuntimeErrors();
});

test("menu and select rows use the 30px DSH rhythm with Vein radii, fonts and 4px row gaps", async () => {
  await gotoFresh();
  const out = await evaluate(`(() => {
    const root = document.createElement("div");
    root.id = "ui-dsh-style-probe";
    root.style.cssText = "position:fixed;left:-10000px;top:0;width:320px";
    document.body.appendChild(root);
    const make = (tag, className, parent, html = "") => {
      const el = document.createElement(tag);
      el.className = className;
      if (html) el.innerHTML = html;
      parent.appendChild(el);
      return el;
    };
    const result = {};
    const row = (el) => {
      const s = getComputedStyle(el);
      return {
        height: Math.round(el.getBoundingClientRect().height),
        padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft],
        gap: s.gap,
        radius: s.borderRadius,
        lineHeight: s.lineHeight,
        marginTop: s.marginTop,
      };
    };
    const icon = (el) => {
      const s = getComputedStyle(el);
      return { width: s.width, height: s.height };
    };
    const label = (el) => {
      const s = getComputedStyle(el);
      return {
        padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft],
        lineHeight: s.lineHeight,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
      };
    };
    const more = make("div", "popover more-menu", root);
    const moreFirst = make("button", "menu-item", more, '<svg class="icon"></svg><span class="menu-label">保存当前修改</span><svg class="icon menu-check"></svg>');
    moreFirst.id = "uiDshMoreFirst";
    const moreSecond = make("button", "menu-item", more, '<svg class="icon"></svg><span class="menu-label">复制 Markdown</span>');
    const separator = make("span", "menu-separator", more);
    const sepStyle = getComputedStyle(separator);
    result.more = {
      first: row(moreFirst),
      second: row(moreSecond),
      icon: icon(moreFirst.querySelector(".menu-item > .icon") || moreFirst.querySelector(".icon")),
      check: icon(moreFirst.querySelector(".menu-check")),
      separator: { height: sepStyle.height, margin: [sepStyle.marginTop, sepStyle.marginRight, sepStyle.marginBottom, sepStyle.marginLeft] },
    };

    const filter = make("div", "popover workspace-filter-pop", root);
    const group = make("div", "filter-pop-group", filter);
    const filterLabel = make("span", "filter-pop-label", group, "筛选笔记");
    const filterFirst = make("button", "filter-pop-item", group, '<svg class="icon"></svg><span class="filter-pop-text">全部笔记</span><svg class="icon filter-pop-check"></svg>');
    filterFirst.id = "uiDshFilterFirst";
    const filterSecond = make("button", "filter-pop-item", group, '<svg class="icon"></svg><span class="filter-pop-text">仅显示评审</span><span class="filter-pop-count">3</span>');
    result.filter = {
      label: label(filterLabel),
      first: row(filterFirst),
      second: row(filterSecond),
      icon: icon(filterFirst.querySelector(".icon")),
      textLineHeight: getComputedStyle(filterFirst.querySelector(".filter-pop-text")).lineHeight,
    };

    const select = make("div", "popover info-select-menu remote-search-menu", root);
    const selectFirst = make("button", "info-select-option remote-search-option", select, '<svg class="icon info-select-check"></svg><span class="remote-search-option-title">全部笔记</span>');
    const selectSecond = make("button", "info-select-option remote-search-option", select, '<svg class="icon info-select-check"></svg><span class="remote-search-option-title">仅显示评审</span>');
    result.select = {
      containerGap: getComputedStyle(select).gap,
      first: row(selectFirst),
      second: row(selectSecond),
      check: icon(selectFirst.querySelector(".info-select-check")),
    };

    const app = make("div", "app-menu-popover", root);
    const appFirst = make("button", "app-menu-item", app, '<svg class="icon"></svg><span>检查更新…</span>');
    appFirst.id = "uiDshAppFirst";
    const appSecond = make("button", "app-menu-item", app, '<svg class="icon"></svg><span>关于知脉</span>');
    result.app = { first: row(appFirst), second: row(appSecond), icon: icon(appFirst.querySelector(".icon")) };

    const graph = make("div", "popover graph-options-menu", root);
    const graphCaption = make("p", "graph-menu-caption", graph, "图谱显示");
    const graphFirst = make("button", "graph-menu-toggle", graph, '<span class="graph-menu-option-text">显示标签</span><span class="graph-menu-switch"></span>');
    graphFirst.id = "uiDshGraphFirst";
    const graphSecond = make("button", "graph-menu-toggle", graph, '<span class="graph-menu-option-text">显示连线</span><span class="graph-menu-switch"></span>');
    result.graph = { caption: label(graphCaption), first: row(graphFirst), second: row(graphSecond) };

    const toolbar = make("div", "popover toolbar-more-menu", root);
    const toolbarHeading = make("p", "toolbar-more-heading", toolbar, "插入");
    const toolbarFirst = make("button", "editor-tool-button editor-icon-button", toolbar, '<svg class="icon"></svg>');
    toolbarFirst.setAttribute("aria-label", "插入链接");
    toolbarFirst.id = "uiDshToolbarFirst";
    const toolbarSecond = make("button", "editor-tool-button editor-icon-button", toolbar, '<svg class="icon"></svg>');
    toolbarSecond.setAttribute("aria-label", "插入表格");
    const toolbarGlyphRow = make("button", "editor-tool-button rt-picker", toolbar, '<span class="rt-glyph rt-glyph-marker"><svg></svg></span><span class="menu-label">背景颜色</span>');
    toolbarGlyphRow.setAttribute("aria-label", "背景颜色");
    result.toolbar = {
      heading: label(toolbarHeading),
      first: row(toolbarFirst),
      second: row(toolbarSecond),
      icon: icon(toolbarFirst.querySelector(".icon")),
      glyph: icon(toolbarGlyphRow.querySelector(".rt-glyph")),
      glyphSvg: icon(toolbarGlyphRow.querySelector(".rt-glyph > svg")),
    };

    const rt = make("div", "popover rt-popover rt-popover--text-style", root);
    const rtFirst = make("button", "menu-item rt-menu-item", rt, '<svg class="icon"></svg><span class="menu-label">上标</span><svg class="icon rt-item-check"></svg>');
    const rtSecond = make("button", "menu-item rt-menu-item", rt, '<svg class="icon"></svg><span class="menu-label">下标</span><svg class="icon rt-item-check"></svg>');
    result.rt = {
      first: row(rtFirst),
      second: row(rtSecond),
      icon: icon(rtFirst.querySelector(".icon")),
      check: icon(rtFirst.querySelector(".rt-item-check")),
    };

    const rtValue = make("div", "popover rt-popover rt-popover--lineheight", root);
    const rtValueFirst = make("button", "menu-item rt-menu-item rt-value-item", rtValue, '<span class="menu-label">默认</span><span class="rt-value-number">1.5</span>');
    const rtValueSecond = make("button", "menu-item rt-menu-item rt-value-item", rtValue, '<span class="menu-label">1.5</span><span class="rt-value-number">1.5</span>');
    result.rtValue = {
      first: row(rtValueFirst),
      second: row(rtValueSecond),
      numberLineHeight: getComputedStyle(rtValueFirst.querySelector(".rt-value-number")).lineHeight,
    };

    const block = make("div", "popover block-type-menu", root);
    const blockFirst = make("button", "menu-item", block, '<span class="menu-label">正文</span>');
    const anchor = make("div", "block-heading-submenu-anchor", block);
    const blockTitle = make("button", "menu-item block-heading-parent", anchor, '<span class="menu-label">标题</span>');
    const blockNext = make("button", "menu-item", block, '<span class="menu-label">代码块</span>');
    result.block = {
      first: row(blockFirst),
      title: row(blockTitle),
      next: row(blockNext),
      anchorMargin: getComputedStyle(anchor).marginTop,
    };

    const code = make("div", "popover code-options-menu", root);
    const codeLabel = make("p", "code-options-label", code, "显示与排版");
    const codeFirst = make("button", "menu-item", code, '<svg class="icon"></svg><span class="menu-label">自动换行</span><svg class="icon menu-check"></svg>');
    const codeSecond = make("button", "menu-item", code, '<svg class="icon"></svg><span class="menu-label">显示行号</span><svg class="icon menu-check"></svg>');
    result.code = {
      label: label(codeLabel),
      first: row(codeFirst),
      second: row(codeSecond),
      icon: icon(codeFirst.querySelector(".icon")),
    };

    const slash = make("div", "popover slash-menu", root);
    const slashFirst = make("button", "menu-item", slash, '<svg class="icon"></svg><span class="menu-label">正文</span>');
    slashFirst.id = "uiDshSlashFirst";
    const slashSecond = make("button", "menu-item", slash, '<svg class="icon"></svg><span class="menu-label">标题 1</span>');
    result.slash = { first: row(slashFirst), second: row(slashSecond), icon: icon(slashFirst.querySelector(".icon")) };

    const context = make("div", "popover editor-context-menu", root);
    const contextFirst = make("button", "menu-item", context, '<svg class="icon"></svg><span class="menu-label">转化为</span>');
    const contextSecond = make("button", "menu-item", context, '<svg class="icon"></svg><span class="menu-label">复制</span>');
    result.context = { first: row(contextFirst), second: row(contextSecond), icon: icon(contextFirst.querySelector(".icon")) };

    const timeCol = make("div", "dt-time-col", root);
    const timeStyle = getComputedStyle(timeCol);
    result.timeCol = {
      gap: timeStyle.gap,
      height: timeStyle.height,
      paddingTop: timeStyle.paddingTop,
      paddingBottom: timeStyle.paddingBottom,
    };
    const colorProbe = (name) => {
      const sample = document.createElement("span");
      sample.style.background = "var(" + name + ")";
      root.appendChild(sample);
      const value = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return value;
    };
    result.palette = {
      menu: colorProbe("--a-020"),
      app: colorProbe("--a-006"),
      filter: colorProbe("--a-023"),
      graph: colorProbe("--surface-hover"),
    };
    return result;
  })()`);

  const expectedRow = (value, name, marginTop = "0px") => {
    assert.equal(value.height, 30, `${name} height: ${JSON.stringify(value)}`);
    assert.deepEqual(value.padding, ["4px", "8px", "4px", "8px"], `${name} padding`);
    assert.equal(value.gap, "6px", `${name} icon gap`);
    assert.equal(value.radius, "6px", `${name} radius`);
    assert.equal(value.lineHeight, "20px", `${name} line height`);
    assert.equal(value.marginTop, marginTop, `${name} row gap`);
  };
  const expectedLabel = (value, name) => {
    assert.deepEqual(value.padding, ["8px", "8px", "8px", "8px"], `${name} square padding`);
    assert.equal(value.lineHeight, "15px", `${name} line height`);
    assert.equal(value.fontSize, "11.5px", `${name} keeps Vein font size`);
    assert.equal(value.fontWeight, "500", `${name} keeps Vein font weight`);
  };
  const expectedIcon = (value, name) => {
    assert.deepEqual(value, { width: "14px", height: "14px" }, `${name} icon size`);
  };

  expectedRow(out.more.first, "more-menu first row");
  expectedRow(out.more.second, "more-menu second row", "4px");
  expectedIcon(out.more.icon, "more-menu icon");
  expectedIcon(out.more.check, "more-menu check");
  assert.deepEqual(out.more.separator, { height: "0.5px", margin: ["3px", "8px", "3px", "8px"] });

  expectedLabel(out.filter.label, "filter heading");
  expectedRow(out.filter.first, "filter first row");
  expectedRow(out.filter.second, "filter second row", "4px");
  expectedIcon(out.filter.icon, "filter icon");
  assert.equal(out.filter.textLineHeight, "20px");

  assert.equal(out.select.containerGap, "0px");
  expectedRow(out.select.first, "select first option");
  expectedRow(out.select.second, "select second option", "4px");
  expectedIcon(out.select.check, "select check");

  expectedRow(out.app.first, "app menu first row");
  expectedRow(out.app.second, "app menu second row", "4px");
  expectedIcon(out.app.icon, "app menu icon");

  expectedLabel(out.graph.caption, "graph caption");
  expectedRow(out.graph.first, "graph first row");
  expectedRow(out.graph.second, "graph second row", "4px");

  expectedLabel(out.toolbar.heading, "toolbar heading");
  expectedRow(out.toolbar.first, "toolbar first row");
  expectedRow(out.toolbar.second, "toolbar second row", "4px");
  expectedIcon(out.toolbar.icon, "toolbar row icon");
  expectedIcon(out.toolbar.glyph, "toolbar row glyph");
  expectedIcon(out.toolbar.glyphSvg, "toolbar row glyph artwork");

  expectedRow(out.rt.first, "rt first row");
  expectedRow(out.rt.second, "rt second row", "4px");
  expectedIcon(out.rt.icon, "rt row icon");
  expectedIcon(out.rt.check, "rt check");

  expectedRow(out.rtValue.first, "rt value first row");
  expectedRow(out.rtValue.second, "rt value second row", "4px");
  assert.equal(out.rtValue.numberLineHeight, "20px", "rt value number follows dense row line-height");

  expectedRow(out.block.first, "block first row");
  expectedRow(out.block.title, "block title row");
  expectedRow(out.block.next, "block next row", "4px");
  assert.equal(out.block.anchorMargin, "4px");

  expectedLabel(out.code.label, "code options heading");
  expectedRow(out.code.first, "code options first row");
  expectedRow(out.code.second, "code options second row", "4px");
  expectedIcon(out.code.icon, "code options row icon");

  expectedRow(out.slash.first, "slash first row");
  expectedRow(out.slash.second, "slash second row", "4px");
  expectedIcon(out.slash.icon, "slash row icon");

  expectedRow(out.context.first, "context first row");
  expectedRow(out.context.second, "context second row", "4px");
  expectedIcon(out.context.icon, "context row icon");

  assert.deepEqual(out.timeCol, { gap: "2px", height: "172px", paddingTop: "70px", paddingBottom: "70px" });

  await send("DOM.enable");
  await send("CSS.enable");
  const { root: documentRoot } = await send("DOM.getDocument", { depth: 0 });
  const forcedBackground = async (selector, pseudo) => {
    const { nodeId } = await send("DOM.querySelector", { nodeId: documentRoot.nodeId, selector });
    assert.ok(nodeId, `missing forced-state probe ${selector}`);
    await send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [pseudo] });
    // Rows animate their background, so let the forced state settle before
    // comparing the final Vein colour (not an in-between transition frame).
    await sleep(220);
    const value = await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor`);
    await send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    return value;
  };
  try {
    for (const [pseudo, state] of [
      ["hover", "hover"],
      ["focus-visible", "focus-visible"],
    ]) {
      assert.equal(await forcedBackground("#uiDshMoreFirst", pseudo), out.palette.menu, `menu ${state} keeps Vein a-020`);
      assert.equal(await forcedBackground("#uiDshSlashFirst", pseudo), out.palette.menu, `slash ${state} keeps Vein a-020`);
      assert.equal(await forcedBackground("#uiDshToolbarFirst", pseudo), out.palette.menu, `toolbar ${state} keeps Vein a-020`);
      assert.equal(await forcedBackground("#uiDshAppFirst", pseudo), out.palette.app, `app menu ${state} keeps Vein a-006`);
      assert.equal(await forcedBackground("#uiDshFilterFirst", pseudo), out.palette.filter, `filter ${state} keeps Vein a-023`);
      assert.equal(await forcedBackground("#uiDshGraphFirst", pseudo), out.palette.graph, `graph ${state} keeps Vein surface-hover`);
    }
  } finally {
    await evaluate(`document.getElementById("ui-dsh-style-probe")?.remove()`);
  }
  await assertNoRuntimeErrors();
});

test("HEX/RGB format picker uses a positioned Vein listbox with pointer, keyboard and shared persistence", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`(() => { try { localStorage.removeItem("vein.rt.colorFormat.v1"); } catch {} })()`);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text colour trigger enabled for format menu" });
  const colorTrigger = await rect("#rtTextColorBtn");
  await movePointer(colorTrigger.cx, colorTrigger.cy, 2);
  await clickPoint(colorTrigger.cx, colorTrigger.cy);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`, { label: "colour panel for self-drawn format menu" });
  await sleep(120);
  const initial = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    const trigger = popover.querySelector("[data-rt-cp-format-trigger]");
    const menu = popover.querySelector("[data-rt-cp-format-menu]");
    return {
      nativeSelects: popover.querySelectorAll("select").length,
      tagName: trigger?.tagName,
      triggerWidth: Math.round(trigger?.getBoundingClientRect().width ?? 0),
      triggerHeight: Math.round(trigger?.getBoundingClientRect().height ?? 0),
      triggerRadius: trigger ? getComputedStyle(trigger).borderRadius : "",
      formatText: trigger?.querySelector("[data-rt-cp-format-value]")?.textContent?.trim(),
      label: trigger?.getAttribute("aria-label"),
      haspopup: trigger?.getAttribute("aria-haspopup"),
      expanded: trigger?.getAttribute("aria-expanded"),
      controls: trigger?.getAttribute("aria-controls"),
      menuId: menu?.id,
      menuHidden: menu?.hidden,
      menuRole: menu?.getAttribute("role"),
      optionCount: menu?.querySelectorAll('[role="option"]').length,
    };
  })()`);
  assert.equal(initial.nativeSelects, 0, "the picker must not rely on a native select popup");
  assert.equal(initial.tagName, "BUTTON");
  assert.deepEqual({ w: initial.triggerWidth, h: initial.triggerHeight, radius: initial.triggerRadius }, { w: 73, h: 28, radius: "8px" });
  assert.equal(initial.formatText, "HEX");
  assert.equal(initial.label, "颜色格式：HEX");
  assert.equal(initial.haspopup, "listbox");
  assert.equal(initial.expanded, "false");
  assert.equal(initial.menuId, initial.controls);
  assert.equal(initial.menuHidden, true);
  assert.equal(initial.menuRole, "listbox");
  assert.equal(initial.optionCount, 2);

  const formatTrigger = await rect("#rtTextColorPop [data-rt-cp-format-trigger]");
  const hexField = await rect("#rtTextColorPop [data-rt-cp-input]");
  assert.deepEqual({ w: Math.round(hexField.width), h: Math.round(hexField.height) }, { w: 155, h: 28 });
  await movePointer(formatTrigger.cx, formatTrigger.cy, 2);
  await clickPoint(formatTrigger.cx, formatTrigger.cy);
  await waitFor(`!document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden`, { label: "self-drawn format menu opens" });
  await sleep(120);
  const opened = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    const trigger = popover.querySelector("[data-rt-cp-format-trigger]");
    const menu = popover.querySelector("[data-rt-cp-format-menu]");
    const triggerBox = trigger.getBoundingClientRect();
    const menuBox = menu.getBoundingClientRect();
    const popoverBox = popover.getBoundingClientRect();
    const menuStyle = getComputedStyle(menu);
    const options = Array.from(menu.querySelectorAll('[role="option"]')).map((option) => {
      const style = getComputedStyle(option);
      const box = option.getBoundingClientRect();
      return {
        key: option.getAttribute("data-rt-cp-format-option"),
        text: option.textContent.trim(),
        selected: option.getAttribute("aria-selected"),
        height: Math.round(box.height),
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        radius: style.borderRadius,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
      };
    });
    return {
      expanded: trigger.getAttribute("aria-expanded"),
      triggerBox: { left: triggerBox.left, right: triggerBox.right, bottom: triggerBox.bottom },
      menuBox: { left: menuBox.left, top: menuBox.top, right: menuBox.right, bottom: menuBox.bottom, width: menuBox.width, height: menuBox.height },
      popoverBox: { left: popoverBox.left, top: popoverBox.top, right: popoverBox.right, bottom: popoverBox.bottom },
      menuRadius: menuStyle.borderRadius,
      menuPadding: menuStyle.padding,
      menuZ: menuStyle.zIndex,
      menuBackground: menuStyle.backgroundColor,
      options,
      activeOption: document.activeElement?.getAttribute("data-rt-cp-format-option"),
    };
  })()`);
  assert.equal(opened.expanded, "true");
  assert.ok(Math.abs(opened.menuBox.left - opened.triggerBox.left) <= 1, JSON.stringify(opened));
  assert.ok(Math.abs(opened.menuBox.top - opened.triggerBox.bottom - 4) <= 1, JSON.stringify(opened));
  assert.equal(Math.round(opened.menuBox.width), 104);
  assert.equal(Math.round(opened.menuBox.height), 72);
  assert.ok(opened.menuBox.left >= opened.popoverBox.left && opened.menuBox.right <= opened.popoverBox.right);
  assert.ok(opened.menuBox.top >= opened.popoverBox.top && opened.menuBox.bottom <= opened.popoverBox.bottom);
  assert.equal(opened.menuRadius, "8px");
  assert.equal(opened.menuPadding, "4px");
  assert.equal(opened.menuZ, "20");
  assert.notEqual(opened.menuBackground, "rgba(0, 0, 0, 0)");
  assert.equal(opened.activeOption, "hex");
  assert.deepEqual(opened.options.map((option) => [option.key, option.text, option.selected]), [
    ["hex", "HEX", "true"],
    ["rgb", "RGB", "false"],
  ]);
  for (const option of opened.options) {
    assert.equal(option.height, 30, JSON.stringify(option));
    assert.deepEqual(option.padding, ["4px", "8px", "4px", "8px"], JSON.stringify(option));
    assert.equal(option.radius, "6px", JSON.stringify(option));
    assert.equal(option.fontSize, "13px", JSON.stringify(option));
    assert.equal(option.lineHeight, "20px", JSON.stringify(option));
  }
  assert.equal(opened.options[0].fontWeight, "500");
  assert.equal(opened.options[1].fontWeight, "400");

  const rgbOption = await rect('#rtTextColorPop [data-rt-cp-format-option="rgb"]');
  await movePointer(rgbOption.cx, rgbOption.cy, 2);
  await clickPoint(rgbOption.cx, rgbOption.cy);
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-value]")?.textContent?.trim() === "RGB"`, { label: "RGB option selects through the self-drawn menu" });
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden === true`, { label: "format menu closes after choosing RGB" });
  await sleep(120);
  const selected = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    const trigger = popover.querySelector("[data-rt-cp-format-trigger]");
    const group = popover.querySelector("[data-rt-cp-rgb]");
    return {
      label: trigger.getAttribute("aria-label"),
      expanded: trigger.getAttribute("aria-expanded"),
      menuHidden: popover.querySelector("[data-rt-cp-format-menu]").hidden,
      rgbDisplay: getComputedStyle(group).display,
      rgbHidden: group.hidden,
      hexDisplay: getComputedStyle(popover.querySelector("[data-rt-cp-input]")).display,
      activeField: document.activeElement?.getAttribute("data-rt-cp-rgb-field"),
      fields: Array.from(group.querySelectorAll("[data-rt-cp-rgb-field]")).map((field) => field.value),
      storage: localStorage.getItem("vein.rt.colorFormat.v1"),
      nativeSelects: popover.querySelectorAll("select").length,
    };
  })()`);
  assert.equal(selected.label, "颜色格式：RGB");
  assert.equal(selected.expanded, "false");
  assert.equal(selected.menuHidden, true);
  assert.equal(selected.rgbHidden, false);
  assert.equal(selected.rgbDisplay, "flex");
  assert.equal(selected.hexDisplay, "none");
  assert.equal(selected.activeField, "r");
  assert.equal(selected.storage, "rgb");
  assert.equal(selected.nativeSelects, 0);
  assert.equal(selected.fields.length, 3);
  assert.ok(selected.fields.every((field) => /^\d{1,3}$/.test(field)), JSON.stringify(selected));
  const rgbGroup = await rect("#rtTextColorPop [data-rt-cp-rgb]");
  assert.deepEqual({ w: Math.round(rgbGroup.width), h: Math.round(rgbGroup.height) }, { w: 155, h: 28 }, "RGB channels share the HEX field footprint");

  // Real CDP typing through applyColor: each live update must leave focus on the
  // channel being edited, and invalid input must restore the last valid value.
  for (const [field, text] of [["r", "10"], ["g", "20"], ["b", "30"]]) {
    await evaluate(`(() => { const el = document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="${field}"]'); el.focus(); el.select(); })()`);
    await send("Input.insertText", { text });
    await waitFor(`document.activeElement?.getAttribute?.("data-rt-cp-rgb-field") === "${field}"`, { label: `live RGB typing keeps focus on ${field}` });
  }
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(10, 20, 30)")`,
    { label: "real RGB typing applies the colour live without losing the selection" },
  );
  await evaluate(`(() => { const el = document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="r"]'); el.focus(); el.select(); })()`);
  await send("Input.insertText", { text: "256" });
  await waitFor(`document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="r"]')?.getAttribute("aria-invalid") === "true"`, { label: "out-of-range RGB marks only the active field invalid" });
  assert.equal(await evaluate(`document.activeElement?.getAttribute?.("data-rt-cp-rgb-field")`), "r");
  assert.equal(
    await evaluate(`Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(10, 20, 30)")`),
    true,
    "invalid raw RGB typing does not replace the applied colour",
  );
  await evaluate(`document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="r"]')?.blur()`);
  await waitFor(
    `(() => { const el = document.querySelector('#rtTextColorPop [data-rt-cp-rgb-field="r"]'); return el?.value === "10" && !el.hasAttribute("aria-invalid"); })()`,
    { label: "invalid RGB restores the last valid value on blur" },
  );

  await evaluate(`document.querySelector('#rtTextColorPop .rt-cp-presets .rt-cp-swatch[data-rt-color-value="#e34d59"]').click()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color === "rgb(227, 77, 89)")`,
    { label: "RGB format still applies presets live" },
  );
  await waitFor(
    `Array.from(document.querySelectorAll("#rtTextColorPop [data-rt-cp-rgb-field]")).map((field) => field.value).join(",") === "227,77,89"`,
    { label: "RGB fields follow a preset colour" },
  );
  assert.equal(await evaluate(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`), true);

  await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-format-trigger]").focus()`);
  await keydown("#rtTextColorPop [data-rt-cp-format-trigger]", "ArrowDown");
  await waitFor(`!document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden`, { label: "keyboard opens format menu" });
  await sleep(80);
  assert.equal(await evaluate(`document.activeElement?.getAttribute("data-rt-cp-format-option")`), "rgb");
  await keydown(null, "ArrowUp");
  await sleep(80);
  assert.equal(await evaluate(`document.activeElement?.getAttribute("data-rt-cp-format-option")`), "hex");
  await keydown(null, "Enter");
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-value]")?.textContent?.trim() === "HEX"`, { label: "keyboard selects HEX" });
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden === true`, { label: "format menu closes after keyboard selection" });
  await sleep(100);
  assert.equal(await evaluate(`document.activeElement?.matches?.("[data-rt-cp-input]") === true`), true);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector("#rtTextColorPop [data-rt-cp-rgb]")).display`), "none");
  assert.equal(await evaluate(`localStorage.getItem("vein.rt.colorFormat.v1")`), "hex");

  await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-format-trigger]").click()`);
  await waitFor(`!document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden`, { label: "menu opens before Escape" });
  await sleep(80);
  await keydown(null, "Escape");
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden === true`, { label: "Escape closes only the format menu" });
  await sleep(100);
  assert.equal(await evaluate(`Boolean(document.querySelector("#rtTextColorPop"))`), true, "Escape in the format menu leaves the colour panel open");
  assert.equal(await evaluate(`document.activeElement?.hasAttribute("data-rt-cp-format-trigger")`), true);
  assert.equal(await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-format-trigger]")?.getAttribute("aria-expanded")`), "false");

  await clickPoint(formatTrigger.cx, formatTrigger.cy);
  await waitFor(`!document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden`, { label: "menu opens before inside click" });
  const recentTitle = await rect("#rtTextColorPop .rt-cp-section-title");
  await movePointer(recentTitle.cx, recentTitle.cy, 2);
  await clickPoint(recentTitle.cx, recentTitle.cy);
  await waitFor(`document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.hidden === true`, { label: "click inside the panel dismisses only the format menu" });
  assert.equal(await evaluate(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`), true);

  assert.equal(await evaluate(`document.querySelector("#rtTextColorPop [data-rt-cp-format-menu]")?.id`), initial.menuId);
  await keydown("#rtTextColorPop [data-rt-cp-format-trigger]", "Escape");
  await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "whole colour panel closes from the trigger" });
  await sleep(100);
  assert.equal(await evaluate(`Boolean(document.activeElement?.closest?.("#blocks .doc-lede"))`), true);

  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtBgColorBtn")?.disabled`, { label: "background colour trigger enabled for shared format" });
  const bgTrigger = await rect("#rtBgColorBtn");
  await movePointer(bgTrigger.cx, bgTrigger.cy, 2);
  await clickPoint(bgTrigger.cx, bgTrigger.cy);
  await waitFor(`Boolean(document.querySelector("#rtBgColorPop .rt-cp"))`, { label: "background colour panel for shared format" });
  await sleep(120);
  const shared = await evaluate(`(() => {
    const popover = document.querySelector("#rtBgColorPop");
    return {
      format: popover.querySelector("[data-rt-cp-format-value]")?.textContent?.trim(),
      label: popover.querySelector("[data-rt-cp-format-trigger]")?.getAttribute("aria-label"),
      menuId: popover.querySelector("[data-rt-cp-format-menu]")?.id,
      controls: popover.querySelector("[data-rt-cp-format-trigger]")?.getAttribute("aria-controls"),
      nativeSelects: popover.querySelectorAll("select").length,
      presets: popover.querySelectorAll(".rt-cp-presets .rt-cp-swatch").length,
    };
  })()`);
  assert.equal(shared.format, "HEX");
  assert.equal(shared.label, "颜色格式：HEX");
  assert.notEqual(shared.menuId, initial.menuId, "each colour panel owns a unique format-menu id");
  assert.equal(shared.controls, shared.menuId);
  assert.equal(shared.nativeSelects, 0);
  assert.equal(shared.presets, 40);
  await keydown("#rtBgColorPop [data-rt-cp-format-trigger]", "Escape");
  await waitFor(`!document.querySelector("#rtBgColorPop")`, { label: "background colour panel closes" });
  await assertNoRuntimeErrors();
});

test("tab dragging uses an in-page ghost, an empty source slot and a conditional accent drop line", async () => {
  await gotoFresh();
  const initial = await evaluate(`(() => {
    window.__tabDragEvents = [];
    for (const type of ["dragstart", "pointerdown", "pointermove", "pointerup", "pointercancel"]) {
      window.addEventListener(type, (event) => {
        if (!(event.target instanceof Element) || !event.target.closest("#docTabsViewport")) return;
        window.__tabDragEvents.push({ type, pointerId: event.pointerId ?? null });
        if (type === "pointerdown") window.__tabPointerId = event.pointerId;
      }, true);
    }
    const tabs = Array.from(document.querySelectorAll("#docTabsViewport .doc-tab"));
    return {
      ids: tabs.map((tab) => tab.dataset.tabId),
      titles: tabs.map((tab) => tab.querySelector(".doc-tab-title")?.textContent || ""),
      activeId: document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId,
      draggable: tabs.filter((tab) => tab.hasAttribute("draggable")).length,
    };
  })()`);
  assert.ok(initial.ids.length >= 3, "default workspace needs at least three tabs");
  assert.equal(initial.draggable, 0, "tabs no longer advertise native HTML5 drag");
  const [firstId, secondId] = initial.ids;
  const secondTitle = initial.titles[1];
  const secondTab = `#docTabsViewport .doc-tab[data-tab-id="${secondId}"]`;
  const secondSelect = `${secondTab} .doc-tab-select`;
  const source = await rect(secondSelect);
  const sourceTab = await rect(secondTab);
  await movePointer(source.cx, source.cy, 2);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: source.cx, y: source.cy, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: source.cx - 4, y: source.cy, button: "left", buttons: 1 });
  await sleep(100);
  assert.deepEqual(
    await evaluate(`({ ghosts: document.querySelectorAll(".tab-drag-ghost").length, placeholders: document.querySelectorAll(".doc-tab.is-drag-placeholder").length })`),
    { ghosts: 0, placeholders: 0 },
    "moving under 5px must not start a drag",
  );
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: source.cx - 10, y: source.cy, button: "left", buttons: 1 });
  await waitFor(`document.querySelectorAll(".tab-drag-ghost").length === 1`, { label: "one opaque drag ghost appears after the threshold" });
  await sleep(80);
  const started = await evaluate(`(() => {
    const ghost = document.querySelector(".tab-drag-ghost");
    const placeholder = document.querySelector(".doc-tab.is-drag-placeholder");
    const docTabs = document.getElementById("docTabs");
    const dropLine = document.getElementById("tabDropLine");
    const ghostStyle = getComputedStyle(ghost);
    const placeholderStyle = getComputedStyle(placeholder);
    const sourceTitle = placeholder.querySelector(".doc-tab-title");
    const sourceClose = placeholder.querySelector(".doc-tab-close");
    return {
      ghostCount: document.querySelectorAll(".tab-drag-ghost").length,
      placeholderCount: document.querySelectorAll(".doc-tab.is-drag-placeholder").length,
      placeholderId: placeholder.dataset.tabId,
      sourceClasses: placeholder.className,
      sourceTransform: placeholderStyle.transform,
      titleVisibility: getComputedStyle(sourceTitle).visibility,
      closeVisibility: getComputedStyle(sourceClose).visibility,
      beforeDisplay: getComputedStyle(placeholder, "::before").display,
      afterDisplay: getComputedStyle(placeholder, "::after").display,
      ghostChildren: ghost.children.length,
      ghostText: ghost.textContent,
      ghostOpacity: ghostStyle.opacity,
      ghostBackground: ghostStyle.backgroundColor,
      ghostRadius: ghostStyle.borderRadius,
      ghostHeight: Math.round(ghost.getBoundingClientRect().height),
      ghostWidth: Math.round(ghost.getBoundingClientRect().width),
      ghostLeft: Math.round(ghost.getBoundingClientRect().left),
      ghostZ: ghostStyle.zIndex,
      ghostPosition: ghostStyle.position,
      ghostParent: ghost.parentElement?.id,
      ghostAria: ghost.getAttribute("aria-hidden"),
      tabsClass: docTabs.className,
      tabsZ: getComputedStyle(docTabs).zIndex,
      dropHidden: dropLine.hidden,
      activeId: document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId,
      nativeDragEvents: window.__tabDragEvents.filter((event) => event.type === "dragstart").length,
    };
  })()`);
  assert.equal(started.ghostCount, 1);
  assert.equal(started.placeholderCount, 1);
  assert.equal(started.placeholderId, secondId);
  assert.ok(started.sourceClasses.includes("is-drag-placeholder") && !started.sourceClasses.includes("is-dragging"));
  assert.equal(started.sourceTransform, "none");
  assert.equal(started.titleVisibility, "hidden");
  assert.equal(started.closeVisibility, "hidden");
  assert.equal(started.beforeDisplay, "none");
  assert.equal(started.afterDisplay, "none");
  assert.equal(started.ghostChildren, 1);
  assert.equal(started.ghostText, secondTitle);
  assert.equal(started.ghostOpacity, "1");
  assert.notEqual(started.ghostBackground, "rgba(0, 0, 0, 0)");
  assert.equal(started.ghostRadius, "9px");
  assert.equal(started.ghostHeight, 33);
  assert.ok(Math.abs(started.ghostWidth - sourceTab.width) <= 1, `ghost width ${started.ghostWidth} vs tab ${sourceTab.width}`);
  assert.ok(Math.abs(started.ghostLeft - (sourceTab.x - 10)) <= 1, `ghost left ${started.ghostLeft} vs expected ${sourceTab.x - 10}`);
  assert.equal(started.ghostZ, "70");
  assert.equal(started.ghostPosition, "absolute");
  assert.equal(started.ghostParent, "docTabs");
  assert.equal(started.ghostAria, "true");
  assert.ok(started.tabsClass.includes("is-tab-dragging"));
  assert.equal(started.tabsZ, "80");
  assert.equal(started.dropHidden, true, "no drop line when the order would not change");
  assert.equal(started.activeId, initial.activeId);
  assert.equal(started.nativeDragEvents, 0);

  const first = await rect(`#docTabsViewport .doc-tab[data-tab-id="${firstId}"]`);
  const targetX = first.x + 2;
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: targetX, y: source.cy, button: "left", buttons: 1 });
  await waitFor(`document.getElementById("tabDropLine")?.hidden === false`, { label: "accent drop line appears for a reorder" });
  await sleep(100);
  const crossing = await evaluate(`(() => {
    const line = document.getElementById("tabDropLine");
    const style = getComputedStyle(line);
    const box = line.getBoundingClientRect();
    const ghost = document.querySelector(".tab-drag-ghost").getBoundingClientRect();
    const placeholder = document.querySelector(".doc-tab.is-drag-placeholder").getBoundingClientRect();
    return {
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      display: style.display,
      z: style.zIndex,
      background: style.backgroundColor,
      ghostLeft: Math.round(ghost.left),
      placeholderLeft: Math.round(placeholder.left),
    };
  })()`);
  assert.ok(Math.abs(crossing.left - (first.x - 1)) <= 1.5, `drop line left ${crossing.left} vs ${first.x - 1}`);
  assert.equal(crossing.width, 2);
  assert.equal(crossing.height, 22);
  assert.notEqual(crossing.display, "none");
  assert.equal(crossing.z, "80");
  assert.notEqual(crossing.background, "rgba(0, 0, 0, 0)");
  const movedGhostLeft = sourceTab.x + (targetX - source.cx);
  assert.ok(Math.abs(crossing.ghostLeft - movedGhostLeft) <= 2, `ghost should follow the pointer: ${crossing.ghostLeft} vs ${movedGhostLeft}`);
  assert.ok(Math.abs(crossing.placeholderLeft - sourceTab.x) <= 1, "the source tab keeps its original slot");
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: targetX, y: source.cy, button: "left", buttons: 0, clickCount: 1 });
  await waitFor(
    `document.querySelector("#docTabsViewport .doc-tab")?.dataset.tabId === ${JSON.stringify(secondId)}`,
    { label: "pointer drag commits the new tab order" },
  );
  await sleep(180);
  const after = await evaluate(`(() => ({
    ids: Array.from(document.querySelectorAll("#docTabsViewport .doc-tab")).map((tab) => tab.dataset.tabId),
    ghostCount: document.querySelectorAll(".tab-drag-ghost").length,
    placeholderCount: document.querySelectorAll(".doc-tab.is-drag-placeholder").length,
    lineHidden: document.getElementById("tabDropLine").hidden,
    tabsClass: document.getElementById("docTabs").className,
    activeId: document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId,
    focusedId: document.activeElement?.closest?.(".doc-tab")?.dataset.tabId || null,
    nativeDragEvents: window.__tabDragEvents.filter((event) => event.type === "dragstart").length,
  }))()`);
  assert.deepEqual(after.ids, [secondId, firstId, ...initial.ids.slice(2)]);
  assert.equal(after.ghostCount, 0);
  assert.equal(after.placeholderCount, 0);
  assert.equal(after.lineHidden, true);
  assert.ok(!after.tabsClass.includes("is-tab-dragging"));
  assert.equal(after.activeId, initial.activeId, "dragging a non-active tab must not switch the active note");
  assert.equal(after.focusedId, secondId, "focus returns to the dragged tab after reorder");
  assert.equal(after.nativeDragEvents, 0);

  // A drag that remains inside the same insertion slot cleans up without reordering.
  await gotoFresh();
  const fresh = await evaluate(`Array.from(document.querySelectorAll("#docTabsViewport .doc-tab")).map((tab) => tab.dataset.tabId)`);
  const freshActive = await evaluate(`document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId`);
  const stableSelect = `#docTabsViewport .doc-tab[data-tab-id="${fresh[1]}"] .doc-tab-select`;
  const stableSource = await rect(stableSelect);
  await movePointer(stableSource.cx, stableSource.cy, 2);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: stableSource.cx, y: stableSource.cy, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: stableSource.cx + 7, y: stableSource.cy, button: "left", buttons: 1 });
  await waitFor(`document.querySelectorAll(".tab-drag-ghost").length === 1`, { label: "same-slot drag starts visually" });
  await sleep(90);
  const sameSlot = await evaluate(`({ lineHidden: document.getElementById("tabDropLine").hidden, placeholder: document.querySelectorAll(".doc-tab.is-drag-placeholder").length })`);
  assert.equal(sameSlot.lineHidden, true);
  assert.equal(sameSlot.placeholder, 1);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: stableSource.cx + 7, y: stableSource.cy, button: "left", buttons: 0, clickCount: 1 });
  await sleep(160);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll("#docTabsViewport .doc-tab")).map((tab) => tab.dataset.tabId)`), fresh);
  assert.deepEqual(
    await evaluate(`({ ghosts: document.querySelectorAll(".tab-drag-ghost").length, placeholders: document.querySelectorAll(".doc-tab.is-drag-placeholder").length, lineHidden: document.getElementById("tabDropLine").hidden, focusedId: document.activeElement?.closest?.(".doc-tab")?.dataset.tabId || null })`),
    { ghosts: 0, placeholders: 0, lineHidden: true, focusedId: null },
  );

  // The close button never begins a drag, and pointercancel restores the original slot.
  await gotoFresh();
  const closeRect = await rect(`#docTabsViewport .doc-tab:nth-child(2) .doc-tab-close`);
  await movePointer(closeRect.cx, closeRect.cy, 2);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: closeRect.cx, y: closeRect.cy, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: closeRect.cx - 40, y: closeRect.cy, button: "left", buttons: 1 });
  await sleep(100);
  assert.deepEqual(
    await evaluate(`({ ghosts: document.querySelectorAll(".tab-drag-ghost").length, placeholders: document.querySelectorAll(".doc-tab.is-drag-placeholder").length })`),
    { ghosts: 0, placeholders: 0 },
    "pressing the close button must not start a tab drag",
  );
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: closeRect.cx - 40, y: closeRect.cy, button: "left", buttons: 0, clickCount: 1 });
  await sleep(100);

  const cancelSource = await rect(`#docTabsViewport .doc-tab:nth-child(2) .doc-tab-select`);
  await movePointer(cancelSource.cx, cancelSource.cy, 2);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cancelSource.cx, y: cancelSource.cy, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cancelSource.cx - 24, y: cancelSource.cy, button: "left", buttons: 1 });
  await waitFor(`document.querySelectorAll(".tab-drag-ghost").length === 1 && document.querySelectorAll(".doc-tab.is-drag-placeholder").length === 1`, { label: "tab drag active before cancel" });
  const pointerId = await evaluate(`window.__tabPointerId ?? 1`);
  await evaluate(`window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: ${Number(pointerId) || 1}, bubbles: true, cancelable: true, isPrimary: true, pointerType: "mouse" }))`);
  await sleep(140);
  const cancelled = await evaluate(`(() => ({
    ids: Array.from(document.querySelectorAll("#docTabsViewport .doc-tab")).map((tab) => tab.dataset.tabId),
    ghosts: document.querySelectorAll(".tab-drag-ghost").length,
    placeholders: document.querySelectorAll(".doc-tab.is-drag-placeholder").length,
    lineHidden: document.getElementById("tabDropLine").hidden,
    tabsClass: document.getElementById("docTabs").className,
    activeId: document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId,
  }))()`);
  assert.deepEqual(cancelled.ids, fresh);
  assert.equal(cancelled.ghosts, 0);
  assert.equal(cancelled.placeholders, 0);
  assert.equal(cancelled.lineHidden, true);
  assert.ok(!cancelled.tabsClass.includes("is-tab-dragging"));
  assert.equal(cancelled.activeId, freshActive);
  // Releasing over the source select after a cancellation must consume the
  // would-be click instead of switching away from the originally active tab.
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cancelSource.cx, y: cancelSource.cy, button: "left", buttons: 0, clickCount: 1 });
  await sleep(160);
  assert.deepEqual(
    await evaluate(`({ ids: Array.from(document.querySelectorAll("#docTabsViewport .doc-tab")).map((tab) => tab.dataset.tabId), activeId: document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId })`),
    { ids: fresh, activeId: freshActive },
    "pointercancel followed by release on the source does not activate the dragged tab",
  );

  // A real window resize can cancel a drag while the pointer is still held;
  // the later release on the source must stay suppressed too.
  await gotoFresh();
  const resizeSource = await rect(`#docTabsViewport .doc-tab:nth-child(2) .doc-tab-select`);
  await movePointer(resizeSource.cx, resizeSource.cy, 2);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: resizeSource.cx, y: resizeSource.cy, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizeSource.cx - 24, y: resizeSource.cy, button: "left", buttons: 1 });
  await waitFor(`document.querySelectorAll(".tab-drag-ghost").length === 1`, { label: "tab drag active before resize cancellation" });
  await evaluate(`window.dispatchEvent(new Event("resize"))`);
  await waitFor(`document.querySelectorAll(".tab-drag-ghost").length === 0 && document.querySelectorAll(".doc-tab.is-drag-placeholder").length === 0`, { label: "resize cancels the drag visuals" });
  await sleep(140);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: resizeSource.cx, y: resizeSource.cy, button: "left", buttons: 0, clickCount: 1 });
  await sleep(160);
  assert.deepEqual(
    await evaluate(`({ ids: Array.from(document.querySelectorAll("#docTabsViewport .doc-tab")).map((tab) => tab.dataset.tabId), activeId: document.querySelector("#docTabsViewport .doc-tab.is-active")?.dataset.tabId })`),
    { ids: fresh, activeId: freshActive },
    "releasing on the source after a resize cancellation does not activate the dragged tab",
  );
  await assertNoRuntimeErrors();
});

test("one slow colour drag records a single undo step and recent colours persist safely", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`(() => { try { localStorage.removeItem("vein.rt.recentColors.v1"); localStorage.removeItem("vein.rt.colorFormat.v1"); } catch {} })()`);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text color enabled for drag" });
  await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    window.__beforeDragText = lead.textContent;
    window.__hadColorBefore = Array.from(lead.querySelectorAll("span")).some((span) => span.style.color);
  })()`);
  await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`, { label: "colour panel for drag" });
  await evaluate(`(() => {
    const sv = document.querySelector("#rtTextColorPop [data-rt-cp-sv]");
    const rect = sv.getBoundingClientRect();
    const make = (type, fx, fy) => new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width * fx,
      clientY: rect.top + rect.height * fy,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      pointerId: 7,
      pointerType: "mouse",
      isPrimary: true,
    });
    window.__slowDrag = async () => {
      sv.dispatchEvent(make("pointerdown", 0.15, 0.85));
      await new Promise((resolve) => setTimeout(resolve, 80));
      for (const [fx, fy, wait] of [[0.3, 0.72, 180], [0.45, 0.58, 360], [0.58, 0.46, 820], [0.68, 0.36, 180]]) {
        sv.dispatchEvent(make("pointermove", fx, fy));
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      sv.dispatchEvent(make("pointerup", 0.68, 0.36));
      await new Promise((resolve) => setTimeout(resolve, 120));
    };
  })()`);
  await evaluate(`window.__slowDrag()`);
  await waitFor(
    `Array.from(document.querySelectorAll("#blocks .doc-lede span")).some((span) => span.style.color && !span.closest(".rt-seed"))`,
    { label: "slow drag applies colour live" },
  );
  const dragState = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    return {
      panelOpen: Boolean(popover),
      recents: Array.from(popover?.querySelectorAll("[data-rt-cp-recent] .rt-cp-swatch") || []).map((node) => node.getAttribute("data-rt-color-value")),
      input: popover?.querySelector("[data-rt-cp-input]")?.value || "",
    };
  })()`);
  assert.equal(dragState.panelOpen, true);
  assert.ok(dragState.recents.length >= 1, JSON.stringify(dragState));
  assert.match(dragState.input, /^#[0-9a-fA-F]{6}$/);
  await keydown(null, "Escape");
  await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "colour panel closes after drag" });
  await sleep(120);
  assert.equal(
    await evaluate(`document.querySelector('[data-tool-id="undo"]')?.disabled`),
    false,
    "the drag produced an undo step",
  );
  await evaluate(`document.querySelector('[data-tool-id="undo"]').click()`);
  await sleep(180);
  const undone = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    return {
      hasColor: Array.from(lead.querySelectorAll("span")).some((span) => span.style.color),
      text: lead.textContent,
      undoDisabled: document.querySelector('[data-tool-id="undo"]')?.disabled,
      redoDisabled: document.querySelector('[data-tool-id="redo"]')?.disabled,
    };
  })()`);
  assert.equal(undone.hasColor, false, "one undo removes the whole drag colour");
  assert.equal(undone.text, await evaluate(`window.__beforeDragText`));
  assert.equal(undone.undoDisabled, true, "a slow drag is one undo step, not several");
  assert.equal(undone.redoDisabled, false);
  // Recent colours survive a fresh load and corrupted storage falls back safely.
  await evaluate(`(() => {
    try {
      localStorage.setItem("vein.rt.recentColors.v1", JSON.stringify(["not-a-color", ${JSON.stringify(dragState.input)}]));
      localStorage.setItem("vein.rt.colorFormat.v1", "rgb");
    } catch {}
  })()`);
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text color enabled after reload" });
  await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`, { label: "colour panel after reload" });
  const persisted = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    return {
      recents: Array.from(popover.querySelectorAll("[data-rt-cp-recent] .rt-cp-swatch")).map((node) => node.getAttribute("data-rt-color-value")),
      format: popover.querySelector("[data-rt-cp-format-value]")?.textContent?.trim(),
      rgbFields: Array.from(popover.querySelectorAll("[data-rt-cp-rgb-field]")).map((field) => field.value),
      inputHidden: popover.querySelector("[data-rt-cp-input]")?.hidden,
      nativeSelects: popover.querySelectorAll("select").length,
    };
  })()`);
  assert.deepEqual(persisted.recents, [dragState.input.toLowerCase()]);
  assert.equal(persisted.format, "RGB");
  assert.equal(persisted.inputHidden, true);
  assert.equal(persisted.nativeSelects, 0);
  assert.equal(persisted.rgbFields.length, 3);
  assert.ok(
    persisted.rgbFields.every((value) => /^\d{1,3}$/.test(value) && Number(value) >= 0 && Number(value) <= 255),
    JSON.stringify(persisted.rgbFields),
  );
  await keydown(null, "Escape");
  await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "colour panel closes before corruption reload" });
  await sleep(120);
  // Corrupt storage only after the panel has closed: closing while a picker
  // field is focused blurs that field, which legitimately records the current
  // colour and would overwrite an earlier corrupt value on slower runners.
  await evaluate(`(() => {
    try {
      localStorage.setItem("vein.rt.recentColors.v1", "{broken json");
      localStorage.setItem("vein.rt.colorFormat.v1", "bogus");
    } catch {}
  })()`);
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text color enabled after corrupt storage" });
  await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop .rt-cp"))`, { label: "colour panel survives corrupt storage" });
  const fallback = await evaluate(`(() => {
    const popover = document.querySelector("#rtTextColorPop");
    return {
      recentCount: popover.querySelectorAll("[data-rt-cp-recent] .rt-cp-swatch").length,
      format: popover.querySelector("[data-rt-cp-format-value]")?.textContent?.trim(),
    };
  })()`);
  assert.equal(fallback.recentCount, 0);
  assert.equal(fallback.format, "HEX");
  await assertNoRuntimeErrors();
});

test("inline code placeholder stays a compact pill, keeps typing inside, and cleans up in read mode", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  const originalModel = await evaluate(`window.VeinRichText.core.activeNote().blocks[0].html || ""`);
  await placeCaret("#blocks .doc-lede");
  await waitFor(`!document.getElementById("rtTextStyleBtn")?.disabled`, { label: "text style enabled at caret" });
  await evaluate(`document.querySelector("#rtTextStyleBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextStylePop"))`, { label: "text style popover for inline code" });
  await evaluate(`document.querySelector('#rtTextStylePop [data-rt-action="inline-code"]').click()`);
  await waitFor(`Boolean(document.querySelector("#blocks .doc-lede code.inline-code.rt-code-empty"))`, {
    label: "empty inline-code placeholder",
  });
  await sleep(200);
  const describe = () =>
    evaluate(`(() => {
      const lead = document.querySelector("#blocks .doc-lede");
      const code = lead.querySelector("code.inline-code");
      const anchor = code?.querySelector(".rt-caret-anchor");
      const selection = window.getSelection();
      const selectionHost =
        selection?.anchorNode?.nodeType === Node.ELEMENT_NODE
          ? selection.anchorNode
          : selection?.anchorNode?.parentElement;
      const box = code?.getBoundingClientRect();
      const style = code ? getComputedStyle(code) : null;
      return {
        codeCount: lead.querySelectorAll("code.inline-code").length,
        codeHtml: code?.innerHTML.slice(0, 180) || "",
        text: code?.textContent.replaceAll("\\u200b", "") || "",
        empty: Boolean(code?.classList.contains("rt-code-empty")),
        anchorCount: lead.querySelectorAll(".rt-caret-anchor").length,
        anchorFirst: Boolean(anchor && code.firstChild === anchor),
        anchorEditable: anchor?.getAttribute("contenteditable") || "",
        anchorWidth: anchor ? anchor.getBoundingClientRect().width : null,
        width: box ? Math.round(box.width) : null,
        height: box ? Math.round(box.height) : null,
        paddingLeft: style?.paddingLeft || "",
        background: style?.backgroundColor || "",
        radius: style?.borderRadius || "",
        typing: code?.dataset.rtTyping || "",
        selectionInCode: Boolean(selectionHost?.closest?.("code.inline-code")),
        selectionText: selection?.toString() || "",
        model: window.VeinRichText.core.activeNote().blocks[0].html || "",
      };
    })()`);
  let state = await describe();
  assert.equal(state.codeCount, 1, JSON.stringify(state));
  assert.equal(state.empty, true);
  assert.equal(state.text, "");
  assert.equal(state.anchorCount, 1, JSON.stringify(state));
  assert.equal(state.anchorFirst, true, "the real zero-width anchor leads the code content");
  assert.equal(state.anchorEditable, "false");
  assert.equal(state.anchorWidth, 0, JSON.stringify(state));
  assert.ok(state.width >= 10 && state.width <= 34, `empty pill must stay compact, got ${state.width}px`);
  assert.ok(state.height >= 16 && state.height <= 30, `empty pill height out of range: ${state.height}px`);
  assert.equal(state.paddingLeft, "6.16px");
  assert.notEqual(state.background, "rgba(0, 0, 0, 0)");
  assert.equal(state.radius, "5px");
  assert.equal(state.typing, "1");
  assert.equal(state.selectionInCode, true, "caret starts inside the placeholder pill");
  assert.equal(state.model, originalModel, "an empty placeholder never enters the saved model");

  await send("Input.insertText", { text: "abc" });
  await waitFor(`document.querySelector("#blocks .doc-lede code.inline-code")?.textContent.includes("abc")`, {
    label: "typing stays inside inline code",
  });
  await sleep(220);
  state = await describe();
  assert.equal(state.codeCount, 1, JSON.stringify(state));
  assert.equal(state.text, "abc");
  assert.equal(state.empty, false);
  assert.equal(state.anchorCount, 1, "the real caret anchor remains after typing");
  assert.equal(state.anchorFirst, true);
  assert.equal(state.selectionInCode, true, "the caret remains in the code pill after typing");
  assert.ok(state.model.includes('<code class="inline-code">abc</code>'), state.model);
  assert.equal(state.model.includes("rt-caret-anchor"), false, "the caret anchor never enters the saved model");
  assert.equal(state.model.includes("\u200b"), false);

  // Toggling from a caret inside non-empty code unwraps it back to plain text.
  await waitFor(`!document.getElementById("rtTextStyleBtn")?.disabled`, { label: "text style enabled inside code" });
  assert.equal(await evaluate(`document.querySelector("#rtTextStyleBtn")?.getAttribute("aria-pressed")`), "true");
  await evaluate(`document.querySelector("#rtTextStyleBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextStylePop"))`, { label: "text style popover inside code" });
  await evaluate(`document.querySelector('#rtTextStylePop [data-rt-action="inline-code"]').click()`);
  await waitFor(`!document.querySelector("#blocks .doc-lede code.inline-code")`, { label: "inline code unwrapped" });
  await sleep(180);
  state = await describe();
  assert.equal(state.codeCount, 0);
  assert.ok(state.model.endsWith("abc"), state.model);
  assert.equal(state.model.includes("<code"), false);

  // A content selection becomes code with the anchor in edit mode; read mode
  // strips the edit-only anchor and typing marker while keeping the pill.
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextStyleBtn")?.disabled`, { label: "text style enabled for selection" });
  await evaluate(`document.querySelector("#rtTextStyleBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextStylePop"))`, { label: "text style popover for code selection" });
  await evaluate(`document.querySelector('#rtTextStylePop [data-rt-action="inline-code"]').click()`);
  await waitFor(`document.querySelector("#blocks .doc-lede code.inline-code")?.textContent === "这一页把"`, {
    label: "selected text wrapped as inline code",
  });
  await sleep(200);
  state = await describe();
  assert.ok(state.model.startsWith('<code class="inline-code">这一页把</code>'), state.model);
  assert.equal(state.anchorCount, 1);
  await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode after code" });
  await sleep(260);
  const readState = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const code = lead.querySelector("code.inline-code");
    return {
      codeCount: lead.querySelectorAll("code.inline-code").length,
      text: code?.textContent || "",
      anchorCount: lead.querySelectorAll(".rt-caret-anchor").length,
      typing: code?.dataset.rtTyping || "",
      backgroundColor: code ? getComputedStyle(code).backgroundColor : "",
      paddingLeft: code ? getComputedStyle(code).paddingLeft : "",
    };
  })()`);
  assert.equal(readState.codeCount, 1);
  assert.equal(readState.text, "这一页把");
  assert.equal(readState.anchorCount, 0);
  assert.equal(readState.typing, "");
  assert.notEqual(readState.backgroundColor, "rgba(0, 0, 0, 0)");
  assert.equal(readState.paddingLeft, "6.16px");
  await assertNoRuntimeErrors();
});

test("link capsule clamps icon and right-padding clicks, keeps margins outside, and restores read glyphs", async () => {
  const linkGeometry = () =>
    evaluate(`(() => {
      const link = document.querySelector("#blocks a.wikilink");
      const r = link.getBoundingClientRect();
      const style = getComputedStyle(link);
      return {
        x: r.x,
        right: r.right,
        cy: r.y + r.height / 2,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        marginLeft: style.marginLeft,
        marginRight: style.marginRight,
        text: link.textContent,
        target: link.dataset.link,
      };
    })()`);
  const selectionState = () =>
    evaluate(`(() => {
      const link = document.querySelector("#blocks a.wikilink");
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      const host = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
      const style = getComputedStyle(link);
      const icon = link?.querySelector(".rt-entity-icon");
      const blockId = link?.closest(".block-unit")?.dataset.blockId;
      const block = window.VeinRichText.core.activeNote().blocks.find((entry) => entry.id === blockId);
      return {
        inLink: Boolean(host?.closest?.("a.wikilink")),
        collapsed: selection?.isCollapsed,
        text: link?.textContent || "",
        target: link?.dataset.link || "",
        active: link?.getAttribute("data-rt-editing") || null,
        background: style.backgroundColor,
        boxShadow: style.boxShadow,
        iconCount: link?.querySelectorAll(".rt-entity-icon").length ?? 0,
        iconOpacity: icon ? getComputedStyle(icon).opacity : null,
        parentText: link?.parentElement?.textContent || "",
        model: block?.html || "",
      };
    })()`);

  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`document.documentElement.dataset.theme = "light"`);
  await sleep(120);
  let geo = await linkGeometry();
  assert.equal(geo.paddingLeft, "6.16px");
  assert.equal(geo.paddingRight, "6.16px");
  assert.equal(geo.marginLeft, "4px");
  assert.equal(geo.marginRight, "4px");
  assert.equal(geo.text, LINK_TEXT);
  assert.equal(geo.target, LINK_TEXT);

  // Clicking the real link glyph clamps the caret to the label start and the
  // first typed character stays inside the capsule.
  const icon = await rect("#blocks a.wikilink .rt-entity-icon");
  await movePointer(icon.cx, icon.cy, 2);
  await clickPoint(icon.cx, icon.cy);
  await sleep(220);
  let state = await selectionState();
  assert.equal(state.inLink, true, JSON.stringify(state));
  assert.equal(state.collapsed, true);
  assert.equal(state.active, "1", "the capsule shows its active editing state");
  assert.match(state.background, /^(?:color\(srgb .+ \/ 0\.22\)|rgba\(31, 111, 235, 0\.22\))$/);
  assert.equal(state.iconCount, 1);
  assert.equal(state.iconOpacity, "1");
  await send("Input.insertText", { text: "新" });
  await waitFor(`document.querySelector("#blocks a.wikilink")?.textContent.startsWith("新")`, {
    label: "first character typed inside the link",
  });
  await sleep(180);
  state = await selectionState();
  assert.equal(state.text, `新${LINK_TEXT}`);
  assert.equal(state.target, LINK_TEXT, "editing the visible label keeps the link target");
  assert.ok(state.model.includes(`data-link="${LINK_TEXT}"`), state.model);

  // Clicking the transparent left margin places a plain-text caret before the
  // capsule: typing adds text outside and never changes the link label.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  geo = await linkGeometry();
  await movePointer(geo.x - 2, geo.cy, 2);
  await clickPoint(geo.x - 2, geo.cy);
  await sleep(220);
  state = await selectionState();
  assert.equal(state.inLink, false, JSON.stringify(state));
  assert.equal(state.active, null);
  await send("Input.insertText", { text: "左" });
  await sleep(180);
  state = await selectionState();
  assert.equal(state.text, LINK_TEXT);
  const beforeLink = await evaluate(`document.querySelector("#blocks a.wikilink")?.previousSibling?.nodeValue || ""`);
  assert.ok(beforeLink.endsWith("左"), `typed text must precede the capsule, got ${JSON.stringify(beforeLink)}`);

  // The right margin likewise resolves after the capsule.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  geo = await linkGeometry();
  await movePointer(geo.right + 2, geo.cy, 2);
  await clickPoint(geo.right + 2, geo.cy);
  await sleep(220);
  state = await selectionState();
  assert.equal(state.inLink, false, JSON.stringify(state));
  assert.equal(state.active, null);
  await send("Input.insertText", { text: "右" });
  await sleep(180);
  state = await selectionState();
  assert.equal(state.text, LINK_TEXT);
  assert.ok(state.parentText.includes(`${LINK_TEXT}右`), state.parentText);

  // A click in the right inner padding keeps the caret at the label tail;
  // typing there extends the label while keeping its target unchanged.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  geo = await linkGeometry();
  await movePointer(geo.right - 1.5, geo.cy, 2);
  await clickPoint(geo.right - 1.5, geo.cy);
  await sleep(220);
  state = await selectionState();
  assert.equal(state.inLink, true, JSON.stringify(state));
  assert.equal(state.active, "1");
  await send("Input.insertText", { text: "尾" });
  await sleep(220);
  state = await selectionState();
  assert.equal(state.text, `${LINK_TEXT}尾`, "tail typing inside the capsule extends the link label");
  assert.equal(state.target, LINK_TEXT, "extending the link label keeps its link target");
  assert.ok(state.parentText.includes(`${LINK_TEXT}尾`), state.parentText);

  // Backspace at the label start deletes the preceding plain character and
  // leaves the capsule and its target intact.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  const preceding = await evaluate(`document.querySelector("#blocks a.wikilink")?.previousSibling?.nodeValue || ""`);
  assert.ok(preceding.length > 0);
  const linkIcon = await rect("#blocks a.wikilink .rt-entity-icon");
  await movePointer(linkIcon.cx, linkIcon.cy, 2);
  await clickPoint(linkIcon.cx, linkIcon.cy);
  await sleep(220);
  await pressNativeKey("Backspace", "Backspace", 8);
  state = await selectionState();
  const remaining = await evaluate(`document.querySelector("#blocks a.wikilink")?.previousSibling?.nodeValue || ""`);
  assert.equal(state.text, LINK_TEXT);
  assert.equal(state.target, LINK_TEXT);
  assert.equal(state.active, null);
  assert.equal(remaining, preceding.slice(0, -1), "one preceding plain character should be deleted");

  // Edit mode uses the real non-editable icon; read mode swaps to the
  // ::before glyph and keeps the resting capsule with no editing marker.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`document.documentElement.dataset.theme = "light"`);
  await sleep(120);
  assert.equal((await selectionState()).iconCount, 1);
  await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode for link capsule" });
  await sleep(240);
  const readState = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    const pseudo = getComputedStyle(link, "::before");
    const style = getComputedStyle(link);
    return {
      iconCount: link.querySelectorAll(".rt-entity-icon").length,
      pseudoContent: pseudo.content,
      pseudoDisplay: pseudo.display,
      pseudoWidth: parseFloat(pseudo.width),
      active: link.getAttribute("data-rt-editing"),
      background: style.backgroundColor,
      color: style.color,
      decoration: style.textDecorationLine,
    };
  })()`);
  assert.equal(readState.iconCount, 0);
  assert.notEqual(readState.pseudoContent, "none");
  assert.equal(readState.pseudoDisplay, "inline-block");
  assert.ok(readState.pseudoWidth > 8, `read-mode glyph width looks wrong: ${readState.pseudoWidth}`);
  assert.equal(readState.active, null);
  assert.match(readState.background, /^(?:color\(srgb .+ \/ 0\.08\)|rgba\(31, 111, 235, 0\.08\))$/);
  assert.equal(readState.color, "rgb(31, 111, 235)");
  assert.equal(readState.decoration, "none");
  await evaluate(`document.querySelector('.mode-btn[data-mode="edit"]').click()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "edit"`, { label: "edit mode after link read check" });
  await sleep(240);
  const editAgain = await evaluate(`(() => {
    const link = document.querySelector("#blocks a.wikilink");
    return {
      iconCount: link.querySelectorAll(".rt-entity-icon").length,
      pseudoContent: getComputedStyle(link, "::before").content,
    };
  })()`);
  assert.equal(editAgain.iconCount, 1);
  assert.equal(editAgain.pseudoContent, "none");
  await assertNoRuntimeErrors();
});

test("encrypted capsule clamps lock clicks, keeps margins outside, and protects its payload", async () => {
  const payload = Buffer.from(
    '{"v":1,"id":"sec_capsule_ui","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  const injectField = async () => {
    await evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      editor.textContent = "前文 ";
      const field = document.createElement("span");
      field.className = "vein-secret-field";
      field.dataset.secret = ${JSON.stringify(payload)};
      const mark = document.createElement("span");
      mark.className = "vein-secret-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.setAttribute("contenteditable", "false");
      const label = document.createElement("span");
      label.className = "vein-secret-label";
      label.textContent = "敏感字段";
      field.append(mark, label);
      editor.append(field, document.createTextNode(" 后文"));
      editor.focus();
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(`Boolean(document.querySelector("#blocks .doc-lede .vein-secret-field .vein-secret-label"))`, {
      label: "injected encrypted capsule",
    });
    await sleep(120);
  };
  const geometry = () =>
    evaluate(`(() => {
      const field = document.querySelector("#blocks .doc-lede .vein-secret-field");
      const style = getComputedStyle(field);
      const r = field.getBoundingClientRect();
      const mark = field.querySelector(".vein-secret-mark");
      const markBox = mark.getBoundingClientRect();
      return {
        x: r.x,
        right: r.right,
        cy: r.y + r.height / 2,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        marginLeft: style.marginLeft,
        marginRight: style.marginRight,
        radius: style.borderRadius,
        markWidth: Math.round(markBox.width),
        markHeight: Math.round(markBox.height),
      };
    })()`);
  const describe = () =>
    evaluate(`(() => {
      const field = document.querySelector("#blocks .doc-lede .vein-secret-field");
      const label = field?.querySelector(".vein-secret-label");
      const mark = field?.querySelector(".vein-secret-mark");
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      const host = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
      const style = field ? getComputedStyle(field) : null;
      const block = window.VeinRichText.core.activeNote().blocks.find(
        (entry) => entry.type === "lead" || entry.type === "p",
      );
      return {
        exists: Boolean(field),
        label: label?.textContent || "",
        payloadIntact: field?.dataset.secret === ${JSON.stringify(payload)},
        inLabel: Boolean(host?.closest?.(".vein-secret-label")),
        collapsed: selection?.isCollapsed,
        active: field?.getAttribute("data-rt-editing") || null,
        background: style?.backgroundColor || "",
        boxShadow: style?.boxShadow || "",
        markOpacity: mark ? getComputedStyle(mark).opacity : null,
        parentText: field?.parentElement?.textContent || "",
        previousText: field?.previousSibling?.nodeType === Node.TEXT_NODE ? field.previousSibling.nodeValue : "",
        model: block?.html || "",
      };
    })()`);

  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await injectField();
  let geo = await geometry();
  assert.equal(geo.paddingLeft, "6.16px");
  assert.equal(geo.paddingRight, "6.16px");
  assert.equal(geo.marginLeft, "4px");
  assert.equal(geo.marginRight, "4px");
  assert.equal(geo.radius, "6px");
  assert.ok(geo.markWidth >= 10 && geo.markHeight >= 10, JSON.stringify(geo));
  let state = await describe();
  assert.equal(state.exists, true);
  assert.equal(state.label, "敏感字段");
  assert.equal(state.payloadIntact, true);
  assert.equal(state.active, null);
  assert.match(state.background, /^(?:color\(srgb .+ \/ 0\.07\)|rgba\(220, 38, 38, 0\.07\))$/);
  assert.notEqual(state.boxShadow, "none");
  assert.equal(state.markOpacity, "0.82");

  // Clicking the lock glyph inside the capsule edits the label start; the
  // first typed character stays inside the field and never changes the payload.
  const lock = await rect("#blocks .doc-lede .vein-secret-mark");
  await movePointer(lock.cx, lock.cy, 2);
  await clickPoint(lock.cx, lock.cy);
  await sleep(220);
  state = await describe();
  assert.equal(state.inLabel, true, JSON.stringify({ ...state, model: "" }));
  assert.equal(state.active, "1", JSON.stringify({ ...state, model: "" }));
  assert.match(state.background, /^(?:color\(srgb .+ \/ 0\.15\)|rgba\(220, 38, 38, 0\.15\))$/);
  assert.equal(state.markOpacity, "1");
  await send("Input.insertText", { text: "密" });
  await waitFor(`document.querySelector("#blocks .doc-lede .vein-secret-label")?.textContent === "密敏感字段"`, {
    label: "typing inside encrypted capsule",
  });
  await sleep(180);
  state = await describe();
  assert.equal(state.label, "密敏感字段");
  assert.equal(state.payloadIntact, true);
  assert.ok(state.model.includes(`data-secret="${payload}"`), "the saved field keeps its ciphertext reference");
  assert.ok(state.model.includes("密敏感字段"), "the saved field keeps the edited visible label");

  // The transparent 4px left margin is plain text: typing there prepends
  // outside the field and leaves its label and payload untouched.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await injectField();
  geo = await geometry();
  await movePointer(geo.x - 2, geo.cy, 2);
  await clickPoint(geo.x - 2, geo.cy);
  await sleep(220);
  state = await describe();
  assert.equal(state.inLabel, false, JSON.stringify({ ...state, model: "" }));
  assert.equal(state.active, null);
  await send("Input.insertText", { text: "外" });
  await sleep(180);
  state = await describe();
  assert.equal(state.label, "敏感字段");
  assert.equal(state.payloadIntact, true);
  assert.equal(state.parentText, "前文 外敏感字段 后文");

  // Backspace at the label start removes the preceding plain character and
  // never degrades or clones the encrypted field.
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await injectField();
  const lockAgain = await rect("#blocks .doc-lede .vein-secret-mark");
  await movePointer(lockAgain.cx, lockAgain.cy, 2);
  await clickPoint(lockAgain.cx, lockAgain.cy);
  await sleep(220);
  await pressNativeKey("Backspace", "Backspace", 8);
  state = await describe();
  assert.equal(state.label, "敏感字段");
  assert.equal(state.payloadIntact, true);
  assert.equal(state.previousText, "前文", "one preceding plain character should be deleted");
  assert.equal(state.active, null);
  await assertNoRuntimeErrors();
});

test("line height seeds an empty paragraph, wraps typed text, and never rewrites existing lines", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);

  // Existing text is not rewritten by choosing a line height.
  const before = await evaluate(`document.querySelector("#blocks .doc-lede").innerHTML`);
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtLineHeightBtn")?.disabled`, { label: "line height enabled for selection" });
  await evaluate(`document.querySelector("#rtLineHeightBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtLineHeightPop"))`, { label: "line height popover" });
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll("#rtLineHeightPop .rt-value-number")).map((el) => el.textContent)`),
    ["默认", "1.0", "1.15", "1.5", "1.75", "2.0", "2.5", "3.0"],
  );
  await evaluate(`document.querySelector('#rtLineHeightPop [data-rt-lineheight="2"]').click()`);
  await waitFor(`!document.querySelector("#rtLineHeightPop")`, { label: "line height popover closes" });
  await sleep(200);
  const untouched = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const model = window.VeinRichText.core.activeNote().blocks[0];
    return {
      html: lead.innerHTML,
      hasLh: Boolean(lead.querySelector(".rt-lh")),
      blockLineHeight: model.lineHeight ?? null,
      modelHasLh: (model.html || "").includes("line-height"),
    };
  })()`);
  assert.equal(untouched.html, before, "a line height picked on existing text must not rewrite it");
  assert.equal(untouched.hasLh, false);
  assert.equal(untouched.blockLineHeight, null);
  assert.equal(untouched.modelHasLh, false);

  // Split off a fresh empty paragraph, then apply line height at its caret.
  await placeCaret("#blocks .doc-lede");
  await keydown(null, "Enter", { ctrlKey: true, code: "Enter" });
  await sleep(260);
  const empty = await evaluate(`(() => {
    const blocks = window.VeinRichText.core.activeNote().blocks;
    const leadIndex = blocks.findIndex((block) => block.type === "lead");
    const candidate = blocks.slice(leadIndex + 1).find(
      (block) => (block.type === "p" || block.type === "lead" || block.type === "quote") &&
        !String(block.html || "").replace(/<br\\s*\\/?>|\\s+/gi, ""),
    );
    return candidate ? { id: candidate.id, type: candidate.type, count: blocks.length } : null;
  })()`);
  assert.ok(empty, "Ctrl+Enter at the lead end should leave an empty paragraph");
  const emptySelector = `.block-unit[data-block-id="${empty.id}"] .block-p, .block-unit[data-block-id="${empty.id}"] .doc-lede, .block-unit[data-block-id="${empty.id}"] .block-quote`;
  await placeCaret(emptySelector);
  await waitFor(`!document.getElementById("rtLineHeightBtn")?.disabled`, { label: "line height enabled on empty paragraph" });
  await evaluate(`document.querySelector("#rtLineHeightBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtLineHeightPop"))`, { label: "line height popover for empty line" });
  await evaluate(`document.querySelector('#rtLineHeightPop [data-rt-lineheight="1.5"]').click()`);
  await waitFor(
    `document.querySelector('.block-unit[data-block-id="${empty.id}"]')?.dataset.rtLineHeight === "1.5"`,
    { label: "empty paragraph receives block line height" },
  );
  await sleep(220);
  let state = await evaluate(`(() => {
    const unit = document.querySelector('.block-unit[data-block-id="${empty.id}"]');
    const editable = unit.querySelector('[contenteditable="true"]');
    const model = window.VeinRichText.core.activeNote().blocks.find((block) => block.id === ${JSON.stringify(empty.id)});
    return {
      lineHeight: unit.dataset.rtLineHeight,
      modelLineHeight: model?.lineHeight ?? null,
      seed: Boolean(editable.querySelector(".rt-seed")),
      seedLineHeight: editable.querySelector(".rt-seed")?.dataset.rtLh || "",
      computed: getComputedStyle(editable).lineHeight,
      fontSize: parseFloat(getComputedStyle(editable).fontSize),
    };
  })()`);
  assert.equal(state.lineHeight, "1.5");
  assert.equal(state.modelLineHeight, 1.5);
  assert.equal(state.seed, true, "empty-line line height prepares a typed-input seed");
  assert.equal(state.seedLineHeight, "1.5");
  assert.ok(Math.abs(parseFloat(state.computed) - state.fontSize * 1.5) < 1.2, JSON.stringify(state));

  await send("Input.insertText", { text: "高行距" });
  await waitFor(`document.querySelector('.block-unit[data-block-id="${empty.id}"] .rt-seed')?.textContent === "高行距"`, {
    label: "typed text inherits the seeded line height",
  });
  await sleep(180);
  state = await evaluate(`(() => {
    const unit = document.querySelector('.block-unit[data-block-id="${empty.id}"]');
    const editable = unit.querySelector('[contenteditable="true"]');
    const seed = editable.querySelector(".rt-seed");
    const model = window.VeinRichText.core.activeNote().blocks.find((block) => block.id === ${JSON.stringify(empty.id)});
    return {
      seedText: seed?.textContent || "",
      seedStyle: seed?.getAttribute("style") || "",
      computed: seed ? getComputedStyle(seed).lineHeight : "",
      fontSize: parseFloat(getComputedStyle(editable).fontSize),
      model: model?.html || "",
      modelLineHeight: model?.lineHeight ?? null,
    };
  })()`);
  assert.equal(state.seedText, "高行距");
  assert.equal(state.seedStyle, "line-height: 1.5;");
  assert.ok(Math.abs(parseFloat(state.computed) - state.fontSize * 1.5) < 1.2, JSON.stringify(state));
  assert.ok(state.model.includes("rt-lh"), state.model);
  assert.ok(state.model.includes("line-height: 1.5"), state.model);
  assert.equal(state.modelLineHeight, 1.5);

  // The saved model's inline .rt-lh wrapper is what read mode remounts.
  await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
  await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, {
    label: "read mode after line-height typing",
  });
  await sleep(260);
  const readLine = await evaluate(`(() => {
    const unit = document.querySelector('.block-unit[data-block-id="${empty.id}"]');
    const editable = unit?.querySelector('[contenteditable="false"]') || unit?.querySelector(".block-p, .doc-lede");
    const span = unit?.querySelector(".rt-lh");
    return {
      seedCount: unit?.querySelectorAll(".rt-seed").length ?? -1,
      lhText: span?.textContent || "",
      lhStyle: span?.getAttribute("style") || "",
      computed: span ? getComputedStyle(span).lineHeight : "",
      fontSize: editable ? parseFloat(getComputedStyle(editable).fontSize) : 0,
    };
  })()`);
  assert.equal(readLine.seedCount, 0);
  assert.equal(readLine.lhText, "高行距");
  assert.equal(readLine.lhStyle, "line-height: 1.5;");
  assert.ok(Math.abs(parseFloat(readLine.computed) - readLine.fontSize * 1.5) < 1.2, JSON.stringify(readLine));
  await assertNoRuntimeErrors();
});

test("rich block presentation survives save and Markdown reload in a native-backed note", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const inlineStorageKey = "vein-ui-rich-layout-markdown-v1";
  const fixtureMarkdown = [
    "第一段正文，用于验证块级呈现。",
    "",
    "1. 有序列表第一项",
    "2. 有序列表第二项",
    "",
    "收尾段落。",
  ].join("\n");
  let customSource = mockSource
    .replace('id: "backend-secret-note",', 'id: "backend-rich-layout",')
    .replace('title: "保存流程测试",', 'title: "呈现持久化测试",')
    .replace('markdown: "保存前的正文，用于后端保存与延迟清理回归。",', `markdown: ${JSON.stringify(fixtureMarkdown)},`);
  customSource += `
    (() => {
      const key = ${JSON.stringify(inlineStorageKey)};
      const savedMarkdown = localStorage.getItem(key);
      if (savedMarkdown) {
        window.__backend.notes[0].markdown = savedMarkdown;
        window.__backend.fullMarkdown.set(window.__backend.notes[0].id, savedMarkdown);
      }
      const originalInvoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        const result = await originalInvoke(cmd, args);
        if (cmd === "vein_save" && args && args.request && typeof args.request.markdown === "string") {
          localStorage.setItem(key, args.request.markdown);
        }
        return result;
      };
    })();`;
  assert.notEqual(customSource, mockSource);
  assert.ok(customSource.includes("backend-rich-layout"));
  assert.ok(customSource.includes("第一段正文，用于验证块级呈现。"));
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: customSource });
  const readLists = () =>
    evaluate(`Array.from(document.querySelectorAll("#blocks ol.block-list")).map((list) => {
      const item = list.querySelector(":scope > .block-list-item");
      return {
        id: list.dataset.id,
        style: list.dataset.rtListStyle || "",
        marker: item?.dataset.rtMarker || "",
        depth: item?.dataset.rtDepth || "",
        text: item?.textContent || "",
        start: list.getAttribute("start"),
      };
    })`);
  const placeCaretInOrdered = async (index) => {
    await evaluate(`(() => {
      const list = document.querySelectorAll("#blocks ol.block-list")[${index}];
      const item = list?.querySelector(":scope > .block-list-item");
      if (!item) throw new Error("missing ordered list item");
      item.focus();
      const text = window.__veinTextNode(item);
      const range = document.createRange();
      range.setStart(text, text.nodeValue.length);
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await sleep(180);
  };
  const placeCaretInTrailingParagraph = async () => {
    await evaluate(`(() => {
      const paragraph = Array.from(document.querySelectorAll("#blocks .block-p")).find((node) =>
        (node.textContent || "").includes("收尾段落"),
      );
      if (!paragraph) throw new Error("missing trailing paragraph");
      paragraph.focus();
      const text = window.__veinTextNode(paragraph);
      const range = document.createRange();
      range.setStart(text, text.nodeValue.length);
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await sleep(180);
  };
  const readTrailingParagraph = () =>
    evaluate(`(() => {
      const paragraph = Array.from(document.querySelectorAll("#blocks .block-p")).find((node) =>
        (node.textContent || "").includes("收尾段落"),
      );
      const unit = paragraph?.closest(".block-unit");
      const model = window.VeinRichText.core.activeNote().blocks.find((block) => block.id === unit?.dataset.blockId);
      return {
        blockId: unit?.dataset.blockId || "",
        indent: unit?.dataset.rtIndent || "",
        modelIndent: model?.indent ?? null,
        paddingLeft: paragraph ? getComputedStyle(paragraph).paddingLeft : "",
      };
    })()`);

  try {
    await gotoFresh();
    await waitFor(`Boolean(window.__backend) && Boolean(document.querySelector("#blocks .doc-lede"))`, {
      timeout: 15000,
      label: "native-backed fixture note",
    });
    await waitFor(`document.querySelector("#blocks .doc-lede")?.textContent.includes("第一段正文")`, {
      label: "fixture note body loaded",
    });
    await enterEdit();
    await sleep(220);
    let lists = await readLists();
    assert.equal(lists.length, 2, JSON.stringify(lists));
    assert.deepEqual(lists.map((list) => list.marker), ["1.", "2."]);
    assert.deepEqual(lists.map((list) => list.style), ["classic", "classic"]);

    // Inline rich-text commands must mark the note dirty on their own: apply a
    // colour before any block-level command and wait for its autosave first.
    await selectLeadPrefix(4);
    await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, {
      label: "text colour enabled in native mock",
    });
    await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
    await waitFor(`Boolean(document.querySelector("#rtTextColorPop"))`, {
      label: "text colour palette in native mock",
    });
    await evaluate(`document.querySelector('#rtTextColorPop .rt-cp-presets .rt-cp-swatch[data-rt-color-value="#0052d9"]').click()`);
    await waitFor(`Boolean(Array.from(document.querySelectorAll("#rtTextColorPop .rt-cp-presets .rt-cp-swatch")).find((swatch) => swatch.getAttribute("data-rt-color-value") === "#0052d9" && swatch.getAttribute("aria-checked") === "true"))`, { label: "text colour picked in native mock" });
    await keydown(null, "Escape");
    await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "text colour panel closed in native mock" });
    await sleep(220);
    const inlineColour = await evaluate(`(() => {
      const lead = document.querySelector("#blocks .doc-lede");
      const span = Array.from(lead.querySelectorAll("span")).find(
        (node) => node.style.color && !node.closest(".rt-seed"),
      );
      const blockId = lead.closest(".block-unit")?.dataset.blockId;
      const model = window.VeinRichText.core.activeNote().blocks.find((block) => block.id === blockId);
      return { text: span?.textContent || "", color: span?.style.color || "", model: model?.html || "" };
    })()`);
    assert.equal(inlineColour.text, "第一段正", JSON.stringify(inlineColour));
    assert.equal(inlineColour.color, "rgb(0, 82, 217)");
    assert.ok(inlineColour.model.includes("color: rgb(0, 82, 217)"), inlineColour.model);
    await waitFor(
      `window.__backend.calls.some((entry) => entry.cmd === "vein_save" && typeof entry.args.request.markdown === "string" && entry.args.request.markdown.includes("color: rgb(0, 82, 217)"))`,
      { timeout: 8000, label: "autosave of inline colour from the rich-text controller" },
    );

    await placeCaretInOrdered(0);
    await waitFor(`!document.getElementById("rtListStyleBtn")?.disabled`, { label: "ordered style picker enabled" });
    await evaluate(`document.querySelector("#rtListStyleBtn").click()`);
    await waitFor(`Boolean(document.querySelector("#rtListStylePop"))`, { label: "ordered style popover in native mock" });
    await evaluate(`document.querySelector('#rtListStylePop [data-rt-list-style="chinese"]').click()`);
    await waitFor(
      `Array.from(document.querySelectorAll("#blocks ol.block-list")).every((list) => list.dataset.rtListStyle === "chinese")`,
      { label: "ordered style propagated before save" },
    );
    await sleep(180);

    await placeCaretInOrdered(1);
    await waitFor(`!document.getElementById("rtIndentBtn")?.disabled`, { label: "indent picker enabled in native mock" });
    await evaluate(`document.querySelector("#rtIndentBtn").click()`);
    await waitFor(`Boolean(document.querySelector("#rtIndentPop"))`, { label: "indent popover in native mock" });
    await evaluate(`document.querySelector('#rtIndentPop [data-rt-indent-action="1"]').click()`);
    await waitFor(
      `document.querySelectorAll("#blocks ol.block-list")[1]?.querySelector(":scope > .block-list-item")?.dataset.rtDepth === "1"`,
      { label: "ordered depth applied before save" },
    );
    await sleep(180);
    lists = await readLists();
    assert.deepEqual(lists.map((list) => list.style), ["chinese", "chinese"]);
    assert.deepEqual(lists.map((list) => list.marker), ["一、", "（一）"]);
    assert.deepEqual(lists.map((list) => list.depth), ["0", "1"]);

    await placeCaretInTrailingParagraph();
    await waitFor(`!document.getElementById("rtIndentBtn")?.disabled`, { label: "paragraph indent picker enabled" });
    await evaluate(`document.querySelector("#rtIndentBtn").click()`);
    await waitFor(`Boolean(document.querySelector("#rtIndentPop"))`, { label: "paragraph indent popover in native mock" });
    await evaluate(`document.querySelector('#rtIndentPop [data-rt-indent-action="1"]').click()`);
    await waitFor(`Array.from(document.querySelectorAll("#blocks .block-p")).some((node) => node.closest(".block-unit")?.dataset.rtIndent === "1")`, {
      label: "paragraph indent applied before save",
    });
    await sleep(180);
    assert.equal((await readTrailingParagraph()).indent, "1");

    await waitFor(
      `(() => {
        const store = JSON.parse(localStorage.getItem("vein.desktop.block-presentation.v1") || "{}");
        const records = Object.values(store).flat();
        return records.some((entry) => entry && entry.type === "rich-list-item" && entry.listStyle === "chinese")
          && records.some((entry) => entry && entry.type === "rich-list-item" && entry.depth === 1)
          && records.some((entry) => entry && entry.type === "rich-block" && entry.indent === 1);
      })()`,
      { timeout: 8000, label: "local presentation records written after durable save" },
    );
    const saved = await evaluate(`(() => {
      const savedCall = [...window.__backend.calls].reverse().find((entry) => entry.cmd === "vein_save" && entry.args.request.markdown);
      const markdown = savedCall?.args.request.markdown || window.__backend.notes[0].markdown || "";
      const record = JSON.parse(localStorage.getItem("vein.desktop.block-presentation.v1") || "{}");
      const records = Object.values(record).flat();
      return {
        markdown,
        hasListStyleRecord: records.some((entry) => entry.type === "rich-list-item" && entry.listStyle === "chinese"),
        hasDepthRecord: records.some((entry) => entry.type === "rich-list-item" && entry.depth === 1),
        hasIndentRecord: records.some((entry) => entry.type === "rich-block" && entry.indent === 1),
      };
    })()`);
    assert.ok(saved.markdown.includes("1. 有序列表第一项"), saved.markdown);
    assert.ok(saved.markdown.includes("2. 有序列表第二项"), saved.markdown);
    assert.ok(saved.markdown.includes("收尾段落。"), saved.markdown);
    assert.equal(saved.markdown.includes("chinese"), false, "list style stays out of Markdown semantics");
    assert.equal(saved.hasListStyleRecord, true);
    assert.equal(saved.hasDepthRecord, true);
    assert.equal(saved.hasIndentRecord, true);

    // Reopen the same Markdown fixture from a fresh backend document. The
    // note id and vault scope stay stable, so local presentation restores the
    // split Markdown list blocks and paragraph indentation.
    await gotoFresh();
    await waitFor(`Boolean(window.__backend) && Boolean(document.querySelector("#blocks .doc-lede"))`, {
      timeout: 15000,
      label: "reloaded native-backed fixture note",
    });
    await waitFor(`document.querySelector("#blocks .doc-lede")?.textContent.includes("第一段正文")`, {
      label: "fixture note body reloaded from Markdown",
    });
    await enterEdit();
    await sleep(240);
    lists = await readLists();
    assert.equal(lists.length, 2, JSON.stringify(lists));
    assert.deepEqual(lists.map((list) => list.text), ["有序列表第一项", "有序列表第二项"]);
    assert.deepEqual(lists.map((list) => list.style), ["chinese", "chinese"]);
    assert.deepEqual(lists.map((list) => list.marker), ["一、", "（一）"]);
    assert.deepEqual(lists.map((list) => list.depth), ["0", "1"]);
    assert.deepEqual(lists.map((list) => list.start), [null, "2"]);
    const paragraph = await readTrailingParagraph();
    assert.equal(paragraph.indent, "1");
    assert.equal(paragraph.modelIndent, 1);
    assert.equal(paragraph.paddingLeft, "24px");
    const restoredColour = await evaluate(`(() => {
      const lead = document.querySelector("#blocks .doc-lede");
      const span = Array.from(lead.querySelectorAll("span")).find(
        (node) => node.style.color && !node.closest(".rt-seed"),
      );
      return { text: span?.textContent || "", color: span?.style.color || "" };
    })()`);
    assert.deepEqual(restoredColour, { text: "第一段正", color: "rgb(0, 82, 217)" });
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
});

test("a cross-block selection never reuses a stale single-block rich-text range", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  // Establish a saved single-block selection by opening and dismissing a rich
  // palette while the lead prefix is selected.
  await selectLeadPrefix(4);
  await waitFor(`!document.getElementById("rtTextColorBtn")?.disabled`, { label: "text colour enabled for saved range" });
  await evaluate(`document.querySelector("#rtTextColorBtn").click()`);
  await waitFor(`Boolean(document.querySelector("#rtTextColorPop"))`, { label: "palette opened to capture a range" });
  await keydown(null, "Escape");
  await waitFor(`!document.querySelector("#rtTextColorPop")`, { label: "palette dismissed before cross-block selection" });
  await sleep(180);
  const leadBefore = await evaluate(`document.querySelector("#blocks .doc-lede")?.innerHTML || ""`);

  const crossSelection = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const heading = document.querySelector("#blocks .block-heading");
    if (!heading) throw new Error("missing heading for cross-block selection");
    const first = window.__veinTextNode(lead);
    const last = window.__veinTextNode(heading);
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, Math.min(2, last.nodeValue.length));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { text: range.toString().slice(0, 30), collapsed: selection.isCollapsed };
  })()`);
  assert.ok(crossSelection.text.length > 4, JSON.stringify(crossSelection));
  assert.equal(crossSelection.collapsed, false);
  await sleep(280);
  const state = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const selection = window.getSelection();
    return {
      boldDisabled: document.querySelector('#editorToolbar [data-tool-id="bold"]')?.disabled,
      colorDisabled: document.querySelector("#rtTextColorBtn")?.disabled,
      selection: selection?.toString() || "",
      collapsed: selection?.isCollapsed,
      lead: lead?.innerHTML || "",
    };
  })()`);
  assert.equal(state.boldDisabled, true, "inline formatting must be disabled without a single editable selection");
  assert.equal(state.colorDisabled, true);
  assert.equal(state.lead, leadBefore);
  const rejected = await evaluate(`window.VeinRichText.toggleInlineFormat("bold")`);
  assert.equal(rejected, false);
  await sleep(120);
  const after = await evaluate(`(() => ({
    lead: document.querySelector("#blocks .doc-lede")?.innerHTML || "",
    selection: window.getSelection()?.toString() || "",
    collapsed: window.getSelection()?.isCollapsed,
  }))()`);
  assert.equal(after.lead, leadBefore, "the stale range must not be formatted instead");
  assert.equal(after.selection, state.selection, "the live cross-block selection must remain intact");
  assert.equal(after.collapsed, false);
  await assertNoRuntimeErrors();
});

test("opening the overflow menu does not poison cached picker widths after widening", async () => {
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1101, height: 640, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1101 && window.innerHeight === 640`, { label: "narrow viewport for overflow menu" });
    await sleep(450);
    await waitFor(
      `Boolean(document.querySelector("#toolbarOverflowBtn")) && !document.querySelector("#toolbarOverflowBtn").hidden`,
      { label: "toolbar overflow trigger at narrow width" },
    );
    await evaluate(`document.querySelector("#toolbarOverflowBtn").click()`);
    await waitFor(`!document.querySelector("#toolbarMoreMenu")?.hidden`, { label: "overflow menu opens at narrow width" });
    await sleep(180);
    const narrow = await evaluate(`(() => ({
      pickerRows: Array.from(document.querySelectorAll("#toolbarMoreMenu [data-tool-id]"))
        .map((button) => button.dataset.toolId)
        .filter((id) => ["textStyle", "textColor", "bgColor", "ol", "indent", "lineHeight"].includes(id)),
      menuWidth: document.querySelector("#toolbarMoreMenu")?.getBoundingClientRect().width || 0,
    }))()`);
    assert.ok(narrow.pickerRows.length > 0, `expected rich pickers in the overflow menu, got ${JSON.stringify(narrow)}`);
    await evaluate(`document.querySelector("#toolbarOverflowBtn").click()`);
    await waitFor(`document.querySelector("#toolbarMoreMenu")?.hidden`, { label: "overflow menu closes before widening" });

    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1440 && window.innerHeight === 900`, { label: "wide viewport restored after overflow probe" });
    await sleep(450);
    const wide = await evaluate(`(() => {
      const toolbar = document.querySelector("#editorToolbar");
      const overflow = document.querySelector("#toolbarOverflowBtn");
      const pickers = ["textStyle", "textColor", "bgColor", "ol", "indent", "lineHeight"].map((id) => {
        const main = Array.from(toolbar.querySelectorAll('[data-tool-id="' + id + '"]')).find(
          (button) => !button.closest("#toolbarMoreMenu"),
        );
        return { id, present: Boolean(main), width: main ? Math.round(main.getBoundingClientRect().width) : 0 };
      });
      return {
        overflowHidden: !overflow || overflow.hidden || overflow.getClientRects().length === 0,
        pickers,
        mainTools: Array.from(toolbar.querySelectorAll("[data-tool-id]")).filter(
          (button) => !button.closest("#toolbarMoreMenu"),
        ).length,
        scrollOverflow: toolbar.scrollWidth > toolbar.clientWidth + 1,
      };
    })()`);
    assert.equal(wide.overflowHidden, true, `toolbar should fit again at 1440px: ${JSON.stringify(wide)}`);
    assert.deepEqual(wide.pickers.map((picker) => picker.present), [true, true, true, true, true, true], JSON.stringify(wide));
    assert.ok(
      wide.pickers.every((picker) => picker.width >= 30 && picker.width <= 70),
      `picker widths should stay compact, not menu-row width: ${JSON.stringify(wide.pickers)}`,
    );
    assert.equal(wide.mainTools, 18);
    assert.equal(wide.scrollOverflow, false);
  } finally {
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1440 && window.innerHeight === 900`, { label: "1440 viewport restored" });
    await sleep(320);
  }
  await assertNoRuntimeErrors();
});

test("collapsed clear formatting preserves an encrypted field and its payload", async () => {
  const payload = Buffer.from(
    '{"v":1,"id":"sec_clear_ui","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  await gotoFresh();
  await enterEdit();
  await sleep(220);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    editor.innerHTML = '前文 <strong>加粗</strong> <span style="color: rgb(29, 78, 216);">蓝色</span> ';
    const field = document.createElement("span");
    field.className = "vein-secret-field";
    field.dataset.secret = ${JSON.stringify(payload)};
    const mark = document.createElement("span");
    mark.className = "vein-secret-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.setAttribute("contenteditable", "false");
    const label = document.createElement("span");
    label.className = "vein-secret-label";
    label.textContent = "敏感字段";
    field.append(mark, label);
    const trailing = document.createTextNode(" 后文");
    editor.append(field, trailing);
    editor.focus();
    const range = document.createRange();
    range.setStart(trailing, trailing.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector("#blocks .doc-lede .vein-secret-field .vein-secret-label"))`, {
    label: "field fixture before collapsed clear formatting",
  });
  await sleep(200);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    const trailing = editor.lastChild;
    if (!trailing || trailing.nodeType !== Node.TEXT_NODE) throw new Error("missing trailing text for collapsed clear");
    editor.focus();
    const range = document.createRange();
    range.setStart(trailing, trailing.nodeValue.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await sleep(160);
  await evaluate(`document.querySelector('#editorToolbar [data-tool-id="clearFormat"]').click()`);
  await sleep(280);
  const state = await evaluate(`(() => {
    const lead = document.querySelector("#blocks .doc-lede");
    const field = lead.querySelector(".vein-secret-field");
    const label = field?.querySelector(".vein-secret-label");
    const block = window.VeinRichText.core.activeNote().blocks.find((entry) => entry.id === lead.closest(".block-unit")?.dataset.blockId);
    return {
      fieldCount: lead.querySelectorAll(".vein-secret-field").length,
      label: label?.textContent || "",
      payloadIntact: field?.dataset.secret === ${JSON.stringify(payload)},
      markPresent: Boolean(field?.querySelector(".vein-secret-mark")),
      text: lead.textContent || "",
      strongCount: lead.querySelectorAll("strong, em, u, s, sup, sub").length,
      styledSpanCount: Array.from(lead.querySelectorAll("span")).filter(
        (span) => !span.closest(".vein-secret-field") && span.getAttribute("style"),
      ).length,
      model: block?.html || "",
    };
  })()`);
  assert.equal(state.fieldCount, 1, JSON.stringify({ ...state, model: "" }));
  assert.equal(state.label, "敏感字段");
  assert.equal(state.payloadIntact, true, "clear formatting must not flatten the encrypted payload into text");
  assert.equal(state.markPresent, true);
  assert.equal(state.text, "前文 加粗 蓝色 敏感字段 后文");
  assert.equal(state.strongCount, 0, "surrounding bold/formatting wrappers are cleared");
  assert.equal(state.styledSpanCount, 0);
  assert.ok(state.model.includes(`data-secret="${payload}"`), "saved inline HTML keeps the encrypted field");
  assert.equal(state.model.includes("<strong>"), false);
  assert.equal(state.model.includes("color:"), false);
  await assertNoRuntimeErrors();
});

test("interface language setting defaults to Chinese, switches to English immediately and persists across reload", async () => {
  const mockSource = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const persistedKey = "vein-ui-language-runtime";
  const persistence = `
    (() => {
      const key = ${JSON.stringify(persistedKey)};
      const saved = localStorage.getItem(key);
      if (saved) window.__backend.runtimeSettings = JSON.parse(saved);
      window.__shellLanguageCalls = [];
      const originalInvoke = window.__TAURI_INTERNALS__.invoke;
      window.__originalInvoke = originalInvoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === "runtime_save_settings" && args && args.settings) {
          localStorage.setItem(key, JSON.stringify(args.settings));
        }
        if (cmd === "shell_set_language") {
          window.__shellLanguageCalls.push(args && args.language);
          return null;
        }
        return originalInvoke(cmd, args);
      };
    })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: mockSource + "\n" + persistence,
  });
  const readSettings = () =>
    evaluate(`(() => {
      const modal = document.querySelector(".settings-modal");
      const trigger = modal.querySelector("#settingsLanguageSelectTrigger");
      const native = modal.querySelector("#settingsLanguageSelect");
      const menu = modal.querySelector("#settingsLanguageSelectMenu");
      const modalBox = modal.getBoundingClientRect();
      const row = trigger?.closest(".setting-row")?.getBoundingClientRect();
      const triggerBox = trigger?.getBoundingClientRect();
      return {
        lang: document.documentElement.lang,
        dataLocale: document.documentElement.dataset.locale,
        title: document.title,
        modalTitle: modal.querySelector(".settings-modal-title")?.textContent?.trim() || "",
        panelTitle: modal.querySelector(".settings-panel-title")?.textContent?.trim() || "",
        languageLabel: modal.querySelector("#settingsLanguageLabel")?.textContent?.trim() || "",
        languageSelect: {
          tag: native?.tagName || "",
          value: native?.value || "",
          triggerText: trigger?.querySelector(".info-select-value")?.textContent?.trim() || "",
          triggerRole: trigger?.getAttribute("role") || "",
          expanded: trigger?.getAttribute("aria-expanded") || "",
          triggerWidth: Math.round(triggerBox?.width ?? 0),
          triggerHeight: Math.round(triggerBox?.height ?? 0),
          options: Array.from(native?.options || []).map((option) => ({
            value: option.value,
            label: option.textContent.trim(),
            selected: option.selected,
          })),
          menuOpen: Boolean(menu && !menu.hidden),
          menuItems: Array.from(menu?.querySelectorAll(".info-select-option") || []).map((item) => ({
            value: item.getAttribute("data-info-select-value") || "",
            label: item.textContent.trim(),
            selected: item.getAttribute("aria-selected") || "",
          })),
        },
        oldSegmented: Boolean(modal.querySelector("#settingsLanguageControl, [data-language-choice]")),
        nav: Array.from(modal.querySelectorAll(".settings-nav-item")).map((item) => item.textContent.trim()),
        libraryTitle: document.querySelector(".workspace-title")?.textContent?.trim() || "",
        rowLeftGap: row ? Math.round(row.left - modalBox.left) : null,
        rowRightGap: row ? Math.round(modalBox.right - row.right) : null,
        toast: document.querySelector("#toast")?.textContent?.trim() || "",
        shellCalls: window.__shellLanguageCalls.slice(),
        savedLanguage: (() => {
          const saved = localStorage.getItem(${JSON.stringify(persistedKey)});
          return saved ? JSON.parse(saved).ui.language : null;
        })(),
        runtimeLanguage: window.__backend.runtimeSettings?.ui?.language ?? null,
      };
    })()`);
  const openSettings = async (label, title) => {
    await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
    await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, {
      label: "desktop settings modal",
    });
    await evaluate(
      `Array.from(document.querySelectorAll(".settings-nav-item")).find((item) => item.textContent.includes(${JSON.stringify(label)}))?.click()`,
    );
    await waitFor(
      `document.querySelector(".settings-nav-item.is-active")?.textContent?.includes(${JSON.stringify(label)}) && document.querySelector(".settings-modal-title")?.textContent?.trim() === ${JSON.stringify(title)}`,
      { label: "appearance settings in the expected language" },
    );
    await sleep(260);
  };
  const chooseLanguage = async (value) => {
    await evaluate(`document.querySelector("#settingsLanguageSelectTrigger").click()`);
    await waitFor(`Boolean(document.querySelector("#settingsLanguageSelectMenu") && !document.querySelector("#settingsLanguageSelectMenu").hidden)`, {
      label: "language dropdown opened",
    });
    const menuItems = await evaluate(
      `Array.from(document.querySelectorAll("#settingsLanguageSelectMenu .info-select-option")).map((item) => ({ value: item.getAttribute("data-info-select-value"), selected: item.getAttribute("aria-selected") }))`,
    );
    assert.deepEqual(
      menuItems.map((item) => item.value),
      ["zh-CN", "en"],
      "the language select offers Chinese then English",
    );
    await evaluate(
      `document.querySelector('#settingsLanguageSelectMenu .info-select-option[data-info-select-value=${JSON.stringify(value)}]').click()`,
    );
  };
  try {
    await evaluate(`(() => { try { localStorage.removeItem("vein.desktop.language"); localStorage.removeItem(${JSON.stringify(persistedKey)}); if (window.__originalInvoke) window.__TAURI_INTERNALS__.invoke = window.__originalInvoke; } catch {} })()`);
    await gotoFresh();
    await waitFor(`Boolean(window.__backend) && Boolean(document.querySelector(".workspace-title"))`, {
      timeout: 15000,
      label: "native-backed app ready for language settings",
    });
    await openSettings("外观", "设置");

    const initial = await readSettings();
    assert.equal(initial.lang, "zh-CN");
    assert.equal(initial.dataLocale, "zh-CN");
    assert.equal(initial.title, "知脉 · Vein");
    assert.equal(initial.modalTitle, "设置");
    assert.equal(initial.panelTitle, "外观");
    assert.equal(initial.languageLabel, "界面语言");
    assert.equal(initial.oldSegmented, false, "the old segmented language control is gone");
    assert.equal(initial.languageSelect.tag, "SELECT");
    assert.equal(initial.languageSelect.value, "zh-CN");
    assert.equal(initial.languageSelect.triggerText, "中文");
    assert.equal(initial.languageSelect.triggerRole, "combobox");
    assert.equal(initial.languageSelect.expanded, "false");
    assert.equal(initial.languageSelect.triggerWidth, 200);
    assert.equal(initial.languageSelect.triggerHeight, 32);
    assert.equal(initial.languageSelect.menuOpen, false);
    assert.deepEqual(initial.languageSelect.options, [
      { value: "zh-CN", label: "中文", selected: true },
      { value: "en", label: "English", selected: false },
    ]);
    assert.ok(initial.nav.includes("AI 与 MCP"));
    assert.equal(initial.libraryTitle, "笔记库");
    assert.equal(initial.savedLanguage, null, "opening the default Chinese UI does not rewrite runtime settings");
    assert.ok(initial.rowLeftGap >= 24 && initial.rowRightGap >= 24, JSON.stringify(initial));

    await chooseLanguage("en");
    await waitFor(
      `document.documentElement.lang === "en" && document.querySelector(".settings-modal-title")?.textContent?.trim() === "Settings"`,
      { label: "English interface applies immediately" },
    );
    await waitFor(
      `document.querySelector("#settingsLanguageSelectMenu")?.hidden === true && document.querySelector("#settingsLanguageSelectTrigger")?.getAttribute("aria-expanded") === "false"`,
      { label: "language dropdown closes after choosing an option" },
    );
    await waitFor(
      `document.querySelector("#toast")?.textContent?.trim() === "Interface language set to English" && localStorage.getItem(${JSON.stringify(persistedKey)})`,
      { label: "English language persisted with success feedback" },
    );
    const english = await readSettings();
    assert.equal(english.lang, "en");
    assert.equal(english.dataLocale, "en");
    assert.equal(english.title, "Vein");
    assert.equal(english.modalTitle, "Settings");
    assert.equal(english.panelTitle, "Appearance");
    assert.equal(english.languageLabel, "Interface language");
    assert.equal(english.languageSelect.value, "en");
    assert.equal(english.languageSelect.triggerText, "English");
    assert.equal(english.languageSelect.expanded, "false");
    assert.equal(english.languageSelect.menuOpen, false);
    assert.equal(english.languageSelect.triggerWidth, 200);
    assert.equal(english.languageSelect.triggerHeight, 32);
    assert.deepEqual(english.languageSelect.options, [
      { value: "zh-CN", label: "中文", selected: false },
      { value: "en", label: "English", selected: true },
    ]);
    assert.equal(english.libraryTitle, "Library");
    assert.equal(english.toast, "Interface language set to English");
    assert.equal(english.savedLanguage, "en");
    assert.equal(english.runtimeLanguage, "en");
    assert.ok(english.shellCalls.includes("en"), "native chrome receives the new language");
    assert.equal(
      /[\u3400-\u9fff]/.test(
        [english.modalTitle, english.panelTitle, english.languageLabel, english.libraryTitle, ...english.nav].join(" "),
      ),
      false,
      "settings chrome and library title render in English",
    );

    // Close settings to confirm the editor chrome itself re-rendered in
    // English without reloading the page.
    await evaluate(`document.querySelector('.settings-modal .modal-close-btn').click()`);
    await waitFor(`!document.querySelector(".settings-modal")`, { label: "settings modal closed" });
    const editorChrome = await evaluate(`(() => ({
      edit: document.querySelector('.mode-btn[data-mode="edit"]')?.textContent?.trim() || "",
      read: document.querySelector('.mode-btn[data-mode="read"]')?.textContent?.trim() || "",
      blockType: document.querySelector("#blockTypeBtn")?.textContent?.trim() || "",
      blockTypeTitle: document.querySelector("#blockTypeBtn")?.getAttribute("title") || "",
      contextTabs: Array.from(document.querySelectorAll(".context-tabs .context-tab")).map((tab) => tab.textContent.trim()),
    }))()`);
    assert.deepEqual(
      { edit: editorChrome.edit, read: editorChrome.read, blockType: editorChrome.blockType, blockTypeTitle: editorChrome.blockTypeTitle },
      { edit: "Edit", read: "Read", blockType: "Body text", blockTypeTitle: "Change block type" },
      JSON.stringify(editorChrome),
    );
    assert.equal(editorChrome.contextTabs[0], "Outline");
    assert.ok(editorChrome.contextTabs[1]?.startsWith("Backlinks"), JSON.stringify(editorChrome));

    // Drop the startup mirror so reload must rely on the persisted runtime
    // setting rather than the localStorage hint used before bootstrap.
    await evaluate(`localStorage.removeItem("vein.desktop.language")`);
    await gotoFresh();
    await waitFor(
      `document.documentElement.lang === "en" && Boolean(window.__backend) && Boolean(document.querySelector(".workspace-title"))`,
      { timeout: 15000, label: "English restored from runtime settings after reload" },
    );
    assert.equal(await evaluate(`document.title`), "Vein");
    assert.equal(await evaluate(`document.querySelector(".workspace-title")?.textContent?.trim()`), "Library");
    await openSettings("Appearance", "Settings");
    const restored = await readSettings();
    assert.equal(restored.lang, "en");
    assert.equal(restored.title, "Vein");
    assert.equal(restored.panelTitle, "Appearance");
    assert.equal(restored.languageLabel, "Interface language");
    assert.equal(restored.languageSelect.value, "en");
    assert.equal(restored.languageSelect.triggerText, "English");
    assert.equal(restored.languageSelect.menuOpen, false);
    assert.deepEqual(restored.languageSelect.options, [
      { value: "zh-CN", label: "中文", selected: false },
      { value: "en", label: "English", selected: true },
    ]);
    assert.equal(restored.runtimeLanguage, "en");

    await chooseLanguage("zh-CN");
    await waitFor(
      `document.documentElement.lang === "zh-CN" && document.querySelector(".settings-modal-title")?.textContent?.trim() === "设置" && document.querySelector("#toast")?.textContent?.trim() === "界面语言已设为中文"`,
      { label: "switching back restores Chinese immediately" },
    );
    const chinese = await readSettings();
    assert.equal(chinese.title, "知脉 · Vein");
    assert.equal(chinese.panelTitle, "外观");
    assert.equal(chinese.languageLabel, "界面语言");
    assert.equal(chinese.libraryTitle, "笔记库");
    assert.equal(chinese.languageSelect.value, "zh-CN");
    assert.equal(chinese.languageSelect.triggerText, "中文");
    assert.equal(chinese.languageSelect.menuOpen, false);
    assert.deepEqual(chinese.languageSelect.options, [
      { value: "zh-CN", label: "中文", selected: true },
      { value: "en", label: "English", selected: false },
    ]);
    assert.equal(chinese.savedLanguage, "zh-CN");
    assert.equal(chinese.toast, "界面语言已设为中文");
    assert.equal(chinese.shellCalls.at(-1), "zh-CN");
    assert.equal(
      await evaluate(`(() => { const note = document.querySelector(".doc-tab.is-active .doc-tab-title"); return note ? note.textContent : ""; })()`),
      "保存流程测试",
      "interface language does not rewrite note content",
    );
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await evaluate(`(() => { try { localStorage.removeItem("vein.desktop.language"); localStorage.removeItem(${JSON.stringify(persistedKey)}); } catch {} })()`);
  }
});

test("an invalid persisted interface language is repaired to Chinese and later saves can change it", async () => {
  const originalMock = await readFile(path.join(packageRoot, "tests", "desktop-ui-backend-mock.js"), "utf8");
  const mockSource = originalMock.replace('language: "zh-CN",', 'language: "fr",');
  assert.notEqual(mockSource, originalMock, "the fixture must start from an invalid persisted language");
  const repairProbe = `
    (() => {
      window.__languageSaves = [];
      const originalInvoke = window.__TAURI_INTERNALS__.invoke;
      window.__originalInvoke = originalInvoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === "runtime_save_settings" && args && args.settings && args.settings.ui) {
          window.__languageSaves.push(args.settings.ui.language ?? null);
        }
        return originalInvoke(cmd, args);
      };
    })();`;
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: mockSource + "\n" + repairProbe,
  });
  try {
    await gotoFresh();
    await waitFor(
      `document.documentElement.lang === "zh-CN" && Boolean(window.__backend) && Boolean(document.querySelector(".workspace-title")) && window.__languageSaves.includes("zh-CN")`,
      { timeout: 15000, label: "invalid persisted language repaired to Chinese on boot" },
    );
    const repaired = await evaluate(`(() => ({
      lang: document.documentElement.lang,
      dataLocale: document.documentElement.dataset.locale,
      title: document.title,
      runtimeLanguage: window.__backend.runtimeSettings?.ui?.language ?? null,
      saves: window.__languageSaves.slice(),
      libraryTitle: document.querySelector(".workspace-title")?.textContent?.trim() || "",
    }))()`);
    assert.equal(repaired.lang, "zh-CN");
    assert.equal(repaired.dataLocale, "zh-CN");
    assert.equal(repaired.title, "知脉 · Vein");
    assert.equal(repaired.runtimeLanguage, "zh-CN");
    assert.equal(repaired.saves.includes("zh-CN"), true);
    assert.equal(repaired.libraryTitle, "笔记库");

    await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
    await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "settings modal after repair" });
    await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((item) => item.textContent.includes("外观"))?.click()`);
    await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("外观")`, { label: "appearance after repair" });
    await evaluate(`document.querySelector("#settingsLanguageSelectTrigger").click()`);
    await waitFor(`Boolean(document.querySelector("#settingsLanguageSelectMenu") && !document.querySelector("#settingsLanguageSelectMenu").hidden)`, {
      label: "language dropdown opened after repair",
    });
    await evaluate(`document.querySelector('#settingsLanguageSelectMenu .info-select-option[data-info-select-value="en"]').click()`);
    await waitFor(
      `document.documentElement.lang === "en" && window.__backend.runtimeSettings?.ui?.language === "en" && document.querySelector(".settings-modal-title")?.textContent?.trim() === "Settings"`,
      { label: "language change still saves after repairing the invalid value" },
    );
    assert.equal(await evaluate(`window.__languageSaves.at(-1)`), "en");
    await assertNoRuntimeErrors();
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await evaluate(`(() => { try { localStorage.removeItem("vein.desktop.language"); if (window.__originalInvoke) window.__TAURI_INTERNALS__.invoke = window.__originalInvoke; } catch {} })()`);
  }
});

test("capsule outside-boundary clicks, space deletion and arrows keep painted caret, selection and typing together", async () => {
  const setupInline = async (html) => {
    await evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      editor.innerHTML = ${JSON.stringify(html)};
      editor.focus();
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    })()`);
    await sleep(280);
  };
  const readInline = () =>
    evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      const entity = editor?.querySelector("a.wikilink, code.inline-code, .vein-secret-field");
      const label = entity?.matches(".vein-secret-field") ? entity.querySelector(".vein-secret-label") : entity;
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const host = range?.startContainer?.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range?.startContainer;
      return {
        text: editor?.textContent || "",
        offset: range?.startOffset ?? null,
        collapsed: range?.collapsed ?? null,
        nodeValue: range?.startContainer?.nodeType === Node.TEXT_NODE ? range.startContainer.nodeValue : null,
        onZwAnchor: Boolean(range?.collapsed && range?.startContainer?.nodeType === Node.TEXT_NODE && range.startContainer.nodeValue === "\\u200b" && range.startOffset === 1),
        inEntity: Boolean(host?.closest?.("a.wikilink, code.inline-code, .vein-secret-field")),
        labelText: label?.textContent || "",
        linkEditing: entity?.getAttribute?.("data-rt-editing") || null,
        codeTyping: entity?.dataset?.rtTyping || null,
        secretId: entity?.dataset?.secret || null,
      };
    })()`);
  const placeInFollowingText = async (offset) => {
    await evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      const entity = editor.querySelector("a.wikilink, code.inline-code, .vein-secret-field");
      let node = entity?.nextSibling || null;
      while (node && node.nodeType === Node.TEXT_NODE && !(node.nodeValue || "").replace(/[\\u200b\\ufeff\\u2060]/g, "")) {
        node = node.nextSibling;
      }
      if (!node || node.nodeType !== Node.TEXT_NODE) throw new Error("missing following text node");
      const range = document.createRange();
      range.setStart(node, ${offset});
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await sleep(120);
  };
  const firstFollowingGlyphBox = () =>
    evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      const entity = editor.querySelector("a.wikilink, code.inline-code, .vein-secret-field");
      let node = entity?.nextSibling || null;
      while (node && node.nodeType === Node.TEXT_NODE && !(node.nodeValue || "").replace(/[\\u200b\\ufeff\\u2060]/g, "")) {
        node = node.nextSibling;
      }
      if (!node) throw new Error("missing following text node for glyph rect");
      const value = node.nodeValue || "";
      const firstChar = Array.from(value.replace(/^[\\s\\u200b\\ufeff\\u2060]+/, ""))[0] || value[0] || "";
      const startOffset = value.indexOf(firstChar);
      const charLength = firstChar.length || 1;
      const range = document.createRange();
      range.setStart(node, Math.max(0, startOffset));
      range.setEnd(node, Math.max(0, startOffset) + charLength);
      const b = range.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height, width: b.width, text: value };
    })()`);
  const measureCapsuleAndCaret = async () => {
    const box = await evaluate(`(() => {
      const editor = document.querySelector("#blocks .doc-lede");
      const b = editor.getBoundingClientRect();
      return { x: b.left - 20, y: b.top - 10, width: 360, height: 46 };
    })()`);
    const measurement = await measurePaintedCaretX(box);
    assert.ok(measurement && !measurement.ambiguous, `exactly one caret-bar cluster must oscillate: ${JSON.stringify(measurement)}`);
    assert.ok(measurement.width <= 6, `measured caret cluster must be narrow like a caret bar: ${JSON.stringify(measurement)}`);
    const state = await readInline();
    const entityRight = await evaluate(`document.querySelector("#blocks .doc-lede a.wikilink, #blocks .doc-lede code.inline-code, #blocks .doc-lede .vein-secret-field").getBoundingClientRect().right`);
    return { drawnX: measurement.x, entityRight, state };
  };
  const clickFirstFollowingLeftQuarter = async () => {
    const glyph = await firstFollowingGlyphBox();
    const x = glyph.left + glyph.width * 0.25;
    const y = (glyph.top + glyph.bottom) / 2;
    await movePointer(x, y, 2);
    await clickPoint(x, y);
    await sleep(140);
    return glyph;
  };
  const clickCapsuleRightMargin = async () => {
    const point = await evaluate(`(() => {
      const r = document.querySelector("#blocks .doc-lede a.wikilink, #blocks .doc-lede code.inline-code").getBoundingClientRect();
      return { x: r.right + 2, y: (r.top + r.bottom) / 2 };
    })()`);
    await movePointer(point.x, point.y, 2);
    await clickPoint(point.x, point.y);
    await sleep(140);
  };

  await gotoFresh();
  await enterEdit();
  await sleep(220);

  // 1) Exact reported source: 1231`231231231`321 with NO spaces on either side.
  for (const fraction of [0.05, 0.15, 0.25, 0.35, 0.45]) {
    await setupInline('1231<code class="inline-code">231231231</code>321');
    await waitFor(`Boolean(document.querySelector("#blocks .doc-lede code.inline-code .rt-caret-anchor"))`, {
      label: "code caret anchor for zero-space boundary",
    });
    const glyph = await firstFollowingGlyphBox();
    assert.ok(glyph.width > 0, "first following glyph must have a layout rect");
    assert.ok(glyph.text.startsWith("321"), "trailing text must start with 321");
    const x = glyph.left + glyph.width * fraction;
    const y = (glyph.top + glyph.bottom) / 2;
    await movePointer(x, y, 2);
    await clickPoint(x, y);
    await sleep(140);
    const measured = await measureCapsuleAndCaret();
    assert.equal(measured.state.inEntity, false, `DOM caret must be outside code after click: ${JSON.stringify(measured)}`);
    assert.equal(measured.state.codeTyping, null, "code typing mode must be off after clicking outside");
    assert.ok(
      measured.drawnX >= measured.entityRight - 0.5 && measured.drawnX <= glyph.left + 0.5,
      `painted caret must be between code right edge and '3': drawnX=${measured.drawnX} entityRight=${measured.entityRight} glyphLeft=${glyph.left}`,
    );
    await send("Input.insertText", { text: "x" });
    await sleep(180);
    const afterType = await readInline();
    assert.equal(afterType.labelText, "231231231", `code label must not change: ${JSON.stringify(afterType)}`);
    assert.equal(afterType.inEntity, false, "typed character must stay outside code");
    assert.equal(afterType.text, "1231231231231x321", `typed x must precede 321 outside code: ${JSON.stringify(afterType.text)}`);
    assert.equal(afterType.text.includes("\u200b"), false, "outside caret anchor must be cleaned up after typing");
  }

  // Right half of '3': caret between '3' and '2', outside code, no ZW left after typing.
  await setupInline('1231<code class="inline-code">231231231</code>321');
  {
    const glyph = await firstFollowingGlyphBox();
    const x = glyph.left + glyph.width * 0.75;
    const y = (glyph.top + glyph.bottom) / 2;
    await clickPoint(x, y);
    await sleep(140);
    assert.equal((await readInline()).inEntity, false);
    await send("Input.insertText", { text: "x" });
    await sleep(180);
    const afterType = await readInline();
    assert.equal(afterType.labelText, "231231231");
    assert.equal(afterType.inEntity, false);
    assert.equal(afterType.text, "12312312312313x21", JSON.stringify(afterType.text));
    assert.equal(afterType.text.includes("\u200b"), false);
  }

  // 2) Deleting the separating space after a link paints caret outside before next glyph.
  await setupInline(
    '前文 <a class="wikilink" href="#" contenteditable="false" data-link="索引只是缓存">索引只是缓存</a> 会成为这张网里的另一条线索。',
  );
  await placeInFollowingText(1);
  await pressNativeKey("Backspace", "Backspace", 8);
  await sleep(160);
  {
    const glyph = await firstFollowingGlyphBox();
    const measured = await measureCapsuleAndCaret();
    assert.equal(measured.state.inEntity, false, "caret stays outside link after deleting separator");
    assert.ok(measured.state.onZwAnchor, "caret rests on the outside zero-width anchor");
    assert.ok(
      measured.drawnX >= measured.entityRight - 0.5 && measured.drawnX <= glyph.left + 0.5,
      `after deleting the space the painted caret must be outside before glyph: drawnX=${measured.drawnX} right=${measured.entityRight} glyphLeft=${glyph.left}`,
    );
    assert.equal(measured.state.labelText, "索引只是缓存");
    // Switching to read mode immediately (without typing) must clean the transient anchor completely.
    await evaluate(`document.querySelector('.mode-btn[data-mode="read"]').click()`);
    await waitFor(`document.querySelector(".paper")?.getAttribute("data-mode") === "read"`, { label: "read mode after space deletion" });
    await sleep(240);
    assert.equal(await evaluate(`document.querySelector("#blocks .doc-lede")?.textContent.includes("\\u200b")`), false, "read mode DOM must not retain ZW anchor");
    const savedModelHtml = await evaluate(`window.VeinRichText.core.activeNote().blocks.find((b) => (b.html || "").includes("索引只是缓存"))?.html || ""`);
    assert.equal(savedModelHtml.includes("\u200b"), false, "saved block HTML must not contain ZW anchors");
    assert.ok(savedModelHtml.includes("</a>会"), `space deletion persisted in model: ${savedModelHtml}`);
    await enterEdit();
  }

  // Rebuild separator case and type directly at the outside anchor.
  await setupInline(
    '前文 <a class="wikilink" href="#" contenteditable="false" data-link="索引只是缓存">索引只是缓存</a> 会成为这张网里的另一条线索。',
  );
  await placeInFollowingText(1);
  await pressNativeKey("Backspace", "Backspace", 8);
  await sleep(160);
  await send("Input.insertText", { text: "甲" });
  await sleep(180);
  let state = await readInline();
  assert.equal(state.inEntity, false, "typing after deleting the space must stay outside the link");
  assert.equal(state.labelText, "索引只是缓存", "typing after deleting the space must not edit the link label");
  assert.equal(state.text, "前文 索引只是缓存甲会成为这张网里的另一条线索。", JSON.stringify(state));
  assert.equal(state.text.includes("\u200b"), false, "zero-width anchor must be cleaned after typing");

  // 3) ArrowLeft after the first glyph paints outside before it (verified by pixel + typing), second ArrowLeft enters capsule tail.
  await setupInline(
    '前文 <a class="wikilink" href="#" contenteditable="false" data-link="索引只是缓存">索引只是缓存</a> 会成为这张网里的另一条线索。',
  );
  await placeInFollowingText(2);
  await pressNativeKey("ArrowLeft", "ArrowLeft", 37);
  await sleep(160);
  {
    const glyph = await firstFollowingGlyphBox();
    const measured = await measureCapsuleAndCaret();
    assert.equal(measured.state.inEntity, false, `ArrowLeft after first glyph must be outside in DOM: ${JSON.stringify(measured)}`);
    assert.ok(
      measured.drawnX >= measured.entityRight - 0.5 && measured.drawnX <= glyph.left + 0.5,
      `ArrowLeft must paint outside before first glyph: drawnX=${measured.drawnX} right=${measured.entityRight} glyphLeft=${glyph.left}`,
    );
  }
  await send("Input.insertText", { text: "Q" });
  await sleep(180);
  state = await readInline();
  assert.equal(state.text, "前文 索引只是缓存 Q会成为这张网里的另一条线索。", "ArrowLeft stop must be exactly after space and before first glyph, nowhere else");
  assert.equal(state.labelText, "索引只是缓存");

  await setupInline(
    '前文 <a class="wikilink" href="#" contenteditable="false" data-link="索引只是缓存">索引只是缓存</a> 会成为这张网里的另一条线索。',
  );
  await placeInFollowingText(1);
  await pressNativeKey("ArrowLeft", "ArrowLeft", 37);
  await sleep(120);
  assert.equal((await readInline()).inEntity, false);
  await pressNativeKey("ArrowLeft", "ArrowLeft", 37);
  await sleep(120);
  state = await readInline();
  assert.equal(state.inEntity, true, "a second ArrowLeft may still enter the capsule tail");
  assert.equal(state.labelText, "索引只是缓存", "entering the capsule must not edit its label");

  // 4) ArrowRight leaving the ZW anchor lands outside and removes the ZW anchor.
  await setupInline('1231<code class="inline-code">231231231</code>321');
  {
    await clickCapsuleRightMargin();
    assert.equal((await readInline()).onZwAnchor, true, "clicking right margin parks caret on ZW anchor");
    await pressNativeKey("ArrowRight", "ArrowRight", 39);
    await sleep(160);
    const measured = await measureCapsuleAndCaret();
    assert.equal(measured.state.inEntity, false, "ArrowRight must stay outside code");
    assert.ok(measured.drawnX >= measured.entityRight - 0.5, `ArrowRight painted caret must be outside capsule: ${measured.drawnX} vs ${measured.entityRight}`);
    assert.equal(measured.state.text.includes("\u200b"), false, "leaving ZW anchor after real glyph must remove ZW text");
    await send("Input.insertText", { text: "z" });
    await sleep(160);
    const afterZ = await readInline();
    assert.equal(afterZ.inEntity, false, "typing after ArrowRight stays outside code");
    assert.equal(afterZ.text.includes("\u200b"), false, "no ZW left after typing");
    assert.equal(afterZ.text, "12312312312313z21", "ArrowRight from outside anchor must land after 3 and type z there: " + afterZ.text);
  }

  // 5) Backspace / Delete ON the zero-width outside anchor (Finding #1 review):
  for (const wrap of [false, true]) {
    const trailing = wrap ? "<strong>321</strong>" : "321";
    await setupInline(`123<a class="wikilink" href="#" contenteditable="false" data-link="索引只是缓存">索引只是缓存</a>${trailing}`);
    await clickCapsuleRightMargin();
    assert.equal((await readInline()).onZwAnchor, true, `link onZwAnchor before Backspace wrap=${wrap}`);
    await pressNativeKey("Backspace", "Backspace", 8);
    state = await readInline();
    assert.equal(state.labelText, "索引只是缓", `Backspace on ZW anchor after link must delete one label char, not no-op: ${JSON.stringify(state)}`);
    assert.equal(state.inEntity, true, "after Backspace caret sits inside link tail where deletion happened");
    await pressNativeKey("Backspace", "Backspace", 8);
    state = await readInline();
    assert.equal(state.labelText, "索引只是", "second Backspace continues deleting inside link label");

    await setupInline(`123<a class="wikilink" href="#" contenteditable="false" data-link="索引只是缓存">索引只是缓存</a>${trailing}`);
    await clickCapsuleRightMargin();
    assert.equal((await readInline()).onZwAnchor, true);
    await pressNativeKey("Delete", "Delete", 46);
    await sleep(160);
    state = await readInline();
    assert.equal(state.labelText, "索引只是缓存", "forward Delete on ZW anchor must not delete link label");
    assert.equal(state.text.replaceAll("\u200b", ""), "123索引只是缓存21", `forward Delete must remove the following '3' regardless of strong wrapper: ${state.text}`);
    await send("Input.insertText", { text: "w" });
    await sleep(160);
    state = await readInline();
    assert.equal(state.text.replaceAll("\u200b", ""), "123索引只是缓存w21", "typing after Delete lands at the outside position before remaining 21");
    assert.equal(state.text.includes("\u200b"), false, "ZW anchor cleaned after typing following Delete");
  }

  // Inline code on ZW anchor: Backspace deletes one code char and moves caret into code tail (consistent with drawn caret).
  await setupInline('1231<code class="inline-code">231231231</code>321');
  await clickCapsuleRightMargin();
  assert.equal((await readInline()).onZwAnchor, true);
  await pressNativeKey("Backspace", "Backspace", 8);
  state = await readInline();
  assert.equal(state.labelText, "23123123", "Backspace deletes last char of code");
  assert.equal(state.inEntity, true, "after Backspace deletion caret is inside code tail, not outside while code shrinks");

  // IME composition starting ON the ZW anchor commits outside before 321 and cleans ZW.
  await setupInline('1231<code class="inline-code">231231231</code>321');
  await clickCapsuleRightMargin();
  assert.equal((await readInline()).onZwAnchor, true);
  await send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await sleep(180);
  await send("Input.insertText", { text: "中" });
  await sleep(220);
  state = await readInline();
  assert.equal(state.labelText, "231231231", "IME starting on outside anchor must not edit code label");
  assert.equal(state.text, "1231231231231中321", JSON.stringify(state));
  assert.equal(state.text.includes("\u200b"), false, "IME on outside anchor cleans ZW on commit");
  // Inline code and encrypted field space deletion + outside typing.
  await setupInline('前文 <code class="inline-code">索引只是缓存</code> 会成为这张网里的另一条线索。');
  await waitFor(`Boolean(document.querySelector("#blocks .doc-lede code.inline-code .rt-caret-anchor"))`, {
    label: "inline code caret anchor after setup",
  });
  await placeInFollowingText(1);
  await pressNativeKey("Backspace", "Backspace", 8);
  await sleep(160);
  assert.equal((await readInline()).inEntity, false);
  await send("Input.insertText", { text: "乙" });
  await sleep(180);
  state = await readInline();
  assert.equal(state.labelText, "索引只是缓存");
  assert.equal(state.text, "前文 索引只是缓存乙会成为这张网里的另一条线索。", JSON.stringify(state));
  assert.equal(state.text.includes("\u200b"), false);

  // Space typed INSIDE inline code stays inside code (unified inside-capsule rule).
  await setupInline('前文 <code class="inline-code">ab</code> 后文');
  await evaluate(`(() => {
    const code = document.querySelector("#blocks .doc-lede code.inline-code");
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let last = null; while (walker.nextNode()) { if ((walker.currentNode.nodeValue || "").replace(/\\u200b/g, "")) last = walker.currentNode; }
    const r = document.createRange(); r.setStart(last, last.nodeValue.length); r.collapse(true);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  })()`);
  await send("Input.insertText", { text: " " });
  await send("Input.insertText", { text: "c" });
  await sleep(180);
  state = await readInline();
  assert.equal(state.labelText, "ab c", `Space inside inline code tail must insert a space inside code, not exit: ${JSON.stringify(state)}`);

  // Encrypted field: separator deletion + inside-label IME limit guard (Finding #2 review).
  const payload = Buffer.from(
    '{"v":1,"id":"sec_boundary_ui","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVy"}',
  ).toString("base64url");
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    editor.textContent = "前文 ";
    const field = document.createElement("span");
    field.className = "vein-secret-field";
    field.dataset.secret = ${JSON.stringify(payload)};
    const mark = document.createElement("span");
    mark.className = "vein-secret-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.setAttribute("contenteditable", "false");
    const label = document.createElement("span");
    label.className = "vein-secret-label";
    label.textContent = "索引只是缓存";
    field.append(mark, label);
    editor.append(field, document.createTextNode(" 会成为这张网里的另一条线索。"));
    editor.focus();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector("#blocks .doc-lede .vein-secret-field .vein-secret-label"))`, {
    label: "encrypted field capsule after setup",
  });
  await sleep(260);
  await placeInFollowingText(1);
  await pressNativeKey("Backspace", "Backspace", 8);
  await sleep(160);
  assert.equal((await readInline()).inEntity, false);
  await send("Input.insertText", { text: "丙" });
  await sleep(180);
  state = await readInline();
  assert.equal(state.labelText, "索引只是缓存");
  assert.equal(state.text, "前文 索引只是缓存丙会成为这张网里的另一条线索。");
  assert.equal(state.text.includes("\u200b"), false);

  // 160-code-point encrypted label: preedit exceeding the limit mid-composition must not rewrite the label;
  // compositionend enforces <= 160 code points and keeps payload unchanged.
  const nearLimit = "敏".repeat(158);
  await evaluate(`(() => {
    const editor = document.querySelector("#blocks .doc-lede");
    const field = editor.querySelector(".vein-secret-field");
    field.querySelector(".vein-secret-label").textContent = ${JSON.stringify(nearLimit)};
    editor.focus();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    const text = field.querySelector(".vein-secret-label").firstChild;
    const r = document.createRange(); r.setStart(text, text.nodeValue.length); r.collapse(true);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  })()`);
  await sleep(180);
  await send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await sleep(220);
  const duringPreedit = await evaluate(`(() => {
    const field = document.querySelector("#blocks .doc-lede .vein-secret-field");
    return { label: field.querySelector(".vein-secret-label").textContent, inLabel: Boolean(window.getSelection()?.anchorNode?.parentElement?.closest?.(".vein-secret-label")) };
  })()`);
  assert.equal(duringPreedit.label, `${nearLimit}zhong`, `IME preedit must not be truncated mid-composition: ${JSON.stringify(duringPreedit)}`);
  assert.equal(duringPreedit.inLabel, true, "caret must remain in label during preedit");
  await send("Input.insertText", { text: "中" });
  await sleep(240);
  const afterCommit = await evaluate(`(() => {
    const field = document.querySelector("#blocks .doc-lede .vein-secret-field");
    return { label: field.querySelector(".vein-secret-label").textContent, secret: field.dataset.secret };
  })()`);
  assert.equal(afterCommit.secret, payload, "encrypted payload unchanged after overflow IME commit");
  assert.ok(Array.from(afterCommit.label).length <= 160, `committed label must respect 160 limit: ${afterCommit.label.length}`);
  assert.equal(afterCommit.label.includes("zhong"), false, "pinyin preedit must not survive commit");

  await assertNoRuntimeErrors();
});
