import { t } from "../i18n/core.ts";

const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function autoCheckDue(lastCheckedAt: string | null, now = Date.now()): boolean {
  if (!lastCheckedAt) return true;
  const timestamp = Date.parse(lastCheckedAt);
  if (!Number.isFinite(timestamp)) return true;
  return now - timestamp >= AUTO_CHECK_INTERVAL_MS;
}

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return t("约 {value} MB", { value: mb.toFixed(1) });
  return t("约 {value} KB", { value: Math.max(1, Math.round(bytes / 1024)) });
}

export function formatLastChecked(lastCheckedAt: string | null, now = Date.now()): string {
  if (!lastCheckedAt) return t("尚未检查");
  const timestamp = Date.parse(lastCheckedAt);
  if (!Number.isFinite(timestamp)) return t("尚未检查");
  if (now - timestamp < 2 * 60 * 1000) return t("刚刚");
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function updateChannelLabel(channel: string): string {
  return channel === "production" ? t("正式版通道") : t("预览版通道");
}

export function updateErrorTitle(stage: string | null): string {
  if (stage === "download") return t("下载更新失败");
  if (stage === "install") return t("无法启动安装程序");
  return t("无法检查更新");
}
