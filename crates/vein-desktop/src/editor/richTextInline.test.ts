// @ts-nocheck -- run directly with `node --test src/editor/richTextInline.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  safeInlineColorValue,
  safeInlineLineHeightValue,
  sanitizeInlineHtml,
} from "../data/workspace.ts";
import {
  buildExportHtml,
  inlineHtmlToMarkdown,
  inlineMarkdownToHtml,
} from "./markdown.ts";
import { encodeSecretPayload, secretFieldHtml } from "./secretMarkdown.ts";

/* A deliberately tiny DOM facade for the pure Node test runner. The desktop
   UI tests exercise the real WebView2 DOM; these tests pin the sanitising and
   round-trip rules without adding a browser dependency to logic tests. */
function installMinimalDom() {
  const VOID_TAGS = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
  ]);
  const STYLE_PROPERTIES = {
    color: "color",
    backgroundColor: "background-color",
    lineHeight: "line-height",
    fontWeight: "font-weight",
    fontStyle: "font-style",
    textDecoration: "text-decoration",
    textDecorationLine: "text-decoration-line",
  };

  const decodeEntities = (value) =>
    String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
      const lower = code.toLowerCase();
      if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 0);
      if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10) || 0);
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" }[lower] ?? match;
    });
  const escapeText = (value) =>
    String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const escapeAttribute = (value) =>
    escapeText(value).replaceAll('"', "&quot;");
  const camelToDataAttribute = (name) =>
    "data-" + String(name).replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);

  class MiniNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.childNodes = [];
    }
    get textContent() {
      return this.childNodes.map((child) => child.textContent).join("");
    }
    set textContent(value) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      if (value !== null && value !== undefined && String(value) !== "") {
        this.appendChild(this.ownerDocument.createTextNode(String(value)));
      }
    }
    appendChild(node) {
      if (node.nodeType === 11) {
        for (const child of [...node.childNodes]) this.appendChild(child);
        return node;
      }
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.childNodes.push(node);
      return node;
    }
    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(
          typeof node === "string" ? this.ownerDocument.createTextNode(node) : node,
        );
      }
    }
    removeChild(node) {
      const index = this.childNodes.indexOf(node);
      if (index >= 0) {
        this.childNodes.splice(index, 1);
        node.parentNode = null;
      }
      return node;
    }
  }

  class MiniText extends MiniNode {
    constructor(value, ownerDocument) {
      super(3, ownerDocument);
      this.nodeValue = String(value);
    }
    get data() {
      return this.nodeValue;
    }
    set data(value) {
      this.nodeValue = String(value);
    }
    get textContent() {
      return this.nodeValue;
    }
    set textContent(value) {
      this.nodeValue = String(value);
    }
  }

  class MiniFragment extends MiniNode {
    constructor(ownerDocument) {
      super(11, ownerDocument);
    }
    querySelectorAll(selector) {
      return descendants(this).filter((element) => matchesSimple(element, selector));
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class MiniStyle {
    constructor(element) {
      this.element = element;
      this.props = new Map();
    }
    _sync() {
      if (this.props.size) {
        this.element.attributes.set(
          "style",
          [...this.props].map(([name, value]) => `${name}: ${value}`).join("; "),
        );
      } else {
        this.element.attributes.delete("style");
      }
    }
    _parse(cssText) {
      this.props.clear();
      for (const declaration of String(cssText || "").split(";")) {
        const colon = declaration.indexOf(":");
        if (colon <= 0) continue;
        const property = declaration.slice(0, colon).trim().toLowerCase();
        const value = declaration.slice(colon + 1).trim();
        if (property && value) this.props.set(property, value);
      }
      this._sync();
    }
    setProperty(property, value) {
      const name = String(property).toLowerCase();
      if (value === null || value === undefined || String(value) === "") this.props.delete(name);
      else this.props.set(name, String(value));
      this._sync();
    }
    getPropertyValue(property) {
      return this.props.get(String(property).toLowerCase()) || "";
    }
    get cssText() {
      return this.element.attributes.get("style") || "";
    }
  }
  for (const [jsName, cssName] of Object.entries(STYLE_PROPERTIES)) {
    Object.defineProperty(MiniStyle.prototype, jsName, {
      get() {
        return this.props.get(cssName) || "";
      },
      set(value) {
        this.setProperty(cssName, value);
      },
    });
  }

  class MiniClassList {
    constructor(element) {
      this.element = element;
    }
    _tokens() {
      return (this.element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    }
    contains(name) {
      return this._tokens().includes(name);
    }
    add(...names) {
      const tokens = this._tokens();
      for (const name of names) if (!tokens.includes(name)) tokens.push(name);
      this.element.setAttribute("class", tokens.join(" "));
    }
  }

  function descendants(root) {
    const found = [];
    for (const child of root.childNodes) {
      if (child.nodeType !== 1) continue;
      found.push(child);
      found.push(...descendants(child));
    }
    return found;
  }
  function matchesSimple(element, selector) {
    const value = String(selector || "").trim();
    if (!value) return false;
    if (value.startsWith(".")) return element.classList.contains(value.slice(1));
    return element.tagName.toLowerCase() === value.toLowerCase();
  }

  class MiniElement extends MiniNode {
    constructor(tagName, ownerDocument) {
      super(1, ownerDocument);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.style = new MiniStyle(this);
      this.classList = new MiniClassList(this);
      this.dataset = new Proxy(
        {},
        {
          get: (_target, property) =>
            this.attributes.get(camelToDataAttribute(property)) ?? undefined,
          set: (_target, property, value) => {
            this.attributes.set(camelToDataAttribute(property), String(value));
            return true;
          },
          deleteProperty: (_target, property) => {
            this.attributes.delete(camelToDataAttribute(property));
            return true;
          },
        },
      );
    }
    get className() {
      return this.getAttribute("class") || "";
    }
    set className(value) {
      if (value) this.setAttribute("class", String(value));
      else this.removeAttribute("class");
    }
    getAttribute(name) {
      const key = String(name).toLowerCase();
      return this.attributes.has(key) ? this.attributes.get(key) : null;
    }
    setAttribute(name, value) {
      const key = String(name).toLowerCase();
      if (key === "style") {
        this.style._parse(String(value));
        return;
      }
      this.attributes.set(key, String(value));
    }
    removeAttribute(name) {
      const key = String(name).toLowerCase();
      this.attributes.delete(key);
      if (key === "style") this.style.props.clear();
    }
    querySelectorAll(selector) {
      return descendants(this).filter((element) => matchesSimple(element, selector));
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    get innerHTML() {
      return this.childNodes.map(serializeNode).join("");
    }
    set innerHTML(value) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      parseFragment(String(value), this, this.ownerDocument);
    }
  }

  class MiniTemplateElement extends MiniElement {
    constructor(ownerDocument) {
      super("template", ownerDocument);
      this.content = new MiniFragment(ownerDocument);
    }
    get innerHTML() {
      return this.content.childNodes.map(serializeNode).join("");
    }
    set innerHTML(value) {
      this.content.childNodes = [];
      parseFragment(String(value), this.content, this.ownerDocument);
    }
  }

  function serializeNode(node) {
    if (node.nodeType === 3) return escapeText(node.nodeValue);
    if (node.nodeType === 11) return node.childNodes.map(serializeNode).join("");
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();
    let attributes = "";
    for (const [name, value] of node.attributes) {
      attributes += ` ${name}="${escapeAttribute(value)}"`;
    }
    if (VOID_TAGS.has(tag)) return `<${tag}${attributes}>`;
    return `<${tag}${attributes}>${node.childNodes.map(serializeNode).join("")}</${tag}>`;
  }

  function parseAttributes(text, element) {
    const source = String(text || "");
    let index = 0;
    while (index < source.length) {
      while (index < source.length && /\s/.test(source[index])) index += 1;
      if (index >= source.length) break;
      const nameStart = index;
      while (index < source.length && !/[\s=/>]/.test(source[index])) index += 1;
      const name = source.slice(nameStart, index).toLowerCase();
      if (!name) {
        index += 1;
        continue;
      }
      while (index < source.length && /\s/.test(source[index])) index += 1;
      let value = "";
      if (source[index] === "=") {
        index += 1;
        while (index < source.length && /\s/.test(source[index])) index += 1;
        if (source[index] === '"' || source[index] === "'") {
          const quote = source[index];
          index += 1;
          const valueStart = index;
          while (index < source.length && source[index] !== quote) index += 1;
          value = source.slice(valueStart, index);
          if (source[index] === quote) index += 1;
        } else {
          const valueStart = index;
          while (index < source.length && !/\s/.test(source[index])) index += 1;
          value = source.slice(valueStart, index);
        }
      }
      element.setAttribute(name, decodeEntities(value));
    }
  }

  function parseFragment(html, root, ownerDocument) {
    const stack = [root];
    const pattern =
      /<!--[\s\S]*?-->|<\/\s*([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
    let match;
    while ((match = pattern.exec(html))) {
      if (match[0].startsWith("<!--")) continue;
      if (match[1]) {
        const name = match[1].toLowerCase();
        for (let at = stack.length - 1; at >= 1; at -= 1) {
          if (stack[at].tagName && stack[at].tagName.toLowerCase() === name) {
            stack.length = at;
            break;
          }
        }
        continue;
      }
      if (match[2]) {
        const element = ownerDocument.createElement(match[2]);
        parseAttributes(match[3], element);
        stack[stack.length - 1].appendChild(element);
        const tag = match[2].toLowerCase();
        if (!VOID_TAGS.has(tag) && !match[4]) stack.push(element);
        continue;
      }
      if (match[5]) {
        stack[stack.length - 1].appendChild(ownerDocument.createTextNode(decodeEntities(match[5])));
      }
    }
  }

  const document = {
    createElement(tagName) {
      return String(tagName).toLowerCase() === "template"
        ? new MiniTemplateElement(this)
        : new MiniElement(tagName, this);
    },
    createTextNode(value) {
      return new MiniText(value, this);
    },
    createDocumentFragment() {
      return new MiniFragment(this);
    },
  };
  globalThis.document = document;
  globalThis.DOMParser = class MinimalDOMParser {};
  globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_FRAGMENT_NODE: 11 };
}

installMinimalDom();

const SECRET_BLOCK = {
  v: 1,
  id: "sec_test_inline",
  alg: "chacha20-poly1305",
  nonce: "bm9uY2U",
  ciphertext: "Y2lwaGVydGV4dA",
};
const SECRET_PAYLOAD = encodeSecretPayload(SECRET_BLOCK);
const SECRET_TOKEN = `[密](vein-secret:${SECRET_PAYLOAD})`;

test("colour and line-height helpers enforce the inline style whitelist", () => {
  for (const value of [
    "#fff",
    "#17181a",
    "#17181aff",
    "#17181a80",
    "rgb(23, 24, 26)",
    "rgba(31, 111, 235, 0.5)",
    "hsl(217, 91%, 60%)",
    "hsla(217, 91%, 60%, 0.4)",
    "var(--ink)",
    "transparent",
    "currentcolor",
  ]) {
    assert.notEqual(safeInlineColorValue(value), "", value);
  }
  for (const value of [
    "",
    "red",
    "#12",
    "#12345",
    "#1234567",
    "rgb(1,2,3);color:red",
    "url(javascript:alert(1))",
    "var(--danger)",
    "color-mix(in srgb, red 10%, blue)",
    "expression(alert(1))",
  ]) {
    assert.equal(safeInlineColorValue(value), "", value);
  }
  for (const value of [1, "1", "1.5", "0.8", "4", 2.5]) {
    assert.notEqual(safeInlineLineHeightValue(value), "", String(value));
  }
  for (const value of ["", "20px", "1.5rem", "150%", "0.79", "4.01", "normal", "1;color:red"]) {
    assert.equal(safeInlineLineHeightValue(value), "", value);
  }
});

test("sanitizer keeps semantic marks and controlled spans while dropping arbitrary styles", () => {
  const output = sanitizeInlineHtml(
    '前<u>下划</u><sup>上</sup><sub>下</sub><b>粗</b><i>斜</i><strike>删</strike><del>旧</del>' +
      '<span style="color: rgba(31, 111, 235, 0.5); background-color: #fef3c7; line-height: 1.5; font-size: 99px; position: fixed" class="rt-auto-color evil">彩</span>后',
  );
  assert.ok(output.includes("<u>下划</u><sup>上</sup><sub>下</sub>"));
  assert.ok(output.includes("<strong>粗</strong><em>斜</em><s>删</s><s>旧</s>"));
  assert.ok(output.includes('class="rt-lh rt-auto-color"'), output);
  assert.ok(output.includes("line-height: 1.5"), output);
  assert.ok(output.includes("color: rgba(31, 111, 235, 0.5)"), output);
  assert.ok(output.includes("background-color: #fef3c7"), output);
  assert.equal(/font-size|position|evil/.test(output), false, output);
});

test("sanitizer rejects unsafe or px line-height and keeps legacy spans semantic", () => {
  assert.equal(sanitizeInlineHtml('<span style="line-height: 20px">x</span>'), "x");
  assert.equal(sanitizeInlineHtml('<span style="line-height: 4.5">x</span>'), "x");
  assert.equal(sanitizeInlineHtml('<span style="font-size: 99px">x</span>'), "x");
  assert.equal(
    sanitizeInlineHtml('<span style="font-weight: bold; font-style: italic">x</span>'),
    "<strong><em>x</em></strong>",
  );
  assert.equal(
    sanitizeInlineHtml('<span style="font-weight: 700; text-decoration: line-through">x</span>'),
    "<s><strong>x</strong></s>",
  );
  const styledLegacy = sanitizeInlineHtml(
    '<span style="font-weight: 700; color: #123456">x</span>',
  );
  assert.ok(styledLegacy.startsWith("<strong><span "), styledLegacy);
  assert.ok(styledLegacy.includes("color: #123456"), styledLegacy);
});

test("sanitizer normalises links and inline code and drops transient anchors", () => {
  const zeroWidth = "\u200b\ufeff";
  const output = sanitizeInlineHtml(
    '<a href="javascript:alert(1)" onclick="x" data-link="目标">显示</a>' +
      '<a href="#"> </a>' +
      `<code class="inline-code">${zeroWidth} const x = 1 &lt; 2</code>` +
      `<code>${zeroWidth}</code>`,
  );
  assert.ok(output.includes('class="wikilink"'), output);
  assert.ok(output.includes('href="#"'), output);
  assert.ok(output.includes('contenteditable="false"'), output);
  assert.ok(output.includes('data-link="目标"'), output);
  assert.ok(output.includes(">显示</a>"), output);
  assert.equal(output.includes("javascript:"), false, output);
  assert.equal(output.includes("onclick"), false, output);
  assert.equal((output.match(/<a\b/g) || []).length, 1, output);
  assert.ok(output.includes('<code class="inline-code"> const x = 1 &lt; 2</code>'), output);
  assert.equal(output.includes("inline-code\"></code>"), false, output);
});

test("sanitizer preserves spaces and line breaks inside formatting wrappers", () => {
  assert.equal(sanitizeInlineHtml("a<strong> </strong>b"), "a<strong> </strong>b");
  assert.equal(sanitizeInlineHtml("a<em>\u00a0</em>b"), "a<em>\u00a0</em>b");
  const softBreak = sanitizeInlineHtml("a<strong><br></strong>b");
  assert.ok(/^a<strong><br\s*\/?><\/strong>b$/.test(softBreak), softBreak);
  const colouredSpace = sanitizeInlineHtml('a<span style="color: #dc2626"> </span>b');
  assert.ok(colouredSpace.includes('style="color: #dc2626"'), colouredSpace);
  assert.ok(colouredSpace.includes("> </span>"), colouredSpace);
  const seededSpace = sanitizeInlineHtml('a<span class="rt-seed" data-rt-lh="1.5"> </span>b');
  assert.ok(seededSpace.includes('class="rt-lh"'), seededSpace);
  assert.ok(seededSpace.includes("line-height: 1.5"), seededSpace);
  assert.ok(seededSpace.includes("> </span>"), seededSpace);
  // Zero-width-only wrappers remain transient and are still dropped.
  assert.equal(sanitizeInlineHtml("a<strong>\u200b</strong>b"), "ab");
  // The Markdown projection preserves the whitespace even when emphasis on a
  // single space has no Markdown form; controlled spans survive round-trip.
  assert.equal(inlineHtmlToMarkdown("a<strong> </strong>b"), "a b");
  const colouredRoundTrip = sanitizeInlineHtml(inlineMarkdownToHtml(inlineHtmlToMarkdown(colouredSpace)));
  assert.equal(colouredRoundTrip, colouredSpace);
});

test("sanitizer unwraps seeds, keeps valid line-height without transient attributes", () => {
  const seeded = sanitizeInlineHtml(
    '<span class="rt-seed" data-rt-signature="abc" data-rt-lh="1.75"><strong>暂</strong>存</span>',
  );
  assert.ok(seeded.includes('class="rt-lh"'), seeded);
  assert.ok(seeded.includes("line-height: 1.75"), seeded);
  assert.ok(seeded.includes("<strong>暂</strong>存"), seeded);
  assert.equal(/rt-seed|data-rt-/.test(seeded), false, seeded);
  assert.equal(
    sanitizeInlineHtml('<span class="rt-seed" data-rt-signature="x">普通</span>'),
    "普通",
  );
  const lh = sanitizeInlineHtml('<span class="rt-lh" style="line-height: 2">高</span>');
  assert.ok(lh.includes('class="rt-lh"'));
  assert.ok(lh.includes("line-height: 2"));
});

test("sanitizer rebuilds encrypted fields from validated parts only", () => {
  const canonicalField = secretFieldHtml("标签", SECRET_PAYLOAD);
  const dirty =
    `<span class="vein-secret-field" data-secret="${SECRET_PAYLOAD}">` +
    '<img src="x" onerror="alert(1)"><span class="vein-secret-label">标签</span>' +
    "<script>alert(1)</script></span>";
  const output = sanitizeInlineHtml(dirty);
  assert.equal(output, canonicalField);
  assert.equal(/onerror|<img|<script/.test(output), false, output);

  const emptyLabel = sanitizeInlineHtml(secretFieldHtml("", SECRET_PAYLOAD));
  assert.equal(emptyLabel, secretFieldHtml("", SECRET_PAYLOAD));
  assert.ok(emptyLabel.includes('class="vein-secret-label"></span>'), emptyLabel);

  assert.equal(
    sanitizeInlineHtml(
      '<span class="vein-secret-field" data-secret="bad payload"><span class="vein-secret-label">退化</span></span>',
    ),
    "退化",
  );
});

test("sanitizer drops executable tags and attributes but preserves visible text", () => {
  const output = sanitizeInlineHtml(
    '<img src="x" onerror="alert(1)">' +
      '<script>alert(1)</script>' +
      '<a href="javascript:alert(1)" onclick="x">链接文字</a>' +
      '<span onclick="x" style="color: #ff0000">危险</span>' +
      '<iframe src="https://evil">框</iframe>' +
      '<span style="color: url(javascript:alert(1))">色</span>',
  );
  assert.equal(/<img|<script|<iframe|onerror|onclick|javascript:/i.test(output), false, output);
  assert.ok(output.includes("alert(1)"), output);
  assert.ok(output.includes("链接文字") && output.includes("危险") && output.includes("框"), output);
  assert.ok(output.includes('href="#"'), output);
  assert.ok(output.includes("color: #ff0000"), output);
  assert.ok(!output.includes("style=\"color: url"), output);
});

test("inline Markdown parser accepts only controlled raw inline tags", () => {
  const payload = SECRET_PAYLOAD;
  const markdown =
    `普通 **粗** *斜* ~~删~~ \`码\` [[目标]] [密](vein-secret:${payload}) ` +
    '<u>下划</u> <sup>上</sup> <sub>下</sub> ' +
    '<span class="rt-auto-color" style="color: rgba(31, 111, 235, 0.5); background-color: #fef3c7; line-height: 1.5">彩色</span> ' +
    "<span style='color: #ff0000'>单引号</span>";
  const html = inlineMarkdownToHtml(markdown);
  assert.ok(html.includes("<strong>粗</strong>"), html);
  assert.ok(html.includes("<em>斜</em>"), html);
  assert.ok(html.includes("<s>删</s>"), html);
  assert.ok(html.includes('<code class="inline-code">码</code>'), html);
  assert.ok(html.includes(">目标</a>"), html);
  assert.ok(html.includes(">密</span>"), html);
  assert.ok(html.includes("<u>下划</u>"), html);
  assert.ok(html.includes("<sup>上</sup>"), html);
  assert.ok(html.includes("<sub>下</sub>"), html);
  assert.ok(html.includes('class="rt-lh rt-auto-color"'), html);
  assert.ok(html.includes("color: rgba(31, 111, 235, 0.5)"), html);
  assert.ok(html.includes("background-color: #fef3c7"), html);
  assert.ok(html.includes("line-height: 1.5"), html);
  assert.ok(html.includes("color: #ff0000"), html);
  assert.ok(html.includes("单引号"), html);

  const nested = inlineMarkdownToHtml(
    '<u><span style="color: #123456">嵌套</span> <sup>2</sup></u>',
  );
  assert.ok(nested.includes("<u>"), nested);
  assert.ok(nested.includes("color: #123456"), nested);
  assert.ok(nested.includes("<sup>2</sup>"), nested);
});

test("inline Markdown parser escapes unknown, malformed and dangerous raw HTML", () => {
  const vectors = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<span style="color: #ff0000" onclick="alert(1)">x</span>',
    '<span style="color: red">x</span>',
    '<span style="color: #ff0000; position: fixed">x</span>',
    '<span style="line-height: 20px">x</span>',
    '<span style="background-image: url(javascript:alert(1))">x</span>',
    '<u onclick="alert(1)">x</u>',
    '<u><span onclick="alert(1)">y</span></u>',
    '<span onclick="alert(1)">x',
  ];
  for (const vector of vectors) {
    const html = inlineMarkdownToHtml(vector);
    assert.equal(/<script|<img|<span\b[^>]*\bonclick|<u\b[^>]*\bonclick/i.test(html), false, `${vector} -> ${html}`);
    if (vector.includes("<span")) assert.equal(/<span\b/.test(html), false, `${vector} -> ${html}`);
    assert.ok(html.includes("x") || html.includes("y") || html.includes("alert(1)"), html);
  }
  assert.equal(
    inlineMarkdownToHtml("<u>安全</u>").includes("<u>安全</u>"),
    true,
  );
  assert.equal(inlineMarkdownToHtml("</u>"), "&lt;/u&gt;");
});

test("inline HTML -> Markdown emits raw tags only for whitelisted formatting", () => {
  const html = sanitizeInlineHtml(
    '<u>下划</u><sup>上</sup><sub>下</sub>' +
      '<span class="rt-auto-color" style="color: rgba(31, 111, 235, 0.5); background-color: #fef3c7; line-height: 1.5">彩色</span>' +
      '<span style="line-height: 2">行高</span>' +
      '<span class="rt-seed" data-rt-lh="1.4">种</span>' +
      '<a class="wikilink" href="#" data-link="目标">链接</a>' +
      '<code class="inline-code">x &lt; y</code>' +
      `[密](vein-secret:${SECRET_PAYLOAD})`,
  );
  const markdown = inlineHtmlToMarkdown(html);
  assert.ok(markdown.includes("<u>下划</u>"), markdown);
  assert.ok(markdown.includes("<sup>上</sup>"), markdown);
  assert.ok(markdown.includes("<sub>下</sub>"), markdown);
  assert.ok(markdown.includes('class="rt-auto-color"'), markdown);
  assert.ok(markdown.includes("style=\"color: rgba(31, 111, 235, 0.5); background-color: #fef3c7; line-height: 1.5\""), markdown);
  assert.ok(markdown.includes("style=\"line-height: 2\""), markdown);
  assert.ok(markdown.includes("[[目标|链接]]"), markdown);
  assert.ok(markdown.includes("`x < y`"), markdown);
  assert.ok(markdown.includes(SECRET_TOKEN), markdown);
  assert.equal(/rt-seed|data-rt-/.test(markdown), false, markdown);
  assert.equal(markdown.includes("普通"), false);

  const unsafeInput =
    '<span style="color: url(javascript:alert(1)); position: fixed">x</span>' +
    '<span style="line-height: 20px">y</span>';
  const unsafeOutput = inlineHtmlToMarkdown(unsafeInput);
  assert.equal(unsafeOutput, "xy");
});

test("sanitized inline formats survive a Markdown round trip", () => {
  const original =
    '前<u>下划</u><sup>上</sup><sub>下</sub><strong>粗</strong><em>斜</em><s>删</s>' +
    '<code class="inline-code">const x = 1 &lt; 2</code>' +
    '<span class="rt-auto-color rt-lh" style="line-height: 1.5; color: rgba(31, 111, 235, 0.5); background-color: #fef3c7">彩色</span>' +
    '<a class="wikilink" href="#" contenteditable="false" data-link="目标">链接</a>' +
    secretFieldHtml("密", SECRET_PAYLOAD) +
    "后";
  const first = sanitizeInlineHtml(original);
  const markdown = inlineHtmlToMarkdown(first);
  const second = sanitizeInlineHtml(inlineMarkdownToHtml(markdown));
  assert.equal(second, first, markdown);
  assert.ok(markdown.includes("<u>下划</u>"));
  assert.ok(markdown.includes("[[目标|链接]]"));
  assert.ok(markdown.includes("`const x = 1 < 2`"));
  assert.ok(markdown.includes(SECRET_TOKEN));
  assert.ok(markdown.includes('class="rt-auto-color"'));
  assert.equal(/rt-seed|data-rt-/.test(markdown), false);

  const rawHtmlAroundLink = sanitizeInlineHtml(
    inlineMarkdownToHtml("<u>[[目标]]</u> <span style=\"color: #123456\">**粗**</span>"),
  );
  assert.ok(rawHtmlAroundLink.includes("<u>"), rawHtmlAroundLink);
  assert.ok(rawHtmlAroundLink.includes(">目标</a>"), rawHtmlAroundLink);
  assert.ok(rawHtmlAroundLink.includes("<strong>粗</strong>"), rawHtmlAroundLink);
  assert.ok(rawHtmlAroundLink.includes("color: #123456"), rawHtmlAroundLink);
});

test("export HTML carries styles for new inline formats and capsules", () => {
  // The export masking path uses a DOM TreeWalker in the WebView. The CSS and
  // static markup under test are DOM-independent, so keep this Node test on the
  // no-DOM fallback and leave the DOM masking behaviour to the desktop UI suite.
  const savedDocument = globalThis.document;
  const savedDOMParser = globalThis.DOMParser;
  globalThis.document = undefined;
  globalThis.DOMParser = undefined;
  let html = "";
  try {
    html = buildExportHtml("标题", [
      {
        type: "p",
        id: "p1",
        html:
          '<u>下划</u><sup>上</sup><sub>下</sub>' +
          '<span class="rt-auto-color" style="color: #17181a; background-color: #fef3c7">高亮</span>' +
          '<code class="inline-code">代码</code>' +
          '<a class="wikilink" href="#" data-link="目标">链接</a>',
      },
    ]);
  } finally {
    globalThis.document = savedDocument;
    globalThis.DOMParser = savedDOMParser;
  }
  assert.ok(html.includes("<u>下划</u><sup>上</sup><sub>下</sub>"), html);
  assert.ok(html.includes(".rt-auto-color{color:#17181A!important}"), html);
  assert.ok(html.includes("sup,sub{position:relative"), html);
  assert.ok(html.includes(".wikilink{color:#7aaaff;text-decoration:none;border-radius:3px}"), html);
  assert.ok(html.includes(".wikilink:hover{color:#a9c9ff;background:rgba(122,170,255,.16)}"), html);
  assert.ok(html.includes(".wikilink{display:inline;margin:0 4px"), html);
  assert.ok(html.includes(".inline-code{display:inline;margin:0 4px"), html);
  assert.ok(html.includes(".vein-secret-field{display:inline;margin:0 4px"), html);
  assert.ok(html.includes("高亮"), html);
});
