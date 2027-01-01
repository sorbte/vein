import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { DateInput } from "./DateTimePicker";
import { t } from "../i18n";
import { folderDisplayName, folderInputProblem } from "../lib/folders";
import {
  POPUP_CLOSED,
  placePopup,
  rectAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "./usePopupPlacement";
import {
  NOTE_KIND_OPTIONS,
  NOTE_STATUS_OPTIONS,
  parseIsoDate,
  splitLines,
  splitTags,
  type DocumentMetadata,
  type NoteKind,
  type NoteStatus,
  type VerificationRecord,
} from "../types/documents";

function usePendingAction() {
  const [busy, setBusy] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const run = (action: () => void, delay = 420) => {
    if (busy) return;
    setBusy(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setBusy(false);
      action();
    }, delay);
  };
  return { busy, run };
}

function ModalBackdrop({
  children,
  id,
  onClose,
  busy = false,
}: {
  children: React.ReactNode;
  id: string;
  onClose: () => void;
  busy?: boolean;
}) {
  return (
    <div className="app-modal-backdrop" id={id} onMouseDown={() => !busy && onClose()}>
      {children}
    </div>
  );
}

function stop(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

interface InfoSelectProps {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
}

/** Themeable combobox matching the design's shared `.info-select` popup. */
function InfoSelect({ id, label, value, options, onChange, disabled = false, invalid = false }: InfoSelectProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<{ position: PopupPosition; width: number }>({ position: POPUP_CLOSED, width: 200 });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = options.find((option) => option.value === value) ?? options[0];
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(open ? placement.position : POPUP_CLOSED);

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;
    const target =
      menu.querySelector<HTMLElement>('.info-select-option[aria-selected="true"]') ??
      menu.querySelector<HTMLElement>(".info-select-option");
    target?.focus({ preventScroll: true });
  }, [menuRef, open]);

  useEffect(() => {
    if (!open) return;
    const closeOnPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(`[data-info-select="${id}"]`)) return;
      setOpen(false);
    };
    const scroller = rootRef.current?.closest<HTMLElement>(".info-scroll");
    const closeOnScroll = () => {
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    const handleResize = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const estimatedHeight = Math.min(320, options.length * 36 + 20);
      setPlacement({
        position: placePopup(rectAnchor(rect), 200, estimatedHeight, { gap: 6 }),
        width: rect.width,
      });
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    scroller?.addEventListener("scroll", closeOnScroll, { passive: true });
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      scroller?.removeEventListener("scroll", closeOnScroll);
      window.removeEventListener("resize", handleResize);
    };
  }, [id, open, options.length]);

  const show = () => {
    if (disabled) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // The estimate avoids a jump on first paint; the hook settles to the real menu height.
    const estimatedHeight = Math.min(320, options.length * 36 + 20);
    setPlacement({
      position: placePopup(rectAnchor(rect), 200, estimatedHeight, { gap: 6 }),
      width: rect.width,
    });
    setOpen(true);
  };

  const choose = (next: string) => {
    onChange(next);
    close(true);
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (open) {
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".info-select-option") ?? []);
        const target = event.key === "ArrowDown" ? items[0] : items[items.length - 1];
        target?.focus({ preventScroll: true });
        return;
      }
      show();
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(".info-select-option"));
    if (!items.length) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches(".info-select-option")) active.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = current < 0 ? 0 : current;
    if (event.key === "ArrowDown") next = (next + 1) % items.length;
    else if (event.key === "ArrowUp") next = (next - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else next = items.length - 1;
    items[next].focus({ preventScroll: true });
  };

  const menu = (
    <div
      className="popover info-select-menu"
      id={`${id}Menu`}
      role="listbox"
      aria-labelledby={`${id}Label`}
      data-info-select={id}
      hidden={!open}
      ref={menuRef}
      style={{ ...menuStyle, width: Math.max(200, placement.width) }}
      onKeyDown={handleMenuKeyDown}
    >
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <button
            className="info-select-option"
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={isSelected}
            data-info-select-value={option.value}
            key={option.value}
            onClick={() => choose(option.value)}
          >
            <span className="info-select-option-text">
              <span className="info-select-option-travel">{option.label}</span>
            </span>
            {isSelected ? <Icon name="ic-tabler-check-outline" className="icon info-select-check" /> : null}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="info-select" ref={rootRef} data-info-select={id} data-field-label={label}>
      <button
        ref={triggerRef}
        className="info-select-trigger"
        id={`${id}Trigger`}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}Menu`}
        aria-labelledby={`${id}Label ${id}Trigger`}
        aria-invalid={invalid}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="info-select-value">{selected?.label ?? value}</span>
        <Icon name="ic-tabler-chevron-down-outline" className="icon info-select-chevron" />
      </button>
      {createPortal(menu, document.body)}
    </div>
  );
}

interface NoteInfoModalProps {
  currentNoteId: string;
  noteTitle: string;
  metadata: DocumentMetadata;
  noteChoices: Array<{ id: string; title: string }>;
  onClose: () => void;
  onSubmit: (metadata: DocumentMetadata) => void;
}

export function NoteInfoModal({ currentNoteId, noteTitle, metadata, noteChoices, onClose, onSubmit }: NoteInfoModalProps) {
  const { busy, run } = usePendingAction();
  const [summary, setSummary] = useState(metadata.summary);
  const [kind, setKind] = useState<NoteKind>(metadata.kind);
  const [status, setStatus] = useState<NoteStatus>(metadata.status);
  const [folder, setFolder] = useState(metadata.folder ?? "");
  const [tags, setTags] = useState(metadata.tags.join(", "));
  const [reviewAfter, setReviewAfter] = useState(metadata.reviewAfter);
  const [expiresAt, setExpiresAt] = useState(metadata.expiresAt);
  const [appliesTo, setAppliesTo] = useState(metadata.appliesTo.join("\n"));
  const [sources, setSources] = useState(metadata.sources.join("\n"));
  const [supersededBy, setSupersededBy] = useState(metadata.supersededBy);
  const [error, setError] = useState("");
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const reviewRef = useRef<HTMLInputElement>(null);
  const expiresRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    summaryRef.current?.focus({ preventScroll: true });
  }, []);

  const fail = (message: string, field: string, ref: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>) => {
    setError(message);
    setInvalidField(field);
    ref.current?.focus({ preventScroll: true });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (reviewAfter.trim() && !parseIsoDate(reviewAfter.trim())) {
      fail(t("复核日期格式无效。"), "reviewAfter", reviewRef);
      return;
    }
    if (expiresAt.trim() && !parseIsoDate(expiresAt.trim())) {
      fail(t("失效日期格式无效。"), "expiresAt", expiresRef);
      return;
    }
    if (supersededBy && !noteChoices.some((choice) => choice.id === supersededBy)) {
      fail(t("请选择另一篇笔记。"), "supersededBy", summaryRef);
      return;
    }
    const folderProblem = folderInputProblem(folder);
    if (folderProblem) {
      fail(t(folderProblem), "folder", folderRef);
      return;
    }
    setInvalidField(null);
    const draft: DocumentMetadata = {
      summary: summary.trim(),
      kind,
      status,
      folder: folder.trim(),
      tags: splitTags(tags),
      appliesTo: splitLines(appliesTo),
      sources: splitLines(sources),
      reviewAfter: reviewAfter.trim(),
      expiresAt: expiresAt.trim(),
      supersededBy,
      archiveReturnLabel: metadata.archiveReturnLabel,
    };
    run(() => onSubmit(draft));
  };

  return (
    <ModalBackdrop id="infoModal" onClose={onClose} busy={busy}>
      <section
        className="app-modal info-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="infoModalTitle"
        tabIndex={-1}
        onMouseDown={stop}
      >
        <header className="info-modal-head">
          <div className="info-modal-heading">
            <h1 className="info-modal-title" id="infoModalTitle">{t("笔记信息")}</h1>
          </div>
        </header>
        <form className="info-form" id="infoForm" noValidate onSubmit={submit} data-note-title={noteTitle || t("未命名笔记")}>
          <div className="info-scroll">
            <label className="info-field" htmlFor="infoSummary">
              <span className="info-field-label">{t("摘要")}</span>
              <textarea
                ref={summaryRef}
                id="infoSummary"
                rows={2}
                maxLength={160}
                placeholder={t("一句话概括这篇笔记")}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                disabled={busy}
              />
            </label>
            <div className="info-row">
              <div className="info-field">
                <span className="info-field-label" id="infoKindLabel">{t("类型")}</span>
                <InfoSelect
                  id="infoKind"
                  label={t("类型")}
                  value={kind}
                  options={NOTE_KIND_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
                  onChange={(value) => setKind(value as NoteKind)}
                  disabled={busy}
                />
              </div>
              <div className="info-field">
                <span className="info-field-label" id="infoStatusLabel">{t("状态")}</span>
                <InfoSelect
                  id="infoStatus"
                  label={t("状态")}
                  value={status}
                  options={NOTE_STATUS_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
                  onChange={(value) => setStatus(value as NoteStatus)}
                  disabled={busy}
                />
              </div>
            </div>
            <label className="info-field" htmlFor="infoFolder">
              <span className="info-field-label">{t("文件夹")}</span>
              <input
                ref={folderRef}
                id="infoFolder"
                type="text"
                autoComplete="off"
                placeholder={t("留空则按标签映射（默认归入「草稿」）")}
                value={folder}
                aria-invalid={invalidField === "folder"}
                aria-describedby="infoFolderHint"
                onChange={(event) => setFolder(event.target.value)}
                disabled={busy}
              />
              <span className="info-field-hint" id="infoFolderHint">{t("书库按文件夹分组；输入新名称即可新建文件夹。")}</span>
            </label>
            <label className="info-field" htmlFor="infoTags">
              <span className="info-field-label">{t("标签")}</span>
              <input
                id="infoTags"
                type="text"
                autoComplete="off"
                placeholder={t("逗号分隔，如 设计原则, 可靠性")}
                value={tags}
                aria-invalid={invalidField === "tags"}
                onChange={(event) => setTags(event.target.value)}
                disabled={busy}
              />
            </label>
            <div className="info-row">
              <label className="info-field" htmlFor="infoReviewAfter">
                <span className="info-field-label">{t("复核日期")}</span>
                <DateInput
                  id="infoReviewAfter"
                  value={reviewAfter}
                  inputRef={reviewRef}
                  invalid={invalidField === "reviewAfter"}
                  onChange={setReviewAfter}
                  disabled={busy}
                />
              </label>
              <label className="info-field" htmlFor="infoExpiresAt">
                <span className="info-field-label">{t("失效日期")}</span>
                <DateInput
                  id="infoExpiresAt"
                  value={expiresAt}
                  inputRef={expiresRef}
                  invalid={invalidField === "expiresAt"}
                  onChange={setExpiresAt}
                  disabled={busy}
                />
              </label>
            </div>
            <label className="info-field" htmlFor="infoAppliesTo">
              <span className="info-field-label">{t("适用范围")}</span>
              <textarea
                id="infoAppliesTo"
                rows={2}
                placeholder={t("每行一项")}
                value={appliesTo}
                onChange={(event) => setAppliesTo(event.target.value)}
                disabled={busy}
              />
            </label>
            <label className="info-field" htmlFor="infoSources">
              <span className="info-field-label">{t("来源与依据")}</span>
              <textarea
                id="infoSources"
                rows={2}
                placeholder={t("每行一项")}
                value={sources}
                onChange={(event) => setSources(event.target.value)}
                disabled={busy}
              />
            </label>
            <div className="info-field">
              <span className="info-field-label" id="infoSupersededByLabel">{t("替代笔记")}</span>
              <InfoSelect
                id="infoSupersededBy"
                label={t("替代笔记")}
                value={supersededBy}
                options={[
                  { value: "", label: t("无") },
                  ...noteChoices
                    .filter((choice) => choice.id !== currentNoteId)
                    .map((choice) => ({ value: choice.id, label: choice.title || t("未命名笔记") })),
                ]}
                onChange={setSupersededBy}
                disabled={busy}
                invalid={invalidField === "supersededBy"}
              />
            </div>
            <p className="info-form-error" id="infoFormError" role="alert" hidden={!error}>{error}</p>
          </div>
          <div className="info-actions">
            <button className="page-action" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
            <button className={`page-action is-primary${busy ? " is-busy" : ""}`} type="submit" disabled={busy} aria-busy={busy}>
              <span>{busy ? t("正在保存信息…") : t("保存信息")}</span>
            </button>
          </div>
        </form>
      </section>
    </ModalBackdrop>
  );
}

interface TrustReviewModalProps {
  verification: VerificationRecord;
  onClose: () => void;
  onSubmit: (input: { trusted: boolean }) => void;
}

export function TrustReviewModal({ verification, onClose, onSubmit }: TrustReviewModalProps) {
  const { busy, run } = usePendingAction();
  const actionRef = useRef<HTMLButtonElement>(null);
  const trusted = verification.trust === "trusted";
  const hint = trusted
    ? t("当前为可信状态。")
    : verification.trust === "review"
      ? t("原可信状态已失效，需重新确认。")
      : t("设为可信后，才会进入默认检索。");

  useEffect(() => {
    actionRef.current?.focus({ preventScroll: true });
  }, []);

  const submit = (nextTrusted: boolean) => {
    if (busy) return;
    run(() => onSubmit({ trusted: nextTrusted }));
  };

  return (
    <ModalBackdrop id="trustReviewModal" onClose={onClose} busy={busy}>
      <section
        className="app-modal trust-review-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trustReviewTitle"
        tabIndex={-1}
        onMouseDown={stop}
      >
        <header className="trust-review-head">
          <h1 className="trust-review-title" id="trustReviewTitle">{t("信任状态")}</h1>
          <button className="modal-close-btn" type="button" disabled={busy} aria-label={t("关闭信任状态")} title={t("关闭 (Esc)")} onClick={onClose}>
            <Icon name="ic-tabler-x-outline" />
          </button>
        </header>
        <div className="trust-review-summary" id="trustReviewSummary" aria-label={t("当前信任状态")} aria-live="polite">
          <span className="trust-review-mark" aria-hidden="true">
            <Icon name={trusted ? "ic-tabler-shield-check-filled" : "ic-tabler-shield-exclamation-outline"} />
          </span>
          <div className="trust-review-status-copy">
            <strong>{trusted ? t("已可信") : t("未信任")}</strong>
            <span>{hint}</span>
          </div>
        </div>
        <div className="trust-review-actions">
          <button className="page-action" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
          {trusted ? (
            <button
              ref={actionRef}
              className={`page-action${busy ? " is-busy" : ""}`}
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={() => submit(false)}
            >
              <span>{busy ? t("正在设为未信任…") : t("设为未信任")}</span>
            </button>
          ) : (
            <button
              ref={actionRef}
              className={`page-action is-primary${busy ? " is-busy" : ""}`}
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={() => submit(true)}
            >
              <span>{busy ? t("正在设为可信…") : t("设为可信")}</span>
            </button>
          )}
        </div>
      </section>
    </ModalBackdrop>
  );
}

interface MoveModalProps {
  currentTitle: string;
  onClose: () => void;
  onSubmit: (title: string) => void;
  onToast: (message: string) => void;
}

export function MoveModal({ currentTitle, onClose, onSubmit, onToast }: MoveModalProps) {
  const { busy, run } = usePendingAction();
  const [title, setTitle] = useState(currentTitle);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const nextTitle = title.trim();
    if (!nextTitle) {
      setError(t("请填写新标题。"));
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (nextTitle === (currentTitle.trim() || "未命名笔记")) {
      onToast(t("标题没有变化"));
      onClose();
      return;
    }
    setError("");
    run(() => onSubmit(nextTitle), 380);
  };
  return (
    <ModalBackdrop id="moveModal" onClose={onClose} busy={busy}>
      <section
        className="app-modal move-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="moveModalTitle"
        tabIndex={-1}
        onMouseDown={stop}
      >
        <header className="move-head">
          <div>
            <h1 className="move-title" id="moveModalTitle">{t("重命名 / 移动")}</h1>
          </div>
          <button className="modal-close-btn" type="button" disabled={busy} aria-label={t("关闭重命名移动")} title={t("关闭 (Esc)")} onClick={onClose}>
            <Icon name="ic-tabler-x-outline" />
          </button>
        </header>
        <form className="move-form" id="moveForm" noValidate onSubmit={submit}>
          <p className="move-current">{t("当前：{title}", { title: currentTitle.trim() || t("未命名笔记") })}</p>
          <label className="info-field" htmlFor="moveTitleInput">
            <span className="info-field-label">{t("新标题")}</span>
            <input
              ref={inputRef}
              id="moveTitleInput"
              type="text"
              maxLength={120}
              autoComplete="off"
              placeholder={t("输入新标题")}
              value={title}
              aria-invalid={Boolean(error)}
              onChange={(event) => setTitle(event.target.value)}
              disabled={busy}
            />
          </label>
          <p className="move-error" id="moveError" role="alert" hidden={!error}>{error}</p>
          <div className="move-actions">
            <button className="page-action" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
            <button className={`page-action is-primary${busy ? " is-busy" : ""}`} type="submit" disabled={busy} aria-busy={busy}>
              <span>{busy ? t("正在重命名…") : t("重命名")}</span>
            </button>
          </div>
        </form>
      </section>
    </ModalBackdrop>
  );
}

interface FolderDeleteModalProps {
  folderId?: string;
  folderLabel: string;
  noteCount: number;
  onClose: () => void;
  onConfirm: () => void;
}

export function FolderDeleteModal({ folderId, folderLabel, noteCount, onClose, onConfirm }: FolderDeleteModalProps) {
  const { busy, run } = usePendingAction();
  return (
    <ModalBackdrop id="folderDeleteModal" onClose={onClose} busy={busy}>
      <section
        className="app-modal folder-delete-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="folderDeleteTitle"
        aria-describedby="folderDeleteDesc"
        tabIndex={-1}
        onMouseDown={stop}
      >
        <div className="folder-delete-head">
          <span className="folder-delete-icon" aria-hidden="true"><Icon name="ic-tabler-trash-outline" /></span>
          <h1 className="folder-delete-title" id="folderDeleteTitle">{t("删除文件夹「{folder}」？", { folder: folderDisplayName({ id: folderId, label: folderLabel }) })}</h1>
        </div>
        <p className="folder-delete-desc" id="folderDeleteDesc">
          {noteCount > 0
            ? t("{count} 篇笔记会按其余标签重新归组，文件不会被删除。", { count: noteCount })
            : t("这个文件夹里没有笔记，删除不会影响任何文件。")}
        </p>
        <div className="folder-delete-actions">
          <button className="page-action" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
          <button className={`page-action is-danger${busy ? " is-busy" : ""}`} type="button" disabled={busy} aria-busy={busy} onClick={() => run(onConfirm)}>
            <span>{busy ? t("正在删除文件夹…") : t("删除文件夹")}</span>
          </button>
        </div>
      </section>
    </ModalBackdrop>
  );
}
