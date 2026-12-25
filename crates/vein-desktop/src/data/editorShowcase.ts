import type { Note } from "./workspace";
import { verifiedRecord, type DocumentMetadata, type VerificationRecord } from "../types/documents";
import { codeSearchHtml, tableSearchHtml } from "../editor/markdown";

const codeText = [
  "type Block = { id: string; html: string };",
  "const blocks: Block[] = [",
  '  { id: "p-1", html: "<strong>编辑与预览共享同一份模型</strong>" },',
  "];",
  "if (a < b && c > d) console.log(`保留 < 与 & 字符`);",
].join("\n");

const tableRows = [
  ["特性", "编辑态", "阅读态"],
  ["行内粗体与斜体", "正常显示", "正常显示"],
  ["代码与链接", "不丢标记", "不丢标记"],
  ["特殊字符 < & \"", "原样显示", "原样显示"],
];

const showcaseNote: Note = {
  id: "showcase",
  title: "全功能展示 · 编辑与阅读对照",
  tag: "编辑器",
  folder: "showcase",
  updated: "今天 13:00 更新",
  reviewRequired: false,
  backlinks: [],
  blocks: [
    {
      type: "lead",
      id: "sc-lead",
      html: "这一页把编辑器的全部块类型和行内标记放在一起，用来逐项对照编辑态与阅读态。",
    },
    { type: "heading", id: "sc-h1", level: 1, text: "一级标题 · 编辑器全功能对照" },
    {
      type: "p",
      id: "sc-inline",
      html: '普通段落包含 <strong>粗体</strong>、<em>斜体</em>、<s>删除线</s>、<code class="inline-code">行内代码</code>、 <a class="wikilink" href="#" contenteditable="false" data-link="可信，才值得被检索">可信，才值得被检索</a> 与普通文本。',
    },
    {
      type: "p",
      id: "sc-softlines",
      html: '第一行：同一段里的软换行。<br>第二行：带 <strong>加粗</strong> 与 <code class="inline-code">inline()</code>。<br>第三行：结尾保留标点！',
    },
    { type: "heading", id: "sc-h2", level: 2, text: "二级标题 · 引用、提示与清单" },
    {
      type: "quote",
      id: "sc-quote",
      html: "<strong>引用的重点：</strong>好的记录不会在写下的那一刻结束，而会在再次被找到时继续生长。",
    },
    {
      type: "callout",
      id: "sc-callout",
      html: "<strong>提示块</strong>：用于承载需要特别留意的说明、边界或下一步。",
    },
    {
      type: "tasks",
      id: "sc-tasks",
      items: [
        { id: "sc-task-1", done: true, html: "已完成的待办项，包含 <strong>粗体强调</strong>。" },
        { id: "sc-task-2", done: false, html: "未完成的待办项，包含 <code class=\"inline-code\">inline_code</code> 与普通文字。" },
        { id: "sc-task-3", done: false, html: "第三条待办：检查软换行与空块占位。" },
      ],
    },
    { type: "list", id: "sc-ul-1", ordered: false, html: "无序列表第一项：保留 <strong>行内标记</strong>。" },
    { type: "list", id: "sc-ul-2", ordered: false, html: "无序列表第二项：普通文字与标点。" },
    { type: "list", id: "sc-ol-1", ordered: true, html: "有序列表第一项：先写清楚问题。" },
    { type: "list", id: "sc-ol-2", ordered: true, html: "有序列表第二项：再记录依据与适用范围。" },
    { type: "heading", id: "sc-h3", level: 3, text: "三级标题 · 代码、表格与分割线" },
    {
      type: "code",
      id: "sc-code",
      language: "typescript",
      text: codeText,
      wrap: true,
      lineNumbers: true,
      collapsed: false,
      html: codeSearchHtml(codeText),
    },
    {
      type: "code",
      id: "sc-code-collapsed",
      language: "rust",
      text: "fn main() {\n    println!(\"折叠态同样应保持一致\");\n}",
      wrap: false,
      lineNumbers: false,
      collapsed: true,
      html: "fn main() { println!(\"折叠态同样应保持一致\"); }",
    },
    {
      type: "table",
      id: "sc-table",
      rows: tableRows,
      html: tableSearchHtml(tableRows),
    },
    { type: "hr", id: "sc-hr", html: "" },
    { type: "p", id: "sc-empty", html: "" },
    {
      type: "p",
      id: "sc-closing",
      html: "末段：用于观察编辑与阅读切换后的末尾内容、字数与滚动高度。",
    },
  ],
};

export const showcaseNotes: Record<string, Note> = { showcase: showcaseNote };

export const showcaseMetadata: Record<string, DocumentMetadata> = {
  showcase: {
    summary: "专用全功能样例：所有块类型、行内格式、代码、表格、任务与空块，对照编辑态和阅读态。",
    kind: "knowledge",
    status: "active",
    tags: ["编辑器", "全功能对照"],
    appliesTo: ["编辑器回归"],
    sources: ["design/vein-editor/editor.html"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
};

export const showcaseVerifications: Record<string, VerificationRecord> = {
  showcase: verifiedRecord("用于编辑态与阅读态逐项对照的固定样例，不代表真实资料或事实。", "2027-03-18", "2026-12-23 13:00"),
};
