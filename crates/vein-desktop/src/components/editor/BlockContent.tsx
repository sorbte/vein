import type {
  ClipboardEvent as ReactClipboardEvent,
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  UIEvent as ReactUIEvent,
} from "react";
import { CheckIcon, Icon } from "../Icon";
import { Editable } from "../Editable";
import { sanitizeInlineHtml, type Block } from "../../data/workspace";
import {
  emptyTableRows,
  normalizeCodeFontSize,
  normalizeTableScheme,
} from "../../editor/blocks";
import { listItemsOf } from "../../editor/listModel";
import {
  EMPTY_BLOCK_PLACEHOLDER,
  codeGutterLines,
  codeHighlightHtml,
  codeLanguageLabel,
  escapeHtml,
  normalizeCodeLanguage,
} from "../../editor/markdown";
import { getRichText } from "../../editor/rich-text";
import { useI18n } from "../../i18n";

type RichListMarker = { depth: number; label: string; width: number };

export interface BlockHandlers {
  onActivateBlock: (blockId: string, itemId?: string) => void;
  onInlineInput: (blockId: string, html: string, text: string) => void;
  onListInput: (blockId: string, itemId: string, html: string) => void;
  onTaskInput: (blockId: string, itemId: string, html: string) => void;
  onToggleTask: (blockId: string, itemId: string) => void;
  onInlineKeyDown: (event: ReactKeyboardEvent<HTMLElement>, blockId: string, itemId?: string) => void;
  onInlinePaste: (event: ReactClipboardEvent<HTMLElement>, blockId: string, itemId?: string) => void;
  onCodeInput: (blockId: string, text: string) => void;
  onCodeTitleInput: (blockId: string, title: string) => void;
  onCodeKeyDown: (event: ReactKeyboardEvent<HTMLElement>, blockId: string) => void;
  onCodePaste: (event: ReactClipboardEvent<HTMLElement>, blockId: string) => void;
  onCodeScroll: (event: ReactUIEvent<HTMLElement>, blockId: string) => void;
  onCodeCollapse: (blockId: string) => void;
  onCodeLanguage: (blockId: string, trigger: HTMLElement) => void;
  onCodeCopy: (blockId: string) => void;
  onCodeMore: (blockId: string, trigger: HTMLElement) => void;
  onCellInput: (blockId: string, row: number, col: number, text: string) => void;
  onCellFocus: (blockId: string, row: number, col: number) => void;
  onCellKeyDown: (event: ReactKeyboardEvent<HTMLElement>, blockId: string, row: number, col: number) => void;
  onTableFit: (blockId: string) => void;
  onTableQuickInsert: (blockId: string, operation: "row-below" | "col-right") => void;
  onTableMore: (blockId: string, trigger: HTMLElement) => void;
}

interface BlockContentProps {
  block: Block;
  editable: boolean;
  epoch: number;
  /** Starting number for an ordered list, resolved from neighbouring blocks. */
  orderedStart?: number;
  /** Resolved markers for this list block across the contiguous list run. */
  listMarkers?: RichListMarker[];
  handlers: BlockHandlers;
}

/** Renders one model block as its design-system DOM. Kept uncontrolled per field. */
export function BlockContent({ block, editable, epoch, orderedStart, listMarkers, handlers }: BlockContentProps) {
  const { t } = useI18n();
  switch (block.type) {
    case "lead":
    case "p":
    case "quote":
    case "callout": {
      const editableElement = (
        <Editable
          key={`${block.id}-${epoch}`}
          as={block.type === "quote" ? "blockquote" : block.type === "callout" ? "div" : "p"}
          className={
            block.type === "lead"
              ? "doc-lede"
              : block.type === "quote"
                ? "block-quote"
                : block.type === "callout"
                  ? "block-callout"
                  : "block-p"
          }
          initialHtml={block.html || "<br>"}
          editable={editable}
          placeholder={block.type === "quote" ? undefined : t(EMPTY_BLOCK_PLACEHOLDER)}
          sanitize={sanitizeInlineHtml}
          blockId={block.id}
          onFocus={() => handlers.onActivateBlock(block.id)}
          onInput={(html, text) => handlers.onInlineInput(block.id, html, text)}
          onKeyDown={(event) => handlers.onInlineKeyDown(event, block.id)}
          onPaste={(event) => handlers.onInlinePaste(event, block.id)}
        />
      );
      if (block.type === "quote") {
        return (
          <figure className="pullquote" data-id={block.id}>
            {editableElement}
          </figure>
        );
      }
      if (block.type === "callout") {
        return (
          <div className="callout-box">
            <span className="callout-mark" aria-hidden="true">
              <Icon name="ic-tabler-info-circle-outline" />
            </span>
            {editableElement}
          </div>
        );
      }
      return editableElement;
    }
    case "heading": {
      const Tag = `h${block.level}` as "h1" | "h2" | "h3";
      return (
        <div className="heading-row" data-id={block.id}>
          <Editable
            key={`${block.id}-${epoch}`}
            as={Tag}
            className={`block-heading block-h${block.level}`}
            initialHtml={escapeHtml(block.text)}
            editable={editable}
            blockId={block.id}
            ariaLabel={t("H{level} 标题", { level: block.level })}
            onFocus={() => handlers.onActivateBlock(block.id)}
            onInput={(_, text) => handlers.onInlineInput(block.id, text, text)}
            onKeyDown={(event) => handlers.onInlineKeyDown(event, block.id)}
            onPaste={(event) => handlers.onInlinePaste(event, block.id)}
          />
        </div>
      );
    }
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      const items = listItemsOf(block);
      const start = block.ordered && orderedStart && orderedStart !== 1 ? orderedStart : undefined;
      const rich = getRichText();
      const markers =
        listMarkers ??
        ((rich.listMarkers?.({ ...block, items, start: block.ordered ? orderedStart ?? 1 : undefined }) as RichListMarker[] | undefined) ?? []);
      return (
        <Tag
          className={`block-list rt-list${block.ordered ? " is-ordered" : ""}`}
          data-id={block.id}
          data-rt-list-style={rich.normalizeListStyle?.(block) ?? "classic"}
          start={start}
        >
          {items.map((item, index) => {
            const marker = markers[index];
            const depth = Math.max(0, Math.min(3, Number(marker?.depth ?? item.depth) || 0));
            const itemStyle = {
              "--rt-depth": String(depth),
              "--rt-marker-width": `${(Number(marker?.width) || 1.5).toFixed(2)}em`,
            } as CSSProperties;
            return (
              <Editable
                key={`${item.id}-${epoch}`}
                as="li"
                className="block-list-item"
                initialHtml={item.html || "<br>"}
                editable={editable}
                blockId={block.id}
                sanitize={sanitizeInlineHtml}
                extraAttributes={{
                  "data-list-id": item.id,
                  "data-rt-depth": String(depth),
                  "data-rt-marker": marker?.label ?? "",
                }}
                style={itemStyle}
                onFocus={() => handlers.onActivateBlock(block.id, item.id)}
                onInput={(html) => handlers.onListInput(block.id, item.id, html)}
                onKeyDown={(event) => handlers.onInlineKeyDown(event, block.id, item.id)}
                onPaste={(event) => handlers.onInlinePaste(event, block.id, item.id)}
              />
            );
          })}
        </Tag>
      );
    }
    case "tasks":
      return (
        <ul className="task-list" data-id={block.id} data-block-id={block.id}>
          {block.items.map((item) => (
            <li className={`task${item.done ? " is-done" : ""}`} data-task-id={item.id} key={item.id}>
              <button
                className="task-box"
                type="button"
                role="checkbox"
                aria-checked={item.done}
                aria-label={t("{action}：{title}", {
                  action: item.done ? t("标记为未完成") : t("标记为已完成"),
                  title: emptyFallback(htmlToPlain(item.html), t("待办事项")),
                })}
                disabled={!editable}
                onClick={() => handlers.onToggleTask(block.id, item.id)}
              >
                <CheckIcon />
              </button>
              <Editable
                key={`${item.id}-${epoch}`}
                as="span"
                className="task-text"
                initialHtml={item.html || "<br>"}
                editable={editable}
                blockId={item.id}
                sanitize={sanitizeInlineHtml}
                onFocus={() => handlers.onActivateBlock(block.id, item.id)}
                onInput={(html) => handlers.onTaskInput(block.id, item.id, html)}
                onKeyDown={(event) => handlers.onInlineKeyDown(event, block.id, item.id)}
                onPaste={(event) => handlers.onInlinePaste(event, block.id, item.id)}
              />
            </li>
          ))}
        </ul>
      );
    case "code": {
      const language = normalizeCodeLanguage(block.language);
      const collapsed = block.collapsed === true;
      const fontSize = normalizeCodeFontSize(block.fontSize);
      const classes = [
        "block-code",
        block.wrap === true ? "" : "is-wrap-off",
        block.lineNumbers === false ? "is-line-numbers-off" : "",
        collapsed ? "is-collapsed" : "",
        block.autoIndent === false ? "is-auto-indent-off" : "",
        block.showTitle === false ? "is-title-off" : "",
        fontSize === 12 ? "" : `is-code-size-${fontSize}`,
      ]
        .filter(Boolean)
        .join(" ");
      return (
        <div className={classes} data-id={block.id} data-language={language}>
          <div className="block-code-head" data-size="small">
            <button
              className="block-code-icon-btn block-code-collapse"
              type="button"
              aria-expanded={!collapsed}
              aria-label={collapsed ? t("展开代码块") : t("折叠代码块")}
              title={collapsed ? t("展开代码块") : t("折叠代码块")}
              onClick={() => handlers.onCodeCollapse(block.id)}
            >
              <Icon name="ic-tabler-chevron-down-outline" />
            </button>
            <input
              className="block-code-title-input"
              type="text"
              data-code-title={block.id}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("请输入代码块名称")}
              aria-label={t("代码块名称")}
              value={block.title ?? ""}
              readOnly={!editable}
              tabIndex={editable ? 0 : -1}
              onFocus={() => handlers.onActivateBlock(block.id)}
              onChange={(event) => handlers.onCodeTitleInput(block.id, event.target.value)}
            />
            <button
              className="block-code-lang"
              type="button"
              aria-haspopup="menu"
              aria-expanded={false}
              aria-controls="codeOptionsMenu"
              aria-label={t("代码语言：{language}", { language: codeLanguageLabel(language) })}
              title={t("切换代码语言")}
              data-code-lang={block.id}
              onClick={(event) => handlers.onCodeLanguage(block.id, event.currentTarget)}
            >
              <Icon name="ic-tabler-code-outline" />
              <span className="block-code-lang-label">{codeLanguageLabel(language)}</span>
              <Icon name="ic-tabler-chevron-down-outline" className="icon block-code-caret" />
            </button>
            <button
              className="block-code-icon-btn"
              type="button"
              aria-label={t("复制代码")}
              title={t("复制代码")}
              data-code-copy={block.id}
              onClick={() => handlers.onCodeCopy(block.id)}
            >
              <Icon name="ic-tabler-copy-outline" />
            </button>
            <button
              className="block-code-icon-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={false}
              aria-controls="codeOptionsMenu"
              aria-label={t("更多代码块选项")}
              title={t("更多代码块选项")}
              data-code-more={block.id}
              onClick={(event) => handlers.onCodeMore(block.id, event.currentTarget)}
            >
              <Icon name="ic-tabler-dots-outline" />
            </button>
          </div>
          <div className="block-code-body" hidden={collapsed}>
            <div className="block-code-gutter" aria-hidden="true">
              {codeGutterLines(block.text).map((line) => (
                <span className="block-code-line" key={line}>
                  {line}
                </span>
              ))}
            </div>
            <div className="block-code-stage">
              <pre
                className="block-code-highlight"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: codeHighlightHtml(block.text, language) }}
              />
              <Editable
                key={`${block.id}-${epoch}`}
                as="code"
                className="block-code-input"
                initialHtml={escapeHtml(block.text || "")}
                editable={editable}
                blockId={block.id}
                spellCheck={false}
                ariaLabel={t("代码内容")}
                extraAttributes={{ "data-language": language }}
                onFocus={() => handlers.onActivateBlock(block.id)}
                onInput={(_, text) => handlers.onCodeInput(block.id, text)}
                onKeyDown={(event) => handlers.onCodeKeyDown(event, block.id)}
                onPaste={(event) => handlers.onCodePaste(event, block.id)}
                onScroll={(event) => handlers.onCodeScroll(event, block.id)}
              />
            </div>
          </div>
        </div>
      );
    }
    case "table": {
      const rows = block.rows.length ? block.rows : emptyTableRows(2, 3);
      const headerRow = block.headerRow !== false;
      const headerCol = block.headerCol === true;
      const scheme = normalizeTableScheme(block.scheme);
      const fit = block.fit === true;
      const cellTag = (row: number, col: number): "th" | "td" =>
        (row === 0 && headerRow) || (col === 0 && headerCol) ? "th" : "td";
      const tableClasses = [
        "doc-table",
        `is-scheme-${scheme}`,
        headerRow ? "" : "has-no-head-row",
        headerCol ? "has-head-col" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return (
        <>
          <div
            className="table-tools"
            data-size="small"
            role="toolbar"
            aria-label={t("表格工具")}
            onMouseDown={(event) => event.preventDefault()}
          >
            <button
              className="table-tool-btn"
              type="button"
              data-table-tool="fit"
              aria-pressed={fit}
              aria-label={t("自适应宽度")}
              title={t("按内容自适应表格宽度")}
              onClick={() => handlers.onTableFit(block.id)}
            >
              <Icon name="ic-tabler-adjustments-horizontal-outline" />
              <span>{t("自适应宽度")}</span>
            </button>
            <button
              className="table-tool-btn"
              type="button"
              data-table-tool="row-below"
              aria-label={t("在下方插入行")}
              title={t("在下方插入行")}
              onClick={() => handlers.onTableQuickInsert(block.id, "row-below")}
            >
              <Icon name="ic-tabler-row-insert-bottom-outline" />
            </button>
            <button
              className="table-tool-btn"
              type="button"
              data-table-tool="col-right"
              aria-label={t("在右侧插入列")}
              title={t("在右侧插入列")}
              onClick={() => handlers.onTableQuickInsert(block.id, "col-right")}
            >
              <Icon name="ic-tabler-column-insert-right-outline" />
            </button>
            <span className="table-tools-sep" aria-hidden="true" />
            <button
              className="table-tool-btn"
              type="button"
              data-table-more={block.id}
              aria-haspopup="menu"
              aria-expanded={false}
              aria-controls="tableOptionsMenu"
              aria-label={t("表格设置")}
              title={t("表格设置")}
              onClick={(event) => handlers.onTableMore(block.id, event.currentTarget)}
            >
              <Icon name="ic-tabler-dots-outline" />
            </button>
          </div>
          <div className={`table-scroll${fit ? " is-fit" : ""}`} data-id={block.id}>
            <table className={tableClasses} aria-label={t("可编辑表格")}>
              <thead>
                <tr>
                  {rows[0].map((cell, col) => {
                    const Tag = cellTag(0, col);
                    return (
                      <Editable
                        key={`${block.id}-${epoch}-0-${col}`}
                        as={Tag}
                        initialHtml={escapeHtml(cell) || "<br>"}
                        editable={editable}
                        row={0}
                        col={col}
                        spellCheck={false}
                        ariaLabel={Tag === "th"
                          ? t("表头第 {col} 列", { col: col + 1 })
                          : t("第 {row} 行第 {col} 列", { row: 1, col: col + 1 })}
                        onFocus={() => {
                          handlers.onActivateBlock(block.id);
                          handlers.onCellFocus(block.id, 0, col);
                        }}
                        onInput={(_, text) => handlers.onCellInput(block.id, 0, col, text)}
                        onKeyDown={(event) => handlers.onCellKeyDown(event, block.id, 0, col)}
                      />
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.slice(1).map((line, offset) => (
                  <tr key={`${block.id}-${epoch}-row-${offset + 1}`}>
                    {line.map((cell, col) => {
                      const Tag = cellTag(offset + 1, col);
                      return (
                    <Editable
                      key={`${block.id}-${epoch}-${offset + 1}-${col}`}
                      as={Tag}
                      initialHtml={escapeHtml(cell) || "<br>"}
                      editable={editable}
                      row={offset + 1}
                      col={col}
                      spellCheck={false}
                      ariaLabel={Tag === "th"
                        ? t("标题列第 {row} 行", { row: offset + 2 })
                        : t("第 {row} 行第 {col} 列", { row: offset + 2, col: col + 1 })}
                      onFocus={() => {
                        handlers.onActivateBlock(block.id);
                        handlers.onCellFocus(block.id, offset + 1, col);
                      }}
                      onInput={(_, text) => handlers.onCellInput(block.id, offset + 1, col, text)}
                      onKeyDown={(event) => handlers.onCellKeyDown(event, block.id, offset + 1, col)}
                    />
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      );
    }
    case "hr":
      return <hr className="block-divider" data-id={block.id} />;
    default:
      return null;
  }
}

function emptyFallback(value: string, fallback: string): string {
  return value.trim() || fallback;
}

function htmlToPlain(html: string): string {
  if (typeof document === "undefined") return html.replace(/<[^>]*>/g, "");
  const template = document.createElement("template");
  template.innerHTML = html;
  return (template.content.textContent ?? "").replace(/\u00a0/g, " ").trim();
}
