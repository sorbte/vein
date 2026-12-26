import { invoke, isTauri } from "@tauri-apps/api/core";

/** Rust command DTOs for the real local backend. Field names mirror serde's camelCase wire format. */
export interface BackendMetadata {
  summary: string;
  kind: "knowledge" | "project" | "log";
  status: "active" | "deprecated" | "archived";
  tags: string[];
  appliesTo: string[];
  sources: string[];
  reviewAfter: string;
  expiresAt: string;
  supersededBy: string;
}

export interface BackendVerification {
  trust: "trusted" | "review" | "untrusted";
  reviewRequired: boolean;
  verifiedBy: "human" | "ai" | "none";
  verifiedAt: string;
  verificationBasis: string;
  nextReview: string;
  reviewedBy: "human" | "ai" | "none";
  reviewedAt: string;
  reviewBasis: string;
  bodyChanged: boolean;
  staleReason: string;
}

export interface WireNote {
  id: string;
  path: string;
  revision: string;
  title: string;
  markdown: string;
  metadata: BackendMetadata;
  verification: BackendVerification;
  updatedAt: string;
  warnings: string[];
}

export interface WorkspaceSnapshot {
  vault: string;
  configDir: string;
  defaultVault: boolean;
  notes: WireNote[];
  warnings: string[];
}

export interface RuntimeNotification {
  id: string;
  group: string;
  kind: string;
  time: string;
  title: string;
  body: string;
  action: string;
  target: string;
  unread: boolean;
  patrolRun?: RuntimePatrolRun | null;
}

export interface RuntimeHttpStatus {
  running: boolean;
  scheme?: string | null;
  bound_addr?: string | null;
  error?: string | null;
  http_running: boolean;
  http_bound_addr?: string | null;
  http_error?: string | null;
  https_running: boolean;
  https_bound_addr?: string | null;
  https_error?: string | null;
}

export interface RuntimePatrolFinding {
  key: string;
  title: string;
  detail: string;
  target: string;
}

export interface RuntimePatrolRun {
  id: string;
  started_at: string;
  finished_at: string;
  findings: RuntimePatrolFinding[];
  new_findings: number;
  total_findings: number;
  summary: string;
  notified_system: boolean;
  system_notification_error?: string | null;
}

export interface RuntimeDesktopSettings {
  http: {
    enabled: boolean;
    http_enabled: boolean;
    https_enabled: boolean;
    bind_addr: string;
    port: number;
    https_bind_addr: string;
    https_port: number;
    write_enabled: boolean;
    bearer_token?: string | null;
    tls_cert_pem?: string | null;
    tls_key_pem?: string | null;
    tls_auto_generated: boolean;
    tls_cert_path?: string | null;
    tls_key_path?: string | null;
  };
  background: {
    tray_resident: boolean;
    autostart: boolean;
    patrol: {
      enabled: boolean;
      schedule:
        | { kind: "cron"; expression: string }
        | { kind: "daily"; hour: number; minute: number }
        | { kind: "interval"; minutes: number };
      scope: {
        review_expired: boolean;
        link_structure: boolean;
        index_health: boolean;
      };
      notifications_paused: boolean;
    };
    system_notifications: boolean;
    in_app_notifications: boolean;
    include_titles_in_notifications: boolean;
  };
  ui: {
    graph_layout: string;
    graph_show_isolated: boolean;
    graph_show_broken: boolean;
    /** Max nodes drawn in one graph viewport (1–5000; default 200). */
    graph_max_nodes: number;
    graph_tag_filter: string;
    editor_mode_default: string;
    theme: string;
    archived_origin: Record<string, string>;
    /** Global default reading style for notes without a local override. */
    note_style: {
      page_width: string;
      body_size: number;
      paragraph_spacing: string;
      autospace: boolean;
    };
  };
}

export interface RuntimeSnapshot {
  vault: string;
  configDir: string;
  configFile: string;
  cacheDir: string;
  settings: RuntimeDesktopSettings;
  stdioEnabled: boolean;
  stdioMode: "read-only" | "create-only" | "read-write";
  httpStatus: RuntimeHttpStatus;
  recentPatrol?: RuntimePatrolRun | null;
  notifications: RuntimeNotification[];
  indexDocuments: number;
  indexGeneration: string;
  logs: string[];
}

export interface BackendBootstrap {
  workspace: WorkspaceSnapshot;
  runtime: RuntimeSnapshot;
}

export interface ShellCapabilities {
  trayAvailable: boolean;
}

export interface SaveNotePayload {
  id: string;
  expectedRevision: string;
  title: string;
  /** Omitted for title/metadata-only saves; vein-core preserves the raw body. */
  markdown?: string;
  metadata: BackendMetadata;
  verification: BackendVerification;
}

export interface SeedNotePayload {
  title: string;
  markdown: string;
  metadata: BackendMetadata;
  verification: BackendVerification;
}

export interface TrustReviewPayload {
  id: string;
  expectedRevision: string;
  trusted: boolean;
  basis: string;
}

export interface StatusPayload {
  id: string;
  expectedRevision: string;
  status: "active" | "deprecated" | "archived";
}

export interface DeleteNotePayload {
  id: string;
  expectedRevision: string;
  idempotencyKey: string;
}

export interface RenameNotePayload {
  id: string;
  expectedRevision: string;
  title: string;
}

/**
 * True only inside the native Tauri shell and outside the isolated
 * `?state=` design-preview routes. Browser/Vite QA keeps using the seeded UI
 * state so existing design checks remain meaningful.
 */
export function usesNativeBackend(): boolean {
  if (!isTauri() || typeof window === "undefined") return false;
  try {
    return !new URLSearchParams(window.location.search).has("state");
  } catch {
    return true;
  }
}

function requireBackend(): void {
  if (!usesNativeBackend()) throw new Error("当前页面不是原生后端的真实工作区");
}

export async function backendBootstrap(): Promise<BackendBootstrap> {
  requireBackend();
  return invoke<BackendBootstrap>("workspace_bootstrap");
}

export async function readShellCapabilities(): Promise<ShellCapabilities> {
  requireBackend();
  return invoke<ShellCapabilities>("shell_capabilities");
}

export async function backendCreateNote(seed: SeedNotePayload): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_create", { seed });
}

export async function backendSaveNote(request: SaveNotePayload): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_save", { request });
}

export async function backendTrustReview(request: TrustReviewPayload): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_trust_review", { request });
}

export async function backendSetStatus(request: StatusPayload): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_set_status", { request });
}

export async function backendDeleteNote(
  request: DeleteNotePayload,
): Promise<{ id: string; alreadyDeleted: boolean; warnings: string[] }> {
  requireBackend();
  return invoke("vein_delete", { request });
}

export async function backendReadNote(id: string): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_read", { id });
}

export async function backendTakeOverLease(id: string): Promise<string> {
  requireBackend();
  return invoke<string>("vein_take_over_lease", { id });
}

export async function backendRenameNote(request: RenameNotePayload): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_rename", { request });
}

export async function backendRuntimeSnapshot(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_snapshot");
}

export async function backendSaveRuntimeSettings(
  settings: RuntimeDesktopSettings,
): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_save_settings", { settings });
}

export async function backendRunPatrol(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_run_patrol");
}

export async function backendMarkNotificationRead(id: string): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_mark_notification_read", { id });
}

export async function backendMarkAllNotificationsRead(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_mark_all_notifications_read");
}

export async function backendClearReadNotifications(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_clear_read_notifications");
}

export async function backendRebuildIndex(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_rebuild_index");
}

export async function backendSetStdio(
  enabled: boolean,
  mode: "read-only" | "create-only" | "read-write",
): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_set_stdio", { enabled, mode });
}

export async function backendOpenRuntimeConfig(): Promise<string> {
  requireBackend();
  return invoke<string>("open_runtime_config");
}

export interface UpdateReleaseDto {
  version: string;
  tag: string;
  publishedAt: string;
  notes: string[];
  assetName: string;
  assetSize: number;
}

export interface UpdateProgressDto {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up_to_date"
  | "downloading"
  | "ready"
  | "error";

export interface UpdateStateDto {
  status: UpdateStatus;
  currentVersion: string;
  channel: string;
  autoUpdate: boolean;
  lastCheckedAt: string | null;
  release: UpdateReleaseDto | null;
  progress: UpdateProgressDto;
  error: string | null;
  errorStage: "check" | "download" | "install" | null;
  verified: boolean;
}

export async function backendUpdateStatus(): Promise<UpdateStateDto> {
  requireBackend();
  return invoke<UpdateStateDto>("update_status");
}

export async function backendUpdateCheck(): Promise<UpdateStateDto> {
  requireBackend();
  return invoke<UpdateStateDto>("update_check");
}

export async function backendUpdateSetAutoUpdate(enabled: boolean): Promise<UpdateStateDto> {
  requireBackend();
  return invoke<UpdateStateDto>("update_set_auto_update", { enabled });
}

export async function backendUpdateStartDownload(): Promise<UpdateStateDto> {
  requireBackend();
  return invoke<UpdateStateDto>("update_start_download");
}

export async function backendUpdateCancelDownload(): Promise<UpdateStateDto> {
  requireBackend();
  return invoke<UpdateStateDto>("update_cancel_download");
}

export async function backendUpdateInstall(): Promise<void> {
  requireBackend();
  return invoke<void>("update_install");
}
