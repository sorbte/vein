import {
  useEffect,
  useLayoutEffect,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon";
import {
  POPUP_CLOSED,
  placePopup,
  rectAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "../usePopupPlacement";
import type { LinkTargetCandidate } from "../../lib/linkEditing";

/** Shared remote-search debounce for both link entry points. */
export const SEARCH_DELAY_MS = 180;

interface RemoteSearchTriggerProps
  extends Omit<ComponentProps<"input">, "type" | "className" | "value" | "onChange" | "size"> {
  rootId?: string;
  triggerId: string;
  triggerRef?: RefObject<HTMLDivElement | null>;
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  placeholder: string;
  onValueChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
  clearId?: string;
  open?: boolean;
  invalid?: boolean;
}

/**
 * Remote-search combobox trigger: search icon, live query input and clear
 * button. The owning consumer supplies the query, keyboard handling and ARIA
 * relationships; the listbox lives in RemoteSearchMenu below.
 */
export function RemoteSearchTrigger({
  rootId,
  triggerId,
  triggerRef,
  inputRef,
  value,
  placeholder,
  onValueChange,
  onClear,
  clearId,
  open = false,
  invalid = false,
  ...inputProps
}: RemoteSearchTriggerProps) {
  return (
    <div className="remote-search" id={rootId}>
      <div
        className={`remote-search-trigger${invalid ? " is-invalid" : ""}`}
        id={triggerId}
        ref={triggerRef}
        data-open={open ? "true" : undefined}
      >
        <Icon name="ic-tabler-search-outline" />
        <input
          {...inputProps}
          ref={inputRef}
          className="remote-search-input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-invalid={invalid ? true : undefined}
          placeholder={placeholder}
          value={value}
          onChange={onValueChange}
        />
        <button
          className="remote-search-clear"
          id={clearId}
          type="button"
          aria-label="清空搜索"
          title="清空搜索"
          hidden={!value}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClear}
        >
          <Icon name="ic-tabler-x-outline" />
        </button>
      </div>
    </div>
  );
}

interface RemoteSearchMenuProps {
  id: string;
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  loading: boolean;
  selected: number;
  query: string;
  matches: readonly LinkTargetCandidate[];
  emptyHint: string;
  optionIdPrefix: string;
  onChoose: (index: number) => void;
  /** Mark the portaled menu as part of the inline link-edit scope. */
  editScope?: boolean;
}

/**
 * Shared remote-search result listbox. It is always portaled to document.body
 * directly under its trigger (gap 6px, width following the trigger), so it is
 * never nested inside a dialog or clipped by that dialog's overflow.
 */
export function RemoteSearchMenu({
  id,
  anchorRef,
  open,
  loading,
  selected,
  query,
  matches,
  emptyHint,
  optionIdPrefix,
  onChoose,
  editScope = false,
}: RemoteSearchMenuProps) {
  const [menuPosition, setMenuPosition] = useState<PopupPosition>(POPUP_CLOSED);
  const [menuWidth, setMenuWidth] = useState(300);
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(
    open ? menuPosition : POPUP_CLOSED,
  );

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(Math.max(240, rect.width), Math.max(240, window.innerWidth - 16));
    setMenuWidth(width);
    setMenuPosition(placePopup(rectAnchor(rect), width, 64, { gap: 6 }));
    // Re-read the trigger when loading gives way to results, mirroring the
    // design prototype. This also corrects any scale offset from the parent
    // popover's entrance animation before the list becomes interactive.
  }, [anchorRef, loading, matches.length, open]);

  useEffect(() => {
    if (!open || loading || selected < 0) return;
    const active = menuRef.current?.querySelector<HTMLElement>(
      `[data-link-option-index="${selected}"]`,
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [loading, matches, menuRef, open, selected]);

  if (!open) return null;

  return createPortal(
    <div
      className="popover info-select-menu remote-search-menu"
      id={id}
      role="listbox"
      aria-label="匹配的笔记"
      data-link-edit-scope={editScope ? true : undefined}
      ref={menuRef}
      style={{ ...menuStyle, width: menuWidth }}
    >
      {loading ? (
        <div className="remote-search-status" role="status" aria-live="polite">
          <span className="remote-search-spinner" aria-hidden="true" />
          <span>正在搜索笔记…</span>
        </div>
      ) : matches.length ? (
        matches.map((candidate, index) => {
          const active = index === selected;
          return (
            <button
              className={`info-select-option remote-search-option${active ? " is-selected" : ""}`}
              id={`${optionIdPrefix}-${index}`}
              key={candidate.id}
              type="button"
              role="option"
              aria-selected={active}
              tabIndex={-1}
              data-link-option-index={index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChoose(index)}
            >
              <Icon name="ic-tabler-file-outline" />
              <span className="remote-search-option-title">
                {highlightLinkMatch(candidate.title, query)}
              </span>
              <span className="remote-search-option-meta">{candidate.meta}</span>
              {active ? (
                <Icon name="ic-tabler-check-outline" className="icon info-select-check" />
              ) : null}
            </button>
          );
        })
      ) : (
        <div className="remote-search-status" role="status">
          <span className="remote-search-status-copy">
            <strong>没有匹配的笔记</strong>
            <span>{emptyHint}</span>
          </span>
        </div>
      )}
    </div>,
    document.body,
  );
}

/** Highlight matched query spans as React text nodes (never innerHTML). */
function highlightLinkMatch(title: string, query: string): ReactNode[] {
  const needle = query.trim();
  if (!needle) return [title];
  const lowerTitle = title.toLowerCase();
  const lowerQuery = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  let index = lowerTitle.indexOf(lowerQuery);
  while (index !== -1) {
    if (index > cursor) parts.push(title.slice(cursor, index));
    parts.push(
      <mark className="editor-link-hit" key={`hit-${key}`}>
        {title.slice(index, index + needle.length)}
      </mark>,
    );
    key += 1;
    cursor = index + needle.length;
    index = lowerTitle.indexOf(lowerQuery, cursor);
  }
  if (cursor < title.length) parts.push(title.slice(cursor));
  return parts;
}
