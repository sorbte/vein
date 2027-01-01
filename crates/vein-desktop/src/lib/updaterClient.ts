import { t } from "../i18n/core.ts";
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
const DEMO_VERSION = "0.3.0-preview.1";
const DEMO_NEXT_VERSION = "0.3.0-preview.2";
const DEMO_TOTAL_BYTES = 60_817_408;
const DEMO_RELEASE_NOTES = [
  "桌面编辑器同步富文本工具栏：新增下划线、文本样式（上标 / 下标 / 行内代码）、字体颜色、背景颜色、自定义取色器、无序 / 有序列表样式、缩进和行高。",
  "笔记链接改为带链环图标的蓝色胶囊，加密字段改为带锁图标与细描边的红色胶囊；点击图标或左侧内边距落在标签开头，4px 外边距仍是普通文本。",
  "块级缩进、行高、有序列表样式和列表项层级在本机保存并在重载后恢复；行内格式随 Markdown 持久化。",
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
      publishedAt: "2027-01-01",
      notes: [...DEMO_RELEASE_NOTES],
      assetName: "vein-0.3.0-preview.2-windows-x64-setup.exe",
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
      throw new Error(t("当前没有可下载的更新，请先检查更新"));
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
