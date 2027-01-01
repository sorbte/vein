import { useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, Icon } from "./Icon";
import { t, useI18n } from "../i18n";
import type { Note } from "../data/workspace";
import { folderDisplayName } from "../lib/folders";

export interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}

export function ConfirmDialog({ request, onCancel }: { request: ConfirmRequest; onCancel: () => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    confirmRef.current?.focus({ preventScroll: true });
  }, [request]);
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <section className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialogTitle" aria-describedby="dialogDesc" onMouseDown={(event) => event.stopPropagation()}>
        <h2 id="dialogTitle">{request.title}</h2>
        <p id="dialogDesc">{request.description}</p>
        <div className="dialog-actions">
          <button className="page-action" type="button" onClick={onCancel}>{t("取消")}</button>
          <button ref={confirmRef} className={`page-action${request.danger === false ? " is-primary" : " is-danger"}`} type="button" onClick={request.onConfirm}>{request.confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}

interface AiAccessModalProps {
  open: boolean;
  onClose: () => void;
}

export function AiAccessModal({ open, onClose }: AiAccessModalProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => primaryRef.current?.focus({ preventScroll: true }));
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(".ai-access-modal") || event.target.closest("#aiAccessBtn")) return;
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === dialog)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      const fallback = document.querySelector<HTMLElement>("#aiAccessBtn");
      const restore = previous?.isConnected && previous !== document.body ? previous : fallback;
      restore?.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="app-modal-backdrop" id="aiAccessModal" role="presentation">
      <section
        ref={dialogRef}
        className="app-modal ai-access-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="aiAccessTitle"
        tabIndex={-1}
      >
        <header className="ai-access-head">
          <div className="ai-access-heading">
            <h1 className="ai-access-title" id="aiAccessTitle">{t("AI 访问")}</h1>
          </div>
          <button
            className="modal-close-btn"
            type="button"
            aria-label={t("关闭 AI 访问")}
            title={t("关闭 (Esc)")}
            onClick={() => onCloseRef.current()}
          >
            <Icon name="ic-tabler-x-outline" />
          </button>
        </header>
        <div className="ai-access-body">
          <div className="ai-access-summary">
            <span className="access-orb ai-access-orb" aria-hidden="true">
              <Icon name="ic-vein-spark" />
            </span>
            <div className="ai-access-summary-copy">
              <strong className="ai-access-summary-title">{t("只读访问")}</strong>
              <p className="ai-access-summary-text">{t("AI 只能搜索和阅读。")}</p>
            </div>
          </div>
          <dl className="ai-access-facts">
            <div><dt>{t("访问入口")}</dt><dd>{t("本机 MCP")}</dd></div>
            <div><dt>{t("权限")}</dt><dd>{t("只读")}</dd></div>
          </dl>
        </div>
        <div className="ai-access-actions">
          <button ref={primaryRef} className="page-action is-primary" type="button" onClick={() => onCloseRef.current()}>
            {t("知道了")}
          </button>
        </div>
      </section>
    </div>
  );
}

interface FilterPopoverProps {
  open: boolean;
  reviewOnly: boolean;
  reviewCategory?: ReviewCategory | null;
  reviewCounts?: Partial<Record<ReviewCategory, number>>;
  position: { left: number; top: number };
  reviewCount: number;
  onChange: (reviewOnly: boolean, category?: ReviewCategory | null) => void;
}

export type ReviewCategory = "due" | "unverified" | "expired" | "inactive" | "link";

const REVIEW_CATEGORIES: Array<{ id: ReviewCategory; label: string; icon: string }> = [
  { id: "due", label: "待复核", icon: "ic-tabler-shield-exclamation-outline" },
  { id: "unverified", label: "未核实", icon: "ic-tabler-shield-plus-outline" },
  { id: "expired", label: "已过期", icon: "ic-tabler-clock-check-outline" },
  { id: "inactive", label: "非活跃", icon: "ic-tabler-folder-outline" },
  { id: "link", label: "断链/引用", icon: "ic-tabler-link-outline" },
];

export function FilterPopover({
  open,
  reviewOnly,
  reviewCategory = null,
  reviewCounts = {},
  position,
  reviewCount,
  onChange,
}: FilterPopoverProps) {
  const [subOpen, setSubOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!open) setSubOpen(false);
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    };
  }, [open]);
  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      setSubOpen(false);
      closeTimer.current = null;
    }, 180);
  };
  if (!open) return null;
  return (
    <section
      className="popover workspace-filter-pop"
      id="workspaceFilterPop"
      role="menu"
      aria-label={t("筛选笔记")}
      style={{ left: position.left, top: position.top }}
      onPointerLeave={scheduleClose}
    >
      <div className="filter-pop-group" role="group" aria-labelledby="workspaceFilterLabel">
        <span className="filter-pop-label" id="workspaceFilterLabel">{t("筛选笔记")}</span>
        <button className={`filter-pop-item${!reviewOnly ? " is-selected" : ""}`} type="button" role="menuitemradio" aria-checked={!reviewOnly} onClick={() => onChange(false)}>
          <Icon name="ic-tabler-menu-outline" />
          <span className="filter-pop-text">{t("全部笔记")}</span>
          <Icon name="ic-tabler-check-outline" className="icon filter-pop-check" />
        </button>
        <button
          className={`filter-pop-item${reviewOnly ? " is-selected" : ""}`}
          id="workspaceReviewOption"
          type="button"
          role="menuitemradio"
          aria-checked={reviewOnly}
          aria-haspopup="menu"
          aria-expanded={subOpen}
          aria-controls="workspaceReviewPop"
          onPointerEnter={() => {
            cancelClose();
            setSubOpen(true);
          }}
          onFocus={() => setSubOpen(true)}
          onClick={() => setSubOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              cancelClose();
              setSubOpen(true);
            }
          }}
        >
          <Icon name="ic-tabler-list-check-outline" />
          <span className="filter-pop-text">{t("仅显示评审")}</span>
          <span className="filter-pop-count" aria-label={t("{count} 篇笔记", { count: reviewCount })}>{reviewCount}</span>
          <Icon name="ic-tabler-check-outline" className="icon filter-pop-check" />
        </button>
      </div>
      <div
        className="popover filter-sub-pop"
        id="workspaceReviewPop"
        role="menu"
        aria-labelledby="workspaceReviewFilterLabel"
        hidden={!subOpen}
        onPointerEnter={cancelClose}
        onPointerLeave={scheduleClose}
      >
        <span className="filter-pop-label" id="workspaceReviewFilterLabel">{t("评审显示分类")}</span>
        <div className="filter-pop-group" role="group" aria-labelledby="workspaceReviewFilterLabel">
          {REVIEW_CATEGORIES.map((category) => (
            <button
              className={`filter-pop-item${reviewOnly && reviewCategory === category.id ? " is-selected" : ""}`}
              type="button"
              role="menuitemradio"
              aria-checked={reviewOnly && reviewCategory === category.id}
              key={category.id}
              onClick={() => {
                cancelClose();
                setSubOpen(false);
                onChange(true, category.id);
              }}
            >
              <Icon name={category.icon} />
              <span className="filter-pop-text">{t(category.label)}</span>
              <span className="filter-pop-count" data-filter-count={category.id}>{reviewCounts[category.id] ?? 0}</span>
              <Icon name="ic-tabler-check-outline" className="icon filter-pop-check" />
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export function Toast({ message, action }: { message: string; action?: ToastAction | null }) {
  if (!message) return null;
  if (!action) {
    return <div className="toast is-visible" id="toast" role="status" aria-live="polite">{message}</div>;
  }
  return (
    <div className="toast is-visible has-action" id="toast" role="status" aria-live="polite">
      <span className="toast-message">{message}</span>
      <button className="toast-action" type="button" onClick={action.onClick}>{action.label}</button>
    </div>
  );
}

interface ArchiveGroupMetadata {
  archiveReturnLabel?: string;
  folder?: string;
  tags?: string[];
}

export function ArchiveModal({
  notes,
  metadata,
  folders,
  onClose,
  onUnarchive,
  onDelete,
}: {
  notes: Note[];
  metadata?: Readonly<Record<string, ArchiveGroupMetadata>>;
  folders?: ReadonlyArray<{ id?: string; label: string }>;
  onClose: () => void;
  onUnarchive: (id: string) => void;
  onDelete: (ids: string[]) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { locale } = useI18n();
  const folderIdByLabel = useMemo(
    () => new Map((folders ?? []).map((folder) => [folder.label.trim(), folder.id] as const)),
    [folders],
  );
  const displayFolderLabel = (label: string) =>
    folderDisplayName({ id: folderIdByLabel.get(label.trim()), label });
  const ids = notes.map((note) => note.id).join("|");
  useEffect(() => {
    setSelected((previous) => {
      const valid = new Set(previous);
      for (const id of [...valid]) if (!notes.some((note) => note.id === id)) valid.delete(id);
      return valid.size === previous.size ? previous : valid;
    });
    // `ids` is a stable signature of note membership.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  const groups = useMemo(() => {
    const result: Array<{ label: string; notes: Note[] }> = [];
    const folderOrder = new Map(
      (folders ?? []).map((folder, index) => [folder.label.trim(), index] as const),
    );
    for (const note of notes) {
      const noteMeta = metadata?.[note.id];
      // Mirror the archive prototype's fallback order. metadata.folder is an
      // explicit label persisted by the native backend; it only helps after a
      // restart when the UI-only archiveReturnLabel and first tag are absent.
      const label =
        [
          noteMeta?.archiveReturnLabel,
          noteMeta?.tags?.[0],
          noteMeta?.folder,
          note.tag,
        ]
          .map((value) => (value ?? "").trim())
          .find(Boolean) ?? t("未分组");
      let group = result.find((item) => item.label === label);
      if (!group) {
        group = { label, notes: [] };
        result.push(group);
      }
      group.notes.push(note);
    }
    for (const group of result) group.notes.sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"));
    return result.sort((left, right) => {
      const leftIndex = folderOrder.get(left.label);
      const rightIndex = folderOrder.get(right.label);
      const leftOrder = leftIndex === undefined ? Number.MAX_SAFE_INTEGER : leftIndex;
      const rightOrder = rightIndex === undefined ? Number.MAX_SAFE_INTEGER : rightIndex;
      return leftOrder - rightOrder || left.label.localeCompare(right.label, "zh-Hans-CN");
    });
  }, [folders, metadata, notes, locale]);
  const selectedCount = selected.size;
  const allSelected = notes.length > 0 && selectedCount === notes.length;
  const toggleOne = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleGroup = (group: { label: string; notes: Note[] }) =>
    setSelected((previous) => {
      const next = new Set(previous);
      const every = group.notes.every((note) => next.has(note.id));
      for (const note of group.notes) {
        if (every) next.delete(note.id);
        else next.add(note.id);
      }
      return next;
    });
  const unarchiveSelected = () => {
    const chosen = notes.filter((note) => selected.has(note.id)).map((note) => note.id);
    if (!chosen.length) return;
    for (const id of chosen) onUnarchive(id);
    setSelected(new Set());
  };
  const deleteSelected = () => {
    const chosen = notes.filter((note) => selected.has(note.id)).map((note) => note.id);
    if (!chosen.length) return;
    onDelete(chosen);
  };
  return (
    <div className="app-modal-backdrop" id="archiveModal" onMouseDown={onClose}>
      <section className="app-modal archive-modal" role="dialog" aria-modal="true" aria-labelledby="archiveModalTitle" tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>
        <header className="app-modal-head archive-modal-head">
          <div className="info-modal-heading">
            <h1 className="info-modal-title" id="archiveModalTitle">{t("归档")}</h1>
            <p className="info-modal-lead" id="archiveModalLead">{t("关闭标签并移出工作区，可随时取消归档。")}</p>
          </div>
          <button className="modal-close-btn" type="button" aria-label={t("关闭归档")} title={t("关闭 (Esc)")} onClick={onClose}><Icon name="ic-tabler-x-outline" /></button>
        </header>
        <div className="archive-toolbar">
          <p id="archiveSummary" aria-live="polite">
            {notes.length
              ? `${t("已归档 {count} 篇", { count: notes.length })}${selectedCount ? ` · ${t("已选 {count} 篇", { count: selectedCount })}` : ""}`
              : t("暂无归档笔记")}
          </p>
          <button className="page-action" id="archiveSelectAllBtn" type="button" disabled={notes.length === 0} aria-pressed={allSelected} onClick={() => setSelected(allSelected ? new Set() : new Set(notes.map((note) => note.id)))}>
            {allSelected ? t("取消全选") : t("全选")}
          </button>
        </div>
        <div className="archive-scroll" id="archiveScroll">
          <div className="archive-tree" id="archiveTree" role="region" aria-label={t("归档文件树")}>
            {notes.length === 0 ? (
              <div className="archive-empty" id="archiveEmpty">
                <span className="archive-empty-icon" aria-hidden="true"><Icon name="ic-vein-archive-outline" /></span>
                <strong>{t("还没有归档笔记")}</strong>
                <span>{t("归档后的笔记会出现在这里。")}</span>
              </div>
            ) : (
              groups.map((group) => {
                const selectedInGroup = group.notes.filter((note) => selected.has(note.id)).length;
                const displayLabel = displayFolderLabel(group.label);
                const groupState: "true" | "false" | "mixed" =
                  selectedInGroup === 0 ? "false" : selectedInGroup === group.notes.length ? "true" : "mixed";
                return (
                  <section className="archive-group" aria-labelledby={`archiveGroup-${group.label}`} key={group.label}>
                    <div className="archive-folder">
                      <Icon name="ic-tabler-folder-outline" className="icon archive-folder-icon" />
                      <span className="archive-folder-name" id={`archiveGroup-${group.label}`}>{displayLabel}</span>
                      <span className="archive-folder-count">{group.notes.length}</span>
                      <button
                        className="task-box archive-check archive-folder-check"
                        type="button"
                        role="checkbox"
                        aria-checked={groupState}
                        aria-label={t("选择文件夹「{folder}」中的 {count} 篇归档笔记", {
                          folder: displayLabel,
                          count: group.notes.length,
                        })}
                        onClick={() => toggleGroup(group)}
                      >
                        <CheckIcon />
                      </button>
                    </div>
                    <div className="archive-group-notes">
                      {group.notes.map((note) => {
                        const active = selected.has(note.id);
                        const title = note.title.trim() || t("未命名笔记");
                        return (
                          <div className={`archive-note-row${active ? " is-selected" : ""}`} key={note.id}>
                            <div className="archive-note-copy"><span className="archive-note-title">{title}</span></div>
                            <button
                              className="task-box archive-check"
                              type="button"
                              role="checkbox"
                              aria-checked={active}
                              aria-label={t("选择归档笔记《{title}》", { title })}
                              onClick={() => toggleOne(note.id)}
                            >
                              <CheckIcon />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })
            )}
          </div>
        </div>
        <footer className="archive-actions">
          <button className="page-action" id="archiveUnarchiveBtn" type="button" disabled={selectedCount === 0} onClick={unarchiveSelected}>
            {selectedCount ? t("取消归档所选（{count}）", { count: selectedCount }) : t("取消归档所选")}
          </button>
          <button className="page-action is-danger" id="archiveDeleteBtn" type="button" disabled={selectedCount === 0} onClick={deleteSelected}>
            {selectedCount ? t("删除所选（{count}）", { count: selectedCount }) : t("删除所选")}
          </button>
        </footer>
      </section>
    </div>
  );
}
