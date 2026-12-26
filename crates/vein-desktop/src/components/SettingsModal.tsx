import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Icon } from "./Icon";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { openSettingsPreview } from "../lib/desktop";
import {
  backendOpenRuntimeConfig,
  type RuntimeDesktopSettings,
  type RuntimePatrolRun,
  type RuntimeSnapshot,
} from "../lib/backend";
import { downloadTextFile } from "../editor/markdown";
import type { NotificationItem, ThemePreference } from "../data/workspace";
import type { GraphPreferences } from "../graph/types";
import {
  GRAPH_MAX_NODES_DEFAULT,
  GRAPH_MAX_NODES_MAX,
  GRAPH_MAX_NODES_MIN,
  isValidGraphMaxNodes,
  normalizeGraphMaxNodes,
} from "../graph/layout";
import {
  NOTE_BODY_SIZE_MAX,
  NOTE_BODY_SIZE_MIN,
  type NoteStyle,
  type NoteStylePatch,
} from "../lib/noteStyle";

export type SettingsTab = "mcp" | "inspect" | "data" | "graph" | "appearance" | "update";

interface SettingsModalProps {
  tab: SettingsTab;
  themePreference: ThemePreference;
  resolvedTheme: "light" | "dark";
  globalNoteStyle: NoteStyle;
  onGlobalNoteStyleChange: (patch: NoteStylePatch) => void;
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
    mode: "read-only" | "create-only" | "read-write",
  ) => Promise<RuntimeSnapshot>;
  onRunPatrolNow?: () => Promise<RuntimeSnapshot>;
  onRebuildIndex?: () => Promise<RuntimeSnapshot>;
  trayAvailable?: boolean;
  appVersion?: string;
  autoUpdate?: boolean;
  onToggleAutoUpdate?: () => void;
}

type StdioMode = "read-only" | "create-only" | "read-write";
type ScopeId = "review" | "links" | "index";
type Scopes = Record<ScopeId, boolean>;
type SubModal = "stdio" | "httpListen" | "httpsListen" | "tls" | "patrol" | null;

interface HttpDraftState {
  enabled: boolean;
  httpEnabled: boolean;
  httpsEnabled: boolean;
  httpBindAddr: string;
  httpPort: string;
  httpsBindAddr: string;
  httpsPort: string;
  write: boolean;
  token: string;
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

function Switch({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      className="switch"
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
    />
  );
}

const NAV: Array<{ id: SettingsTab; label: string; icon: string }> = [
  { id: "mcp", label: "AI 与 MCP", icon: "ic-tabler-share-outline" },
  { id: "inspect", label: "巡检与通知", icon: "ic-tabler-clock-check-outline" },
  { id: "data", label: "数据与索引", icon: "ic-tabler-file-search-outline" },
  { id: "graph", label: "图谱", icon: "ic-tabler-share-outline" },
  { id: "appearance", label: "外观", icon: "ic-tabler-palette-outline" },
  { id: "update", label: "更新与关于", icon: "ic-tabler-download-outline" },
];

const STDIO_MODE_OPTIONS: SettingsSelectOption[] = [
  { value: "read-only", label: "只读" },
  { value: "create-only", label: "仅创建" },
  { value: "read-write", label: "读写" },
];

const INSPECT_SCOPE_IDS: ScopeId[] = ["review", "links", "index"];
const INSPECT_SCOPE_OPTIONS: SettingsSelectOption[] = [
  { value: "review", label: "待复核 / 已过期 / 信任失效" },
  { value: "links", label: "断链 / 重复块 ID / 歧义链接 / 嵌入环" },
  { value: "index", label: "索引健康" },
];

function stdioModeLabel(mode: StdioMode): string {
  return mode === "read-only" ? "只读" : mode === "create-only" ? "仅创建" : "读写";
}

function initialHttpDraft(): HttpDraftState {
  return {
    enabled: false,
    httpEnabled: false,
    httpsEnabled: false,
    httpBindAddr: "127.0.0.1",
    httpPort: "8790",
    httpsBindAddr: "127.0.0.1",
    httpsPort: "8843",
    write: false,
    token: "",
    tlsCert: "",
    tlsKey: "",
    tlsAuto: false,
  };
}

function draftFromHttp(http: RuntimeDesktopSettings["http"]): HttpDraftState {
  return {
    enabled: Boolean(http.enabled),
    httpEnabled: Boolean(http.http_enabled),
    httpsEnabled: Boolean(http.https_enabled),
    httpBindAddr: http.bind_addr || "127.0.0.1",
    httpPort: String(http.port || 8790),
    httpsBindAddr: http.https_bind_addr || "127.0.0.1",
    httpsPort: String(http.https_port || 8843),
    write: Boolean(http.write_enabled),
    token: http.bearer_token ?? "",
    tlsCert: http.tls_cert_pem ?? "",
    tlsKey: http.tls_key_pem ?? "",
    tlsAuto: Boolean(http.tls_auto_generated),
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

function scheduleSummary(schedule: RuntimeDesktopSettings["background"]["patrol"]["schedule"]): string {
  if ("expression" in schedule) return schedule.expression;
  return schedule.kind === "daily"
    ? `每天 ${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`
    : `每 ${schedule.minutes} 分钟`;
}

function scopeSummary(scopes: Scopes): string {
  const count = INSPECT_SCOPE_IDS.filter((id) => scopes[id]).length;
  if (count === 3) return "全部范围（3 项）";
  if (count === 0) return "未选择范围";
  return `已选 ${count} 项`;
}

function parseCronField(part: string, min: number, max: number, label: string): string {
  for (const raw of part.split(",")) {
    const item = raw.trim();
    if (!item) return `${label}段存在空项。`;
    const [rangeRaw, stepRaw, ...rest] = item.split("/");
    if (rest.length > 0) return `${label}段格式无效：${item}`;
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw) || Number(stepRaw) < 1) return `${label}段步长必须大于 0。`;
    }
    let start: number;
    let end: number;
    if (rangeRaw === "*") {
      start = min;
      end = max;
    } else if (rangeRaw.includes("-")) {
      const [a, b] = rangeRaw.split("-");
      if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return `${label}段范围无效：${item}`;
      start = Number(a);
      end = Number(b);
    } else {
      if (!/^\d+$/.test(rangeRaw)) return `${label}段数值无效：${item}`;
      start = Number(rangeRaw);
      end = stepRaw !== undefined ? max : start;
    }
    if (start < min || end > max || start > end) return `${label}段超出允许范围（${min}–${max}）。`;
  }
  return "";
}

function validateCronExpression(value: string): string {
  const fields = value.trim().split(/\s+/).filter(Boolean);
  if (fields.length !== 5) return "巡检 Cron 表达式必须为 5 段（分 时 日 月 周），例如 30 9 * * *。";
  const specs: Array<[number, number, string]> = [
    [0, 59, "分钟"],
    [0, 23, "小时"],
    [1, 31, "日期"],
    [1, 12, "月份"],
    [0, 7, "星期"],
  ];
  for (let index = 0; index < specs.length; index += 1) {
    const [min, max, label] = specs[index];
    const problem = parseCronField(fields[index], min, max, label);
    if (problem) return problem;
  }
  return "";
}

function validateHttpDraft(draft: HttpDraftState): string {
  if (!draft.enabled) return "";
  const httpOn = draft.httpEnabled;
  const httpsOn = draft.httpsEnabled;
  if (!httpOn && !httpsOn) return "";
  if (httpOn) {
    const bind = draft.httpBindAddr.trim().toLowerCase();
    if (!bind) return "HTTP 监听地址不能为空。";
    const loopback =
      bind === "localhost" ||
      bind === "::1" ||
      bind === "[::1]" ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bind);
    if (!loopback) return "HTTP 协议仅支持本机监听地址；非本机访问请使用 HTTPS。";
    const port = Number(draft.httpPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return "端口须为 1–65535 的整数。";
  }
  if (httpsOn) {
    if (!draft.httpsBindAddr.trim()) return "HTTPS 监听地址不能为空。";
    const port = Number(draft.httpsPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return "端口须为 1–65535 的整数。";
    const cert = draft.tlsCert.trim();
    const key = draft.tlsKey.trim();
    if (Boolean(cert) !== Boolean(key)) return "TLS 公钥与私钥需成对配置。";
  }
  if (
    httpOn &&
    httpsOn &&
    draft.httpBindAddr.trim() === draft.httpsBindAddr.trim() &&
    draft.httpPort.trim() === draft.httpsPort.trim()
  ) {
    return "HTTP 与 HTTPS 不能使用相同的监听地址和端口。";
  }
  if (!draft.token.trim()) return "请填写或生成访问令牌。";
  return "";
}

function runSummary(run: RuntimePatrolRun): { title: string; body: string } {
  const time = run.finished_at?.replace("T", " ").slice(0, 16) || "刚刚";
  return {
    title: `最近巡检完成 · ${time}`,
    body: `${run.summary || "只读巡检已完成"} · 发现 ${run.total_findings} 项，新增 ${run.new_findings} 项${run.notified_system ? " · 已尝试发送系统通知" : ""}`,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export function SettingsModal({
  tab,
  themePreference,
  resolvedTheme,
  globalNoteStyle,
  onGlobalNoteStyleChange,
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
}: SettingsModalProps) {
  const [stdio, setStdio] = useState(false);
  const [stdioMode, setStdioMode] = useState<StdioMode>("read-write");
  const [httpDraft, setHttpDraft] = useState<HttpDraftState>(() => initialHttpDraft());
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
  const [inspectNotice, setInspectNotice] = useState("");
  const [inspectError, setInspectError] = useState("");
  const [patrolSummary, setPatrolSummary] = useState({
    title: "今天 09:30 · 检查 7 篇笔记",
    body: "2 篇需要复核 · 0 条断链/歧义 · 索引健康",
  });
  const [backgroundPending, setBackgroundPending] = useState(0);
  const [indexGeneration, setIndexGeneration] = useState("24");
  const [indexLastCheck, setIndexLastCheck] = useState("今天 10:24");
  const [indexBusy, setIndexBusy] = useState(false);
  const [indexNotice, setIndexNotice] = useState("");
  const [mcpPending, setMcpPending] = useState(0);
  const [mcpNotice, setMcpNotice] = useState("");
  const [mcpError, setMcpError] = useState("");
  const [pendingTheme, setPendingTheme] = useState<ThemePreference | null>(null);
  const [graphLimitDraft, setGraphLimitDraft] = useState(String(normalizeGraphMaxNodes(graphPreferences.maxNodes)));
  const [graphLimitError, setGraphLimitError] = useState("");
  const [subModal, setSubModal] = useState<SubModal>(null);
  const [subDraft, setSubDraft] = useState<ListenDraft | PatrolDraft | { cert: string; key: string } | null>(null);
  const [subError, setSubError] = useState("");
  const [subSaving, setSubSaving] = useState(false);
  const hydratedRef = useRef(false);
  const runtimeRef = useRef<RuntimeSnapshot | null>(runtime);
  runtimeRef.current = runtime;
  const httpDraftRef = useRef(httpDraft);
  httpDraftRef.current = httpDraft;
  const mountedRef = useRef(true);
  const themeTimerRef = useRef<number | null>(null);
  const mcpSeqRef = useRef(0);
  const backgroundSeqRef = useRef(0);
  const mcpHadFailureRef = useRef(false);
  const subReturnFocusRef = useRef<HTMLElement | null>(null);
  const subPanelRef = useRef<HTMLElement | null>(null);

  const syncMcpFromSnapshot = (snapshot: RuntimeSnapshot) => {
    const nextDraft = draftFromHttp(snapshot.settings.http);
    httpDraftRef.current = nextDraft;
    setHttpDraft(nextDraft);
    setStdio(snapshot.stdioEnabled);
    setStdioMode(snapshot.stdioMode);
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
      if (themeTimerRef.current !== null) window.clearTimeout(themeTimerRef.current);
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
      const background = snapshot.settings.background;
      const cronText = scheduleSummary(background.patrol.schedule);
      setIndexGeneration(snapshot.indexGeneration || "0");
      setIndexLastCheck(snapshot.recentPatrol ? "最近巡检完成" : "索引已载入");
      if (snapshot.recentPatrol) setPatrolSummary(runSummary(snapshot.recentPatrol));
      if (background.patrol.enabled) {
        setInspectNotice(`后台巡检已启用（${cronText}）；只读检查，不修改笔记。`);
      }
    };
    if (onGetLatestRuntime) {
      void onGetLatestRuntime()
        .then((snapshot) => hydrate(snapshot ?? runtime))
        .catch(() => hydrate(runtime));
    } else {
      hydrate(runtime);
    }
  }, []);

  const chooseTheme = (value: ThemePreference) => {
    if ((pendingTheme ?? themePreference) === value) return;
    if (themeTimerRef.current !== null) window.clearTimeout(themeTimerRef.current);
    setPendingTheme(value);
    onThemePreference(value);
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 100 : 440;
    themeTimerRef.current = window.setTimeout(() => {
      themeTimerRef.current = null;
      setPendingTheme(null);
    }, delay);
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

  const commitGraphLimit = (raw: string = graphLimitDraft): boolean => {
    const trimmed = raw.trim();
    const value = Number(trimmed);
    const valid =
      /^\d+$/.test(trimmed) &&
      Number.isInteger(value) &&
      value >= GRAPH_MAX_NODES_MIN &&
      value <= GRAPH_MAX_NODES_MAX;
    if (!valid) {
      setGraphLimitError(`请输入 ${GRAPH_MAX_NODES_MIN}–${GRAPH_MAX_NODES_MAX} 之间的整数。`);
      return false;
    }
    setGraphLimitError("");
    setGraphLimitDraft(String(value));
    const persistedInvalid =
      runtimeRef.current !== null && !isValidGraphMaxNodes(runtimeRef.current.settings.ui.graph_max_nodes);
    if (value !== normalizeGraphMaxNodes(graphPreferences.maxNodes) || persistedInvalid) {
      onGraphPreferencesChange({ ...graphPreferences, maxNodes: value });
      onToast(`图谱单页最多显示节点数已设为 ${value}`);
    }
    return true;
  };

  const describeMcp = (snapshot: RuntimeSnapshot): string => {
    const parts = [`stdio ${snapshot.stdioEnabled ? `已开启（${stdioModeLabel(snapshot.stdioMode)}）` : "已关闭"}`];
    const status = snapshot.httpStatus;
    if (status.http_running) parts.push(`HTTP 运行中 ${status.http_bound_addr ?? ""}`);
    else if (status.http_error) parts.push(`HTTP 启动失败：${status.http_error}`);
    else if (snapshot.settings.http.http_enabled && snapshot.settings.http.enabled) parts.push("HTTP 已停止");
    if (status.https_running) parts.push(`HTTPS 运行中 ${status.https_bound_addr ?? ""}`);
    else if (status.https_error) parts.push(`HTTPS 启动失败：${status.https_error}`);
    else if (snapshot.settings.http.https_enabled && snapshot.settings.http.enabled) parts.push("HTTPS 已停止");
    return parts.join(" · ");
  };

  const settleMcp = (seq: number, failed: boolean) => {
    if (failed) mcpHadFailureRef.current = true;
    if (seq !== mcpSeqRef.current || !mcpHadFailureRef.current) return;
    mcpHadFailureRef.current = false;
    const latest = runtimeRef.current;
    if (latest) syncMcpFromSnapshot(latest);
  };

  const applyStdio = (nextEnabled: boolean, nextMode: StdioMode) => {
    setMcpError("");
    setMcpNotice("");
    const seq = ++mcpSeqRef.current;
    setMcpPending((value) => value + 1);
    const finish = (failed: boolean) => {
      settleMcp(seq, failed);
      setMcpPending((value) => Math.max(0, value - 1));
    };
    if (!runtimeRef.current || !onSaveStdio) {
      window.setTimeout(() => {
        finish(false);
        if (seq === mcpSeqRef.current) {
          setMcpNotice(`已即时生效（界面演示）：本地 stdio ${nextEnabled ? `已开启（${stdioModeLabel(nextMode)}）` : "已关闭"}。`);
          onToast(nextEnabled ? "本地 stdio 已即时开启（界面演示）" : "本地 stdio 已即时关闭（界面演示）");
        }
      }, 120);
      return;
    }
    void onSaveStdio(nextEnabled, nextMode)
      .then((snapshot) => {
        runtimeRef.current = snapshot;
        finish(false);
        if (seq === mcpSeqRef.current) {
          setMcpError("");
          setMcpNotice(`已即时生效并写入 .vein/config.toml：${describeMcp(snapshot)}。`);
          onToast(nextEnabled ? "本地 stdio 已即时开启并写入配置" : "本地 stdio 已即时关闭并写入配置");
        }
      })
      .catch((error) => {
        finish(true);
        if (seq === mcpSeqRef.current) {
          const message = error instanceof Error ? error.message : String(error);
          setMcpError(`切换本地 stdio 失败：${message}`);
          onToast("本地 stdio 设置未生效，已恢复原配置");
        }
      });
  };

  const toggleStdio = () => {
    const next = !stdio;
    setStdio(next);
    applyStdio(next, stdioMode);
  };

  const httpSettingsPayload = (draft: HttpDraftState): RuntimeDesktopSettings["http"] => ({
    enabled: draft.enabled,
    http_enabled: draft.httpEnabled,
    https_enabled: draft.httpsEnabled,
    bind_addr: draft.httpBindAddr.trim(),
    port: Number(draft.httpPort),
    https_bind_addr: draft.httpsBindAddr.trim(),
    https_port: Number(draft.httpsPort),
    write_enabled: draft.write,
    bearer_token: draft.token.trim() || null,
    tls_cert_pem: draft.tlsCert.trim() || null,
    tls_key_pem: draft.tlsKey.trim() || null,
    tls_auto_generated: draft.tlsAuto,
    tls_cert_path: null,
    tls_key_path: null,
  });

  const commitHttp = async (
    candidate: HttpDraftState,
    toastText = "MCP 设置已即时生效",
  ): Promise<{ ok: boolean; error?: string }> => {
    const validation = validateHttpDraft(candidate);
    if (validation) {
      setMcpError(validation);
      setMcpNotice("");
      return { ok: false, error: validation };
    }
    const seq = ++mcpSeqRef.current;
    httpDraftRef.current = candidate;
    setHttpDraft(candidate);
    setMcpError("");
    setMcpNotice("");
    setMcpPending((value) => value + 1);
    if (!runtimeRef.current || !onUpdateRuntimeSettings) {
      await sleep(120);
      let finalDraft = { ...candidate };
      if (finalDraft.enabled && finalDraft.httpsEnabled && !finalDraft.tlsCert.trim() && !finalDraft.tlsKey.trim()) {
        finalDraft = { ...finalDraft, tlsCert: DEMO_AUTO_CERT, tlsKey: DEMO_AUTO_KEY, tlsAuto: true };
      }
      if (seq === mcpSeqRef.current) {
        httpDraftRef.current = finalDraft;
        setHttpDraft(finalDraft);
        setMcpPending((value) => Math.max(0, value - 1));
        setMcpNotice("已即时生效（界面演示）：MCP 设置在界面中更新，不写入本机配置。");
        onToast(`${toastText}（界面演示）`);
      }
      return { ok: true };
    }
    const nextHttp = httpSettingsPayload(candidate);
    try {
      const snapshot = await onUpdateRuntimeSettings((latest) => ({
        ...latest,
        http: { ...latest.http, ...nextHttp },
      }));
      runtimeRef.current = snapshot;
      if (seq === mcpSeqRef.current) {
        syncMcpFromSnapshot(snapshot);
        setMcpNotice(`已即时生效：${describeMcp(snapshot)}。`);
        onToast(toastText);
      }
      setMcpPending((value) => Math.max(0, value - 1));
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latest = runtimeRef.current;
      if (latest) syncMcpFromSnapshot(latest);
      if (seq === mcpSeqRef.current) {
        setMcpError(`应用 MCP 设置失败：${message}`);
        setMcpPending((value) => Math.max(0, value - 1));
        onToast("MCP 设置未生效，已恢复原配置");
      }
      return { ok: false, error: `应用 MCP 设置失败：${message}` };
    }
  };

  const toggleMasterHttp = () => {
    const current = httpDraftRef.current;
    if (current.enabled) {
      void commitHttp(
        { ...current, enabled: false, httpEnabled: false, httpsEnabled: false },
        "本机 HTTP 服务已关闭",
      );
      return;
    }
    const anyOn = current.httpEnabled || current.httpsEnabled;
    const token = current.token.trim() ? current.token : makeToken();
    void commitHttp(
      {
        ...current,
        enabled: true,
        httpEnabled: anyOn ? current.httpEnabled : true,
        httpsEnabled: anyOn ? current.httpsEnabled : false,
        token,
      },
      "本机 HTTP 服务已开启",
    );
  };

  const toggleProtocol = (protocol: "httpEnabled" | "httpsEnabled") => {
    const current = httpDraftRef.current;
    if (!current.enabled) return;
    const next = !current[protocol];
    const token = next && !current.token.trim() ? makeToken() : current.token;
    void commitHttp(
      { ...current, [protocol]: next, token },
      protocol === "httpEnabled"
        ? next ? "HTTP 协议已开启" : "HTTP 协议已关闭"
        : next ? "HTTPS 协议已开启" : "HTTPS 协议已关闭",
    );
  };

  const toggleWrite = () => {
    const current = httpDraftRef.current;
    void commitHttp(
      { ...current, write: !current.write },
      !current.write ? "已允许 HTTP 写入工具" : "已禁止 HTTP 写入工具",
    );
  };

  const commitToken = (value: string) => {
    const current = httpDraftRef.current;
    if (value === current.token) return;
    void commitHttp({ ...current, token: value }, "访问令牌已更新");
  };

  const generateToken = (rotate: boolean) => {
    const current = httpDraftRef.current;
    void commitHttp({ ...current, token: makeToken() }, rotate ? "已轮换访问令牌" : "已生成访问令牌");
  };

  const copyToken = async () => {
    if (!httpDraftRef.current.token.trim()) {
      onToast("当前没有令牌");
      return;
    }
    try {
      await navigator.clipboard.writeText(httpDraftRef.current.token);
      onToast("已复制令牌");
    } catch {
      onToast("复制失败，请检查系统剪贴板权限");
    }
  };

  const openSubModal = (kind: Exclude<SubModal, null>, trigger?: HTMLElement) => {
    const active = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    subReturnFocusRef.current = active;
    setSubError("");
    setSubSaving(false);
    const current = httpDraftRef.current;
    if (kind === "httpListen") {
      setSubDraft({ bindAddr: current.httpBindAddr, port: current.httpPort });
    } else if (kind === "httpsListen") {
      setSubDraft({ bindAddr: current.httpsBindAddr, port: current.httpsPort });
    } else if (kind === "tls") {
      setSubDraft({ cert: current.tlsCert, key: current.tlsKey });
    } else if (kind === "patrol") {
      setSubDraft({ cron: cronInput, scopes: { ...scopes } });
    } else {
      setSubDraft(null);
    }
    setSubModal(kind);
  };

  const closeSubModal = (restoreFocus = true) => {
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
          : subModal === "httpListen"
            ? "#httpBindAddr"
            : subModal === "httpsListen"
              ? "#httpsBindAddr"
              : subModal === "tls"
                ? "#mcpTlsCert"
                : "#inspectCronInput";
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

  const stdioConfigText = JSON.stringify(
    {
      mcpServers: {
        vein: {
          command: "vein",
          args: ["mcp", "--vault", runtime?.vault ?? "<VAULT_PATH>"],
        },
      },
    },
    null,
    2,
  );

  const copyStdioConfig = async () => {
    try {
      await navigator.clipboard.writeText(stdioConfigText);
      onToast(runtime ? "已复制 stdio 客户端配置（使用当前本地 vault 路径）" : "已复制 stdio 客户端配置；使用时请把 <VAULT_PATH> 换成实际 vault 路径");
    } catch {
      onToast("复制失败，请检查系统剪贴板权限");
    }
  };

  const saveHttpListen = async () => {
    if (!subDraft || !("bindAddr" in subDraft)) return;
    const isHttps = subModal === "httpsListen";
    const bindAddr = subDraft.bindAddr.trim();
    const port = String(subDraft.port).replace(/\D/g, "").slice(0, 5);
    const current = httpDraftRef.current;
    const candidate: HttpDraftState = isHttps
      ? { ...current, httpsBindAddr: bindAddr, httpsPort: port || current.httpsPort }
      : { ...current, httpBindAddr: bindAddr, httpPort: port || current.httpPort };
    const validation = validateHttpDraft(candidate);
    if (validation) {
      setSubError(validation);
      const field = validation.includes("端口") || validation.includes("相同") ? (isHttps ? "#httpsPort" : "#httpPort") : isHttps ? "#httpsBindAddr" : "#httpBindAddr";
      window.requestAnimationFrame(() => subPanelRef.current?.querySelector<HTMLElement>(field)?.focus());
      return;
    }
    setSubSaving(true);
    const result = await commitHttp(candidate, isHttps ? "HTTPS 监听配置已保存" : "HTTP 监听配置已保存");
    setSubSaving(false);
    if (result.ok) closeSubModal();
    else setSubError(result.error ?? "监听配置未保存。");
  };

  const saveTls = async () => {
    if (!subDraft || !("cert" in subDraft)) return;
    const cert = subDraft.cert.trim();
    const key = subDraft.key.trim();
    if (!cert || !key) {
      setSubError("TLS 公钥与私钥需成对配置。");
      return;
    }
    setSubSaving(true);
    const candidate = { ...httpDraftRef.current, tlsCert: cert, tlsKey: key, tlsAuto: false };
    const result = await commitHttp(candidate, "TLS 证书已保存并应用");
    setSubSaving(false);
    if (result.ok) closeSubModal();
    else setSubError(result.error ?? "TLS 证书未保存，请检查后重试。");
  };

  const runInspectionNow = () => {
    if (inspectBusy) return;
    setInspectError("");
    setInspectNotice("");
    setInspectBusy(true);
    const currentRuntime = runtimeRef.current;
    if (currentRuntime && onRunPatrolNow) {
      void (async () => {
        try {
          const snapshot = await onRunPatrolNow();
          runtimeRef.current = snapshot;
          const run = snapshot.recentPatrol;
          if (run) setPatrolSummary(runSummary(run));
          setInspectNotice(
            run
              ? `本次只读检查已完成：${run.summary || "巡检完成"}（发现 ${run.total_findings} 项，新增 ${run.new_findings} 项）。结果已更新到“最近一次巡检”。`
              : "本次只读检查已完成。",
          );
          onToast("已运行真实只读巡检");
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setInspectError(`巡检失败：${message}`);
          onToast("巡检失败，请查看错误信息");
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
      const reviewed = scopes.review ? 2 : 0;
      const body = `${reviewed ? `${reviewed} 篇需要复核` : "未检查评审项"} · 0 条断链/歧义 · ${scopes.index ? "索引健康" : "未检查索引"}`;
      const title = `今天 ${clock} · 检查 7 篇笔记`;
      setPatrolSummary({ title, body });
      setInspectNotice("本次只读检查已完成（界面演示）：结果已更新到“最近一次巡检”。");
      if (inAppNotify) {
        onAddNotification?.({
          id: `notice-manual-${Date.now()}`,
          group: "今天",
          kind: "巡检摘要",
          time: "刚刚",
          title: "2 条笔记需要重新评审",
          body: `${title}\n${body}`,
          action: "显示评审笔记",
          target: "filter:review",
          unread: true,
        });
      }
      onToast("巡检完成（界面演示）；真实后台只读巡检待接入");
    }, 620);
  };

  const applyBackgroundChange = async (
    update: (background: RuntimeDesktopSettings["background"]) => RuntimeDesktopSettings["background"],
    toastText: string,
  ): Promise<boolean> => {
    setInspectError("");
    setInspectNotice("");
    const seq = ++backgroundSeqRef.current;
    setBackgroundPending((value) => value + 1);
    if (!runtimeRef.current || !onUpdateRuntimeSettings) {
      await sleep(120);
      setBackgroundPending((value) => Math.max(0, value - 1));
      onToast(`${toastText}（界面演示）`);
      return true;
    }
    try {
      const snapshot = await onUpdateRuntimeSettings((latest) => ({
        ...latest,
        background: update(latest.background),
      }));
      runtimeRef.current = snapshot;
      if (seq === backgroundSeqRef.current) {
        syncBackgroundFromSnapshot(snapshot);
        onToast(toastText);
      }
      setBackgroundPending((value) => Math.max(0, value - 1));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latest = runtimeRef.current;
      if (latest) syncBackgroundFromSnapshot(latest);
      if (seq === backgroundSeqRef.current) {
        setInspectError(`应用失败：${message}`);
        onToast("设置未生效，已恢复原配置");
      }
      setBackgroundPending((value) => Math.max(0, value - 1));
      return false;
    }
  };

  const togglePatrolEnabled = () => {
    const next = !patrolEnabled;
    setPatrolEnabled(next);
    void applyBackgroundChange(
      (background) => ({ ...background, patrol: { ...background.patrol, enabled: next } }),
      next ? "后台定时巡检已开启并即时生效" : "后台定时巡检已关闭并即时生效",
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
      "巡检配置已保存并生效",
    );
    setSubSaving(false);
    if (ok) {
      setCronInput(cron);
      setScopes(nextScopes);
      closeSubModal();
    } else {
      setSubError(inspectError || "巡检配置未保存，请重试。");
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
      paused ? "通知已暂停并即时生效" : "通知已开启并即时生效",
    );
  };

  const rebuildIndex = () => {
    if (indexBusy) return;
    setIndexNotice("");
    setIndexBusy(true);
    if (runtimeRef.current && onRebuildIndex) {
      void (async () => {
        try {
          const snapshot = await onRebuildIndex();
          runtimeRef.current = snapshot;
          setIndexGeneration(snapshot.indexGeneration || "0");
          setIndexLastCheck("刚刚重建");
          setIndexNotice(
            `索引重建完成：generation ${snapshot.indexGeneration || "0"}，已索引 ${snapshot.indexDocuments} 篇；笔记正文、标签与信任记录不受影响。`,
          );
          onToast("索引缓存已重建并写入本地缓存");
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setIndexNotice(`索引重建失败：${message}`);
          onToast("索引重建失败");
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
      setIndexNotice("缓存重建演示完成：generation 已更新，笔记正文、标签与信任记录不受影响。");
      onToast("索引缓存已重建（界面演示）");
    }, 680);
  };

  const openConfigFile = async () => {
    if (runtimeRef.current) {
      try {
        const opened = await backendOpenRuntimeConfig();
        onToast(`已打开本机运行时配置文件：${opened}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onToast(`打开配置文件失败：${message}`);
      }
      return;
    }
    const preview = {
      notice: "知脉桌面端 · 本机 UI 设置预览（非运行时生效配置；不写入 vault）",
      generatedAt: new Date().toISOString(),
      ui: {
        themePreference,
        stdio,
        stdioMode,
        http: {
          enabled: httpDraft.enabled,
          httpEnabled: httpDraft.httpEnabled,
          httpsEnabled: httpDraft.httpsEnabled,
          httpBindAddr: httpDraft.httpBindAddr,
          httpPort: httpDraft.httpPort,
          httpsBindAddr: httpDraft.httpsBindAddr,
          httpsPort: httpDraft.httpsPort,
          writeEnabled: httpDraft.write,
          tokenConfigured: Boolean(httpDraft.token.trim()),
          tlsConfigured: Boolean(httpDraft.tlsCert.trim() && httpDraft.tlsKey.trim()),
          tlsAutoGenerated: httpDraft.tlsAuto,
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
          lastSummary: patrolSummary,
        },
        index: { generation: indexGeneration, lastCheck: indexLastCheck },
      },
    };
    const content = JSON.stringify(preview, null, 2);
    try {
      const opened = await openSettingsPreview(content);
      if (opened) {
        onToast("已打开本机设置预览文件（仅 UI 状态，不作用于运行时或 vault）");
        return;
      }
      downloadTextFile("zhimai-settings-preview.json", content, "application/json");
      onToast("已下载本机设置预览文件（仅 UI 状态，不作用于运行时或 vault）");
    } catch (error) {
      console.error("Unable to open settings preview", error);
      onToast("打开设置预览失败，请重试");
    }
  };

  // ---- MCP derived presentation -------------------------------------------------
  const effectiveHttp = runtime?.settings.http;
  const httpRunning = runtime
    ? Boolean(runtime.httpStatus.http_running && effectiveHttp?.enabled && effectiveHttp?.http_enabled)
    : Boolean(httpDraft.enabled && httpDraft.httpEnabled);
  const httpsRunning = runtime
    ? Boolean(runtime.httpStatus.https_running && effectiveHttp?.enabled && effectiveHttp?.https_enabled)
    : Boolean(
        httpDraft.enabled &&
          httpDraft.httpsEnabled &&
          httpDraft.tlsCert.trim() &&
          httpDraft.tlsKey.trim(),
      );
  const activeWrite = runtime ? Boolean(effectiveHttp?.write_enabled) : httpDraft.write;
  const httpProtoDesc = httpRunning
    ? `运行中 · http://${runtime?.httpStatus.http_bound_addr ?? `${httpDraft.httpBindAddr}:${httpDraft.httpPort}`} · ${activeWrite ? "可写" : "只读"}`
    : "已停止。";
  const httpsProtoDesc = httpsRunning
    ? `运行中 · https://${runtime?.httpStatus.https_bound_addr ?? `${httpDraft.httpsBindAddr}:${httpDraft.httpsPort}`} · ${activeWrite ? "可写" : "只读"}`
    : httpDraft.enabled && httpDraft.httpsEnabled && mcpPending > 0 && (!httpDraft.tlsCert.trim() || !httpDraft.tlsKey.trim())
      ? "正在准备自签名证书…"
      : "已停止。";
  const tlsPairReady = Boolean(httpDraft.tlsCert.trim() && httpDraft.tlsKey.trim());
  const tlsSummary = tlsPairReady
    ? httpDraft.tlsAuto
      ? "已自动生成自签名证书，可替换为自己的证书。"
      : "已配置公钥与私钥，用于 HTTPS 协议。"
    : Boolean(httpDraft.tlsCert.trim()) !== Boolean(httpDraft.tlsKey.trim())
      ? "配置未完成，请补齐公钥与私钥。"
      : "未配置，开启 HTTPS 时将自动生成自签名证书。";
  const badgeParts: string[] = [];
  if (stdio) badgeParts.push(`stdio ${stdioModeLabel(stdioMode)}`);
  if (httpDraft.enabled && httpDraft.httpEnabled) badgeParts.push(`HTTP ${activeWrite ? "可写" : "只读"}`);
  if (httpDraft.enabled && httpDraft.httpsEnabled) badgeParts.push(`HTTPS ${activeWrite ? "可写" : "只读"}`);
  const stateBadge = mcpPending > 0 ? "正在应用…" : badgeParts.length ? badgeParts.join(" · ") : "已关闭";
  const statusParts: string[] = [];
  if (stdio) statusParts.push(`stdio ${stdioModeLabel(stdioMode)}`);
  if (httpDraft.enabled && httpDraft.httpEnabled) statusParts.push(`HTTP ${httpRunning ? (activeWrite ? "可写" : "只读") : "已停止"}`);
  if (httpDraft.enabled && httpDraft.httpsEnabled) statusParts.push(`HTTPS ${httpsRunning ? (activeWrite ? "可写" : "只读") : "已停止"}`);
  const httpErrors = [runtime?.httpStatus.http_error, runtime?.httpStatus.https_error].filter(Boolean);
  const mcpStatusText =
    mcpPending > 0
      ? "正在应用 MCP 设置…"
      : httpErrors.length && runtime
        ? `启动失败：${httpErrors.join("；")}`
        : statusParts.length
          ? `当前：${statusParts.join(" · ")}`
          : "只读 · 两个入口均未开启";
  const backgroundSummaryText = `当前：托盘驻留 ${trayResident ? "开" : "关"} · 开机自启 ${autostart ? "开" : "关"} · 后台巡检 ${patrolEnabled ? `开（${cronInput || DEFAULT_CRON}）` : "关"} · 通知${notificationsPaused ? "已暂停" : "开启"}。`;

  const stopBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.target === event.currentTarget) closeSubModal();
  };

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
          <h1 className="settings-modal-title" id="settingsModalTitle">设置</h1>
          <div className="settings-modal-head-actions">
            <button className="page-action small" type="button" title={runtime ? "打开真实的本机运行时配置 desktop-settings.toml" : "打开本机 UI 设置预览文件（不写入 vault，不是运行时生效配置）"} onClick={() => void openConfigFile()}>打开配置文件</button>
            <button className="modal-close-btn" type="button" aria-label="关闭设置" title="关闭 (Esc)" onClick={onClose}>
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
        </header>
        <div className="settings-shell">
          <nav className="settings-nav" aria-label="设置分类">
            {NAV.map((item) => (
              <button
                className={`settings-nav-item${tab === item.id ? " is-active" : ""}`}
                type="button"
                aria-pressed={tab === item.id}
                key={item.id}
                onClick={() => onTabChange(item.id)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          <div className="settings-content settings-pane" id="settingsContent">
            {tab === "mcp" ? (
              <section className="settings-panel" data-settings-panel="mcp" aria-label="AI 与 MCP 设置">
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">AI 与 MCP</h2>
                  <span className="settings-state" id="mcpStatusBadge" title="按当前已生效的设置显示；修改后自动校验并保存。">{stateBadge}</span>
                </div>
                {mcpError ? <p className="settings-inline-notice" role="alert" style={{ display: "block" }}>{mcpError}</p> : null}
                {mcpNotice ? <p className="settings-footnote settings-footnote-block" role="status">{mcpNotice}</p> : null}
                <p className="settings-section-label">stdio 访问方式</p>
                <div className="settings-card" id="stdioCard" role="group" aria-label="本地 stdio 设置">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>本地 stdio</h3>
                      <p>按需启动，不常驻后台。</p>
                    </div>
                    <Switch checked={stdio} label="本地 stdio" onToggle={toggleStdio} />
                  </div>
                  {stdio ? (
                    <>
                      <div className="setting-row" id="stdioModeRow">
                        <div className="setting-copy">
                          <h3 id="stdioModeLabel">stdio 写权限模式</h3>
                          <p>限制 AI 的写入范围。</p>
                        </div>
                        <SettingsSelect
                          id="stdioModeSelect"
                          labelId="stdioModeLabel"
                          value={stdioMode}
                          options={STDIO_MODE_OPTIONS}
                          onChange={(next) => {
                            if (next === "read-only" || next === "create-only" || next === "read-write") {
                              setStdioMode(next);
                              applyStdio(stdio, next);
                            }
                          }}
                        />
                      </div>
                      <div className="setting-row" id="stdioClientConfigRow">
                        <div className="setting-copy">
                          <h3>stdio 客户端配置</h3>
                          <p>粘贴到 AI 客户端配置中。</p>
                        </div>
                        <button
                          className="page-action small"
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => openSubModal("stdio", event.currentTarget)}
                        >
                          <Icon name="ic-tabler-code-outline" /><span>查看配置</span>
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
                <p className="settings-section-label">HTTP 访问方式</p>
                <div className="settings-card" id="httpServiceCard" role="group" aria-label="本机 HTTP 服务设置">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>本机 HTTP 服务</h3>
                      <p>总开关，开启后可配置 HTTP / HTTPS。</p>
                    </div>
                    <Switch checked={httpDraft.enabled} label="本机 HTTP 服务" onToggle={toggleMasterHttp} />
                  </div>
                  {httpDraft.enabled ? (
                    <div className="http-config" id="mcpHttpConfig" role="group" aria-label="本机服务设置">
                      <div className="http-config-row setting-row-stack">
                        <div className="setting-copy">
                          <h3>Bearer 访问令牌</h3>
                          <p>仅保存在本机，不写入笔记。</p>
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
                            onBlur={(event) => commitToken(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                commitToken(event.currentTarget.value);
                              }
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-label="Bearer 访问令牌"
                            placeholder="开启服务时自动生成令牌，也可粘贴自定义令牌"
                          />
                          <div className="token-icon-actions" role="group" aria-label="令牌操作">
                            <button className="page-action small token-icon-btn" type="button" data-setting-action="generate-token" title="生成令牌" aria-label="生成令牌" onClick={() => generateToken(false)}>
                              <Icon name="ic-tabler-lock-outline" />
                            </button>
                            <button className="page-action small token-icon-btn" type="button" data-setting-action="rotate-token" title="轮换令牌" aria-label="轮换令牌" onClick={() => generateToken(true)}>
                              <Icon name="ic-tabler-repeat-outline" />
                            </button>
                            <button className="page-action small token-icon-btn" type="button" data-setting-action="copy-token" title="复制令牌" aria-label="复制令牌" onClick={() => void copyToken()}>
                              <Icon name="ic-tabler-copy-outline" />
                            </button>
                          </div>
                        </form>
                      </div>
                      <div className="http-write-row">
                        <div className="setting-copy">
                          <h3>允许 HTTP 写入工具</h3>
                          <p>允许 AI 修改笔记。</p>
                        </div>
                        <Switch checked={httpDraft.write} label="允许 HTTP 写入工具" onToggle={toggleWrite} />
                      </div>
                      <div className="http-config-row" id="mcpHttpProtoRow">
                        <div className="setting-copy">
                          <h3>HTTP 协议</h3>
                          <p id="mcpHttpProtoDesc">{httpProtoDesc}</p>
                        </div>
                        <Switch checked={httpDraft.httpEnabled} label="HTTP 协议" onToggle={() => toggleProtocol("httpEnabled")} />
                      </div>
                      {httpDraft.httpEnabled ? (
                        <div className="http-config-row" id="httpListenRow">
                          <div className="setting-copy">
                            <h3>HTTP 监听地址与端口</h3>
                            <p>仅本机监听，非本机访问请使用 HTTPS。</p>
                          </div>
                          <button className="page-action small" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("httpListen", event.currentTarget)}>配置</button>
                        </div>
                      ) : null}
                      <div className="http-config-row" id="mcpHttpsProtoRow">
                        <div className="setting-copy">
                          <h3>HTTPS 协议</h3>
                          <p id="mcpHttpsDesc">{httpsProtoDesc}</p>
                        </div>
                        <Switch checked={httpDraft.httpsEnabled} label="HTTPS 协议" onToggle={() => toggleProtocol("httpsEnabled")} />
                      </div>
                      {httpDraft.httpsEnabled ? (
                        <>
                          <div className="http-config-row" id="httpsTlsRow">
                            <div className="setting-copy">
                              <h3>TLS 证书</h3>
                              <p id="mcpTlsSummary">{tlsSummary}</p>
                            </div>
                            <button className="page-action small" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("tls", event.currentTarget)}>配置</button>
                          </div>
                          <div className="http-config-row" id="httpsListenRow">
                            <div className="setting-copy">
                              <h3>HTTPS 监听地址与端口</h3>
                              <p>独立于 HTTP 的监听地址与端口。</p>
                            </div>
                            <button className="page-action small" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("httpsListen", event.currentTarget)}>配置</button>
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <div className="settings-status-line">
                  <p className="settings-footnote" role="status"><span className="status-dot" aria-hidden="true" /><span id="mcpStatusText">{mcpStatusText}</span></p>
                  <button className="settings-details-toggle" id="mcpDetailsToggle" type="button" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((value) => !value)}>{detailsOpen ? "收起详情" : "诊断详情"}</button>
                </div>
                {detailsOpen ? (
                  <div className="settings-details" id="mcpDetailsPanel">
                    <p id="mcpDetailsEffective">
                      {`当前生效：HTTP ${httpDraft.enabled && effectiveHttp?.http_enabled ? "已开启" : "已关闭"}；HTTPS ${httpDraft.enabled && effectiveHttp?.https_enabled ? "已开启" : "已关闭"}；stdio ${stdio ? "已开启" : "已关闭"}（${stdioModeLabel(stdioMode)}）。`}
                    </p>
                    {runtime ? (
                      <>
                        <p>本地知识库：{runtime.vault}</p>
                        <p>运行时配置：{runtime.configFile} · 索引缓存：{runtime.cacheDir}</p>
                        <p>
                          HTTP：{runtime.httpStatus.http_running ? `监听 ${runtime.httpStatus.http_bound_addr ?? ""}` : runtime.httpStatus.http_error ? `失败：${runtime.httpStatus.http_error}` : "未运行"}；
                          HTTPS：{runtime.httpStatus.https_running ? `监听 ${runtime.httpStatus.https_bound_addr ?? ""}` : runtime.httpStatus.https_error ? `失败：${runtime.httpStatus.https_error}` : "未运行"}。
                        </p>
                      </>
                    ) : (
                      <p>Tauri 桌面壳已经接入窗口与渲染层；MCP、配置持久化与后台巡检运行时尚未接回，此处设置保存在当前界面，不会被写入磁盘。</p>
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}

            {tab === "inspect" ? (
              <section className="settings-panel" data-settings-panel="inspect" aria-label="巡检与通知设置">
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">巡检与通知</h2>
                  <span className="settings-state">{patrolEnabled ? "巡检已启用" : "巡检已暂停"}</span>
                </div>
                <p className="settings-section-label">后台巡检</p>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy"><h3>后台定时巡检</h3><p>只读检查，不修改笔记。</p></div>
                    <Switch checked={patrolEnabled} label="后台定时巡检" onToggle={togglePatrolEnabled} />
                  </div>
                  {patrolEnabled ? (
                    <div className="setting-row" id="inspectConfigRow">
                      <div className="setting-copy">
                        <h3>巡检配置</h3>
                        <p>
                          <code className="http-config-cron" id="inspectCronSummary">{cronInput || DEFAULT_CRON}</code>
                          <span id="inspectScopeSummary"> · {scopeSummary(scopes)}</span>
                        </p>
                      </div>
                      <button className="page-action small" type="button" aria-haspopup="dialog" onClick={(event) => openSubModal("patrol", event.currentTarget)}>配置</button>
                    </div>
                  ) : null}
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3>立即运行一次</h3>
                      <p id="inspectRunCopy">{inspectBusy ? "正在巡检…" : "只读，不受定时开关影响。"}</p>
                    </div>
                    <button
                      className={`page-action small${inspectBusy ? " is-busy" : ""}`}
                      id="runInspectBtn"
                      type="button"
                      disabled={inspectBusy}
                      aria-busy={inspectBusy}
                      title="立即运行一次只读巡检；不修改笔记"
                      onClick={runInspectionNow}
                    >
                      <Icon name="ic-tabler-clock-check-outline" />
                      <span>{inspectBusy ? "正在巡检…" : "立即运行巡检"}</span>
                    </button>
                  </div>
                  {inspectNotice ? (
                    <div className="setting-row setting-row-notice">
                      <p className="settings-row-notice">{inspectNotice}</p>
                    </div>
                  ) : null}
                </div>
                <p className="settings-section-label">最近一次巡检</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-last patrol-summary-row">
                    <div className="patrol-summary" id="patrolLastSummary">
                      <p className="patrol-summary-title">{patrolSummary.title}</p>
                      <p>{patrolSummary.body}</p>
                    </div>
                  </div>
                </div>
                <p className="settings-section-label">通知</p>
                <div className="settings-card">
                  <div className="setting-row"><div className="setting-copy"><h3>系统通知</h3><p>巡检发现待处理项时提醒。</p></div><Switch checked={systemNotify} label="系统通知" onToggle={() => { const next = !systemNotify; setSystemNotify(next); void applyBackgroundChange((background) => ({ ...background, system_notifications: next }), next ? "系统通知已开启并即时生效" : "系统通知已关闭并即时生效"); }} /></div>
                  <div className="setting-row"><div className="setting-copy"><h3>应用内通知</h3><p>写入通知中心。</p></div><Switch checked={inAppNotify} label="应用内通知" onToggle={() => { const next = !inAppNotify; setInAppNotify(next); void applyBackgroundChange((background) => ({ ...background, in_app_notifications: next }), next ? "应用内通知已开启并即时生效" : "应用内通知已关闭并即时生效"); }} /></div>
            <div className="setting-row"><div className="setting-copy"><h3>通知中包含标题</h3><p>在系统通知与应用内通知正文中显示笔记标题（最多 5 个）。</p></div><Switch checked={includeTitles} label="通知中包含标题" onToggle={() => { const next = !includeTitles; setIncludeTitles(next); void applyBackgroundChange((background) => ({ ...background, include_titles_in_notifications: next }), next ? "通知标题已开启并即时生效" : "通知标题已关闭并即时生效"); }} /></div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3>通知状态</h3>
                      <p>{notificationsPaused ? "当前：通知暂停，不会发送新的提醒。" : "当前：通知开启，巡检发现待处理项时提醒。"}</p>
                    </div>
                    <Switch
                      checked={!notificationsPaused}
                      label="通知状态"
                      onToggle={() => toggleNotificationPaused(!notificationsPaused)}
                    />
                  </div>
                </div>
                <p className="settings-section-label">后台驻留</p>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy"><h3>关闭窗口时驻留系统托盘</h3><p>关闭窗口后继续在托盘运行。</p></div>
                    <Switch checked={trayResident} label="关闭窗口时驻留系统托盘" onToggle={() => { const next = !trayResident; setTrayResident(next); void applyBackgroundChange((background) => ({ ...background, tray_resident: next }), next ? "关闭窗口时驻留托盘已开启并即时生效" : "关闭窗口时驻留托盘已关闭并即时生效"); }} />
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy"><h3>开机自启</h3><p>登录系统后自动启动。</p></div>
                    <Switch checked={autostart} label="开机自启" onToggle={() => { const next = !autostart; setAutostart(next); void applyBackgroundChange((background) => ({ ...background, autostart: next }), next ? "开机自启已开启并即时生效" : "开机自启已关闭并即时生效"); }} />
                  </div>
                </div>
                {inspectError ? <p className="settings-inline-notice" role="alert" style={{ display: "block" }}>{inspectError}</p> : null}
                <p className="settings-footnote settings-footnote-block" id="backgroundFootnote" role="status">{backgroundPending > 0 ? `${backgroundSummaryText} 正在即时应用…` : backgroundSummaryText}</p>
                {!runtime ? <p className="settings-footnote settings-footnote-block">界面演示，不注册系统后台任务。</p> : null}
              </section>
            ) : null}

            {tab === "data" ? (
              <section className="settings-panel" data-settings-panel="data" aria-label="数据与索引设置">
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">数据与索引</h2>
                  <span className="settings-state">{indexBusy ? "正在重建" : "索引健康"}</span>
                </div>
                <p className="settings-section-label">本地索引</p>
                <div className="settings-card">
                  <div className="index-overview">
                  <div><span className="index-label">索引版本</span><strong className="index-mono" id="indexGeneration" title={indexGeneration}>{indexGeneration}</strong></div>
                    <div><span className="index-label">最近校验</span><strong>{indexLastCheck}</strong></div>
                    <div><span className="index-label">{runtime ? "已索引" : "异常项"}</span><strong>{runtime ? `${runtime.indexDocuments} 篇` : "0 项"}</strong></div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-copy"><h3>重建索引</h3><p>仅重建检索缓存，不改笔记。</p></div>
                    <button
                      className={`page-action small${indexBusy ? " is-busy" : ""}`}
                      id="rebuildIndexBtn"
                      type="button"
                      disabled={indexBusy}
                      aria-busy={indexBusy}
                      onClick={rebuildIndex}
                    >
                      <Icon name="ic-tabler-arrow-back-up-outline" />
                      <span>{indexBusy ? "正在重建索引…" : "重建索引"}</span>
                    </button>
                  </div>
                  {indexNotice ? (
                    <div className="setting-row setting-row-last setting-row-notice">
                      <p className="settings-row-notice">{indexNotice}</p>
                    </div>
                  ) : null}
                </div>
                <p className="settings-section-label">运行状态与诊断</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-stack">
                    <div className="setting-copy">
                      <h3>运行状态</h3>
                      <div className="runtime-status" aria-live="polite">
                        <p>HTTP MCP：{runtime ? (runtime.httpStatus.running ? `运行中 ${runtime.httpStatus.bound_addr ?? ""}` : runtime.httpStatus.error ? `失败：${runtime.httpStatus.error}` : "已停止") : httpRunning ? "已配置（未监听）" : "已停止"} · 系统托盘：{runtime ? (trayAvailable ? "可用（托盘菜单可显示/退出）" : "当前不可用；关闭驻留不会隐藏窗口") : "待接入"} · 后台驻留：{trayResident ? "开" : "不需要"}</p>
                        <p>vault：{runtime ? <span title="真实本地知识库">{runtime.vault}</span> : <span title="当前为示例工作区">&lt;VAULT_PATH&gt;</span>}{runtime ? "" : "（待接入）"}</p>
                        <p>本机配置目录：{runtime ? runtime.configDir : <>&lt;CONFIG_DIR&gt;（待接入）</>}</p>
                      </div>
                    </div>
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3 id="logCountTitle">错误与警告（{runtime?.logs.length ?? 0}）</h3>
                      <p id="logCountDesc">{runtime?.logs.length ? runtime.logs.slice(-3).join("；") : "暂无记录。"}</p>
                    </div>
                    <button className="page-action small" id="clearLogBtn" type="button" disabled title="当前没有记录">
                      <Icon name="ic-tabler-trash-outline" />
                      <span>清空日志</span>
                    </button>
                  </div>
                </div>
              </section>
            ) : null}

            {tab === "graph" ? (
              <section className="settings-panel" data-settings-panel="graph" aria-label="图谱设置">
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">图谱</h2>
                  <span className="settings-state" id="graphSettingsBadge">上限 {normalizeGraphMaxNodes(graphPreferences.maxNodes)} 个</span>
                </div>
                <p className="settings-inline-notice is-error" id="graphMaxNodesError" role="alert" hidden={!graphLimitError}>{graphLimitError}</p>
                <p className="settings-section-label">图谱显示</p>
                <div className="settings-card">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3><label htmlFor="graphMaxNodesInput">单页最多显示节点数</label></h3>
                      <p id="graphMaxNodesHelp">一个图谱页面最多绘制多少个节点；只影响显示，不改笔记与链接。默认 {GRAPH_MAX_NODES_DEFAULT}，可输入 {GRAPH_MAX_NODES_MIN}–{GRAPH_MAX_NODES_MAX}。</p>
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
                      <span className="graph-limit-unit" aria-hidden="true">个</span>
                    </div>
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3>图谱布局</h3>
                      <p>固定采用自由链式布局，不提供网格切换。</p>
                    </div>
                    <span className="settings-state">自由链式</span>
                  </div>
                </div>
                <p className="settings-footnote settings-footnote-block">节点上限只控制当前画面绘制数量，不改变图谱筛选或笔记数据。</p>
              </section>
            ) : null}

            {tab === "appearance" ? (
              <section className="settings-panel" data-settings-panel="appearance" aria-label="外观设置">
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">外观</h2>
                  <span className="settings-state">{resolvedTheme === "dark" ? "墨台 · 暗色" : "纸白 · 亮色"}</span>
                </div>
                <div className="settings-card">
                  <div className="setting-row setting-row-stack setting-row-last theme-mode-row">
                    <div className="setting-copy">
                      <h3>主题模式</h3>
                    </div>
                    <div
                      className={`theme-mode-control${pendingTheme ? " is-switching" : ""}`}
                      role="radiogroup"
                      aria-label="主题模式"
                      aria-busy={pendingTheme ? true : undefined}
                      style={{ "--segment-count": 3, "--segment-index": themePreference === "system" ? 0 : themePreference === "dark" ? 1 : 2 } as CSSProperties}
                    >
                      <span className="segment-indicator" aria-hidden="true" />
                      {([
                        ["system", "跟随系统", "ic-tabler-device-desktop-outline"],
                        ["dark", "暗色", "ic-tabler-moon-outline"],
                        ["light", "亮色", "ic-tabler-sun-outline"],
                      ] as const).map(([value, label, icon]) => (
                        <button
                          className={`theme-mode-btn${themePreference === value ? " is-active" : ""}${pendingTheme === value ? " is-pending" : ""}`}
                          type="button"
                          role="radio"
                          aria-checked={themePreference === value}
                          aria-label={pendingTheme === value ? `${label}，正在应用` : undefined}
                          tabIndex={themePreference === value ? 0 : -1}
                          key={value}
                          onClick={() => chooseTheme(value)}
                        >
                          <Icon name={icon} />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <p className="settings-section-label">全局阅读样式</p>
                <div className="settings-card settings-typography-card">
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="settingsWidthLabel">页面宽度</h3>
                      <p>未单独调整的笔记默认使用的行宽。</p>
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
                            {value === "standard" ? "标宽" : "超宽"}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-copy">
                      <h3 id="settingsFontSizeLabel">正文大小</h3>
                      <p>默认 14px，可调 12–18px；不改标题与表格。</p>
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
                          aria-valuetext={`${globalNoteStyle.bodySize} 像素`}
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
                      <h3 id="settingsSpacingLabel">段间距</h3>
                      <p>宽松会让段落、列表与引用之间多留 8&nbsp;px。</p>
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
                            {value === "normal" ? "常规" : "宽松"}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3 id="settingsAutospaceLabel">中英文自动间距</h3>
                      <p>在中文与英文、数字之间留出细小空隙，不改动原文。</p>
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
                <p className="settings-footnote settings-footnote-block">全局默认用于未单独调整的项目；在「附加功能」里调过的项目以单篇为准，不影响其他笔记。</p>
              </section>
            ) : null}

            {tab === "update" ? (
              <section className="settings-panel" data-settings-panel="update" aria-label="更新与关于设置">
                <div className="settings-panel-head">
                  <h2 className="settings-panel-title">更新与关于</h2>
                  <span className="settings-state">预览版</span>
                </div>
                <p className="settings-section-label">更新设置</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-last">
                    <div className="setting-copy">
                      <h3>自动更新</h3>
                      <p>自动检查并下载新版本；安装或重启前仍会向你确认。</p>
                    </div>
                    <Switch
                      checked={autoUpdate}
                      label="自动更新"
                      onToggle={() => onToggleAutoUpdate?.()}
                    />
                  </div>
                </div>
                <p className="settings-section-label">关于</p>
                <div className="settings-card">
                  <div className="setting-row setting-row-last update-about-row">
                    <div className="setting-copy">
                      <h3>版本号</h3>
                    </div>
                    <span className="update-about-version">v{appVersion}</span>
                  </div>
                </div>
                <p className="settings-footnote settings-footnote-block">
                  预览版更新来自官方 GitHub Releases；下载完成后校验安装包的 SHA-256。安装或重启前始终由你确认。
                </p>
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
                  <h2 className="sub-modal-title" id="subStdioTitle">stdio 客户端配置</h2>
                  <p className="sub-modal-desc">{runtime ? "粘贴到 AI 客户端的 MCP 配置中；已填入当前 vault 的绝对路径，可按需修改。" : <>粘贴到 AI 客户端的 MCP 配置中，将 <code className="inline-code">&lt;VAULT_PATH&gt;</code> 替换为实际 vault 路径。</>}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label="关闭 stdio 客户端配置" title="关闭 (Esc)" onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                <pre className="config-code"><code id="stdioConfigCode">{stdioConfigText}</code></pre>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action small" id="stdioConfigCopyBtn" type="button" onClick={() => void copyStdioConfig()}><Icon name="ic-tabler-copy-outline" /><span>复制</span></button>
              </footer>
            </section>
          ) : null}

          {subModal === "httpListen" || subModal === "httpsListen" ? (
            <section className={`app-modal settings-sub-modal sub-modal-listen`} id={subModal === "httpListen" ? "subHttpListenModal" : "subHttpsListenModal"} data-submodal-panel={subModal} role="dialog" aria-modal="true" aria-labelledby={subModal === "httpListen" ? "subHttpListenTitle" : "subHttpsListenTitle"} tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id={subModal === "httpListen" ? "subHttpListenTitle" : "subHttpsListenTitle"}>{subModal === "httpListen" ? "HTTP 监听地址与端口" : "HTTPS 监听地址与端口"}</h2>
                  <p className="sub-modal-desc">{subModal === "httpListen" ? "仅支持本机监听地址；非本机访问请使用 HTTPS。" : "独立于 HTTP 的地址与端口；非本机访问需配置 TLS。"}</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label="关闭监听地址与端口" title="关闭 (Esc)" onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                {subError ? <p className="settings-inline-notice is-error" id={subModal === "httpListen" ? "subHttpListenError" : "subHttpsListenError"} role="alert">{subError}</p> : null}
                <div className="sub-modal-grid is-address-port">
                  <label className="sub-modal-field" htmlFor={subModal === "httpListen" ? "httpBindAddr" : "httpsBindAddr"}>
                    <span className="sub-modal-field-label">监听地址</span>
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
                    <span className="sub-modal-field-label">端口</span>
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
                <button className="page-action small" type="button" onClick={() => closeSubModal()}>取消</button>
                <button className="page-action small is-primary" id={subModal === "httpListen" ? "subHttpListenSave" : "subHttpsListenSave"} type="button" disabled={subSaving} onClick={() => void saveHttpListen()}>保存</button>
              </footer>
            </section>
          ) : null}

          {subModal === "tls" ? (
            <section className="app-modal settings-sub-modal sub-modal-tls" id="subTlsModal" data-submodal-panel="tls" role="dialog" aria-modal="true" aria-labelledby="subTlsTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subTlsTitle">TLS 证书</h2>
                  <p className="sub-modal-desc">配置本机 HTTPS 使用的公钥与私钥。你可以在首次自动生成的自签名证书基础上替换为自己的证书。</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label="关闭 TLS 证书" title="关闭 (Esc)" onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                {subError ? <p className="settings-inline-notice is-error" id="subTlsError" role="alert">{subError}</p> : null}
                <label className="sub-modal-field" htmlFor="mcpTlsCert">
                  <span className="sub-modal-field-label">公钥</span>
                  <textarea className="setting-input sub-modal-textarea" id="mcpTlsCert" value={subTls?.cert ?? ""} onChange={(event) => setSubDraft({ cert: event.target.value, key: subTls?.key ?? "" })} spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" />
                </label>
                <label className="sub-modal-field" htmlFor="mcpTlsKey">
                  <span className="sub-modal-field-label">私钥</span>
                  <textarea className="setting-input sub-modal-textarea" id="mcpTlsKey" value={subTls?.key ?? ""} onChange={(event) => setSubDraft({ cert: subTls?.cert ?? "", key: event.target.value })} spellCheck={false} placeholder="-----BEGIN PRIVATE KEY-----" />
                </label>
              </div>
              <footer className="sub-modal-actions">
                <button className="page-action small" type="button" onClick={() => closeSubModal()}>取消</button>
                <button className="page-action small is-primary" id="subTlsSave" type="button" disabled={subSaving} onClick={() => void saveTls()}>保存</button>
              </footer>
            </section>
          ) : null}

          {subModal === "patrol" ? (
            <section className="app-modal settings-sub-modal sub-modal-patrol" id="subPatrolModal" data-submodal-panel="patrol" role="dialog" aria-modal="true" aria-labelledby="subPatrolTitle" tabIndex={-1} ref={subPanelRef}>
              <header className="sub-modal-head">
                <div>
                  <h2 className="sub-modal-title" id="subPatrolTitle">巡检配置</h2>
                  <p className="sub-modal-desc">使用 5 段 Cron 表达式设置本机后台巡检时间，并选择只读检查的范围。</p>
                </div>
                <button className="modal-close-btn" type="button" aria-label="关闭巡检配置" title="关闭 (Esc)" onClick={() => closeSubModal()}><Icon name="ic-tabler-x-outline" /></button>
              </header>
              <div className="sub-modal-body">
                {subError ? <p className="settings-inline-notice is-error" id="subPatrolError" role="alert">{subError}</p> : null}
                <label className="sub-modal-field" htmlFor="inspectCronInput">
                  <span className="sub-modal-field-label">Cron 表达式</span>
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
                  <span className="sub-modal-hint" id="inspectCronHelp">分 时 日 月 周（本机时间）；支持 *、*/步长、范围和逗号列表。</span>
                </label>
                <div className="sub-modal-field">
                  <span className="sub-modal-field-label" id="inspectScopesLabel">检查范围</span>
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
                <button className="page-action small" type="button" onClick={() => closeSubModal()}>取消</button>
                <button className="page-action small is-primary" id="subPatrolSave" type="button" disabled={subSaving} onClick={() => void savePatrolConfig()}>保存</button>
              </footer>
            </section>
          ) : null}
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
