import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { minimizeWindow, onTrayQuitRequested, quitApplication } from "../lib/desktop";
import {
  onboardingContext,
  onboardingOpenVault,
  onboardingRetryVault,
  vaultPickFolder,
  vaultProbe,
  type OnboardingMode,
  type VaultProbe,
} from "../lib/backend";
import { useI18n } from "../i18n";

type OnboardingPhase = "loading" | "fatal" | OnboardingMode;

const THEME_STORAGE_KEY = "vein.desktop.theme";

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function applyOnboardingTheme(): void {
  let preference = "system";
  try {
    preference = window.localStorage.getItem(THEME_STORAGE_KEY) || "system";
  } catch {
    preference = "system";
  }
  const resolved =
    preference === "dark" || preference === "light"
      ? preference
      : window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", resolved);
}

export default function OnboardingApp() {
  const { locale, t } = useI18n();
  const [phase, setPhase] = useState<OnboardingPhase>("loading");
  const [path, setPath] = useState("");
  const [probe, setProbe] = useState<VaultProbe | null>(null);
  const [fatalError, setFatalError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const disposedRef = useRef(false);

  useEffect(() => {
    document.title = t("知脉 · Vein");
  }, [locale]);

  async function loadContext(): Promise<void> {
    setPhase("loading");
    setFatalError("");
    setNotice("");
    try {
      const context = await onboardingContext();
      if (disposedRef.current) return;
      setPath(context.path);
      setProbe(context.probe);
      setPhase(context.mode);
    } catch (error) {
      if (disposedRef.current) return;
      setFatalError(messageOf(error));
      setPhase("fatal");
    }
  }

  useEffect(() => {
    disposedRef.current = false;
    applyOnboardingTheme();
    void loadContext();
    let disposeTray: (() => void) | undefined;
    let cancelled = false;
    void onTrayQuitRequested(() => {
      void quitApplication();
    }).then((dispose) => {
      if (cancelled) dispose();
      else disposeTray = dispose;
    });
    return () => {
      disposedRef.current = true;
      cancelled = true;
      disposeTray?.();
    };
    // Mount-only: the onboarding window lives for one setup session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const kind = probe?.kind ?? "unavailable";
  const isRecovery = phase === "recovery";
  const canSubmit =
    phase === "choose" && (kind === "new" || kind === "existing") && !busy && !picking;

  async function chooseFolder(): Promise<void> {
    if (busy || picking) return;
    setPicking(true);
    setNotice("");
    try {
      const picked = await vaultPickFolder(path || null);
      if (!picked || disposedRef.current) return;
      const nextProbe = await vaultProbe(picked);
      if (disposedRef.current) return;
      setPath(nextProbe.path);
      setProbe(nextProbe);
      setPhase("choose");
    } catch (error) {
      if (!disposedRef.current) setNotice(messageOf(error));
    } finally {
      if (!disposedRef.current) setPicking(false);
    }
  }

  async function submit(): Promise<void> {
    if (busy || picking) return;
    if (phase === "recovery") {
      setBusy(true);
      setNotice("");
      try {
        await onboardingRetryVault(path);
      } catch (error) {
        if (!disposedRef.current) {
          setBusy(false);
          setNotice(messageOf(error));
        }
      }
      return;
    }
    if (!canSubmit) return;
    setBusy(true);
    setNotice("");
    try {
      await onboardingOpenVault(path);
    } catch (error) {
      if (!disposedRef.current) {
        setBusy(false);
        setNotice(messageOf(error));
      }
    }
  }

  const primaryLabel = isRecovery
    ? t("重试")
    : kind === "existing"
      ? t("打开这个笔记库")
      : t("创建并打开笔记库");
  const primaryDisabled = isRecovery ? busy || picking : !canSubmit;

  return (
    <div className="onboarding-root">
      <header className="onboarding-titlebar" data-tauri-drag-region>
        <span className="onboarding-titlebar-drag" data-tauri-drag-region aria-hidden="true" />
        <span className="onboarding-window-controls">
          <button
            className="onboarding-window-control"
            type="button"
            aria-label={t("最小化")}
            title={t("最小化")}
            onClick={() => void minimizeWindow()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 12h12" />
            </svg>
          </button>
          <button
            className="onboarding-window-control is-close"
            type="button"
            aria-label={t("关闭")}
            title={t("关闭")}
            onClick={() => void quitApplication()}
          >
            <Icon name="ic-tabler-x-outline" />
          </button>
        </span>
      </header>

      <main className="onboarding-body">
        {phase === "loading" ? (
          <div className="onboarding-center-state" role="status">
            {t("正在准备首次设置…")}
          </div>
        ) : phase === "fatal" ? (
          <div className="onboarding-center-state onboarding-fatal">
            <h1 className="onboarding-heading">{t("无法读取首次设置")}</h1>
            <p className="onboarding-lead" role="alert">
              {fatalError || t("请稍后重试。")}
            </p>
            <button className="onboarding-button outline" type="button" onClick={() => void loadContext()}>
              <Icon name="ic-tabler-repeat-outline" />
              <span>{t("重新尝试")}</span>
            </button>
          </div>
        ) : (
          <>
            <div className="onboarding-content">
              {phase === "recovery" ? (
                <>
                  <div className="onboarding-recovery-head">
                    <span className="onboarding-recovery-icon" aria-hidden="true">
                      <Icon name="ic-tabler-folder-outline" />
                    </span>
                    <h1 className="onboarding-heading">{t("找不到笔记库")}</h1>
                  </div>
                  <p className="onboarding-lead">{t("之前的位置现在无法访问。")}</p>
                  <div className="onboarding-old-path">
                    <span className="onboarding-path-icon" aria-hidden="true">
                      <Icon name="ic-tabler-folder-outline" />
                    </span>
                    <code className="onboarding-path-text">{path}</code>
                    <span className="onboarding-unavailable-tag">{t("无法访问")}</span>
                    <button
                      className="onboarding-button outline"
                      data-size="small"
                      type="button"
                      disabled={busy || picking}
                      onClick={() => void chooseFolder()}
                    >
                      <Icon name="ic-tabler-folder-open-outline" />
                      <span>{t("选择其他位置…")}</span>
                    </button>
                  </div>
                  <p className="onboarding-recovery-note">
                    <Icon name="ic-tabler-info-circle-outline" />
                    <span>{t("原文件不会被改动，也不会自动新建空库。")}</span>
                  </p>
                  <div className="onboarding-facts">
                    <span className="onboarding-facts-label">{t("可以尝试")}</span>
                    <ul className="onboarding-facts-list">
                      <li>
                        <span>{t("重新连接外接盘或找到移动后的文件夹，再点「重试」。")}</span>
                      </li>
                      <li>
                        <span>{t("也可以选择其他位置，打开另一个笔记库。")}</span>
                      </li>
                    </ul>
                  </div>
                </>
              ) : (
                <>
                  <span className="onboarding-kicker">{t("开始使用")}</span>
                  <h1 className="onboarding-heading">{t("选择笔记库位置")}</h1>
                  <p className="onboarding-lead">
                    {t("笔记以 Markdown 文件保存，之后可在设置中更改。")}
                  </p>
                  <div className="onboarding-form">
                    <div className="onboarding-path-row">
                      <span className="onboarding-path-icon" aria-hidden="true">
                        <Icon name="ic-tabler-folder-outline" />
                      </span>
                      <code className="onboarding-path-text">{path}</code>
                      <button
                        className="onboarding-button outline"
                        data-size="small"
                        type="button"
                        disabled={busy || picking}
                        onClick={() => void chooseFolder()}
                      >
                        <Icon name="ic-tabler-folder-open-outline" />
                        <span>{t("选择文件夹…")}</span>
                      </button>
                    </div>
                    <div
                      className={`onboarding-status${kind === "nonEmpty" || kind === "unavailable" ? " is-error" : ""}`}
                      role="status"
                    >
                      <span className="onboarding-status-icon" aria-hidden="true">
                        <Icon
                          name={
                            kind === "existing"
                              ? "ic-tabler-circle-check-outline"
                              : kind === "new"
                                ? "ic-tabler-folder-plus"
                                : "ic-tabler-info-circle-outline"
                          }
                        />
                      </span>
                      <div className="onboarding-status-copy">
                        {kind === "new" ? (
                          <>
                            <strong>{t("新笔记库")}</strong>
                            <span>{t("还没有笔记库，可以直接创建。")}</span>
                          </>
                        ) : kind === "existing" ? (
                          <>
                            <strong>{t("已有笔记库 · {count} 篇笔记", { count: probe?.noteCount ?? 0 })}</strong>
                            <span>{t("直接打开，不移动、不覆盖原文件。")}</span>
                          </>
                        ) : kind === "nonEmpty" ? (
                          <>
                            <strong>{t("此文件夹不是空的，也不是知脉笔记库")}</strong>
                            <span>{t("请选择空文件夹，或选择已有知脉笔记库所在的文件夹。")}</span>
                          </>
                        ) : (
                          <>
                            <strong>{t("无法访问这个文件夹")}</strong>
                            <span>{probe?.message || t("请选择其他文件夹。")}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  {kind === "new" || kind === "existing" ? (
                    <div className="onboarding-facts">
                      <span className="onboarding-facts-label">
                        {kind === "new" ? t("将创建") : t("已包含")}
                      </span>
                      <ul className="onboarding-facts-list">
                        <li>
                          <code className="onboarding-facts-path">notes/</code>
                          <span>{t("笔记原文件")}</span>
                        </li>
                        <li>
                          <code className="onboarding-facts-path">.vein/</code>
                          <span>{t("附件与库内配置")}</span>
                        </li>
                      </ul>
                    </div>
                  ) : (
                    <div className="onboarding-facts">
                      <span className="onboarding-facts-label">{t("说明")}</span>
                      <p className="onboarding-facts-text">
                        {kind === "nonEmpty"
                          ? t("知脉不会向含有其他文件的文件夹写入笔记库内容，以免覆盖或混入你的文件。")
                          : t("请确认该文件夹存在并且可以读取，然后再试。")}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
            <footer className="onboarding-footer">
              {notice ? (
                <span className="onboarding-footer-notice" role="alert" title={notice}>
                  <Icon name="ic-tabler-info-circle-outline" />
                  <span>{notice}</span>
                </span>
              ) : (
                <span className="onboarding-privacy">
                  <Icon name="ic-tabler-shield-check-outline" />
                  <span>{t("笔记仅保存在本机，不上传云端")}</span>
                </span>
              )}
              <button
                className="onboarding-button primary"
                data-size="large"
                type="button"
                disabled={primaryDisabled}
                aria-busy={busy}
                onClick={() => void submit()}
              >
                {isRecovery ? <Icon name="ic-tabler-repeat-outline" /> : null}
                <span>{primaryLabel}</span>
                {isRecovery ? null : <Icon name="ic-tabler-chevron-right-outline" />}
              </button>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
