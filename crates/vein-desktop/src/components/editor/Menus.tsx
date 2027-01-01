import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon";
import { POPUP_CLOSED, placePopup, rectAnchor, usePopupPlacement, type PopupPosition } from "../usePopupPlacement";
import type { Block, CodeFontSize, TableScheme } from "../../data/workspace";
import {
  ADD_MENU_ITEMS,
  CONVERT_MENU_ITEMS,
  CODE_FONT_SIZES,
  TABLE_SCHEME_OPTIONS,
  blockMatchesTarget,
  normalizeCodeFontSize,
  normalizeTableScheme,
  type CodeBlockModel,
  type TableBlockModel,
  type TableCellPosition,
  type TableOperation,
  type TransformMenuItem,
} from "../../editor/blocks";
import {
  CODE_LANGUAGES,
  type SlashCommand,
  codeLanguageLabel,
  normalizeCodeLanguage,
} from "../../editor/markdown";
import { useI18n } from "../../i18n";

/* ───────────────────────── Slash menu ───────────────────────── */

export interface SlashMenuProps {
  position: PopupPosition;
  commands: readonly SlashCommand[];
  selected: number;
  onHover: (index: number) => void;
  onSelect: (commandId: SlashCommand["id"]) => void;
}

export function SlashMenu({ position, commands, selected, onHover, onSelect }: SlashMenuProps) {
  const { ref, style } = usePopupPlacement<HTMLDivElement>(position);
  const { t } = useI18n();
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="popover slash-menu"
      id="slashMenu"
      role="listbox"
      aria-label={t("插入块")}
      ref={ref}
      style={style}
      onMouseDown={(event) => event.preventDefault()}
    >
      {commands.length ? (
        commands.map((command, index) => (
          <button
            className={`menu-item slash-item${index === selected ? " is-selected" : ""}`}
            key={command.id}
            type="button"
            role="option"
            aria-selected={index === selected}
            tabIndex={-1}
            data-slash-command={command.id}
            onMouseEnter={() => onHover(index)}
            onClick={() => onSelect(command.id)}
          >
            <Icon name={command.icon} />
            <span className="menu-label">{t(command.label)}</span>
          </button>
        ))
      ) : (
        <p className="slash-empty">{t("没有匹配的块类型，试试“标题”或“代码”")}</p>
      )}
    </div>,
    document.body,
  );
}

/* ───────────────────────── [[ wiki-link completion ───────────────────────── */

export interface WikiLinkCandidate {
  id: string;
  title: string;
  tag: string;
}

export interface WikiLinkMenuProps {
  position: PopupPosition;
  candidates: WikiLinkCandidate[];
  selected: number;
  onHover: (index: number) => void;
  onSelect: (noteId: string) => void;
}

export function WikiLinkMenu({ position, candidates, selected, onHover, onSelect }: WikiLinkMenuProps) {
  const { ref, style } = usePopupPlacement<HTMLDivElement>(position);
  const { t } = useI18n();
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="popover slash-menu wiki-link-menu"
      id="wikiLinkMenu"
      role="listbox"
      aria-label={t("链接到笔记")}
      ref={ref}
      style={style}
      onMouseDown={(event) => event.preventDefault()}
    >
      {candidates.length ? (
        candidates.map((note, index) => (
          <button
            className={`menu-item slash-item wiki-link-item${index === selected ? " is-selected" : ""}`}
            key={note.id}
            type="button"
            role="option"
            aria-selected={index === selected}
            tabIndex={-1}
            data-wiki-note-id={note.id}
            onMouseEnter={() => onHover(index)}
            onClick={() => onSelect(note.id)}
          >
            <Icon name="ic-tabler-file-outline" />
            <span className="menu-label wiki-link-title">{note.title}</span>
            <span className="wiki-link-meta">{note.tag || t("笔记")}</span>
          </button>
        ))
      ) : (
        <p className="slash-empty">{t("没有匹配的笔记，试试输入其它标题")}</p>
      )}
    </div>,
    document.body,
  );
}

/* ───────────────────────── Code block options (language / more) ───────────────────────── */

export interface CodeOptionsMenuProps {
  kind: "language" | "more";
  position: PopupPosition;
  block: CodeBlockModel;
  onPickLanguage: (language: string) => void;
  onToggleWrap: () => void;
  onToggleLineNumbers: () => void;
  onToggleAutoIndent: () => void;
  onToggleShowTitle: () => void;
  onPickFontSize: (size: CodeFontSize) => void;
}

export function CodeOptionsMenu({
  kind,
  position,
  block,
  onPickLanguage,
  onToggleWrap,
  onToggleLineNumbers,
  onToggleAutoIndent,
  onToggleShowTitle,
  onPickFontSize,
}: CodeOptionsMenuProps) {
  const [query, setQuery] = useState("");
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(position);
  const { t } = useI18n();
  const current = normalizeCodeLanguage(block.language);
  const fontSize = normalizeCodeFontSize(block.fontSize);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLElement>('.menu-item[aria-checked="true"], .menu-item:not(:disabled)');
    if (kind === "more") first?.focus({ preventScroll: true });
  }, [kind]);

  const needle = query.trim().toLowerCase();
  const languages = CODE_LANGUAGES.filter((language) => {
    if (!needle) return true;
    const haystack = `${t(language.label)} ${language.label} ${language.id} ${language.keywords}`.toLowerCase();
    return haystack.includes(needle) || needle.split(/\s+/).every((part) => haystack.includes(part));
  });

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(".menu-item:not(:disabled):not([hidden])") ?? [],
    );
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    items[(index + delta + items.length) % items.length]?.focus({ preventScroll: true });
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="popover code-options-menu"
      id="codeOptionsMenu"
      role="menu"
      aria-label={kind === "language" ? t("代码语言") : t("更多代码块选项")}
      ref={menuRef}
      style={menuStyle}
      onKeyDown={handleKeyDown}
    >
      {kind === "language" ? (
        <>
          <div className="code-options-search">
            <Icon name="ic-tabler-search-outline" />
            <input
              id="codeLanguageSearch"
              type="search"
              placeholder={t("搜索语言，如 js / rust")}
              aria-label={t("搜索代码语言")}
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (languages[0]) onPickLanguage(languages[0].id);
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  menuRef.current?.querySelector<HTMLElement>(".menu-item:not([hidden])")?.focus({ preventScroll: true });
                }
              }}
            />
          </div>
          {CODE_LANGUAGES.map((language) => {
            const visible = languages.some((entry) => entry.id === language.id);
            return (
              <button
                className="menu-item"
                key={language.id}
                type="button"
                role="menuitemradio"
                aria-checked={current === language.id}
                hidden={!visible}
                data-code-language={language.id}
                onClick={() => onPickLanguage(language.id)}
              >
                <Icon name="ic-tabler-code-outline" />
                <span className="menu-label">{t(language.label)}</span>
                <Icon name="ic-tabler-check-outline" className="icon menu-check" />
              </button>
            );
          })}
          {languages.length === 0 ? <p className="slash-empty code-language-empty">{t("没有匹配的语言")}</p> : null}
        </>
      ) : (
        <>
          <p className="code-options-label">{t("显示与排版")}</p>
          <button
            className="menu-item"
            type="button"
            role="menuitemcheckbox"
            aria-checked={block.wrap === true}
            onClick={onToggleWrap}
          >
            <Icon name="ic-tabler-repeat-outline" />
            <span className="menu-label">{t("自动换行")}</span>
            <Icon name="ic-tabler-check-outline" className="icon menu-check" />
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitemcheckbox"
            aria-checked={block.lineNumbers !== false}
            onClick={onToggleLineNumbers}
          >
            <Icon name="ic-tabler-list-numbers-outline" />
            <span className="menu-label">{t("显示行号")}</span>
            <Icon name="ic-tabler-check-outline" className="icon menu-check" />
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitemcheckbox"
            aria-checked={block.autoIndent !== false}
            data-code-toggle="autoIndent"
            onClick={onToggleAutoIndent}
          >
            <Icon name="ic-tabler-menu-outline" />
            <span className="menu-label">{t("自动缩进")}</span>
            <Icon name="ic-tabler-check-outline" className="icon menu-check" />
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitemcheckbox"
            aria-checked={block.showTitle !== false}
            data-code-toggle="showTitle"
            onClick={onToggleShowTitle}
          >
            <Icon name="ic-tabler-pilcrow-outline" />
            <span className="menu-label">{t("显示代码块名称")}</span>
            <Icon name="ic-tabler-check-outline" className="icon menu-check" />
          </button>
          <div className="menu-separator" role="separator" />
          <p className="code-options-label">{t("字号")}</p>
          {CODE_FONT_SIZES.map((size) => (
            <button
              className="menu-item code-size-option"
              key={size}
              type="button"
              role="menuitemradio"
              aria-checked={fontSize === size}
              data-code-size={size}
              onClick={() => onPickFontSize(size)}
            >
              <span className="menu-label">{size} px</span>
              <Icon name="ic-tabler-check-outline" className="icon menu-check" />
            </button>
          ))}
        </>
      )}
    </div>,
    document.body,
  );
}

/* ───────────────────────── Table options ───────────────────────── */

export interface TableOptionsMenuProps {
  position: PopupPosition;
  block: TableBlockModel;
  onToggleHeaderRow: () => void;
  onToggleHeaderCol: () => void;
  onPickScheme: (scheme: TableScheme) => void;
}

export function TableOptionsMenu({
  position,
  block,
  onToggleHeaderRow,
  onToggleHeaderCol,
  onPickScheme,
}: TableOptionsMenuProps) {
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(position);
  const { t } = useI18n();
  const scheme = normalizeTableScheme(block.scheme);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLElement>('.menu-item[aria-checked="true"], .menu-item:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [block.id]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(".menu-item:not(:disabled)") ?? []);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    items[(index + delta + items.length) % items.length]?.focus({ preventScroll: true });
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="popover code-options-menu table-options-menu"
      id="tableOptionsMenu"
      role="menu"
      aria-label={t("表格设置")}
      ref={menuRef}
      style={menuStyle}
      onKeyDown={handleKeyDown}
    >
      <p className="code-options-label">{t("表格样式")}</p>
      <button
        className="menu-item"
        type="button"
        role="menuitemcheckbox"
        aria-checked={block.headerRow !== false}
        data-table-option="headerRow"
        onClick={onToggleHeaderRow}
      >
        <Icon name="ic-tabler-table-outline" />
        <span className="menu-label">{t("标题行")}</span>
        <Icon name="ic-tabler-check-outline" className="icon menu-check" />
      </button>
      <button
        className="menu-item"
        type="button"
        role="menuitemcheckbox"
        aria-checked={block.headerCol === true}
        data-table-option="headerCol"
        onClick={onToggleHeaderCol}
      >
        <Icon name="ic-tabler-table-outline" />
        <span className="menu-label">{t("标题列")}</span>
        <Icon name="ic-tabler-check-outline" className="icon menu-check" />
      </button>
      <div className="menu-separator" role="separator" />
      <p className="code-options-label">{t("配色方案")}</p>
      {TABLE_SCHEME_OPTIONS.map((item) => (
        <button
          className="menu-item table-scheme-option"
          key={item.id}
          type="button"
          role="menuitemradio"
          aria-checked={scheme === item.id}
          data-table-scheme={item.id}
          onClick={() => onPickScheme(item.id)}
        >
          <span className={`table-scheme-swatch is-${item.id}`} aria-hidden="true" />
          <span className="menu-label">{t(item.label)}</span>
          <Icon name="ic-tabler-check-outline" className="icon menu-check" />
        </button>
      ))}
    </div>,
    document.body,
  );
}

/* ───────────────────────── Table size picker ───────────────────────── */

const TABLE_PICKER_MAX_ROWS = 8;
const TABLE_PICKER_MAX_COLS = 8;

export interface TableSizePickerProps {
  position: PopupPosition;
  /** Renders as a menu-child submenu (absolute, in the menu's coordinates) instead of a body portal. */
  nested?: boolean;
  /** Parent menu row the nested picker aligns to and falls back to on ArrowLeft. */
  trigger?: HTMLElement | null;
  onPick: (rows: number, cols: number) => void;
  onClose: (restoreFocus?: boolean) => void;
}

export function TableSizePicker({ position, nested = false, trigger = null, onPick, onClose }: TableSizePickerProps) {
  const [rows, setRows] = useState(2);
  const [cols, setCols] = useState(2);
  const [submenuStyle, setSubmenuStyle] = useState<{ left: number; top: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const { ref: pickerRef, style: pickerStyle } = usePopupPlacement<HTMLDivElement>(position);
  const { t } = useI18n();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    if (!nested) return;
    const picker = pickerRef.current;
    const menu = picker?.closest<HTMLElement>("#toolbarMoreMenu");
    if (!picker || !menu || !trigger?.isConnected) return;
    const place = () => {
      const menuRect = menu.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      const width = picker.offsetWidth || 190;
      const height = picker.offsetHeight || 216;
      const gap = 6;
      const pad = 8;
      const fitsRight = menuRect.right + gap + width <= window.innerWidth - pad;
      const fitsLeft = menuRect.left - gap - width >= pad;
      let left = menuRect.width + gap;
      if (!fitsRight) {
        // Prefer the left flank; on an unusually narrow viewport fall back to
        // right-aligning the grid with the menu's inside edge.
        left = fitsLeft ? -width - gap : Math.max(8, menuRect.width - width - 8);
      }
      // The picker is absolutely positioned inside the fixed menu, so align
      // its top with the 插入表格 row and keep the whole grid on screen.
      let top = rect.top - menuRect.top;
      if (menuRect.top + top + height > window.innerHeight - pad) {
        top -= menuRect.top + top + height - (window.innerHeight - pad);
      }
      if (menuRect.top + top < pad) top += pad - (menuRect.top + top);
      const next = { left: Math.round(left), top: Math.round(top) };
      setSubmenuStyle((previous) =>
        previous && previous.left === next.left && previous.top === next.top ? previous : next,
      );
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(picker);
    observer.observe(menu);
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [nested, trigger, pickerRef]);

  useEffect(() => {
    const selected = gridRef.current?.querySelector<HTMLElement>('[data-table-pick-row="2"][data-table-pick-col="2"]');
    selected?.focus({ preventScroll: true });
  }, []);

  const selectCell = (target: EventTarget | null) => {
    const cell = target instanceof Element ? target.closest<HTMLElement>(".table-size-cell") : null;
    if (!cell) return null;
    const row = Number(cell.dataset.tablePickRow);
    const col = Number(cell.dataset.tablePickCol);
    if (!Number.isInteger(row) || !Number.isInteger(col)) return null;
    setRows(row);
    setCols(col);
    return { row, col };
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current(true);
      return;
    }
    if (event.key === "Tab") {
      onCloseRef.current(false);
      return;
    }
    const cell = event.target instanceof Element ? event.target.closest<HTMLElement>(".table-size-cell") : null;
    if (!cell) return;
    if (event.key === "ArrowLeft" && nested && Number(cell.dataset.tablePickCol) === 1) {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current(true);
      return;
    }
    let row = Number(cell.dataset.tablePickRow);
    let col = Number(cell.dataset.tablePickCol);
    if (event.key === "ArrowRight") col = Math.min(TABLE_PICKER_MAX_COLS, col + 1);
    else if (event.key === "ArrowLeft") col = Math.max(1, col - 1);
    else if (event.key === "ArrowDown") row = Math.min(TABLE_PICKER_MAX_ROWS, row + 1);
    else if (event.key === "ArrowUp") row = Math.max(1, row - 1);
    else if (event.key === "Home") col = 1;
    else if (event.key === "End") col = TABLE_PICKER_MAX_COLS;
    else return;
    event.preventDefault();
    event.stopPropagation();
    setRows(row);
    setCols(col);
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-table-pick-row="${row}"][data-table-pick-col="${col}"]`)
      ?.focus({ preventScroll: true });
  };

  if (typeof document === "undefined") return null;
  const cells = [];
  for (let row = 1; row <= TABLE_PICKER_MAX_ROWS; row += 1) {
    for (let col = 1; col <= TABLE_PICKER_MAX_COLS; col += 1) {
      const selected = row <= rows && col <= cols;
      const anchor = row === rows && col === cols;
      cells.push(
        <button
          aria-label={t("{rows} 行 {cols} 列", { rows: row, cols: col })}
          aria-selected={selected}
          className={`table-size-cell${selected ? " is-selected" : ""}`}
          data-table-pick-col={col}
          data-table-pick-row={row}
          key={`${row}-${col}`}
          role="gridcell"
          tabIndex={anchor ? 0 : -1}
          type="button"
        />,
      );
    }
  }
  const style = nested ? (submenuStyle ?? { left: 0, top: 0 }) : pickerStyle;
  const picker = (
    <div
      className={`popover table-size-picker${nested ? " is-submenu" : ""}`}
      id="tableSizePicker"
      role="dialog"
      aria-label={t("选择新表格的行列数")}
      ref={pickerRef}
      style={style}
      onKeyDown={handleKeyDown}
    >
      <p className="table-size-title">{t("表格")}</p>
      <div
        className="table-size-grid"
        ref={gridRef}
        role="grid"
        aria-label={t("选择行数与列数，当前 {rows} 行 {cols} 列", { rows, cols })}
        onFocus={(event) => selectCell(event.target)}
        onPointerOver={(event) => selectCell(event.target)}
        onClick={(event) => {
          const picked = selectCell(event.target);
          if (!picked) return;
          event.preventDefault();
          onPick(picked.row, picked.col);
        }}
      >
        {cells}
      </div>
      <p className="table-size-readout" aria-live="polite">
        {rows} x {cols}
      </p>
    </div>
  );
  return nested ? picker : createPortal(picker, document.body);
}

/* ───────────────────────── Selection floating toolbar ───────────────────────── */

export type InlineFormat = "bold" | "italic" | "underline" | "strike" | "code";

export interface SelectionToolbarProps {
  position: { left: number; top: number };
  pressed: Record<InlineFormat, boolean>;
  onFormat: (format: InlineFormat) => void;
  onLink: () => void;
  onClear: () => void;
}

export function SelectionToolbar({ position, pressed, onFormat, onLink, onClear }: SelectionToolbarProps) {
  const { t } = useI18n();
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="popover selection-toolbar"
      id="selectionToolbar"
      role="toolbar"
      aria-label={t("选中文字格式")}
      style={{ left: position.left, top: position.top }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button className="selection-tool-button" type="button" aria-label={t("粗体")} title={t("粗体")} aria-pressed={pressed.bold} data-selection-format="bold" onClick={() => onFormat("bold")}>
        <Icon name="ic-tabler-bold-outline" />
      </button>
      <button className="selection-tool-button" type="button" aria-label={t("斜体")} title={t("斜体")} aria-pressed={pressed.italic} data-selection-format="italic" onClick={() => onFormat("italic")}>
        <Icon name="ic-tabler-italic-outline" />
      </button>
      <button className="selection-tool-button" type="button" aria-label={t("下划线")} title={t("下划线")} aria-pressed={pressed.underline} data-selection-format="underline" onClick={() => onFormat("underline")}>
        <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 4v8a5 5 0 0 0 10 0V4" />
          <path d="M5 20h14" />
        </svg>
      </button>
      <button className="selection-tool-button" type="button" aria-label={t("删除线")} title={t("删除线")} aria-pressed={pressed.strike} data-selection-format="strike" onClick={() => onFormat("strike")}>
        <Icon name="ic-tabler-strikethrough-outline" />
      </button>
      <button className="selection-tool-button" type="button" aria-label={t("行内代码")} title={t("行内代码")} aria-pressed={pressed.code} data-selection-format="code" onClick={() => onFormat("code")}>
        <Icon name="ic-tabler-code-outline" />
      </button>
      <span className="selection-toolbar-sep" aria-hidden="true" />
      <button className="selection-tool-button" type="button" aria-label={t("插入链接")} title={t("插入链接")} onClick={onLink}>
        <Icon name="ic-tabler-link-plus-outline" />
      </button>
      <button className="selection-tool-button" type="button" aria-label={t("清除格式")} title={t("清除格式")} onClick={onClear}>
        <Icon name="ic-tabler-clear-formatting-outline" />
      </button>
    </div>,
    document.body,
  );
}

/* ───────────────────────── Block / table context menu ───────────────────────── */

export type ContextMenuKind = "block" | "table" | "hr";

export interface ContextMenuState {
  kind: ContextMenuKind;
  blockId: string;
  position: PopupPosition;
  cell?: TableCellPosition;
}

export type ContextAction =
  | `convert:${string}`
  | "copy"
  | "cut"
  | "delete"
  | `add:${string}`
  | `table:${TableOperation}`
  | "hr:add-paragraph"
  | "hr:delete";

export interface EditorContextMenuProps {
  state: ContextMenuState;
  block: Block | null;
  onClose: () => void;
  onAction: (action: ContextAction, state: ContextMenuState) => void;
}

export function EditorContextMenu({ state, block, onClose, onAction }: EditorContextMenuProps) {
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(state.position);
  const { t } = useI18n();
  const [submenuPos, setSubmenuPos] = useState<PopupPosition>(POPUP_CLOSED);
  const { ref: submenuRef, style: submenuStyle } = usePopupPlacement<HTMLDivElement>(submenuPos);
  const closeTimer = useRef<number | null>(null);
  const focusSubmenuTimer = useRef<number | null>(null);
  const [submenu, setSubmenu] = useState<"convert" | "add" | null>(null);

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      setSubmenu(null);
      setSubmenuPos(POPUP_CLOSED);
      closeTimer.current = null;
    }, 180);
  };
  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
    return () => {
      cancelClose();
      if (focusSubmenuTimer.current !== null) window.clearTimeout(focusSubmenuTimer.current);
    };
  }, []);

  const openSubmenu = (kind: "convert" | "add", focusFirst: boolean) => {
    const parent = menuRef.current?.querySelector<HTMLElement>(`[data-editor-submenu="${kind}"]`);
    if (!parent) return;
    cancelClose();
    setSubmenu(kind);
    // Measured by the hook; 340x336 is only the pre-paint estimate.
    setSubmenuPos(placePopup(rectAnchor(parent.getBoundingClientRect()), 340, 336, { mode: "side-right" }));
    if (focusFirst) {
      if (focusSubmenuTimer.current !== null) window.clearTimeout(focusSubmenuTimer.current);
      focusSubmenuTimer.current = window.setTimeout(() => {
        const item = submenuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)');
        item?.focus({ preventScroll: true });
      }, 0);
    }
  };

  const closeSubmenu = (focusParent: boolean) => {
    const kind = submenu;
    setSubmenu(null);
    setSubmenuPos(POPUP_CLOSED);
    if (focusParent && kind && menuRef.current) {
      menuRef.current.querySelector<HTMLElement>(`[data-editor-submenu="${kind}"]`)?.focus({ preventScroll: true });
    }
  };

  const runAction = (action: ContextAction) => {
    cancelClose();
    onClose();
    onAction(action, state);
  };

  const moveMainFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    const active = document.activeElement as HTMLElement | null;
    const index = active ? items.indexOf(active) : -1;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      items[(index + delta + items.length) % items.length]?.focus({ preventScroll: true });
    } else if (event.key === "ArrowRight") {
      const kind = active?.dataset.editorSubmenu;
      if (kind === "convert" || kind === "add") {
        event.preventDefault();
        event.stopPropagation();
        openSubmenu(kind, true);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (submenu) closeSubmenu(true);
      else onClose();
    } else if (event.key === "ArrowLeft" && submenu) {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenu(true);
    }
  };

  const moveSubmenuFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenu(true);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const items = Array.from(
        submenuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [],
      );
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      const active = document.activeElement as HTMLElement | null;
      const index = active ? items.indexOf(active) : 0;
      let delta = 1;
      if (event.key === "ArrowUp") delta = -2;
      else if (event.key === "ArrowDown") delta = 2;
      else if (event.key === "ArrowRight") delta = 1;
      else delta = -1;
      const next = (index + delta + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    }
  };

  const hoverParent = (kind: "convert" | "add", event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "touch") return;
    openSubmenu(kind, false);
  };

  const submenuItems: readonly TransformMenuItem[] = submenu === "convert" ? CONVERT_MENU_ITEMS : ADD_MENU_ITEMS;
  const isTable = state.kind === "table" && block?.type === "table";
  const isHr = state.kind === "hr" && block?.type === "hr";
  const submenuClass = "popover block-heading-submenu editor-context-submenu";
  if (typeof document === "undefined") return null;
  return createPortal(
    <>
      <div
        className="popover editor-context-menu"
        id="editorContextMenu"
        role="menu"
        aria-label={isTable ? t("表格操作") : isHr ? t("分割线操作") : t("块快捷操作")}
        ref={menuRef}
        style={menuStyle}
        onKeyDown={moveMainFocus}
        onPointerLeave={scheduleClose}
      >
        {isTable ? (
          <>
            <button className="menu-item" type="button" role="menuitem" data-table-action="row-above" onClick={() => runAction("table:row-above")}>
              <Icon name="ic-tabler-row-insert-top-outline" /><span className="menu-label">{t("在上方插入行")}</span>
            </button>
            <button className="menu-item" type="button" role="menuitem" data-table-action="row-below" onClick={() => runAction("table:row-below")}>
              <Icon name="ic-tabler-row-insert-bottom-outline" /><span className="menu-label">{t("在下方插入行")}</span>
            </button>
            <div className="menu-separator" role="separator" />
            <button className="menu-item" type="button" role="menuitem" data-table-action="col-left" onClick={() => runAction("table:col-left")}>
              <Icon name="ic-tabler-column-insert-left-outline" /><span className="menu-label">{t("在左侧插入列")}</span>
            </button>
            <button className="menu-item" type="button" role="menuitem" data-table-action="col-right" onClick={() => runAction("table:col-right")}>
              <Icon name="ic-tabler-column-insert-right-outline" /><span className="menu-label">{t("在右侧插入列")}</span>
            </button>
            <div className="menu-separator" role="separator" />
            <button className="menu-item" type="button" role="menuitem" data-table-action="delete-row" onClick={() => runAction("table:delete-row")}>
              <Icon name="ic-tabler-row-remove-outline" /><span className="menu-label">{t("删除当前行")}</span>
            </button>
            <button className="menu-item" type="button" role="menuitem" data-table-action="delete-col" onClick={() => runAction("table:delete-col")}>
              <Icon name="ic-tabler-column-remove-outline" /><span className="menu-label">{t("删除当前列")}</span>
            </button>
            <div className="menu-separator" role="separator" />
            <button className="menu-item is-danger" type="button" role="menuitem" data-table-action="delete-table" onClick={() => runAction("delete")}>
              <Icon name="ic-tabler-trash-outline" /><span className="menu-label">{t("删除表格")}</span>
            </button>
          </>
        ) : isHr ? (
          <>
            <button className="menu-item" type="button" role="menuitem" data-editor-action="hr-add" onClick={() => runAction("hr:add-paragraph")}>
              <Icon name="ic-tabler-pilcrow-outline" /><span className="menu-label">{t("在下方添加段落")}</span>
            </button>
            <button className="menu-item" type="button" role="menuitem" data-editor-action="copy" onClick={() => runAction("copy")}>
              <Icon name="ic-tabler-copy-outline" /><span className="menu-label">{t("复制")}</span>
            </button>
            <div className="menu-separator" role="separator" />
            <button className="menu-item is-danger" type="button" role="menuitem" data-editor-action="delete" onClick={() => runAction("delete")}>
              <Icon name="ic-tabler-trash-outline" /><span className="menu-label">{t("删除分割线")}</span>
            </button>
          </>
        ) : (
          <>
            <button
              className={`menu-item editor-context-parent${submenu === "convert" ? " is-active" : ""}`}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === "convert"}
              aria-controls="editorContextConvertMenu"
              data-editor-submenu="convert"
              onClick={() => openSubmenu("convert", true)}
              onPointerEnter={(event) => hoverParent("convert", event)}
            >
              <Icon name="ic-tabler-repeat-outline" /><span className="menu-label">{t("转化为")}</span>
            </button>
            <button className="menu-item" type="button" role="menuitem" data-editor-action="copy" onClick={() => runAction("copy")}>
              <Icon name="ic-tabler-copy-outline" /><span className="menu-label">{t("复制")}</span>
            </button>
            <button className="menu-item" type="button" role="menuitem" data-editor-action="cut" onClick={() => runAction("cut")}>
              <Icon name="ic-tabler-scissors-outline" /><span className="menu-label">{t("剪切")}</span>
            </button>
            <div className="menu-separator" role="separator" />
            <button
              className={`menu-item editor-context-parent${submenu === "add" ? " is-active" : ""}`}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === "add"}
              aria-controls="editorContextAddMenu"
              data-editor-submenu="add"
              onClick={() => openSubmenu("add", true)}
              onPointerEnter={(event) => hoverParent("add", event)}
            >
              <Icon name="ic-tabler-plus-outline" /><span className="menu-label">{t("在下方添加")}</span>
            </button>
            <div className="menu-separator" role="separator" />
            <button className="menu-item is-danger" type="button" role="menuitem" data-editor-action="delete" onClick={() => runAction("delete")}>
              <Icon name="ic-tabler-trash-outline" /><span className="menu-label">{t("删除")}</span>
            </button>
          </>
        )}
      </div>
      {submenu && !isTable && !isHr ? (
        <div
          className={submenuClass}
          id={submenu === "convert" ? "editorContextConvertMenu" : "editorContextAddMenu"}
          role="menu"
          aria-label={submenu === "convert" ? t("转化为") : t("在下方添加")}
          ref={submenuRef}
          style={submenuStyle}
          onKeyDown={moveSubmenuFocus}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
        >
          {submenuItems.map((item, index) => (
            <button
              className="menu-item"
              key={item.target}
              type="button"
              role={submenu === "convert" ? "menuitemradio" : "menuitem"}
              aria-checked={submenu === "convert" ? blockMatchesTarget(block ?? ({ type: "p", id: "", html: "" } as Block), item.target) : undefined}
              tabIndex={-1}
              data-context-index={index}
              data-context-target={item.target}
              onClick={() => runAction(`${submenu === "convert" ? "convert" : "add"}:${item.target}`)}
            >
              <Icon name={item.icon} />
              <span className="menu-label">{t(item.label)}</span>
              {submenu === "convert" ? <Icon name="ic-tabler-check-outline" className="icon menu-check" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </>,
    document.body,
  );
}

/** Used by tests and tooling that need the label of a code language. */
export function languageLabelFor(block: CodeBlockModel): string {
  return codeLanguageLabel(block.language);
}
