import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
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
import { isComposingKeyboardEvent } from "../../editor/dom";
import {
  pendingLinkCandidate,
  searchLinkCandidates,
  type LinkTargetCandidate,
  type LinkTargetNote,
} from "../../lib/linkEditing";

export interface LinkEditFormDraft {
  label: string;
  targetDirty: boolean;
  targetValue: string;
  chosenNoteId: string | null;
}

interface LinkEditFormProps {
  position: PopupPosition;
  notes: readonly LinkTargetNote[];
  currentNoteId: string;
  initialLabel: string;
  initialTargetValue: string;
  initialTargetTitle: string;
  onSave: (draft: LinkEditFormDraft) => void;
  onClose: (restoreFocus: boolean) => void;
}

interface FormError {
  message: string;
  field: "label" | "target";
}

const SEARCH_DELAY_MS = 180;

/**
 * Yuque-style compact link editor: 文本 / 链接 / 确定. The link field is a
 * remote-search combobox whose listbox is portaled directly under the trigger.
 * The parent owns the inline anchor and persistence; this form validates and
 * returns the draft without writing to the model itself.
 */
export function LinkEditForm({
  position,
  notes,
  currentNoteId,
  initialLabel,
  initialTargetValue,
  initialTargetTitle,
  onSave,
  onClose,
}: LinkEditFormProps) {
  const { ref: formRef, style: formStyle } = usePopupPlacement<HTMLDivElement>(position);
  const labelRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState(initialLabel);
  const [labelAuto, setLabelAuto] = useState(
    !initialLabel.trim() || initialLabel.trim() === initialTargetTitle.trim(),
  );
  const [targetValue, setTargetValue] = useState(initialTargetValue);
  const [targetDirty, setTargetDirty] = useState(false);
  const [chosenNoteId, setChosenNoteId] = useState<string | null>(null);
  const [error, setError] = useState<FormError | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [matches, setMatches] = useState<LinkTargetCandidate[]>([]);
  const [selected, setSelected] = useState(-1);
  const [menuPosition, setMenuPosition] = useState<PopupPosition>(POPUP_CLOSED);
  const [menuWidth, setMenuWidth] = useState(300);
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(
    menuOpen ? menuPosition : POPUP_CLOSED,
  );
  const searchTimerRef = useRef<number | null>(null);
  const searchTokenRef = useRef(0);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const input = labelRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => () => {
    if (searchTimerRef.current !== null) window.clearTimeout(searchTimerRef.current);
    searchTokenRef.current += 1;
  }, []);

  useEffect(() => {
    if (!menuOpen || loading || selected < 0) return;
    const active = menuRef.current?.querySelector<HTMLElement>(`#editLinkOption-${selected}`);
    active?.scrollIntoView({ block: "nearest" });
  }, [loading, menuOpen, menuRef, selected, matches]);

  const stopSearch = () => {
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    searchTokenRef.current += 1;
    setLoading(false);
  };

  const closeMenu = () => {
    stopSearch();
    setMenuOpen(false);
    setMatches([]);
    setSelected(-1);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // The portaled listbox and the trigger handle their own interactions.
      // Clicking any other field or blank part of the form only dismisses the
      // list, so a mouse user can reach「确定」even while the list overlays it.
      if (!target.closest(".link-edit-form")) return;
      if (target.closest("#editLinkTargetTrigger") || target.closest("#editLinkSave")) return;
      closeMenu();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [menuOpen]);

  const placeMenu = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(Math.max(240, rect.width), Math.max(240, window.innerWidth - 16));
    setMenuWidth(width);
    setMenuPosition(placePopup(rectAnchor(rect), width, 64, { gap: 6 }));
  };

  const updateTarget = (next: string) => {
    setTargetValue(next);
    setTargetDirty(true);
    setChosenNoteId(null);
    setError((previous) => (previous?.field === "target" ? null : previous));
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    const query = next.trim();
    const token = ++searchTokenRef.current;
    if (!query) {
      setMenuOpen(false);
      setLoading(false);
      setMatches([]);
      setSelected(-1);
      return;
    }
    placeMenu();
    setMenuOpen(true);
    setLoading(true);
    setMatches([]);
    setSelected(-1);
    searchTimerRef.current = window.setTimeout(() => {
      searchTimerRef.current = null;
      if (token !== searchTokenRef.current) return;
      if (targetRef.current?.value.trim() !== query) return;
      const results = searchLinkCandidates(notes, currentNoteId, query);
      setMatches(results);
      setSelected(results.length ? 0 : -1);
      setLoading(false);
    }, SEARCH_DELAY_MS);
  };

  const clearTarget = () => {
    closeMenu();
    setTargetValue("");
    setTargetDirty(true);
    setChosenNoteId(null);
    setError((previous) => (previous?.field === "target" ? null : previous));
    targetRef.current?.focus({ preventScroll: true });
  };

  const chooseCandidate = (index: number) => {
    const candidate = matches[index];
    if (!candidate) return;
    closeMenu();
    setTargetValue(candidate.title);
    setTargetDirty(true);
    setChosenNoteId(candidate.id);
    if (labelAuto) setLabel(candidate.title);
    setError((previous) => (previous?.field === "target" ? null : previous));
    window.requestAnimationFrame(() => {
      const input = targetRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(candidate.title.length, candidate.title.length);
    });
  };

  const submit = () => {
    // The 180ms search debounce is not a result yet. Never turn a partial
    // query into a link target just because Enter / 确定 was pressed early.
    if (loading) return;
    const highlighted = pendingLinkCandidate({ menuOpen, loading, selected, matches });
    // A highlighted result is the chosen target, so an auto-following label
    // follows its title just like clicking / Enter on the option itself.
    const nextLabel = (labelAuto && highlighted ? highlighted.title : label).trim();
    if (!nextLabel) {
      setError({ message: "显示文字不能为空", field: "label" });
      labelRef.current?.focus({ preventScroll: true });
      return;
    }
    const nextTarget = highlighted ? highlighted.title : targetValue.trim();
    if ((targetDirty || highlighted) && !nextTarget) {
      setError({ message: "请选择或输入要链接到的笔记", field: "target" });
      targetRef.current?.focus({ preventScroll: true });
      return;
    }
    setError(null);
    onSave({
      label: nextLabel,
      targetDirty: targetDirty || Boolean(highlighted),
      targetValue: nextTarget,
      chosenNoteId: highlighted ? highlighted.id : chosenNoteId,
    });
  };

  const handleFormKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposingKeyboardEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (menuOpen) {
        closeMenu();
        targetRef.current?.focus({ preventScroll: true });
        return;
      }
      onClose(true);
      return;
    }
    if (event.target === labelRef.current && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      submit();
      return;
    }
    if (event.target !== targetRef.current) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (loading || !matches.length || !menuOpen) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelected((previous) => (previous + delta + matches.length) % matches.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (loading) return;
      if (!loading && menuOpen && selected >= 0 && matches.length) chooseCandidate(selected);
      else submit();
    }
  };

  const menu = menuOpen
    ? createPortal(
        <div
          className="popover info-select-menu remote-search-menu"
          id="editLinkSuggestions"
          role="listbox"
          aria-label="匹配的笔记"
          data-link-edit-scope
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
                  id={`editLinkOption-${index}`}
                  key={candidate.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  data-link-option-index={index}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseCandidate(index)}
                >
                  <Icon name="ic-tabler-file-outline" />
                  <span className="remote-search-option-title">
                    {highlightLinkMatch(candidate.title, targetValue.trim())}
                  </span>
                  <span className="remote-search-option-meta">{candidate.meta}</span>
                  {active ? <Icon name="ic-tabler-check-outline" className="icon info-select-check" /> : null}
                </button>
              );
            })
          ) : (
            <div className="remote-search-status" role="status">
              <span className="remote-search-status-copy">
                <strong>没有匹配的笔记</strong>
                <span>仍可按当前文字保存链接</span>
              </span>
            </div>
          )}
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      {createPortal(
        <div
          className="popover link-edit-form"
          id="editLinkPopover"
          role="dialog"
          aria-label="编辑链接"
          data-link-edit-scope
          ref={formRef}
          style={formStyle}
          onKeyDown={handleFormKeyDown}
        >
          <label className="link-edit-field" htmlFor="editLinkLabelInput">
            <span className="link-edit-label">文本</span>
            <input
              ref={labelRef}
              className="link-edit-input"
              id="editLinkLabelInput"
              type="text"
              aria-label="链接显示文本"
              aria-describedby="editLinkError"
              aria-invalid={error?.field === "label" ? true : undefined}
              placeholder="显示文字"
              autoComplete="off"
              spellCheck={false}
              value={label}
              onChange={(event) => {
                setLabel(event.target.value);
                setLabelAuto(false);
                if (error?.field === "label") setError(null);
              }}
            />
          </label>
          <div className="link-edit-field">
            <label className="link-edit-label" htmlFor="editLinkTargetInput">
              链接
            </label>
            <div className="remote-search">
              <div
                className={`remote-search-trigger${error?.field === "target" ? " is-invalid" : ""}`}
                id="editLinkTargetTrigger"
                ref={triggerRef}
                data-open={menuOpen ? "true" : undefined}
              >
                <Icon name="ic-tabler-search-outline" />
                <input
                  ref={targetRef}
                  className="remote-search-input"
                  id="editLinkTargetInput"
                  type="text"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-label="链接到笔记"
                  aria-expanded={menuOpen}
                  aria-controls="editLinkSuggestions"
                  aria-activedescendant={
                    menuOpen && !loading && selected >= 0 ? `editLinkOption-${selected}` : undefined
                  }
                  aria-describedby="editLinkError"
                  aria-invalid={error?.field === "target" ? true : undefined}
                  placeholder="搜索笔记标题或标签…"
                  autoComplete="off"
                  spellCheck={false}
                  value={targetValue}
                  onChange={(event) => updateTarget(event.target.value)}
                />
                <button
                  className="remote-search-clear"
                  type="button"
                  aria-label="清空搜索"
                  title="清空搜索"
                  hidden={!targetValue}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={clearTarget}
                >
                  <Icon name="ic-tabler-x-outline" />
                </button>
              </div>
            </div>
          </div>
          <p className="link-edit-error" id="editLinkError" role="alert" hidden={!error}>
            {error?.message ?? ""}
          </p>
          <div className="link-edit-actions">
            <button className="page-action" id="editLinkSave" type="button" disabled={loading} onClick={submit}>
              确定
            </button>
          </div>
        </div>,
        document.body,
      )}
      {menu}
    </>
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
