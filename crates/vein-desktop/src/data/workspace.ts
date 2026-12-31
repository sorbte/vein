import type { RuntimePatrolRun } from "../lib/backend";
import { folderLabelForId } from "../lib/folders.ts";
import {
  canonicalizeSecretPayload,
  SECRET_FIELD_CLASS,
  SECRET_LABEL_CLASS,
  SECRET_MARK_CLASS,
  secretFieldLabelText,
} from "../editor/secretMarkdown.ts";

export type HeadingLevel = 1 | 2 | 3;

/** Languages offered by the code-block header; unknown strings are tolerated. */
export type CodeLanguage =
  | "text"
  | "powershell"
  | "javascript"
  | "rust"
  | "markdown"
  | "json"
  | "shell";

export type CodeFontSize = 12 | 13 | 14 | 15;
export type TableScheme = "none" | "gray" | "blue" | "mint";

export interface TaskItem {
  id: string;
  done: boolean;
  html: string;
}

/**
 * The editor block model is the single in-memory source for the document.
 * `html` on code/table/hr is a derived, searchable text projection: the
 * read-only search overlay consumes `block.html` for every non-heading block,
 * so keeping the field populated (and in sync through the editor helpers)
 * makes newly added blocks searchable without touching that component.
 */
export type Block = (
  | { type: "lead" | "p" | "quote" | "callout"; id: string; html: string }
  | { type: "heading"; id: string; text: string; level: HeadingLevel }
  | { type: "tasks"; id: string; items: TaskItem[] }
  | {
      type: "list";
      id: string;
      ordered: boolean;
      html: string;
      start?: number;
      listStyle?: "classic" | "chinese" | "outline";
    }
  | {
      type: "code";
      id: string;
      text: string;
      language?: CodeLanguage | string;
      wrap?: boolean;
      lineNumbers?: boolean;
      collapsed?: boolean;
      /** Optional code block name shown in the editable title field. */
      title?: string;
      /** Enter inherits the previous line's leading whitespace unless false. */
      autoIndent?: boolean;
      /** The name input may be hidden without removing the stored title. */
      showTitle?: boolean;
      fontSize?: CodeFontSize;
      /** Derived searchable projection of `text`; use the editor helpers to build it. */
      html: string;
    }
  | {
      type: "table";
      id: string;
      rows: string[][];
      /** Style-only controls; all default to a blank, transparent table. */
      headerRow?: boolean;
      headerCol?: boolean;
      scheme?: TableScheme;
      fit?: boolean;
      html: string;
    }
  | { type: "hr"; id: string; html: string }
) & { indent?: number; lineHeight?: number };

export interface Backlink {
  source: string;
  type: string;
  quote: string;
  context: string;
  /** Frontend id of the note containing the wikilink (derived backlinks only). */
  sourceId?: string;
  /** Raw wikilink target in the source note, e.g. `目标笔记#标题`. */
  target?: string;
  /** Zero-based occurrence of `target` inside the source note. */
  occurrence?: number;
}

export interface Note {
  id: string;
  title: string;
  tag: string;
  folder: string;
  updated: string;
  reviewRequired: boolean;
  blocks: Block[];
  backlinks: Backlink[];
  /** Vault-relative path from the backend, used for stem/path link matching. */
  path?: string;
  /** Frontmatter aliases, used for wikilink matching. */
  aliases?: string[];
  /**
   * False while only bootstrap metadata is present. Bodies/revisions load on
   * demand (`vein_read`); undefined/true keeps demo seeds and old mocks loaded.
   */
  contentLoaded?: boolean;
  /** Frontmatter summary, available before the body is loaded. */
  summary?: string;
}

export interface Folder {
  id: string;
  label: string;
  /** Backend folder listing metadata; absent for demo-derived folders. */
  builtIn?: boolean;
  noteCount?: number;
  /** Large-library demo only: 0 initial, 1 second scroll batch, 2 final batch. */
  batch?: number;
}

export type ThemePreference = "system" | "dark" | "light";

export interface NotificationItem {
  id: string;
  group: string;
  kind: string;
  time: string;
  title: string;
  body: string;
  action: string;
  target: string;
  unread: boolean;
  patrolRun?: RuntimePatrolRun | null;
}

const knowledgeWebBlocks: Block[] = [
  {
    type: "lead",
    id: "lead",
    html: "一条笔记的价值，不只在于被写下的那一刻，更在于它以后还能被找到、被信任、被继续连接。",
  },
  { type: "heading", id: "truth", level: 2, text: "先保存事实，再生长结构" },
  {
    type: "p",
    id: "p-truth",
    html: '在知脉里，<code class="inline-code">Markdown</code> 文件是唯一真源。索引、反向链接与图谱，都能从它重新长出来。',
  },
  {
    type: "p",
    id: "p-network",
    html: '当知识彼此连接，它就不再是孤立的摘录。<a class="wikilink" href="#" data-link="索引只是缓存">索引只是缓存</a> 会成为这张网里的另一条线索。',
  },
  { type: "heading", id: "verify", level: 2, text: "可核实的知识" },
  {
    type: "p",
    id: "p-verify",
    html: "不是所有写下来的内容都同样可靠。给关键结论标注核实者、时间与依据，让它们在过期前被重新看见。",
  },
  {
    type: "tasks",
    id: "tasks-today",
    items: [
      { id: "task-1", done: true, html: "把笔记保存为普通的 Markdown 文件" },
      { id: "task-2", done: false, html: "为每条重要结论补上核实依据" },
    ],
  },
  {
    type: "quote",
    id: "quote-principle",
    html: "保存知识，而不是锁住知识。让未来的自己，仍能读懂今天的判断。",
  },
  { type: "heading", id: "ai", level: 2, text: "让 AI 读懂同一份上下文" },
  {
    type: "p",
    id: "p-ai",
    html: 'AI 用同一套工具检索、读取和评审，而不是拥有另一份记忆。每次写入，都回到真实的 <code class="inline-code">Markdown</code> 文件。',
  },
  { type: "heading", id: "links", level: 2, text: "让连接回到原文" },
  {
    type: "p",
    id: "p-links",
    html: '链接不是文末的目录，而是正文里自然长出的<strong>上下文</strong>。写下 <a class="wikilink" href="#" data-link="可信，才值得被检索">可信，才值得被检索</a>，它也成为对方的反向链接。',
  },
  {
    type: "p",
    id: "p-blocks",
    html: "需要整段引用时，用块引用把原句带过来；它保留出处，也提醒你在引用前核对对方的<em>时间与适用范围</em>。",
  },
  { type: "heading", id: "revisit", level: 2, text: "给回看留一条小路" },
  {
    type: "p",
    id: "p-revisit",
    html: "知识库不是归档室，而是一条可以反复走的小路。给重要结论设一个<strong>复核日期</strong>，到期时让它们重新回到眼前。",
  },
  {
    type: "p",
    id: "p-review",
    html: '不必每天重读全部内容。先看需要评审的部分，再决定哪些继续信任、哪些<code class="inline-code">重新核实</code>、哪些仍是草稿。',
  },
  {
    type: "tasks",
    id: "tasks-garden",
    items: [
      { id: "task-3", done: true, html: "把「索引只是缓存」链接回原文" },
      { id: "task-4", done: false, html: "给可能过期的结论安排一次回看" },
      { id: "task-5", done: false, html: "给草稿分组补上标题" },
    ],
  },
  { type: "heading", id: "future", level: 2, text: "写给未来的自己" },
  {
    type: "p",
    id: "p-future",
    html: "好的笔记不只服务今天，也服务半年后的你。写清楚<strong>结论、依据与适用范围</strong>，比堆满引用更重要。",
  },
  {
    type: "p",
    id: "p-closing",
    html: "当事实、连接与核实都能回到原文，这张网才真正属于你。慢一点写，常常回来看看。",
  },
  {
    type: "quote",
    id: "quote-future",
    html: "让每一句写下的判断，都能在需要时被找回、被理解、被重新确认。",
  },
];

export const initialFolders: Folder[] = [
  { id: "principles", label: "原则" },
  { id: "craft", label: "工作方式" },
  { id: "projects", label: "项目" },
  { id: "drafts", label: "草稿" },
];

export const folderLabel = (id: string): string => folderLabelForId(id);

export const initialNotes: Record<string, Note> = {
  "knowledge-web": {
    id: "knowledge-web",
    title: "把知识写进一张网",
    tag: "设计原则",
    folder: "principles",
    updated: "今天 10:24 更新",
    reviewRequired: false,
    backlinks: [
      {
        source: "每周回顾",
        type: "引用",
        quote: "“把本周写下的判断，放回它所属的那张网里。”",
        context: "来自「可核实的知识」",
      },
      {
        source: "设计决策记录",
        type: "块引用",
        quote: "“保存知识，而不是锁住知识。”",
        context: "引用了本文的一条原则",
      },
    ],
    blocks: knowledgeWebBlocks,
  },
  trusted: {
    id: "trusted",
    title: "可信，才值得被检索",
    tag: "设计原则",
    folder: "principles",
    updated: "今天 09:48 更新",
    reviewRequired: false,
    backlinks: [
      {
        source: "把知识写进一张网",
        type: "引用",
        quote: "“给关键结论标注核实者、时间与依据。”",
        context: "来自「可核实的知识」",
      },
    ],
    blocks: [
      { type: "lead", id: "lead", html: "检索解决的是找得到，信任解决的是能不能拿它做判断。" },
      { type: "heading", id: "source", level: 2, text: "先问来源，再问相关性" },
      {
        type: "p",
        id: "trusted-source",
        html: "一条结论即使与问题高度匹配，也不该自动被当作可靠事实。来源、核实者和适用时间，缺一不可。",
      },
      {
        type: "p",
        id: "trusted-default",
        html: "默认搜索只返回可信、未过期且仍活跃的笔记，把把握不足的内容留在评审视图里。",
      },
      { type: "heading", id: "review", level: 2, text: "让不确定性可见" },
      {
        type: "p",
        id: "trusted-review",
        html: "信任不是永久标签。正文一旦变化，旧评审就失效，需要重新评审后再回到默认结果。",
      },
      {
        type: "tasks",
        id: "trusted-tasks",
        items: [
          { id: "trusted-task-1", done: true, html: "为每条重要结论写下来源与核实依据" },
          { id: "trusted-task-2", done: false, html: "给可能过期的结论设置复核日期" },
        ],
      },
      {
        type: "quote",
        id: "trusted-quote",
        html: "与其让 AI 自信地猜，不如让它诚实地说明不确定。",
      },
      { type: "heading", id: "context", level: 2, text: "可信才进入上下文" },
      {
        type: "p",
        id: "trusted-context",
        html: "因为进入上下文的每一条知识都会影响回答，筛选应该发生在检索之前。",
      },
    ],
  },
  "ai-first": {
    id: "ai-first",
    title: "让 AI 先搜索，再回答",
    tag: "工作方式",
    folder: "craft",
    updated: "昨天 18:20 更新",
    reviewRequired: true,
    backlinks: [
      {
        source: "把知识写进一张网",
        type: "引用",
        quote: "“AI 用同一套工具检索、读取和评审。”",
        context: "来自「让 AI 读懂同一份上下文」",
      },
    ],
    blocks: [
      { type: "lead", id: "lead", html: "在回答之前，先去自己的知识库里找一找。" },
      { type: "heading", id: "search", level: 2, text: "先检索，再生成" },
      {
        type: "p",
        id: "ai-search",
        html: 'AI 通过 <code class="inline-code">vein_search</code> 找到相关笔记，再用 <code class="inline-code">vein_read</code> 读取完整上下文，而不是只凭记忆作答。',
      },
      {
        type: "p",
        id: "ai-fallback",
        html: "如果知识库里没有足够依据，就直接说明不知道，并继续追问。",
      },
      { type: "heading", id: "source", level: 2, text: "人和 AI 共用一份真源" },
      {
        type: "p",
        id: "ai-source",
        html: "写入仍然经过 revision 校验与评审；AI 不维护第二份记忆，所有修改都回到 Markdown 文件。",
      },
      {
        type: "tasks",
        id: "ai-tasks",
        items: [
          { id: "ai-task-1", done: true, html: "回答前先检索本地知识库" },
          { id: "ai-task-2", done: false, html: "引用笔记时附上来源" },
        ],
      },
      { type: "quote", id: "ai-quote", html: "先找到依据，再组织语言。" },
    ],
  },
  decisions: {
    id: "decisions",
    title: "设计决策记录",
    tag: "工作方式",
    folder: "craft",
    updated: "12 月 17 日更新",
    reviewRequired: true,
    backlinks: [],
    blocks: [
      {
        type: "lead",
        id: "lead",
        html: "把已经确认的选择写下来，让下一次修改有据可依。",
      },
      { type: "heading", id: "look", level: 2, text: "只用黑白灰的深色界面" },
      {
        type: "p",
        id: "decisions-dark",
        html: "文字、图标和状态都通过明度区分，不引入赤陶橙或其它彩色强调。",
      },
      { type: "heading", id: "scope", level: 2, text: "编辑时只看到正文" },
      {
        type: "p",
        id: "decisions-scope",
        html: "标签、核实、脉络和反向链接都放进阅读态，编辑界面只留下标题、正文与必要操作。",
      },
      {
        type: "tasks",
        id: "decisions-tasks",
        items: [
          { id: "decisions-task-1", done: true, html: "移除选中竖条与源码入口" },
          { id: "decisions-task-2", done: true, html: "把笔记树改成悬停折叠" },
          { id: "decisions-task-3", done: false, html: "补充其余页面" },
        ],
      },
      { type: "quote", id: "decisions-quote", html: "少一点装饰，多一点可读的信息。" },
    ],
  },
  desktop: {
    id: "desktop",
    title: "桌面端改版",
    tag: "项目",
    folder: "projects",
    updated: "12 月 16 日更新",
    reviewRequired: false,
    backlinks: [],
    blocks: [
      {
        type: "lead",
        id: "lead",
        html: "把书写、整理和回看放在同一张安静的工作台上。",
      },
      { type: "heading", id: "goal", level: 2, text: "这一版先解决什么" },
      {
        type: "p",
        id: "desktop-goal",
        html: "先做好编辑页：打开就能写，阅读时再展开必要的上下文。",
      },
      {
        type: "tasks",
        id: "desktop-tasks",
        items: [
          { id: "desktop-task-1", done: true, html: "深色单色主题" },
          { id: "desktop-task-2", done: true, html: "笔记树与多标签页" },
          { id: "desktop-task-3", done: false, html: "图谱与评审页" },
        ],
      },
      { type: "quote", id: "desktop-quote", html: "先让每天都会打开的页面变得顺手。" },
    ],
  },
  release: {
    id: "release",
    title: "发布检查清单",
    tag: "项目",
    folder: "projects",
    updated: "12 月 15 日更新",
    reviewRequired: false,
    backlinks: [],
    blocks: [
      { type: "lead", id: "lead", html: "发布之前，把这几件事逐项确认。" },
      { type: "heading", id: "check", level: 2, text: "检查" },
      {
        type: "tasks",
        id: "release-tasks",
        items: [
          { id: "release-task-1", done: true, html: "核心编辑流程可以走通" },
          { id: "release-task-2", done: true, html: "空标题与还原操作有确认" },
          { id: "release-task-3", done: false, html: "补充其余页面的交互" },
        ],
      },
      {
        type: "p",
        id: "release-note",
        html: "这张清单只记录当前原型范围，不代表桌面安装包的发布检查。",
      },
    ],
  },
};

export const initialTabs = ["knowledge-web", "trusted", "ai-first"];

export const initialNotifications: NotificationItem[] = [
  {
    id: "notice-inspection",
    group: "今天",
    kind: "巡检摘要",
    time: "09:30",
    title: "2 条笔记需要重新评审",
    body: "未发现断链或索引异常。",
    action: "查看评审笔记",
    target: "patrol:review",
    unread: true,
  },
  {
    id: "notice-recheck",
    group: "更早",
    kind: "复核提醒",
    time: "昨天 18:00",
    title: "《设计决策记录》需要重新确认",
    body: "正文已更新，原可信状态已失效。",
    action: "打开笔记",
    target: "note:decisions",
    unread: true,
  },
  {
    id: "notice-schedule",
    group: "更早",
    kind: "后台巡检",
    time: "周一 08:15",
    title: "每日巡检已开启",
    body: "每天 09:30 自动巡检。",
    action: "巡检设置",
    target: "settings:inspect",
    unread: false,
  },
  {
    id: "notice-ai",
    group: "更早",
    kind: "AI 访问",
    time: "上周五",
    title: "AI 访问仍为只读",
    body: "两个 MCP 入口均未开启。",
    action: "访问设置",
    target: "settings:mcp",
    unread: false,
  },
];

export const cloneNoteForDraft = (id: string): Note => ({
  id,
  title: "",
  tag: "草稿",
  folder: "drafts",
  updated: "刚刚更新",
  reviewRequired: false,
  backlinks: [],
  blocks: [{ type: "p", id: `${id}-p1`, html: "" }],
});

export const stripMarkup = (html: string): string => {
  if (typeof DOMParser === "undefined") {
    return html.replace(/<[^>]*>/g, "");
  }
  return new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
};

export const countNoteCharacters = (note: Note): number => {
  let text = note.title;
  for (const block of note.blocks) {
    if (block.type === "heading") text += block.text;
    else if (block.type === "tasks") text += block.items.map((item) => stripMarkup(item.html)).join("");
    else if (block.type === "code") text += block.text;
    else if (block.type === "table") text += block.rows.flat().join("");
    else if (block.type === "hr") text += "";
    else text += stripMarkup(block.html);
  }
  return text.replace(/\s+/g, "").length;
};

export const noteHeadings = (note: Note) =>
  note.blocks.filter((block): block is Extract<Block, { type: "heading" }> =>
    block.type === "heading",
  );

const SAFE_INLINE_COLOR =
  /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d.%\s,/]+\)|hsla?\([\d.%\s,/]+\)|var\(--ink\)|transparent|currentcolor)$/i;
const SAFE_INLINE_TEXT_TAGS: Record<string, string> = {
  STRONG: "strong",
  B: "strong",
  EM: "em",
  I: "em",
  U: "u",
  S: "s",
  STRIKE: "s",
  DEL: "s",
  SUP: "sup",
  SUB: "sub",
};

/**
 * Colour values admitted in saved inline styles. Kept as a small pure helper so
 * sanitising and Markdown round-tripping share exactly one whitelist.
 */
export function safeInlineColorValue(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text || !SAFE_INLINE_COLOR.test(text)) return "";
  if (text.toLowerCase().startsWith("var(") && text.toLowerCase() !== "var(--ink)") return "";
  return text;
}

/** Unitless line-height values only; CSS px/rem/% are intentionally rejected. */
export function safeInlineLineHeightValue(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw || /px$/i.test(raw)) return "";
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0.8 || number > 4) return "";
  return String(number);
}

/**
 * Whether a sanitised child list still carries real inline content. Spaces
 * (including NBSP) and line breaks are content: selecting a space to colour or
 * bold must never make it disappear, and a soft break inside a formatted run
 * must survive a save. Zero-width-only nodes are reduced to empty text nodes
 * by the sanitiser, so they do not count.
 */
function hasInlineContent(fragment: Node): boolean {
  for (const child of Array.from(fragment.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child.nodeValue ?? "").length > 0) return true;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      return true;
    }
  }
  return false;
}

export const sanitizeInlineHtml = (html: string): string => {
  if (typeof DOMParser === "undefined") return html;
  const template = document.createElement("template");
  template.innerHTML = html || "";

  const clean = (node: Node): Node | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode((node.nodeValue ?? "").replace(/\u200b/g, ""));
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === "BR") return document.createElement("br");
    if (tag === "A") {
      // Splitting a rich-text range at a link boundary can clone an empty
      // anchor shell. Its data-link may be an internal id:<ULID>; never turn
      // that into visible link text. Real labelled links remain unchanged.
      const label = (el.textContent || "").trim();
      if (!label) return null;
      const link = document.createElement("a");
      link.className = "wikilink";
      link.setAttribute("href", "#");
      link.setAttribute("contenteditable", "false");
      link.dataset.link = el.getAttribute("data-link") || label;
      link.textContent = label;
      return link;
    }
    if (tag === "CODE") {
      const text = (el.textContent ?? "").replace(/[\u200b\ufeff]/g, "");
      // An empty inline code is a transient editing placeholder, never saved
      // content or a persistent empty capsule.
      if (!text) return null;
      const code = document.createElement("code");
      code.className = "inline-code";
      code.textContent = text;
      return code;
    }
    if (tag === "SPAN" && el.classList.contains(SECRET_FIELD_CLASS)) {
      // Rebuild encrypted fields from validated parts only: the ciphertext
      // attribute never contains HTML, and the label is plain text. Anything
      // else injected inside the field (markup, SVG, handlers) is discarded.
      const label = secretFieldLabelText(el);
      const secret = canonicalizeSecretPayload(el.getAttribute("data-secret") ?? "");
      // An empty label is a valid encrypted field; only a missing/invalid
      // ciphertext reference degrades to plain text.
      if (!secret) return document.createTextNode(label);
      const field = document.createElement("span");
      field.className = SECRET_FIELD_CLASS;
      field.setAttribute("data-secret", secret);
      const mark = document.createElement("span");
      mark.className = SECRET_MARK_CLASS;
      mark.setAttribute("aria-hidden", "true");
      mark.setAttribute("contenteditable", "false");
      const text = document.createElement("span");
      text.className = SECRET_LABEL_CLASS;
      text.textContent = label;
      field.append(mark, text);
      return field;
    }

    const fragment = document.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cleaned = clean(child);
      if (cleaned) fragment.appendChild(cleaned);
    }

    if (tag === "SPAN" && el.classList.contains("rt-seed")) {
      if (!hasInlineContent(fragment)) return null;
      const seedLineHeight = safeInlineLineHeightValue(
        el.getAttribute("data-rt-lh") || el.style.lineHeight,
      );
      if (!seedLineHeight) return fragment;
      const lineHeight = document.createElement("span");
      lineHeight.className = "rt-lh";
      lineHeight.style.lineHeight = seedLineHeight;
      lineHeight.appendChild(fragment);
      return lineHeight;
    }

    const semantic = SAFE_INLINE_TEXT_TAGS[tag];
    if (semantic) {
      if (!hasInlineContent(fragment)) return null;
      const out = document.createElement(semantic);
      out.appendChild(fragment);
      return out;
    }

    if (tag === "DIV" || tag === "P") {
      const wrap = document.createDocumentFragment();
      wrap.appendChild(document.createElement("br"));
      wrap.appendChild(fragment);
      return wrap;
    }

    if (tag === "SPAN") {
      if (!hasInlineContent(fragment)) return null;
      const color = safeInlineColorValue(el.style.color);
      const backgroundColor = safeInlineColorValue(el.style.backgroundColor);
      const lineHeight = safeInlineLineHeightValue(el.style.lineHeight);
      let result: Node = fragment;
      if (color || backgroundColor || lineHeight) {
        const span = document.createElement("span");
        const classes: string[] = [];
        if (lineHeight) {
          classes.push("rt-lh");
          span.style.lineHeight = lineHeight;
        }
        if (el.classList.contains("rt-auto-color")) classes.push("rt-auto-color");
        if (classes.length) span.className = classes.join(" ");
        if (color) span.style.color = color;
        if (backgroundColor) span.style.backgroundColor = backgroundColor;
        span.appendChild(result);
        result = span;
      }

      // Keep legacy execCommand-style spans meaningful without retaining their
      // arbitrary inline style attribute.
      const rawStyle = (el.getAttribute("style") || "").toLowerCase();
      const weight = String(el.style.fontWeight || "").trim().toLowerCase();
      const isBold =
        weight === "bold" ||
        Number(weight) >= 600 ||
        rawStyle.includes("font-weight:bold") ||
        rawStyle.includes("font-weight: bold");
      const isItalic =
        el.style.fontStyle === "italic" ||
        rawStyle.includes("font-style: italic") ||
        rawStyle.includes("font-style:italic");
      const decoration = `${el.style.textDecorationLine || ""} ${el.style.textDecoration || ""} ${rawStyle}`;
      if (isItalic || isBold || /line-through/.test(decoration) || /underline/.test(decoration)) {
        if (isItalic) {
          const wrap = document.createElement("em");
          wrap.appendChild(result);
          result = wrap;
        }
        if (isBold) {
          const wrap = document.createElement("strong");
          wrap.appendChild(result);
          result = wrap;
        }
        if (/line-through/.test(decoration)) {
          const wrap = document.createElement("s");
          wrap.appendChild(result);
          result = wrap;
        }
        if (/underline/.test(decoration)) {
          const wrap = document.createElement("u");
          wrap.appendChild(result);
          result = wrap;
        }
      }
      return result;
    }
    return fragment;
  };

  const output = document.createElement("div");
  for (const child of Array.from(template.content.childNodes)) {
    const cleaned = clean(child);
    if (cleaned) output.appendChild(cleaned);
  }
  return output.innerHTML;
};
