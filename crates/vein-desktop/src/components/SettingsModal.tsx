import { useEffect, useRef, useState, type ChangeEvent as ReactChangeEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Icon } from "./Icon";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { openSettingsPreview } from "../lib/desktop";
import {
  backendOpenRuntimeConfig,
  usesNativeBackend,
  vaultPickFolder,
  vaultProbe,
  type RuntimeDesktopSettings,
  type RuntimePatrolRun,
  type RuntimeSnapshot,
  type VaultProbe,
} from "../lib/backend";
import { downloadTextFile } from "../editor/markdown";
import {
  endpointClientConfigHint,
  endpointClientConfigText,
  type ClientConfigProtocol,
} from "../lib/httpClientConfig";
import {
  WRITE_PERMISSION_OPTIONS,
  accessLabel,
  formatPermissionSelection,
  normalizePermissions,
  permissionSummary,
  toggleWritePermission,
  type WritePermission,
} from "../lib/writePermissions";
import {
  exportSecretKeyBackup,
  importSecretKeyBackup,
  nativeSecretBackendAvailable,
  rotateSecretKey,
  secretKeyStatus,
  type SecretKeyStatusWire,
} from "../lib/secrets";
import type { NotificationItem, ThemePreference } from "../data/workspace";
import type { GraphMode, GraphPreferences } from "../graph/types";
import {
  GRAPH_MAX_NODES_DEFAULT,
  GRAPH_MAX_NODES_MAX,
  GRAPH_MAX_NODES_MIN,
  isValidGraphMaxNodes,
  normalizeGraphMode,
  normalizeGraphMaxNodes,
} from "../graph/layout";
import {
  NOTE_BODY_SIZE_MAX,
  NOTE_BODY_SIZE_MIN,
  type NoteStyle,
  type NoteStylePatch,
} from "../lib/noteStyle";
import { t, useI18n, type Locale } from "../i18n";

export type SettingsTab = "mcp" | "keys" | "inspect" | "data" | "graph" | "appearance" | "update";

interface SettingsModalProps {
  tab: SettingsTab;
  themePreference: ThemePreference;
  resolvedTheme: "light" | "dark";
  globalNoteStyle: NoteStyle;
  onGlobalNoteStyleChange: (patch: NoteStylePatch) => void;
  language?: Locale;
  onLanguageChange?: (language: Locale) => void;
  onTabChange: (tab: SettingsTab) => void;
  onThemePreference: (preference: ThemePreference) => void;
  graphPreferences: GraphPreferences;
  onGraphPreferencesChange: (preferences: GraphPreferences) => void;
  onClose: () => void;
  onToast: (message: string) => void;
  onAddNotification?: (item: NotificationItem) => void;
  runtime?: RuntimeSnapshot | null;
  onUpdateRuntimeSettings?: (
    update: (latest: RuntimeDesktopSettings) => RuntimeDesktopSettings,
  ) => Promise<RuntimeSnapshot>;
  onGetLatestRuntime?: () => Promise<RuntimeSnapshot | null>;
  onSaveStdio?: (
    enabled: boolean,
    permissions: WritePermission[],
  ) => Promise<RuntimeSnapshot>;
  onRunPatrolNow?: () => Promise<RuntimeSnapshot>;
  onRebuildIndex?: () => Promise<RuntimeSnapshot>;
  trayAvailable?: boolean;
  appVersion?: string;
  autoUpdate?: boolean;
  onToggleAutoUpdate?: () => Promise<void> | void;
  onChangeVaultLocation?: (target: string) => Promise<void>;
}

type ScopeId = "review" | "links" | "index";
type Scopes = Record<ScopeId, boolean>;
type SubModal = "stdio" | "httpConfig" | "httpsConfig" | "httpListen" | "httpsListen" | "tls" | "patrol" | "rotateKey" | "exportKey" | "importKey" | null;
type EndpointProtocol = ClientConfigProtocol;
type KeyOperation = "rotate" | "export" | "import";

interface EndpointDraftState {
  enabled: boolean;
  bindAddr: string;
  port: string;
  permissions: WritePermission[];
  token: string;
}

interface HttpsDraftState extends EndpointDraftState {
  tlsCert: string;
  tlsKey: string;
  tlsAuto: boolean;
}

interface ListenDraft {
  bindAddr: string;
  port: string;
}

interface PatrolDraft {
  cron: string;
  scopes: Scopes;
}

const DEFAULT_CRON = "30 9 * * *";
const DEMO_AUTO_CERT =
  "-----BEGIN CERTIFICATE-----\nZHIMAI AUTO-GENERATED SELF-SIGNED CERTIFICATE (DEMO)\n-----END CERTIFICATE-----";
const DEMO_AUTO_KEY =
  "-----BEGIN PRIVATE KEY-----\nZHIMAI AUTO-GENERATED PRIVATE KEY (DEMO)\n-----END PRIVATE KEY-----";

function Switch({
  checked,
  label,
  pending = false,
  onToggle,
}: {
  checked: boolean;
  label: string;
  pending?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      className={`switch${pending ? " is-pending" : ""}`}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-busy={pending || undefined}
      aria-label={label}
      disabled={pending}
      onClick={onToggle}
    />
  );
}

const NAV: Array<{ id: SettingsTab; label: string; icon: string }> = [
  { id: "mcp", label: "AI 与 MCP", icon: "ic-tabler-share-outline" },
  { id: "keys", label: "加密密钥", icon: "ic-tabler-lock-outline" },
  { id: "inspect", label: "巡检与通知", icon: "ic-tabler-clock-check-outline" },
  { id: "data", label: "数据与索引", icon: "ic-tabler-file-search-outline" },
  { id: "graph", label: "图谱", icon: "ic-tabler-share-outline" },
  { id: "appearance", label: "外观", icon: "ic-tabler-palette-outline" },
  { id: "update", label: "更新与关于", icon: "ic-tabler-download-outline" },
];

/** Clearly-marked sample shown only in the browser demo, where no local
 *  keystore exists; all key operations stay disabled in that mode. */
const DEMO_KEY_STATUS: SecretKeyStatusWire = {
  initialized: true,
  fingerprint: "MK-9F3A6C218D0B",
  protection: "windows-dpapi",
  secrets_count: 3,
  created_at: "2026-12-29 14:32",
  rotated_at: null,
};

function isKeySubModal(kind: SubModal): boolean {
  return kind === "rotateKey" || kind === "exportKey" || kind === "importKey";
}

function isWritePermission(value: string): value is WritePermission {
  return value === "create" || value === "modify" || value === "delete" || value === "encrypt";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function passphraseLength(value: string): number {
  return Array.from(value).length;
}

function formatKeyTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value.replace("T", " ").slice(0, 16);
  }
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function protectionLabel(value?: string | null): string {
  if (!value) return t("本机凭据");
  if (value === "windows-dpapi") return t("系统凭据");
  if (value === "device-file") return t("设备密钥文件");
  return value;
}

function keyBackupFilename(now = new Date()): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `vein-key-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.veinkey`;
}

const INSPECT_SCOPE_IDS: ScopeId[] = ["review", "links", "index"];
const INSPECT_SCOPE_OPTIONS: SettingsSelectOption[] = [
  { value: "review", label: "待复核 / 已过期 / 信任失效" },
  { value: "links", label: "断链 / 重复块 ID / 歧义链接 / 嵌入环" },
  { value: "index", label: "索引健康" },
];

function initialHttpDraft(): EndpointDraftState {
  return {
    enabled: false,
    bindAddr: "127.0.0.1",
    port: "8790",
    permissions: [],
    token: "",
  };
}

function initialHttpsDraft(): HttpsDraftState {
  return {
    enabled: false,
    bindAddr: "127.0.0.1",
    port: "8843",
    permissions: [],
    token: "",
    tlsCert: "",
    tlsKey: "",
    tlsAuto: false,
  };
}

function draftFromHttpEndpoint(http: RuntimeDesktopSettings["http"]): EndpointDraftState {
  return {
    enabled: Boolean(http.enabled),
    bindAddr: http.bind_addr || "127.0.0.1",
    port: String(http.port || 8790),
    permissions: normalizePermissions(http.permissions),
    token: http.bearer_token ?? "",
  };
}

function draftFromHttpsEndpoint(https: RuntimeDesktopSettings["https"]): HttpsDraftState {
  return {
    enabled: Boolean(https.enabled),
    bindAddr: https.bind_addr || "127.0.0.1",
    port: String(https.port || 8843),
    permissions: normalizePermissions(https.permissions),
    token: https.bearer_token ?? "",
    tlsCert: https.tls_cert_pem ?? "",
    tlsKey: https.tls_key_pem ?? "",
    tlsAuto: Boolean(https.tls_auto_generated),
  };
}

function cronInputFromSchedule(schedule: RuntimeDesktopSettings["background"]["patrol"]["schedule"]): string {
  if ("expression" in schedule) return schedule.expression || DEFAULT_CRON;
  if (schedule.kind === "daily") return `${schedule.minute} ${schedule.hour} * * *`;
  const minutes = Math.max(1, schedule.minutes);
  if (minutes === 60) return "0 * * * *";
  if (minutes < 60) return `*/${minutes} * * * *`;
  if (minutes === 1440) return "0 0 * * *";
  if (minutes % 60 === 0) return `0 */${Math.min(23, minutes / 60)} * * *`;
  return "0 * * * *";
}

function scopeSummary(scopes: Scopes): string {
  const count = INSPECT_SCOPE_IDS.filter((id) => scopes[id]).length;
  if (count === 3) return t("全部范围（3 项）");
  if (count === 0) return t("未选择范围");
  return t("已选 {count} 项", { count });
}

function parseCronField(part: string, min: number, max: number, label: string): string {
  for (const raw of part.split(",")) {
    const item = raw.trim();
    if (!item) return t("{label}段存在空项。", { label });
    const [rangeRaw, stepRaw, ...rest] = item.split("/");
    if (rest.length > 0) return t("{label}段格式无效：{item}", { label, item });
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw) || Number(stepRaw) < 1) return t("{label}段步长必须大于 0。", { label });
    }
    let start: number;
    let end: number;
    if (rangeRaw === "*") {
      start = min;
      end = max;
    } else if (rangeRaw.includes("-")) {
      const [a, b] = rangeRaw.split("-");
      if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return t("{label}段范围无效：{item}", { label, item });
      start = Number(a);
      end = Number(b);
    } else {
      if (!/^\d+$/.test(rangeRaw)) return t("{label}段数值无效：{item}", { label, item });
      start = Number(rangeRaw);
      end = stepRaw !== undefined ? max : start;
    }
    if (start < min || end > max || start > end) return t("{label}段超出允许范围（{min}–{max}）。", { label, min, max });
  }
  return "";
}

function validateCronExpression(value: string): string {
  const fields = value.trim().split(/\s+/).filter(Boolean);
  if (fields.length !== 5) return t("巡检 Cron 表达式必须为 5 段（分 时 日 月 周），例如 30 9 * * *。");
  const specs: Array<[number, number, string]> = [
    [0, 59, "分钟"],
    [0, 23, "小时"],
    [1, 31, "日期"],
    [1, 12, "月份"],
    [0, 7, "星期"],
  ];
  for (let index = 0; index < specs.length; index += 1) {
    const [min, max, label] = specs[index];
    const problem = parseCronField(fields[index], min, max, t(label, undefined, "cron"));
    if (problem) return problem;
  }
  return "";
}

function validateEndpointDraft(draft: EndpointDraftState, protocol: EndpointProtocol): string {
  if (!draft.enabled) return "";
  const bind = draft.bindAddr.trim().toLowerCase();
  if (!bind) return t("{protocol} 监听地址不能为空。", { protocol: protocol === "https" ? "HTTPS" : "HTTP" });
  if (protocol === "http") {
    const loopback =
      bind === "localhost" ||
      bind === "::1" ||
      bind === "[::1]" ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bind);
    if (!loopback) return t("HTTP 协议仅支持本机监听地址；非本机访问请使用 HTTPS。");
  }
  const port = Number(draft.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return t("端口须为 1–65535 的整数。");
  if (!draft.token.trim()) return t("请填写或生成访问令牌。");
  if (protocol === "https" && "tlsCert" in draft) {
    const https = draft as HttpsDraftState;
    const cert = https.tlsCert.trim();
    const key = https.tlsKey.trim();
    if (Boolean(cert) !== Boolean(key)) return t("TLS 公钥与私钥需成对配置。");
  }
  return "";
}

function validateEndpointPair(http: EndpointDraftState, https: HttpsDraftState): string {
  if (
    http.enabled &&
    https.enabled &&
    http.bindAddr.trim() === https.bindAddr.trim() &&
    http.port.trim() === https.port.trim()
  ) {
    return t("HTTP 与 HTTPS 不能使用相同的监听地址和端口。");
  }
  return "";
}

function runSummary(run: RuntimePatrolRun): { title: string; body: string } {
  const time = run.finished_at?.replace("T", " ").slice(0, 16) || t("刚刚");
  return {
    title: t("最近巡检完成 · {time}", { time }),
    body: t("{summary} · 发现 {total} 项，新增 {added} 项{notified}", { summary: run.summary || t("只读巡检已完成"), total: run.total_findings, added: run.new_findings, notified: run.notified_system ? t(" · 已尝试发送系统通知") : "" }),
  };
}

/** Store language-neutral summary inputs and translate during render so a
 *  language switch updates even an already displayed patrol summary. */
type PatrolSummaryState =
  | { kind: "initial" }
  | { kind: "run"; run: RuntimePatrolRun }
  | { kind: "demo"; clock: string; reviewed: boolean; indexChecked: boolean };

function summarizePatrol(state: PatrolSummaryState): { title: string; body: string } {
  if (state.kind === "run") return runSummary(state.run);
  if (state.kind === "demo") {
    const reviewedText = state.reviewed ? t("{count} 篇需要复核", { count: 2 }) : t("未检查评审项");
    return {
      title: t("今天 {clock} · 检查 7 篇笔记", { clock: state.clock }),
      body: t("{reviewed} · 0 条断链/歧义 · {index}", {
        reviewed: reviewedText,
        index: state.indexChecked ? t("索引健康") : t("未检查索引"),
      }),
    };
  }
  return {
    title: t("今天 09:30 · 检查 7 篇笔记"),
    body: t("2 篇需要复核 · 0 条断链/歧义 · 索引健康"),
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export function SettingsModal({
  tab,
  themePreference,
  resolvedTheme,
  globalNoteStyle,
  onGlobalNoteStyleChange,
  language = "zh-CN",
  onLanguageChange,
  onTabChange,
  onThemePreference,
  graphPreferences,
  onGraphPreferencesChange,
  onClose,
  onToast,
  onAddNotification,
  runtime = null,
  onUpdateRuntimeSettings,
  onGetLatestRuntime,
  onSaveStdio,
  onRunPatrolNow,
  onRebuildIndex,
  trayAvailable = false,
  appVersion = "0.1.0",
  autoUpdate = false,
  onToggleAutoUpdate,
  onChangeVaultLocation,
}: SettingsModalProps) {
  // Subscribe to locale changes so every label retranslates immediately.
  useI18n();
  const [stdio, setStdio] = useState(false);
  const [stdioPermissions, setStdioPermissions] = useState<WritePermission[]>(["create", "modify"]);
  const [httpDraft, setHttpDraft] = useState<EndpointDraftState>(() => initialHttpDraft());
  const [httpsDraft, setHttpsDraft] = useState<HttpsDraftState>(() => initialHttpsDraft());
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [patrolEnabled, setPatrolEnabled] = useState(true);
  const [cronInput, setCronInput] = useState(DEFAULT_CRON);
  const [scopes, setScopes] = useState<Scopes>({ review: true, links: true, index: true });
  const [systemNotify, setSystemNotify] = useState(true);
  const [inAppNotify, setInAppNotify] = useState(true);
  const [includeTitles, setIncludeTitles] = useState(false);
  const [notificationsPaused, setNotificationsPaused] = useState(false);
  const [trayResident, setTrayResident] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [patrolSummary, setPatrolSummary] = useState<PatrolSummaryState>({ kind: "initial" });
  const [indexGeneration, setIndexGeneration] = useState("24");
  const [indexLastCheck, setIndexLastCheck] = useState("今天 10:24");
  const [indexBusy, setIndexBusy] = useState(false);
  const [mcpPending, setMcpPending] = useState(0);
  const [pendingControls, setPendingControls] = useState<Set<string>>(() => new Set());
  const [mcpError, setMcpError] = useState("");
  const [graphLimitDraft, setGraphLimitDraft] = useState(String(normalizeGraphMaxNodes(graphPreferences.maxNodes)));
  const [graphLimitError, setGraphLimitError] = useState("");
  const [subModal, setSubModal] = useState<SubModal>(null);
  const [subDraft, setSubDraft] = useState<ListenDraft | PatrolDraft | { cert: string; key: string } | null>(null);
  const [subError, setSubError] = useState("");
  const [subSaving, setSubSaving] = useState(false);
  const [vaultLocationOpen, setVaultLocationOpen] = useState(false);
  const [vaultLocationTarget, setVaultLocationTarget] = useState<string | null>(null);
  const [vaultLocationProbe, setVaultLocationProbe] = useState<VaultProbe | null>(null);
  const [vaultLocationBusy, setVaultLocationBusy] = useState(false);
  const [vaultLocationChecking, setVaultLocationChecking] = useState(false);
  const [vaultLocationError, setVaultLocationError] = useState("");
  const [keyStatus, setKeyStatus] = useState<SecretKeyStatusWire | null>(null);
  const [keyLoading, setKeyLoading] = useState(false);
  const [keyLoadError, setKeyLoadError] = useState("");
  const [keyBusy, setKeyBusy] = useState<KeyOperation | null>(null);
  const [keyError, setKeyError] = useState("");
  const [keyPassphrase, setKeyPassphrase] = useState("");
  const [keyPassphraseConfirm, setKeyPassphraseConfirm] = useState("");
  const [keyPassphraseVisible, setKeyPassphraseVisible] = useState(false);
  const [keyImportFile, setKeyImportFile] = useState<{ name: string; text: string } | null>(null);
  const [keyFileError, setKeyFileError] = useState("");
  // Isolated design previews (`?state=`) and browser demos must not touch a
  // real local keystore, even when running inside the Tauri shell.
  const keyDemo = !nativeSecretBackendAvailable() || !usesNativeBackend();
  const keyBusyRef = useRef<KeyOperation | null>(null);
  keyBusyRef.current = keyBusy;
  const keyLoadSeqRef = useRef(0);
  const keyFileInputRef = useRef<HTMLInputElement | null>(null);
  const vaultLocationReturnFocusRef = useRef<HTMLElement | null>(null);
  const vaultLocationPanelRef = useRef<HTMLElement | null>(null);
  const hydratedRef = useRef(false);
  const runtimeRef = useRef<RuntimeSnapshot | null>(runtime);
  runtimeRef.current = runtime;
  const httpDraftRef = useRef(httpDraft);
  httpDraftRef.current = httpDraft;
  const httpsDraftRef = useRef(httpsDraft);
  httpsDraftRef.current = httpsDraft;
  const mountedRef = useRef(true);
  const mcpSeqRef = useRef(0);
  const backgroundSeqRef = useRef(0);
  const mcpHadFailureRef = useRef(false);
  const subReturnFocusRef = useRef<HTMLElement | null>(null);
  const subPanelRef = useRef<HTMLElement | null>(null);

  // Per-control in-flight state for switches and permission options. Each
  // entry is added when its own real write starts and removed unconditionally
  // when that promise settles (success, stale-sequence or failure), so one
  // slow request never locks unrelated controls and no spinner can stick.
  const setControlPending = (key: string, pending: boolean) => {
    setPendingControls((previous) => {
      if (previous.has(key) === pending) return previous;
      const next = new Set(previous);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  const pendingPermissionsFor = (scope: "stdio" | EndpointProtocol): string[] =>
    WRITE_PERMISSION_OPTIONS.map((option) => option.value).filter((value) =>
      pendingControls.has(`permission:${scope}:${value}`),
    );

  const syncMcpFromSnapshot = (snapshot: RuntimeSnapshot) => {
    const nextHttp = draftFromHttpEndpoint(snapshot.settings.http);
    const nextHttps = draftFromHttpsEndpoint(snapshot.settings.https);
    httpDraftRef.current = nextHttp;
    setHttpDraft(nextHttp);
    httpsDraftRef.current = nextHttps;
    setHttpsDraft(nextHttps);
    setStdio(snapshot.stdioEnabled);
    setStdioPermissions(normalizePermissions(snapshot.stdioPermissions));
  };

  const syncBackgroundFromSnapshot = (snapshot: RuntimeSnapshot) => {
    const background = snapshot.settings.background;
    setPatrolEnabled(background.patrol.enabled);
    setCronInput(cronInputFromSchedule(background.patrol.schedule));
    setScopes({
      review: background.patrol.scope.review_expired,
      links: background.patrol.scope.link_structure,
      index: background.patrol.scope.index_health,
    });
    setSystemNotify(background.system_notifications);
    setInAppNotify(background.in_app_notifications);
    setIncludeTitles(background.include_titles_in_notifications);
    setNotificationsPaused(background.patrol.notifications_paused);
    setTrayResident(background.tray_resident);
    setAutostart(background.autostart);
  };

  const loadKeyStatus = async (): Promise<void> => {
    if (keyDemo) return;
    const seq = ++keyLoadSeqRef.current;
    setKeyLoading(true);
    setKeyLoadError("");
    try {
      const status = await secretKeyStatus();
      if (!mountedRef.current || seq !== keyLoadSeqRef.current) return;
      setKeyStatus(status);
    } catch (error) {
      if (!mountedRef.current || seq !== keyLoadSeqRef.current) return;
      setKeyLoadError(t("无法读取密钥库状态：{error}", { error: errorText(error) }));
    } finally {
      if (mountedRef.current && seq === keyLoadSeqRef.current) setKeyLoading(false);
    }
  };

  useEffect(() => {
    if (tab !== "keys" || keyDemo) return;
    void loadKeyStatus();
  }, [tab, keyDemo]);

  useEffect(() => {
    if (isKeySubModal(subModal)) return;
    setKeyError("");
    setKeyPassphrase("");
    setKeyPassphraseConfirm("");
    setKeyPassphraseVisible(false);
    setKeyImportFile(null);
    setKeyFileError("");
  }, [subModal]);

  useEffect(() => {
    if (tab !== "mcp") setDetailsOpen(false);
  }, [tab]);
  useEffect(() => {
    setGraphLimitDraft(String(normalizeGraphMaxNodes(graphPreferences.maxNodes)));
    setGraphLimitError("");
  }, [graphPreferences.maxNodes]);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    if (!runtime || hydratedRef.current) return;
    hydratedRef.current = true;
    const hydrate = (snapshot: RuntimeSnapshot) => {
      if (!mountedRef.current) return;
      syncMcpFromSnapshot(snapshot);
      syncBackgroundFromSnapshot(snapshot);
      setIndexGeneration(snapshot.indexGeneration || "0");
      setIndexLastCheck(snapshot.recentPatrol ? "最近巡检完成" : "索引已载入");
      if (snapshot.recentPatrol) setPatrolSummary({ kind: "run", run: snapshot.recentPatrol });
    };
    if (onGetLatestRuntime) {
      void onGetLatestRuntime()
        .then((snapshot) => hydrate(snapshot ?? runtime))
        .catch(() => hydrate(runtime));
    } else {
      hydrate(runtime);
    }
  }, []);

  const patrolSummaryText = summarizePatrol(patrolSummary);

  const chooseTheme = (value: ThemePreference) => {
    if (themePreference === value) return;
    onThemePreference(value);
  };

  const graphMode = normalizeGraphMode(graphPreferences.mode);
  const graphModeOptions = ["classic", "wander"] as const;
  const chooseGraphMode = (value: GraphMode) => {
    if (graphMode === value) return;
    onGraphPreferencesChange({ ...graphPreferences, mode: value });
    onToast(value === "wander" ? t("已切换为「无界漫游」") : t("已切换为「经典星团」"));
  };

  const moveGraphMode = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    current: GraphMode,
  ) => {
    const index = graphModeOptions.indexOf(current);
    let nextIndex = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % graphModeOptions.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + graphModeOptions.length) % graphModeOptions.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = graphModeOptions.length - 1;
    else return;
    event.preventDefault();
    const group = event.currentTarget.closest('[role="radiogroup"]');
    const next = graphModeOptions[nextIndex];
    chooseGraphMode(next);
    window.requestAnimationFrame(() => {
      group?.querySelector<HTMLButtonElement>(`[data-graph-mode="${next}"]`)?.focus();
    });
  };

  const moveTypograpyChoice = <T extends string,>(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    current: T,
    options: readonly T[],
    choose: (next: T) => void,
  ) => {
    const index = options.indexOf(current);
    let nextIndex = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % options.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = options.length - 1;
    else return;
    event.preventDefault();
    const group = event.currentTarget.closest('[role="radiogroup"]');
    const next = options[nextIndex];
    choose(next);
    window.requestAnimationFrame(() => {
      group?.querySelector<HTMLButtonElement>(`[data-typography-choice="${next}"]`)?.focus();
    });
  };
  const typographyTicks = Array.from({ length: 7 }, (_, index) => <span key={index} />);
  const globalWidthOptions = ["standard", "wide"] as const;
  const globalSpacingOptions = ["normal", "relaxed"] as const;
  const languageOptions = ["zh-CN", "en"] as const;

  const commitGraphLimit = (raw: string = graphLimitDraft): boolean => {
    const trimmed = raw.trim();
    const value = Number(trimmed);
    const valid =
      /^\d+$/.test(trimmed) &&
      Number.isInteger(value) &&
      value >= GRAPH_MAX_NODES_MIN &&
      value <= GRAPH_MAX_NODES_MAX;
    if (!valid) {
      setGraphLimitError(t("请输入 {min}–{max} 之间的整数。", { min: GRAPH_MAX_NODES_MIN, max: GRAPH_MAX_NODES_MAX }));
      return false;
    }
    setGraphLimitError("");
    setGraphLimitDraft(String(value));
    const persistedInvalid =
      runtimeRef.current !== null && !isValidGraphMaxNodes(runtimeRef.current.settings.ui.graph_max_nodes);
    if (value !== normalizeGraphMaxNodes(graphPreferences.maxNodes) || persistedInvalid) {
      onGraphPreferencesChange({ ...graphPreferences, maxNodes: value });
      onToast(t("图谱单页最多显示节点数已设为 {value}", { value }));
    }
    return true;
  };

  const settleMcp = (seq: number, failed: boolean) => {
    if (failed) mcpHadFailureRef.current = true;
    if (seq !== mcpSeqRef.current || !mcpHadFailureRef.current) return;
    mcpHadFailureRef.current = false;
    const latest = runtimeRef.current;
    if (latest) syncMcpFromSnapshot(latest);
  };

  const applyStdio = (
    nextEnabled: boolean,
    nextPermissions: WritePermission[],
    pendingKey: string | null = null,
  ) => {
    setMcpError("");
    const seq = ++mcpSeqRef.current;
    if (pendingKey) setControlPending(pendingKey, true);
    setMcpPending((value) => value + 1);
    const finish = (failed: boolean) => {
      settleMcp(seq, failed);
      if (pendingKey) setControlPending(pendingKey, false);
      setMcpPending((value) => Math.max(0, value - 1));
    };
    if (!runtimeRef.current || !onSaveStdio) {
      window.setTimeout(() => {
        finish(false);
        if (seq === mcpSeqRef.current) {
          onToast(nextEnabled ? t("本地 stdio 已即时开启（界面演示）") : t("本地 stdio 已即时关闭（界面演示）"));
        }
      }, 120);
      return;
    }
    void onSaveStdio(nextEnabled, nextPermissions)
      .then((snapshot) => {
        runtimeRef.current = snapshot;
        finish(false);
        if (seq === mcpSeqRef.current) {
          setMcpError("");
          onToast(nextEnabled ? t("本地 stdio 已即时开启并写入配置") : t("本地 stdio 已即时关闭并写入配置"));
        }
      })
      .catch((error) => {
        finish(true);
        if (seq === mcpSeqRef.current) {
          const message = error instanceof Error ? error.message : String(error);
          setMcpError(t("切换本地 stdio 失败：{message}", { message }));
          onToast(t("本地 stdio 设置未生效，已恢复原配置"));
        }
      });
  };

  const toggleStdio = () => {
    const next = !stdio;
    setStdio(next);
    applyStdio(next, stdioPermissions, "switch:stdio");
  };

  const toggleStdioPermission = (permission: WritePermission) => {
    const next = toggleWritePermission(stdioPermissions, permission);
    setStdioPermissions(next);
    applyStdio(stdio, next, `permission:stdio:${permission}`);
  };

  const endpointPayload = (
    draft: EndpointDraftState,
  ): Pick<
    RuntimeDesktopSettings["http"],
    "enabled" | "bind_addr" | "port" | "permissions" | "bearer_token"
  > => {
    return {
      enabled: draft.enabled,
      bind_addr: draft.bindAddr.trim(),
      port: Number(draft.port),
      permissions: normalizePermissions(draft.permissions),
      bearer_token: draft.token.trim() || null,
    };
  };

  const httpsPayload = (
    draft: HttpsDraftState,
  ): Pick<
    RuntimeDesktopSettings["https"],
    | "enabled"
    | "bind_addr"
    | "port"
    | "permissions"
    | "bearer_token"
    | "tls_cert_pem"
    | "tls_key_pem"
    | "tls_auto_generated"
    | "tls_cert_path"
    | "tls_key_path"
  > => ({
    ...endpointPayload(draft),
    tls_cert_pem: draft.tlsCert.trim() || null,
    tls_key_pem: draft.tlsKey.trim() || null,
    tls_auto_generated: draft.tlsAuto,
    tls_cert_path: null,
    tls_key_path: null,
  });

  const commitEndpoint = async (
    protocol: EndpointProtocol,
    candidateHttp: EndpointDraftState,
    candidateHttps: HttpsDraftState,
    toastText: string,
    pendingKey: string | null = null,
  ): Promise<{ ok: boolean; error?: string }> => {
    const validation =
      validateEndpointDraft(protocol === "http" ? candidateHttp : candidateHttps, protocol) ||
      validateEndpointDraft(
        protocol === "http" ? candidateHttps : candidateHttp,
        protocol === "http" ? "https" : "http",
      ) ||
      validateEndpointPair(candidateHttp, candidateHttps);
    if (validation) {
      setMcpError(validation);
      return { ok: false, error: validation };
    }
    const seq = ++mcpSeqRef.current;
    if (protocol === "http") {
      httpDraftRef.current = candidateHttp;
      setHttpDraft(candidateHttp);
    } else {
      httpsDraftRef.current = candidateHttps;
      setHttpsDraft(candidateHttps);
    }
    setMcpError("");
    if (pendingKey) setControlPending(pendingKey, true);
    setMcpPending((value) => value + 1);
    if (!runtimeRef.current || !onUpdateRuntimeSettings) {
      try {
        await sleep(120);
        let finalHttps = candidateHttps;
        if (finalHttps.enabled && !finalHttps.tlsCert.trim() && !finalHttps.tlsKey.trim()) {
          finalHttps = { ...finalHttps, tlsCert: DEMO_AUTO_CERT, tlsKey: DEMO_AUTO_KEY, tlsAuto: true };
        }
        // Balance the shared busy count even when a newer demo request
        // superseded this one; otherwise the status badge would stay busy.
        setMcpPending((value) => Math.max(0, value - 1));
        if (seq === mcpSeqRef.current) {
          httpDraftRef.current = candidateHttp;
          setHttpDraft(candidateHttp);
          httpsDraftRef.current = finalHttps;
          setHttpsDraft(finalHttps);
          onToast(t("{text}（界面演示）", { text: toastText }));
        }
        return { ok: true };
      } finally {
        if (pendingKey) setControlPending(pendingKey, false);
      }
    }
    try {
      const snapshot = await onUpdateRuntimeSettings((latest) =>
        protocol === "http"
          ? { ...latest, http: { ...latest.http, ...endpointPayload(candidateHttp) } }
          : { ...latest, https: { ...latest.https, ...httpsPayload(candidateHttps) } },
      );
      runtimeRef.current = snapshot;
      if (seq === mcpSeqRef.current) {
        syncMcpFromSnapshot(snapshot);
        onToast(toastText);
      }
      setMcpPending((value) => Math.max(0, value - 1));
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latest = runtimeRef.current;
      if (latest) syncMcpFromSnapshot(latest);
      if (seq === mcpSeqRef.current) {
        setMcpError(t("应用 MCP 设置失败：{message}", { message }));
        setMcpPending((value) => Math.max(0, value - 1));
        onToast(t("MCP 设置未生效，已恢复原配置"));
      }
      return { ok: false, error: t("应用 MCP 设置失败：{message}", { message }) };
    } finally {
      if (pendingKey) setControlPending(pendingKey, false);
    }
  };

  const toggleEndpoint = (protocol: EndpointProtocol) => {
    if (protocol === "http") {
      const current = httpDraftRef.current;
      const next = current.enabled
        ? { ...current, enabled: false }
        : { ...current, enabled: true, token: current.token.trim() ? current.token : makeToken() };
      void commitEndpoint(
        "http",
        next,
        httpsDraftRef.current,
        current.enabled ? t("本机 HTTP 服务已关闭") : t("本机 HTTP 服务已开启"),
        "switch:http",
      );
      return;
    }
    const current = httpsDraftRef.current;
    const next = current.enabled
      ? { ...current, enabled: false }
      : { ...current, enabled: true, token: current.token.trim() ? current.token : makeToken() };
    void commitEndpoint(
      "https",
      httpDraftRef.current,
      next,
      current.enabled ? t("本机 HTTPS 服务已关闭") : t("本机 HTTPS 服务已开启"),
      "switch:https",
    );
  };

  const toggleEndpointPermission = (
    protocol: EndpointProtocol,
    permission: WritePermission,
  ) => {
    const label = protocol === "http" ? "HTTP" : "HTTPS";
    if (protocol === "http") {
      const current = httpDraftRef.current;
      const permissions = toggleWritePermission(current.permissions, permission);
      void commitEndpoint(
        "http",
        { ...current, permissions },
        httpsDraftRef.current,
        t("{label} 写权限已更新为「{summary}」", { label, summary: permissionSummary(permissions) }),
        `permission:http:${permission}`,
      );
      return;
    }
    const current = httpsDraftRef.current;
    const permissions = toggleWritePermission(current.permissions, permission);
    void commitEndpoint(
      "https",
      httpDraftRef.current,
      { ...current, permissions },
      t("{label} 写权限已更新为「{summary}」", { label, summary: permissionSummary(permissions) }),
      `permission:https:${permission}`,
    );
  };

  const commitToken = (protocol: EndpointProtocol, value: string) => {
    const label = protocol === "http" ? "HTTP" : "HTTPS";
    if (protocol === "http") {
      const current = httpDraftRef.current;
      if (value === current.token) return;
      void commitEndpoint("http", { ...current, token: value }, httpsDraftRef.current, t("{label} 访问令牌已更新", { label }));
      return;
    }
    const current = httpsDraftRef.current;
    if (value === current.token) return;
    void commitEndpoint("https", httpDraftRef.current, { ...current, token: value }, t("{label} 访问令牌已更新", { label }));
  };

  const generateToken = (protocol: EndpointProtocol, rotate: boolean) => {
    const label = protocol === "http" ? "HTTP" : "HTTPS";
    const toastText = rotate ? t("已轮换 {label} 访问令牌", { label }) : t("已生成 {label} 访问令牌", { label });
    if (protocol === "http") {
      const current = httpDraftRef.current;
      void commitEndpoint("http", { ...current, token: makeToken() }, httpsDraftRef.current, toastText);
      return;
    }
    const current = httpsDraftRef.current;
    void commitEndpoint("https", httpDraftRef.current, { ...current, token: makeToken() }, toastText);
  };

  const copyToken = async (protocol: EndpointProtocol) => {
    const current = protocol === "http" ? httpDraftRef.current : httpsDraftRef.current;
    if (!current.token.trim()) {
      onToast(t("当前没有令牌"));
      return;
    }
    try {
      await navigator.clipboard.writeText(current.token);
      onToast(t("已复制令牌"));
    } catch {
      onToast(t("复制失败，请检查系统剪贴板权限"));
    }
  };

  const openSubModal = (kind: Exclude<SubModal, null>, trigger?: HTMLElement) => {
    const active = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    subReturnFocusRef.current = active;
    setSubError("");
    setSubSaving(false);
    const http = httpDraftRef.current;
    const https = httpsDraftRef.current;
    if (kind === "httpListen") {
      setSubDraft({ bindAddr: http.bindAddr, port: http.port });
    } else if (kind === "httpsListen") {
      setSubDraft({ bindAddr: https.bindAddr, port: https.port });
    } else if (kind === "tls") {
      setSubDraft({ cert: https.tlsCert, key: https.tlsKey });
    } else if (kind === "patrol") {
      setSubDraft({ cron: cronInput, scopes: { ...scopes } });
    } else {
      setSubDraft(null);
    }
    setSubModal(kind);
  };

  const closeSubModal = (restoreFocus = true, force = false) => {
    if (!force && isKeySubModal(subModal) && keyBusyRef.current) return;
    const trigger = subReturnFocusRef.current;
    subReturnFocusRef.current = null;
    setSubModal(null);
    setSubDraft(null);
    setSubError("");
    setSubSaving(false);
    if (restoreFocus && trigger) {
      window.requestAnimationFrame(() => {
        if (mountedRef.current && document.contains(trigger)) trigger.focus({ preventScroll: true });
      });
    }
  };

  useEffect(() => {
    if (!subModal) return;
    const panel = subPanelRef.current;
    window.requestAnimationFrame(() => {
      if (!panel) return;
      const selector =
        subModal === "stdio"
          ? "#stdioConfigCopyBtn"
          : subModal === "httpConfig"
            ? "#httpConfigCopyBtn"
            : subModal === "httpsConfig"
              ? "#httpsConfigCopyBtn"
              : subModal === "httpListen"
                ? "#httpBindAddr"
                : subModal === "httpsListen"
                  ? "#httpsBindAddr"
                  : subModal === "tls"
                    ? "#mcpTlsCert"
                    : subModal === "patrol"
                      ? "#inspectCronInput"
                      : subModal === "rotateKey"
                        ? "#keyRotateConfirm"
                        : subModal === "exportKey"
                          ? "#keyExportPassphrase"
                          : "#keyImportFileButton";
      const target = panel.querySelector<HTMLElement>(selector) ?? panel;
      target.focus({ preventScroll: true });
    });
    const handleKey = (event: KeyboardEvent) => {
      // A listbox opened from a select inside the dialog owns Escape/Tab
      // first; only the next Escape closes the dialog itself.
      if (
        document.activeElement instanceof Element &&
        document.activeElement.closest(".info-select-menu")
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeSubModal();
        return;
      }
      if (event.key !== "Tab" || !subPanelRef.current) return;
      const focusables = Array.from(
        subPanelRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [subModal]);

  const stdioArgs = ["mcp", "--vault", runtime?.vault ?? "<VAULT_PATH>"];
  const stdioConfigText = [
    "{",
    '  "mcpServers": {',
    '    "vein": {',
    '      "command": "vein",',
    `      "args": [${stdioArgs.map((arg) => JSON.stringify(arg)).join(", ")}]`,
    "    }",
    "  }",
    "}",
  ].join("\n");

  const copyStdioConfig = async () => {
    try {
      await navigator.clipboard.writeText(stdioConfigText);
      onToast(runtime ? t("已复制 stdio 客户端配置（使用当前本地 vault 路径）") : t("已复制 stdio 客户端配置；使用时请把 <VAULT_PATH> 换成实际 vault 路径"));
    } catch {
      onToast(t("复制失败，请检查系统剪贴板权限"));
    }
  };

  const httpConfigText = endpointClientConfigText("http", httpDraft);
  const httpConfigHint = endpointClientConfigHint("http", httpDraft);
  const httpsConfigText = endpointClientConfigText("https", httpsDraft);
  const httpsConfigHint = endpointClientConfigHint("https", httpsDraft);
  const copyEndpointConfig = async (protocol: EndpointProtocol) => {
    const draft = protocol === "http" ? httpDraftRef.current : httpsDraftRef.current;
    try {
      await navigator.clipboard.writeText(endpointClientConfigText(protocol, draft));
      onToast(t("已复制配置"));
    } catch {
      onToast(t("复制失败，请检查系统剪贴板权限"));
    }
  };

  const saveHttpListen = async () => {
    if (!subDraft || !("bindAddr" in subDraft)) return;
    const isHttps = subModal === "httpsListen";
    const bindAddr = subDraft.bindAddr.trim();
    const port = String(subDraft.port).replace(/\D/g, "").slice(0, 5);
    let http = httpDraftRef.current;
    let https = httpsDraftRef.current;
    if (isHttps) https = { ...https, bindAddr, port: port || https.port };
    else http = { ...http, bindAddr, port: port || http.port };
    const validation =
      validateEndpointDraft(isHttps ? https : http, isHttps ? "https" : "http") ||
      validateEndpointPair(http, https);
    if (validation) {
      setSubError(validation);
      const portRelated = validation === t("端口须为 1–65535 的整数。") || validation === t("HTTP 与 HTTPS 不能使用相同的监听地址和端口。");
      const field = portRelated ? (isHttps ? "#httpsPort" : "#httpPort") : isHttps ? "#httpsBindAddr" : "#httpBindAddr";
      window.requestAnimationFrame(() => subPanelRef.current?.querySelector<HTMLElement>(field)?.focus());
      return;
    }
    setSubSaving(true);
    const result = await commitEndpoint(isHttps ? "https" : "http", http, https, isHttps ? t("HTTPS 监听配置已保存") : t("HTTP 监听配置已保存"));
    setSubSaving(false);
    if (result.ok) closeSubModal();
    else setSubError(result.error ?? t("监听配置未保存。"));
  };

  const saveTls = async () => {
    if (!subDraft || !("cert" in subDraft)) return;
    const cert = subDraft.cert.trim();
    const key = subDraft.key.trim();
    if (!cert || !key) {
      setSubError(t("TLS 公钥与私钥需成对配置。"));
      return;
    }
    setSubSaving(true);
    const candidate = { ...httpsDraftRef.current, tlsCert: cert, tlsKey: key, tlsAuto: false };
    const result = await commitEndpoint("https", httpDraftRef.current, candidate, t("TLS 证书已保存并应用"));
    setSubSaving(false);
    if (result.ok) closeSubModal();
    else setSubError(result.error ?? t("TLS 证书未保存，请检查后重试。"));
  };

  const runInspectionNow = () => {
    if (inspectBusy) return;
    setInspectError("");
    setInspectBusy(true);
    const currentRuntime = runtimeRef.current;
    if (currentRuntime && onRunPatrolNow) {
      void (async () => {
        try {
          const snapshot = await onRunPatrolNow();
          runtimeRef.current = snapshot;
          const run = snapshot.recentPatrol;
          if (run) setPatrolSummary({ kind: "run", run });
          onToast(t("已运行真实只读巡检"));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setInspectError(t("巡检失败：{message}", { message }));
          onToast(t("巡检失败，请查看错误信息"));
        } finally {
          setInspectBusy(false);
        }
      })();
      return;
    }
    window.setTimeout(() => {
      setInspectBusy(false);
      const now = new Date();
      const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const summaryState: PatrolSummaryState = {
        kind: "demo",
        clock,
        reviewed: scopes.review,
        indexChecked: scopes.index,
      };
      setPatrolSummary(summaryState);
      const { title, body } = summarizePatrol(summaryState);
      if (inAppNotify) {
        onAddNotification?.({
          id: `notice-manual-${Date.now()}`,
          group: t("今天"),
          kind: t("巡检摘要"),
          time: t("刚刚"),
          title: t("2 条笔记需要重新评审"),
          body: `${title}\n${body}`,
          action: t("显示评审笔记"),
          target: "filter:review",
          unread: true,
        });
      }
      onToast(t("巡检完成（界面演示）；真实后台只读巡检待接入"));
    }, 620);
  };

  const applyBackgroundChange = async (
    update: (background: RuntimeDesktopSettings["background"]) => RuntimeDesktopSettings["background"],
    toastText: string,
    pendingKey: string | null = null,
  ): Promise<boolean> => {
    setInspectError("");
    const seq = ++backgroundSeqRef.current;
    if (pendingKey) setControlPending(pendingKey, true);
    try {
      if (!runtimeRef.current || !onUpdateRuntimeSettings) {
        await sleep(120);
        onToast(t("{text}（界面演示）", { text: toastText }));
        return true;
      }
      const snapshot = await onUpdateRuntimeSettings((latest) => ({
        ...latest,
        background: update(latest.background),
      }));
      runtimeRef.current = snapshot;
      if (seq === backgroundSeqRef.current) {
        syncBackgroundFromSnapshot(snapshot);
        onToast(toastText);
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latest = runtimeRef.current;
      if (latest) syncBackgroundFromSnapshot(latest);
      if (seq === backgroundSeqRef.current) {
        setInspectError(t("应用失败：{message}", { message }));
        onToast(t("设置未生效，已恢复原配置"));
      }
      return false;
    } finally {
      if (pendingKey) setControlPending(pendingKey, false);
    }
  };

  const togglePatrolEnabled = () => {
    const next = !patrolEnabled;
    setPatrolEnabled(next);
    void applyBackgroundChange(
      (background) => ({ ...background, patrol: { ...background.patrol, enabled: next } }),
      next ? t("后台定时巡检已开启并即时生效") : t("后台定时巡检已关闭并即时生效"),
      "switch:patrolEnabled",
    );
  };

  const savePatrolConfig = async () => {
    if (!subDraft || !("cron" in subDraft)) return;
    const cron = subDraft.cron.trim().replace(/\s+/g, " ");
    const cronProblem = validateCronExpression(cron);
    if (cronProblem) {
      setSubError(cronProblem);
      window.requestAnimationFrame(() => subPanelRef.current?.querySelector<HTMLElement>("#inspectCronInput")?.focus());
      return;
    }
    const nextScopes = { ...subDraft.scopes };
    setSubSaving(true);
    const ok = await applyBackgroundChange(
      (background) => ({
        ...background,
        patrol: {
          ...background.patrol,
          schedule: { kind: "cron", expression: cron },
          scope: {
            review_expired: nextScopes.review,
            link_structure: nextScopes.links,
            index_health: nextScopes.index,
          },
        },
      }),
      t("巡检配置已保存并生效"),
    );
    setSubSaving(false);
    if (ok) {
      setCronInput(cron);
      setScopes(nextScopes);
      closeSubModal();
    } else {
      setSubError(inspectError || t("巡检配置未保存，请重试。"));
    }
  };

  const toggleNotificationPaused = (paused: boolean) => {
    if (paused === notificationsPaused) return;
    setNotificationsPaused(paused);
    void applyBackgroundChange(
      (background) => ({
        ...background,
        patrol: { ...background.patrol, notifications_paused: paused },
      }),
      paused ? t("通知已暂停并即时生效") : t("通知已开启并即时生效"),
      "switch:notificationsPaused",
    );
  };

  const toggleAutoUpdatePreference = () => {
    if (pendingControls.has("switch:autoUpdate")) return;
    const pendingRequest = onToggleAutoUpdate?.();
    if (!pendingRequest) return;
    setControlPending("switch:autoUpdate", true);
    void pendingRequest.finally(() => setControlPending("switch:autoUpdate", false));
  };

  const rebuildIndex = () => {
    if (indexBusy) return;
    setIndexBusy(true);
    if (runtimeRef.current && onRebuildIndex) {
      void (async () => {
        try {
          const snapshot = await onRebuildIndex();
          runtimeRef.current = snapshot;
          setIndexGeneration(snapshot.indexGeneration || "0");
          setIndexLastCheck("刚刚重建");
          onToast(t("索引缓存已重建并写入本地缓存"));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          onToast(message ? t("索引重建失败：{message}", { message }) : t("索引重建失败"));
        } finally {
          setIndexBusy(false);
        }
      })();
      return;
    }
    window.setTimeout(() => {
      setIndexBusy(false);
      setIndexGeneration((value) => String(Number(value) + 1));
      setIndexLastCheck("刚刚重建");
      onToast(t("索引缓存已重建（界面演示）"));
    }, 680);
  };

  const openConfigFile = async () => {
    if (runtimeRef.current) {
      try {
        const opened = await backendOpenRuntimeConfig();
        onToast(t("已打开本机运行时配置文件：{path}", { path: opened }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onToast(t("打开配置文件失败：{message}", { message }));
      }
      return;
    }
    const preview = {
      notice: t("知脉桌面端 · 本机 UI 设置预览（非运行时生效配置；不写入 vault）"),
      generatedAt: new Date().toISOString(),
      ui: {
        themePreference,
        stdio,
        stdioPermissions,
        http: {
          enabled: httpDraft.enabled,
          bindAddr: httpDraft.bindAddr,
          port: httpDraft.port,
          permissions: httpDraft.permissions,
          tokenConfigured: Boolean(httpDraft.token.trim()),
        },
        https: {
          enabled: httpsDraft.enabled,
          bindAddr: httpsDraft.bindAddr,
          port: httpsDraft.port,
          permissions: httpsDraft.permissions,
          tokenConfigured: Boolean(httpsDraft.token.trim()),
          tlsConfigured: Boolean(httpsDraft.tlsCert.trim() && httpsDraft.tlsKey.trim()),
          tlsAutoGenerated: httpsDraft.tlsAuto,
        },
        patrol: {
          enabled: patrolEnabled,
          cron: cronInput,
          scopes,
          systemNotify,
          inAppNotify,
          includeTitles,
          notificationsPaused,
          trayResident,
          autostart,
          lastSummary: { title: patrolSummaryText.title, body: patrolSummaryText.body },
        },
        index: { generation: indexGeneration, lastCheck: t(indexLastCheck) },
      },
    };
    const content = JSON.stringify(preview, null, 2);
    try {
      const opened = await openSettingsPreview(content);
      if (opened) {
        onToast(t("已打开本机设置预览文件（仅 UI 状态，不作用于运行时或 vault）"));
        return;
      }
      downloadTextFile("zhimai-settings-preview.json", content, "application/json");
      onToast(t("已下载本机设置预览文件（仅 UI 状态，不作用于运行时或 vault）"));
    } catch (error) {
      console.error("Unable to open settings preview", error);
      onToast(t("打开设置预览失败，请重试"));
    }
  };

  // ---- Encrypted key management -------------------------------------------------
  const openKeyRotate = (trigger?: HTMLElement) => {
    setKeyError("");
    openSubModal("rotateKey", trigger);
  };

  const openKeyExport = (trigger?: HTMLElement) => {
    setKeyError("");
    setKeyPassphrase("");
    setKeyPassphraseConfirm("");
    setKeyPassphraseVisible(false);
    openSubModal("exportKey", trigger);
  };

  const openKeyImport = (trigger?: HTMLElement) => {
    setKeyError("");
    setKeyFileError("");
    setKeyPassphrase("");
    setKeyPassphraseVisible(false);
    setKeyImportFile(null);
    openSubModal("importKey", trigger);
  };

  const confirmRotateKey = async () => {
    if (keyDemo || keyBusyRef.current || !keyStatus) return;
    keyBusyRef.current = "rotate";
    setKeyError("");
    setKeyBusy("rotate");
    try {
      const status = await rotateSecretKey();
      if (!mountedRef.current) return;
      keyLoadSeqRef.current += 1;
      setKeyLoading(false);
      setKeyLoadError("");
      setKeyStatus(status);
      closeSubModal(true, true);
      onToast(t("已更换主密钥 · {count} 个秘密已重新包裹，笔记未改写", { count: status.secrets_count ?? 0 }));
    } catch (error) {
      if (!mountedRef.current) return;
      setKeyError(t("更换主密钥失败：{error}", { error: errorText(error) }));
    } finally {
      keyBusyRef.current = null;
      if (mountedRef.current) setKeyBusy(null);
    }
  };

  const confirmExportKey = async () => {
    if (keyDemo || keyBusyRef.current) return;
    const length = passphraseLength(keyPassphrase);
    if (length < 12) {
      setKeyError(t("恢复口令至少需要 12 个字符（当前 {length} 个）。", { length }));
      return;
    }
    if (keyPassphrase !== keyPassphraseConfirm) {
      setKeyError(t("两次输入的恢复口令不一致。"));
      return;
    }
    keyBusyRef.current = "export";
    setKeyError("");
    setKeyBusy("export");
    try {
      const backup = await exportSecretKeyBackup(keyPassphrase);
      if (!mountedRef.current) return;
      const filename = keyBackupFilename();
      downloadTextFile(filename, backup, "application/json");
      closeSubModal(true, true);
      onToast(t("已导出恢复备份 {filename} · 请妥善保存恢复口令", { filename }));
    } catch (error) {
      if (!mountedRef.current) return;
      setKeyError(t("导出恢复备份失败：{error}", { error: errorText(error) }));
    } finally {
      keyBusyRef.current = null;
      if (mountedRef.current) setKeyBusy(null);
    }
  };

  const confirmImportKey = async () => {
    if (keyDemo || keyBusyRef.current) return;
    if (!keyImportFile) {
      setKeyError(t("请选择恢复备份文件（.veinkey）。"));
      return;
    }
    if (!keyPassphrase) {
      setKeyError(t("请输入恢复口令。"));
      return;
    }
    keyBusyRef.current = "import";
    setKeyError("");
    setKeyBusy("import");
    try {
      const status = await importSecretKeyBackup(keyImportFile.text, keyPassphrase);
      if (!mountedRef.current) return;
      keyLoadSeqRef.current += 1;
      setKeyLoading(false);
      setKeyLoadError("");
      setKeyStatus(status);
      closeSubModal(true, true);
      onToast(t("已导入恢复备份 · {count} 个秘密块已恢复", { count: status.secrets_count ?? 0 }));
    } catch (error) {
      if (!mountedRef.current) return;
      // The backend validates before replacing the keystore; keep this dialog
      // open with the selected file so the user can correct the passphrase.
      setKeyError(t("导入恢复失败：{error}", { error: errorText(error) }));
    } finally {
      keyBusyRef.current = null;
      if (mountedRef.current) setKeyBusy(null);
    }
  };

  const handleKeyFileChange = async (event: ReactChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Allow selecting the same file again after a failed attempt.
    input.value = "";
    setKeyError("");
    setKeyFileError("");
    if (!file) return;
    try {
      const text = await file.text();
      if (!mountedRef.current) return;
      if (!text.trim()) {
        setKeyImportFile(null);
        setKeyFileError(t("备份文件内容为空，请选择有效的 .veinkey 恢复备份。"));
        return;
      }
      setKeyImportFile({ name: file.name, text });
    } catch (error) {
      if (!mountedRef.current) return;
      setKeyImportFile(null);
      setKeyFileError(t("无法读取备份文件：{error}", { error: errorText(error) }));
    }
  };

  // ---- MCP derived presentation -------------------------------------------------
  const displayKeyStatus = keyDemo ? DEMO_KEY_STATUS : keyStatus;
  const keyInProgress = keyBusy !== null;
  const keyActionsDisabled = keyDemo || keyInProgress || !keyStatus;
  // Import recovery must stay reachable even when status cannot be read: a
  // corrupt or foreign keystore is exactly when the user needs to replace it.
  const keyImportDisabled = keyDemo || keyInProgress;
  const keyReadingPending =
    keyLoading || (!keyDemo && !keyStatus && keyLoadError.length === 0);
  const keyRotated = Boolean(displayKeyStatus?.rotated_at);
  const keySecretsCount = displayKeyStatus?.secrets_count ?? 0;
  const keyProtection = protectionLabel(displayKeyStatus?.protection);
  const keyProtectionHint =
    displayKeyStatus?.protection === "device-file"
      ? t("绑定本机设备密钥文件；换机或重装后用恢复备份。")
      : t("绑定当前系统账户；换机或重装后用恢复备份。");
  const keyDescription = t("保存在本机 JSON 密钥库中，由{protection}保护；你不需要输入或记住密钥。已为 {count} 个秘密块加密。", { protection: keyProtection, count: keySecretsCount });
  const keyBadge = keyDemo
    ? t("界面演示")
    : keyReadingPending
      ? t("正在读取…")
      : keyLoadError && !keyStatus
        ? t("读取失败")
        : keyStatus
          ? keyStatus.initialized
            ? t("已启用")
            : t("未启用")
          : t("未加载");
  const keyActionButtons = (
    <>
      <button
        className="page-action"
        data-key-action="rotate"
        type="button"
        disabled={keyActionsDisabled}
        title={keyDemo ? t("界面演示：未连接本机密钥库") : !keyStatus ? t("需要先读取密钥库状态") : undefined}
        onClick={(event) => openKeyRotate(event.currentTarget)}
      >
        <Icon name="ic-tabler-repeat-outline" /><span>{t("更换主密钥")}</span>
      </button>
      <button
        className="page-action"
        data-key-action="export"
        type="button"
        disabled={keyActionsDisabled}
        title={keyDemo ? t("界面演示：未连接本机密钥库") : !keyStatus ? t("需要先读取密钥库状态") : undefined}
        onClick={(event) => openKeyExport(event.currentTarget)}
      >
        <Icon name="ic-tabler-download-outline" /><span>{t("导出恢复备份")}</span>
      </button>
      <button
        className="page-action"
        data-key-action="import"
        type="button"
        disabled={keyImportDisabled}
        title={keyDemo ? t("界面演示：未连接本机密钥库") : undefined}
        onClick={(event) => openKeyImport(event.currentTarget)}
      >
        <Icon name="ic-tabler-arrow-back-up-outline" /><span>{t("导入恢复")}</span>
      </button>
    </>
  );
  const keyPassphraseLength = passphraseLength(keyPassphrase);
  const keyPassphraseShort = keyPassphraseLength > 0 && keyPassphraseLength < 12;
  const keyConfirmEmpty = keyPassphraseConfirm.length === 0;
  const keyConfirmMatches =
    !keyConfirmEmpty && keyPassphraseConfirm === keyPassphrase && keyPassphraseLength >= 12;
  const keyConfirmMismatch = !keyConfirmEmpty && (
    keyPassphraseConfirm !== keyPassphrase || keyPassphraseLength < 12
  );
  const effectiveHttp = runtime?.settings.http;
  const effectiveHttps = runtime?.settings.https;
  const httpRunning = runtime
    ? Boolean(runtime.httpStatus.http_running && effectiveHttp?.enabled)
    : Boolean(httpDraft.enabled);
  const httpsRunning = runtime
    ? Boolean(runtime.httpStatus.https_running && effectiveHttps?.enabled)
    : Boolean(httpsDraft.enabled);
  const activeHttpPermissions = normalizePermissions(
    runtime && effectiveHttp ? effectiveHttp.permissions : httpDraft.permissions,
  );
  const activeHttpsPermissions = normalizePermissions(
    runtime && effectiveHttps ? effectiveHttps.permissions : httpsDraft.permissions,
  );
  const activeHttpLabel = accessLabel(activeHttpPermissions);
  const activeHttpsLabel = accessLabel(activeHttpsPermissions);
  const stdioLabel = accessLabel(stdioPermissions);
  const httpServiceDesc = !httpDraft.enabled
    ? t("默认关闭；开启后在该协议地址上提供 MCP 服务。")
    : httpRunning
      ? t("运行中 · {url} · {access}", { url: `http://${runtime?.httpStatus.http_bound_addr ?? `${httpDraft.bindAddr}:${httpDraft.port}`}`, access: activeHttpLabel })
      : t("已停止。");
  const httpsServiceDesc = !httpsDraft.enabled
    ? t("默认关闭；开启后使用 TLS 提供 MCP 服务。")
    : httpsRunning
      ? t("运行中 · {url} · {access}", { url: `https://${runtime?.httpStatus.https_bound_addr ?? `${httpsDraft.bindAddr}:${httpsDraft.port}`}`, access: activeHttpsLabel })
      : mcpPending > 0 && (!httpsDraft.tlsCert.trim() || !httpsDraft.tlsKey.trim())
        ? t("正在准备自签名证书…")
        : t("已停止。");
  const tlsPairReady = Boolean(httpsDraft.tlsCert.trim() && httpsDraft.tlsKey.trim());
  const tlsSummary = tlsPairReady
    ? httpsDraft.tlsAuto
      ? t("已自动生成自签名证书，可替换为自己的证书。")
      : t("已配置公钥与私钥，用于 HTTPS 协议。")
    : Boolean(httpsDraft.tlsCert.trim()) !== Boolean(httpsDraft.tlsKey.trim())
      ? t("配置未完成，请补齐公钥与私钥。")
      : t("未配置，开启 HTTPS 时将自动生成自签名证书。");
  const badgeParts: string[] = [];
  if (stdio) badgeParts.push(`stdio ${stdioLabel}`);
  if (httpDraft.enabled) badgeParts.push(`HTTP ${activeHttpLabel}`);
  if (httpsDraft.enabled) badgeParts.push(`HTTPS ${activeHttpsLabel}`);
  const stateBadge = mcpPending > 0 ? t("正在应用…") : badgeParts.length ? badgeParts.join(" · ") : t("已关闭");

  const stopBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.target === event.currentTarget) closeSubModal();
  };

  const runtimeVaultPath = vaultPathForDisplay(runtime?.vault ?? "");
  const vaultNoteCount = runtime?.indexDocuments ?? 0;
  const vaultTargetKind = vaultLocationProbe?.kind ?? null;
  const vaultTargetSame =
    Boolean(vaultLocationTarget && runtimeVaultPath) &&
    comparableVaultPaths(vaultLocationTarget ?? "", runtimeVaultPath);
  const vaultTargetReady = Boolean(
    vaultLocationTarget &&
      vaultLocationProbe &&
      !vaultTargetSame &&
      (vaultTargetKind === "new" || vaultTargetKind === "existing"),
  );
  const vaultTargetHint = vaultLocationChecking
    ? t("正在检查…")
    : !vaultLocationTarget
      ? t("尚未选择")
      : vaultTargetSame
        ? t("与当前位置相同")
        : !vaultLocationProbe
          ? t("正在检查…")
          : vaultTargetKind === "new"
            ? t("空文件夹 · 可复制并切换")
            : vaultTargetKind === "existing"
              ? t("已有知脉笔记库 · 直接切换")
              : vaultTargetKind === "nonEmpty"
                ? t("非空且不是知脉笔记库")
                : t("无法访问");
  const vaultTargetMeta = !vaultLocationTarget
    ? t("请选择一个文件夹作为新位置")
    : !vaultLocationProbe
      ? t("正在检查所选位置…")
      : vaultTargetSame
        ? t("目标位置就是当前笔记库")
        : vaultTargetKind === "new"
          ? t("目标为空或尚不存在")
          : vaultTargetKind === "existing"
            ? t("已有笔记库 · {count} 篇笔记", { count: vaultLocationProbe.noteCount })
            : vaultTargetKind === "nonEmpty"
              ? t("此文件夹不是空的，也不是知脉笔记库")
              : vaultLocationProbe.message || t("无法访问该位置");
  const vaultModalDescription = !vaultLocationTarget
    ? t("先为当前笔记库选择一个新的位置。")
    : vaultTargetKind === "new"
      ? t("目标为空或尚不存在：复制到新位置，再切换过去。")
      : vaultTargetKind === "existing"
        ? t("目标已是知脉笔记库：直接切换过去。")
        : t("这个位置不能用作新的笔记库位置。");
  const vaultActionLabel = vaultTargetKind === "existing" ? t("切换到此笔记库") : t("复制并切换");
  const vaultTargetInvalidMessage =
    !vaultLocationTarget || vaultLocationChecking || !vaultLocationProbe
      ? ""
      : vaultTargetSame
        ? t("目标位置就是当前笔记库，请选择其他位置。")
        : vaultTargetKind === "nonEmpty"
          ? t("目标非空且不是知脉笔记库，无法作为新位置。请选择空文件夹或已有知脉笔记库所在的文件夹。")
          : vaultTargetKind === "unavailable"
            ? vaultLocationProbe.message || t("无法访问这个位置。")
            : "";

  const openVaultLocation = () => {
    if (!runtime || !onChangeVaultLocation) return;
    vaultLocationReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setVaultLocationTarget(null);
    setVaultLocationProbe(null);
    setVaultLocationError("");
    setVaultLocationBusy(false);
    setVaultLocationChecking(false);
    setVaultLocationOpen(true);
  };

  const closeVaultLocation = (restoreFocus = true) => {
    if (vaultLocationBusy) return;
    const trigger = vaultLocationReturnFocusRef.current;
    vaultLocationReturnFocusRef.current = null;
    setVaultLocationOpen(false);
    setVaultLocationTarget(null);
    setVaultLocationProbe(null);
    setVaultLocationError("");
    setVaultLocationChecking(false);
    if (restoreFocus && trigger) {
      window.requestAnimationFrame(() => {
        if (mountedRef.current && document.contains(trigger)) trigger.focus({ preventScroll: true });
      });
    }
  };

  const chooseVaultLocationTarget = async () => {
    if (vaultLocationBusy || vaultLocationChecking) return;
    setVaultLocationError("");
    setVaultLocationChecking(true);
    try {
      const picked = await vaultPickFolder(vaultLocationTarget ?? runtime?.vault ?? null);
      if (!picked) return;
      setVaultLocationTarget(picked);
      setVaultLocationProbe(null);
      const probe = await vaultProbe(picked);
      if (mountedRef.current) setVaultLocationProbe(probe);
    } catch (error) {
      if (mountedRef.current) {
        setVaultLocationError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (mountedRef.current) setVaultLocationChecking(false);
    }
  };

  const confirmVaultLocationChange = async () => {
    if (
      !onChangeVaultLocation ||
      !vaultLocationTarget ||
      !vaultLocationProbe ||
      vaultLocationBusy ||
      vaultLocationChecking ||
      vaultTargetSame ||
      !vaultTargetReady
    ) {
      return;
    }
    setVaultLocationBusy(true);
    setVaultLocationError("");
    try {
      await onChangeVaultLocation(vaultLocationTarget);
      window.location.reload();
    } catch (error) {
      if (!mountedRef.current) return;
      setVaultLocationBusy(false);
      setVaultLocationError(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    if (!vaultLocationOpen) return;
    const frame = window.requestAnimationFrame(() => {
      vaultLocationPanelRef.current?.focus({ preventScroll: true });
    });
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (vaultLocationBusy) return;
        const trigger = vaultLocationReturnFocusRef.current;
        vaultLocationReturnFocusRef.current = null;
        setVaultLocationOpen(false);
        setVaultLocationTarget(null);
        setVaultLocationProbe(null);
        setVaultLocationError("");
        setVaultLocationChecking(false);
        if (trigger) {
          window.requestAnimationFrame(() => {
            if (mountedRef.current && document.contains(trigger)) trigger.focus({ preventScroll: true });
          });
        }
        return;
      }
      if (event.key !== "Tab" || !vaultLocationPanelRef.current) return;
      const focusables = Array.from(
        vaultLocationPanelRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [vaultLocationOpen, vaultLocationBusy]);

  const subListen = subDraft && "bindAddr" in subDraft ? subDraft : null;
  const subTls = subDraft && "cert" in subDraft ? subDraft : null;
  const subPatrol = subDraft && "cron" in subDraft ? subDraft : null;

  return (
    <div className="app-modal-backdrop" id="settingsModal" onMouseDown={onClose}>
      <section
        className="app-modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settingsModalTitle"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="settings-modal-head">
          <h1 className="settings-modal-title" id="settingsModalTitle">{t("设置")}</h1>
          <div className="settings-modal-head-actions">
            <button className="page-action" type="button" title={runtime ? t("打开真实的本机运行时配置 desktop-settings.toml") : t("打开本机 UI 设置预览文件（不写入 vault，不是运行时生效配置）")} onClick={() => void openConfigFile()}>{t("打开配置文件")}</button>
            <button className="modal-close-btn" type="button" aria-label={t("关闭设置")} title={t("关闭 (Esc)")} onClick={onClose}>
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
        </header>
        <div className="settings-shell">
          <nav className="settings-nav" aria-label={t("设置分类")}>
            {NAV.map((item) => (
              <button
                className={`settings-nav-item${tab === item.id ? " is-active" : ""}`}
                type="button"
                aria-pressed={tab === item.id}
                key={item.id}
                onClick={() => onTabChange(item.id)}
              >
                <Icon name={item.icon} />
                <span>{t(item.label)}</span>
              </button>
            ))}
          </nav>
          <div className="settings-content settings-pane" id="settingsContent">
            {tab === "mcp" ? (
              <section className="settings-panel" data-settings-panel="mcp" aria-label={t("AI 与 MCP 设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("AI 与 MCP")}</h2>
                  <span className="settings-state" id="mcpStatusBadge" title={t("按当前已生效的设置显示；修改后自动校验并保存。")}>{stateBadge}</span>
                </div>
                {mcpError ? <p className="settings-inline-notice" role="alert" style={{ display: "block" }}>{mcpError}</p> : null}
                <p className="settings-section-label">{t("stdio 访问方式")}</p>
                <div className="settings-card" id="stdioCard" role="group" aria-label={t("本地 stdio 设置")}>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>{t("本地 stdio")}</h3>
                      <p>{t("按需启动，不常驻后台。")}</p>
                    </div>
                    <Switch checked={stdio} label={t("本地 stdio")} pending={pendingControls.has("switch:stdio")} onToggle={toggleStdio} />
                  </div>
                  {stdio ? (
                    <>
                      <div className="setting-row" id="stdioModeRow">
                        <div className="setting-copy">
                          <h3 id="stdioModeLabel">{t("stdio 写权限")}</h3>
                          <p>{t("四项彼此独立，可任意勾选；全不选为只读；读取与检索始终允许。勾选「加密」后，AI 才能使用加密内容。")}</p>
                        </div>
                        <SettingsSelect
                          id="stdioModeSelect"
                          labelId="stdioModeLabel"
                          multiple
                          value={stdioPermissions}
                          options={WRITE_PERMISSION_OPTIONS}
                          emptyLabel="只读"
                          pendingValues={pendingPermissionsFor("stdio")}
                          formatSummary={formatPermissionSelection}
                          onChange={(next) => {
                            if (isWritePermission(next)) {
                              toggleStdioPermission(next);
                            }
                          }}
                        />
                      </div>
                      <div className="setting-row" id="stdioClientConfigRow">
                        <div className="setting-copy">
                          <h3>{t("stdio 客户端配置")}</h3>
                          <p>{t("粘贴到 AI 客户端配置中。")}</p>
                        </div>
                        <button
                          className="page-action"
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => openSubModal("stdio", event.currentTarget)}
                        >
                          <Icon name="ic-tabler-code-outline" /><span>{t("查看配置")}</span>
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
                <p className="settings-section-label">{t("HTTP 访问方式")}</p>
                <div className="settings-card" id="httpServiceCard" role="group" aria-label={t("本机 HTTP 服务设置")}>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>{t("本机 HTTP 服务")}</h3>
                      <p>{httpServiceDesc}</p>
                    </div>
                    <Switch checked={httpDraft.enabled} label={t("本机 HTTP 服务")} pending={pendingControls.has("switch:http")} onToggle={() => toggleEndpoint("http")} />
                  </div>
                  {httpDraft.enabled ? (
                    <div className="http-config" id="mcpHttpConfig" role="group" aria-label={t("HTTP 协议设置")}>
                      <div className="http-config-row" id="httpWriteModeRow">
                        <div className="setting-copy">
                          <h3 id="httpWriteModeLabel">{t("HTTP 写权限")}</h3>
                          <p>{t("四项彼此独立，可任意勾选；全不选为只读；读取与检索始终允许。勾选「加密」后，AI 才能使用加密内容。")}</p>
                        </div>
                        <SettingsSelect
                          id="httpWriteModeSelect"
                          labelId="httpWriteModeLabel"
                          multiple
                          value={httpDraft.permissions}
                          options={WRITE_PERMISSION_OPTIONS}
                          emptyLabel="只读"
                          pendingValues={pendingPermissionsFor("http")}
                          formatSummary={formatPermissionSelection}
                          onChange={(next) => {
                            if (isWritePermission(next)) {
                              toggleEndpointPermission("http", next);
                            }
                          }}
                        />
                      </div>
                      <div className="http-config-row setting-row-stack">
                        <div className="setting-copy">
                          <h3>{t("Bearer 访问令牌")}</h3>
                          <p>{t("仅保存在本机，不写入笔记。")}</p>
                        </div>
                        <form
                          className="token-input-line"
                          id="mcpTokenForm"
                          autoComplete="off"
                          noValidate
                          onSubmit={(event) => event.preventDefault()}
                        >
                          <input
                            className="setting-input token-input"
                            id="mcpTokenInput"
                            type="password"
                            value={httpDraft.token}
                            onChange={(event) => {
                              const next = { ...httpDraftRef.current, token: event.target.value };
                              httpDraftRef.current = next;
                              setHttpDraft(next);
                            }}
                            onBlur={(event) => commitToken("http", event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                commitToken("http", event.currentTarget.value);
                              }
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={t("HTTP Bearer 访问令牌")}
                            placeholder={t("开启服务时自动生成令牌，也可粘贴自定义令牌")}
                          />
                          <div className="token-icon-actions" role="group" aria-label={t("HTTP 令牌操作")}>
                            <button className="page-action token-icon-btn" type="button" data-setting-action="generate-token" data-token-kind="http" title={t("生成令牌")} aria-label={t("生成 HTTP 令牌")} onClick={() => generateToken("http", false)}>
                              <Icon name="ic-tabler-lock-outline" />
                            </button>
                            <button className="page-action token-icon-btn" type="button" data-setting-action="rotate-token" data-token-kind="http" title={t("轮换令牌")} aria-label={t("轮换 HTTP 令牌")} onClick={() => generateToken("http", true)}>
                              <Icon name="ic-tabler-repeat-outline" />
                            </button>
                            <button className="page-action token-icon-btn" type="button" data-setting-action="copy-token" data-token-kind="http" title={t("复制令牌")} aria-label={t("复制 HTTP 令牌")} onClick={() => void copyToken("http")}>
                              <Icon name="ic-tabler-copy-outline" />
                            </button>
                          </div>
                        </form>
                      </div>
                      <div className="http-config-row" id="httpListenRow">
                        <div className="setting-copy">
                          <h3>{t("HTTP 监听地址与端口")}</h3>
                          <p>{t("仅本机监听，非本机访问请使用 HTTPS。")}</p>
                        </div>
                        <button className="page-action" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("httpListen", event.currentTarget)}>{t("配置")}</button>
                      </div>
                      <div className="http-config-row" id="httpClientConfigRow">
                        <div className="setting-copy">
                          <h3>{t("HTTP 客户端配置")}</h3>
                          <p>{t("粘贴到 AI 客户端配置中。")}</p>
                        </div>
                        <button
                          className="page-action"
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => openSubModal("httpConfig", event.currentTarget)}
                        >
                          <Icon name="ic-tabler-code-outline" /><span>{t("查看配置")}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
                <p className="settings-section-label">{t("HTTPS 访问方式")}</p>
                <div className="settings-card" id="httpsServiceCard" role="group" aria-label={t("本机 HTTPS 服务设置")}>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>{t("本机 HTTPS 服务")}</h3>
                      <p>{httpsServiceDesc}</p>
                    </div>
                    <Switch checked={httpsDraft.enabled} label={t("本机 HTTPS 服务")} pending={pendingControls.has("switch:https")} onToggle={() => toggleEndpoint("https")} />
                  </div>
                  {httpsDraft.enabled ? (
                    <div className="http-config" id="mcpHttpsConfig" role="group" aria-label={t("HTTPS 协议设置")}>
                      <div className="http-config-row" id="httpsWriteModeRow">
                        <div className="setting-copy">
                          <h3 id="httpsWriteModeLabel">{t("HTTPS 写权限")}</h3>
                          <p>{t("四项彼此独立，可任意勾选；全不选为只读；读取与检索始终允许。勾选「加密」后，AI 才能使用加密内容。")}</p>
                        </div>
                        <SettingsSelect
                          id="httpsWriteModeSelect"
                          labelId="httpsWriteModeLabel"
                          multiple
                          value={httpsDraft.permissions}
                          options={WRITE_PERMISSION_OPTIONS}
                          emptyLabel="只读"
                          pendingValues={pendingPermissionsFor("https")}
                          formatSummary={formatPermissionSelection}
                          onChange={(next) => {
                            if (isWritePermission(next)) {
                              toggleEndpointPermission("https", next);
                            }
                          }}
                        />
                      </div>
                      <div className="http-config-row setting-row-stack">
                        <div className="setting-copy">
                          <h3>{t("Bearer 访问令牌")}</h3>
                          <p>{t("仅保存在本机，不写入笔记。")}</p>
                        </div>
                        <form
                          className="token-input-line"
                          id="mcpHttpsTokenForm"
                          autoComplete="off"
                          noValidate
                          onSubmit={(event) => event.preventDefault()}
                        >
                          <input
                            className="setting-input token-input"
                            id="mcpHttpsTokenInput"
                            type="password"
                            value={httpsDraft.token}
                            onChange={(event) => {
                              const next = { ...httpsDraftRef.current, token: event.target.value };
                              httpsDraftRef.current = next;
                              setHttpsDraft(next);
                            }}
                            onBlur={(event) => commitToken("https", event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                commitToken("https", event.currentTarget.value);
                              }
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={t("HTTPS Bearer 访问令牌")}
                            placeholder={t("开启服务时自动生成令牌，也可粘贴自定义令牌")}
                          />
                          <div className="token-icon-actions" role="group" aria-label={t("HTTPS 令牌操作")}>
                            <button className="page-action token-icon-btn" type="button" data-setting-action="generate-token" data-token-kind="https" title={t("生成令牌")} aria-label={t("生成 HTTPS 令牌")} onClick={() => generateToken("https", false)}>
                              <Icon name="ic-tabler-lock-outline" />
                            </button>
                            <button className="page-action token-icon-btn" type="button" data-setting-action="rotate-token" data-token-kind="https" title={t("轮换令牌")} aria-label={t("轮换 HTTPS 令牌")} onClick={() => generateToken("https", true)}>
                              <Icon name="ic-tabler-repeat-outline" />
                            </button>
                            <button className="page-action token-icon-btn" type="button" data-setting-action="copy-token" data-token-kind="https" title={t("复制令牌")} aria-label={t("复制 HTTPS 令牌")} onClick={() => void copyToken("https")}>
                              <Icon name="ic-tabler-copy-outline" />
                            </button>
                          </div>
                        </form>
                      </div>
                      <div className="http-config-row" id="httpsListenRow">
                        <div className="setting-copy">
                          <h3>{t("HTTPS 监听地址与端口")}</h3>
                          <p>{t("独立于 HTTP 的监听地址与端口。")}</p>
                        </div>
                        <button className="page-action" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("httpsListen", event.currentTarget)}>{t("配置")}</button>
                      </div>
                      <div className="http-config-row" id="httpsTlsRow">
                        <div className="setting-copy">
                          <h3>{t("TLS 证书")}</h3>
                          <p id="mcpTlsSummary">{tlsSummary}</p>
                        </div>
                        <button className="page-action" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("tls", event.currentTarget)}>{t("配置")}</button>
                      </div>
                      <div className="http-config-row" id="httpsClientConfigRow">
                        <div className="setting-copy">
                          <h3>{t("HTTPS 客户端配置")}</h3>
                          <p>{t("粘贴到 AI 客户端配置中。")}</p>
                        </div>
                        <button
                          className="page-action"
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => openSubModal("httpsConfig", event.currentTarget)}
                        >
                          <Icon name="ic-tabler-code-outline" /><span>{t("查看配置")}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
                <div className="settings-status-line">
                  <button className="settings-details-toggle" id="mcpDetailsToggle" type="button" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((value) => !value)}>{detailsOpen ? t("收起详情") : t("诊断详情")}</button>
                </div>
                {detailsOpen ? (
                  <div className="settings-details" id="mcpDetailsPanel">
                    <p id="mcpDetailsEffective">
                      {t("当前生效：HTTP {http}；HTTPS {https}；HTTP 写权限：{httpPerms}；HTTPS 写权限：{httpsPerms}；stdio {stdioState}，写权限：{stdioPerms}。", { http: httpDraft.enabled && effectiveHttp?.enabled ? t("已开启") : t("已关闭"), https: httpsDraft.enabled && effectiveHttps?.enabled ? t("已开启") : t("已关闭"), httpPerms: permissionSummary(activeHttpPermissions), httpsPerms: permissionSummary(activeHttpsPermissions), stdioState: stdio ? t("已开启") : t("已关闭"), stdioPerms: permissionSummary(stdioPermissions) })}
                    </p>
                    {runtime ? (
                      <>
                        <p>{t("本地知识库：{path}", { path: runtime.vault })}</p>
                        <p>{t("运行时配置：{config} · 索引缓存：{cache}", { config: runtime.configFile, cache: runtime.cacheDir })}</p>
                        <p>{t("HTTP：{http}； HTTPS：{https}。", { http: runtime.httpStatus.http_running ? t("监听 {addr}", { addr: runtime.httpStatus.http_bound_addr ?? "" }) : runtime.httpStatus.http_error ? t("失败：{error}", { error: runtime.httpStatus.http_error }) : t("未运行"), https: runtime.httpStatus.https_running ? t("监听 {addr}", { addr: runtime.httpStatus.https_bound_addr ?? "" }) : runtime.httpStatus.https_error ? t("失败：{error}", { error: runtime.httpStatus.https_error }) : t("未运行") })}</p>
                      </>
                    ) : (
                      <p>{t("Tauri 桌面壳已经接入窗口与渲染层；MCP、配置持久化与后台巡检运行时尚未接回，此处设置保存在当前界面，不会被写入磁盘。")}</p>
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}

            {tab === "keys" ? (
              <section className="settings-panel" data-settings-panel="keys" aria-label={t("加密密钥设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("加密密钥")}</h2>
                  <span className="settings-state" id="keyStatusBadge" title={t("读取当前笔记库的本机密钥库状态。")}>{keyBadge}</span>
                </div>
                {keyDemo ? (
                  <p className="settings-inline-notice key-demo-notice" role="note">
                    {t("当前为界面演示，未连接本机密钥库；以下为设计示例，密钥操作已禁用。")}
                  </p>
                ) : null}
                {keyLoadError ? (
                  <div className="settings-inline-notice is-error key-load-error" role="alert">
                    <span>{keyLoadError}</span>
                    <button className="page-action" type="button" disabled={keyLoading} onClick={() => void loadKeyStatus()}>
                      <span>{keyLoading ? t("正在读取…") : t("重试")}</span>
                    </button>
                  </div>
                ) : null}
                {!displayKeyStatus ? (
                  <>
                    <p className="settings-section-label">{t("主密钥")}</p>
                    <div className="settings-card key-state-card">
                      <div className="setting-row key-hero" role="status">
                        <span className="key-mark" aria-hidden="true">
                          <Icon
                            name={
                              keyReadingPending
                                ? "ic-tabler-lock-outline"
                                : "ic-tabler-shield-exclamation-outline"
                            }
                          />
                        </span>
                        <div className="setting-copy">
                          <h3>{keyReadingPending ? t("正在读取密钥状态…") : t("无法读取本机密钥库")}</h3>
                          <p>
                            {keyReadingPending
                              ? t("正在确认当前笔记库的密钥库与保护方式。")
                              : t("密钥库无法读取时可导入恢复备份覆盖；更换主密钥与导出恢复备份需先恢复读取。")}
                          </p>
                        </div>
                        <span className={`key-status ${keyReadingPending ? "is-loading" : "is-error"}`}>
                          {keyReadingPending ? t("读取中") : t("读取失败")}
                        </span>
                      </div>
                      <div className="setting-row key-actions">
                        <div className="setting-copy">
                          <h3>{t("导入恢复")}</h3>
                          <p>
                            {t("可导入之前导出的 .veinkey 恢复备份，覆盖当前无法读取的密钥库；不会改写或删除笔记。")}
                          </p>
                        </div>
                        <div className="key-buttons">{keyActionButtons}</div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="settings-section-label">{t("主密钥")}</p>
                    <div className="settings-card">
                      <div className="setting-row key-hero">
                        <span className="key-mark" aria-hidden="true">
                          <Icon name="ic-tabler-shield-check-outline" />
                        </span>
                        <div className="setting-copy">
                          <h3>{keyRotated ? t("主密钥已更换") : t("主密钥已由系统自动生成")}</h3>
                          <p>{keyDescription}</p>
                        </div>
                        <span className="key-status">{keyDemo ? t("示例") : displayKeyStatus.initialized ? t("已启用") : t("未启用")}</span>
                      </div>
                      <div className="key-grid">
                        <div className="key-fact">
                          <span className="key-label">{t("密钥指纹")}</span>
                          <code className="key-mono" title={displayKeyStatus.fingerprint ?? undefined}>
                            {displayKeyStatus.fingerprint || "—"}
                          </code>
                          <span className="key-hint">{t("用于核对恢复备份；指纹不是密钥本身。")}</span>
                        </div>
                        <div className="key-fact">
                          <span className="key-label">{t("保护方式")}</span>
                          <span className="key-value">
                            <Icon name="ic-tabler-shield-check-outline" />
                            {keyProtection}
                          </span>
                          <span className="key-hint">{keyProtectionHint}</span>
                        </div>
                        <div className="key-fact">
                          <span className="key-label">{t("创建时间")}</span>
                          <span className="key-value">{formatKeyTime(displayKeyStatus.created_at)}</span>
                        </div>
                        <div className="key-fact">
                          <span className="key-label">{t("最近轮换")}</span>
                          <span className="key-value">
                            {displayKeyStatus.rotated_at ? formatKeyTime(displayKeyStatus.rotated_at) : t("尚未轮换")}
                          </span>
                        </div>
                      </div>
                      <div className="setting-row key-actions">
                        <div className="setting-copy">
                          <h3>{t("更换与恢复")}</h3>
                          <p>{t("更换主密钥只重新包裹数据密钥，不重写笔记；恢复备份用于重装或换机。")}</p>
                        </div>
                        <div className="key-buttons">
                          {keyActionButtons}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </section>
            ) : null}

            {tab === "inspect" ? (
              <section className="settings-panel" data-settings-panel="inspect" aria-label={t("巡检与通知设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("巡检与通知")}</h2>
                  <span className="settings-state">{patrolEnabled ? t("巡检已启用") : t("巡检已暂停")}</span>
                </div>
                <p className="settings-section-label">{t("后台巡检")}</p>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy"><h3>{t("后台定时巡检")}</h3><p>{t("只读检查，不修改笔记。")}</p></div>
                    <Switch checked={patrolEnabled} label={t("后台定时巡检")} pending={pendingControls.has("switch:patrolEnabled")} onToggle={togglePatrolEnabled} />
                  </div>
                  {patrolEnabled ? (
                    <div className="setting-row" id="inspectConfigRow">
                      <div className="setting-copy">
                        <h3>{t("巡检配置")}</h3>
                        <p>
                          <code className="http-config-cron" id="inspectCronSummary">{cronInput || DEFAULT_CRON}</code>
                          <span id="inspectScopeSummary"> · {scopeSummary(scopes)}</span>
                        </p>
                      </div>
                      <button className="page-action" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("patrol", event.currentTarget)}>{t("配置")}</button>
                    </div>
                  ) : null}
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>{t("立即运行一次")}</h3>
                      <p id="inspectRunCopy">{inspectBusy ? t("正在巡检…") : t("只读，不受定时开关影响。")}</p>
                    </div>
                    <button
                      className={`page-action${inspectBusy ? " is-busy" : ""}`}
                      id="runInspectBtn"
                      type="button"
                      disabled={inspectBusy}
                      aria-busy={inspectBusy}
                      title={t("立即运行一次只读巡检；不修改笔记")}
                      onClick={runInspectionNow}
                    >
                      <Icon name="ic-tabler-clock-check-outline" />
                      <span>{inspectBusy ? t("正在巡检…") : t("立即运行巡检")}</span>
                    </button>
                  </div>
                </div>
                <p className="settings-section-label">{t("最近一次巡检")}</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-last patrol-summary-row">
                    <div className="patrol-summary" id="patrolLastSummary">
                      <p className="patrol-summary-title">{patrolSummaryText.title}</p>
                      <p>{patrolSummaryText.body}</p>
                    </div>
                  </div>
                </div>
                <p className="settings-section-label">{t("通知")}</p>
                <div className="settings-card">
                  <div className="setting-row"><div className="setting-copy"><h3>{t("系统通知")}</h3><p>{t("巡检发现待处理项时提醒。")}</p></div><Switch checked={systemNotify} label={t("系统通知")} pending={pendingControls.has("switch:systemNotify")} onToggle={() => { const next = !systemNotify; setSystemNotify(next); void applyBackgroundChange((background) => ({ ...background, system_notifications: next }), next ? t("系统通知已开启并即时生效") : t("系统通知已关闭并即时生效"), "switch:systemNotify"); }} /></div>
                  <div className="setting-row"><div className="setting-copy"><h3>{t("应用内通知")}</h3><p>{t("写入通知中心。")}</p></div><Switch checked={inAppNotify} label={t("应用内通知")} pending={pendingControls.has("switch:inAppNotify")} onToggle={() => { const next = !inAppNotify; setInAppNotify(next); void applyBackgroundChange((background) => ({ ...background, in_app_notifications: next }), next ? t("应用内通知已开启并即时生效") : t("应用内通知已关闭并即时生效"), "switch:inAppNotify"); }} /></div>
            <div className="setting-row"><div className="setting-copy"><h3>{t("通知中包含标题")}</h3><p>{t("在系统通知与应用内通知正文中显示笔记标题（最多 5 个）。")}</p></div><Switch checked={includeTitles} label={t("通知中包含标题")} pending={pendingControls.has("switch:includeTitles")} onToggle={() => { const next = !includeTitles; setIncludeTitles(next); void applyBackgroundChange((background) => ({ ...background, include_titles_in_notifications: next }), next ? t("通知标题已开启并即时生效") : t("通知标题已关闭并即时生效"), "switch:includeTitles"); }} /></div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3>{t("通知状态")}</h3>
                      <p>{notificationsPaused ? t("当前：通知暂停，不会发送新的提醒。") : t("当前：通知开启，巡检发现待处理项时提醒。")}</p>
                    </div>
                    <Switch
                      checked={!notificationsPaused}
                      label={t("通知状态")}
                      pending={pendingControls.has("switch:notificationsPaused")}
                      onToggle={() => toggleNotificationPaused(!notificationsPaused)}
                    />
                  </div>
                </div>
                <p className="settings-section-label">{t("后台驻留")}</p>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy"><h3>{t("关闭窗口时驻留系统托盘")}</h3><p>{t("关闭窗口后继续在托盘运行。")}</p></div>
                    <Switch checked={trayResident} label={t("关闭窗口时驻留系统托盘")} pending={pendingControls.has("switch:trayResident")} onToggle={() => { const next = !trayResident; setTrayResident(next); void applyBackgroundChange((background) => ({ ...background, tray_resident: next }), next ? t("关闭窗口时驻留托盘已开启并即时生效") : t("关闭窗口时驻留托盘已关闭并即时生效"), "switch:trayResident"); }} />
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy"><h3>{t("开机自启")}</h3><p>{t("登录系统后自动启动。")}</p></div>
                    <Switch checked={autostart} label={t("开机自启")} pending={pendingControls.has("switch:autostart")} onToggle={() => { const next = !autostart; setAutostart(next); void applyBackgroundChange((background) => ({ ...background, autostart: next }), next ? t("开机自启已开启并即时生效") : t("开机自启已关闭并即时生效"), "switch:autostart"); }} />
                  </div>
                </div>
                {inspectError ? <p className="settings-inline-notice" role="alert" style={{ display: "block" }}>{inspectError}</p> : null}
              </section>
            ) : null}

            {tab === "data" ? (
              <section className="settings-panel" data-settings-panel="data" aria-label={t("数据与索引设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("数据与索引")}</h2>
                  <span className="settings-state">{indexBusy ? t("正在重建") : t("索引健康")}</span>
                </div>
                <p className="settings-section-label">{t("笔记库位置")}</p>
                <div className="settings-card vault-location-card">
                  <div className="setting-row vault-location-row">
                    <div className="setting-copy">
                      <div className="vault-location-title-line">
                        <h3>{t("当前路径")}</h3>
                        <code
                          className="vault-location-path"
                          title={runtimeVaultPath || undefined}
                        >
                          {runtimeVaultPath || t("示例工作区（未接入）")}
                        </code>
                      </div>
                      <p className="vault-location-meta">
                        {runtime
                          ? t("共 {count} 篇笔记 · Markdown 原文件保存在这里。", { count: vaultNoteCount })
                          : t("当前为界面示例，未读取本机笔记库。")}
                      </p>
                    </div>
                    <button
                      className="page-action"
                      id="changeVaultLocationBtn"
                      type="button"
                      disabled={!runtime || !onChangeVaultLocation}
                      onClick={openVaultLocation}
                    >
                      <Icon name="ic-tabler-folder-open-outline" />
                      <span>{t("更改位置…")}</span>
                    </button>
                  </div>
                </div>
                <p className="settings-section-label">{t("本地索引")}</p>
                <div className="settings-card">
                  <div className="index-overview">
                  <div><span className="index-label">{t("索引版本")}</span><strong className="index-mono" id="indexGeneration" title={indexGeneration}>{indexGeneration}</strong></div>
                    <div><span className="index-label">{t("最近校验")}</span><strong>{t(indexLastCheck)}</strong></div>
                    <div><span className="index-label">{runtime ? t("已索引") : t("异常项")}</span><strong>{runtime ? t("{count} 篇", { count: runtime.indexDocuments }) : t("0 项")}</strong></div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-copy"><h3>{t("重建索引")}</h3><p>{t("仅重建检索缓存，不改笔记。")}</p></div>
                    <button
                      className={`page-action${indexBusy ? " is-busy" : ""}`}
                      id="rebuildIndexBtn"
                      type="button"
                      disabled={indexBusy}
                      aria-busy={indexBusy}
                      onClick={rebuildIndex}
                    >
                      <Icon name="ic-tabler-arrow-back-up-outline" />
                      <span>{indexBusy ? t("正在重建索引…") : t("重建索引")}</span>
                    </button>
                  </div>
                </div>
                <p className="settings-section-label">{t("运行状态与诊断")}</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-stack">
                    <div className="setting-copy">
                      <h3>{t("运行状态")}</h3>
                      <div className="runtime-status" aria-live="polite">
                        <p>{t("HTTP MCP：{status} · 系统托盘：{tray} · 后台驻留：{resident}", { status: runtime ? (runtime.httpStatus.running ? t("运行中 {addr}", { addr: runtime.httpStatus.bound_addr ?? "" }) : runtime.httpStatus.error ? t("失败：{error}", { error: runtime.httpStatus.error }) : t("已停止")) : httpRunning ? t("已配置（未监听）") : t("已停止"), tray: runtime ? (trayAvailable ? t("可用（托盘菜单可显示/退出）") : t("当前不可用；关闭驻留不会隐藏窗口")) : t("待接入"), resident: trayResident ? t("开") : t("不需要") })}</p>
                        <p>{t("vault：")}{runtime ? <span title={t("真实本地知识库")}>{runtime.vault}</span> : <span title={t("当前为示例工作区")}>&lt;VAULT_PATH&gt;</span>}{runtime ? "" : t("（待接入）")}</p>
                        <p>{t("本机配置目录：")}{runtime ? runtime.configDir : <>&lt;CONFIG_DIR&gt;{t("（待接入）")}</>}</p>
                      </div>
                    </div>
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3 id="logCountTitle">{t("错误与警告（{count}）", { count: runtime?.logs.length ?? 0 })}</h3>
                      <p id="logCountDesc">{runtime?.logs.length ? runtime.logs.slice(-3).join(t("；")) : t("暂无记录。")}</p>
                    </div>
                    <button className="page-action" id="clearLogBtn" type="button" disabled title={t("当前没有记录")}>
                      <Icon name="ic-tabler-trash-outline" />
                      <span>{t("清空日志")}</span>
                    </button>
                  </div>
                </div>
              </section>
            ) : null}

            {tab === "graph" ? (
              <section className="settings-panel" data-settings-panel="graph" aria-label={t("图谱设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("图谱")}</h2>
                  <span className="settings-state" id="graphSettingsBadge">{t("上限 {count} 个", { count: normalizeGraphMaxNodes(graphPreferences.maxNodes) })}</span>
                </div>
                <p className="settings-inline-notice is-error" id="graphMaxNodesError" role="alert" hidden={!graphLimitError}>{graphLimitError}</p>
                <p className="settings-section-label">{t("图谱显示")}</p>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="graphModeLabel">{t("图谱模式")}</h3>
                      <p id="graphModeHelp">{t("图谱的浏览与缩放方式。")}</p>
                    </div>
                    <div
                      className="segmented settings-graph-mode-control"
                      id="graphModeControl"
                      role="radiogroup"
                      aria-labelledby="graphModeLabel"
                      aria-describedby="graphModeHelp"
                      style={{ "--segment-count": 2, "--segment-index": graphMode === "classic" ? 0 : 1 } as CSSProperties}
                    >
                      <span className="segment-indicator" aria-hidden="true" />
                      <button
                        className={`segmented-btn${graphMode === "classic" ? " is-selected" : ""}`}
                        type="button"
                        role="radio"
                        aria-checked={graphMode === "classic"}
                        tabIndex={graphMode === "classic" ? 0 : -1}
                        data-graph-mode="classic"
                        title={t("经典星团（原版）")}
                        onClick={() => chooseGraphMode("classic")}
                        onKeyDown={(event) => moveGraphMode(event, "classic")}
                      >
                        {t("经典星团")}
                      </button>
                      <button
                        className={`segmented-btn${graphMode === "wander" ? " is-selected" : ""}`}
                        type="button"
                        role="radio"
                        aria-checked={graphMode === "wander"}
                        tabIndex={graphMode === "wander" ? 0 : -1}
                        data-graph-mode="wander"
                        title={t("无界漫游（当前）")}
                        onClick={() => chooseGraphMode("wander")}
                        onKeyDown={(event) => moveGraphMode(event, "wander")}
                      >
                        {t("无界漫游")}
                      </button>
                    </div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3><label htmlFor="graphMaxNodesInput">{t("单页最多显示节点数")}</label></h3>
                      <p id="graphMaxNodesHelp">{t("一个图谱页面最多绘制多少个节点；只影响显示，不改笔记与链接。默认 {fallback}，可输入 {min}–{max}。", { fallback: GRAPH_MAX_NODES_DEFAULT, min: GRAPH_MAX_NODES_MIN, max: GRAPH_MAX_NODES_MAX })}</p>
                    </div>
                    <div className="graph-limit-control">
                      <input
                        className="setting-input graph-limit-input"
                        id="graphMaxNodesInput"
                        type="number"
                        min={GRAPH_MAX_NODES_MIN}
                        max={GRAPH_MAX_NODES_MAX}
                        step={1}
                        value={graphLimitDraft}
                        inputMode="numeric"
                        autoComplete="off"
                        aria-describedby="graphMaxNodesHelp graphMaxNodesError"
                        aria-invalid={graphLimitError ? true : undefined}
                        onChange={(event) => {
                          setGraphLimitDraft(event.target.value);
                          if (graphLimitError) setGraphLimitError("");
                        }}
                        onBlur={() => {
                          commitGraphLimit();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                            return;
                          }
                          // Esc closes the settings modal. Commit a valid draft
                          // first; an invalid draft keeps the modal open.
                          if (event.key === "Escape" && !commitGraphLimit()) {
                            event.preventDefault();
                            event.stopPropagation();
                          }
                        }}
                      />
                      <span className="graph-limit-unit" aria-hidden="true">{t("个")}</span>
                    </div>
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3>{t("图谱布局")}</h3>
                      <p>{t("固定采用自由链式布局，不提供网格切换。")}</p>
                    </div>
                    <span className="settings-state">{t("自由链式")}</span>
                  </div>
                </div>
              </section>
            ) : null}

            {tab === "appearance" ? (
              <section className="settings-panel" data-settings-panel="appearance" aria-label={t("外观设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("外观")}</h2>
                  <span className="settings-state">{resolvedTheme === "dark" ? t("墨台 · 暗色") : t("纸白 · 亮色")}</span>
                </div>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="settingsLanguageLabel">{t("界面语言")}</h3>
                      <p>{t("切换后立即应用，并在下次启动时保留。默认中文。")}</p>
                    </div>
                    <div
                      className="segmented settings-typography-control settings-language-control"
                      id="settingsLanguageControl"
                      role="radiogroup"
                      aria-labelledby="settingsLanguageLabel"
                      style={{ "--segment-count": 2, "--segment-index": language === "en" ? 1 : 0 } as CSSProperties}
                    >
                      <span className="segment-indicator" aria-hidden="true" />
                      {languageOptions.map((value) => {
                        const selected = language === value;
                        return (
                          <button
                            className={`segmented-btn${selected ? " is-selected" : ""}`}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-language-choice={value}
                            data-typography-choice={value}
                            tabIndex={selected ? 0 : -1}
                            key={value}
                            onClick={() => onLanguageChange?.(value)}
                            onKeyDown={(event) =>
                              moveTypograpyChoice(event, language, languageOptions, (next) =>
                                onLanguageChange?.(next),
                              )
                            }
                          >
                            {value === "zh-CN" ? t("中文") : t("English")}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="setting-row setting-row-stack setting-row-last theme-mode-row">
                    <div className="setting-copy">
                      <h3>{t("主题模式")}</h3>
                    </div>
                    <div
                      className="theme-mode-control"
                      role="radiogroup"
                      aria-label={t("主题模式")}
                      style={{ "--segment-count": 3, "--segment-index": themePreference === "system" ? 0 : themePreference === "dark" ? 1 : 2 } as CSSProperties}
                    >
                      <span className="segment-indicator" aria-hidden="true" />
                      {([
                        ["system", "跟随系统", "ic-tabler-device-desktop-outline"],
                        ["dark", "暗色", "ic-tabler-moon-outline"],
                        ["light", "亮色", "ic-tabler-sun-outline"],
                      ] as const).map(([value, label, icon]) => (
                        <button
                          className={`theme-mode-btn${themePreference === value ? " is-active" : ""}`}
                          type="button"
                          role="radio"
                          aria-checked={themePreference === value}
                          tabIndex={themePreference === value ? 0 : -1}
                          key={value}
                          onClick={() => chooseTheme(value)}
                        >
                          <Icon name={icon} />
                          <span>{t(label)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <p className="settings-section-label">{t("全局阅读样式")}</p>
                <div className="settings-card settings-typography-card">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="settingsWidthLabel">{t("页面宽度")}</h3>
                      <p>{t("未单独调整的笔记默认使用的行宽。")}</p>
                    </div>
                    <div
                      className="segmented settings-typography-control"
                      id="settingsWidthControl"
                      role="radiogroup"
                      aria-labelledby="settingsWidthLabel"
                      style={{ "--segment-count": 2, "--segment-index": globalNoteStyle.pageWidth === "wide" ? 1 : 0 } as CSSProperties}
                    >
                      <span className="segment-indicator" aria-hidden="true" />
                      {globalWidthOptions.map((value) => {
                        const selected = globalNoteStyle.pageWidth === value;
                        return (
                          <button
                            className={`segmented-btn${selected ? " is-selected" : ""}`}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-global-width={value}
                            data-typography-choice={value}
                            tabIndex={selected ? 0 : -1}
                            key={value}
                            onClick={() => onGlobalNoteStyleChange({ pageWidth: value })}
                            onKeyDown={(event) =>
                              moveTypograpyChoice(event, globalNoteStyle.pageWidth, globalWidthOptions, (next) =>
                                onGlobalNoteStyleChange({ pageWidth: next }),
                              )
                            }
                          >
                            {value === "standard" ? t("标宽") : t("超宽")}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="settingsFontSizeLabel">{t("正文大小")}</h3>
                      <p>{t("默认 14px，可调 12–18px；不改标题与表格。")}</p>
                    </div>
                    <div className="utility-size-box settings-size-box">
                      <div className="utility-range-area">
                        <input
                          className="utility-range"
                          id="settingsFontSize"
                          type="range"
                          min={NOTE_BODY_SIZE_MIN}
                          max={NOTE_BODY_SIZE_MAX}
                          step="1"
                          value={globalNoteStyle.bodySize}
                          aria-labelledby="settingsFontSizeLabel"
                          aria-valuetext={t("{size} 像素", { size: globalNoteStyle.bodySize })}
                          onChange={(event) => onGlobalNoteStyleChange({ bodySize: Number(event.currentTarget.value) })}
                        />
                        <div className="utility-range-ticks" aria-hidden="true">
                          {typographyTicks}
                        </div>
                      </div>
                      <output className="utility-size-value" id="settingsFontSizeValue" htmlFor="settingsFontSize">
                        {globalNoteStyle.bodySize}px
                      </output>
                    </div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="settingsSpacingLabel">{t("段间距")}</h3>
                      <p>{t("宽松会让段落、列表与引用之间多留 8\u00a0px。")}</p>
                    </div>
                    <div
                      className="segmented settings-typography-control"
                      id="settingsSpacingControl"
                      role="radiogroup"
                      aria-labelledby="settingsSpacingLabel"
                      style={{ "--segment-count": 2, "--segment-index": globalNoteStyle.paragraphSpacing === "relaxed" ? 1 : 0 } as CSSProperties}
                    >
                      <span className="segment-indicator" aria-hidden="true" />
                      {globalSpacingOptions.map((value) => {
                        const selected = globalNoteStyle.paragraphSpacing === value;
                        return (
                          <button
                            className={`segmented-btn${selected ? " is-selected" : ""}`}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-global-spacing={value}
                            data-typography-choice={value}
                            tabIndex={selected ? 0 : -1}
                            key={value}
                            onClick={() => onGlobalNoteStyleChange({ paragraphSpacing: value })}
                            onKeyDown={(event) =>
                              moveTypograpyChoice(event, globalNoteStyle.paragraphSpacing, globalSpacingOptions, (next) =>
                                onGlobalNoteStyleChange({ paragraphSpacing: next }),
                              )
                            }
                          >
                            {value === "normal" ? t("常规") : t("宽松")}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3 id="settingsAutospaceLabel">{t("中英文自动间距")}</h3>
                      <p>{t("在中文与英文、数字之间留出细小空隙，不改动原文。")}</p>
                    </div>
                    <button
                      className="switch"
                      id="settingsAutospace"
                      type="button"
                      role="switch"
                      aria-checked={globalNoteStyle.autospace}
                      aria-labelledby="settingsAutospaceLabel"
                      onClick={() => onGlobalNoteStyleChange({ autospace: !globalNoteStyle.autospace })}
                    />
                  </div>
                </div>
              </section>
            ) : null}

            {tab === "update" ? (
              <section className="settings-panel" data-settings-panel="update" aria-label={t("更新与关于设置")}>
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">{t("更新与关于")}</h2>
                  <span className="settings-state">{t("预览版")}</span>
                </div>
                <p className="settings-section-label">{t("更新设置")}</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3>{t("自动更新")}</h3>
                      <p>{t("自动检查并下载新版本；安装或重启前仍会向你确认。")}</p>
                    </div>
                    <Switch
                      checked={autoUpdate}
                      label={t("自动更新")}
                      pending={pendingControls.has("switch:autoUpdate")}
                      onToggle={toggleAutoUpdatePreference}
                    />
                  </div>
                </div>
                <p className="settings-section-label">{t("关于")}</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-last update-about-row">
                    <div className="setting-copy">
                      <h3>{t("版本号")}</h3>
                    </div>
                    <span className="update-about-version">v{appVersion}</span>
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </section>

      {subModal ? (
        <div className="settings-sub-backdrop" id="settingsSubBackdrop" onMouseDown={stopBackdrop}>
          {subModal === "stdio" ? (
            <section className="app-modal settings-sub-modal sub-modal-config" id="subStdioModal" data-submodal-panel="stdio" role="dialog" aria-modal="true" aria-labelledby="subStdioTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subStdioTitle">{t("stdio 客户端配置")}</h2>
                  <p className="sub-modal-desc">{runtime ? t("粘贴到 AI 客户端的 MCP 配置中；已填入当前 vault 的绝对路径，可按需修改。") : <>{t("粘贴到 AI 客户端的 MCP 配置中，将 ")}<code className="inline-code">&lt;VAULT_PATH&gt;</code>{t(" 替换为实际 vault 路径。")}</>}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label={t("关闭 stdio 客户端配置")} title={t("关闭 (Esc)")} onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                <pre className="config-code"><code id="stdioConfigCode">{stdioConfigText}</code></pre>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action is-primary" id="stdioConfigCopyBtn" type="button" onClick={() => void copyStdioConfig()}><Icon name="ic-tabler-copy-outline" /><span>{t("复制")}</span></button>
              </footer>
            </section>
          ) : null}

          {subModal === "httpConfig" ? (
            <section className="app-modal settings-sub-modal sub-modal-config" id="subHttpConfigModal" data-submodal-panel="httpConfig" role="dialog" aria-modal="true" aria-labelledby="subHttpConfigTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subHttpConfigTitle">{t("HTTP 客户端配置")}</h2>
                  <p className="sub-modal-desc">{t("粘贴到 AI 客户端的 MCP 配置中。请把 ")}<code className="inline-code">{t("<访问令牌>")}</code>{t(" 替换为 HTTP 的「Bearer 访问令牌」；含真实令牌的配置请勿分享。")}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label={t("关闭 HTTP 客户端配置")} title={t("关闭 (Esc)")} onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                <pre className="config-code" id="httpConfigCode" tabIndex={0} aria-label={t("HTTP 客户端配置代码")}><code>{httpConfigText}</code></pre>
                <p className="sub-modal-hint" id="httpConfigHint">{httpConfigHint}</p>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action is-primary" id="httpConfigCopyBtn" type="button" onClick={() => void copyEndpointConfig("http")}><Icon name="ic-tabler-copy-outline" /><span>{t("复制")}</span></button>
              </footer>
            </section>
          ) : null}

          {subModal === "httpsConfig" ? (
            <section className="app-modal settings-sub-modal sub-modal-config" id="subHttpsConfigModal" data-submodal-panel="httpsConfig" role="dialog" aria-modal="true" aria-labelledby="subHttpsConfigTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subHttpsConfigTitle">{t("HTTPS 客户端配置")}</h2>
                  <p className="sub-modal-desc">{t("粘贴到 AI 客户端的 MCP 配置中。请把 ")}<code className="inline-code">{t("<访问令牌>")}</code>{t(" 替换为 HTTPS 的「Bearer 访问令牌」；含真实令牌的配置请勿分享。")}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label={t("关闭 HTTPS 客户端配置")} title={t("关闭 (Esc)")} onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                <pre className="config-code" id="httpsConfigCode" tabIndex={0} aria-label={t("HTTPS 客户端配置代码")}><code>{httpsConfigText}</code></pre>
                <p className="sub-modal-hint" id="httpsConfigHint">{httpsConfigHint}</p>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action is-primary" id="httpsConfigCopyBtn" type="button" onClick={() => void copyEndpointConfig("https")}><Icon name="ic-tabler-copy-outline" /><span>{t("复制")}</span></button>
              </footer>
            </section>
          ) : null}

          {subModal === "httpListen" || subModal === "httpsListen" ? (
            <section className={`app-modal settings-sub-modal sub-modal-listen`} id={subModal === "httpListen" ? "subHttpListenModal" : "subHttpsListenModal"} data-submodal-panel={subModal} role="dialog" aria-modal="true" aria-labelledby={subModal === "httpListen" ? "subHttpListenTitle" : "subHttpsListenTitle"} tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id={subModal === "httpListen" ? "subHttpListenTitle" : "subHttpsListenTitle"}>{subModal === "httpListen" ? t("HTTP 监听地址与端口") : t("HTTPS 监听地址与端口")}</h2>
                  <p className="sub-modal-desc">{subModal === "httpListen" ? t("仅支持本机监听地址；非本机访问请使用 HTTPS。") : t("独立于 HTTP 的地址与端口；非本机访问需配置 TLS。")}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label={t("关闭监听地址与端口")} title={t("关闭 (Esc)")} onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                {subError ? <p className="settings-inline-notice is-error" id={subModal === "httpListen" ? "subHttpListenError" : "subHttpsListenError"} role="alert">{subError}</p> : null}
                <div className="sub-modal-grid is-address-port">
                  <label className="sub-modal-field" htmlFor={subModal === "httpListen" ? "httpBindAddr" : "httpsBindAddr"}>
                    <span className="sub-modal-field-label">{t("监听地址")}</span>
                    <input
                      className="setting-input"
                      id={subModal === "httpListen" ? "httpBindAddr" : "httpsBindAddr"}
                      type="text"
                      value={subListen?.bindAddr ?? ""}
                      onChange={(event) => setSubDraft({ bindAddr: event.target.value, port: subListen?.port ?? "" })}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label className="sub-modal-field" htmlFor={subModal === "httpListen" ? "httpPort" : "httpsPort"}>
                    <span className="sub-modal-field-label">{t("端口")}</span>
                    <input
                      className="setting-input"
                      id={subModal === "httpListen" ? "httpPort" : "httpsPort"}
                      type="text"
                      inputMode="numeric"
                      maxLength={5}
                      value={subListen?.port ?? ""}
                      onChange={(event) => setSubDraft({ bindAddr: subListen?.bindAddr ?? "", port: event.target.value.replace(/\D/g, "").slice(0, 5) })}
                      autoComplete="off"
                    />
                  </label>
                </div>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action" type="button" onClick={() => closeSubModal()}>{t("取消")}</button>
                <button className="page-action is-primary" id={subModal === "httpListen" ? "subHttpListenSave" : "subHttpsListenSave"} type="button" disabled={subSaving} onClick={() => void saveHttpListen()}>{t("保存")}</button>
              </footer>
            </section>
          ) : null}

          {subModal === "tls" ? (
            <section className="app-modal settings-sub-modal sub-modal-tls" id="subTlsModal" data-submodal-panel="tls" role="dialog" aria-modal="true" aria-labelledby="subTlsTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subTlsTitle">{t("TLS 证书")}</h2>
                  <p className="sub-modal-desc">{t("配置本机 HTTPS 使用的公钥与私钥。你可以在首次自动生成的自签名证书基础上替换为自己的证书。")}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label={t("关闭 TLS 证书")} title={t("关闭 (Esc)")} onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                {subError ? <p className="settings-inline-notice is-error" id="subTlsError" role="alert">{subError}</p> : null}
                <label className="sub-modal-field" htmlFor="mcpTlsCert">
                  <span className="sub-modal-field-label">{t("公钥")}</span>
                  <textarea className="setting-input sub-modal-textarea" id="mcpTlsCert" value={subTls?.cert ?? ""} onChange={(event) => setSubDraft({ cert: event.target.value, key: subTls?.key ?? "" })} spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" />
                </label>
                <label className="sub-modal-field" htmlFor="mcpTlsKey">
                  <span className="sub-modal-field-label">{t("私钥")}</span>
                  <textarea className="setting-input sub-modal-textarea" id="mcpTlsKey" value={subTls?.key ?? ""} onChange={(event) => setSubDraft({ cert: subTls?.cert ?? "", key: event.target.value })} spellCheck={false} placeholder="-----BEGIN PRIVATE KEY-----" />
                </label>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action" type="button" onClick={() => closeSubModal()}>{t("取消")}</button>
                <button className="page-action is-primary" id="subTlsSave" type="button" disabled={subSaving} onClick={() => void saveTls()}>{t("保存")}</button>
              </footer>
            </section>
          ) : null}

          {subModal === "patrol" ? (
            <section className="app-modal settings-sub-modal sub-modal-patrol" id="subPatrolModal" data-submodal-panel="patrol" role="dialog" aria-modal="true" aria-labelledby="subPatrolTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subPatrolTitle">{t("巡检配置")}</h2>
                  <p className="sub-modal-desc">{t("使用 5 段 Cron 表达式设置本机后台巡检时间，并选择只读检查的范围。")}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label={t("关闭巡检配置")} title={t("关闭 (Esc)")} onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                {subError ? <p className="settings-inline-notice is-error" id="subPatrolError" role="alert">{subError}</p> : null}
                <label className="sub-modal-field" htmlFor="inspectCronInput">
                  <span className="sub-modal-field-label">{t("Cron 表达式")}</span>
                  <input
                    className="setting-input sub-modal-cron-input"
                    id="inspectCronInput"
                    type="text"
                    value={subPatrol?.cron ?? ""}
                    onChange={(event) => setSubDraft({ cron: event.target.value, scopes: subPatrol?.scopes ?? { review: true, links: true, index: true } })}
                    placeholder="* * * * *"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <span className="sub-modal-hint" id="inspectCronHelp">{t("分 时 日 月 周（本机时间）；支持 *、*/步长、范围和逗号列表。")}</span>
                </label>
                <div className="sub-modal-field">
                  <span className="sub-modal-field-label" id="inspectScopesLabel">{t("检查范围")}</span>
                  <SettingsSelect
                    multiple
                    id="inspectScopes"
                    labelId="inspectScopesLabel"
                    value={INSPECT_SCOPE_IDS.filter((id) => (subPatrol?.scopes[id] ?? false))}
                    options={INSPECT_SCOPE_OPTIONS}
                    allLabel="全部范围"
                    emptyLabel="未选择范围"
                    onChange={(scope) => {
                      if (!subDraft || !("scopes" in subDraft)) return;
                      if (scope === "review" || scope === "links" || scope === "index") {
                        setSubDraft({ ...subDraft, scopes: { ...subDraft.scopes, [scope]: !subDraft.scopes[scope] } });
                      }
                    }}
                  />
                </div>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action" type="button" onClick={() => closeSubModal()}>{t("取消")}</button>
                <button className="page-action is-primary" id="subPatrolSave" type="button" disabled={subSaving} onClick={() => void savePatrolConfig()}>{t("保存")}</button>
              </footer>
            </section>
          ) : null}

          {subModal === "rotateKey" ? (
            <section className="app-modal settings-sub-modal sub-modal-key" id="subKeyRotateModal" data-submodal-panel="rotateKey" role="dialog" aria-modal="true" aria-labelledby="subKeyRotateTitle" aria-describedby="subKeyRotateDesc" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subKeyRotateTitle">{t("更换主密钥？")}</h2>
                  <p className="sub-modal-desc">{t("只重新包裹，不重写笔记。")}</p>
                </div>
                <button
                  className="modal-close-btn"
                  type="button"
                  aria-label={t("关闭更换主密钥")}
                  title={t("关闭 (Esc)")}
                  disabled={keyInProgress}
                  onClick={() => closeSubModal()}
                >
                  <Icon name="ic-tabler-x-outline" />
                </button>
              </header>
              <div className="sub-modal-body">
                {keyError ? <p className="settings-inline-notice is-error" role="alert">{keyError}</p> : null}
                <p className="key-sub-desc" id="subKeyRotateDesc">{t("将生成新的主密钥，并只用它重新包裹现有的数据密钥。")}</p>
                <ul className="key-bullet-list">
                  <li>
                    <Icon name="ic-tabler-circle-check-outline" />
                    <span><strong>{t("笔记不改写")}</strong>{t("：Markdown 里的密文块保持原样，不需要重新保存。")}</span>
                  </li>
                  <li>
                    <Icon name="ic-tabler-circle-check-outline" />
                    <span><strong>{t("内容不丢失")}</strong>{t("：现有秘密会用新的主密钥重新包裹。")}</span>
                  </li>
                  <li>
                    <Icon name="ic-tabler-circle-check-outline" />
                    <span><strong>{t("旧主密钥立即作废")}</strong>{t("：更换后请重新导出恢复备份。")}</span>
                  </li>
                </ul>
                <div className="key-callout">
                  <Icon name="ic-tabler-shield-check-outline" />
                  <p>{t("这个操作不需要你输入或记住密钥，也不需要再次打开笔记。")}</p>
                </div>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action" type="button" disabled={keyInProgress} onClick={() => closeSubModal()}>{t("取消")}</button>
                <button
                  className="page-action is-primary"
                  id="keyRotateConfirm"
                  type="button"
                  disabled={keyInProgress || keyDemo || !keyStatus}
                  aria-busy={keyBusy === "rotate"}
                  onClick={() => void confirmRotateKey()}
                >
                  <span>{keyBusy === "rotate" ? t("正在更换…") : t("确认更换")}</span>
                </button>
              </footer>
            </section>
          ) : null}

          {subModal === "exportKey" ? (
            <section className="app-modal settings-sub-modal sub-modal-key" id="subKeyExportModal" data-submodal-panel="exportKey" role="dialog" aria-modal="true" aria-labelledby="subKeyExportTitle" aria-describedby="subKeyExportDesc" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subKeyExportTitle">{t("导出恢复备份")}</h2>
                  <p className="sub-modal-desc" id="subKeyExportDesc">{t("用于重装、换机或密钥库损坏后的恢复。")}</p>
                </div>
                <button
                  className="modal-close-btn"
                  type="button"
                  aria-label={t("关闭导出恢复备份")}
                  title={t("关闭 (Esc)")}
                  disabled={keyInProgress}
                  onClick={() => closeSubModal()}
                >
                  <Icon name="ic-tabler-x-outline" />
                </button>
              </header>
              <div className="sub-modal-body">
                {keyError ? <p className="settings-inline-notice is-error" role="alert">{keyError}</p> : null}
                <div className="key-callout">
                  <Icon name="ic-tabler-shield-check-outline" />
                  <p><strong>{t("备份包含主密钥与数据密钥，不包含笔记正文。")}</strong>{t("界面不会显示或复制任何真实密钥；知脉也不会保存恢复口令。")}</p>
                </div>
                <div className="sub-modal-field">
                  <label className="sub-modal-field-label" htmlFor="keyExportPassphrase">{t("恢复口令")}</label>
                  <div className="token-input-line key-passphrase-line">
                    <input
                      className="setting-input key-passphrase-input"
                      id="keyExportPassphrase"
                      type={keyPassphraseVisible ? "text" : "password"}
                      value={keyPassphrase}
                      onChange={(event) => {
                        setKeyPassphrase(event.target.value);
                        if (keyError) setKeyError("");
                      }}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={t("至少 12 个字符")}
                      aria-describedby="keyExportPassphraseHint"
                      aria-invalid={keyPassphraseShort ? true : undefined}
                      disabled={keyInProgress}
                    />
                    <button
                      className="page-action token-icon-btn"
                      type="button"
                      aria-label={keyPassphraseVisible ? t("隐藏恢复口令") : t("显示恢复口令")}
                      aria-pressed={keyPassphraseVisible}
                      title={keyPassphraseVisible ? t("隐藏恢复口令") : t("显示恢复口令")}
                      disabled={keyInProgress}
                      onClick={() => setKeyPassphraseVisible((value) => !value)}
                    >
                      <Icon name="ic-tabler-eye-outline" />
                    </button>
                  </div>
                  <p className={`key-field-hint${keyPassphraseShort ? " is-error" : ""}`} id="keyExportPassphraseHint">
                    {keyPassphraseShort
                      ? t("至少需要 12 个字符（当前 {length} 个）。", { length: keyPassphraseLength })
                      : t("至少 12 个字符；请保存在密码管理器等安全位置。")}
                  </p>
                </div>
                <div className="sub-modal-field">
                  <label className="sub-modal-field-label" htmlFor="keyExportPassphraseConfirm">{t("确认恢复口令")}</label>
                  <div className="token-input-line key-passphrase-line">
                    <input
                      className="setting-input key-passphrase-input"
                      id="keyExportPassphraseConfirm"
                      type={keyPassphraseVisible ? "text" : "password"}
                      value={keyPassphraseConfirm}
                      onChange={(event) => {
                        setKeyPassphraseConfirm(event.target.value);
                        if (keyError) setKeyError("");
                      }}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={t("再次输入恢复口令")}
                      aria-describedby="keyExportPassphraseConfirmHint"
                      aria-invalid={keyConfirmMismatch ? true : undefined}
                      disabled={keyInProgress}
                    />
                    <button
                      className="page-action token-icon-btn"
                      type="button"
                      aria-label={keyPassphraseVisible ? t("隐藏确认恢复口令") : t("显示确认恢复口令")}
                      aria-pressed={keyPassphraseVisible}
                      title={keyPassphraseVisible ? t("隐藏恢复口令") : t("显示恢复口令")}
                      disabled={keyInProgress}
                      onClick={() => setKeyPassphraseVisible((value) => !value)}
                    >
                      <Icon name="ic-tabler-eye-outline" />
                    </button>
                  </div>
                  <p
                    className={`key-field-hint${keyConfirmMatches ? " is-ok" : keyConfirmMismatch ? " is-error" : ""}`}
                    id="keyExportPassphraseConfirmHint"
                  >
                    {keyConfirmMatches ? (
                      <>
                        <Icon name="ic-tabler-circle-check-outline" />
                        <span>{t("两次输入一致")}</span>
                      </>
                    ) : keyConfirmEmpty
                      ? t("请再次输入恢复口令以确认。")
                      : keyPassphraseConfirm !== keyPassphrase
                        ? t("两次输入的恢复口令不一致。")
                        : t("两次输入一致，但恢复口令至少需要 12 个字符。")}
                  </p>
                </div>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action" type="button" disabled={keyInProgress} onClick={() => closeSubModal()}>{t("取消")}</button>
                <button
                  className="page-action is-primary"
                  id="keyExportConfirm"
                  type="button"
                  disabled={keyInProgress || keyDemo || !keyStatus}
                  aria-busy={keyBusy === "export"}
                  onClick={() => void confirmExportKey()}
                >
                  <Icon name="ic-tabler-download-outline" />
                  <span>{keyBusy === "export" ? t("正在导出…") : t("导出备份")}</span>
                </button>
              </footer>
            </section>
          ) : null}

          {subModal === "importKey" ? (
            <section className="app-modal settings-sub-modal sub-modal-key" id="subKeyImportModal" data-submodal-panel="importKey" role="dialog" aria-modal="true" aria-labelledby="subKeyImportTitle" aria-describedby="subKeyImportDesc" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subKeyImportTitle">{t("导入恢复备份")}</h2>
                  <p className="sub-modal-desc" id="subKeyImportDesc">{t("用恢复备份恢复本机的密钥库；不会改写或删除笔记。")}</p>
                </div>
                <button
                  className="modal-close-btn"
                  type="button"
                  aria-label={t("关闭导入恢复备份")}
                  title={t("关闭 (Esc)")}
                  disabled={keyInProgress}
                  onClick={() => closeSubModal()}
                >
                  <Icon name="ic-tabler-x-outline" />
                </button>
              </header>
              <div className="sub-modal-body">
                {keyError ? <p className="settings-inline-notice is-error" role="alert">{keyError}</p> : null}
                <div className="key-callout is-warning">
                  <Icon name="ic-tabler-shield-exclamation-outline" />
                  <p><strong>{t("导入会替换本机当前密钥库。")}</strong>{t("如果本机已有其他秘密，请先在「加密密钥」里导出当前备份。笔记里的 Markdown 不会被改写或删除。")}</p>
                </div>
                <div className="sub-modal-field">
                  <span className="sub-modal-field-label">{t("恢复备份文件")}</span>
                  <div className="key-file-picker">
                    <Icon name="ic-tabler-file-outline" />
                    <span
                      className={`key-file-name${keyImportFile ? "" : " is-placeholder"}`}
                      title={keyImportFile?.name}
                    >
                      {keyImportFile?.name ?? t("尚未选择 .veinkey 备份文件")}
                    </span>
                    <input
                      ref={keyFileInputRef}
                      className="key-file-input"
                      type="file"
                      accept=".veinkey"
                      aria-label={t("选择恢复备份文件")}
                      hidden
                      onChange={(event) => void handleKeyFileChange(event)}
                    />
                    <button
                      className="page-action"
                      id="keyImportFileButton"
                      type="button"
                      disabled={keyInProgress}
                      onClick={() => keyFileInputRef.current?.click()}
                    >
                      <span>{t("选择文件…")}</span>
                    </button>
                  </div>
                  {keyFileError ? <p className="key-field-hint is-error" role="alert">{keyFileError}</p> : null}
                </div>
                <div className="sub-modal-field">
                  <label className="sub-modal-field-label" htmlFor="keyImportPassphrase">{t("恢复口令")}</label>
                  <div className="token-input-line key-passphrase-line">
                    <input
                      className="setting-input key-passphrase-input"
                      id="keyImportPassphrase"
                      type={keyPassphraseVisible ? "text" : "password"}
                      value={keyPassphrase}
                      onChange={(event) => {
                        setKeyPassphrase(event.target.value);
                        if (keyError) setKeyError("");
                      }}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("输入导出时设置的恢复口令")}
                      aria-describedby="keyImportPassphraseHint"
                      disabled={keyInProgress}
                    />
                    <button
                      className="page-action token-icon-btn"
                      type="button"
                      aria-label={keyPassphraseVisible ? t("隐藏恢复口令") : t("显示恢复口令")}
                      aria-pressed={keyPassphraseVisible}
                      title={keyPassphraseVisible ? t("隐藏恢复口令") : t("显示恢复口令")}
                      disabled={keyInProgress}
                      onClick={() => setKeyPassphraseVisible((value) => !value)}
                    >
                      <Icon name="ic-tabler-eye-outline" />
                    </button>
                  </div>
                  <p className="key-field-hint" id="keyImportPassphraseHint">{t("输入导出恢复备份时设置的恢复口令。")}</p>
                </div>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action" type="button" disabled={keyInProgress} onClick={() => closeSubModal()}>{t("取消")}</button>
                <button
                  className="page-action is-primary"
                  id="keyImportConfirm"
                  type="button"
                  disabled={keyInProgress || keyDemo}
                  aria-busy={keyBusy === "import"}
                  onClick={() => void confirmImportKey()}
                >
                  <span>{keyBusy === "import" ? t("正在恢复…") : t("导入并恢复")}</span>
                </button>
              </footer>
            </section>
          ) : null}
        </div>
      ) : null}
      {vaultLocationOpen ? (
        <div
          className="settings-sub-backdrop"
          id="vaultLocationBackdrop"
          onMouseDown={(event) => {
            event.stopPropagation();
            if (event.target === event.currentTarget && !vaultLocationBusy) closeVaultLocation();
          }}
        >
          <section
            className="app-modal settings-sub-modal sub-modal-config vault-location-modal"
            id="vaultLocationModal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="vaultLocationTitle"
            aria-describedby="vaultLocationDesc"
            tabIndex={-1}
            ref={vaultLocationPanelRef}
          >
            <header className="sub-modal-head">
              <div>
                <h2 className="sub-modal-title" id="vaultLocationTitle">{t("更改笔记库位置")}</h2>
                <p className="sub-modal-desc" id="vaultLocationDesc">{vaultModalDescription}</p>
              </div>
              <button
                className="modal-close-btn"
                type="button"
                aria-label={t("关闭更改笔记库位置")}
                title={t("关闭 (Esc)")}
                disabled={vaultLocationBusy}
                onClick={() => closeVaultLocation()}
              >
                <Icon name="ic-tabler-x-outline" />
              </button>
            </header>
            <div className="sub-modal-body vault-location-body">
              <div className="vault-location-section">
                <span className="vault-location-section-label">{t("当前位置")}</span>
                <div className="vault-location-current">
                  <span className="vault-location-card-icon" aria-hidden="true">
                    <Icon name="ic-tabler-folder-outline" />
                  </span>
                  <div className="vault-location-card-copy">
                    <code className="vault-location-card-path" title={runtimeVaultPath}>
                      {runtimeVaultPath || t("示例工作区")}
                    </code>
                    <span className="vault-location-card-meta">
                      {t("共 {count} 篇笔记 · 当前使用中", { count: vaultNoteCount })}
                    </span>
                  </div>
                  <span className="vault-location-current-tag">{t("当前")}</span>
                </div>
              </div>
              <div className="vault-location-section">
                <div className="vault-location-target-head">
                  <span className="vault-location-section-label">{t("新位置")}</span>
                  <span className="vault-location-target-hint">{vaultTargetHint}</span>
                </div>
                <div className="vault-location-target">
                  <span className="vault-location-card-icon" aria-hidden="true">
                    <Icon name="ic-tabler-folder-open-outline" />
                  </span>
                  <div className="vault-location-card-copy">
                    <code
                      className={`vault-location-card-path${vaultLocationTarget ? "" : " is-placeholder"}`}
                      title={vaultLocationTarget ?? undefined}
                    >
                      {vaultLocationTarget ?? t("尚未选择文件夹")}
                    </code>
                    <span className="vault-location-card-meta">{vaultTargetMeta}</span>
                  </div>
                  <button
                    className="page-action"
                    type="button"
                    disabled={vaultLocationBusy || vaultLocationChecking}
                    onClick={() => void chooseVaultLocationTarget()}
                  >
                    <Icon name="ic-tabler-folder-open-outline" />
                    <span>{t("选择文件夹…")}</span>
                  </button>
                </div>
              </div>
              {vaultTargetReady && vaultTargetKind === "new" ? (
                <>
                  <div className="vault-location-callout">
                    <span className="vault-location-callout-icon" aria-hidden="true">
                      <Icon name="ic-tabler-copy-outline" />
                    </span>
                    <div className="vault-location-callout-copy">
                      <strong>{t("将复制当前笔记库到新位置")}</strong>
                      <span>
                        {t("复制笔记、附件与 ")}<code className="inline-code">.vein</code>{t(" 配置，不复制可重建索引。成功后切换到新位置；原位置保留作备份，确认后可自行删除。")}
                      </span>
                    </div>
                  </div>
                  <ul className="vault-location-notes">
                    <li>
                      <Icon name="ic-tabler-repeat-outline" />
                      <span>{t("切换前会先保存当前修改，并重新连接索引与 AI 服务。")}</span>
                    </li>
                    <li>
                      <Icon name="ic-tabler-shield-check-outline" />
                      <span>{t("目标非空且不是知脉笔记库时会拒绝并提示，不合并、不覆盖任何文件。")}</span>
                    </li>
                  </ul>
                </>
              ) : null}
              {vaultTargetReady && vaultTargetKind === "existing" ? (
                <>
                  <div className="vault-location-callout">
                    <span className="vault-location-callout-icon" aria-hidden="true">
                      <Icon name="ic-tabler-repeat-outline" />
                    </span>
                    <div className="vault-location-callout-copy">
                      <strong>{t("直接切换到已有笔记库")}</strong>
                      <span>{t("不复制、不合并。当前笔记库保留原处，不会移动或删除。之后仍可切回原位置。")}</span>
                    </div>
                  </div>
                  <ul className="vault-location-notes">
                    <li>
                      <Icon name="ic-tabler-repeat-outline" />
                      <span>{t("切换前会先保存当前修改，并重新连接索引与 AI 服务。")}</span>
                    </li>
                    <li>
                      <Icon name="ic-tabler-shield-check-outline" />
                      <span>{t("目标非空且不是知脉笔记库时会拒绝并提示，不合并、不覆盖任何文件。")}</span>
                    </li>
                  </ul>
                </>
              ) : null}
              {vaultLocationError || vaultTargetInvalidMessage ? (
                <p className="vault-location-error" role="alert">
                  <Icon name="ic-tabler-info-circle-outline" />
                  <span>{vaultLocationError || vaultTargetInvalidMessage}</span>
                </p>
              ) : null}
            </div>
            <footer className="sub-modal-actions">
              <button
                className="page-action"
                type="button"
                disabled={vaultLocationBusy}
                onClick={() => closeVaultLocation()}
              >
                {t("取消")}
              </button>
              <button
                className="page-action is-primary"
                id="confirmVaultLocationBtn"
                type="button"
                disabled={!vaultTargetReady || vaultLocationBusy || vaultLocationChecking}
                onClick={() => void confirmVaultLocationChange()}
              >
                <span>{vaultLocationBusy ? t("正在切换…") : vaultActionLabel}</span>
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function makeToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `vein_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function vaultPathForDisplay(raw: string): string {
  return raw
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/i, "")
    .trim();
}

function comparableVaultPaths(left: string, right: string): boolean {
  const normalize = (value: string) =>
    vaultPathForDisplay(value).replace(/[\\/]+$/g, "").toLowerCase();
  return normalize(left) === normalize(right);
}
