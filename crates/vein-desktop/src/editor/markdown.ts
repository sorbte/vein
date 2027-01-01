import {
  safeInlineColorValue,
  safeInlineLineHeightValue,
  sanitizeInlineHtml,
  stripMarkup,
  type Block,
  type CodeLanguage,
  type HeadingLevel,
} from "../data/workspace.ts";
import { getLocale, t } from "../i18n/core.ts";
import { listItemsOf } from "./listModel.ts";
import {
  buildSecretMarkdownFromPayload,
  decodeSecretPayload,
  guardSecretTokenAfterTrailingBackslashes,
  maskInlineSecretSyntax,
  renderExportCodeBlock,
  rewriteInlineMarkdownSpecial,
  SECRET_FIELD_CLASS,
  secretFieldHtml,
  secretFieldLabelText,
} from "./secretMarkdown.ts";

/** Placeholder shown by empty paragraph-like blocks in edit mode. */
export const EMPTY_BLOCK_PLACEHOLDER = "输入 / 唤起更多";

export interface CodeLanguageOption {
  id: CodeLanguage;
  label: string;
  keywords: string;
}

export const CODE_LANGUAGES: readonly CodeLanguageOption[] = [
  { id: "text", label: "纯文本", keywords: "plain text txt 纯文本 文本 普通" },
  { id: "powershell", label: "PowerShell", keywords: "ps pwsh powershell 脚本 终端" },
  { id: "javascript", label: "JavaScript", keywords: "js jsx ts 脚本 前端" },
  { id: "rust", label: "Rust", keywords: "rs 语言 系统" },
  { id: "markdown", label: "Markdown", keywords: "md 文档 标记" },
  { id: "json", label: "JSON", keywords: "数据 配置" },
  { id: "shell", label: "Shell", keywords: "sh bash zsh 终端 命令行" },
];

export const DEFAULT_CODE_LANGUAGE: CodeLanguage = "text";

export interface SlashCommand {
  id: "p" | "h1" | "h2" | "h3" | "tasks" | "ul" | "ol" | "quote" | "callout" | "code" | "hr" | "table";
  label: string;
  icon: string;
  keywords: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "p", label: "正文", icon: "ic-tabler-pilcrow-outline", keywords: "paragraph text 文本 段落" },
  { id: "h1", label: "标题 1", icon: "ic-tabler-heading-outline", keywords: "heading h1 一级标题" },
  { id: "h2", label: "标题 2", icon: "ic-tabler-heading-outline", keywords: "heading h2 二级标题" },
  { id: "h3", label: "标题 3", icon: "ic-tabler-heading-outline", keywords: "heading h3 三级标题" },
  { id: "tasks", label: "待办列表", icon: "ic-tabler-list-check-outline", keywords: "todo task checklist 任务" },
  { id: "ul", label: "无序列表", icon: "ic-tabler-list-outline", keywords: "list bullet ul 列表" },
  { id: "ol", label: "有序列表", icon: "ic-tabler-list-numbers-outline", keywords: "list ordered ol 编号" },
  { id: "quote", label: "引用", icon: "ic-tabler-blockquote-outline", keywords: "quote blockquote 引用块" },
  { id: "callout", label: "提示块", icon: "ic-tabler-info-circle-outline", keywords: "callout note tip warning 提示 提示块 标注 重点 结论" },
  { id: "code", label: "代码块", icon: "ic-tabler-code-outline", keywords: "code fence 代码" },
  { id: "hr", label: "分割线", icon: "ic-tabler-separator-outline", keywords: "divider hr rule 分隔线" },
  { id: "table", label: "表格", icon: "ic-tabler-table-outline", keywords: "table grid 表格" },
];

export function escapeHtml(value: string): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function normalizeCodeLanguage(value: string | undefined | null): string {
  const raw = String(value ?? "").trim().toLowerCase();
  return raw || DEFAULT_CODE_LANGUAGE;
}

export function codeLanguageLabel(value: string | undefined | null): string {
  const id = normalizeCodeLanguage(value);
  const label = CODE_LANGUAGES.find((language) => language.id === id)?.label;
  return label ? t(label) : id;
}

/** Derived searchable projection stored on code blocks (consumed by search). */
export function codeSearchHtml(text: string): string {
  return escapeHtml(String(text ?? "").replace(/\r\n?/g, "\n")).replaceAll("\n", "<br>");
}

/** Derived searchable projection stored on table blocks. */
export function tableSearchHtml(rows: string[][]): string {
  return rows.map((row) => row.map((cell) => escapeHtml(String(cell ?? ""))).join(" ")).join("<br>");
}

export function hasDom(): boolean {
  return typeof document !== "undefined" && typeof document.createElement === "function";
}

/**
 * A sanitising inline-HTML reader/writer shared by editing, paste and export.
 * The block model never stores scripts, styles, event handlers or unknown tags.
 */
export function normalizeEmptyHtml(html: string): string {
  if (!html) return "";
  if (!hasDom()) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  const text = (template.content.textContent ?? "").replace(/[\s\u00a0\u200b]+/g, "");
  if (text) return html;
  // An anchor with no text is meaningless in this model.
  if (template.content.querySelector("a")) return html;
  return "";
}

/** CommonMark code-span content normalization: line endings -> spaces, then
 * strip one surrounding space when both ends have padding (not all-spaces). */
function normalizeInlineCodeContent(raw: string): string {
  const content = String(raw ?? "").replace(/\r\n?|\n/g, " ");
  if (
    content.length >= 2 &&
    content.startsWith(" ") &&
    content.endsWith(" ") &&
    content.trim().length > 0
  ) {
    return content.slice(1, -1);
  }
  return content;
}

function serializeInlineCode(raw: string): string {
  const content = normalizeInlineCodeContent(raw);
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const needsPadding =
    content.startsWith("`") ||
    content.endsWith("`") ||
    (content.startsWith(" ") && content.endsWith(" ") && content.trim().length > 0);
  const body = needsPadding ? ` ${content} ` : content;
  return `${fence}${body}${fence}`;
}

interface InlineStyleParts {
  color: string;
  backgroundColor: string;
  lineHeight: string;
}

function readSafeInlineStyle(rawStyle: string | null | undefined): InlineStyleParts {
  const result: InlineStyleParts = { color: "", backgroundColor: "", lineHeight: "" };
  for (const declaration of String(rawStyle || "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const rawValue = declaration.slice(colon + 1).trim();
    if (!rawValue) continue;
    if (property === "color") {
      const value = safeInlineColorValue(rawValue);
      if (value) result.color = value;
    } else if (property === "background-color") {
      const value = safeInlineColorValue(rawValue);
      if (value) result.backgroundColor = value;
    } else if (property === "line-height") {
      const value = safeInlineLineHeightValue(rawValue);
      if (value) result.lineHeight = value;
    }
  }
  return result;
}

export function inlineHtmlToMarkdown(html: string): string {
  if (!hasDom()) return stripMarkup(html ?? "");
  const template = document.createElement("template");
  template.innerHTML = html || "";
  const walk = (node: Node, preceding: string): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.nodeValue || "").replace(/\u00a0/g, " ");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "span" && el.classList.contains(SECRET_FIELD_CLASS)) {
      const label = secretFieldLabelText(el);
      const token = buildSecretMarkdownFromPayload(label, el.getAttribute("data-secret") ?? "");
      // A missing/invalid payload degrades to plain text so saving never
      // writes a broken token or loses the label. Empty labels stay fields.
      return token ? guardSecretTokenAfterTrailingBackslashes(preceding, token) : label;
    }
    let inner = "";
    for (const child of Array.from(el.childNodes)) inner += walk(child, inner);
    switch (tag) {
      case "br":
        return "\n";
      case "strong":
      case "b":
        return inner.trim() ? `**${inner}**` : inner;
      case "em":
      case "i":
        return inner.trim() ? `*${inner}*` : inner;
      case "s":
      case "strike":
      case "del":
        return inner.trim() ? `~~${inner}~~` : inner;
      case "code":
        return serializeInlineCode(inner);
      case "a": {
        const target = el.dataset.link || el.textContent || inner;
        const label = inner.trim();
        return label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`;
      }
      case "u":
        return inner.trim() ? `<u>${inner}</u>` : inner;
      case "sup":
        return inner.trim() ? `<sup>${inner}</sup>` : inner;
      case "sub":
        return inner.trim() ? `<sub>${inner}</sub>` : inner;
      case "span": {
        const style = readSafeInlineStyle(el.getAttribute("style"));
        const declarations: string[] = [];
        if (style.color) declarations.push(`color: ${style.color}`);
        if (style.backgroundColor) declarations.push(`background-color: ${style.backgroundColor}`);
        if (style.lineHeight) declarations.push(`line-height: ${style.lineHeight}`);
        const autoColor = el.classList.contains("rt-auto-color");
        if (!declarations.length && !autoColor) return inner;
        let attributes = "";
        if (autoColor) attributes += ' class="rt-auto-color"';
        if (declarations.length) attributes += ` style="${declarations.join("; ")}"`;
        return `<span${attributes}>${inner}</span>`;
      }
      case "div":
      case "p":
        return `\n${inner}`;
      default:
        return inner;
    }
  };
  let rendered = "";
  for (const node of Array.from(template.content.childNodes)) rendered += walk(node, rendered);
  return rendered
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SAFE_RAW_INLINE_TAGS = new Set(["u", "sup", "sub", "span"]);
const SAFE_RAW_INLINE_CLASSES = new Set(["rt-auto-color", "rt-lh"]);

/**
 * Only the exact inline HTML shapes emitted by inlineHtmlToMarkdown (plus
 * harmless equivalent spacing/casing) are admitted back as tags. Everything
 * else stays literal text after escaping.
 */
function safeRawInlineTag(candidate: string): string | null {
  if (candidate.length < 3 || !candidate.startsWith("<") || !candidate.endsWith(">")) return null;
  const body = candidate.slice(1, -1);
  if (body.startsWith("/")) {
    const name = body.slice(1).trim().toLowerCase();
    return SAFE_RAW_INLINE_TAGS.has(name) ? `</${name}>` : null;
  }
  const opening = /^\s*([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*)$/.exec(body);
  if (!opening) return null;
  const name = opening[1].toLowerCase();
  if (!SAFE_RAW_INLINE_TAGS.has(name)) return null;
  const attributeText = opening[2];
  if (/\s*\/\s*$/.test(attributeText)) return null;
  if (name !== "span") return attributeText.trim() === "" ? `<${name}>` : null;

  let index = 0;
  let className = "";
  let style = "";
  let sawClass = false;
  let sawStyle = false;
  const attributePattern = /\s*([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  while (index < attributeText.length) {
    if (/^\s*$/.test(attributeText.slice(index))) break;
    attributePattern.lastIndex = index;
    const match = attributePattern.exec(attributeText);
    if (!match) return null;
    index = attributePattern.lastIndex;
    const attributeName = match[1].toLowerCase();
    const value = match[2] !== undefined ? match[2] : match[3];
    if (attributeName === "class" && !sawClass) {
      sawClass = true;
      const tokens = value.split(/\s+/).filter(Boolean);
      if (!tokens.length || tokens.some((token) => !SAFE_RAW_INLINE_CLASSES.has(token))) return null;
      className = tokens.filter((token, at) => tokens.indexOf(token) === at).join(" ");
    } else if (attributeName === "style" && !sawStyle) {
      sawStyle = true;
      const declarations: string[] = [];
      for (const declaration of value.split(";")) {
        const trimmed = declaration.trim();
        if (!trimmed) continue;
        const colon = trimmed.indexOf(":");
        if (colon <= 0) return null;
        const property = trimmed.slice(0, colon).trim().toLowerCase();
        const rawValue = trimmed.slice(colon + 1).trim();
        if (property === "color") {
          const safe = safeInlineColorValue(rawValue);
          if (!safe) return null;
          declarations.push(`color: ${safe}`);
        } else if (property === "background-color") {
          const safe = safeInlineColorValue(rawValue);
          if (!safe) return null;
          declarations.push(`background-color: ${safe}`);
        } else if (property === "line-height") {
          const safe = safeInlineLineHeightValue(rawValue);
          if (!safe) return null;
          declarations.push(`line-height: ${safe}`);
        } else {
          return null;
        }
      }
      style = declarations.join("; ");
    } else {
      return null;
    }
  }
  let normalized = "<span";
  if (className) normalized += ` class="${className}"`;
  if (style) normalized += ` style="${style}"`;
  return normalized + ">";
}

function protectSafeRawInlineHtml(source: string, storage: string[]): string {
  let output = "";
  let index = 0;
  const openTags: string[] = [];
  while (index < source.length) {
    if (source[index] !== "<") {
      output += source[index];
      index += 1;
      continue;
    }
    const end = source.indexOf(">", index + 1);
    if (end < 0) {
      output += "<";
      index += 1;
      continue;
    }
    const normalized = safeRawInlineTag(source.slice(index, end + 1));
    const closing = normalized?.startsWith("</") ? normalized.slice(2, -1) : null;
    const opening = normalized && !closing
      ? normalized.slice(1, normalized.indexOf(" ") === -1 ? -1 : normalized.indexOf(" "))
      : null;
    const validNesting = closing ? openTags[openTags.length - 1] === closing : true;
    if (!normalized || !validNesting) {
      output += "<";
      index += 1;
      continue;
    }
    if (closing) {
      openTags.pop();
    } else if (opening) {
      openTags.push(opening);
    }
    output += `\uE000TAG${storage.length}\uE001`;
    storage.push(normalized);
    index = end + 1;
  }
  return output;
}

export function inlineMarkdownToHtml(text: string): string {
  const codeSpans: string[] = [];
  const secretFields: string[] = [];
  const breakMarker = "\uE000BR\uE001";
  const source = String(text ?? "").replace(/\r\n?/g, "\n");
  // Scan the whole paragraph first so CommonMark/core-style multi-backtick
  // and multiline code spans keep their tokens literal. Only newlines outside
  // protected code/field tokens become <br>; emphasis/wikilinks still run per
  // line exactly like the previous per-line pass.
  let value = rewriteInlineMarkdownSpecial(
    source,
    (content) => {
      const html = `<code class="inline-code">${escapeHtml(normalizeInlineCodeContent(content))}</code>`;
      const marker = `\uE000CODE${codeSpans.length}\uE001`;
      codeSpans.push(html);
      return marker;
    },
    (token) => {
      // Invalid tokens degrade to their escaped display text rather than
      // becoming an active field or leaking a broken `vein-secret:` payload.
      const html = token.block ? secretFieldHtml(token.label, token.block) : escapeHtml(token.label);
      const marker = `\uE000SECRET${secretFields.length}\uE001`;
      secretFields.push(html);
      return marker;
    },
  );
  const rawInlineTags: string[] = [];
  value = protectSafeRawInlineHtml(value, rawInlineTags);
  value = escapeHtml(value)
    .split("\n")
    .map((line) =>
      line
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/~~([^~]+)~~/g, "<s>$1</s>")
        .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, label?: string) => {
          const shown = label || target;
          return `<a class="wikilink" href="#" contenteditable="false" data-link="${target}">${shown}</a>`;
        }),
    )
    .join(breakMarker);
  value = value
    .replace(
      /\uE000(CODE|SECRET|TAG)(\d+)\uE001/g,
      (_match, kind: string, index: string) =>
        (kind === "CODE"
          ? codeSpans[Number(index)]
          : kind === "SECRET"
            ? secretFields[Number(index)]
            : rawInlineTags[Number(index)]) ?? "",
    )
    .replaceAll(breakMarker, "<br>");
  return sanitizeInlineHtml(value);
}

function splitMarkdownTableRow(line: string): string[] {
  let value = String(line || "").trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "\\" && value[index + 1] === "|") {
      current += "|";
      index += 1;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownTableDivider(line: string): boolean {
  if (!line || !line.includes("|")) return false;
  const cells = splitMarkdownTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function looksLikeMarkdownTable(lines: string[], index: number): boolean {
  return Boolean(
    lines[index] && lines[index].includes("|") && index + 1 < lines.length && isMarkdownTableDivider(lines[index + 1]),
  );
}

function looksLikeMarkdownRule(line: string): boolean {
  return /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(String(line || ""));
}

export function blocksToMarkdown(blocks: Block[]): string {
  let markdown = "";
  let previousKind = "";
  let nextOrdered = 1;
  for (const block of blocks) {
    const listKind = block.type === "list" ? `list:${block.ordered ? "ol" : "ul"}` : "";
    let part = "";
    if (block.type === "list") {
      const items = listItemsOf(block);
      // Older notes keep one list block per item: consecutive ordered lists
      // continue numbering unless a split block carries an explicit `start`.
      const explicit = Number((block as { start?: number }).start);
      const start = block.ordered
        ? Number.isInteger(explicit) && explicit >= 1
          ? explicit
          : previousKind === listKind
            ? nextOrdered
            : 1
        : 1;
      if (block.ordered) nextOrdered = start + Math.max(1, items.length);
      part = items
        .map((item, index) => {
          const text = inlineHtmlToMarkdown(item.html || "")
            .replace(/\n+/g, " ")
            .trim();
          if (!text) return "";
          return `${block.ordered ? `${start + index}.` : "-"} ${text}`;
        })
        .filter(Boolean)
        .join("\n");
    } else {
      nextOrdered = 1;
      switch (block.type) {
        case "heading":
          part = block.text.trim()
            ? `${"#".repeat(block.level)} ${block.text.trim().replace(/\n+/g, " ")}`
            : "";
          break;
        case "lead":
        case "p":
          part = inlineHtmlToMarkdown(block.html);
          break;
        case "code": {
          const language = normalizeCodeLanguage(block.language);
          const fence = language === DEFAULT_CODE_LANGUAGE ? "```" : `\`\`\`${language}`;
          part = `${fence}\n${String(block.text || "").replace(/\r\n?/g, "\n").replace(/\n+$/g, "")}\n\`\`\``;
          break;
        }
        case "hr":
          part = "---";
          break;
        case "table": {
          const rows = (block.rows || []).map((row) =>
            row.map((cell) => String(cell ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim()),
          );
          if (!rows.length) {
            part = "";
            break;
          }
          const columns = Math.max(1, ...rows.map((row) => row.length));
          const pad = (row: string[]) => Array.from({ length: columns }, (_unused, index) => row[index] || "");
          const header = pad(rows[0]);
          const divider = header.map(() => "---");
          const body = rows.slice(1).map((row) => `| ${pad(row).join(" | ")} |`);
          part = [`| ${header.join(" | ")} |`, `| ${divider.join(" | ")} |`, ...body].join("\n");
          break;
        }
        case "tasks":
          part = block.items
            .map((item) => `- [${item.done ? "x" : " "}] ${inlineHtmlToMarkdown(item.html).replace(/\n+/g, " ")}`.trimEnd())
            .join("\n");
          break;
        case "quote": {
          const text = inlineHtmlToMarkdown(block.html);
          part = text
            .split("\n")
            .map((line) => `> ${line}`.trimEnd())
            .join("\n");
          break;
        }
        case "callout": {
          const text = inlineHtmlToMarkdown(block.html);
          part = ["> [!NOTE]", ...text.split("\n").map((line) => `> ${line}`.trimEnd())].join("\n");
          break;
        }
        default:
          part = "";
      }
    }
    if (!part.trim()) continue;
    const joiner = listKind && previousKind === listKind ? "\n" : "\n\n";
    markdown += (markdown ? joiner : "") + part;
    previousKind = listKind || `block:${block.type}`;
  }
  return markdown.trim();
}

let markdownIdSequence = 0;

export function markdownToBlocks(markdown: string): Block[] {
  const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
  const stamp = Date.now().toString(36);
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${stamp}-${++seq}-${markdownIdSequence++}`;
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const fenceMatch = /^```([\w+-]*)\s*$/.exec(line);
    if (fenceMatch) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      const text = code.join("\n").replace(/\n+$/g, "");
      blocks.push({
        type: "code",
        id: nextId("src-code"),
        language: normalizeCodeLanguage(fenceMatch[1]),
        text,
        html: codeSearchHtml(text),
      });
      continue;
    }
    if (looksLikeMarkdownTable(lines, index)) {
      const rows = [splitMarkdownTableRow(line)];
      index += 2;
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
        rows.push(splitMarkdownTableRow(lines[index]));
        index += 1;
      }
      const columns = Math.max(1, ...rows.map((row) => row.length));
      rows.forEach((row) => {
        while (row.length < columns) row.push("");
      });
      blocks.push({ type: "table", id: nextId("src-table"), rows, html: tableSearchHtml(rows) });
      continue;
    }
    const headingMatch = /^(#{1,3})[ \t]+(.*)$/.exec(line);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        id: nextId("src-h"),
        level: headingMatch[1].length as HeadingLevel,
        text: headingMatch[2].trim(),
      });
      index += 1;
      continue;
    }
    if (looksLikeMarkdownRule(line)) {
      blocks.push({ type: "hr", id: nextId("src-hr"), html: "" });
      index += 1;
      continue;
    }
    if (/^>\s?\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.test(line)) {
      index += 1;
      const callout: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        callout.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push({
        type: "callout",
        id: nextId("src-callout"),
        html: inlineMarkdownToHtml(callout.join("\n")),
      });
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push({ type: "quote", id: nextId("src-q"), html: inlineMarkdownToHtml(quote.join("\n")) });
      continue;
    }
    if (/^-\s\[[ xX]\]\s/.test(line)) {
      const items: Array<{ id: string; done: boolean; html: string }> = [];
      while (index < lines.length && /^-\s\[[ xX]\]\s/.test(lines[index])) {
        const match = /^-\s\[([ xX])\]\s(.*)$/.exec(lines[index])!;
        items.push({ id: nextId("src-task"), done: match[1].toLowerCase() === "x", html: inlineMarkdownToHtml(match[2]) });
        index += 1;
      }
      blocks.push({ type: "tasks", id: nextId("src-tasks"), items });
      continue;
    }
    const bulletMatch = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bulletMatch) {
      blocks.push({
        type: "list",
        id: nextId("src-li"),
        ordered: false,
        html: inlineMarkdownToHtml(bulletMatch[1]),
      });
      index += 1;
      continue;
    }
    const orderedMatch = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (orderedMatch) {
      blocks.push({
        type: "list",
        id: nextId("src-li"),
        ordered: true,
        html: inlineMarkdownToHtml(orderedMatch[1]),
      });
      index += 1;
      continue;
    }
    const paragraph = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !looksLikeMarkdownTable(lines, index) &&
      !looksLikeMarkdownRule(lines[index]) &&
      !/^(#{1,3}\s|```|>\s?|-\s\[[ xX]\]\s|\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    const html = inlineMarkdownToHtml(paragraph.join("\n"));
    blocks.push({ type: blocks.length === 0 ? "lead" : "p", id: nextId("src-p"), html });
  }
  return blocks;
}

/** True when the text looks like Markdown with more than inline emphasis. */
export function looksLikeBlockMarkdown(text: string): boolean {
  const normalized = String(text || "").replace(/\r\n?/g, "\n");
  if (normalized.trim().includes("\n")) return true;
  return /^(#{1,3})[ \t]+|^```|^>\s?|^-\s\[[ xX]\]\s|^\s*[-*+]\s+|^\s*\d+[.)]\s+|^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(
    normalized.trim(),
  ) || looksLikeMarkdownTable(normalized.split("\n"), 0);
}

export function htmlToPlainText(html: string, keepBreaks = false): string {
  if (!html) return "";
  if (!hasDom()) {
    return stripMarkup(html).replace(/\u00a0/g, " ");
  }
  const template = document.createElement("template");
  template.innerHTML = keepBreaks ? html.replace(/<br\s*\/?>/gi, "\n") : html;
  return (template.content.textContent ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\u200b/g, "");
}

/* ───────────────────────── Lightweight syntax highlighting ───────────────────────── */

function codeGutterMarkup(text: string): string {
  const count = Math.max(1, String(text || "").replace(/\r\n?/g, "\n").split("\n").length);
  return Array.from({ length: count }, (_unused, index) => `<span class="block-code-line">${index + 1}</span>`).join("");
}

export function codeGutterLines(text: string): number[] {
  const count = Math.max(1, String(text || "").replace(/\r\n?/g, "\n").split("\n").length);
  return Array.from({ length: count }, (_unused, index) => index + 1);
}

export function codeGutterHtml(text: string): string {
  return codeGutterMarkup(text);
}

function codeTokenize(text: string, rules: Array<{ cls: string; re: RegExp }>): string {
  let index = 0;
  let html = "";
  while (index < text.length) {
    let best: { match: RegExpExecArray; cls: string } | null = null;
    for (const rule of rules) {
      rule.re.lastIndex = index;
      const match = rule.re.exec(text);
      if (match && match[0] && (!best || match[0].length > best.match[0].length)) {
        best = { match, cls: rule.cls };
      }
    }
    if (best) {
      html += `<span class="${best.cls}">${escapeHtml(best.match[0])}</span>`;
      index += best.match[0].length;
    } else {
      html += escapeHtml(text[index]);
      index += 1;
    }
  }
  return html;
}

/**
 * Heuristic, dependency-free highlighting for the mirrored <pre> layer. The
 * editable <code> stays plain text, so the caret and IME never touch spans.
 */
export function codeHighlightHtml(text: string, language: string | undefined): string {
  const lang = normalizeCodeLanguage(language);
  const source = String(text || "").replace(/\r\n?/g, "\n");
  if (!source) return "";
  if (lang === "text") return escapeHtml(source);
  if (lang === "markdown") {
    return source
      .split("\n")
      .map((line) => {
        const heading = /^(\s{0,3})(#{1,6})[ \t]+(.*)$/.exec(line);
        if (heading) {
          return (
            escapeHtml(heading[1]) +
            `<span class="tok-keyword">${escapeHtml(heading[2])}</span>` +
            escapeHtml(line.slice(heading[1].length + heading[2].length))
          );
        }
        const quoted = /^(\s*>\s?)(.*)$/.exec(line);
        if (quoted) return escapeHtml(quoted[1]) + `<span class="tok-comment">${escapeHtml(quoted[2])}</span>`;
        const list = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(line);
        if (list) return `<span class="tok-operator">${escapeHtml(list[1])}</span>${escapeHtml(list[2])}`;
        return escapeHtml(line);
      })
      .join("\n")
      .replace(/`([^`\n]+)`/g, '<span class="tok-string">`$1`</span>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<span class="tok-keyword">**$1**</span>');
  }
  const rules: Array<{ cls: string; re: RegExp }> = [];
  const add = (cls: string, re: RegExp) => rules.push({ cls, re });
  if (lang === "json") {
    add("tok-property", /"(?:\\.|[^"\\])*"(?=\s*:)/y);
    add("tok-string", /"(?:\\.|[^"\\])*"/y);
    add("tok-literal", /\b(?:true|false|null)\b/y);
    add("tok-number", /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y);
    add("tok-operator", /[{}[\],:]/y);
  } else if (lang === "javascript") {
    add("tok-comment", /\/\/[^\n]*/y);
    add("tok-comment", /\/\*[\s\S]*?\*\//y);
    add("tok-string", /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/y);
    add(
      "tok-keyword",
      /\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|extends|new|this|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|delete|void|yield|static)\b/y,
    );
    add("tok-literal", /\b(?:true|false|null|undefined|NaN|Infinity)\b/y);
    add("tok-function", /\b[A-Za-z_$][\w$]*(?=\s*\()/y);
    add("tok-property", /\b[A-Za-z_$][\w$]*(?=\s*:)/y);
    add("tok-number", /\b(?:0[xob][\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/iy);
    add("tok-operator", /[+\-*/%=!<>&|^~?:]+/y);
    add("tok-operator", /[{}()[\];,.]+/y);
  } else if (lang === "rust") {
    add("tok-comment", /\/\/[^\n]*/y);
    add("tok-comment", /\/\*[\s\S]*?\*\//y);
    add("tok-string", /r#*"[\s\S]*?"#*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n]){1,6}'/y);
    add(
      "tok-keyword",
      /\b(?:fn|let|mut|pub|use|mod|struct|enum|impl|trait|for|in|while|loop|if|else|match|return|break|continue|const|static|type|where|as|ref|move|unsafe|async|await|dyn|Self|self|crate|super|extern)\b/y,
    );
    add("tok-literal", /\b(?:true|false)\b/y);
    add("tok-function", /[A-Za-z_][\w]*(?=!)/y);
    add("tok-function", /[A-Za-z_][\w]*(?=\s*\()/y);
    add("tok-number", /\b(?:0x[\da-f]+|\d+(?:\.\d+)?)\b/iy);
    add("tok-operator", /[+\-*/%=!<>&|^~?:]+/y);
    add("tok-operator", /[{}()[\];,.]+/y);
  } else if (lang === "powershell") {
    add("tok-comment", /#[^\n]*/y);
    add("tok-string", /`[^\n]*?`|"(?:`[\s\S]|[^"])*"|'(?:''|[^'])*'/y);
    add("tok-variable", /\$(?:[A-Za-z_][\w]*|\{[^}\n]+\})/y);
    add(
      "tok-keyword",
      /\b(?:param|begin|process|end|if|elseif|else|switch|foreach|for|while|do|until|function|return|throw|try|catch|finally|filter|class|enum|using|break|continue|exit|not|and|or)\b/iy,
    );
    add("tok-literal", /\b(?:true|false|null)\b/iy);
    add("tok-parameter", /-[A-Za-z][A-Za-z0-9-]*/y);
    add("tok-function", /\b[A-Za-z]+-[A-Za-z]+\b/y);
    add("tok-number", /\b\d+(?:\.\d+)?\b/y);
    add("tok-operator", /[|+*/%=!<>?:&.]+/y);
    add("tok-operator", /[{}()[\];,]+/y);
  } else if (lang === "shell") {
    add("tok-comment", /#[^\n]*/y);
    add("tok-string", /"(?:\\.|[^"\\])*"|'[^']*'/y);
    add("tok-variable", /\$\{?[A-Za-z_][\w]*\}?/y);
    add(
      "tok-keyword",
      /\b(?:if|then|else|elif|fi|for|in|do|done|while|until|case|esac|function|return|exit|local|export|readonly|set|unset|source|alias|echo|printf|test)\b/y,
    );
    add("tok-function", /\b[A-Za-z_][\w-]*(?=\s*\()/y);
    add("tok-number", /\b\d+\b/y);
    add("tok-operator", /[|&;<>(){}[\]=+\-*/%!]+/y);
  } else {
    return escapeHtml(source);
  }
  return codeTokenize(source, rules);
}

/* ───────────────────────── Clipboard + export helpers ───────────────────────── */

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // WebView clipboard can be blocked without user activation; fall through.
  }
  if (!hasDom()) return false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    area.style.top = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  if (!hasDom()) return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Independent HTML export never carries ciphertext references. Fields render
 * as their visible outer label only; `data-secret` is stripped everywhere.
 */
export function stripSecretPayloadsForExport(html: string): string {
  const source = html ?? "";
  if (!source) return "";
  if (!hasDom()) {
    return maskInlineSecretSyntax(source.replace(/\sdata-secret\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ""));
  }
  const template = document.createElement("template");
  template.innerHTML = source;
  for (const field of Array.from(template.content.querySelectorAll<HTMLElement>(`.${SECRET_FIELD_CLASS}`))) {
    field.replaceWith(document.createTextNode(secretFieldLabelText(field)));
  }
  for (const carrier of Array.from(template.content.querySelectorAll("[data-secret]"))) {
    carrier.removeAttribute("data-secret");
  }
  for (const mark of Array.from(template.content.querySelectorAll(".vein-secret-mark"))) {
    mark.remove();
  }
  // Every remaining text node — raw examples in inline code, escaped/malformed
  // tokens, and even a field label that looks like a token — is masked so no
  // `](vein-secret:` fragment or ciphertext payload can survive in the export.
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const masked = maskInlineSecretSyntax(textNode.nodeValue ?? "");
    if (masked !== textNode.nodeValue) textNode.nodeValue = masked;
    current = walker.nextNode();
  }
  for (const element of Array.from(template.content.querySelectorAll("*"))) {
    for (const attribute of Array.from(element.attributes)) {
      const masked = maskInlineSecretSyntax(attribute.value);
      if (masked !== attribute.value) element.setAttribute(attribute.name, masked);
    }
  }
  return template.innerHTML;
}

/**
 * A removed secret's keystore entry is gone, so history snapshots must not
 * resurrect fields that still reference it. Replace those fields with their
 * visible label; every other field is left untouched.
 */
export function stripRemovedSecretFromInlineHtml(html: string, secretId: string): string {
  const source = html ?? "";
  if (!source || !secretId || !hasDom()) return source;
  const template = document.createElement("template");
  template.innerHTML = source;
  let changed = false;
  for (const field of Array.from(template.content.querySelectorAll<HTMLElement>(`.${SECRET_FIELD_CLASS}`))) {
    const block = decodeSecretPayload(field.dataset.secret ?? "");
    if (block?.id !== secretId) continue;
    field.replaceWith(document.createTextNode(secretFieldLabelText(field)));
    changed = true;
  }
  return changed ? sanitizeInlineHtml(template.innerHTML) : source;
}

function exportInlineHtml(html: string | undefined): string {
  return stripSecretPayloadsForExport(html ?? "");
}

function exportBlockHtml(block: Block, orderedStart = 1): string {
  switch (block.type) {
    case "heading":
      return `<h${block.level}>${escapeHtml(maskInlineSecretSyntax(block.text))}</h${block.level}>`;
    case "lead":
    case "p":
      return `<p>${exportInlineHtml(block.html)}</p>`;
    case "quote":
      return `<blockquote>${exportInlineHtml(block.html)}</blockquote>`;
    case "callout":
      return `<aside class="callout">${exportInlineHtml(block.html)}</aside>`;
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const start = block.ordered && orderedStart !== 1 ? ` start="${orderedStart}"` : "";
      return `<${tag}${start}>${listItemsOf(block)
        .map((item) => `<li>${exportInlineHtml(item.html)}</li>`)
        .join("")}</${tag}>`;
    }
    case "tasks":
      return `<ul class="tasks">${block.items
        .map(
          (item) =>
            `<li><input type="checkbox" disabled${item.done ? " checked" : ""}> ${exportInlineHtml(item.html)}</li>`,
        )
        .join("")}</ul>`;
    case "code":
      // Legacy `vein-secret` fences are masked even in the desktop export.
      return renderExportCodeBlock(block.language, block.text || "");
    case "table":
      return `<table><thead><tr>${(block.rows[0] ?? []).map((cell) => `<th>${escapeHtml(maskInlineSecretSyntax(cell))}</th>`).join("")}</tr></thead><tbody>${block.rows
        .slice(1)
        .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(maskInlineSecretSyntax(cell))}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
    case "hr":
      return "<hr>";
    default:
      return "";
  }
}

/** A self-contained HTML document built from the current in-memory note. */
export function buildExportHtml(title: string, blocks: Block[]): string {
  let previousKind = "";
  let nextOrdered = 1;
  const safeTitle = maskInlineSecretSyntax(title.trim() || t("未命名笔记"));
  const body = blocks
    .map((block) => {
      if (block.type !== "list") {
        previousKind = "";
        nextOrdered = 1;
        return exportBlockHtml(block);
      }
      const kind = block.ordered ? "ol" : "ul";
      const explicit = Number((block as { start?: number }).start);
      const hasExplicit = Number.isInteger(explicit) && explicit >= 1;
      const start = block.ordered ? (hasExplicit ? explicit : previousKind === kind ? nextOrdered : 1) : 1;
      if (block.ordered) nextOrdered = start + listItemsOf(block).length;
      previousKind = kind;
      return exportBlockHtml(block, start);
    })
    .join("\n");
  return [
    "<!doctype html>",
    `<html lang="${getLocale() === "en" ? "en" : "zh-CN"}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(safeTitle)}</title>`,
    "<style>",
    ":root{color-scheme:dark}",
    "body{max-width:680px;margin:0 auto;padding:48px 28px 64px;background:#17181A;color:#FEFFFF;font:14px/1.82 'Segoe UI','Microsoft YaHei UI',sans-serif}",
    "h1{font:650 26px/1.35 'Noto Serif SC','Songti SC',serif;color:#FEFFFF;margin:0 0 14px;letter-spacing:.01em}",
    "h2{font:650 17px/1.5 'Noto Serif SC','Songti SC',serif;color:#FEFFFF;margin:20px 0 6px;letter-spacing:.01em}",
    "h3,h4{font-family:'Noto Serif SC','Songti SC',serif;color:#FEFFFF;letter-spacing:.01em}h3{font-size:15px;line-height:1.55;margin:18px 0 6px}h4{font-size:14px;line-height:1.6;margin:16px 0 5px}",
    "p{margin:0 0 8px;white-space:pre-wrap}.lead{font-weight:400}",
    "u{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.16em}sup,sub{position:relative;font-size:.72em;line-height:0;vertical-align:baseline}sup{top:-.42em}sub{bottom:-.28em}.rt-auto-color{color:#17181A!important}.rt-lh{display:inline}",
    "strong{color:#FEFFFF}a{color:#FEFFFF;text-decoration:underline;text-underline-offset:3px}.wikilink{color:#7aaaff;text-decoration:none;border-radius:3px}.wikilink:hover{color:#a9c9ff;background:rgba(122,170,255,.16)}",
    ".inline-code{font-family:Consolas,monospace;font-size:13px;padding:1px 5px;border-radius:4px;background:#2A2B2F;color:#FEFFFF}",
    ".wikilink{display:inline;margin:0 4px;padding:2px 6px;border-radius:6px;background:rgba(122,170,255,.12)}.wikilink:hover{background:rgba(122,170,255,.2)}",
    ".inline-code{display:inline;margin:0 4px;padding:2px 6px;border-radius:5px;background:#2A2B2F;color:#FEFFFF;font-weight:500}",
    ".vein-secret-field{display:inline;margin:0 4px;padding:2px 6px;border-radius:6px;background:rgba(242,90,90,.12);box-shadow:inset 0 0 0 1px rgba(242,90,90,.34);color:#f25a5a;font-weight:500}.vein-secret-mark{display:none}",
    "pre{margin:14px 0 16px;padding:12px 14px;overflow:auto;border:1px solid #3F4248;border-radius:8px;background:#222327;color:#FEFFFF;font:13px/1.65 Consolas,ui-monospace,monospace}pre code{padding:0;background:none;color:inherit;font-size:inherit}",
    "ul,ol{margin:4px 0 12px;padding-left:24px}ul li,ol li{padding:2px 0}",
    ".tasks{list-style:none;margin:4px 0 12px;padding:0}.tasks li{display:flex;gap:8px;padding:2px 0;align-items:flex-start}.tasks input{flex:none;width:16px;height:16px;margin:3px 0 0;accent-color:#FEFFFF}",
    "blockquote{margin:14px 0;padding:12px 16px;border-radius:8px;background:#222327;color:#FEFFFF;font:400 14px/1.8 'Segoe UI','Microsoft YaHei UI',sans-serif}",
    "aside.callout{margin:16px 0;padding:10px 14px;border-radius:10px;background:rgba(86,134,254,.16);color:#FEFFFF}",
    "hr{border:0;border-top:1px solid #3F4248;margin:20px 0}",
    "table{width:100%;border-collapse:collapse;border:1px solid #3F4248;font-size:13px;line-height:1.65}th,td{min-width:100px;padding:9px 12px;border:1px solid #3F4248;text-align:left;vertical-align:top}th{background:#222327;color:#FEFFFF;font-weight:500}td{color:#FEFFFF}",
    "footer{margin-top:48px;padding-top:16px;border-top:1px solid #3F4248;color:#FEFFFF;font-size:11px;letter-spacing:.03em}",
    "</style>",
    "</head>",
    "<body>",
    `<h1>${escapeHtml(safeTitle)}</h1>`,
    body || "<p></p>",
    `<footer>${t("由知脉桌面端从当前笔记导出；这是静态快照，不包含脚本或远程资源。")}</footer>`,
    "</body>",
    "</html>",
  ].join("\n");
}
