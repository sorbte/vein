import { Fragment, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Icon } from "./Icon";
import { t } from "../i18n";
import type { RuntimePatrolFinding, RuntimePatrolRun } from "../lib/backend";

export interface PatrolDetailNotice {
  id: string;
  title: string;
  body: string;
  kind: string;
  time: string;
  /** Runtime notification target (`patrol:link`, `patrol:review`, …). */
  target: string;
  run?: RuntimePatrolRun | null;
}

interface PatrolDetailDialogProps {
  notice: PatrolDetailNotice | null;
  run: RuntimePatrolRun | null | undefined;
  returnFocusTo?: HTMLElement | null;
  onClose: () => void;
  onFilter: () => void;
}

function targetLabel(target: string): string {
  switch (target) {
    case "review_due":
      return t("待复核");
    case "expired":
      return t("已过期");
    case "broken_link":
      return t("断链 / 引用");
    case "index_issue":
      return t("索引");
    case "other":
      return t("其他");
    default:
      return t("巡检");
  }
}

function formatRunTime(run: RuntimePatrolRun | null | undefined, fallback: string): string {
  const raw = run?.finished_at || run?.started_at;
  if (!raw) return fallback;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return fallback;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const LinkOffIcon = () => (
  <svg
    className="icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9.5 14.5 14.5 9.5" />
    <path d="m7.6 10.5-1.8 1.8a3.2 3.2 0 0 0 4.5 4.5l1.8-1.8" />
    <path d="m16.4 13.5 1.8-1.8a3.2 3.2 0 0 0-4.5-4.5l-1.8 1.8" />
    <path d="m4 4 16 16" />
  </svg>
);

const FindingWarningIcon = () => (
  <svg
    className="icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3 2.8 19h18.4L12 3Z" />
    <path d="M12 9v4.5" />
    <path d="M12 16.5h.01" />
  </svg>
);

function FindingIcon({ finding }: { finding: RuntimePatrolFinding }) {
  return finding.target === "broken_link" ? <LinkOffIcon /> : <FindingWarningIcon />;
}

function trapTab(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab") return;
  const root = event.currentTarget;
  const focusables = Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.getClientRects().length > 0);
  if (focusables.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === root)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

export function PatrolDetailDialog({
  notice,
  run,
  returnFocusTo = null,
  onClose,
  onFilter,
}: PatrolDetailDialogProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const noticeId = notice?.id ?? null;

  useEffect(() => {
    if (!noticeId) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.requestAnimationFrame(() => {
        const preferred =
          returnFocusTo &&
          returnFocusTo !== document.body &&
          returnFocusTo !== document.documentElement &&
          document.contains(returnFocusTo) &&
          returnFocusTo.getClientRects().length > 0
            ? returnFocusTo
            : null;
        let target: HTMLElement | null = preferred;
        if (
          !target &&
          previous &&
          previous !== document.body &&
          previous !== document.documentElement &&
          document.contains(previous) &&
          previous.getClientRects().length > 0 &&
          (document.querySelector("#notificationsModal")?.contains(previous) ?? false)
        ) {
          target = previous;
        }
        if (!target) {
          const selector = `#notificationsModal [data-notice-id="${CSS.escape(noticeId)}"] .quiet-link`;
          target = document.querySelector<HTMLElement>(selector);
        }
        target?.focus({ preventScroll: true });
      });
    };
  }, [noticeId, returnFocusTo]);

  if (!notice) return null;
  const findings = run?.findings ?? [];
  const metaParts = [formatRunTime(run, notice.time), t("只读巡检")];
  if (run) {
    metaParts.push(t("共 {count} 项", { count: run.total_findings }));
    if (run.new_findings > 0) metaParts.push(t("新增 {count} 项", { count: run.new_findings }));
  } else {
    // Notifications persisted before per-notification run snapshots existed
    // have no findings detail. Keep their own title, body and time, and label
    // them as historical instead of borrowing the latest run from elsewhere.
    metaParts.push(t("历史通知"));
  }
  const summary = run?.summary?.trim() || notice.body || t("巡检已完成。");
  const stopBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };
  return (
    <div
      className="app-modal-backdrop update-app-backdrop is-secondary"
      id="patrolDetailModal"
      onMouseDown={stopBackdrop}
    >
      <section
        ref={dialogRef}
        className="app-modal patrol-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="patrolDetailTitle"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={trapTab}
      >
        <header className="app-modal-head patrol-detail-head">
          <h1 className="patrol-dialog-heading" id="patrolDetailTitle">{t("巡检详情")}</h1>
          <div className="app-modal-head-actions">
            <button
              className="modal-close-btn"
              type="button"
              aria-label={t("关闭巡检详情")}
              title={t("关闭 (Esc)")}
              onClick={onClose}
            >
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
        </header>
        <div className="patrol-detail-body">
          <div className="patrol-report-head">
            <h2 className="patrol-detail-title" id="patrolReportTitle">{notice.title}</h2>
            <p className="patrol-run-meta">
              {metaParts.map((part, index) => (
                <Fragment key={part}>
                  {index > 0 ? <span className="dot" aria-hidden="true" /> : null}
                  <span>{part}</span>
                </Fragment>
              ))}
            </p>
          </div>
          <div className="patrol-summary-band">
            <Icon name="ic-tabler-clock-check-outline" />
            <span>{summary}</span>
          </div>
          <div className="patrol-findings-head">
            <p className="patrol-section-label">{t("本次发现")}</p>
            <button className="page-action" type="button" onClick={onFilter}>
              {t("笔记筛选")}
            </button>
          </div>
          {!run ? (
            <p className="patrol-empty">{t("这条历史通知未保存逐项发现明细。")}</p>
          ) : findings.length > 0 ? (
            findings.map((finding) => (
              <article className="patrol-finding" key={finding.key}>
                <span className="patrol-finding-icon">
                  <FindingIcon finding={finding} />
                </span>
                <div className="patrol-finding-copy">
                  <div className="patrol-finding-top">
                    <h3>{finding.title}</h3>
                    <span className="patrol-finding-tag">{targetLabel(finding.target)}</span>
                  </div>
                  <p className="patrol-finding-detail">{finding.detail}</p>
                </div>
              </article>
            ))
          ) : (
            <p className="patrol-empty">{t("本次巡检没有列出具体问题。")}</p>
          )}
        </div>
        <footer className="patrol-detail-foot">
          <p>
            <Icon name="ic-tabler-lock-outline" />
            <span>{t("本次巡检未修改任何笔记或元数据。")}</span>
          </p>
          <button className="page-action" type="button" onClick={onClose}>
            {t("关闭")}
          </button>
        </footer>
      </section>
    </div>
  );
}
