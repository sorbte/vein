import {
  sanitizeInlineHtml,
  stripMarkup,
  type Block,
  type CodeFontSize,
  type CodeLanguage,
  type HeadingLevel,
  type TableScheme,
} from "../data/workspace";
import {
  codeSearchHtml,
  escapeHtml,
  htmlToPlainText,
  normalizeCodeLanguage,
  tableSearchHtml,
} from "./markdown";
import {
  listItemsOf,
  listSourceParts,
  nextListItemId,
  withListItems,
  type ListBlockModel,
  type ListItemModel,
} from "./listModel";
import { t } from "../i18n/core.ts";

/** Every block conversion the toolbar, slash menu and context menu can request. */
export type BlockTransform =
  | "p"
  | "lead"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "quote"
  | "tasks"
  | "callout"
  | "code"
  | "ul"
  | "ol"
  | "table"
  | "hr";

export type InlineTextBlock = Extract<Block, { type: "p" | "lead" | "quote" | "callout" }>;
export type ListBlock = ListBlockModel;
export type CodeBlockModel = Extract<Block, { type: "code" }>;
export type TableBlockModel = Extract<Block, { type: "table" }>;
export type TasksBlockModel = Extract<Block, { type: "tasks" }>;
export type HeadingBlockModel = Extract<Block, { type: "heading" }>;

export interface TableCellPosition {
  row: number;
  col: number;
}

export const CODE_FONT_SIZES: readonly CodeFontSize[] = [12, 13, 14, 15];

export function normalizeCodeFontSize(value: unknown): CodeFontSize {
  const size = Number(value);
  return (CODE_FONT_SIZES as readonly number[]).includes(size) ? (size as CodeFontSize) : 12;
}

export const TABLE_SCHEME_OPTIONS: readonly { id: TableScheme; label: string }[] = [
  { id: "none", label: "无颜色" },
  { id: "gray", label: "经典灰" },
  { id: "blue", label: "清透蓝" },
  { id: "mint", label: "淡雅绿" },
];

export function normalizeTableScheme(value: unknown): TableScheme {
  return value === "gray" || value === "blue" || value === "mint" ? value : "none";
}

export function emptyTableRows(rows: number, cols: number): string[][] {
  return Array.from({ length: Math.max(1, rows) }, () => Array.from({ length: Math.max(1, cols) }, () => ""));
}

let blockSequence = 0;

export function nextBlockId(prefix = "b"): string {
  blockSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${blockSequence}`;
}

export function cloneBlocks(blocks: Block[]): Block[] {
  return JSON.parse(JSON.stringify(blocks)) as Block[];
}

export function isInlineTextBlock(block: Block | null | undefined): block is InlineTextBlock {
  return Boolean(block && (block.type === "p" || block.type === "lead" || block.type === "quote" || block.type === "callout"));
}

/** Blocks whose content is inline HTML and can absorb another text block. */
export function isMergeableTextBlock(block: Block | null | undefined): block is InlineTextBlock | ListBlock {
  return isInlineTextBlock(block) || block?.type === "list";
}

export function isStructuralBlock(block: Block | null | undefined): boolean {
  return block?.type === "table" || block?.type === "hr";
}

export function codeBlockModel(
  id: string,
  text: string,
  options: {
    language?: CodeLanguage | string;
    wrap?: boolean;
    lineNumbers?: boolean;
    collapsed?: boolean;
    title?: string;
    autoIndent?: boolean;
    showTitle?: boolean;
    fontSize?: CodeFontSize | number;
  } = {},
): CodeBlockModel {
 const value = String(text ?? "");
  return {
    type: "code",
    id,
    text: value,
    language: normalizeCodeLanguage(options.language),
    wrap: options.wrap === true,
    lineNumbers: options.lineNumbers !== false,
    collapsed: options.collapsed === true,
    title: String(options.title ?? "").slice(0, 80),
    autoIndent: options.autoIndent !== false,
    showTitle: options.showTitle !== false,
    fontSize: normalizeCodeFontSize(options.fontSize),
    html: codeSearchHtml(value),
  };
}

export function tableBlockModel(
  id: string,
  rows: string[][],
  options: { headerRow?: boolean; headerCol?: boolean; scheme?: string; fit?: boolean } = {},
): TableBlockModel {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const padded = (rows.length ? rows : emptyTableRows(2, 3)).map((row) =>
    Array.from({ length: columns }, (_unused, index) => String(row[index] ?? "")),
  );
  return {
    type: "table",
    id,
    rows: padded,
    headerRow: options.headerRow !== false,
    headerCol: options.headerCol === true,
    scheme: normalizeTableScheme(options.scheme),
    fit: options.fit === true,
    html: tableSearchHtml(padded),
  };
}

export function createBlock(target: BlockTransform, id = nextBlockId(target === "ul" || target === "ol" ? "li" : "block")): Block {
  switch (target) {
    case "p":
    case "lead":
    case "quote":
    case "callout":
      return { type: target, id, html: "" };
    case "heading-1":
    case "heading-2":
    case "heading-3":
      return { type: "heading", id, level: Number(target.slice(-1)) as HeadingLevel, text: "" };
    case "tasks":
      return { type: "tasks", id, items: [{ id: `${id}-item-1`, done: false, html: "" }] };
    case "ul":
    case "ol": {
      const items: ListItemModel[] = [{ id: nextListItemId("li"), html: "" }];
      return { type: "list", id, ordered: target === "ol", items, html: "" } as ListBlockModel;
    }
    case "code":
      return codeBlockModel(id, "", { language: "text" });
    case "table":
      return tableBlockModel(id, emptyTableRows(2, 3));
    case "hr":
      return { type: "hr", id, html: "" };
    default:
      return { type: "p", id, html: "" };
  }
}

export function targetFromHeadingLevel(level: HeadingLevel): BlockTransform {
  return `heading-${level}` as BlockTransform;
}

export function headingLevelFromTarget(target: BlockTransform): HeadingLevel | null {
  if (target === "heading-1") return 1;
  if (target === "heading-2") return 2;
  if (target === "heading-3") return 3;
  return null;
}

/** Same-type selections from toolbar buttons toggle back to a normal paragraph. */
export function effectiveTarget(block: Block, target: BlockTransform, toggle: boolean): BlockTransform {
  if (!toggle) return target;
  if (block.type === "quote" && target === "quote") return "p";
  if (block.type === "tasks" && target === "tasks") return "p";
  if (block.type === "callout" && target === "callout") return "p";
  if (block.type === "list" && ((target === "ul" && !block.ordered) || (target === "ol" && block.ordered))) return "p";
  if (block.type === "heading" && levelOfDisplayTarget(target) === block.level) return "p";
  return target;
}

export function levelOfDisplayTarget(target: BlockTransform): HeadingLevel | null {
  return headingLevelFromTarget(target);
}

/** Raw inline HTML carried by a block when it is converted into a text-like block. */
export function inlineHtmlFor(block: Block): string {
  switch (block.type) {
    case "heading":
      return escapeHtml(block.text);
    case "tasks":
      return block.items.map((item) => item.html || "").join("<br>");
    case "code":
      return escapeHtml(block.text).replaceAll("\n", "<br>");
    case "table":
      return block.rows.map((row) => row.map((cell) => escapeHtml(cell)).join(" ")).join("<br>");
    case "hr":
      return "";
    case "list":
      return listItemsOf(block)
        .map((item) => item.html || "")
        .join("<br>");
    default:
      return block.html || "";
  }
}

export function plainTextFor(block: Block): string {
  switch (block.type) {
    case "heading":
      return block.text;
    case "tasks":
      return block.items.map((item) => htmlToPlainText(item.html)).join("\n");
    case "code":
      return block.text;
    case "table":
      return block.rows.map((row) => row.join(" ")).join("\n");
    case "hr":
      return "";
    case "list":
      return listItemsOf(block)
        .map((item) => htmlToPlainText(item.html, true))
        .join("\n");
    default:
      return htmlToPlainText(block.html, true);
  }
}

/**
 * Convert one block into another type while keeping its id, so undo, focus and
 * the rendered position stay stable. `toggle` mirrors the toolbar buttons
 * (selecting the current type again returns to a paragraph).
 */
export function convertBlock(block: Block, rawTarget: BlockTransform, toggle = false): Block {
  const target = effectiveTarget(block, rawTarget, toggle);
  if (block.type === target) return block;
  if (target === "p" || target === "lead" || target === "quote" || target === "callout") {
    if ((target === "p" || target === "lead") && (block.type === "p" || block.type === "lead")) {
      return { ...block, type: target };
    }
    return { type: target, id: block.id, html: normalizeInline(inlineHtmlFor(block)) };
  }
  const headingLevel = headingLevelFromTarget(target);
  if (headingLevel !== null) {
    if (block.type === "heading") return { ...block, level: headingLevel };
    return {
      type: "heading",
      id: block.id,
      level: headingLevel,
      text: plainTextFor(block).replace(/\s*\n\s*/g, " ").trim(),
    };
  }
  if (target === "tasks") {
    if (block.type === "tasks") return block;
    let sources: string[];
    if (block.type === "list") {
      sources = listItemsOf(block).map((item) => item.html || "");
    } else if (block.type === "code") {
      sources = block.text.split("\n");
      while (sources.length > 1 && sources[sources.length - 1] === "") sources.pop();
    } else if (block.type === "table") {
      sources = block.rows.map((row) => row.map((cell) => escapeHtml(cell)).join(" · "));
    } else {
      sources = [inlineHtmlFor(block)];
    }
    return {
      type: "tasks",
      id: block.id,
      items: sources.map((html, index) => ({
        id: `${block.id}-item-${index + 1}-${blockSequence}`,
        done: false,
        html: normalizeInline(html),
      })),
    };
  }
  if (target === "ul" || target === "ol") {
    const ordered = target === "ol";
    if (block.type === "list") {
      return withListItems(block as ListBlockModel, listItemsOf(block).map((item) => ({ ...item })), { ordered });
    }
    let items: ListItemModel[];
    if (block.type === "tasks") {
      const taskItems = block.items.length ? block.items : [{ id: "", done: false, html: "" }];
      items = taskItems.map((item) => ({ id: nextListItemId("li"), html: normalizeInline(item.html || "") }));
    } else {
      items = listSourceParts(inlineHtmlFor(block)).map((html) => ({
        id: nextListItemId("li"),
        html: normalizeInline(html),
      }));
      if (!items.length) items = [{ id: nextListItemId("li"), html: "" }];
    }
    return {
      type: "list",
      id: block.id,
      ordered,
      items,
      html: items.map((item) => item.html || "").join("<br>"),
    } as ListBlockModel;
  }
  if (target === "code") {
    if (block.type === "code") return block;
    const text = plainTextFor(block);
    return codeBlockModel(block.id, text, { language: "text" });
  }
  if (target === "table") {
    if (block.type === "table") return block;
    return tableBlockModel(block.id, emptyTableRows(2, 3));
  }
  if (target === "hr") return { type: "hr", id: block.id, html: "" };
  return block;
}

function normalizeInline(html: string): string {
  if (!html) return "";
  return sanitizeInlineHtml(html);
}

export interface EditorBlockMeta {
  label: string;
  handleLabel: string;
  icon: string;
}

export function blockMeta(block: Block | null | undefined): EditorBlockMeta {
  if (!block) return { label: t("正文"), handleLabel: t("段落"), icon: "ic-tabler-pilcrow-outline" };
  switch (block.type) {
    case "lead":
      return { label: t("正文"), handleLabel: t("导语"), icon: "ic-tabler-pilcrow-outline" };
    case "p":
      return { label: t("正文"), handleLabel: t("段落"), icon: "ic-tabler-pilcrow-outline" };
    case "heading":
      return {
        label: t("H{level} 标题", { level: block.level }),
        handleLabel: t("H{level} 标题", { level: block.level }),
        icon: "ic-tabler-heading-outline",
      };
    case "quote":
      return { label: t("引用"), handleLabel: t("引用"), icon: "ic-tabler-blockquote-outline" };
    case "tasks":
      return { label: t("待办列表"), handleLabel: t("待办列表"), icon: "ic-tabler-list-check-outline" };
    case "list":
      return block.ordered
        ? { label: t("有序列表"), handleLabel: t("有序列表"), icon: "ic-tabler-list-numbers-outline" }
        : { label: t("无序列表"), handleLabel: t("无序列表"), icon: "ic-tabler-list-outline" };
    case "code":
      return { label: t("代码块"), handleLabel: t("代码块"), icon: "ic-tabler-code-outline" };
    case "table":
      return { label: t("表格"), handleLabel: t("表格"), icon: "ic-tabler-table-outline" };
    case "callout":
      return { label: t("提示块"), handleLabel: t("提示块"), icon: "ic-tabler-info-circle-outline" };
    case "hr":
      return { label: t("分割线"), handleLabel: t("分割线"), icon: "ic-tabler-separator-outline" };
    default:
      return { label: t("正文"), handleLabel: t("段落"), icon: "ic-tabler-pilcrow-outline" };
  }
}

export interface TransformMenuItem {
  target: BlockTransform;
  label: string;
  icon: string;
}

export const CONVERT_MENU_ITEMS: readonly TransformMenuItem[] = [
  { target: "heading-1", label: "标题 1", icon: "ic-tabler-heading-outline" },
  { target: "heading-2", label: "标题 2", icon: "ic-tabler-heading-outline" },
  { target: "heading-3", label: "标题 3", icon: "ic-tabler-heading-outline" },
  { target: "p", label: "正文", icon: "ic-tabler-pilcrow-outline" },
  { target: "quote", label: "引用", icon: "ic-tabler-blockquote-outline" },
  { target: "code", label: "代码块", icon: "ic-tabler-code-outline" },
  { target: "tasks", label: "待办列表", icon: "ic-tabler-list-check-outline" },
  { target: "ul", label: "无序列表", icon: "ic-tabler-list-outline" },
  { target: "ol", label: "有序列表", icon: "ic-tabler-list-numbers-outline" },
  { target: "callout", label: "提示块", icon: "ic-tabler-info-circle-outline" },
  { target: "table", label: "表格", icon: "ic-tabler-table-outline" },
  { target: "hr", label: "分割线", icon: "ic-tabler-separator-outline" },
];

export const ADD_MENU_ITEMS: readonly TransformMenuItem[] = [
  { target: "p", label: "正文", icon: "ic-tabler-pilcrow-outline" },
  { target: "heading-1", label: "标题 1", icon: "ic-tabler-heading-outline" },
  { target: "heading-2", label: "标题 2", icon: "ic-tabler-heading-outline" },
  { target: "heading-3", label: "标题 3", icon: "ic-tabler-heading-outline" },
  { target: "quote", label: "引用", icon: "ic-tabler-blockquote-outline" },
  { target: "code", label: "代码块", icon: "ic-tabler-code-outline" },
  { target: "tasks", label: "待办列表", icon: "ic-tabler-list-check-outline" },
  { target: "ul", label: "无序列表", icon: "ic-tabler-list-outline" },
  { target: "ol", label: "有序列表", icon: "ic-tabler-list-numbers-outline" },
  { target: "callout", label: "提示块", icon: "ic-tabler-info-circle-outline" },
  { target: "hr", label: "分割线", icon: "ic-tabler-separator-outline" },
  { target: "table", label: "表格", icon: "ic-tabler-table-outline" },
];

export function blockMatchesTarget(block: Block, target: BlockTransform): boolean {
  switch (target) {
    case "p":
    case "lead":
      return block.type === "p" || block.type === "lead";
    case "ul":
      return block.type === "list" && !block.ordered;
    case "ol":
      return block.type === "list" && block.ordered;
    case "heading-1":
    case "heading-2":
    case "heading-3":
      return block.type === "heading" && block.level === Number(target.slice(-1));
    default:
      return block.type === target;
  }
}

export type TableOperation =
  | "row-above"
  | "row-below"
  | "col-left"
  | "col-right"
  | "delete-row"
  | "delete-col";

/** Pure table edit used by cell keyboard shortcuts and the table context menu. */
export function applyTableOperation(block: TableBlockModel, operation: TableOperation, cell: TableCellPosition): TableBlockModel | null {
  const rows = block.rows.map((row) => [...row]);
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const row = Math.min(Math.max(0, cell.row), rows.length - 1);
  const col = Math.min(Math.max(0, cell.col), columns - 1);
  switch (operation) {
    case "row-above": {
      if (row === 0) {
        rows.unshift(Array.from({ length: columns }, () => ""));
      } else {
        rows.splice(row, 0, Array.from({ length: columns }, () => ""));
      }
      break;
    }
    case "row-below": {
      rows.splice(row + 1, 0, Array.from({ length: columns }, () => ""));
      break;
    }
    case "col-left":
    case "col-right": {
      const at = operation === "col-left" ? col : col + 1;
      rows.forEach((line) => {
        line.splice(at, 0, "");
      });
      break;
    }
    case "delete-row": {
      if (rows.length <= 1) return block;
      rows.splice(row, 1);
      break;
    }
    case "delete-col": {
      if (columns <= 1) return block;
      rows.forEach((line) => line.splice(col, 1));
      break;
    }
    default:
      break;
  }
  return tableBlockModel(block.id, rows, block);
}

/** Removes zero-width anchors and trailing empty lines from code editor text. */
export function normalizeCodeText(text: string): string {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u200b/g, "")
    .replace(/\n+$/g, "");
}

export function extractPlainText(html: string): string {
  return stripMarkup(html).replace(/\u00a0/g, " ");
}
