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
    if (!input) throw new Error("missing input ${selector}");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(20);
}

async function keydown(selector, key, options = {}) {
  await evaluate(`(() => {
    const element = ${selector === null ? "document.activeElement" : `document.querySelector(${JSON.stringify(selector)})`};
    if (!element) throw new Error("missing key target ${selector ?? "(activeElement)"}");
    element.dispatchEvent(new KeyboardEvent("keydown", Object.assign({ key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }, ${JSON.stringify(options)})));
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
      return { h: Math.round(box.height), w: Math.round(box.width), font: parseFloat(style.fontSize), icon: icon ? parseFloat(getComputedStyle(icon).width) : null };
    };
    const first = (selector) => measure(document.querySelector(selector));
    const dataSize = (selector) => document.querySelector(selector)?.getAttribute("data-size") ?? null;
    const pageAction = document.querySelector("#newNoteBtn");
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
      noHorizontalScroll: document.documentElement.scrollWidth === innerWidth,
    };
  })()`);
  assert.equal(editor.pageAction.h, 32);
  assert.equal(editor.pageAction.font, 13);
  assert.equal(editor.pageAction.icon, 16);
  assert.equal(editor.probes.small.h, 28);
  assert.equal(editor.probes.small.font, 12);
  assert.equal(editor.probes.small.icon, 14);
  assert.equal(editor.probes.medium.h, 32);
  assert.equal(editor.probes.medium.font, 13);
  assert.equal(editor.probes.medium.icon, 16);
  assert.equal(editor.probes.large.h, 40);
  assert.equal(editor.probes.large.font, 14);
  assert.equal(editor.probes.large.icon, 18);
  for (const control of [editor.toolButton, editor.iconButton]) {
    assert.deepEqual({ h: control.h, icon: control.icon }, { h: 32, icon: 16 });
  }
  assert.deepEqual({ h: editor.toolbar.h, font: editor.toolbar.font }, { h: 32, font: 13 });
  assert.deepEqual({ h: editor.modeTrack.h, font: editor.modeButton.font, hBtn: editor.modeButton.h }, { h: 32, font: 13, hBtn: 26 });
  assert.deepEqual({ h: editor.taskBox.h, icon: editor.taskBox.icon }, { h: 24, icon: 12 });
  assert.deepEqual(
    { head: editor.codeHead, h: editor.codeTitle.h, font: editor.codeTitle.font, langH: editor.codeLang.h, langFont: editor.codeLang.font, langIcon: editor.codeLang.icon, btn: editor.codeIconButton.h, btnIcon: editor.codeIconButton.icon },
    { head: "small", h: 28, font: 12, langH: 28, langFont: 12, langIcon: 14, btn: 28, btnIcon: 14 },
  );
  for (const folderControl of editor.folderButtons) {
    assert.deepEqual({ size: folderControl.size, h: folderControl.h, icon: folderControl.icon }, { size: "small", h: 28, icon: 14 });
  }
  assert.equal(editor.noHorizontalScroll, true);

  await evaluate(`document.querySelector('.nav-item[data-view="settings"]').click()`);
  await waitFor(`Boolean(document.querySelector(".settings-modal .settings-nav-item"))`, { label: "desktop settings modal" });
  await evaluate(`Array.from(document.querySelectorAll(".settings-nav-item")).find((el) => el.textContent.includes("外观"))?.click()`);
  await waitFor(`document.querySelector(".settings-nav-item.is-active")?.textContent?.includes("外观")`, { label: "appearance settings tab" });
  const settings = await evaluate(`(() => {
    const modal = document.querySelector(".settings-modal");
    const measure = (selector) => {
      const el = modal.querySelector(selector);
      if (!el) return null;
      const box = el.getBoundingClientRect();
      const icon = el.querySelector(".icon");
      return { h: Math.round(box.height), font: parseFloat(getComputedStyle(el).fontSize), icon: icon ? parseFloat(getComputedStyle(icon).width) : null };
    };
    return {
      action: measure(".page-action"),
      close: measure(".modal-close-btn"),
      track: measure(".theme-mode-control"),
      themeButton: measure(".theme-mode-btn"),
      segmented: measure(".segmented-btn"),
      toggle: measure(".switch"),
      overflowX: modal.scrollWidth - modal.clientWidth,
      overflowY: modal.scrollHeight - modal.clientHeight,
    };
  })()`);
  assert.deepEqual({ h: settings.action.h, font: settings.action.font }, { h: 32, font: 13 });
  assert.deepEqual({ h: settings.close.h, icon: settings.close.icon }, { h: 32, icon: 16 });
  assert.deepEqual({ h: settings.track.h, font: settings.themeButton.font, icon: settings.themeButton.icon, btn: settings.themeButton.h }, { h: 32, font: 13, icon: 14, btn: 26 });
  assert.deepEqual({ h: settings.segmented.h, font: settings.segmented.font }, { h: 26, font: 13 });
  assert.deepEqual({ h: settings.toggle.h }, { h: 20 });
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
      menuWidth: listBox.width,
      menuClient: listbox.clientWidth,
      menuScroll: listbox.scrollWidth,
      overflowX: document.querySelector(".settings-modal").scrollWidth - document.querySelector(".settings-modal").clientWidth,
      options,
    };
  })()`);

  assert.equal(menu.options.length, 3);
  assert.equal(menu.triggerWidth, menu.menuWidth);
  assert.equal(menu.menuScroll, menu.menuClient);
  assert.equal(menu.overflowX, 0);
  assert.deepEqual(menu.options.map((option) => option.label), ["创建", "修改", "删除"]);
  for (const option of menu.options) {
    assert.ok(option.hint, `${option.label} should keep its hint`);
    assert.ok(
      option.labelClient >= option.labelScroll,
      `option label ${option.label} is clipped: ${option.labelClient}px available for ${option.labelScroll}px`,
    );
    assert.ok(option.travelBox.right <= option.hintBox.left, `${option.label} overlaps its hint`);
    assert.ok(
      option.hintBox.right <= option.optionBox.right - 10 + 0.5,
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

  const selectedValues = () =>
    evaluate(`Array.from(document.querySelectorAll('#stdioModeSelectMenu .info-select-option[aria-selected="true"]')).map((el) => el.dataset.infoSelectValue).join(",")`);
  const summary = () => evaluate(`document.getElementById("stdioModeValue")?.textContent?.trim()`);
  const toggle = async (permission, expected) => {
    await evaluate(`document.querySelector('#stdioModeSelectMenu [data-info-select-value="${permission}"]').click()`);
    await waitFor(`Array.from(document.querySelectorAll('#stdioModeSelectMenu .info-select-option[aria-selected="true"]')).map((el) => el.dataset.infoSelectValue).join(",") === ${JSON.stringify(expected)}`, {
      label: `${permission} toggle => ${expected}`,
    });
  };

  // Start from all three selected. Unchecking create must leave modify and
  // delete selected; neither adding nor removing one permission implies another.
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
  await assertNoRuntimeErrors();
});
