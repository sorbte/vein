import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { t } from "../i18n";
import type { UpdaterController } from "../lib/useUpdater";
import {
  formatLastChecked,
  formatUpdateBytes,
  updateChannelLabel,
  updateErrorTitle,
} from "../lib/updateDisplay";

function useDialogFocus(open: boolean, dialogRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.requestAnimationFrame(() => {
        const fallback = document.getElementById("appMenuBtn");
        const usablePrevious =
          previous &&
          previous !== document.body &&
          previous !== document.documentElement &&
          document.contains(previous) &&
          previous.getClientRects().length > 0
            ? previous
            : null;
        const target = usablePrevious ?? fallback;
        target?.focus({ preventScroll: true });
      });
    };
  }, [open, dialogRef]);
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

const RefreshIcon = () => (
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
    <path d="M20 11a8 8 0 1 0-2.35 6.1" />
    <path d="M20 4v7h-7" />
  </svg>
);

const AlertIcon = () => (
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
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.2" />
    <path d="M12 16.2h.01" />
  </svg>
);

export function AppMenuButton({
  version,
  onCheckUpdates,
  onOpenAbout,
}: {
  version: string;
  onCheckUpdates: () => void;
  onOpenAbout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 8, top: 42 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const positionPopover = () => {
    const button = buttonRef.current;
    const popover = popoverRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const width = popover?.offsetWidth || 244;
    const height = popover?.offsetHeight || 84;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
    setPosition({ left, top });
  };

  useLayoutEffect(() => {
    if (!open) return;
    positionPopover();
    const first = popoverRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus({ preventScroll: true });
    };
    const closeOnResize = () => setOpen(false);
    document.addEventListener("pointerdown", closeOnOutside, true);
    window.addEventListener("keydown", closeOnKey, true);
    window.addEventListener("resize", closeOnResize);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside, true);
      window.removeEventListener("keydown", closeOnKey, true);
      window.removeEventListener("resize", closeOnResize);
    };
  }, [open]);

  const activate = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <>
      <button
        ref={buttonRef}
        className={`app-menu-btn${open ? " is-open" : ""}`}
        id="appMenuBtn"
        type="button"
        aria-label={t("应用菜单")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="appMenuPopover"
        title={t("应用菜单：检查更新、关于知脉")}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="ic-tabler-dots-outline" />
      </button>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              className="app-menu-popover"
              id="appMenuPopover"
              role="menu"
              aria-label={t("应用菜单")}
              style={{ left: position.left, top: position.top }}
            >
              <button
                className="app-menu-item"
                type="button"
                role="menuitem"
                onClick={() => activate(onCheckUpdates)}
              >
                <RefreshIcon />
                <span>{t("检查更新…")}</span>
              </button>
              <button
                className="app-menu-item"
                type="button"
                role="menuitem"
                onClick={() => activate(onOpenAbout)}
              >
                <Icon name="ic-tabler-info-circle-outline" />
                <span>{t("关于知脉")}</span>
                <span className="app-menu-note">v{version}</span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export function AboutDialog({
  open,
  version,
  onClose,
}: {
  open: boolean;
  version: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useDialogFocus(open, dialogRef);
  if (!open) return null;
  const stopBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };
  return (
    <div className="app-modal-backdrop update-app-backdrop" id="aboutModal" onMouseDown={stopBackdrop}>
      <section
        ref={dialogRef}
        className="app-modal about-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="aboutTitle"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={trapTab}
      >
        <header className="app-modal-head about-head">
          <h1 className="about-heading" id="aboutTitle">{t("关于知脉")}</h1>
          <div className="app-modal-head-actions">
            <button
              className="modal-close-btn"
              type="button"
              aria-label={t("关闭关于知脉")}
              title={t("关闭 (Esc)")}
              onClick={onClose}
            >
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
        </header>
        <div className="about-body">
          <div className="about-hero">
            <p className="about-wordmark">
              <span className="about-name">知脉</span>
              <span className="about-name-en">Vein</span>
            </p>
            <span className="about-accent" aria-hidden="true" />
            <p className="about-tagline">{t("本地优先的 Markdown 个人知识库")}</p>
          </div>
          <dl className="about-facts">
            <div>
              <dt>{t("版本")}</dt>
              <dd><span className="about-version-pill">v{version}</span></dd>
            </div>
            <div>
              <dt>GitHub</dt>
              <dd>
                <a
                  className="about-repo"
                  href="https://github.com/sorbte/vein"
                  target="_blank"
                  rel="noopener"
                >
                  <span>sorbte/vein</span>
                  <Icon name="ic-tabler-external-link-outline" />
                </a>
              </dd>
            </div>
          </dl>
        </div>
      </section>
    </div>
  );
}

export function UpdateDialog({ controller }: { controller: UpdaterController }) {
  const dialogRef = useRef<HTMLElement>(null);
  const open = controller.dialogOpen;
  useDialogFocus(open, dialogRef);
  if (!open) return null;
  const { status, checking, installing, autoDownloading } = controller;
  const phase = installing
    ? "installing"
    : checking || !status || status.status === "idle" || status.status === "checking"
      ? "checking"
      : status.status;
  const release = status?.release ?? null;
  const close = controller.closeDialog;
  const stopBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) close();
  };
  const progress = status?.progress ?? { downloadedBytes: 0, totalBytes: 0, percent: 0 };
  const percent = Math.max(0, Math.min(100, progress.percent));
  const channelLabel = updateChannelLabel(status?.channel ?? "preview");
  const isAutoDownload = autoDownloading && phase === "downloading";
  const notes = release?.notes ?? [];
  const metaParts = release
    ? [
        `v${release.version}`,
        release.publishedAt ? t("{date} 发布", { date: release.publishedAt }) : "",
        release.assetSize > 0
          ? t("安装包{size}", { size: formatUpdateBytes(release.assetSize) })
          : "",
      ].filter(Boolean)
    : [];

  return (
    <div
      className="app-modal-backdrop update-app-backdrop"
      id="updateModal"
      onMouseDown={stopBackdrop}
    >
      <section
        ref={dialogRef}
        className="app-modal update-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="updateDialogTitle"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={trapTab}
      >
        <header className="update-head">
          <div>
            <h1 className="update-head-title" id="updateDialogTitle">{t("软件更新")}</h1>
          </div>
          <div className="update-head-actions">
            <span className="update-channel-label">{channelLabel}</span>
            <button
              className="modal-close-btn"
              type="button"
              aria-label={t("关闭更新窗口")}
              title={t("关闭 (Esc)")}
              onClick={close}
            >
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
        </header>
        <div className="update-body">
          {phase === "checking" ? (
            <div className="update-state update-state-centered">
              <span className="update-state-icon is-busy">
                <span className="update-spinner" aria-hidden="true" />
              </span>
              <h2 className="update-state-title">{t("正在检查更新…")}</h2>
              <p className="update-state-copy">
                {t("正在连接 GitHub Releases，仅读取版本与安装包信息。")}
              </p>
            </div>
          ) : null}

          {phase === "up_to_date" && status ? (
            <div className="update-state update-state-centered">
              <span className="update-state-icon">
                <Icon name="ic-tabler-circle-check-outline" />
              </span>
              <h2 className="update-state-title">{t("已是最新版本")}</h2>
              <p className="update-state-copy">
                {status.channel === "production"
                  ? t("v{version} 是当前正式版的最新版本。", { version: status.currentVersion })
                  : t("v{version} 是当前预览版的最新版本。", { version: status.currentVersion })}
                <br />
                {t("上次检查：{time}", { time: formatLastChecked(status.lastCheckedAt) })}
              </p>
            </div>
          ) : null}

          {phase === "available" && status && release ? (
            <div className="update-state">
              <div className="update-release-meta">
                {metaParts.map((part, index) => (
                  <Fragment key={part}>
                    {index > 0 ? <span className="dot" aria-hidden="true" /> : null}
                    <span>{part}</span>
                  </Fragment>
                ))}
              </div>
              {notes.length > 0 ? (
                <div className="update-notes">
                  <h3>{t("本次更新")}</h3>
                  <ul>
                    {notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="update-inline-callout">
                <Icon name="ic-tabler-info-circle-outline" />
                <span>
                  {status.autoUpdate
                    ? t("已开启自动更新；检测到新版本后会自动下载。")
                    : t("自动更新未开启。点击“下载更新”后开始下载，也可以在“更新与关于”中开启自动更新。")}
                </span>
              </div>
            </div>
          ) : null}

          {phase === "downloading" && status && release ? (
            <div className="update-state">
              <h2 className="update-state-title">
                {isAutoDownload
                  ? t("正在后台下载 {version}", { version: release.version })
                  : t("正在下载 {version}", { version: release.version })}
              </h2>
              <p className="update-state-copy">
                {isAutoDownload
                  ? t("已按“自动更新”设置在后台下载。你可以继续使用知脉，下载完成后会提示重启安装。")
                  : t("下载在后台进行，完成后会校验 SHA-256。关闭窗口不会中断下载。")}
              </p>
              <div className="update-progress-block">
                <div className="update-progress-head">
                  <span>
                    {isAutoDownload
                      ? t("后台下载中")
                      : t("{version} · 下载中", { version: release.version })}
                  </span>
                  <strong>{percent}%</strong>
                </div>
                <div
                  className="update-progress-track"
                  role="progressbar"
                  aria-label={t("下载更新")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <div
                    className="update-progress-fill"
                    style={{ width: `${percent}%` } as CSSProperties}
                  />
                </div>
              </div>
              <div className="update-inline-callout">
                <Icon name="ic-tabler-info-circle-outline" />
                <span>
                  {isAutoDownload
                    ? t("自动更新会检查、下载并校验安装包，但不会自动安装或重启。")
                    : t("不会自动安装或重启；下载完成后由你选择何时安装。")}
                </span>
              </div>
            </div>
          ) : null}

          {phase === "ready" && release ? (
            <div className="update-state update-state-centered">
              <span className="update-state-icon">
                <Icon name="ic-tabler-circle-check-outline" />
              </span>
              <h2 className="update-state-title">{t("更新已下载并通过校验")}</h2>
              <p className="update-state-copy">
                {t("{version} 已准备就绪。安装将重启知脉，当前笔记会先保存。", {
                  version: release.version,
                })}
              </p>
              <div className="update-verify-card">
                <Icon name="ic-tabler-shield-check-outline" />
                <div>
                  <span>{t("SHA-256 校验通过")}</span>
                  <small>{t("安装包与官方发布清单一致")}</small>
                </div>
              </div>
            </div>
          ) : null}

          {phase === "installing" ? (
            <div className="update-state update-state-centered">
              <span className="update-state-icon is-busy">
                <span className="update-spinner" aria-hidden="true" />
              </span>
              <h2 className="update-state-title">{t("正在启动安装程序…")}</h2>
              <p className="update-state-copy">
                {t("知脉即将退出，随后由安装程序完成更新。")}
                <br />
                {t("Windows 会自动卸载旧版本、在原位置安装新版本并重新打开知脉；其他系统请按安装流程完成更新后重新打开。")}
              </p>
            </div>
          ) : null}

          {phase === "error" && status ? (
            <div className="update-state update-state-centered">
              <span className="update-state-icon"><AlertIcon /></span>
              <h2 className="update-state-title">{updateErrorTitle(status.errorStage)}</h2>
              <div className="update-error-detail" role="alert">
                {status.error ?? t("更新过程中发生错误，请稍后重试。")}
              </div>
            </div>
          ) : null}
        </div>
        <footer className="update-actions">
          {phase === "checking" ? (
            <button className="page-action" type="button" onClick={close}>
              {t("取消")}
            </button>
          ) : null}
          {phase === "up_to_date" ? (
            <>
              <button className="page-action" type="button" onClick={close}>
                {t("关闭")}
              </button>
              <button className="page-action is-primary" type="button" onClick={controller.openCheck}>
                {t("再次检查")}
              </button>
            </>
          ) : null}
          {phase === "available" ? (
            <>
              <button className="page-action" type="button" onClick={close}>
                {t("稍后提醒")}
              </button>
              <button className="page-action is-primary" type="button" onClick={controller.downloadNow}>
                {t("下载更新")}
              </button>
            </>
          ) : null}
          {phase === "downloading" ? (
            <button className="page-action" type="button" onClick={controller.cancelDownload}>
              {t("取消下载")}
            </button>
          ) : null}
          {phase === "ready" ? (
            <>
              <button className="page-action" type="button" onClick={close}>
                {t("稍后安装")}
              </button>
              <button className="page-action is-primary" type="button" onClick={controller.installNow}>
                {t("重启并安装")}
              </button>
            </>
          ) : null}
          {phase === "installing" ? (
            <span className="update-action-note">{t("正在准备退出知脉…")}</span>
          ) : null}
          {phase === "error" ? (
            <>
              <button className="page-action" type="button" onClick={close}>
                {t("关闭")}
              </button>
              <button className="page-action is-primary" type="button" onClick={controller.retry}>
                {t("重试")}
              </button>
            </>
          ) : null}
        </footer>
      </section>
    </div>
  );
}
