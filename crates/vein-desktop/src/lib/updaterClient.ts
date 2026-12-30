import {
  backendUpdateCancelDownload,
  backendUpdateCheck,
  backendUpdateInstall,
  backendUpdateSetAutoUpdate,
  backendUpdateStartDownload,
  backendUpdateStatus,
  type UpdateStateDto,
} from "./backend";

export interface UpdaterApi {
  status(): Promise<UpdateStateDto>;
  check(): Promise<UpdateStateDto>;
  setAutoUpdate(enabled: boolean): Promise<UpdateStateDto>;
  startDownload(): Promise<UpdateStateDto>;
  cancelDownload(): Promise<UpdateStateDto>;
  install(): Promise<void>;
}

export const nativeUpdaterApi: UpdaterApi = {
  status: backendUpdateStatus,
  check: backendUpdateCheck,
  setAutoUpdate: backendUpdateSetAutoUpdate,
  startDownload: backendUpdateStartDownload,
  cancelDownload: backendUpdateCancelDownload,
  install: backendUpdateInstall,
};

/* Browser-only preview backend. The packaged desktop app always uses the
   native Rust updater above; this keeps the static frontend demo interactive
   without ever contacting the network or touching files. */
const DEMO_VERSION = "0.2.0-preview.9";
const DEMO_NEXT_VERSION = "0.2.0-preview.10";
const DEMO_TOTAL_BYTES = 60_817_408;
const DEMO_RELEASE_NOTES = [
  "关于知脉与巡检详情的弹窗头部统一：去掉小字眉题，使用与通知一致的标题和右上角关闭按钮；关于知脉改为居中字标、简介与版本/GitHub 信息卡，仍不显示 logo。",
  "通知中心移除右上角三点菜单，操作改为无图标的「全部删除」与「全部已读」；全部删除会同时清除已读和未读通知并显示“还没有通知”空态。",
  "删除全部通知会持久化并保留巡检去重与最近巡检记录，不会让旧问题重新提醒；本次还补齐了历史通知兜底态的设计说明。",
];

function demoInitialState(): UpdateStateDto {
  return {
    status: "idle",
    currentVersion: DEMO_VERSION,
    channel: "preview",
    autoUpdate: false,
    lastCheckedAt: null,
    release: null,
    progress: { downloadedBytes: 0, totalBytes: 0, percent: 0 },
    error: null,
    errorStage: null,
    verified: false,
  };
}

let demoState: UpdateStateDto = demoInitialState();
let demoDownloadTimer: number | null = null;
let demoCancel = false;
const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
const demoSnapshot = (): UpdateStateDto => ({
  ...demoState,
  release: demoState.release ? { ...demoState.release, notes: [...demoState.release.notes] } : null,
  progress: { ...demoState.progress },
});

function stopDemoDownload() {
  if (demoDownloadTimer !== null) {
    window.clearInterval(demoDownloadTimer);
    demoDownloadTimer = null;
  }
}

const demoUpdaterApi: UpdaterApi = {
  async status() {
    return demoSnapshot();
  },
  async check() {
    if (demoState.status === "downloading" || demoState.status === "ready") return demoSnapshot();
    demoState.status = "checking";
    await delay(650);
    demoState.lastCheckedAt = new Date().toISOString();
    demoState.status = "available";
    demoState.error = null;
    demoState.errorStage = null;
    demoState.progress = { downloadedBytes: 0, totalBytes: DEMO_TOTAL_BYTES, percent: 0 };
    demoState.release = {
      version: DEMO_NEXT_VERSION,
      tag: `v${DEMO_NEXT_VERSION}`,
      publishedAt: "2026-12-30",
      notes: [...DEMO_RELEASE_NOTES],
      assetName: "vein-0.2.0-preview.10-windows-x64-setup.exe",
      assetSize: DEMO_TOTAL_BYTES,
    };
    return demoSnapshot();
  },
  async setAutoUpdate(enabled: boolean) {
    demoState.autoUpdate = enabled;
    return demoSnapshot();
  },
  async startDownload() {
    if (demoState.status === "downloading" || demoState.status === "ready") return demoSnapshot();
    if (demoState.status !== "available" || !demoState.release) {
      throw new Error("当前没有可下载的更新，请先检查更新");
    }
    stopDemoDownload();
    demoCancel = false;
    demoState.status = "downloading";
    demoState.progress = { downloadedBytes: 0, totalBytes: demoState.release.assetSize, percent: 0 };
    demoDownloadTimer = window.setInterval(() => {
      if (demoCancel) return;
      const nextBytes = Math.min(
        demoState.progress.totalBytes,
        demoState.progress.downloadedBytes + Math.round(demoState.progress.totalBytes * 0.085),
      );
      const percent = Math.min(100, Math.floor((nextBytes / demoState.progress.totalBytes) * 100));
      demoState.progress = { ...demoState.progress, downloadedBytes: nextBytes, percent };
      if (nextBytes >= demoState.progress.totalBytes) {
        stopDemoDownload();
        demoState.status = "ready";
        demoState.progress.percent = 100;
        demoState.verified = true;
        demoState.error = null;
        demoState.errorStage = null;
      }
    }, 160);
    return demoSnapshot();
  },
  async cancelDownload() {
    if (demoState.status === "downloading") {
      demoCancel = true;
      stopDemoDownload();
      demoState.status = "available";
      demoState.progress = { ...demoState.progress, downloadedBytes: 0, percent: 0 };
    }
    return demoSnapshot();
  },
  async install() {
    await delay(900);
  },
};

export function updaterApiFor(nativeBackend: boolean): UpdaterApi {
  return nativeBackend ? nativeUpdaterApi : demoUpdaterApi;
}
