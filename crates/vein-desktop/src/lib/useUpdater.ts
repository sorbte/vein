import { useEffect, useRef, useState } from "react";
import { t } from "../i18n/core.ts";
import { usesNativeBackend, type UpdateStateDto } from "./backend";
import { autoCheckDue } from "./updateDisplay";
import { updaterApiFor, type UpdaterApi } from "./updaterClient";

export interface UpdaterController {
  status: UpdateStateDto | null;
  checking: boolean;
  installing: boolean;
  autoDownloading: boolean;
  autoUpdate: boolean;
  dialogOpen: boolean;
  aboutOpen: boolean;
  openAbout: () => void;
  closeAbout: () => void;
  openCheck: () => void;
  closeDialog: () => void;
  downloadNow: () => void;
  cancelDownload: () => void;
  installNow: () => void;
  retry: () => void;
  toggleAutoUpdate: () => Promise<void>;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return t("未知错误");
  }
}

function localErrorState(previous: UpdateStateDto | null, stage: string, message: string): UpdateStateDto {
  return {
    status: "error",
    currentVersion: previous?.currentVersion ?? "0.1.0",
    channel: previous?.channel ?? "preview",
    autoUpdate: previous?.autoUpdate ?? false,
    lastCheckedAt: previous?.lastCheckedAt ?? null,
    release: null,
    progress: { downloadedBytes: 0, totalBytes: 0, percent: 0 },
    error: message,
    errorStage: stage as UpdateStateDto["errorStage"],
    verified: false,
  };
}

export function useUpdater(
  onToast: (message: string) => void,
  beforeInstall?: () => Promise<boolean>,
): UpdaterController {
  const apiRef = useRef<UpdaterApi | null>(null);
  if (!apiRef.current) apiRef.current = updaterApiFor(usesNativeBackend());
  const api = apiRef.current;
  const [status, setStatus] = useState<UpdateStateDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [autoDownloading, setAutoDownloading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  const statusRef = useRef<UpdateStateDto | null>(null);
  const checkingRef = useRef(false);
  const installingRef = useRef(false);
  const autoDownloadingRef = useRef(false);
  const dialogOpenRef = useRef(false);
  const mountedRef = useRef(false);
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const beforeInstallRef = useRef(beforeInstall);
  beforeInstallRef.current = beforeInstall;
  const performCheckRef = useRef<(auto: boolean, announce?: boolean) => Promise<void>>(async () => {});
  const beginDownloadRef = useRef<(auto: boolean) => Promise<void>>(async () => {});

  const applyStatus = (next: UpdateStateDto) => {
    statusRef.current = next;
    setStatus(next);
  };

  const showDialog = (open: boolean) => {
    dialogOpenRef.current = open;
    setDialogOpen(open);
  };

  const beginDownload = async (auto: boolean) => {
    autoDownloadingRef.current = auto;
    setAutoDownloading(auto);
    try {
      const started = await api.startDownload();
      if (!mountedRef.current) return;
      applyStatus(started);
      if (started.status === "error") {
        autoDownloadingRef.current = false;
        setAutoDownloading(false);
        showDialog(true);
      } else if (started.status === "ready") {
        autoDownloadingRef.current = false;
        setAutoDownloading(false);
        showDialog(true);
      }
    } catch (error) {
      autoDownloadingRef.current = false;
      if (mountedRef.current) setAutoDownloading(false);
      onToastRef.current(t("无法下载更新：{error}", { error: messageOf(error) }));
    }
  };
  beginDownloadRef.current = beginDownload;

  const performCheck = async (auto: boolean, announce = false) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    if (mountedRef.current) setChecking(true);
    if (!auto) showDialog(true);
    try {
      const result = await api.check();
      if (!mountedRef.current) return;
      applyStatus(result);
      if (result.status === "available" && result.autoUpdate) {
        void beginDownloadRef.current(true);
      } else if (result.status === "up_to_date" && announce) {
        onToastRef.current(t("已是最新版本"));
      } else if (result.status === "ready") {
        showDialog(true);
      } else if (result.status === "error" && auto) {
        onToastRef.current(
          t("自动更新检查失败：{error}", { error: result.error ?? t("请稍后重试") }),
        );
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (auto) {
        onToastRef.current(t("自动更新检查失败：{error}", { error: messageOf(error) }));
      } else {
        applyStatus(
          localErrorState(
            statusRef.current,
            "check",
            t("检查更新失败：{error}", { error: messageOf(error) }),
          ),
        );
      }
    } finally {
      checkingRef.current = false;
      if (mountedRef.current) setChecking(false);
    }
  };
  performCheckRef.current = performCheck;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const initial = await api.status();
        if (cancelled || !mountedRef.current) return;
        applyStatus(initial);
        if (initial.status === "ready") {
          showDialog(true);
        } else if (
          initial.autoUpdate &&
          initial.status !== "downloading" &&
          autoCheckDue(initial.lastCheckedAt)
        ) {
          void performCheckRef.current(true);
        }
      } catch (error) {
        console.warn("Unable to load update state", error);
      }
    })();
    // Re-check only when a full day has passed; browser timers may be throttled
    // while the window is hidden, so the interval is intentionally shorter.
    const timer = window.setInterval(() => {
      const current = statusRef.current;
      if (!current || !mountedRef.current) return;
      if (
        current.autoUpdate &&
        !checkingRef.current &&
        current.status !== "downloading" &&
        current.status !== "ready" &&
        autoCheckDue(current.lastCheckedAt)
      ) {
        void performCheckRef.current(true);
      }
    }, 30 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api]);

  // Poll the backend while a download is running; this also observes downloads
  // that continue after the dialog was dismissed.
  useEffect(() => {
    if (status?.status !== "downloading") return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const next = await api.status();
        if (cancelled || !mountedRef.current) return;
        applyStatus(next);
        if (next.status === "ready") {
          autoDownloadingRef.current = false;
          setAutoDownloading(false);
          showDialog(true);
        } else if (next.status === "error") {
          autoDownloadingRef.current = false;
          setAutoDownloading(false);
          showDialog(true);
        } else if (next.status === "available") {
          autoDownloadingRef.current = false;
          setAutoDownloading(false);
        }
      } catch (error) {
        console.warn("Unable to poll update download", error);
      }
    };
    const timer = window.setInterval(() => void tick(), 180);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [status?.status, api]);

  const openCheck = () => {
    showDialog(true);
    const current = statusRef.current;
    if (checkingRef.current || installingRef.current) return;
    if (current && ["downloading", "ready", "available"].includes(current.status)) return;
    if (current?.status === "error" && current.errorStage === "download" && current.release) return;
    void performCheck(false);
  };

  const closeDialog = () => {
    showDialog(false);
  };

  const downloadNow = () => {
    if (statusRef.current?.status === "available") void beginDownload(false);
  };

  const cancelDownload = async () => {
    if (statusRef.current?.status !== "downloading") return;
    autoDownloadingRef.current = false;
    setAutoDownloading(false);
    try {
      const next = await api.cancelDownload();
      if (mountedRef.current) applyStatus(next);
    } catch (error) {
      onToastRef.current(t("取消下载失败：{error}", { error: messageOf(error) }));
    }
  };

  const installNow = async () => {
    if (installingRef.current) return;
    if (statusRef.current?.status !== "ready") return;
    installingRef.current = true;
    setInstalling(true);
    try {
      if (beforeInstallRef.current) {
        const saved = await beforeInstallRef.current();
        if (!mountedRef.current) return;
        if (!saved) {
          installingRef.current = false;
          setInstalling(false);
          onToastRef.current(t("仍有未保存的笔记修改，已取消安装；请先处理保存提示后重试"));
          return;
        }
      }
      await api.install();
    } catch (error) {
      installingRef.current = false;
      if (mountedRef.current) setInstalling(false);
      try {
        const latest = await api.status();
        if (mountedRef.current) applyStatus(latest);
      } catch {
        // Keep the original install error message when status cannot be read.
      }
      onToastRef.current(t("无法启动安装程序：{error}", { error: messageOf(error) }));
    }
  };

  const retry = () => {
    const current = statusRef.current;
    if (!current) {
      void performCheck(false);
      return;
    }
    if (current.errorStage === "download" && current.release) {
      void beginDownload(false);
      return;
    }
    void performCheck(false);
  };

  const toggleAutoUpdate = async () => {
    const current = statusRef.current;
    if (!current) {
      onToastRef.current(t("更新服务尚未就绪，请稍后再试"));
      return;
    }
    const next = !current.autoUpdate;
    applyStatus({ ...current, autoUpdate: next });
    try {
      const saved = await api.setAutoUpdate(next);
      if (!mountedRef.current) return;
      applyStatus(saved);
      if (next) {
        if (saved.status === "ready") {
          showDialog(true);
        } else if (saved.status === "downloading") {
          showDialog(true);
        } else {
          onToastRef.current(t("已开启自动更新，正在检查更新"));
          void performCheckRef.current(true, true);
        }
      }
    } catch (error) {
      if (mountedRef.current) applyStatus(current);
      onToastRef.current(t("无法保存自动更新设置：{error}", { error: messageOf(error) }));
    }
  };

  return {
    status,
    checking,
    installing,
    autoDownloading,
    autoUpdate: status?.autoUpdate ?? false,
    dialogOpen,
    aboutOpen,
    openAbout: () => setAboutOpen(true),
    closeAbout: () => setAboutOpen(false),
    openCheck,
    closeDialog,
    downloadNow,
    cancelDownload: () => void cancelDownload(),
    installNow: () => void installNow(),
    retry,
    toggleAutoUpdate,
  };
}
