import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "../i18n/core.ts";

/** Rust command DTOs for the real local backend. Field names mirror serde's camelCase wire format. */
export interface BackendMetadata {
  summary: string;
  kind: "knowledge" | "project" | "log";
  status: "active" | "deprecated" | "archived";
  /** Explicit library folder (`null`/missing means legacy tag mapping). */
  folder?: string | null;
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
  /** True while a metadata-only bootstrap entry's body digest is unchecked. */
  provisional?: boolean;
}

export type McpWriteMode = "read-only" | "create-only" | "read-write";
export type McpPermission = "create" | "modify" | "delete" | "encrypt";

export interface WireNote {
  id: string;
  path: string;
  revision: string;
  title: string;
  /** Optional for older mock/backends; real vaults return frontmatter aliases. */
  aliases?: string[];
  /**
   * False for metadata-only bootstrap notes: `markdown` and `revision` are
   * empty until `vein_read` loads the body. Missing/true keeps old mock and
   * demo payloads fully loaded.
   */
  contentLoaded?: boolean;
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

/** One folder from the desktop backend's folder listing (`vein_folders`). */
export interface BackendFolder {
  name: string;
  /** Non-archived notes currently grouped into this folder. */
  noteCount: number;
  /** Built-in folders are always listed, even when they have no notes. */
  builtIn: boolean;
}

export interface BackendFolderListing {
  defaultFolder: string;
  folders: BackendFolder[];
  warnings?: string[];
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
    bind_addr: string;
    port: number;
    /** Authoritative independent capabilities; may be any subset. */
    permissions: McpPermission[];
    /** Legacy compatibility mirror (`true` only when the independent set is complete read-write). */
    write_mode: McpWriteMode;
    /** Legacy compatibility mirror; authoritative values live in `permissions`. */
    write_enabled: boolean;
    /** Legacy compatibility mirror; deletion is controlled by `permissions` containing "delete". */
    allow_delete: boolean;
    bearer_token?: string | null;
  };
  https: {
    enabled: boolean;
    bind_addr: string;
    port: number;
    /** Authoritative independent capabilities; may be any subset. */
    permissions: McpPermission[];
    /** Legacy compatibility mirror (`true` only when the independent set is complete read-write). */
    write_mode: McpWriteMode;
    /** Legacy compatibility mirror; authoritative values live in `permissions`. */
    write_enabled: boolean;
    /** Legacy compatibility mirror; deletion is controlled by `permissions` containing "delete". */
    allow_delete: boolean;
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
    graph_mode: string;
    graph_show_isolated: boolean;
    graph_show_broken: boolean;
    /** Max nodes drawn in one graph viewport (1–5000; default 200). */
    graph_max_nodes: number;
    graph_tag_filter: string;
    editor_mode_default: string;
    theme: string;
    /** Interface language: "zh-CN" (default) or "en". */
    language: string;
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
  /** Authoritative independent capabilities; may be any subset. */
  stdioPermissions: McpPermission[];
  /** Legacy compatibility mirrors; UI logic must read stdioPermissions. */
  stdioMode: "read-only" | "create-only" | "read-write";
  stdioAllowDelete: boolean;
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
  if (!usesNativeBackend()) throw new Error(t("当前页面不是原生后端的真实工作区"));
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

/**
 * Read one full note on demand. Supplying the bootstrap path lets the backend
 * read exactly that file; a stale hint falls back to the id lookup.
 */
export async function backendOpenNote(id: string, path?: string): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_read", { id, path: path ?? null });
}

export interface BackendSearchResult {
  id: string;
  title: string;
  tag: string;
  snippet: string;
}

export interface BackendSearchSnapshot {
  results: BackendSearchResult[];
  warnings: string[];
}

/** On-demand full-text search over the core index. */
export async function backendSearchNotes(query: string): Promise<BackendSearchSnapshot> {
  requireBackend();
  return invoke<BackendSearchSnapshot>("vein_search", { query });
}

export type BackendLinkKind = "standard" | "wikilink" | "block_ref" | "embed";

export interface BackendGraphNode {
  path: string;
  id?: string | null;
  title: string;
  unmanaged: boolean;
}

/** Snake_case mirror of `vein_core::links::ResolvedLink`. */
export interface BackendResolvedLink {
  source_path: string;
  source_id?: string | null;
  source_title: string;
  source_block_id?: string | null;
  source_heading?: string | null;
  kind: BackendLinkKind;
  raw: string;
  raw_target: string;
  target_note: string;
  anchor?: string | null;
  resolved: boolean;
  target_path?: string | null;
  target_block?: string | null;
  target_heading?: string | null;
  ambiguous: boolean;
  missing_target: boolean;
  missing_block: boolean;
  missing_heading: boolean;
  candidates: string[];
  context: string;
  span_start: number;
  span_end: number;
  target_span_start: number;
  target_span_end: number;
}

export interface BackendLinkDiagnostic {
  kind: string;
  source_path?: string | null;
  target?: string | null;
  message: string;
  raw?: string | null;
}

/** Snake_case mirror of `vein_core::links::LinkGraph`. */
export interface BackendLinkGraph {
  nodes: BackendGraphNode[];
  links: BackendResolvedLink[];
  diagnostics: BackendLinkDiagnostic[];
}

/** Read-only link graph from the core index (lazy; no bodies in the payload). */
export async function backendGraph(): Promise<BackendLinkGraph> {
  requireBackend();
  return invoke<BackendLinkGraph>("vein_graph");
}

export async function backendTakeOverLease(id: string): Promise<string> {
  requireBackend();
  return invoke<string>("vein_take_over_lease", { id });
}

export async function backendRenameNote(request: RenameNotePayload): Promise<WireNote> {
  requireBackend();
  return invoke<WireNote>("vein_rename", { request });
}

export async function backendFolders(): Promise<BackendFolderListing> {
  requireBackend();
  return invoke<BackendFolderListing>("vein_folders");
}

export async function backendCreateFolder(name: string): Promise<BackendFolder> {
  requireBackend();
  return invoke<BackendFolder>("vein_create_folder", { name });
}

export async function backendDeleteFolder(name: string): Promise<void> {
  requireBackend();
  return invoke<void>("vein_delete_folder", { name });
}

export async function backendRuntimeSnapshot(includeIndex = true): Promise<RuntimeSnapshot> {
  requireBackend();
  // Bootstrap and the periodic poll pass false: core index_status may build or
  // reconcile the index (reading every body), which must stay on demand.
  return invoke<RuntimeSnapshot>("runtime_snapshot", { includeIndex });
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

export async function backendClearAllNotifications(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_clear_all_notifications");
}

export async function backendRebuildIndex(): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_rebuild_index");
}

export async function backendSetStdio(
  enabled: boolean,
  permissions: McpPermission[],
): Promise<RuntimeSnapshot> {
  requireBackend();
  return invoke<RuntimeSnapshot>("runtime_set_stdio", { enabled, permissions });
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

/** Folder classification used by the first-run window and settings relocation. */
export type VaultProbeKind = "new" | "existing" | "nonEmpty" | "unavailable";

export interface VaultProbe {
  path: string;
  kind: VaultProbeKind;
  noteCount: number;
  message?: string;
}

export type OnboardingMode = "choose" | "recovery";

export interface OnboardingContext {
  mode: OnboardingMode;
  path: string;
  probe: VaultProbe;
  message?: string;
}

export async function onboardingContext(): Promise<OnboardingContext> {
  requireBackend();
  return invoke<OnboardingContext>("onboarding_context");
}

export async function vaultProbe(path: string): Promise<VaultProbe> {
  requireBackend();
  return invoke<VaultProbe>("vault_probe", { path });
}

export async function vaultPickFolder(start?: string | null): Promise<string | null> {
  requireBackend();
  return invoke<string | null>("vault_pick_folder", { start: start ?? null });
}

export async function onboardingOpenVault(path: string): Promise<void> {
  requireBackend();
  await invoke<void>("onboarding_open_vault", { path });
}

export async function onboardingRetryVault(path: string): Promise<void> {
  requireBackend();
  await invoke<void>("onboarding_retry_vault", { path });
}

export async function vaultChangeLocation(target: string): Promise<string> {
  requireBackend();
  return invoke<string>("vault_change_location", { target });
}
