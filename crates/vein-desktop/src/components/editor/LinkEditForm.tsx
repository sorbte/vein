import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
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
import { RemoteSearchMenu, RemoteSearchTrigger, SEARCH_DELAY_MS } from "./RemoteSearch";
import { useI18n } from "../../i18n";

export interface LinkEditFormDraft {
  label: string;
  targetDirty: boolean;
  targetValue: string;
  chosenNoteId: string | null;
}

interface LinkEditFormProps {
  /** Edit keeps the auto label behavior; insert treats the two fields independently. */
  variant?: "edit" | "insert";
  position: PopupPosition;
  notes: readonly LinkTargetNote[];
  currentNoteId: string;
  initialLabel: string;
  initialTargetValue: string;
  initialTargetTitle: string;
  initialFocus?: "label" | "target";
  onSave: (draft: LinkEditFormDraft) => void;
  onClose: (restoreFocus: boolean) => void;
  /** Lets the parent synchronize a live draft (edit anchor or insert placeholder). */
  onDraftChange?: (draft: LinkEditFormDraft) => void;
  /**
   * Parent-owned validation before saving. A returned message is shown on the
   * link field so the note is not modified until the range is valid again.
   */
  validateDraft?: (draft: LinkEditFormDraft) => string | null;
}

interface FormError {
  message: string;
  field: "label" | "target";
}

/**
 * Compact link editor shared by the edit-existing-link and insert-link flows:
 * 文本 / 链接 / 确定. The link field is a remote-search combobox whose listbox
 * is portaled directly under the trigger. The parent owns the inline anchor and
 * persistence; this form validates and returns the draft without writing to the
 * model itself. Insert mode leaves the label independent from the chosen target
 * and requires a target even when no result is highlighted.
 */
export function LinkEditForm({
  variant = "edit",
  position,
  notes,
  currentNoteId,
  initialLabel,
  initialTargetValue,
  initialTargetTitle,
  initialFocus = "label",
  onSave,
  onClose,
  onDraftChange,
  validateDraft,
}: LinkEditFormProps) {
  const isInsert = variant === "insert";
  const { t } = useI18n();
  const ids = isInsert
    ? {
        form: "insertLinkPopover",
        label: "insertLinkLabelInput",
        targetRoot: "insertLinkSearch",
        trigger: "insertLinkTrigger",
        input: "insertLinkInput",
        suggestions: "insertLinkSuggestions",
        optionPrefix: "insertLinkOption",
        error: "insertLinkError",
        save: "insertLinkConfirm",
        dialogLabel: t("插入链接"),
        targetLabel: t("链接到笔记"),
        emptyHint: t("仍可按当前文字插入链接"),
      }
    : {
        form: "editLinkPopover",
        label: "editLinkLabelInput",
        targetRoot: "editLinkTargetSearch",
        trigger: "editLinkTargetTrigger",
        input: "editLinkTargetInput",
        suggestions: "editLinkSuggestions",
        optionPrefix: "editLinkOption",
        error: "editLinkError",
        save: "editLinkSave",
        dialogLabel: t("编辑链接"),
        targetLabel: t("链接到笔记"),
        emptyHint: t("仍可按当前文字保存链接"),
      };
  const { ref: formRef, style: formStyle } = usePopupPlacement<HTMLDivElement>(position);
  const labelRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState(initialLabel);
  const [labelAuto, setLabelAuto] = useState(
    !isInsert && (!initialLabel.trim() || initialLabel.trim() === initialTargetTitle.trim()),
  );
  const [targetValue, setTargetValue] = useState(initialTargetValue);
  const [targetDirty, setTargetDirty] = useState(false);
  const [chosenNoteId, setChosenNoteId] = useState<string | null>(null);
  const [error, setError] = useState<FormError | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [matches, setMatches] = useState<LinkTargetCandidate[]>([]);
  const [selected, setSelected] = useState(-1);
  const searchTimerRef = useRef<number | null>(null);
  const searchTokenRef = useRef(0);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (initialFocus === "target") {
        targetRef.current?.focus({ preventScroll: true });
        return;
      }
      const input = labelRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [initialFocus]);

  useEffect(() => () => {
    if (searchTimerRef.current !== null) window.clearTimeout(searchTimerRef.current);
    searchTokenRef.current += 1;
  }, []);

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
      if (target.closest(`#${ids.trigger}`) || target.closest(`#${ids.save}`)) return;
      closeMenu();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    // ids are derived from the fixed variant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen, ids.trigger, ids.save]);

  const notifyDraft = (next: LinkEditFormDraft) => {
    onDraftChange?.(next);
  };

  const updateTarget = (next: string) => {
    setTargetValue(next);
    setTargetDirty(true);
    setChosenNoteId(null);
    setError((previous) => (previous?.field === "target" ? null : previous));
    notifyDraft({ label, targetDirty: true, targetValue: next, chosenNoteId: null });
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
      setSelected(-1);
      setLoading(false);
    }, SEARCH_DELAY_MS);
  };

  const chooseCandidate = (index: number) => {
    const candidate = matches[index];
    if (!candidate) return;
    closeMenu();
    const nextLabel = labelAuto ? candidate.title : label;
    setTargetValue(candidate.title);
    setTargetDirty(true);
    setChosenNoteId(candidate.id);
    if (labelAuto) setLabel(candidate.title);
    notifyDraft({
      label: nextLabel,
      targetDirty: true,
      targetValue: candidate.title,
      chosenNoteId: candidate.id,
    });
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
    // A highlighted result is the chosen target. Only the existing-link form
    // auto-follows a title-like label; insertion always keeps the label user-owned.
    const nextLabel = (!isInsert && labelAuto && highlighted ? highlighted.title : label).trim();
    if (!nextLabel) {
      setError({ message: t("显示文字不能为空"), field: "label" });
      labelRef.current?.focus({ preventScroll: true });
      return;
    }
    const nextTarget = highlighted ? highlighted.title : targetValue.trim();
    if ((isInsert || targetDirty || highlighted) && !nextTarget) {
      setError({ message: t("请选择或输入要链接到的笔记"), field: "target" });
      targetRef.current?.focus({ preventScroll: true });
      return;
    }
    const draft: LinkEditFormDraft = {
      label: nextLabel,
      targetDirty: targetDirty || Boolean(highlighted),
      targetValue: nextTarget,
      chosenNoteId: highlighted ? highlighted.id : chosenNoteId,
    };
    const rejection = validateDraft?.(draft) ?? null;
    if (rejection) {
      setError({ message: rejection, field: "target" });
      targetRef.current?.focus({ preventScroll: true });
      return;
    }
    setError(null);
    onSave(draft);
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
      setSelected((previous) => {
        if (previous < 0) return delta === 1 ? 0 : matches.length - 1;
        return (previous + delta + matches.length) % matches.length;
      });
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (loading) return;
      if (menuOpen && selected >= 0 && matches.length) chooseCandidate(selected);
      else submit();
    }
  };

  return (
    <>
      {createPortal(
        <div
          className="popover link-edit-form"
          id={ids.form}
          role="dialog"
          aria-label={ids.dialogLabel}
          data-link-edit-scope
          ref={formRef}
          style={formStyle}
          onKeyDown={handleFormKeyDown}
        >
          <label className="link-edit-field" htmlFor={ids.label}>
            <span className="link-edit-label">{t("文本")}</span>
            <input
              ref={labelRef}
              className="link-edit-input"
              id={ids.label}
              type="text"
              aria-label={t("链接显示文本")}
              aria-describedby={ids.error}
              aria-invalid={error?.field === "label" ? true : undefined}
              placeholder={t("显示文字")}
              autoComplete="off"
              spellCheck={false}
              value={label}
              onChange={(event) => {
                const nextLabel = event.target.value;
                setLabel(nextLabel);
                setLabelAuto(false);
                if (error?.field === "label") setError(null);
                notifyDraft({ label: nextLabel, targetDirty, targetValue, chosenNoteId });
              }}
            />
          </label>
          <div className="link-edit-field">
            <label className="link-edit-label" htmlFor={ids.input}>
              {t("链接")}
            </label>
            <RemoteSearchTrigger
              rootId={ids.targetRoot}
              triggerId={ids.trigger}
              triggerRef={triggerRef}
              inputRef={targetRef}
              id={ids.input}
              aria-label={ids.targetLabel}
              aria-controls={ids.suggestions}
              aria-activedescendant={
                menuOpen && !loading && selected >= 0 ? `${ids.optionPrefix}-${selected}` : undefined
              }
              aria-describedby={ids.error}
              placeholder={t("搜索笔记标题或标签…")}
              autoComplete="off"
              spellCheck={false}
              value={targetValue}
              open={menuOpen}
              invalid={error?.field === "target"}
              onValueChange={(event) => updateTarget(event.target.value)}
            />
          </div>
          <p className="link-edit-error" id={ids.error} role="alert" hidden={!error}>
            {error?.message ?? ""}
          </p>
          <div className="link-edit-actions">
            <button className="page-action is-primary" id={ids.save} type="button" disabled={loading} onClick={submit}>
              {t("确定")}
            </button>
          </div>
        </div>,
        document.body,
      )}
      <RemoteSearchMenu
        id={ids.suggestions}
        anchorRef={triggerRef}
        open={menuOpen}
        loading={loading}
        selected={selected}
        query={targetValue}
        matches={matches}
        emptyHint={ids.emptyHint}
        optionIdPrefix={ids.optionPrefix}
        editScope
        onChoose={chooseCandidate}
      />
    </>
  );
}
