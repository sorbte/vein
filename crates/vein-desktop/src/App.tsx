import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { TitleBar } from "./components/TitleBar";
import { Library } from "./components/Library";
import { FolderCreateModal } from "./components/FolderCreateModal";
import { PaperEditor } from "./components/PaperEditor";
import { EmptyWorkspace } from "./components/EmptyWorkspace";
import { LoadErrorPage } from "./components/LoadErrorPage";
import { LaunchScreen } from "./components/LaunchScreen";
import { GraphView } from "./components/GraphView";
import type { GraphPreferences } from "./graph/types";
import {
  GRAPH_MAX_NODES_DEFAULT,
  isValidGraphMaxNodes,
  isValidGraphMode,
  normalizeGraphMaxNodes,
  normalizeGraphMode,
} from "./graph/layout";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { NotificationsModal } from "./components/NotificationsModal";
import { AboutDialog, UpdateDialog } from "./components/UpdateCenter";
import { PatrolDetailDialog, type PatrolDetailNotice } from "./components/PatrolDetailDialog";
import { useUpdater } from "./lib/useUpdater";
import { patrolFilterPlan } from "./lib/patrolFilter";
import { SearchOverlay } from "./components/SearchOverlay";
import {
  AiAccessModal,
  ArchiveModal,
  ConfirmDialog,
  FilterPopover,
  Toast,
  type ConfirmRequest,
  type ReviewCategory,
  type ToastAction,
} from "./components/Dialogs";
import {
  FolderDeleteModal,
  MoveModal,
  NoteInfoModal,
  TrustReviewModal,
} from "./components/DocumentModals";
import {
  cloneNoteForDraft,
  initialFolders,
  initialNotes,
  initialNotifications,
  initialTabs,
  noteHeadings,
  sanitizeInlineHtml,
  type Block,
  type Backlink,
  folderLabel,
  type Folder,
  type Note,
  type NotificationItem,
  type ThemePreference,
} from "./data/workspace";
import {
  initialMetadata,
  initialVerifications,
  metadataForNewNote,
  verificationForNewNote,
} from "./data/documentSeed";
import {
  initialArchivedMetadata,
  initialArchivedNotes,
  initialArchivedVerifications,
} from "./data/archivedSeed";
import { buildManyLibrary } from "./data/manyLibrary";
import {
  fitRailWidth,
  maxCombinedRailWidth,
  type EditorRailGeometry,
} from "./lib/editorLayout";
import {
  customFolderLabel,
  defaultTagForFolderId,
  folderDisplayName,
  folderForId,
  folderIdForLabel,
  folderIdForMetadata,
  folderNameProblem,
  foldersForVault,
  isCoreStandardFolderLabel,
  knownFolderNames,
} from "./lib/folders";
import { noteViewDefaults } from "./lib/noteView";
import {
  deriveBacklinks,
  deriveBacklinksFromGraph,
  linkIdentityChanged,
  mergeBacklinks,
  noteIdFromLinkTarget,
  parseWikilinkTarget,
  resolveWikilinkTarget,
  type LinkRevealRequest,
} from "./lib/backlinks";
import {
  WELCOME_FOLDER_ID,
  WELCOME_LIBRARY_SEED,
  WELCOME_NOTE_ID,
} from "./data/welcomeNote";
import {
  showcaseMetadata,
  showcaseNotes,
  showcaseVerifications,
} from "./data/editorShowcase";
import {
  emptyMetadata,
  emptyVerification,
  formatLocalTimestamp,
  type DocumentMetadata,
  type VerificationRecord,
} from "./types/documents";
import { brokenLinkNoteIdsFromGraph, matchingNoteIds, reviewCounts } from "./lib/review";
import { hasLoadedRevision, noteContentLoaded } from "./lib/lazyContent";
import {
  applyStoredPresentation,
  forgetNotePresentation,
  forgetNoteStyleOverride,
  readNoteStyleOverrides,
  setPresentationScope,
  storeNotePresentation,
  storeNoteStyleOverride,
} from "./lib/presentation";
import {
  DEFAULT_NOTE_STYLE,
  hasNoteStylePatch,
  noteStyleFromBackend,
  noteStyleToBackend,
  normalizeNoteStylePatch,
  omitNoteStyleField,
  resolveNoteStyle,
  type NoteStyle,
  type NoteStyleField,
  type NoteStylePatch,
} from "./lib/noteStyle";
import {
  backendBootstrap,
  backendClearAllNotifications,
  backendCreateFolder,
  backendCreateNote,
  backendDeleteFolder,
  backendDeleteNote,
  backendFolders,
  backendGraph,
  backendMarkAllNotificationsRead,
  backendMarkNotificationRead,
  backendOpenNote,
  backendRebuildIndex,
  backendRenameNote,
  backendRunPatrol,
  backendSaveNote,
  backendSearchNotes,
  backendSaveRuntimeSettings,
  backendSetStatus,
  backendSetStdio,
  backendTakeOverLease,
  backendRuntimeSnapshot,
  backendTrustReview,
  vaultChangeLocation,
  readShellCapabilities,
  usesNativeBackend,
  type BackendFolder,
  type BackendLinkGraph,
  type BackendMetadata,
  type BackendVerification,
  type RuntimeDesktopSettings,
  type RuntimePatrolRun,
  type RuntimeSnapshot,
  type WireNote,
} from "./lib/backend";
import { blocksToMarkdown, markdownToBlocks } from "./editor/markdown";
import type { SearchEntry } from "./lib/search";
import { pruneUnreferencedSecrets } from "./lib/secrets";
import { runPendingSecretPrune } from "./lib/secretPrune";
import {
  closeWindow,
  hideMainWindow,
  inDesktopShell,
  onNativeCloseRequested,
  onTrayQuitRequested,
  quitApplication,
  readAppInfo,
  setShellLanguage,
  setWindowFullscreen,
} from "./lib/desktop";
import {
  getLocale,
  initLocale,
  normalizeLocale,
  setLocale,
  t,
  useI18n,
  type Locale,
} from "./i18n";

const THEME_STORAGE_KEY = "vein.desktop.theme";
const RIGHT_RAIL_WIDTH = { default: 260, min: 228, max: 360, hideBelow: 196, step: 16 } as const;
const LIBRARY_WIDTH = { default: 220, min: 180, max: 340, hideBelow: 156, step: 16 } as const;
const BLANK_PREFIX = "__blank__";
const GRAPH_TAB = "__graph__";
// Canonical persisted fallback for an untitled note. UI labels translate this
// via t("未命名笔记") at render time; write paths must not localize the title
// stored in frontmatter or used as a filename.
const UNTITLED_NOTE_TITLE = "未命名笔记";
// The prototype defines a slow-start message but no activation threshold.
// Four seconds separates a genuinely slow initial load from the normal
// launch screen, whose messages cycle every 1.9 seconds.
const SLOW_LAUNCH_DELAY_MS = 4000;
const blankPrefix = (id: string) => id.startsWith(BLANK_PREFIX);
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const DEMO_PATROL_RUN: RuntimePatrolRun = {
  id: "demo-patrol-review",
  started_at: "2026-12-26T01:30:00Z",
  finished_at: "2026-12-26T01:30:01Z",
  findings: [
    {
      key: "demo:review:ai-first",
      title: "待复核：让 AI 先搜索，再回答",
      detail: "评审依据或时效需要重新确认；当前结论需要人工复核后再继续信任。",
      target: "review_due",
    },
    {
      key: "demo:review:decisions",
      title: "待复核：设计决策记录",
      detail: "正文在上次评审后发生变化；旧评审已失效，需要重新确认依据与时效。",
      target: "review_due",
    },
  ],
  new_findings: 2,
  total_findings: 2,
  summary: "未发现断链或索引异常；2 条笔记的评审依据需要重新确认。",
  notified_system: false,
  system_notification_error: null,
};
type DemoState = "none" | "first-run" | "load-error" | "many" | "all-blocks" | "classic";
type DocumentModal = "info" | "trustReview" | "move" | "folderDelete" | null;
type BackendStatus = "demo" | "loading" | "ready" | "error";

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Core `NOT_FOUND` (e.g. deleting a folder name that was never persisted). */
function isFolderNotPersistedError(error: unknown): boolean {
  return errorMessage(error).includes("NOT_FOUND");
}

function backendMetadataFromUi(metadata: DocumentMetadata): BackendMetadata {
  return {
    summary: metadata.summary,
    kind: metadata.kind,
    status: metadata.status,
    folder: metadata.folder ?? "",
    tags: metadata.tags,
    appliesTo: metadata.appliesTo,
    sources: metadata.sources,
    reviewAfter: metadata.reviewAfter,
    expiresAt: metadata.expiresAt,
    supersededBy: metadata.supersededBy,
  };
}

function backendVerificationFromUi(verification: VerificationRecord): BackendVerification {
  return { ...verification };
}

function uiMetadataFromWire(metadata: BackendMetadata): DocumentMetadata {
  return {
    summary: metadata.summary,
    kind: metadata.kind,
    status: metadata.status,
    folder: metadata.folder ?? "",
    tags: [...metadata.tags],
    appliesTo: [...metadata.appliesTo],
    sources: [...metadata.sources],
    reviewAfter: metadata.reviewAfter,
    expiresAt: metadata.expiresAt,
    supersededBy: metadata.supersededBy,
  };
}

function uiVerificationFromWire(verification: BackendVerification): VerificationRecord {
  return { ...verification };
}

function noteFromWire(wire: WireNote): Note {
  // Metadata-only bootstrap entries must never look like an editable empty
  // document. Their blocks stay empty until `vein_read` replaces the note with
  // the full body and revision; older mocks omit contentLoaded and stay loaded.
  const contentLoaded = wire.contentLoaded !== false;
  let blocks = contentLoaded ? markdownToBlocks(wire.markdown ?? "") : [];
  if (contentLoaded && blocks.length === 0) {
    blocks = [{ type: "p", id: `backend-empty-${wire.id}-${Date.now()}`, html: "" }];
  }
  if (contentLoaded) blocks = applyStoredPresentation(wire.id, blocks);
  const metadata = uiMetadataFromWire(wire.metadata);
  const verification = uiVerificationFromWire(wire.verification);
  return {
    id: wire.id,
    title: wire.title,
    tag: metadata.tags.join(" · ") || t("未分组"),
    folder: folderIdForMetadata(metadata),
    updated: wire.updatedAt || t("刚刚更新"),
    reviewRequired: verification.reviewRequired,
    blocks,
    backlinks: [],
    path: wire.path,
    aliases: wire.aliases ? [...wire.aliases] : [],
    contentLoaded,
    summary: wire.metadata.summary,
  };
}

function initialDemoState(): DemoState {
  if (typeof window === "undefined") return "none";
  try {
    const state = new URLSearchParams(window.location.search).get("state");
    if (
      state === "first-run" ||
      state === "load-error" ||
      state === "many" ||
      state === "all-blocks" ||
      state === "classic"
    ) {
      return state;
    }
  } catch {
    // Query strings are only used for isolated UI-state previews.
  }
  return "none";
}

const INITIAL_DEMO_STATE = initialDemoState();
const INITIAL_MANY_LIBRARY = INITIAL_DEMO_STATE === "many" ? buildManyLibrary() : null;
const INITIAL_WELCOME = INITIAL_DEMO_STATE === "first-run" ? WELCOME_LIBRARY_SEED : null;
const SHOWCASE_FOLDER: Folder = { id: "showcase", label: "全功能展示" };
const SHOWCASE_ONLY_SEED = {
  notes: showcaseNotes,
  metadata: showcaseMetadata,
  verifications: showcaseVerifications,
  folders: [SHOWCASE_FOLDER],
};
const FULL_DEFAULT_SEED =
  INITIAL_DEMO_STATE === "none"
    ? {
        notes: { ...showcaseNotes, ...initialNotes },
        metadata: { ...showcaseMetadata, ...initialMetadata },
        verifications: { ...showcaseVerifications, ...initialVerifications },
        folders: [SHOWCASE_FOLDER, ...initialFolders],
      }
    : null;
const INITIAL_SHOWCASE =
  INITIAL_DEMO_STATE === "all-blocks"
    ? SHOWCASE_ONLY_SEED
    : null;
const INITIAL_LIBRARY_SEED = INITIAL_MANY_LIBRARY ?? INITIAL_SHOWCASE ?? INITIAL_WELCOME ?? FULL_DEFAULT_SEED;
const INITIAL_ACTIVE_NOTE_ID =
  INITIAL_WELCOME
    ? WELCOME_NOTE_ID
    : INITIAL_SHOWCASE || FULL_DEFAULT_SEED
      ? "showcase"
      : "knowledge-web";
const INITIAL_TAB_IDS = INITIAL_SHOWCASE
  ? ["showcase"]
  : INITIAL_WELCOME
    ? [WELCOME_NOTE_ID]
    : FULL_DEFAULT_SEED
      ? ["showcase", ...initialTabs]
      : initialTabs;
const INITIAL_ACTIVE_HEADING = INITIAL_WELCOME
  ? ""
  : INITIAL_ACTIVE_NOTE_ID === "showcase"
    ? "sc-h1"
    : "truth";

function storedThemePreference(): ThemePreference {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    if (value === "system" || value === "dark" || value === "light") return value;
  } catch {
    // WebView storage can be unavailable in locked-down preview contexts.
  }
  return "system";
}

export default function App() {
  const { locale } = useI18n();
  const [notes, setNotes] = useState<Record<string, Note>>(() => clone(INITIAL_LIBRARY_SEED?.notes ?? initialNotes));
  const [metadata, setMetadata] = useState<Record<string, DocumentMetadata>>(() => clone(INITIAL_LIBRARY_SEED?.metadata ?? initialMetadata));
  const [verifications, setVerifications] = useState<Record<string, VerificationRecord>>(() => clone(INITIAL_LIBRARY_SEED?.verifications ?? initialVerifications));
  const [tabs, setTabs] = useState<string[]>(() => [...INITIAL_TAB_IDS]);
  const [closedTabs, setClosedTabs] = useState<string[]>([]);
  const [activeTabId, setActiveTabId] = useState(INITIAL_ACTIVE_NOTE_ID);
  const [lastEditorNoteId, setLastEditorNoteId] = useState<string | null>(INITIAL_ACTIVE_NOTE_ID);
  const [mode, setMode] = useState<"edit" | "read">("read");
  const [activeView, setActiveView] = useState<"editor" | "graph">("editor");
  const [libraryVisible, setLibraryVisible] = useState(true);
  const [libraryWidth, setLibraryWidth] = useState(220);
  const [wouldHideLibrary, setWouldHideLibrary] = useState(false);
  const [libraryResizeHint, setLibraryResizeHint] = useState<{ left: number; top: number } | null>(null);
  const [resizingLibrary, setResizingLibrary] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [utilityOpen, setUtilityOpen] = useState(false);
  const [utilityRestoreContext, setUtilityRestoreContext] = useState(false);
  const [rightRailWidth, setRightRailWidth] = useState<number>(RIGHT_RAIL_WIDTH.default);
  const [rightRailLiveWidth, setRightRailLiveWidth] = useState<number | null>(null);
  const [wouldHideRightRail, setWouldHideRightRail] = useState(false);
  const [resizingRightRail, setResizingRightRail] = useState(false);
  const [rightRailResizeHint, setRightRailResizeHint] = useState<{ left: number; top: number; text: string } | null>(null);
  const [noteStyles, setNoteStyles] = useState<Record<string, NoteStylePatch>>(() => readNoteStyleOverrides());
  const [globalNoteStyle, setGlobalNoteStyle] = useState<NoteStyle>(() => ({ ...DEFAULT_NOTE_STYLE }));
  const [narrowContext, setNarrowContext] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 1100px)").matches : false,
  );
  const [contextTab, setContextTab] = useState<"outline" | "links">("outline");
  const [activeHeading, setActiveHeading] = useState(INITIAL_ACTIVE_HEADING);
  const [themePreference, setThemePreference] = useState<ThemePreference>(storedThemePreference);
  useEffect(() => {
    document.title = t("知脉 · Vein");
  }, [locale]);
  const [graphPreferences, setGraphPreferences] = useState<GraphPreferences>({
    maxNodes: GRAPH_MAX_NODES_DEFAULT,
    showIsolated: true,
    showBroken: true,
    mode: "classic",
  });
  const [graphFullscreen, setGraphFullscreen] = useState(false);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [folderOpen, setFolderOpen] = useState<Record<string, boolean>>(() =>
    INITIAL_MANY_LIBRARY
      ? Object.fromEntries(INITIAL_MANY_LIBRARY.folders.map((folder) => [folder.id, true]))
      : INITIAL_WELCOME
        ? { [WELCOME_FOLDER_ID]: true }
        : { showcase: true, principles: true, craft: true, projects: false, drafts: true },
  );
  const [folders, setFolders] = useState<Folder[]>(() => clone(INITIAL_LIBRARY_SEED?.folders ?? initialFolders));
  const [reviewOnly, setReviewOnly] = useState(false);
  const [reviewCategory, setReviewCategory] = useState<ReviewCategory | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterPosition, setFilterPosition] = useState({ left: 132, top: 90 });
  const [aiOpen, setAiOpen] = useState(false);
  const [modal, setModal] = useState<"settings" | "notifications" | "search" | "archive" | null>(null);
  useEffect(() => {
    if (!graphFullscreen) return;
    if (activeView === "graph" && modal === null) return;
    setGraphFullscreen(false);
    if (inDesktopShell()) {
      void setWindowFullscreen(false).catch((error) => {
        console.error("Unable to leave native fullscreen", error);
      });
    }
  }, [activeView, graphFullscreen, modal]);
  const [manageModal, setManageModal] = useState<DocumentModal>(null);
  const [moveTargetId, setMoveTargetId] = useState<string | null>(null);
  const [folderDeleteTargetId, setFolderDeleteTargetId] = useState<string | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("mcp");
  const [notifications, setNotifications] = useState<NotificationItem[]>(() => clone(initialNotifications));
  const [notificationFilter, setNotificationFilter] = useState<"all" | "unread">("all");
  const [archived, setArchived] = useState<Record<string, Note>>(() => clone(INITIAL_WELCOME ? {} : initialArchivedNotes));
  const [archivedMetadata, setArchivedMetadata] = useState<Record<string, DocumentMetadata>>(() => clone(INITIAL_WELCOME ? {} : initialArchivedMetadata));
  const [archivedVerifications, setArchivedVerifications] = useState<Record<string, VerificationRecord>>(() => clone(INITIAL_WELCOME ? {} : initialArchivedVerifications));
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(new Set());
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [toastState, setToastState] = useState<{ message: string; action?: ToastAction } | null>(null);
  const [folderCreateOpen, setFolderCreateOpen] = useState(false);
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [linkReveal, setLinkReveal] = useState<LinkRevealRequest | null>(null);
  const [demoState, setDemoState] = useState<DemoState>(initialDemoState);
  const [loadErrorBusy, setLoadErrorBusy] = useState(false);
  const [backendStatus, setBackendStatus] = useState<BackendStatus>(() =>
    usesNativeBackend() ? "loading" : "demo",
  );
  const [slowLaunch, setSlowLaunch] = useState(false);
  const [backendError, setBackendError] = useState("");
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeSnapshot | null>(null);
  /** Core link graph fetched lazily for backlinks/graph/review link counts. */
  const [linkGraphData, setLinkGraphData] = useState<BackendLinkGraph | null>(null);
  const [linkGraphRevision, setLinkGraphRevision] = useState(0);
  const [trayAvailable, setTrayAvailable] = useState(false);
  const [appVersion, setAppVersion] = useState("0.1.0");
  const [patrolDetail, setPatrolDetail] = useState<PatrolDetailNotice | null>(null);
  const [pinnedPatrolNoticeId, setPinnedPatrolNoticeId] = useState<string | null>(null);
  const patrolTriggerRef = useRef<HTMLElement | null>(null);
  const linkRevealSequenceRef = useRef(0);
  const tabViewStatesRef = useRef(
    new Map<
      string,
      {
        mode: "edit" | "read";
        contextOpen: boolean;
        utilityOpen: boolean;
        utilityRestoreContext: boolean;
        contextTab: "outline" | "links";
        activeHeading: string;
        scrollTop: number;
      }
    >(),
  );
  const pendingScrollRestoreRef = useRef<{ tabId: string; scrollTop: number } | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  // Latest committed view state, readable from async continuations that were
  // created by an older render (e.g. note creation or archive finishing).
  const currentTabViewRef = useRef({
    activeTabId,
    mode,
    contextOpen,
    utilityOpen,
    utilityRestoreContext,
    contextTab,
    activeHeading,
  });
  currentTabViewRef.current = {
    activeTabId,
    mode,
    contextOpen,
    utilityOpen,
    utilityRestoreContext,
    contextTab,
    activeHeading,
  };
  const noteCreationPendingRef = useRef(false);

  const notesRef = useRef(notes);
  const savedRef = useRef<Record<string, Note>>(clone(INITIAL_LIBRARY_SEED?.notes ?? initialNotes));
  const metadataRef = useRef(metadata);
  const savedMetadataRef = useRef<Record<string, DocumentMetadata>>(clone(INITIAL_LIBRARY_SEED?.metadata ?? initialMetadata));
  const verificationsRef = useRef(verifications);
  const savedVerificationsRef = useRef<Record<string, VerificationRecord>>(clone(INITIAL_LIBRARY_SEED?.verifications ?? initialVerifications));
  const archivedRef = useRef(archived);
  const archivedMetadataRef = useRef(archivedMetadata);
  const archivedVerificationsRef = useRef(archivedVerifications);
  const dirtyIdsRef = useRef(dirtyIds);
  const requestCloseRef = useRef<() => void>(() => {});
  const requestQuitRef = useRef<() => void>(() => {});
  const allowNativeCloseRef = useRef(false);
  const sequenceRef = useRef(0);
  const pendingTitleFocusIdRef = useRef<string | null>(null);
  const graphPreferenceSaveSeqRef = useRef(0);
  const backendEnabledRef = useRef<boolean>(usesNativeBackend());
  const backendReadyRef = useRef(false);
  backendReadyRef.current = backendStatus === "ready";
  const runtimeInfoRef = useRef<RuntimeSnapshot | null>(null);
  const runtimeQueueRef = useRef<Promise<void>>(Promise.resolve());
  /** Serialize every runtime snapshot mutation so a stale whole-settings
   * snapshot cannot overwrite a newer save (e.g. theme/background vs graph). */
  function enqueueRuntime<T>(operation: () => Promise<T>): Promise<T> {
    const next = runtimeQueueRef.current.then(operation);
    runtimeQueueRef.current = next.then(() => undefined, () => undefined);
    return next;
  }
  const bootstrapStartedRef = useRef(false);
  const revisionsRef = useRef<Record<string, string>>({});
  const savePromisesRef = useRef<Map<string, Promise<void>>>(new Map());
  /** Deduplicates concurrent on-demand content reads for the same note. */
  const loadingNotesRef = useRef<Map<string, Promise<Note>>>(new Map());
  /** Monotonic token so a slow read can never steal navigation from a newer one. */
  const navigationSeqRef = useRef(0);
  const linkGraphGenerationRef = useRef(0);
  const linkGraphPromiseRef = useRef<Promise<BackendLinkGraph | null> | null>(null);
  const linkGraphCacheRef = useRef<{ data: BackendLinkGraph; generation: number } | null>(null);
  const dirtyBodiesRef = useRef<Set<string>>(new Set());
  /** Secret ids whose fields were unencrypted; pruned only after a durable save. */
  const pendingSecretRemovalsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);
  // Native mode replaces this from `vein_folders` during bootstrap. Demo /
  // preview mode seeds it from the seed folders so memory-only additions and
  // merges keep folders such as the empty 草稿 group visible.
  const backendFoldersRef = useRef<BackendFolder[]>(
    backendEnabledRef.current
      ? []
      : folders.map((folder) => ({
          name: folder.label,
          noteCount: folder.noteCount ?? 0,
          builtIn: false,
        })),
  );
  const folderMovesInFlightRef = useRef<Set<string>>(new Set());
  const folderCreatePendingRef = useRef(false);
  const libraryResizeCleanupRef = useRef<(() => void) | null>(null);
  const rightRailResizeCleanupRef = useRef<(() => void) | null>(null);
  const noteStyleSaveSeqRef = useRef(0);
  const languageSaveSeqRef = useRef(0);
  const clearToastTimer = () => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  };
  const toast = (message: string) => {
    clearToastTimer();
    setToastState({ message });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastState(null);
    }, 2800);
  };
  const toastWithAction = (message: string, action: ToastAction) => {
    clearToastTimer();
    setToastState({
      message,
      action: {
        label: action.label,
        onClick: () => {
          clearToastTimer();
          setToastState(null);
          action.onClick();
        },
      },
    });
    // Undo needs a longer window than a passive status toast.
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastState(null);
    }, 6500);
  };
  const updater = useUpdater(toast, prepareForInstall);
  const effectiveVersion = updater.status?.currentVersion || appVersion;
  const resolvedTheme: "light" | "dark" =
    themePreference === "system" ? (systemDark ? "dark" : "light") : themePreference;
  const activeNote = activeView === "editor" ? (notes[activeTabId] ?? null) : null;
  const activeNoteId = activeNote?.id ?? null;
  const derivedBacklinks = useMemo(() => deriveBacklinks(Object.values(notes)), [notes]);
  const backendDerivedBacklinks = useMemo(
    () =>
      linkGraphData && backendEnabledRef.current
        ? deriveBacklinksFromGraph(linkGraphData, Object.values(notes))
        : null,
    [linkGraphData, notes],
  );
  const loadedBacklinkSourceIds = useMemo(
    () =>
      new Set(
        Object.values(notes)
          .filter((note) => noteContentLoaded(note))
          .map((note) => note.id),
      ),
    [notes],
  );
  const activeBacklinks = useMemo<Backlink[]>(() => {
    if (!activeNote) return [];
    // Loaded sources use the immediate local derivation (fresh after an
    // unsaved edit); sources still metadata-only are covered by the core link
    // graph fetched on demand. Demo mode has no backend graph and keeps only
    // the in-memory derivation.
    const local = derivedBacklinks[activeNote.id] ?? [];
    if (!backendEnabledRef.current || !backendDerivedBacklinks) return local;
    return mergeBacklinks(
      local,
      backendDerivedBacklinks[activeNote.id] ?? [],
      loadedBacklinkSourceIds,
    );
  }, [activeNote, derivedBacklinks, backendDerivedBacklinks, loadedBacklinkSourceIds]);
  const editorNote = useMemo(
    () => (activeNote ? { ...activeNote, backlinks: activeBacklinks } : null),
    [activeNote, activeBacklinks],
  );
  const effectiveContextOpen = activeView === "editor" && Boolean(activeNote) && contextOpen && !narrowContext;
  const unreadCount = notifications.filter((item) => item.unread).length;
  const rightRailValue = rightRailLiveWidth ?? rightRailWidth;

  /**
   * Rebuild the visible folder tree from note metadata merged with the last
   * backend listing. The listing is what keeps empty persisted custom folders
   * and the core's always-listed built-ins visible.
   */
  const mergeFoldersFromState = (listing: BackendFolder[] = backendFoldersRef.current) => {
    const next = foldersForVault(Object.values(metadataRef.current), listing);
    setFolders(next);
    return next;
  };

  const refreshFoldersFromBackend = async (): Promise<boolean> => {
    if (!backendEnabledRef.current || !backendReadyRef.current) {
      mergeFoldersFromState();
      return true;
    }
    try {
      const listing = await backendFolders();
      backendFoldersRef.current = listing.folders;
      if (listing.warnings?.length) toast(listing.warnings[0]);
      mergeFoldersFromState(listing.folders);
      return true;
    } catch (error) {
      console.error("Unable to refresh library folders", error);
      mergeFoldersFromState();
      return false;
    }
  };

  const applyNoteView = (kind: "existing" | "new") => {
    const view = noteViewDefaults(kind);
    setMode(view.mode);
    setContextOpen(view.contextOpen);
    setUtilityOpen(view.utilityOpen);
    setUtilityRestoreContext(view.utilityRestoreContext);
    setContextTab("outline");
  };

  /** Remember the editor mode and right-rail state per tab so returning to a
   *  tab resumes where the user left it instead of defaulting back to reading. */
  const saveCurrentTabView = () => {
    const view = currentTabViewRef.current;
    if (view.activeTabId === GRAPH_TAB) return;
    const scroller = document.getElementById("docScroller");
    tabViewStatesRef.current.set(view.activeTabId, {
      mode: view.mode,
      contextOpen: view.contextOpen,
      utilityOpen: view.utilityOpen,
      utilityRestoreContext: view.utilityRestoreContext,
      contextTab: view.contextTab,
      activeHeading: view.activeHeading,
      scrollTop:
        scroller?.scrollTop ?? tabViewStatesRef.current.get(view.activeTabId)?.scrollTop ?? 0,
    });
  };
  const restoreTabView = (tabId: string) => {
    const saved = tabViewStatesRef.current.get(tabId);
    if (!saved) {
      pendingScrollRestoreRef.current = null;
      const targetNote = notesRef.current[tabId];
      setActiveHeading(targetNote ? (noteHeadings(targetNote)[0]?.id ?? "") : "");
      applyNoteView(blankPrefix(tabId) ? "new" : "existing");
      return;
    }
    setMode(saved.mode);
    setContextOpen(saved.contextOpen);
    setUtilityOpen(saved.utilityOpen);
    setUtilityRestoreContext(saved.utilityRestoreContext);
    setContextTab(saved.contextTab);
    setActiveHeading(saved.activeHeading);
    pendingScrollRestoreRef.current = { tabId, scrollTop: saved.scrollTop };
  };

  // PaperEditor remounts for each tab. Restore the saved article position
  // after that mount paints, unless a link reveal owns the scroll for this
  // navigation (requestLinkReveal clears the pending restore).
  useEffect(() => {
    if (activeView !== "editor") return;
    const pending = pendingScrollRestoreRef.current;
    if (!pending || pending.tabId !== activeTabId) return;
    const frame = window.requestAnimationFrame(() => {
      if (pendingScrollRestoreRef.current !== pending) return;
      pendingScrollRestoreRef.current = null;
      const scroller = document.getElementById("docScroller");
      if (scroller) scroller.scrollTop = pending.scrollTop;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTabId, activeView]);

  // A link reveal belongs to the destination tab only. If the user leaves it
  // before the editor can scroll (or enters the graph), drop the stale request
  // so a later remount of that note does not jump unexpectedly.
  useEffect(() => {
    if (!linkReveal) return;
    if (activeView !== "editor" || activeTabId !== linkReveal.noteId) {
      setLinkReveal(null);
    }
  }, [activeTabId, activeView, linkReveal]);

  /** Ask the editor to bring one link (or heading anchor) into view. The
   *  sequence id lets the editor acknowledge exactly the request it handled. */
  const requestLinkReveal = (
    noteId: string,
    request:
      | { kind: "occurrence"; target: string; occurrence: number }
      | { kind: "anchor"; anchor: string },
  ) => {
    pendingScrollRestoreRef.current = null;
    setLinkReveal({
      id: ++linkRevealSequenceRef.current,
      noteId,
      ...request,
    });
  };
  const handleRevealLinkHandled = (requestId: number) => {
    setLinkReveal((previous) => (previous?.id === requestId ? null : previous));
  };

  // Rail resizing reserves enough room for the editor's fixed toolbar
  // controls. Geometry is read from the live header, while page/edge gutters
  // come from design tokens rather than an in-flight grid transition.
  const measureEditorRailGeometry = (): EditorRailGeometry | null => {
    if (activeView !== "editor" || !activeNote) return null;
    const appEl = document.getElementById("app");
    const editorBar = document.querySelector<HTMLElement>(".editor-bar");
    const editorActions = document.querySelector<HTMLElement>(".editor-actions");
    if (!appEl || !editorBar || !editorActions) return null;
    const actionsWidth = editorActions.getBoundingClientRect().width;
    if (actionsWidth <= 0) return null;
    const appStyle = window.getComputedStyle(appEl);
    const barStyle = window.getComputedStyle(editorBar);
    return {
      windowWidth: window.innerWidth,
      pageGutter: parseFloat(appStyle.getPropertyValue("--page-gutter")) || 0,
      edgeGutter: parseFloat(appStyle.getPropertyValue("--edge-gutter")) || 0,
      barPaddingLeft: parseFloat(barStyle.paddingLeft) || 0,
      barPaddingRight: parseFloat(barStyle.paddingRight) || 0,
      barGap: parseFloat(barStyle.columnGap) || 0,
      actionsWidth,
    };
  };

  const clampLibraryWidthForLayout = (width: number): number => {
    const geometry = measureEditorRailGeometry();
    if (!geometry) {
      return fitRailWidth(width, LIBRARY_WIDTH.min, LIBRARY_WIDTH.max, LIBRARY_WIDTH.max);
    }
    const reserveRight = effectiveContextOpen ? rightRailValue : 0;
    return fitRailWidth(
      width,
      LIBRARY_WIDTH.min,
      LIBRARY_WIDTH.max,
      maxCombinedRailWidth(geometry, true) - reserveRight,
    );
  };

  const clampRightRailWidthForLayout = (
    width: number,
    useLibraryWidth: boolean = libraryVisible,
  ): number => {
    const geometry = measureEditorRailGeometry();
    if (!geometry) {
      return fitRailWidth(width, RIGHT_RAIL_WIDTH.min, RIGHT_RAIL_WIDTH.max, RIGHT_RAIL_WIDTH.max);
    }
    const reserveLeft = useLibraryWidth ? libraryWidth : 0;
    return fitRailWidth(
      width,
      RIGHT_RAIL_WIDTH.min,
      RIGHT_RAIL_WIDTH.max,
      maxCombinedRailWidth(geometry, useLibraryWidth) - reserveLeft,
    );
  };

  const fitRightRailForLayout = () => {
    if (activeView !== "editor" || !activeNote || !effectiveContextOpen) return;
    if (window.matchMedia("(max-width: 1100px)").matches) return;
    const fitted = clampRightRailWidthForLayout(rightRailValue);
    if (fitted < rightRailValue) {
      setRightRailLiveWidth(null);
      setRightRailWidth(fitted);
    }
  };

  const fitRightRailRef = useRef<() => void>(() => {});
  fitRightRailRef.current = fitRightRailForLayout;
  // Layout effects run before paint, so reopening a rail cannot flash an
  // overlapping toolbar while CSS animates the workspace grid.
  useLayoutEffect(() => {
    fitRightRailForLayout();
  });
  useEffect(() => {
    const handleWindowResize = () => fitRightRailRef.current();
    window.addEventListener("resize", handleWindowResize);
    return () => window.removeEventListener("resize", handleWindowResize);
  }, []);

  // The sidebar creation entry is a blank-note workflow: once the new note is
  // on screen, put the caret in its title so the user can name it right away.
  useEffect(() => {
    const targetId = pendingTitleFocusIdRef.current;
    if (!targetId || activeView !== "editor" || activeTabId !== targetId) return;
    const frame = window.requestAnimationFrame(() => {
      const title = document.querySelector<HTMLElement>("#paper .doc-title");
      if (!title) return;
      title.focus({ preventScroll: true });
      pendingTitleFocusIdRef.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTabId, activeView, editorEpoch]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1100px)");
    const sync = () => setNarrowContext(query.matches);
    sync();
    query.addEventListener("change", sync);
    window.addEventListener("resize", sync);
    return () => {
      query.removeEventListener("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, []);

  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);
  useEffect(() => {
    metadataRef.current = metadata;
  }, [metadata]);
  useEffect(() => {
    verificationsRef.current = verifications;
  }, [verifications]);
  useEffect(() => {
    archivedRef.current = archived;
  }, [archived]);
  useEffect(() => {
    archivedMetadataRef.current = archivedMetadata;
  }, [archivedMetadata]);
  useEffect(() => {
    archivedVerificationsRef.current = archivedVerifications;
  }, [archivedVerifications]);
  useEffect(() => {
    dirtyIdsRef.current = dirtyIds;
  }, [dirtyIds]);
  useEffect(() => {
    document.documentElement.classList.toggle("tauri-desktop", inDesktopShell());
    if (inDesktopShell()) {
      void readAppInfo().then((info) => {
        if (!info) return;
        document.documentElement.dataset.shellVersion = info.version;
        document.documentElement.dataset.releaseChannel = info.channel;
        setAppVersion(info.version);
      });
    }
  }, []);
  useEffect(() => {
    if (!backendEnabledRef.current || bootstrapStartedRef.current) return;
    bootstrapStartedRef.current = true;
    void bootstrapBackend();
  }, []);
  useEffect(() => {
    if (activeView !== "graph" || !backendEnabledRef.current || !backendReadyRef.current) return;
    let cancelled = false;
    void ensureLinkGraph()
      .then((data) => {
        if (!cancelled && data) setLinkGraphData(data);
      })
      .catch((error) => {
        console.error("Unable to load link graph", error);
        if (!cancelled) toast(t("读取图谱失败：{error}", { error: errorMessage(error) }));
      });
    return () => {
      cancelled = true;
    };
  }, [activeView, linkGraphRevision, backendStatus]);
  useEffect(() => {
    if (
      activeView !== "editor" ||
      !activeNoteId ||
      !effectiveContextOpen ||
      contextTab !== "links" ||
      !backendEnabledRef.current ||
      !backendReadyRef.current
    ) {
      return;
    }
    let cancelled = false;
    void ensureLinkGraph()
      .then((data) => {
        if (!cancelled && data) setLinkGraphData(data);
      })
      .catch((error) => {
        console.error("Unable to load backlinks", error);
        if (!cancelled) toast(t("读取反向链接失败：{error}", { error: errorMessage(error) }));
      });
    return () => {
      cancelled = true;
    };
    // `linkGraphRevision` is intentionally omitted: a save already updates
    // loaded sources locally and must not rebuild the graph on every autosave.
  }, [activeView, activeNoteId, effectiveContextOpen, contextTab, backendStatus]);
  useEffect(() => {
    if (!(filterOpen || reviewOnly || reviewCategory)) return;
    if (!backendEnabledRef.current || !backendReadyRef.current) return;
    let cancelled = false;
    void ensureLinkGraph()
      .then((data) => {
        if (!cancelled && data) setLinkGraphData(data);
      })
      .catch((error) => {
        console.error("Unable to load review link state", error);
      });
    return () => {
      cancelled = true;
    };
  }, [filterOpen, reviewOnly, reviewCategory, backendStatus, linkGraphRevision]);
  useEffect(() => {
    // Defensive recovery: the active editor note is always loaded before its
    // tab becomes active. If any unexpected path ever exposes metadata-only
    // content here, load it and keep the editor unmounted in the meantime.
    if (activeView !== "editor" || !activeNoteId || !backendEnabledRef.current) return;
    const note = notesRef.current[activeNoteId];
    if (!note || noteContentLoaded(note)) return;
    let cancelled = false;
    void ensureNoteLoaded(activeNoteId).catch((error) => {
      console.error("Unable to read the active note", error);
      if (!cancelled) toast(t("重新读取失败：{error}", { error: errorMessage(error) }));
    });
    return () => {
      cancelled = true;
    };
  }, [activeView, activeNoteId, backendStatus, editorEpoch]);
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    const meta = document.querySelector('meta[name="color-scheme"]');
    meta?.setAttribute("content", resolvedTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themePreference);
    } catch {
      // Theme still applies in memory when storage is blocked.
    }
  }, [resolvedTheme, themePreference]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  /**
   * Deferred cleanup for unencrypted secret ids. Runs only after a successful
   * save and only when no note is still dirty, so a keystore entry can never
   * disappear while another unsaved note still references it.
   */
  async function prunePendingSecretsAfterSave(): Promise<void> {
    if (!backendEnabledRef.current || !backendReadyRef.current) return;
    const outcome = await runPendingSecretPrune(
      pendingSecretRemovalsRef.current,
      () => dirtyIdsRef.current.size,
      pruneUnreferencedSecrets,
    );
    if (!outcome.attempted) return;
    if (outcome.error) {
      // The note save already succeeded; keep the pending ids for a later
      // retry and never claim the keystore entry was removed.
      console.error("Unable to prune unused secret entries", outcome.error);
      return;
    }
    if (outcome.requested.length > 0) {
      // A successful scan retires the whole requested batch (even ids the
      // backend still saw referenced), avoiding a full-vault prune on every
      // later save. Remove only this batch from the live set so ids added
      // while the invoke was in flight stay pending.
      const next = new Set(pendingSecretRemovalsRef.current);
      for (const id of outcome.requested) next.delete(id);
      pendingSecretRemovalsRef.current = next;
    }
  }

  async function persistDirtyIds(ids: string[], manual = false): Promise<void> {
    if (!backendEnabledRef.current || !backendReadyRef.current) return;
    for (const id of ids) {
      const running = savePromisesRef.current.get(id);
      if (running) await running.catch(() => undefined);
      if (!dirtyIdsRef.current.has(id)) continue;
      const snapshotNote = notesRef.current[id];
      if (!snapshotNote) continue;
      const snapshotMeta = metadataRef.current[id] ?? emptyMetadata(snapshotNote.tag);
      const snapshotVerification = verificationsRef.current[id] ?? emptyVerification();
      const expectedRevision = revisionsRef.current[id];
      if (!hasLoadedRevision(snapshotNote, expectedRevision)) {
        // Metadata-only notes never get here through the UI (every write path
        // awaits ensureNoteLoaded), but a missing body/revision must never be
        // saved as an empty document.
        toast(t("这篇笔记尚未从本地后端载入，暂时无法保存"));
        continue;
      }
      const job = (async () => {
        try {
          const bodyChanged = dirtyBodiesRef.current.has(id);
          const saved = await backendSaveNote({
            id,
            expectedRevision,
            title: snapshotNote.title.trim() || UNTITLED_NOTE_TITLE,
            markdown: bodyChanged ? blocksToMarkdown(snapshotNote.blocks) : undefined,
            metadata: backendMetadataFromUi(snapshotMeta),
            verification: backendVerificationFromUi(snapshotVerification),
          });
          storeNotePresentation(id, snapshotNote.blocks);
          revisionsRef.current[id] = saved.revision;
          savedRef.current = { ...savedRef.current, [id]: clone(snapshotNote) };
          savedMetadataRef.current = { ...savedMetadataRef.current, [id]: clone(snapshotMeta) };
          savedVerificationsRef.current = {
            ...savedVerificationsRef.current,
            [id]: clone(snapshotVerification),
          };
          const unchanged =
            notesRef.current[id] === snapshotNote &&
            metadataRef.current[id] === snapshotMeta &&
            verificationsRef.current[id] === snapshotVerification;
          if (unchanged) {
            clearDirtyIds([id]);
          }
          if (!unchanged) {
            // A keystroke arrived while the previous revision was in flight;
            // schedule one more save against the new returned revision.
            window.setTimeout(() => void persistDirtyIds([id]).catch(() => undefined), 120);
          }
          // Only prune removed secret ids once this note is durable and no
          // other dirty note could still reference the same id.
          void prunePendingSecretsAfterSave();
          syncNoteLinkIdentity(id, saved);
          invalidateLinkGraph();
          if (saved.warnings?.length) {
            toast(saved.warnings[0]);
          } else if (manual) {
            toast(t("已保存到本地 Markdown"));
          }
        } catch (error) {
          const message = errorMessage(error);
          if (message.includes("REVISION_CONFLICT")) {
            toast(t("保存冲突：磁盘上的笔记已被其它程序更新，请从磁盘重新加载后再编辑"));
          } else {
            toast(t("保存失败：{error}", { error: message }));
          }
          throw error;
        }
      })();
      savePromisesRef.current.set(id, job);
      try {
        await job;
      } finally {
        savePromisesRef.current.delete(id);
      }
    }
  }

  async function prepareForInstall(): Promise<boolean> {
    if (!backendEnabledRef.current || !backendReadyRef.current) return true;
    try {
      const inFlight = Array.from(savePromisesRef.current.values());
      if (inFlight.length > 0) await Promise.allSettled(inFlight);
      const ids = Array.from(dirtyIdsRef.current);
      if (ids.length > 0) await persistDirtyIds(ids);
      return dirtyIdsRef.current.size === 0;
    } catch {
      // persistDirtyIds already surfaces the concrete save/conflict reason.
      return false;
    }
  }

  useEffect(() => {
    if (dirtyIds.size === 0) return;
    if (backendEnabledRef.current) {
      if (!backendReadyRef.current) return;
      const ids = Array.from(dirtyIds);
      const timer = window.setTimeout(() => {
        void persistDirtyIds(ids).catch(() => undefined);
      }, 700);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => {
      const current = notesRef.current;
      const nextSaved = { ...savedRef.current };
      const nextSavedMetadata = { ...savedMetadataRef.current };
      const nextSavedVerifications = { ...savedVerificationsRef.current };
      for (const id of dirtyIds) {
        if (current[id]) {
          nextSaved[id] = clone(current[id]);
          if (metadataRef.current[id]) nextSavedMetadata[id] = clone(metadataRef.current[id]);
          if (verificationsRef.current[id]) nextSavedVerifications[id] = clone(verificationsRef.current[id]);
        }
      }
      savedRef.current = nextSaved;
      savedMetadataRef.current = nextSavedMetadata;
      savedVerificationsRef.current = nextSavedVerifications;
      setDirtyIds((previous) => {
        const next = new Set(previous);
        for (const id of dirtyIds) next.delete(id);
        return next;
      });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [dirtyIds, backendStatus]);

  const markDirty = (id: string, bodyChanged = true) => {
    const current = notesRef.current[id];
    if (current && !noteContentLoaded(current)) return;
    const next = new Set(dirtyIdsRef.current);
    if (next.has(id)) {
      if (bodyChanged && !dirtyBodiesRef.current.has(id)) {
        const bodies = new Set(dirtyBodiesRef.current);
        bodies.add(id);
        dirtyBodiesRef.current = bodies;
      }
      setDirtyIds(new Set(next));
      return;
    }
    next.add(id);
    dirtyIdsRef.current = next;
    if (bodyChanged) {
      const bodies = new Set(dirtyBodiesRef.current);
      bodies.add(id);
      dirtyBodiesRef.current = bodies;
    }
    setDirtyIds(next);
  };
  const clearDirtyIds = (ids: string[]) => {
    const next = new Set(dirtyIdsRef.current);
    let changed = false;
    for (const id of ids) {
      if (next.delete(id)) changed = true;
    }
    if (!changed) return;
    dirtyIdsRef.current = next;
    for (const id of ids) dirtyBodiesRef.current.delete(id);
    setDirtyIds(next);
  };
  const mutateNote = (
    id: string,
    updater: (note: Note) => Note,
    mark = true,
    bodyChanged = true,
  ) => {
    const current = notesRef.current[id];
    if (!current || !noteContentLoaded(current)) return;
    const next = updater(current);
    if (next === current) return;
    const all = { ...notesRef.current, [id]: next };
    notesRef.current = all;
    setNotes(all);
    if (mark) markDirty(id, bodyChanged);
  };

  /**
   * Replace one metadata-only entry with the full body/revision returned by
   * `vein_read`. Never overwrites a note that has already been loaded or
   * edited in the meantime, and updates the saved snapshot + revision so later
   * saves carry the real loaded revision.
   */
  function applyLoadedNoteWire(saved: WireNote): void {
    const loaded = noteFromWire(saved);
    const metadata = uiMetadataFromWire(saved.metadata);
    const verification = uiVerificationFromWire(saved.verification);
    revisionsRef.current[saved.id] = saved.revision;
    const activeCurrent = notesRef.current[saved.id];
    if (activeCurrent && activeCurrent.contentLoaded === false) {
      const nextNotes = { ...notesRef.current, [saved.id]: loaded };
      const nextMetadata = { ...metadataRef.current, [saved.id]: metadata };
      const nextVerifications = { ...verificationsRef.current, [saved.id]: verification };
      notesRef.current = nextNotes;
      metadataRef.current = nextMetadata;
      verificationsRef.current = nextVerifications;
      savedRef.current = { ...savedRef.current, [saved.id]: clone(loaded) };
      savedMetadataRef.current = { ...savedMetadataRef.current, [saved.id]: clone(metadata) };
      savedVerificationsRef.current = {
        ...savedVerificationsRef.current,
        [saved.id]: clone(verification),
      };
      setNotes(nextNotes);
      setMetadata(nextMetadata);
      setVerifications(nextVerifications);
    }
    const archivedCurrent = archivedRef.current[saved.id];
    if (archivedCurrent && archivedCurrent.contentLoaded === false) {
      const nextArchived = { ...archivedRef.current, [saved.id]: loaded };
      const nextArchivedMetadata = { ...archivedMetadataRef.current, [saved.id]: metadata };
      const nextArchivedVerifications = {
        ...archivedVerificationsRef.current,
        [saved.id]: verification,
      };
      archivedRef.current = nextArchived;
      archivedMetadataRef.current = nextArchivedMetadata;
      archivedVerificationsRef.current = nextArchivedVerifications;
      setArchived(nextArchived);
      setArchivedMetadata(nextArchivedMetadata);
      setArchivedVerifications(nextArchivedVerifications);
    }
  }

  /**
   * Load one note's body + revision on demand. Concurrent callers share one
   * read; errors propagate so every write path can refuse before mutating.
   */
  function ensureNoteLoaded(id: string): Promise<Note> {
    const current = notesRef.current[id] ?? archivedRef.current[id];
    if (!current) return Promise.reject(new Error(t("这篇笔记不在当前书库中")));
    if (noteContentLoaded(current)) {
      return Promise.resolve(notesRef.current[id] ?? archivedRef.current[id] ?? current);
    }
    const running = loadingNotesRef.current.get(id);
    if (running) return running;
    const path = current.path;
    let job!: Promise<Note>;
    job = backendOpenNote(id, path)
      .then((saved) => {
        if (saved.contentLoaded === false || saved.id !== id) {
          throw new Error(t("本地后端未返回完整笔记正文"));
        }
        applyLoadedNoteWire(saved);
        return notesRef.current[id] ?? archivedRef.current[id] ?? noteFromWire(saved);
      })
      .finally(() => {
        if (loadingNotesRef.current.get(id) === job) loadingNotesRef.current.delete(id);
      });
    loadingNotesRef.current.set(id, job);
    return job;
  }

  /** Mark the cached core link graph stale after any link-affecting write. */
  function invalidateLinkGraph(): void {
    linkGraphGenerationRef.current += 1;
    linkGraphCacheRef.current = null;
    linkGraphPromiseRef.current = null;
    setLinkGraphRevision((value) => value + 1);
  }

  /**
   * Lazily fetch the core link graph (index reconciled on demand by core).
   * Shared by backlinks, review link counts and the graph view.
   */
  function ensureLinkGraph(): Promise<BackendLinkGraph | null> {
    if (!backendEnabledRef.current) return Promise.resolve(null);
    const cached = linkGraphCacheRef.current;
    if (cached && cached.generation === linkGraphGenerationRef.current) {
      return Promise.resolve(cached.data);
    }
    const pending = linkGraphPromiseRef.current;
    if (pending) return pending;
    if (!backendReadyRef.current) return Promise.reject(new Error(t("本地知识库尚未就绪")));
    const generation = linkGraphGenerationRef.current;
    let job!: Promise<BackendLinkGraph | null>;
    job = backendGraph()
      .then((data) => {
        if (generation === linkGraphGenerationRef.current) {
          linkGraphCacheRef.current = { data, generation };
          setLinkGraphData(data);
        }
        return data;
      })
      .finally(() => {
        if (linkGraphPromiseRef.current === job) linkGraphPromiseRef.current = null;
      });
    linkGraphPromiseRef.current = job;
    return job;
  }

  async function searchEntriesFromBackend(query: string): Promise<SearchEntry[]> {
    const snapshot = await backendSearchNotes(query);
    return snapshot.results.map((entry) => ({
      id: entry.id,
      title: entry.title,
      tag: entry.tag,
      snippet: entry.snippet,
    }));
  }

  /** Keep stem/path/alias resolution in sync after a save that may have
   *  renamed the Markdown file or upgraded aliases without clobbering newer
   *  edits made while the request was in flight. */
  const syncNoteLinkIdentity = (id: string, saved: WireNote) => {
    const current = notesRef.current[id];
    if (!current) return;
    const nextIdentity = {
      id: current.id,
      title: saved.title || current.title,
      path: saved.path || current.path,
      aliases: saved.aliases ?? current.aliases ?? [],
    };
    if (!linkIdentityChanged(current, nextIdentity)) return;
    const all = {
      ...notesRef.current,
      [id]: { ...current, path: nextIdentity.path, aliases: nextIdentity.aliases },
    };
    notesRef.current = all;
    setNotes(all);
    const savedSnapshot = savedRef.current[id];
    if (savedSnapshot && linkIdentityChanged(savedSnapshot, nextIdentity)) {
      savedRef.current = {
        ...savedRef.current,
        [id]: { ...savedSnapshot, path: nextIdentity.path, aliases: nextIdentity.aliases },
      };
    }
  };

  const saveNow = () => {
    const note = activeNote;
    if (!note) return;
    if (!noteContentLoaded(note)) {
      toast(t("这篇笔记尚未从本地后端载入，暂时无法保存"));
      return;
    }
    if (backendEnabledRef.current) {
      if (!backendReadyRef.current) {
        toast(t("本地知识库尚未就绪，请稍候重试"));
        return;
      }
      if (!dirtyIdsRef.current.has(note.id)) {
        toast(t("已经是最新保存"));
        return;
      }
      void persistDirtyIds([note.id], true).catch(() => undefined);
      return;
    }
    if (!dirtyIdsRef.current.has(note.id)) {
      toast(t("已经是最新保存"));
      return;
    }
    const latest = notesRef.current[note.id];
    if (!latest) return;
    savedRef.current = { ...savedRef.current, [note.id]: clone(latest) };
    if (metadataRef.current[note.id]) {
      savedMetadataRef.current = { ...savedMetadataRef.current, [note.id]: clone(metadataRef.current[note.id]) };
    }
    if (verificationsRef.current[note.id]) {
      savedVerificationsRef.current = {
        ...savedVerificationsRef.current,
        [note.id]: clone(verificationsRef.current[note.id]),
      };
    }
    clearDirtyIds([note.id]);
    toast(t("已保存到本地"));
  };

  const sessionSavedToast = (message: string) => toast(message);

  const removeTabsNow = (ids: string[], rememberClosed = true) => {
    if (ids.length === 0) return;
    navigationSeqRef.current += 1;
    const closing = new Set(ids);
    const index = tabs.findIndex((tab) => closing.has(tab));
    let remaining = tabs.filter((tab) => !closing.has(tab));
    if (remaining.length === 0) {
      remaining = [`${BLANK_PREFIX}${++sequenceRef.current}`];
    }
    if (rememberClosed) {
      const remembered = ids.filter(
        (id) => !blankPrefix(id) && id !== GRAPH_TAB && Boolean(notesRef.current[id]),
      );
      if (remembered.length > 0) {
        setClosedTabs((previous) => [
          ...previous.filter((id) => !remembered.includes(id)),
          ...remembered,
        ].slice(-24));
      }
    }
    setTabs(remaining);
    ids.forEach((id) => tabViewStatesRef.current.delete(id));
    clearDirtyIds(ids);
    if (closing.has(activeTabId)) {
      const target = remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
      setActiveTabId(target);
      setActiveView(target === GRAPH_TAB ? "graph" : "editor");
      if (target !== GRAPH_TAB && !blankPrefix(target)) setLastEditorNoteId(target);
      if (target === GRAPH_TAB) {
        setContextOpen(false);
        setUtilityOpen(false);
        setUtilityRestoreContext(false);
      } else {
        restoreTabView(target);
      }
      setModal(null);
    }
  };

  const closeTabs = (ids: string[], single = false) => {
    const unique = Array.from(new Set(ids)).filter((id) => tabs.includes(id));
    if (unique.length === 0) return;
    const dirty = unique.filter((id) => dirtyIdsRef.current.has(id));
    if (dirty.length > 0) {
      const first = notes[dirty[0]];
      setConfirmRequest({
        title: single ? t("关闭这篇笔记的标签页？") : t("关闭 {count} 个标签页？", { count: unique.length }),
        description: single
      ? t("《{title}》有未保存的修改，关闭后将丢失。", { title: first?.title.trim() || t("未命名笔记") })
      : t("{count} 个标签页有未保存的修改，关闭后将丢失。", { count: dirty.length }),
        confirmLabel: t("关闭标签页"),
        onConfirm: () => {
          setConfirmRequest(null);
          removeTabsNow(unique);
        },
      });
      return;
    }
    removeTabsNow(unique);
  };
  const closeTab = (id: string) => closeTabs([id], true);

  const openNote = async (id: string, options?: { newTab?: boolean }): Promise<boolean> => {
    if (!notesRef.current[id]) return false;
    const sequence = ++navigationSeqRef.current;
    let loaded: Note;
    try {
      loaded = await ensureNoteLoaded(id);
    } catch (error) {
      console.error("Unable to read note on demand", error);
      if (sequence === navigationSeqRef.current) toast(t("重新读取失败：{error}", { error: errorMessage(error) }));
      return false;
    }
    // A newer navigation (another note, a blank tab, graph) wins; the read is
    // still cached on the note object, but it must not steal the active view.
    if (sequence !== navigationSeqRef.current) return false;
    const note = notesRef.current[id] ?? loaded;
    if (!note || !noteContentLoaded(note)) return false;
    const currentActiveTabId = currentTabViewRef.current.activeTabId;
    const switching = id !== currentActiveTabId;
    if (switching) saveCurrentTabView();
    setTabs((previous) => {
      if (previous.includes(id)) return previous;
      if (options?.newTab) return [...previous, id];
      const blank = previous.find((tab) => tab === currentActiveTabId && blankPrefix(tab));
      return blank ? previous.map((tab) => (tab === blank ? id : tab)) : [...previous, id];
    });
    setActiveTabId(id);
    setLastEditorNoteId(id);
    setActiveView("editor");
    setActiveHeading(noteHeadings(note)[0]?.id ?? "");
    setModal(null);
    setFilterOpen(false);
    setAiOpen(false);
    if (switching) restoreTabView(id);
    return true;
  };

  const selectTab = async (id: string) => {
    const sequence = ++navigationSeqRef.current;
    if (id === GRAPH_TAB) {
      try {
        await ensureLinkGraph();
      } catch (error) {
        console.error("Unable to load link graph", error);
        if (sequence === navigationSeqRef.current) toast(t("读取图谱失败：{error}", { error: errorMessage(error) }));
        return;
      }
    } else if (!blankPrefix(id) && notesRef.current[id]) {
      try {
        await ensureNoteLoaded(id);
      } catch (error) {
        console.error("Unable to read note on demand", error);
        if (sequence === navigationSeqRef.current) toast(t("重新读取失败：{error}", { error: errorMessage(error) }));
        return;
      }
    }
    if (sequence !== navigationSeqRef.current) return;
    const currentActiveTabId = currentTabViewRef.current.activeTabId;
    const switching = id !== currentActiveTabId;
    if (switching) saveCurrentTabView();
    setActiveTabId(id);
    if (id !== GRAPH_TAB && !blankPrefix(id) && notesRef.current[id]) setLastEditorNoteId(id);
    setActiveView(id === GRAPH_TAB ? "graph" : "editor");
    if (switching) {
      if (id === GRAPH_TAB) {
        setContextOpen(false);
        setUtilityOpen(false);
        setUtilityRestoreContext(false);
      } else {
        restoreTabView(id);
      }
    }
    setModal(null);
    setFilterOpen(false);
    setAiOpen(false);
  };

  const newBlankTab = () => {
    navigationSeqRef.current += 1;
    saveCurrentTabView();
    const id = `${BLANK_PREFIX}${++sequenceRef.current}`;
    setTabs((previous) => [...previous, id]);
    setActiveTabId(id);
    setActiveView("editor");
    applyNoteView("new");
    setActiveHeading("");
    setModal(null);
    setFilterOpen(false);
  };

  function applyBackendBootstrap(
    boot: Awaited<ReturnType<typeof backendBootstrap>>,
    backendFolderList: BackendFolder[] = [],
  ) {
    setPresentationScope(boot.workspace.vault);
    setNoteStyles(readNoteStyleOverrides());
    loadingNotesRef.current.clear();
    navigationSeqRef.current += 1;
    linkGraphGenerationRef.current += 1;
    linkGraphCacheRef.current = null;
    linkGraphPromiseRef.current = null;
    setLinkGraphData(null);
    setLinkGraphRevision((value) => value + 1);
    backendFoldersRef.current = backendFolderList;
    const nextNotes: Record<string, Note> = {};
    const nextMetadata: Record<string, DocumentMetadata> = {};
    const nextVerifications: Record<string, VerificationRecord> = {};
    const nextArchived: Record<string, Note> = {};
    const nextArchivedMetadata: Record<string, DocumentMetadata> = {};
    const nextArchivedVerifications: Record<string, VerificationRecord> = {};
    const nextRevisions: Record<string, string> = {};
    for (const wire of boot.workspace.notes) {
      const note = noteFromWire(wire);
      const metadata = uiMetadataFromWire(wire.metadata);
      const verification = uiVerificationFromWire(wire.verification);
      nextRevisions[wire.id] = wire.revision;
      if (wire.metadata.status === "archived") {
        nextArchived[wire.id] = note;
        nextArchivedMetadata[wire.id] = metadata;
        nextArchivedVerifications[wire.id] = verification;
      } else {
        nextNotes[wire.id] = note;
        nextMetadata[wire.id] = metadata;
        nextVerifications[wire.id] = verification;
      }
    }
    revisionsRef.current = nextRevisions;
    notesRef.current = nextNotes;
    metadataRef.current = nextMetadata;
    verificationsRef.current = nextVerifications;
    archivedRef.current = nextArchived;
    archivedMetadataRef.current = nextArchivedMetadata;
    archivedVerificationsRef.current = nextArchivedVerifications;
    savedRef.current = clone(nextNotes);
    savedMetadataRef.current = clone(nextMetadata);
    savedVerificationsRef.current = clone(nextVerifications);
    setNotes(nextNotes);
    setMetadata(nextMetadata);
    setVerifications(nextVerifications);
    setArchived(nextArchived);
    setArchivedMetadata(nextArchivedMetadata);
    setArchivedVerifications(nextArchivedVerifications);
    const nextFolders = foldersForVault(Object.values(nextMetadata), backendFolderList);
    setFolders(nextFolders);
    const defaultFolderOpen: Record<string, boolean> = {
      showcase: true,
      principles: true,
      craft: true,
      projects: false,
      drafts: true,
    };
    // Empty/persisted folders stay visible: unknown folders (including custom
    // folders created in an earlier session) default to expanded.
    setFolderOpen(
      Object.fromEntries(
        nextFolders.map((folder) => [folder.id, defaultFolderOpen[folder.id] ?? true]),
      ),
    );
    const activeIds = Object.keys(nextNotes);
    const blank = `${BLANK_PREFIX}${++sequenceRef.current}`;
    tabViewStatesRef.current.clear();
    pendingScrollRestoreRef.current = null;
    setLinkReveal(null);
    setTabs(activeIds.length ? [activeIds[0]] : [blank]);
    setClosedTabs([]);
    setActiveTabId(activeIds[0] ?? blank);
    setLastEditorNoteId(activeIds[0] ?? null);
    setActiveView("editor");
    applyNoteView(activeIds.length ? "existing" : "new");
    setActiveHeading(activeIds[0] ? noteHeadings(nextNotes[activeIds[0]])[0]?.id ?? "" : "");
    dirtyIdsRef.current = new Set();
    dirtyBodiesRef.current = new Set();
    setDirtyIds(new Set());
    setEditorEpoch((value) => value + 1);
    setReviewOnly(false);
    setReviewCategory(null);
    setModal(null);
    setManageModal(null);
    setDemoState("none");
    runtimeInfoRef.current = boot.runtime;
    setRuntimeInfo(boot.runtime);
    const bootGraph = boot.runtime.settings.ui;
    const invalidGraphMaxNodes = !isValidGraphMaxNodes(bootGraph.graph_max_nodes);
    const invalidGraphMode = !isValidGraphMode(bootGraph.graph_mode);
    const bootGraphPreferences: GraphPreferences = {
      maxNodes: normalizeGraphMaxNodes(bootGraph.graph_max_nodes ?? GRAPH_MAX_NODES_DEFAULT),
      showIsolated: bootGraph.graph_show_isolated !== false,
      showBroken: bootGraph.graph_show_broken !== false,
      mode: normalizeGraphMode(bootGraph.graph_mode),
    };
    setGraphPreferences(bootGraphPreferences);
    if (invalidGraphMaxNodes || invalidGraphMode) {
      // A hand-edited or legacy invalid value is repaired in memory, then
      // written back once so unrelated settings saves are not blocked by it.
      void updateRuntimeSettingsFromUi((latest) => ({
        ...latest,
        ui: {
          ...latest.ui,
          ...(invalidGraphMaxNodes ? { graph_max_nodes: bootGraphPreferences.maxNodes } : {}),
          ...(invalidGraphMode ? { graph_mode: bootGraphPreferences.mode } : {}),
        },
      })).catch((error) => {
        console.error("Unable to repair invalid graph preferences", error);
      });
    }
    const runtimeTheme = boot.runtime.settings.ui.theme;
    if (runtimeTheme === "system" || runtimeTheme === "light" || runtimeTheme === "dark") {
      setThemePreference(runtimeTheme);
    }
    const rawLanguage = boot.runtime.settings.ui.language;
    const bootLanguage = normalizeLocale(rawLanguage);
    if (getLocale() !== bootLanguage) {
      setLocale(bootLanguage);
    } else {
      initLocale(bootLanguage, true);
    }
    // Apply the persisted language to native chrome as well. This also covers
    // the main window created after onboarding, whose initial title comes
    // from the shell but must follow the runtime setting at boot.
    void setShellLanguage(bootLanguage);
    if (typeof rawLanguage === "string" && rawLanguage !== bootLanguage) {
      // Hand-edited invalid values are normalized in memory and written back
      // once so they cannot block every later settings save.
      void updateRuntimeSettingsFromUi((latest) => ({
        ...latest,
        ui: { ...latest.ui, language: bootLanguage },
      })).catch((error) => {
        console.error("Unable to repair invalid interface language", error);
      });
    }
    setGlobalNoteStyle(noteStyleFromBackend(boot.runtime.settings.ui.note_style));
    setNotifications(clone(boot.runtime.notifications));
    setNotificationFilter("all");
  }

  async function bootstrapBackend() {
    setBackendStatus("loading");
    setBackendError("");
    try {
      const boot = await backendBootstrap();
      const capabilities = await readShellCapabilities();
      let folderListing: Awaited<ReturnType<typeof backendFolders>> | null = null;
      let folderListError = "";
      try {
        // The listing is a separate core-computed read (empty built-ins and
        // persisted custom folders); a failure degrades to note-derived folders.
        folderListing = await backendFolders();
      } catch (error) {
        console.error("Unable to load library folders", error);
        folderListError = errorMessage(error);
      }
      setTrayAvailable(capabilities.trayAvailable);
      applyBackendBootstrap(boot, folderListing?.folders ?? []);
      // Keep the existing launch screen until the first visible note has its
      // body + revision loaded on demand; every other note stays metadata-only.
      const firstActiveId = Object.keys(notesRef.current)[0];
      if (firstActiveId) {
        try {
          await ensureNoteLoaded(firstActiveId);
        } catch (error) {
          const message = errorMessage(error);
          console.error("Unable to read the first note", error);
          setBackendError(t("重新读取失败：{error}", { error: message }));
          setBackendStatus("error");
          return;
        }
      }
      setBackendStatus("ready");
      const firstWarning =
        boot.workspace.warnings[0] ??
        folderListing?.warnings?.[0] ??
        (folderListError ? t("读取文件夹列表失败：{error}", { error: folderListError }) : "");
      if (firstWarning) {
        toast(t("已载入本地知识库；提示：{warning}", { warning: firstWarning }));
      }
    } catch (error) {
      const message = errorMessage(error);
      console.error("Unable to load local vault", error);
      setBackendError(message);
      setBackendStatus("error");
    }
  }

  async function createBackendNote(folderId: string, focusTitle = false) {
    if (!backendReadyRef.current) {
      toast(t("本地知识库尚未就绪，暂时无法新建笔记"));
      return;
    }
    if (noteCreationPendingRef.current) return;
    noteCreationPendingRef.current = true;
    const originTabId = currentTabViewRef.current.activeTabId;
    const creationSequence = navigationSeqRef.current;
    saveCurrentTabView();
    const customLabel = customFolderLabel(folderId);
    const tag = defaultTagForFolderId(folderId);
    const draftMeta = metadataForNewNote(tag);
    if (customLabel) {
      draftMeta.folder = customLabel;
      draftMeta.tags = [customLabel];
    }
    const draftVerification = verificationForNewNote();
    try {
      const saved = await backendCreateNote({
        title: UNTITLED_NOTE_TITLE,
        markdown: "",
        metadata: backendMetadataFromUi(draftMeta),
        verification: backendVerificationFromUi(draftVerification),
      });
      const note = noteFromWire(saved);
      const metadata = uiMetadataFromWire(saved.metadata);
      metadata.tags = draftMeta.tags;
      metadata.folder = draftMeta.folder;
      note.title = "";
      note.tag = tag;
      note.folder = folderIdForMetadata(metadata);
      note.updated = t("刚刚更新");
      const verification = uiVerificationFromWire(saved.verification);
      revisionsRef.current[saved.id] = saved.revision;
      const nextNotes = { ...notesRef.current, [saved.id]: note };
      const nextMeta = { ...metadataRef.current, [saved.id]: metadata };
      const nextVer = { ...verificationsRef.current, [saved.id]: verification };
      metadataRef.current = nextMeta;
      verificationsRef.current = nextVer;
      savedRef.current = { ...savedRef.current, [saved.id]: clone(note) };
      savedMetadataRef.current = { ...savedMetadataRef.current, [saved.id]: clone(metadata) };
      savedVerificationsRef.current = { ...savedVerificationsRef.current, [saved.id]: clone(verification) };
      setMetadata(nextMeta);
      setVerifications(nextVer);
      mergeFoldersFromState();
      setFolderOpen((previous) => ({ ...previous, [note.folder]: true }));
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      clearDirtyIds([saved.id]);
      invalidateLinkGraph();
      if (
        currentTabViewRef.current.activeTabId === originTabId &&
        navigationSeqRef.current === creationSequence
      ) {
        // Only take over the view if the user is still where they started the
        // creation; otherwise add the tab in the background without stealing
        // focus from whatever they switched to while the request was running.
        saveCurrentTabView();
        setTabs((previous) => {
          const blank = previous.find((tab) => tab === originTabId && blankPrefix(tab));
          return blank ? previous.map((tab) => (tab === blank ? saved.id : tab)) : [...previous, saved.id];
        });
        setActiveTabId(saved.id);
        setLastEditorNoteId(saved.id);
        setActiveView("editor");
        applyNoteView("new");
        setActiveHeading("");
        setEditorEpoch((value) => value + 1);
        if (focusTitle) pendingTitleFocusIdRef.current = saved.id;
        setModal(null);
        setReviewOnly(false);
        setReviewCategory(null);
        toast(t("已新建空白笔记并写入本地 Markdown"));
      } else {
        setTabs((previous) => (previous.includes(saved.id) ? previous : [...previous, saved.id]));
        toast(t("已新建空白笔记并写入本地 Markdown；可在标签栏打开"));
      }
    } catch (error) {
      console.error("Unable to create note", error);
      toast(t("新建笔记失败：{error}", { error: errorMessage(error) }));
    } finally {
      noteCreationPendingRef.current = false;
    }
  }

  const createNote = (folderId = "drafts", focusTitle = false) => {
    if (backendEnabledRef.current) {
      void createBackendNote(folderId, focusTitle);
      return;
    }
    saveCurrentTabView();
    const id = `new-${Date.now().toString(36)}-${++sequenceRef.current}`;
    const note = cloneNoteForDraft(id);
    const customLabel = customFolderLabel(folderId);
    const tag = defaultTagForFolderId(folderId);
    note.folder = folderId;
    note.tag = tag;
    const nextNotes = { ...notesRef.current, [id]: note };
    notesRef.current = nextNotes;
    savedRef.current = { ...savedRef.current, [id]: clone(note) };
    setNotes(nextNotes);
    const draftMeta = metadataForNewNote(tag);
    if (customLabel) {
      draftMeta.folder = customLabel;
      draftMeta.tags = [customLabel];
    }
    const nextMetadata = { ...metadataRef.current, [id]: draftMeta };
    const nextVerifications = { ...verificationsRef.current, [id]: verificationForNewNote() };
    metadataRef.current = nextMetadata;
    verificationsRef.current = nextVerifications;
    savedMetadataRef.current = { ...savedMetadataRef.current, [id]: clone(nextMetadata[id]) };
    savedVerificationsRef.current = { ...savedVerificationsRef.current, [id]: clone(nextVerifications[id]) };
    setMetadata(nextMetadata);
    setVerifications(nextVerifications);
    mergeFoldersFromState();
    setFolderOpen((previous) => ({ ...previous, [folderId]: true }));
    if (reviewOnly) {
      setReviewOnly(false);
      setReviewCategory(null);
    }
    setTabs((previous) => {
      const blank = previous.find((tab) => tab === activeTabId && blankPrefix(tab));
      return blank ? previous.map((tab) => (tab === blank ? id : tab)) : [...previous, id];
    });
    setActiveTabId(id);
    setLastEditorNoteId(id);
    setActiveView("editor");
    applyNoteView("new");
    setActiveHeading("");
    setModal(null);
    setEditorEpoch((value) => value + 1);
    if (focusTitle) pendingTitleFocusIdRef.current = id;
  };

  /**
   * Create a display-only folder. Native mode persists the name through
   * `.vein/folders.toml` (empty folders survive refresh/restart); demo mode
   * keeps it in memory only. Validation errors are thrown back to the modal.
   */
  const createFolderFromUi = async (rawName: string): Promise<void> => {
    const name = rawName.trim();
    const existing = foldersForVault(
      Object.values(metadataRef.current),
      backendFoldersRef.current,
    );
    const problem = folderNameProblem(name, knownFolderNames(existing));
    if (problem) throw new Error(problem);
    if (folderCreatePendingRef.current) throw new Error(t("正在创建文件夹，请稍候"));
    folderCreatePendingRef.current = true;
    const folderId = folderIdForLabel(name);
    const reveal = () => {
      window.requestAnimationFrame(() => {
        const group = document.querySelector<HTMLElement>(
          `.tree-group[data-folder="${CSS.escape(folderId)}"]`,
        );
        group?.scrollIntoView({ block: "nearest" });
      });
    };
    try {
      if (backendEnabledRef.current) {
        if (!backendReadyRef.current) {
          throw new Error(t("本地知识库尚未就绪，暂时无法创建文件夹"));
        }
        const created = await backendCreateFolder(name);
        const refreshed = await refreshFoldersFromBackend();
        if (!refreshed || !backendFoldersRef.current.some((folder) => folder.name === created.name)) {
          // The listing refresh failed or raced with another change: keep the
          // newly created folder visible without discarding other entries.
          backendFoldersRef.current = [
            ...backendFoldersRef.current.filter((folder) => folder.name !== created.name),
            { name: created.name, noteCount: created.noteCount, builtIn: created.builtIn },
          ];
          mergeFoldersFromState();
        }
        const createdId = folderIdForLabel(created.name);
        setFolderOpen((previous) => ({ ...previous, [createdId]: true }));
        toast(t("已创建文件夹「{name}」", { name: created.name }));
        reveal();
        return;
      }
      // Demo / ?state= preview: folder names live in memory only.
      if (!backendFoldersRef.current.some((folder) => folder.name === name)) {
        backendFoldersRef.current = [
          ...backendFoldersRef.current,
          { name, noteCount: 0, builtIn: false },
        ];
      }
      mergeFoldersFromState();
      setFolderOpen((previous) => ({ ...previous, [folderId]: true }));
      toast(t("已创建文件夹「{name}」（当前界面演示，未写入磁盘）", { name }));
      reveal();
    } finally {
      folderCreatePendingRef.current = false;
    }
  };

  const openGraph = async () => {
    const sequence = ++navigationSeqRef.current;
    try {
      // Native mode: load the core link graph before showing the view so no
      // note body is needed in frontend memory (demo mode resolves to null).
      await ensureLinkGraph();
    } catch (error) {
      console.error("Unable to load link graph", error);
      if (sequence === navigationSeqRef.current) toast(t("读取图谱失败：{error}", { error: errorMessage(error) }));
      return;
    }
    if (sequence !== navigationSeqRef.current) return;
    saveCurrentTabView();
    setTabs((previous) => (previous.includes(GRAPH_TAB) ? previous : [...previous, GRAPH_TAB]));
    setActiveTabId(GRAPH_TAB);
    setActiveView("graph");
    setContextOpen(false);
    setUtilityOpen(false);
    setUtilityRestoreContext(false);
    setModal(null);
    setFilterOpen(false);
    setAiOpen(false);
  };

  const resetNoteToSaved = (id: string, message = t("已还原到上次保存")) => {
    const saved = savedRef.current[id];
    if (!saved) return;
    const restored = clone(saved);
    const nextNotes = { ...notesRef.current, [id]: restored };
    notesRef.current = nextNotes;
    setNotes(nextNotes);
    const restoredMeta = clone(
      savedMetadataRef.current[id] ?? metadataRef.current[id] ?? emptyMetadata(restored.tag),
    );
    const restoredVerification = clone(
      savedVerificationsRef.current[id] ?? verificationsRef.current[id] ?? emptyVerification(),
    );
    const nextMetadata = { ...metadataRef.current, [id]: restoredMeta };
    const nextVerifications = { ...verificationsRef.current, [id]: restoredVerification };
    metadataRef.current = nextMetadata;
    verificationsRef.current = nextVerifications;
    metadataRef.current[id] = restoredMeta;
    verificationsRef.current[id] = restoredVerification;
    setMetadata(nextMetadata);
    setVerifications(nextVerifications);
    clearDirtyIds([id]);
    setEditorEpoch((value) => value + 1);
    toast(message);
  };

  const requestReset = () => {
    const note = activeNote;
    if (!note) return;
    if (!dirtyIds.has(note.id)) {
      toast(t("已经是最新保存"));
      return;
    }
    setConfirmRequest({
      title: t("还原到上次保存？"),
      description: t("未保存的修改将丢失，无法撤销。"),
      confirmLabel: t("还原"),
      onConfirm: () => {
        setConfirmRequest(null);
        resetNoteToSaved(note.id);
      },
    });
  };

  const requestReloadFromDisk = () => {
    const note = activeNote;
    if (!note) return;
    if (backendEnabledRef.current) {
      setConfirmRequest({
        title: t("从磁盘重新加载？"),
      description: t("将丢弃尚未保存的修改。"),
        confirmLabel: t("重新加载"),
        danger: false,
        onConfirm: () => {
          setConfirmRequest(null);
          void reloadNoteFromDisk(note.id);
        },
      });
      return;
    }
    setConfirmRequest({
      title: t("从磁盘重新加载？"),
      description: t("未保存的修改将丢失，无法撤销。"),
      confirmLabel: t("重新加载"),
      danger: false,
      onConfirm: () => {
        setConfirmRequest(null);
        resetNoteToSaved(note.id, t("已从上次保存的快照重新加载"));
      },
    });
  };

  async function reloadNoteFromDisk(id: string, quiet = false) {
    try {
      const running = savePromisesRef.current.get(id);
      if (running) await running.catch(() => undefined);
      const saved = await backendOpenNote(id, notesRef.current[id]?.path);
      const note = noteFromWire(saved);
      const metadata = uiMetadataFromWire(saved.metadata);
      const verification = uiVerificationFromWire(saved.verification);
      revisionsRef.current[id] = saved.revision;
      const nextNotes = { ...notesRef.current, [id]: note };
      const nextMetadata = { ...metadataRef.current, [id]: metadata };
      const nextVerifications = { ...verificationsRef.current, [id]: verification };
      notesRef.current = nextNotes;
      metadataRef.current = nextMetadata;
      verificationsRef.current = nextVerifications;
      savedRef.current = { ...savedRef.current, [id]: clone(note) };
      savedMetadataRef.current = { ...savedMetadataRef.current, [id]: clone(metadata) };
      savedVerificationsRef.current = { ...savedVerificationsRef.current, [id]: clone(verification) };
      setNotes(nextNotes);
      setMetadata(nextMetadata);
      setVerifications(nextVerifications);
      clearDirtyIds([id]);
      setEditorEpoch((value) => value + 1);
      invalidateLinkGraph();
      if (!quiet) toast(t("已从本地 Markdown 重新加载"));
    } catch (error) {
      console.error("Unable to reload note from disk", error);
      toast(t("重新读取失败：{error}", { error: errorMessage(error) }));
    }
  }

  function moveNoteToArchivedUi(
    id: string,
    note: Note,
    noteMeta: DocumentMetadata,
    noteVerification: VerificationRecord,
    message: string,
  ) {
    navigationSeqRef.current += 1;
    setArchived((previous) => ({ ...previous, [id]: clone(note) }));
    setArchivedMetadata((previous) => ({ ...previous, [id]: clone(noteMeta) }));
    setArchivedVerifications((previous) => ({ ...previous, [id]: clone(noteVerification) }));
    archivedRef.current = { ...archivedRef.current, [id]: clone(note) };
    archivedMetadataRef.current = { ...archivedMetadataRef.current, [id]: clone(noteMeta) };
    archivedVerificationsRef.current = { ...archivedVerificationsRef.current, [id]: clone(noteVerification) };
    const nextNotes = { ...notesRef.current };
    delete nextNotes[id];
    notesRef.current = nextNotes;
    const nextSaved = { ...savedRef.current };
    delete nextSaved[id];
    savedRef.current = nextSaved;
    const nextMetadata = { ...metadataRef.current };
    delete nextMetadata[id];
    metadataRef.current = nextMetadata;
    setMetadata(nextMetadata);
    const nextVerifications = { ...verificationsRef.current };
    delete nextVerifications[id];
    verificationsRef.current = nextVerifications;
    setVerifications(nextVerifications);
    const nextSavedMetadata = { ...savedMetadataRef.current };
    delete nextSavedMetadata[id];
    savedMetadataRef.current = nextSavedMetadata;
    const nextSavedVerifications = { ...savedVerificationsRef.current };
    delete nextSavedVerifications[id];
    savedVerificationsRef.current = nextSavedVerifications;
    setClosedTabs((previous) => previous.filter((tabId) => tabId !== id));
    setNotes(nextNotes);
    if (
      note.folder === WELCOME_FOLDER_ID &&
      !Object.values(nextMetadata).some((entry) => folderIdForMetadata(entry) === WELCOME_FOLDER_ID)
    ) {
      const welcomeLabel = folderForId(WELCOME_FOLDER_ID).label;
      backendFoldersRef.current = backendFoldersRef.current.filter(
        (folder) => folder.name !== welcomeLabel,
      );
      setFolders((previous) => previous.filter((folder) => folder.id !== WELCOME_FOLDER_ID));
      setFolderOpen((previous) => {
        const next = { ...previous };
        delete next[WELCOME_FOLDER_ID];
        return next;
      });
    }
    const latestTabs = tabsRef.current;
    const latestActiveTabId = currentTabViewRef.current.activeTabId;
    const remaining = latestTabs.filter((tab) => tab !== id);
    const nextTabs = remaining.length ? remaining : [`${BLANK_PREFIX}${++sequenceRef.current}`];
    setTabs(nextTabs);
    tabsRef.current = nextTabs;
    tabViewStatesRef.current.delete(id);
    clearDirtyIds([id]);
    if (latestActiveTabId === id) {
      const index = latestTabs.indexOf(id);
      const target = nextTabs[Math.min(Math.max(index, 0), nextTabs.length - 1)];
      setActiveTabId(target);
      setActiveView(target === GRAPH_TAB ? "graph" : "editor");
      if (target === GRAPH_TAB) {
        setContextOpen(false);
        setUtilityOpen(false);
        setUtilityRestoreContext(false);
      } else {
        restoreTabView(target);
      }
    }
    toast(message);
  }

  const archiveNote = (id: string) => {
    const note = notesRef.current[id];
    if (!note) return;
    const noteMeta = metadataRef.current[id] ?? emptyMetadata(note.tag);
    const noteVerification = verificationsRef.current[id] ?? emptyVerification();
    if (backendEnabledRef.current) {
      if (!backendReadyRef.current) {
        toast(t("本地知识库尚未就绪，暂时无法归档"));
        return;
      }
      const job = (async () => {
        try {
          const running = savePromisesRef.current.get(id);
          if (running) await running.catch(() => undefined);
          await ensureNoteLoaded(id);
          const expectedRevision = revisionsRef.current[id];
          if (!expectedRevision) throw new Error(t("缺少已载入的笔记 revision"));
          const latestNote = notesRef.current[id] ?? note;
          const latestMeta = metadataRef.current[id] ?? noteMeta;
          const latestVerification = verificationsRef.current[id] ?? noteVerification;
          const sourceLabel = folderForId(latestNote.folder).label;
          const archivedMeta: DocumentMetadata = {
            ...latestMeta,
            status: "archived",
            archiveReturnLabel: sourceLabel,
          };
          const saved = await backendSaveNote({
            id,
            expectedRevision,
            title: latestNote.title.trim() || UNTITLED_NOTE_TITLE,
            markdown: dirtyBodiesRef.current.has(id)
              ? blocksToMarkdown(latestNote.blocks)
              : undefined,
            metadata: backendMetadataFromUi(archivedMeta),
            verification: backendVerificationFromUi(latestVerification),
          });
          revisionsRef.current[id] = saved.revision;
          invalidateLinkGraph();
          const finalMeta = uiMetadataFromWire(saved.metadata);
          // archiveReturnLabel is UI-only and not part of the native save DTO,
          // so restore it after the save round-trip.
          finalMeta.archiveReturnLabel = sourceLabel;
          const finalVerification = uiVerificationFromWire(saved.verification);
          if (saved.warnings.length > 0) toast(saved.warnings[0]);
          moveNoteToArchivedUi(
            id,
            latestNote,
            finalMeta,
            finalVerification,
            t("已归档并写入本地 Markdown；归档笔记只能取消归档或永久删除"),
          );
          void prunePendingSecretsAfterSave();
          // Archived notes no longer keep implicit folders alive in the core
          // listing; refresh so persisted/empty folder rows stay accurate.
          void refreshFoldersFromBackend();
        } catch (error) {
          console.error("Unable to archive note", error);
          toast(t("归档失败：{error}", { error: errorMessage(error) }));
        }
      })();
      savePromisesRef.current.set(id, job);
      void job.finally(() => {
        if (savePromisesRef.current.get(id) === job) savePromisesRef.current.delete(id);
      });
      return;
    }
    const archivedMeta: DocumentMetadata = {
      ...noteMeta,
      status: "archived",
      archiveReturnLabel: folderForId(note.folder).label,
    };
    moveNoteToArchivedUi(
      id,
      note,
      archivedMeta,
      noteVerification,
      t("已归档并关闭对应标签；归档笔记只能取消归档或删除（当前界面状态，未写入真实 vault）"),
    );
  };

  const unarchiveNote = (id: string) => {
    const note = archivedRef.current[id];
    if (!note) return;
    const archivedMeta = archivedMetadataRef.current[id] ?? emptyMetadata(note.tag);
    const noteMeta: DocumentMetadata =
      archivedMeta.status === "archived" ? { ...archivedMeta, status: "active" } : { ...archivedMeta };
    delete noteMeta.archiveReturnLabel;
    const noteVerification = archivedVerificationsRef.current[id] ?? emptyVerification();
    if (backendEnabledRef.current) {
      if (!backendReadyRef.current) {
        toast(t("本地知识库尚未就绪，暂时无法取消归档"));
        return;
      }
      void (async () => {
        try {
          await ensureNoteLoaded(id);
          const expectedRevision = revisionsRef.current[id];
          if (!expectedRevision) throw new Error(t("缺少已载入的笔记 revision"));
          const saved = await backendSetStatus({ id, expectedRevision, status: "active" });
          revisionsRef.current[id] = saved.revision;
          const activeNote = noteFromWire(saved);
          const activeMeta = uiMetadataFromWire(saved.metadata);
          delete activeMeta.archiveReturnLabel;
          const activeVerification = uiVerificationFromWire(saved.verification);
          const nextArchived = { ...archivedRef.current };
          delete nextArchived[id];
          archivedRef.current = nextArchived;
          setArchived(nextArchived);
          const nextArchivedMetadata = { ...archivedMetadataRef.current };
          delete nextArchivedMetadata[id];
          archivedMetadataRef.current = nextArchivedMetadata;
          setArchivedMetadata(nextArchivedMetadata);
          const nextArchivedVerifications = { ...archivedVerificationsRef.current };
          delete nextArchivedVerifications[id];
          archivedVerificationsRef.current = nextArchivedVerifications;
          setArchivedVerifications(nextArchivedVerifications);
          const nextNotes = { ...notesRef.current, [id]: activeNote };
          notesRef.current = nextNotes;
          savedRef.current = { ...savedRef.current, [id]: clone(activeNote) };
          const nextMetadata = { ...metadataRef.current, [id]: activeMeta };
          const nextVerifications = { ...verificationsRef.current, [id]: activeVerification };
          metadataRef.current = nextMetadata;
          verificationsRef.current = nextVerifications;
          savedMetadataRef.current = { ...savedMetadataRef.current, [id]: clone(activeMeta) };
          savedVerificationsRef.current = { ...savedVerificationsRef.current, [id]: clone(activeVerification) };
          setMetadata(nextMetadata);
          setVerifications(nextVerifications);
          setNotes(nextNotes);
          mergeFoldersFromState();
          setFolderOpen((previous) => ({ ...previous, [activeNote.folder]: true }));
          void refreshFoldersFromBackend();
          setClosedTabs((previous) => previous.filter((tabId) => tabId !== id));
          toast(t("已取消归档《{title}》，已恢复为活动笔记（不自动打开标签）", { title: activeNote.title.trim() || t("未命名笔记") }));
        } catch (error) {
          console.error("Unable to unarchive note", error);
          toast(t("取消归档失败：{error}", { error: errorMessage(error) }));
        }
      })();
      return;
    }
    const nextArchived = { ...archivedRef.current };
    delete nextArchived[id];
    archivedRef.current = nextArchived;
    setArchived(nextArchived);
    const nextArchivedMetadata = { ...archivedMetadataRef.current };
    delete nextArchivedMetadata[id];
    archivedMetadataRef.current = nextArchivedMetadata;
    setArchivedMetadata(nextArchivedMetadata);
    const nextArchivedVerifications = { ...archivedVerificationsRef.current };
    delete nextArchivedVerifications[id];
    archivedVerificationsRef.current = nextArchivedVerifications;
    setArchivedVerifications(nextArchivedVerifications);
    const nextNotes = { ...notesRef.current, [id]: note };
    notesRef.current = nextNotes;
    savedRef.current = { ...savedRef.current, [id]: clone(note) };
    const nextMetadata = { ...metadataRef.current, [id]: noteMeta };
    const nextVerifications = { ...verificationsRef.current, [id]: noteVerification };
    metadataRef.current = nextMetadata;
    verificationsRef.current = nextVerifications;
    savedMetadataRef.current = { ...savedMetadataRef.current, [id]: clone(noteMeta) };
    savedVerificationsRef.current = { ...savedVerificationsRef.current, [id]: clone(noteVerification) };
    setMetadata(nextMetadata);
    setVerifications(nextVerifications);
    setNotes(nextNotes);
    setFolders((previous) =>
      previous.some((folder) => folder.id === note.folder)
        ? previous
        : [...previous, folderForId(note.folder)],
    );
    setFolderOpen((previous) => ({ ...previous, [note.folder]: true }));
    setClosedTabs((previous) => previous.filter((tabId) => tabId !== id));
    toast(t("已取消归档《{title}》，已恢复树目录（不自动打开标签）", { title: note.title.trim() || t("未命名笔记") }));
  };

  const requestAppClose = (explicitQuit = false) => {
    if (!inDesktopShell()) return;
    const trayResident =
      Boolean(runtimeInfo?.settings.background.tray_resident) && trayAvailable;
    if (explicitQuit) {
      if (dirtyIdsRef.current.size > 0) {
        setConfirmRequest({
          title: t("退出知脉？"),
          description: t("尚有未保存的笔记修改，退出后这些修改将丢失。"),
          confirmLabel: t("退出应用"),
          onConfirm: () => {
            setConfirmRequest(null);
            void quitApplication().catch((error) => {
              console.error("Unable to quit desktop application", error);
              toast(t("退出应用失败，请重试"));
            });
          },
        });
        return;
      }
      void quitApplication().catch((error) => {
        console.error("Unable to quit desktop application", error);
        toast(t("退出应用失败，请重试"));
      });
      return;
    }
    if (trayResident) {
      const hideNow = () => {
        setConfirmRequest(null);
        void hideMainWindow().catch((error) => {
          console.error("Unable to hide window to tray", error);
          toast(t("隐藏到托盘失败，请重试"));
        });
      };
      if (dirtyIdsRef.current.size > 0) {
        setConfirmRequest({
          title: t("隐藏到系统托盘？"),
          description: t("尚未保存的修改会保留在应用内；隐藏后自动保存与后台巡检仍会继续运行。可从托盘菜单重新打开或退出。"),
          confirmLabel: t("隐藏到托盘"),
          onConfirm: hideNow,
        });
      } else {
        hideNow();
      }
      return;
    }
    if (dirtyIdsRef.current.size > 0) {
      setConfirmRequest({
        title: t("退出知脉？"),
        description: t("尚有未保存的笔记修改，退出后这些修改将丢失。"),
        confirmLabel: t("退出应用"),
        onConfirm: () => {
          setConfirmRequest(null);
          allowNativeCloseRef.current = true;
          void closeWindow().catch((error) => {
            allowNativeCloseRef.current = false;
            console.error("Unable to close desktop window", error);
            toast(t("关闭窗口失败，请重试"));
          });
        },
      });
      return;
    }
    allowNativeCloseRef.current = true;
    void closeWindow().catch((error) => {
      allowNativeCloseRef.current = false;
      console.error("Unable to close desktop window", error);
      toast(t("关闭窗口失败，请重试"));
    });
  };
  requestCloseRef.current = () => requestAppClose(false);
  requestQuitRef.current = () => requestAppClose(true);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    onNativeCloseRequested((event) => {
      if (allowNativeCloseRef.current) return;
      event.preventDefault();
      requestCloseRef.current();
    })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch((error) => console.error("Unable to observe native close requests", error));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    onTrayQuitRequested(() => requestQuitRef.current())
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch((error) => console.error("Unable to observe tray quit requests", error));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!filterOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && (target.closest("#workspaceFilterPop") || target.closest("#workspaceFilterBtn"))) return;
      setFilterOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [filterOpen]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault();
        setModal("search");
      } else if (command && event.key === "\\") {
        event.preventDefault();
        setLibraryVisible((value) => !value);
      } else if (command && event.key.toLocaleLowerCase() === "s") {
        event.preventDefault();
        saveNow();
      } else if (event.key === "Escape") {
        if (confirmRequest) setConfirmRequest(null);
        else if (manageModal) {
          setManageModal(null);
          setMoveTargetId(null);
          setFolderDeleteTargetId(null);
        }
        else if (folderCreateOpen) setFolderCreateOpen(false);
        else if (updater.dialogOpen) updater.closeDialog();
        else if (updater.aboutOpen) updater.closeAbout();
        else if (patrolDetail) setPatrolDetail(null);
        else if (modal) setModal(null);
        else if (filterOpen) setFilterOpen(false);
        else if (aiOpen) setAiOpen(false);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  useEffect(() => () => {
    libraryResizeCleanupRef.current?.();
    rightRailResizeCleanupRef.current?.();
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (modal !== "notifications") {
      if (patrolDetail) setPatrolDetail(null);
      if (pinnedPatrolNoticeId) setPinnedPatrolNoticeId(null);
    }
  }, [modal, patrolDetail, pinnedPatrolNoticeId]);

  useEffect(() => {
    const library = document.querySelector<HTMLElement>(".library");
    if (!library) return;
    const active = document.activeElement;
    if (libraryVisible) {
      library.inert = false;
      library.removeAttribute("aria-hidden");
      return;
    }
    library.inert = true;
    library.setAttribute("aria-hidden", "true");
    const focusWasInside = Boolean(active && (library.contains(active) || active.classList.contains("library-resizer")));
    if (focusWasInside) {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>('button[aria-controls="library"]')?.focus({ preventScroll: true });
      });
    }
  }, [libraryVisible]);

  const startLibraryResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    libraryResizeCleanupRef.current?.();
    event.preventDefault();
    const pointerId = event.pointerId;
    const capture = event.currentTarget;
    const startX = event.clientX;
    const startWidth = libraryWidth;
    let rawWidth = startWidth;
    let wantsHide = false;
    try {
      capture.setPointerCapture(pointerId);
    } catch {
      // Synthetic pointer events may not support capture; window listeners still track the drag.
    }
    setResizingLibrary(true);
    setWouldHideLibrary(false);
    setLibraryResizeHint(null);
    const move = (nextEvent: PointerEvent) => {
      if (nextEvent.pointerId !== pointerId) return;
      nextEvent.preventDefault();
      rawWidth = startWidth + nextEvent.clientX - startX;
      const live = clampLibraryWidthForLayout(rawWidth);
      setLibraryWidth(live);
      wantsHide = rawWidth < LIBRARY_WIDTH.hideBelow;
      setWouldHideLibrary(wantsHide);
      setLibraryResizeHint(
        wantsHide
          ? {
              left: Math.min(window.innerWidth - 112 - 8, Math.max(12, Math.round(nextEvent.clientX + 14))),
              top: Math.max(52, Math.min(window.innerHeight - 24, Math.round(nextEvent.clientY))),
            }
          : null,
      );
    };
    const stop = (cancelled: boolean) => {
      libraryResizeCleanupRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      try {
        capture.releasePointerCapture(pointerId);
      } catch {
        // Capture may already be released by the browser.
      }
      setResizingLibrary(false);
      setWouldHideLibrary(false);
      setLibraryResizeHint(null);
      if (cancelled) {
        setLibraryWidth(startWidth);
        return;
      }
      if (wantsHide) {
        setLibraryVisible(false);
        setLibraryWidth(startWidth);
        toast(t("已隐藏左栏 · Ctrl+\\ 可再次打开"));
        window.requestAnimationFrame(() => {
          document.querySelector<HTMLButtonElement>('button[aria-controls="library"]')?.focus({ preventScroll: true });
        });
        return;
      }
      setLibraryWidth(clampLibraryWidthForLayout(rawWidth));
    };
    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      stop(false);
    };
    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      stop(true);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    libraryResizeCleanupRef.current = () => stop(true);
  };

  const handleLibraryResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      setLibraryVisible((value) => !value);
      return;
    }
    let next = libraryWidth;
    if (event.key === "ArrowLeft") next = libraryWidth - LIBRARY_WIDTH.step;
    else if (event.key === "ArrowRight") next = libraryWidth + LIBRARY_WIDTH.step;
    else if (event.key === "Home") next = LIBRARY_WIDTH.min;
    else if (event.key === "End") next = LIBRARY_WIDTH.max;
    else return;
    event.preventDefault();
    setLibraryVisible(true);
    setLibraryWidth(clampLibraryWidthForLayout(next));
  };

  /* ── Shared right rail (脉络 + 附加功能): one remembered width, one separator ── */

  const clampRightRailWidth = (width: number) =>
    clampRightRailWidthForLayout(width);

  const rightRailToastFor = (wasUtility: boolean) =>
    wasUtility
      ? t("已隐藏附加功能 · 点击附加功能按钮可再次打开")
      : t("已隐藏脉络 · 点击脉络按钮可再次打开");

  const hideRightRailByGesture = (wasUtility: boolean) => {
    setUtilityOpen(false);
    setContextOpen(false);
    setUtilityRestoreContext(false);
    setRightRailLiveWidth(null);
    setResizingRightRail(false);
    setWouldHideRightRail(false);
    setRightRailResizeHint(null);
    toast(rightRailToastFor(wasUtility));
    window.requestAnimationFrame(() => {
      const target = document.getElementById(wasUtility ? "utilityToggle" : "contextToggle");
      if (target instanceof HTMLButtonElement && !target.disabled) target.focus({ preventScroll: true });
      else document.getElementById("docScroller")?.focus({ preventScroll: true });
    });
  };

  const startRightRailResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || !effectiveContextOpen || narrowContext) return;
    rightRailResizeCleanupRef.current?.();
    event.preventDefault();
    const pointerId = event.pointerId;
    const capture = event.currentTarget;
    const startX = event.clientX;
    const startWidth = rightRailWidth;
    const wasUtility = utilityOpen;
    let rawWidth = startWidth;
    let liveWidth = startWidth;
    let wantsHide = false;
    try {
      capture.setPointerCapture(pointerId);
    } catch {
      // Synthetic pointer events may not support capture; window listeners still track the drag.
    }
    setResizingRightRail(true);
    setWouldHideRightRail(false);
    setRightRailResizeHint(null);
    const move = (nextEvent: PointerEvent) => {
      if (nextEvent.pointerId !== pointerId) return;
      nextEvent.preventDefault();
      // The separator sits on the left edge of the right rail: dragging left
      // widens the rail, dragging right narrows it.
      rawWidth = startWidth + (startX - nextEvent.clientX);
      liveWidth = clampRightRailWidth(rawWidth);
      setRightRailLiveWidth(liveWidth);
      wantsHide = rawWidth < RIGHT_RAIL_WIDTH.hideBelow;
      setWouldHideRightRail(wantsHide);
      setRightRailResizeHint(
        wantsHide
          ? {
              left: Math.min(window.innerWidth - 176 - 8, Math.max(12, Math.round(nextEvent.clientX + 14))),
              top: Math.max(52, Math.min(window.innerHeight - 24, Math.round(nextEvent.clientY))),
              text: wasUtility ? t("松开以隐藏附加功能") : t("松开以隐藏脉络"),
            }
          : null,
      );
    };
    const stop = (cancelled: boolean) => {
      rightRailResizeCleanupRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      try {
        capture.releasePointerCapture(pointerId);
      } catch {
        // Capture may already be released by the browser.
      }
      setRightRailLiveWidth(null);
      setResizingRightRail(false);
      setWouldHideRightRail(false);
      setRightRailResizeHint(null);
      if (cancelled) return;
      if (wantsHide) {
        hideRightRailByGesture(wasUtility);
        return;
      }
      setRightRailWidth(clampRightRailWidthForLayout(rawWidth));
    };
    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      stop(false);
    };
    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      stop(true);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    rightRailResizeCleanupRef.current = () => stop(true);
  };

  const handleRightRailResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      hideRightRailByGesture(utilityOpen);
      return;
    }
    let next = rightRailWidth;
    // Arrow keys move the separator itself: left widens the right rail.
    if (event.key === "ArrowLeft") next += RIGHT_RAIL_WIDTH.step;
    else if (event.key === "ArrowRight") next -= RIGHT_RAIL_WIDTH.step;
    else if (event.key === "Home") next = RIGHT_RAIL_WIDTH.min;
    else if (event.key === "End") next = RIGHT_RAIL_WIDTH.max;
    else return;
    event.preventDefault();
    setRightRailWidth(clampRightRailWidth(next));
  };

  const toggleUtilityRail = () => {
    if (utilityOpen) {
      setUtilityOpen(false);
      setContextOpen(utilityRestoreContext);
      return;
    }
    if (activeView !== "editor" || !activeNote || narrowContext) return;
    setUtilityRestoreContext(contextOpen);
    setUtilityOpen(true);
    setContextOpen(true);
  };

  const toggleContextRail = () => {
    if (narrowContext) return;
    if (utilityOpen) {
      // 脉络 button while 附加功能 is open returns to the same rail / width.
      setUtilityOpen(false);
      setContextOpen(true);
      setUtilityRestoreContext(true);
      return;
    }
    setContextOpen((value) => !value);
  };

  const tabTitle = (id: string) => {
    if (blankPrefix(id)) return t("新标签页");
    if (id === GRAPH_TAB) return t("图谱");
    return notes[id]?.title.trim() || t("未命名笔记");
  };

  const changeTitle = (title: string) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({ ...note, title }), true, false);
  };
  const invalidateVerification = (id: string) => {
    const current = verificationsRef.current[id];
    if (!current || (current.bodyChanged && current.trust === "review")) return;
    const next: VerificationRecord = {
      ...current,
      trust: current.trust === "trusted" ? "review" : current.trust,
      bodyChanged: true,
      reviewRequired: true,
      staleReason: t("正文在上次评审后发生变化，旧评审已失效，需要重新确认依据。"),
    };
    const all = { ...verificationsRef.current, [id]: next };
    verificationsRef.current = all;
    setVerifications(all);
  };
  const changeInlineHtml = (blockId: string, html: string) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({
      ...note,
      blocks: note.blocks.map((block) =>
        block.id !== blockId ||
        !(block.type === "p" || block.type === "lead" || block.type === "quote" || block.type === "callout" || block.type === "list")
          ? block
          : { ...block, html: sanitizeInlineHtml(html) },
      ),
    }));
    invalidateVerification(id);
  };
  const noteSecretUnreferenced = (secretId: string) => {
    const id = secretId.trim();
    if (!id) return;
    // Removal is only a candidate until this note is durably saved. Pruning
    // happens after a successful save with no other dirty notes.
    pendingSecretRemovalsRef.current.add(id);
  };
  const changeHeadingText = (blockId: string, text: string) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({
      ...note,
      blocks: note.blocks.map((block) =>
        block.id === blockId && block.type === "heading" ? { ...block, text } : block,
      ),
    }));
    invalidateVerification(id);
  };
  const changeTaskHtml = (blockId: string, itemId: string, html: string) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({
      ...note,
      blocks: note.blocks.map((block) =>
        block.id === blockId && block.type === "tasks"
          ? { ...block, items: block.items.map((item) => (item.id === itemId ? { ...item, html } : item)) }
          : block,
      ),
    }));
    invalidateVerification(id);
  };
  const toggleTask = (blockId: string, itemId: string) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({
      ...note,
      blocks: note.blocks.map((block) =>
        block.id === blockId && block.type === "tasks"
          ? { ...block, items: block.items.map((item) => (item.id === itemId ? { ...item, done: !item.done } : item)) }
          : block,
      ),
    }));
    invalidateVerification(id);
  };
  const changeCode = (
    blockId: string,
    patch: {
      text?: string;
      language?: string;
      wrap?: boolean;
      lineNumbers?: boolean;
      collapsed?: boolean;
      title?: string;
      autoIndent?: boolean;
      showTitle?: boolean;
      fontSize?: 12 | 13 | 14 | 15;
    },
  ) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({
      ...note,
      blocks: note.blocks.map((block) => {
        if (block.id !== blockId || block.type !== "code") return block;
        const text = patch.text !== undefined ? patch.text.replace(/\u200b/g, "") : block.text;
        return {
          ...block,
          ...patch,
          text,
          language: patch.language ?? block.language,
          html: text.replace(/\r\n?/g, "\n").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\n", "<br>"),
        };
      }),
    }));
    if (patch.text !== undefined || patch.language !== undefined) invalidateVerification(id);
  };
  const changeTableCell = (blockId: string, row: number, col: number, text: string) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({
      ...note,
      blocks: note.blocks.map((block) => {
        if (block.id !== blockId || block.type !== "table") return block;
        const columns = Math.max(1, ...block.rows.map((line) => line.length));
        const rows = block.rows.map((line) => Array.from({ length: columns }, (_, index) => String(line[index] ?? "")));
        while (rows.length <= row) rows.push(Array.from({ length: columns }, () => ""));
        rows[row][Math.min(Math.max(col, 0), columns - 1)] = text;
        return { ...block, rows, html: rows.map((line) => line.map((cell) => cell.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")).join(" ")).join("<br>") };
      }),
    }));
    invalidateVerification(id);
  };
  const replaceActiveBlocks = (blocks: Block[]) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({ ...note, blocks }));
    invalidateVerification(id);
  };
  const applyEditorSnapshot = (snapshot: { title: string; blocks: Block[] }) => {
    const id = activeNote?.id;
    if (!id) return;
    mutateNote(id, (note) => ({ ...note, title: snapshot.title, blocks: snapshot.blocks }));
    invalidateVerification(id);
  };
  const openWikiLink = (rawTarget: string, openInNewTab: boolean, displayText?: string) => {
    const raw = rawTarget.trim();
    if (!raw) return;
    const parsed = parseWikilinkTarget(raw);
    const identity = noteIdFromLinkTarget(parsed.name);
    const current = notesRef.current[activeTabId] ?? null;
    const target = parsed.name
      ? resolveWikilinkTarget(Object.values(notesRef.current), raw)
      : current
        ? { noteId: current.id, anchor: parsed.anchor }
        : null;
    if (!target) {
      const label = displayText?.trim() || (identity ? t("目标笔记") : parsed.name) || raw;
      const archivedMatch = Object.values(archived).find(
        (note) =>
          identity
            ? note.id === identity
            : (note.title.trim() || "未命名笔记") === parsed.name,
      );
      if (archivedMatch) toast(t("《{label}》当前在归档中，取消归档后可打开", { label }));
      else toast(t("没有找到笔记《{label}》", { label }));
      return;
    }
    const navigating = openInNewTab
      ? openNote(target.noteId, { newTab: true })
      : target.noteId !== currentTabViewRef.current.activeTabId
        ? openNote(target.noteId)
        : Promise.resolve(true);
    if (target.anchor) {
      void navigating.then((opened) => {
        if (opened) requestLinkReveal(target.noteId, { kind: "anchor", anchor: target.anchor });
      });
    }
  };

  const openBacklink = (item: Backlink, openInNewTab: boolean) => {
    const sourceId =
      item.sourceId && notesRef.current[item.sourceId]
        ? item.sourceId
        : Object.values(notesRef.current).find(
            (note) => (note.title.trim() || "未命名笔记") === item.source,
          )?.id;
    if (!sourceId) {
      const archivedMatch = Object.values(archived).find(
        (note) => (note.title.trim() || "未命名笔记") === item.source,
      );
      if (archivedMatch) toast(t("《{title}》当前在归档中，取消归档后可打开", { title: item.source }));
      else toast(t("没有找到来源笔记《{title}》", { title: item.source }));
      return;
    }
    const navigating = openInNewTab
      ? openNote(sourceId, { newTab: true })
      : sourceId !== currentTabViewRef.current.activeTabId
        ? openNote(sourceId)
        : Promise.resolve(true);
    if (item.target != null) {
      void navigating.then((opened) => {
        if (!opened || item.target == null) return;
        requestLinkReveal(sourceId, {
          kind: "occurrence",
          target: item.target,
          occurrence: item.occurrence ?? 0,
        });
      });
    }
  };

  const openNotificationItem = (item: NotificationItem, trigger?: HTMLElement | null) => {
    setNotifications((previous) => previous.map((entry) => (entry.id === item.id ? { ...entry, unread: false } : entry)));
    if (backendEnabledRef.current && backendReadyRef.current) {
      void enqueueRuntime(() => backendMarkNotificationRead(item.id))
        .then((snapshot) => applyRuntimeSnapshot(snapshot))
        .catch((error) => {
          console.error("Unable to mark notification as read", error);
        });
    }
    if (item.target.startsWith("patrol:")) {
      // Runtime patrol notifications open a secondary detail dialog above the
      // notification center; the center stays visible and keeps its state.
      patrolTriggerRef.current =
        trigger ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setPinnedPatrolNoticeId(item.id);
      setPatrolDetail({
        id: item.id,
        title: item.title,
        body: item.body,
        kind: item.kind,
        time: item.time,
        target: item.target,
        run: item.patrolRun ?? null,
      });
      setModal("notifications");
    } else if (item.target === "filter:review") {
      setModal(null);
      setReviewOnly(true);
      setReviewCategory(null);
      setLibraryVisible(true);
    } else if (item.target.startsWith("note:")) {
      const id = item.target.slice("note:".length);
      if (!notesRef.current[id]) {
        toast(t("找不到这篇笔记，可能已归档或被删除"));
        return;
      }
      setModal(null);
      openNote(id);
    } else if (item.target.startsWith("settings:")) {
      const target = item.target.slice("settings:".length);
      if (
        target === "inspect" ||
        target === "mcp" ||
        target === "data" ||
        target === "appearance" ||
        target === "graph" ||
        target === "update"
      ) {
        setSettingsTab(target as SettingsTab);
        setModal("settings");
      } else {
        toast(t("这个设置页面暂不可用"));
      }
    } else {
      toast(t("这条通知没有可打开的内容"));
    }
  };

  const closePatrolDetail = () => setPatrolDetail(null);

  const changeNotificationFilter = (next: "all" | "unread") => {
    setNotificationFilter(next);
    setPinnedPatrolNoticeId(null);
  };

  const applyPatrolFilter = () => {
    const plan = patrolFilterPlan(patrolDetail?.target);
    setPatrolDetail(null);
    setPinnedPatrolNoticeId(null);
    setModal(null);
    setReviewOnly(true);
    setReviewCategory(plan.category);
    setLibraryVisible(true);
    toast(plan.toast);
    window.requestAnimationFrame(() => {
      document.getElementById("workspaceFilterBtn")?.focus({ preventScroll: true });
    });
  };

  const storeMetadata = (id: string, value: DocumentMetadata) => {
    const all = { ...metadataRef.current, [id]: value };
    metadataRef.current = all;
    setMetadata(all);
  };
  const storeVerification = (id: string, value: VerificationRecord) => {
    const all = { ...verificationsRef.current, [id]: value };
    verificationsRef.current = all;
    setVerifications(all);
  };
  const metadataOf = (id: string, note: Note): DocumentMetadata =>
    metadataRef.current[id] ?? emptyMetadata(note.tag);
  const verificationOf = (id: string): VerificationRecord =>
    verificationsRef.current[id] ?? emptyVerification();

  const openActiveInfo = () => {
    if (!activeNote) return;
    setManageModal("info");
  };
  const openActiveTrustReview = () => {
    if (!activeNote) return;
    setManageModal("trustReview");
  };
  const requestMoveNote = (noteId?: string) => {
    const target = noteId ?? activeNote?.id;
    if (!target || !notesRef.current[target]) return;
    setMoveTargetId(target);
    setManageModal("move");
  };
  const commitMoveNote = (nextTitle: string) => {
    const target = moveTargetId ?? activeNote?.id;
    if (!target) return;
    if (backendEnabledRef.current) {
      if (!backendReadyRef.current) {
        toast(t("本地知识库尚未就绪，暂时无法重命名"));
        return;
      }
      const current = notesRef.current[target];
      if (!current) return;
      const oldTitle = current.title;
      const cleanTitle = nextTitle.trim() || UNTITLED_NOTE_TITLE;
      const job = (async () => {
        try {
          // Renaming needs the loaded body + revision; metadata-only notes are
          // read on demand before any optimistic title change is applied.
          await ensureNoteLoaded(target);
          mutateNote(target, (note) => ({ ...note, title: cleanTitle, updated: t("刚刚更新") }), true, false);
          setMoveTargetId(null);
          setManageModal(null);
          const expectedRevision = revisionsRef.current[target];
          if (!expectedRevision) throw new Error(t("缺少已载入的笔记 revision"));
          const saved = await backendRenameNote({ id: target, expectedRevision, title: cleanTitle });
          revisionsRef.current[target] = saved.revision;
          const latest = notesRef.current[target];
          if (latest) {
            const nextNotes = {
              ...notesRef.current,
              [target]: {
                ...latest,
                title: saved.title,
                updated: saved.updatedAt || t("刚刚更新"),
                path: saved.path || latest.path,
                aliases: saved.aliases ?? latest.aliases,
              },
            };
            notesRef.current = nextNotes;
            setNotes(nextNotes);
          }
          invalidateLinkGraph();
          toast(t("已重命名《{title}》并同步本地 Markdown 文件", { title: saved.title }));
        } catch (error) {
          console.error("Unable to rename note", error);
          const latest = notesRef.current[target];
          if (latest && latest.title === cleanTitle) {
            const restored = { ...notesRef.current, [target]: { ...latest, title: oldTitle } };
            notesRef.current = restored;
            setNotes(restored);
          }
          setMoveTargetId(null);
          setManageModal(null);
          toast(t("重命名失败：{error}", { error: errorMessage(error) }));
        }
      })();
      savePromisesRef.current.set(target, job.finally(() => undefined));
      void job.finally(() => savePromisesRef.current.delete(target));
      return;
    }
    mutateNote(target, (note) => ({ ...note, title: nextTitle, updated: t("刚刚更新") }), true, false);
    setMoveTargetId(null);
    setManageModal(null);
    toast(t("已在当前界面重命名《{title}》（未写入磁盘）", { title: nextTitle }));
  };

  type FolderChangeResult =
    | {
        ok: true;
        changed: boolean;
        beforeFolderId: string;
        beforeExplicitFolder: string;
        afterFolderId: string;
        afterLabel: string;
        title: string;
      }
    | { ok: false; error: string };

  /**
   * Change a note's explicit `folder` value with optimistic UI and full
   * rollback on failure. Native saves serialize behind any in-flight save for
   * the note, include pending body edits, and flush edits that arrive while
   * the metadata save is in flight (against the revision it returned).
   */
  const persistNoteFolderChange = async (
    noteId: string,
    rawNextFolder: string,
    expandFolderId: string | null,
  ): Promise<FolderChangeResult> => {
    if (backendEnabledRef.current) {
      try {
        // Folder drag/drop performs a metadata save; it still requires the
        // loaded body + revision so a metadata-only note can never bypass the
        // lazy-load guard or write an empty body.
        await ensureNoteLoaded(noteId);
      } catch (error) {
        return { ok: false, error: t("读取笔记失败：{error}", { error: errorMessage(error) }) };
      }
    }
    const noteBefore = notesRef.current[noteId];
    const metaBefore = metadataRef.current[noteId];
    if (!noteBefore || !metaBefore) {
      return { ok: false, error: t("这篇笔记不在当前书库中") };
    }
    const beforeFolderId = noteBefore.folder;
    const beforeExplicitFolder = (metaBefore.folder ?? "").trim();
    const nextFolder = rawNextFolder.trim();
    const title = noteBefore.title.trim() || t("未命名笔记");
    if (nextFolder === beforeExplicitFolder) {
      return {
        ok: true,
        changed: false,
        beforeFolderId,
        beforeExplicitFolder,
        afterFolderId: beforeFolderId,
        afterLabel: folderForId(beforeFolderId).label,
        title,
      };
    }
    const nextMeta: DocumentMetadata = { ...metaBefore, folder: nextFolder };
    const afterFolderId = folderIdForMetadata(nextMeta);
    const afterLabel = folderForId(afterFolderId).label;
    const previousExpandOpen = expandFolderId ? Boolean(folderOpen[expandFolderId]) : false;

    // Optimistic UI: move the row immediately; only the folder fields change,
    // so edits made concurrently are never overwritten by a rollback.
    metadataRef.current = { ...metadataRef.current, [noteId]: nextMeta };
    setMetadata(metadataRef.current);
    notesRef.current = {
      ...notesRef.current,
      [noteId]: { ...noteBefore, folder: afterFolderId },
    };
    setNotes(notesRef.current);
    if (expandFolderId) {
      setFolderOpen((previous) =>
        previous[expandFolderId] ? previous : { ...previous, [expandFolderId]: true },
      );
    }

    const rollbackFolder = () => {
      const latestNote = notesRef.current[noteId];
      const latestMeta = metadataRef.current[noteId];
      if (!latestNote || !latestMeta) return;
      const restoredMeta: DocumentMetadata = { ...latestMeta, folder: beforeExplicitFolder };
      const restoredFolderId = folderIdForMetadata(restoredMeta);
      metadataRef.current = { ...metadataRef.current, [noteId]: restoredMeta };
      setMetadata(metadataRef.current);
      if (latestNote.folder !== restoredFolderId) {
        notesRef.current = {
          ...notesRef.current,
          [noteId]: { ...latestNote, folder: restoredFolderId },
        };
        setNotes(notesRef.current);
      }
      if (expandFolderId) {
        setFolderOpen((previous) => ({ ...previous, [expandFolderId]: previousExpandOpen }));
      }
    };

    if (!backendEnabledRef.current) {
      // Demo / no backend: update memory only, using the existing demo save
      // timer so "reset to saved" follows the moved folder state.
      markDirty(noteId, false);
      return {
        ok: true,
        changed: true,
        beforeFolderId,
        beforeExplicitFolder,
        afterFolderId,
        afterLabel,
        title,
      };
    }
    if (!backendReadyRef.current) {
      rollbackFolder();
      return { ok: false, error: t("本地知识库尚未就绪") };
    }

    const previousJob = savePromisesRef.current.get(noteId);
    let job!: Promise<void>;
    job = (async () => {
      if (previousJob) {
        await previousJob;
        // The earlier save's cleanup may have removed its own map entry after
        // we replaced it; reclaim the slot so later saves wait for this move.
        savePromisesRef.current.set(noteId, job);
      }
      const expectedRevision = revisionsRef.current[noteId];
      if (!expectedRevision) throw new Error(t("缺少已载入的笔记 revision"));
      const latestNote = notesRef.current[noteId];
      const latestMeta = metadataRef.current[noteId];
      const latestVerification = verificationsRef.current[noteId] ?? emptyVerification();
      if (!latestNote || !latestMeta) throw new Error(t("这篇笔记不在当前书库中"));
      const bodyChanged = dirtyBodiesRef.current.has(noteId);
      const saved = await backendSaveNote({
        id: noteId,
        expectedRevision,
        title: latestNote.title.trim() || UNTITLED_NOTE_TITLE,
        markdown: bodyChanged ? blocksToMarkdown(latestNote.blocks) : undefined,
        metadata: backendMetadataFromUi(latestMeta),
        verification: backendVerificationFromUi(latestVerification),
      });
      revisionsRef.current[noteId] = saved.revision;
      savedRef.current = { ...savedRef.current, [noteId]: clone(latestNote) };
      savedMetadataRef.current = { ...savedMetadataRef.current, [noteId]: clone(latestMeta) };
      savedVerificationsRef.current = {
        ...savedVerificationsRef.current,
        [noteId]: clone(latestVerification),
      };
      const unchanged =
        notesRef.current[noteId] === latestNote &&
        metadataRef.current[noteId] === latestMeta &&
        (verificationsRef.current[noteId] ?? latestVerification) === latestVerification;
      if (unchanged) {
        clearDirtyIds([noteId]);
      } else {
        // Edits arrived while the move was being saved; flush them against the
        // revision this save returned instead of silently dropping them.
        window.setTimeout(() => void persistDirtyIds([noteId]).catch(() => undefined), 120);
      }
      // The move also persists body edits; retire removed secret ids only once
      // no other dirty note could still reference them.
      void prunePendingSecretsAfterSave();
      syncNoteLinkIdentity(noteId, saved);
      invalidateLinkGraph();
      if (saved.warnings?.length) toast(saved.warnings[0]);
    })();
    savePromisesRef.current.set(noteId, job);
    try {
      await job;
    } catch (error) {
      console.error("Unable to save folder change", error);
      rollbackFolder();
      return { ok: false, error: errorMessage(error) };
    } finally {
      if (savePromisesRef.current.get(noteId) === job) savePromisesRef.current.delete(noteId);
    }
    if (expandFolderId) {
      setFolderOpen((previous) =>
        previous[expandFolderId] ? previous : { ...previous, [expandFolderId]: true },
      );
    }
    // Refresh the listing so persisted empty folders and note counts stay in
    // step with `.vein/folders.toml` and the note assignments just written.
    await refreshFoldersFromBackend();
    return {
      ok: true,
      changed: true,
      beforeFolderId,
      beforeExplicitFolder,
      afterFolderId,
      afterLabel,
      title,
    };
  };

  const undoNoteFolderMove = (
    noteId: string,
    originalExplicitFolder: string,
    originalFolderId: string,
  ) => {
    if (folderMovesInFlightRef.current.has(noteId)) {
      toast(t("这篇笔记正在保存，请稍后再撤销"));
      return;
    }
    if (!notesRef.current[noteId]) {
      toast(t("这篇笔记已不在当前书库中，无法撤销"));
      return;
    }
    folderMovesInFlightRef.current.add(noteId);
    void (async () => {
      try {
        const result = await persistNoteFolderChange(
          noteId,
          originalExplicitFolder,
          originalFolderId,
        );
        if (!result.ok) {
          toast(t("撤销失败：{error}", { error: result.error }));
          return;
        }
        if (!result.changed) return;
        toast(t("已撤销：将《{title}》移回「{folder}」", { title: result.title, folder: folderDisplayName({ id: result.afterFolderId, label: result.afterLabel }) }));
      } finally {
        folderMovesInFlightRef.current.delete(noteId);
      }
    })();
  };

  /** Library drag/drop entry point: move a note into another folder row. */
  const moveNoteToFolder = (noteId: string, targetFolderId: string) => {
    if (folderMovesInFlightRef.current.has(noteId)) return;
    const note = notesRef.current[noteId];
    if (!note) return;
    // Dropping on the note's own folder is a no-op (no write, no toast).
    if (note.folder === targetFolderId) return;
    const targetLabel = folderForId(targetFolderId).label;
    folderMovesInFlightRef.current.add(noteId);
    void (async () => {
      try {
        const result = await persistNoteFolderChange(noteId, targetLabel, targetFolderId);
        if (!result.ok) {
          toast(t("移动失败：{error}", { error: result.error }));
          return;
        }
        if (!result.changed) return;
        const demoSuffix = backendEnabledRef.current ? "" : t("（当前界面演示，未写入磁盘）");
        toastWithAction(t("已将《{title}》移动到「{folder}」{suffix}", { title: result.title, folder: folderDisplayName({ id: result.afterFolderId, label: result.afterLabel }), suffix: demoSuffix }), {
          label: t("撤销"),
          onClick: () => {
            undoNoteFolderMove(noteId, result.beforeExplicitFolder, result.beforeFolderId);
          },
        });
      } finally {
        folderMovesInFlightRef.current.delete(noteId);
      }
    })();
  };

  const commitNoteInfo = (draft: DocumentMetadata) => {
    if (!activeNote) return;
    const id = activeNote.id;
    const previousMeta = metadataOf(id, activeNote);
    const nextMeta: DocumentMetadata = { ...draft, archiveReturnLabel: previousMeta.archiveReturnLabel };
    storeMetadata(id, nextMeta);
    const nextFolder = folderIdForMetadata(nextMeta);
    mutateNote(
      id,
      (note) => ({
        ...note,
        tag: draft.tags.join(" · ") || t("未分组"),
        folder: nextFolder,
        updated: t("刚刚更新"),
      }),
      true,
      false,
    );
    mergeFoldersFromState();
    setFolderOpen((previous) => ({ ...previous, [nextFolder]: true }));
    const previousVerification = verificationOf(id);
    storeVerification(id, {
      ...previousVerification,
      nextReview: draft.reviewAfter || previousVerification.nextReview,
    });
    setManageModal(null);
    if (draft.status === "archived" && previousMeta.status !== "archived") {
      archiveNote(id);
      return;
    }
    toast(
      backendEnabledRef.current
        ? t("已更新笔记信息并保存到本地 Markdown")
        : t("已保存笔记信息（当前界面元数据，未触碰正文或真实磁盘）"),
    );
  };

  const commitTrustReview = (input: { trusted: boolean }) => {
    if (!activeNote) return;
    const id = activeNote.id;
    const current = verificationOf(id);
    const now = formatLocalTimestamp();
    storeVerification(id, {
      ...current,
      trust: input.trusted ? "trusted" : "untrusted",
      reviewRequired: !input.trusted,
      reviewedBy: "human",
      reviewedAt: now,
      reviewBasis: "",
      bodyChanged: false,
      staleReason: input.trusted ? "" : t("已设为未信任。"),
    });
    const submittedMeta = metadataRef.current[id];
    const submittedVerification = verificationsRef.current[id];
    const submittedNote = notesRef.current[id];
    markDirty(id, false);
    setManageModal(null);
    if (backendEnabledRef.current) {
      if (backendReadyRef.current) {
        void (async () => {
          try {
            await persistDirtyIds([id]);
            const expectedRevision = revisionsRef.current[id];
            if (!expectedRevision) throw new Error(t("缺少已载入的笔记 revision"));
            const saved = await backendTrustReview({
              id,
              expectedRevision,
              trusted: input.trusted,
              basis: "",
            });
            revisionsRef.current[id] = saved.revision;
            const unchanged =
              notesRef.current[id] === submittedNote &&
              metadataRef.current[id] === submittedMeta &&
              verificationsRef.current[id] === submittedVerification;
            if (!unchanged) {
              toast(t("信任状态已保存；继续自动保存最新内容"));
              return;
            }
            const finalMeta = uiMetadataFromWire(saved.metadata);
            const finalVerification = uiVerificationFromWire(saved.verification);
            storeMetadata(id, finalMeta);
            storeVerification(id, finalVerification);
            savedMetadataRef.current = { ...savedMetadataRef.current, [id]: clone(finalMeta) };
            savedVerificationsRef.current = { ...savedVerificationsRef.current, [id]: clone(finalVerification) };
            const currentNote = notesRef.current[id];
            if (currentNote) {
              const nextNotes = {
                ...notesRef.current,
                [id]: { ...currentNote, reviewRequired: finalVerification.reviewRequired, updated: saved.updatedAt || t("刚刚更新") },
              };
              notesRef.current = nextNotes;
              setNotes(nextNotes);
              savedRef.current = { ...savedRef.current, [id]: clone(nextNotes[id]) };
            }
            clearDirtyIds([id]);
            toast(input.trusted ? t("已设为可信") : t("已设为未信任"));
          } catch (error) {
            console.error("Unable to persist trust state", error);
            const message = errorMessage(error);
            if (!dirtyIdsRef.current.has(id)) {
              void reloadNoteFromDisk(id, true);
              toast(t("信任状态未保存，已同步磁盘状态：{error}", { error: message }));
            } else {
              toast(t("信任状态未保存：{error}", { error: message }));
            }
          }
        })();
      } else {
        toast(t("本地知识库尚未就绪，信任状态未保存"));
      }
      return;
    }
    toast(input.trusted ? t("已设为可信（界面演示）") : t("已设为未信任（界面演示）"));
  };

  const deleteArchivedNotes = (ids: string[]) => {
    if (ids.length === 0) return;
    if (backendEnabledRef.current) {
      setConfirmRequest({
        title: ids.length === 1 ? t("删除这篇归档笔记？") : t("删除这 {count} 篇归档笔记？", { count: ids.length }),
        description: t("将永久删除，无法恢复。"),
        confirmLabel: ids.length === 1 ? t("直接删除") : t("删除 {count} 篇", { count: ids.length }),
        onConfirm: () => {
          setConfirmRequest(null);
          void (async () => {
            const removed: string[] = [];
            const failed: string[] = [];
            for (const id of ids) {
              try {
                const running = savePromisesRef.current.get(id);
                if (running) await running.catch(() => undefined);
                await ensureNoteLoaded(id);
                const expectedRevision = revisionsRef.current[id];
                if (!expectedRevision) throw new Error(t("缺少已载入的笔记 revision"));
                await backendDeleteNote({
                  id,
                  expectedRevision,
                  idempotencyKey: `desktop-delete-${id}-${expectedRevision}`,
                });
                forgetNotePresentation(id);
                forgetNoteStyleOverride(id);
                delete revisionsRef.current[id];
                removed.push(id);
              } catch (error) {
                console.error("Unable to delete archived note", id, error);
                failed.push(id);
              }
            }
            if (removed.length > 0) {
              const nextArchived = { ...archivedRef.current };
              const nextArchivedMetadata = { ...archivedMetadataRef.current };
              const nextArchivedVerifications = { ...archivedVerificationsRef.current };
              for (const id of removed) {
                delete nextArchived[id];
                delete nextArchivedMetadata[id];
                delete nextArchivedVerifications[id];
              }
              archivedRef.current = nextArchived;
              archivedMetadataRef.current = nextArchivedMetadata;
              archivedVerificationsRef.current = nextArchivedVerifications;
              setArchived(nextArchived);
              setArchivedMetadata(nextArchivedMetadata);
              setArchivedVerifications(nextArchivedVerifications);
              setNoteStyles((previous) => {
                const next = { ...previous };
                for (const id of removed) delete next[id];
                return next;
              });
            }
            if (failed.length > 0) {
              toast(t("已永久删除 {removed} 篇；{failed} 篇删除失败，已保留", { removed: removed.length, failed: failed.length }));
            } else {
              toast(t("已从本地 vault 永久删除 {count} 篇笔记", { count: removed.length }));
            }
          })();
        },
      });
      return;
    }
    setConfirmRequest({
      title: ids.length === 1 ? t("删除这篇归档笔记？") : t("删除这 {count} 篇归档笔记？", { count: ids.length }),
      description: t("将永久删除，无法恢复。"),
      confirmLabel: ids.length === 1 ? t("直接删除") : t("删除 {count} 篇", { count: ids.length }),
      onConfirm: () => {
        const nextArchived = { ...archivedRef.current };
        const nextArchivedMetadata = { ...archivedMetadataRef.current };
        const nextArchivedVerifications = { ...archivedVerificationsRef.current };
        for (const id of ids) {
          delete nextArchived[id];
          delete nextArchivedMetadata[id];
          delete nextArchivedVerifications[id];
          forgetNoteStyleOverride(id);
        }
        archivedRef.current = nextArchived;
        archivedMetadataRef.current = nextArchivedMetadata;
        archivedVerificationsRef.current = nextArchivedVerifications;
        setArchived(nextArchived);
        setArchivedMetadata(nextArchivedMetadata);
        setArchivedVerifications(nextArchivedVerifications);
        setNoteStyles((previous) => {
          const next = { ...previous };
          for (const id of ids) delete next[id];
          return next;
        });
        setConfirmRequest(null);
        toast(t("已从界面移除 {count} 篇归档笔记（未触碰磁盘文件）", { count: ids.length }));
      },
    });
  };

  const deleteFolderFromMemory = (folderId: string) => {
    void (async () => {
    const folder = folders.find((item) => item.id === folderId);
    if (!folder) return;
    // Every affected note is regrouped and saved, so make sure each metadata-
    // only note has its real body + revision loaded before touching it.
    if (backendEnabledRef.current) {
      const pendingLoadIds = Object.values(notesRef.current)
        .filter((note) => note.folder === folderId)
        .map((note) => note.id);
      try {
        await Promise.all(pendingLoadIds.map((id) => ensureNoteLoaded(id)));
      } catch (error) {
        toast(t("删除文件夹未完成：{error}", { error: errorMessage(error) }));
        return;
      }
    }
    const affected: string[] = [];
    let nextNotes = { ...notesRef.current };
    const nextMetadata = { ...metadataRef.current };
    for (const note of Object.values(notesRef.current)) {
      if (note.folder !== folderId) continue;
      affected.push(note.id);
      const currentMeta = metadataOf(note.id, note);
      const tags = currentMeta.tags.filter((tag, index) => !(index === 0 && (tag === folder.label || tag === folderLabel(folderId))));
      const remaining = tags.length ? tags : [];
      const hadExplicitFolder = (currentMeta.folder ?? "").trim() === folder.label;
      const nextMeta = {
        ...currentMeta,
        tags: remaining,
        folder: hadExplicitFolder ? "" : currentMeta.folder,
      };
      const nextFolder = folderIdForMetadata(nextMeta);
      const nextTag = remaining.join(" · ") || t("未分组");
      nextNotes = {
        ...nextNotes,
        [note.id]: { ...note, folder: nextFolder, tag: nextTag, updated: t("刚刚更新") },
      };
      nextMetadata[note.id] = nextMeta;
      markDirty(note.id, false);
    }
    notesRef.current = nextNotes;
    metadataRef.current = nextMetadata;
    setNotes(nextNotes);
    setMetadata(nextMetadata);
    // Drop the folder's own listing entry (custom folders, including demo
    // in-memory creations) before re-deriving the tree. Built-in entries stay:
    // the core always lists them, even when empty.
    backendFoldersRef.current = backendFoldersRef.current.filter(
      (entry) => entry.name !== folder.label || entry.builtIn,
    );
    mergeFoldersFromState();
    setFolderDeleteTargetId(null);
    setManageModal(null);
    const builtIn = isCoreStandardFolderLabel(folder.label);
    if (backendEnabledRef.current) {
      if (!backendReadyRef.current) {
        toast(t("本地知识库尚未就绪，文件夹变更未保存"));
        return;
      }
      void (async () => {
        try {
          // Persist the regrouped notes first: only once no active note relies
          // on the custom folder is its `.vein/folders.toml` entry removed.
          if (affected.length > 0) await persistDirtyIds(affected);
          if (!builtIn) {
            try {
              await backendDeleteFolder(folder.label);
            } catch (error) {
              // Custom folders created implicitly by notes are not persisted;
              // there is nothing to remove from folders.toml in that case.
              if (!isFolderNotPersistedError(error)) throw error;
            }
          }
          await refreshFoldersFromBackend();
          if (builtIn) {
            toast(
              affected.length > 0
                ? t("已重新归组「{folder}」中的 {count} 篇笔记；内置文件夹仍会保留", { folder: folderDisplayName(folder), count: affected.length })
                : t("「{folder}」是内置文件夹，仍会保留在书库中", { folder: folderDisplayName(folder) }),
            );
          } else if (affected.length > 0) {
            toast(t("已移除文件夹「{folder}」并重新归组 {count} 篇笔记", { folder: folderDisplayName(folder), count: affected.length }));
          } else {
            toast(t("已移除空文件夹「{folder}」", { folder: folderDisplayName(folder) }));
          }
        } catch (error) {
          console.error("Unable to persist folder deletion", error);
          toast(t("删除文件夹未完成：{error}", { error: errorMessage(error) }));
          // Show whatever the backend actually holds: an unsaved note or a
          // failed config write can leave the folder (and its notes) in place.
          await refreshFoldersFromBackend();
        }
      })();
      return;
    }
    if (affected.length) {
      setFolderOpen((previous) => ({ ...previous, drafts: true }));
      toast(t("已移除文件夹「{folder}」并重新归组 {count} 篇笔记；正文与路径未改（界面状态）", { folder: folderDisplayName(folder), count: affected.length }));
    } else {
      toast(t("已移除空文件夹「{folder}」（界面状态）", { folder: folderDisplayName(folder) }));
    }
    })();
  };

  const retryLoadError = () => {
    if (loadErrorBusy) return;
    if (backendEnabledRef.current) {
      setLoadErrorBusy(true);
      void bootstrapBackend().finally(() => setLoadErrorBusy(false));
      return;
    }
    setLoadErrorBusy(true);
    window.setTimeout(() => {
      setLoadErrorBusy(false);
      setDemoState("none");
      toast(t("已重新读取当前笔记（界面演示）"));
    }, 620);
  };

  function applyRuntimeSnapshot(snapshot: RuntimeSnapshot) {
    runtimeInfoRef.current = snapshot;
    setRuntimeInfo(snapshot);
    setNotifications(clone(snapshot.notifications));
  }

  useEffect(() => {
    if (!backendEnabledRef.current || backendStatus !== "ready") return;
    let cancelled = false;
    const refresh = () => {
      // Notification badges/patrol state only: never build the search index
      // (which reads all bodies) just to poll runtime status.
      void enqueueRuntime(() => backendRuntimeSnapshot(false))
        .then((snapshot) => {
          if (!cancelled) applyRuntimeSnapshot(snapshot);
        })
        .catch((error) => {
          if (!cancelled) console.error("Unable to poll runtime snapshot", error);
        });
    };
    const timer = window.setInterval(refresh, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [backendStatus]);

  useEffect(() => {
    if (backendStatus !== "loading") {
      setSlowLaunch(false);
      return;
    }
    // Reset on every loading attempt (including retry after an error) and
    // clear the pending timer as soon as loading finishes or fails.
    setSlowLaunch(false);
    const timer = window.setTimeout(() => setSlowLaunch(true), SLOW_LAUNCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [backendStatus]);

  useEffect(() => {
    if (!backendEnabledRef.current || backendStatus !== "ready") return;
    if (modal !== "settings" && modal !== "notifications") return;
    let cancelled = false;
    void enqueueRuntime(() => backendRuntimeSnapshot(modal === "settings"))
      .then((snapshot) => {
        if (!cancelled) applyRuntimeSnapshot(snapshot);
      })
      .catch((error) => {
        console.error("Unable to refresh runtime state", error);
      });
    return () => {
      cancelled = true;
    };
  }, [modal, backendStatus]);

  const markAllNotificationsRead = () => {
    setNotifications((previous) => previous.map((item) => ({ ...item, unread: false })));
    toast(t("已将全部通知标为已读"));
    if (backendEnabledRef.current && backendReadyRef.current) {
      void enqueueRuntime(() => backendMarkAllNotificationsRead())
        .then((snapshot) => applyRuntimeSnapshot(snapshot))
        .catch((error) => toast(t("标记已读失败：{error}", { error: errorMessage(error) })));
    }
  };

  const clearAllNotifications = () => {
    const previousNotifications = notifications;
    const previousFilter = notificationFilter;
    setNotifications([]);
    setNotificationFilter("all");
    if (backendEnabledRef.current && backendReadyRef.current) {
      void enqueueRuntime(() => backendClearAllNotifications())
        .then((snapshot) => {
          applyRuntimeSnapshot(snapshot);
          toast(t("已删除全部通知"));
        })
        .catch((error) => {
          setNotifications(previousNotifications);
          setNotificationFilter(previousFilter);
          toast(t("删除全部通知失败：{error}", { error: errorMessage(error) }));
        });
    } else {
      toast(t("已删除全部通知"));
    }
  };

  const updateRuntimeSettingsFromUi = async (
    update: (latest: RuntimeDesktopSettings) => RuntimeDesktopSettings,
  ): Promise<RuntimeSnapshot> => {
    const snapshot = await enqueueRuntime(async () => {
      const latest = runtimeInfoRef.current;
      if (!latest) throw new Error("runtime is not ready");
      return backendSaveRuntimeSettings(update(latest.settings));
    });
    applyRuntimeSnapshot(snapshot);
    return snapshot;
  };

  const getLatestRuntimeFromUi = async (): Promise<RuntimeSnapshot | null> => {
    if (!backendEnabledRef.current || !backendReadyRef.current) {
      await runtimeQueueRef.current;
      return runtimeInfoRef.current;
    }
    try {
      // Settings hydration asks for the full snapshot intentionally, so the
      // data/index page gets real counts; this is the on-demand index refresh.
      const snapshot = await enqueueRuntime(() => backendRuntimeSnapshot(true));
      applyRuntimeSnapshot(snapshot);
      return snapshot;
    } catch (error) {
      console.error("Unable to refresh runtime state", error);
      return runtimeInfoRef.current;
    }
  };

  const changeVaultLocationFromUi = async (target: string): Promise<void> => {
    if (!backendEnabledRef.current || !backendReadyRef.current) {
      throw new Error(t("当前不是已就绪的本地笔记库工作区"));
    }
    const saved = await prepareForInstall();
    if (!saved) {
      throw new Error(t("仍有未保存的修改，请先处理保存提示后再切换位置"));
    }
    await vaultChangeLocation(target);
  };

  const changeGraphPreferences = (next: GraphPreferences) => {
    const previous = graphPreferences;
    setGraphPreferences(next);
    if (!backendEnabledRef.current || !backendReadyRef.current || !runtimeInfoRef.current) return;
    const saveSeq = ++graphPreferenceSaveSeqRef.current;
    const normalizedMax = normalizeGraphMaxNodes(next.maxNodes);
    // Built against the latest snapshot only after earlier saves settle, so
    // this preference update never overwrites background/theme changes.
    void updateRuntimeSettingsFromUi((latest) => ({
      ...latest,
      ui: {
        ...latest.ui,
        // Layout is fixed free-chain; normalise the legacy persisted key.
        graph_layout: "circle",
        graph_mode: normalizeGraphMode(next.mode),
        graph_show_isolated: next.showIsolated,
        graph_show_broken: next.showBroken,
        graph_max_nodes: normalizedMax,
      },
    })).catch((error) => {
      console.error("Unable to persist graph preferences", error);
      if (saveSeq === graphPreferenceSaveSeqRef.current) {
        const latestUi = runtimeInfoRef.current?.settings.ui;
        if (latestUi) {
          setGraphPreferences({
            maxNodes: normalizeGraphMaxNodes(latestUi.graph_max_nodes ?? GRAPH_MAX_NODES_DEFAULT),
            showIsolated: latestUi.graph_show_isolated !== false,
            showBroken: latestUi.graph_show_broken !== false,
            mode: normalizeGraphMode(latestUi.graph_mode),
          });
        } else {
          setGraphPreferences(previous);
        }
      }
      toast(t("图谱视图设置未保存：{error}", { error: errorMessage(error) }));
    });
  };

  const changeGraphFullscreen = (next: boolean) => {
    setGraphFullscreen(next);
    if (!inDesktopShell()) return;
    void setWindowFullscreen(next).catch((error) => {
      console.error("Unable to toggle native fullscreen", error);
      setGraphFullscreen(!next);
      toast(t("全屏切换失败：{error}", { error: errorMessage(error) }));
    });
  };

  const persistThemePreference = (preference: ThemePreference, previous: ThemePreference) => {
    if (!backendEnabledRef.current || !backendReadyRef.current || !runtimeInfoRef.current) return;
    void updateRuntimeSettingsFromUi((latest) => ({
      ...latest,
      ui: { ...latest.ui, theme: preference },
    })).catch((error) => {
      console.error("Unable to persist theme preference in runtime settings", error);
      setThemePreference(previous);
      toast(
        t(
          previous === "system"
            ? "外观偏好未保存，已恢复为跟随系统：{error}"
            : previous === "dark"
              ? "外观偏好未保存，已恢复为暗色：{error}"
              : "外观偏好未保存，已恢复为亮色：{error}",
          { error: errorMessage(error) },
        ),
      );
    });
  };

  /** Settings → 外观 界面语言: applies immediately and persists in runtime settings. */
  const changeLanguage = (next: Locale) => {
    const currentRuntimeLanguage = runtimeInfoRef.current?.settings.ui.language;
    if (next === locale && (!currentRuntimeLanguage || currentRuntimeLanguage === next)) return;
    const previous = locale;
    setLocale(next);
    const successMessage =
      next === "en" ? t("界面语言已设为 English") : t("界面语言已设为中文");
    void setShellLanguage(next);
    if (!backendEnabledRef.current || !backendReadyRef.current || !runtimeInfoRef.current) {
      toast(successMessage);
      return;
    }
    const saveSeq = ++languageSaveSeqRef.current;
    void updateRuntimeSettingsFromUi((latest) => ({
      ...latest,
      ui: { ...latest.ui, language: next },
    }))
      .then(() => {
        if (saveSeq !== languageSaveSeqRef.current) return;
        toast(successMessage);
      })
      .catch((error) => {
        console.error("Unable to persist interface language", error);
        if (saveSeq !== languageSaveSeqRef.current) return;
        setLocale(previous);
        void setShellLanguage(previous);
        toast(
          t("界面语言未保存，已恢复：{error}", {
            error: errorMessage(error),
          }),
        );
      });
  };

  /** Settings → 外观 全局阅读样式: applies immediately and persists in runtime settings. */
  const changeGlobalNoteStyle = (patch: NoteStylePatch) => {
    const normalizedPatch = normalizeNoteStylePatch(patch);
    if (!hasNoteStylePatch(normalizedPatch)) return;
    const previous = globalNoteStyle;
    const next = resolveNoteStyle(previous, normalizedPatch);
    setGlobalNoteStyle(next);
    if (!backendEnabledRef.current || !backendReadyRef.current || !runtimeInfoRef.current) return;
    const saveSeq = ++noteStyleSaveSeqRef.current;
    void updateRuntimeSettingsFromUi((latest) => ({
      ...latest,
      ui: { ...latest.ui, note_style: noteStyleToBackend(next) },
    })).catch((error) => {
      console.error("Unable to persist global reading style", error);
      if (saveSeq === noteStyleSaveSeqRef.current) {
        setGlobalNoteStyle(previous);
        toast(t("全局阅读样式未保存，已恢复：{error}", { error: errorMessage(error) }));
      }
    });
  };

  /** 附加功能: only the fields explicitly changed for this note become local overrides. */
  const changeActiveNoteStyle = (patch: NoteStylePatch) => {
    const noteId = activeNote?.id;
    if (!noteId) return;
    const currentPatch = noteStyles[noteId] ?? {};
    const nextPatch = normalizeNoteStylePatch({ ...currentPatch, ...normalizeNoteStylePatch(patch) });
    if (hasNoteStylePatch(nextPatch)) {
      setNoteStyles((previous) => ({ ...previous, [noteId]: nextPatch }));
      storeNoteStyleOverride(noteId, nextPatch);
    } else {
      setNoteStyles((previous) => {
        const next = { ...previous };
        delete next[noteId];
        return next;
      });
      storeNoteStyleOverride(noteId, {});
    }
  };

  /** Clear one local field so it follows the global default again; other local fields stay. */
  const resetActiveNoteStyleField = (field: NoteStyleField) => {
    const noteId = activeNote?.id;
    if (!noteId) return;
    const currentPatch = noteStyles[noteId];
    if (!currentPatch || currentPatch[field] === undefined) return;
    const nextPatch = omitNoteStyleField(currentPatch, field);
    if (hasNoteStylePatch(nextPatch)) {
      setNoteStyles((previous) => ({ ...previous, [noteId]: nextPatch }));
      storeNoteStyleOverride(noteId, nextPatch);
    } else {
      setNoteStyles((previous) => {
        const next = { ...previous };
        delete next[noteId];
        return next;
      });
      storeNoteStyleOverride(noteId, {});
    }
  };

  const saveStdioFromUi = async (
    enabled: boolean,
    permissions: RuntimeSnapshot["stdioPermissions"],
  ): Promise<RuntimeSnapshot> => {
    const snapshot = await enqueueRuntime(() => backendSetStdio(enabled, permissions));
    applyRuntimeSnapshot(snapshot);
    return snapshot;
  };

  const runPatrolNowFromUi = async (): Promise<RuntimeSnapshot> => {
    const snapshot = await enqueueRuntime(() => backendRunPatrol());
    applyRuntimeSnapshot(snapshot);
    return snapshot;
  };

  const rebuildIndexFromUi = async (): Promise<RuntimeSnapshot> => {
    const snapshot = await enqueueRuntime(() => backendRebuildIndex());
    applyRuntimeSnapshot(snapshot);
    return snapshot;
  };

  const backendBrokenLinkIds = useMemo(
    () =>
      backendEnabledRef.current && linkGraphData
        ? brokenLinkNoteIdsFromGraph(linkGraphData, notes)
        : undefined,
    [linkGraphData, notes],
  );
  const viewReviewCounts = reviewCounts(notes, metadata, verifications, backendBrokenLinkIds);
  const allReviewMatchIds = matchingNoteIds(notes, metadata, verifications, null, backendBrokenLinkIds);
  const viewReviewCount = allReviewMatchIds.size;
  const reviewMatchIds = reviewCategory
    ? matchingNoteIds(notes, metadata, verifications, reviewCategory, backendBrokenLinkIds)
    : allReviewMatchIds;
  const activeMetadata = activeNote ? metadataOf(activeNote.id, activeNote) : null;
  const activeVerification = activeNote ? verificationOf(activeNote.id) : null;
  const graphActiveNoteId =
    lastEditorNoteId && notes[lastEditorNoteId] ? lastEditorNoteId : activeNoteId;
  const activeNoteStyleOverrides = activeNote ? noteStyles[activeNote.id] : undefined;
  const resolvedActiveNoteStyle = resolveNoteStyle(
    globalNoteStyle,
    activeNoteStyleOverrides,
  );
  const rightRailResizerLabel = utilityOpen ? t("调整附加功能宽度") : t("调整脉络宽度");
  const rightRailResizerTitle = utilityOpen
    ? t("拖拽调整附加功能宽度；继续向右拖可隐藏，双击恢复默认宽度（空间不足时取可用上限）")
    : t("拖拽调整脉络宽度；继续向右拖可隐藏，双击恢复默认宽度（空间不足时取可用上限）");
  const appStyle = {
    "--left-w": `${libraryWidth}px`,
    "--right-w": `${rightRailValue}px`,
  } as CSSProperties;
  if (backendStatus === "loading") return <LaunchScreen slow={slowLaunch} />;
  if (backendStatus === "error") {
    return (
      <div className="app" id="app" style={appStyle}>
        <LoadErrorPage busy={loadErrorBusy} onRetry={retryLoadError} message={backendError} />
      </div>
    );
  }
  return (
    <div
      className={`app${libraryVisible ? "" : " library-hidden"}${wouldHideLibrary ? " would-hide-library" : ""}${resizingLibrary ? " is-resizing-library" : ""}${wouldHideRightRail ? " would-hide-utility" : ""}${resizingRightRail ? " is-resizing-utility" : ""}${effectiveContextOpen ? "" : " context-hidden"}${graphFullscreen ? " graph-fullscreen" : ""}`}
      id="app"
      style={appStyle}
    >
      <TitleBar
        tabs={tabs}
        activeTabId={activeTabId}
        tabTitle={tabTitle}
        unreadCount={unreadCount}
        libraryVisible={libraryVisible}
        modal={modal === "settings" || modal === "notifications" ? modal : null}
        onToggleLibrary={() => setLibraryVisible((value) => !value)}
        onOpenSettings={() =>
          setModal((current) => {
            if (current === "settings") return null;
            return "settings";
          })
        }
        onOpenNotifications={() =>
          setModal((current) => (current === "notifications" ? null : "notifications"))
        }
        onSelectTab={selectTab}
        onCloseTab={closeTab}
        onNewTab={newBlankTab}
        onRequestClose={() => requestAppClose(false)}
        closedTabs={closedTabs}
        onReopenClosedTab={() => {
          const id = closedTabs[closedTabs.length - 1];
          if (!id || !notesRef.current[id]) return;
          setTabs((previous) => (previous.includes(id) ? previous : [...previous, id]));
          setClosedTabs((previous) => previous.slice(0, -1));
          selectTab(id);
        }}
        onNewNote={() => createNote("drafts")}
        onCloseTabs={(ids) => closeTabs(ids)}
        onReorderTabs={(nextTabs) => setTabs(nextTabs)}
        appVersion={effectiveVersion}
        onCheckUpdates={updater.openCheck}
        onOpenAbout={updater.openAbout}
      />

      <div className="workspace">
        <Library
          notes={notes}
          folders={folders}
          activeNoteId={activeNoteId}
          folderOpen={folderOpen}
          reviewOnly={reviewOnly}
          reviewMatchIds={reviewMatchIds}
          largeLibrary={demoState === "many"}
          activeView={activeView}
          aiOpen={aiOpen}
          onToggleFolder={(folderId) =>
            setFolderOpen((previous) => ({ ...previous, [folderId]: !previous[folderId] }))
          }
          onOpenNote={openNote}
          onOpenGraph={openGraph}
          onCreateNewNote={() => createNote("drafts", true)}
          onOpenSearch={() => setModal("search")}
          onOpenArchive={() => setModal("archive")}
          onToggleFilter={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setFilterPosition({
              left: Math.max(8, Math.round(rect.right - 216)),
              top: Math.round(rect.bottom + 6),
            });
            setFilterOpen((open) => !open);
            setAiOpen(false);
          }}
          filterOpen={filterOpen}
          onToggleAi={() => {
            setAiOpen((open) => !open);
            setFilterOpen(false);
          }}
          onNewNote={createNote}
          onArchiveNote={archiveNote}
          onRequestMove={(noteId) => requestMoveNote(noteId)}
          onMoveNoteToFolder={moveNoteToFolder}
          onOpenNewFolder={() => {
            setFilterOpen(false);
            setAiOpen(false);
            setFolderCreateOpen(true);
          }}
          newFolderOpen={folderCreateOpen}
          onRequestDeleteFolder={(folderId) => {
            setFolderDeleteTargetId(folderId);
            setManageModal("folderDelete");
          }}
          onToast={toast}
        />

        {demoState === "load-error" && activeNote ? (
          <LoadErrorPage busy={loadErrorBusy} onRetry={retryLoadError} />
        ) : activeView === "graph" ? (
          <GraphView
            notes={notes}
            archivedNotes={archived}
            linkGraph={backendEnabledRef.current ? linkGraphData : null}
            activeNoteId={graphActiveNoteId}
            onOpenNote={openNote}
            preferences={graphPreferences}
            onPreferencesChange={changeGraphPreferences}
            fullscreen={graphFullscreen}
            onFullscreenChange={changeGraphFullscreen}
          />
        ) : activeNote && noteContentLoaded(activeNote) ? (
          <PaperEditor
            key={`${activeNote.id}-${editorEpoch}`}
            note={editorNote ?? activeNote}
            allNotes={notes}
            mode={mode}
            dirty={dirtyIds.has(activeNote.id)}
            persistedToDisk={backendEnabledRef.current}
            contextOpen={contextOpen}
            utilityOpen={utilityOpen}
            contextDisabled={narrowContext}
            contextTab={contextTab}
            activeHeading={activeHeading}
            onModeChange={setMode}
            onToggleContext={toggleContextRail}
            onToggleUtility={toggleUtilityRail}
            noteStyle={resolvedActiveNoteStyle}
            noteStyleOverrides={activeNoteStyleOverrides}
            onNoteStyleChange={changeActiveNoteStyle}
            onNoteStyleReset={resetActiveNoteStyleField}
            onContextTabChange={setContextTab}
            onActiveHeadingChange={setActiveHeading}
            onOpenWikilink={openWikiLink}
            onOpenBacklink={openBacklink}
            revealLink={linkReveal}
            onRevealLinkHandled={handleRevealLinkHandled}
            onToast={toast}
            onReloadFromDisk={requestReloadFromDisk}
            onUpdateTitle={changeTitle}
            onUpdateInlineHtml={changeInlineHtml}
            onSecretUnreferenced={noteSecretUnreferenced}
            onUpdateHeadingText={changeHeadingText}
            onUpdateTaskHtml={changeTaskHtml}
            onToggleTask={toggleTask}
            onUpdateCode={changeCode}
            onUpdateTableCell={changeTableCell}
            onReplaceBlocks={replaceActiveBlocks}
            onApplySnapshot={applyEditorSnapshot}
            onSaveNow={saveNow}
            onResetNote={requestReset}
            onArchiveNote={() => archiveNote(activeNote.id)}
            onRequestConfirm={setConfirmRequest}
            onOpenNoteInfo={openActiveInfo}
            onOpenTrustReview={openActiveTrustReview}
            onOpenMove={() => requestMoveNote()}
            onAdoptNote={() => toast(t("这篇示例笔记已处于纳管状态；真实 vault 的纳管尚未接入"))}
            onTakeOverLease={() => {
              if (!backendEnabledRef.current) {
                toast(t("当前笔记没有 AI 任务租约"));
                return;
              }
              void backendTakeOverLease(activeNote.id)
                .then((message) => toast(message))
                .catch((error) => toast(t("接管 AI 租约失败：{error}", { error: errorMessage(error) })));
            }}
          />
        ) : activeNote ? (
          // Never mount the editor (and therefore never autosave an empty
          // body) for a metadata-only note; the recovery effect loads it.
          <main className="paper" id="paper" aria-busy="true" />
        ) : (
          <EmptyWorkspace
            onCreate={() => createNote("drafts")}
            hasActiveNotes={Object.keys(notes).length > 0}
          />
        )}

        <div
          className="library-resizer"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("调整书库宽度")}
          aria-valuemin={180}
          aria-valuemax={340}
          aria-valuenow={libraryWidth}
          title={t("拖拽调整左栏宽度；继续向左拖可隐藏左栏，双击恢复默认宽度（空间不足时取可用上限）")}
          onPointerDown={startLibraryResize}
          onKeyDown={handleLibraryResizeKey}
          onDoubleClick={() => {
            setLibraryVisible(true);
            setLibraryWidth(LIBRARY_WIDTH.default);
          }}
        />
        <div
          className="utility-resizer"
          id="utilityResizer"
          role="separator"
          tabIndex={effectiveContextOpen ? 0 : -1}
          aria-orientation="vertical"
          aria-label={rightRailResizerLabel}
          aria-controls={utilityOpen ? "utilityPane" : "contextCard"}
          aria-valuemin={RIGHT_RAIL_WIDTH.min}
          aria-valuemax={RIGHT_RAIL_WIDTH.max}
          aria-valuenow={rightRailValue}
          aria-valuetext={t("{size} 像素", { size: rightRailValue })}
          title={rightRailResizerTitle}
          hidden={!effectiveContextOpen}
          onPointerDown={startRightRailResize}
          onKeyDown={handleRightRailResizeKey}
          onDoubleClick={() => {
            setRightRailLiveWidth(null);
            setRightRailWidth(clampRightRailWidthForLayout(RIGHT_RAIL_WIDTH.default));
          }}
        />
        {libraryResizeHint || rightRailResizeHint
          ? createPortal(
              <div
                className="sidebar-resize-hint"
                id="sidebarResizeHint"
                role="status"
                aria-live="polite"
                style={{
                  left: `${(rightRailResizeHint ?? libraryResizeHint)!.left}px`,
                  top: `${(rightRailResizeHint ?? libraryResizeHint)!.top}px`,
                }}
              >
                {rightRailResizeHint?.text ?? t("松开以隐藏左栏")}
              </div>,
              document.body,
            )
          : null}
      </div>

      <FilterPopover
        open={filterOpen}
        reviewOnly={reviewOnly}
        reviewCategory={reviewCategory}
        reviewCounts={viewReviewCounts}
        position={filterPosition}
        reviewCount={viewReviewCount}
        onChange={(value, category = null) => {
          setReviewOnly(value);
          setReviewCategory(value ? category ?? null : null);
          setFilterOpen(false);
        }}
      />
      <AiAccessModal open={aiOpen} onClose={() => setAiOpen(false)} />

      {modal === "notifications" ? (
        <NotificationsModal
          items={notifications}
          filter={notificationFilter}
          onFilterChange={changeNotificationFilter}
          onReadAll={markAllNotificationsRead}
          onDeleteAll={clearAllNotifications}
          onOpenItem={openNotificationItem}
          onClose={() => setModal(null)}
          pinnedNoticeId={pinnedPatrolNoticeId}
        />
      ) : null}

      {patrolDetail ? (
        <PatrolDetailDialog
          notice={patrolDetail}
          run={
            patrolDetail.run ??
            // Demo notifications do not carry their own run snapshot. In the
            // native app every new notification embeds the run that produced it;
            // a persisted pre-snapshot notification has no run, and borrowing the
            // latest recentPatrol would mix its old title/body with a newer
            // run's time, counts and findings.
            (!backendEnabledRef.current ? DEMO_PATROL_RUN : null)
          }
          returnFocusTo={patrolTriggerRef.current}
          onClose={closePatrolDetail}
          onFilter={applyPatrolFilter}
        />
      ) : null}

      {modal === "settings" ? (
        <SettingsModal
          tab={settingsTab}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          globalNoteStyle={globalNoteStyle}
          onGlobalNoteStyleChange={changeGlobalNoteStyle}
          language={locale}
          onLanguageChange={changeLanguage}
          onTabChange={setSettingsTab}
          onThemePreference={(preference) => {
            const previousTheme = themePreference;
            setThemePreference(preference);
            persistThemePreference(preference, previousTheme);
            toast(
              preference === "system"
                ? t(resolvedTheme === "dark" ? "外观已设为跟随系统，当前为墨台（暗色）" : "外观已设为跟随系统，当前为纸白（亮色）")
                : t(preference === "dark" ? "外观已设为暗色 · 墨台" : "外观已设为亮色 · 纸白"),
            );
          }}
          onClose={() => setModal(null)}
          onToast={sessionSavedToast}
          onAddNotification={(item) => setNotifications((previous) => [item, ...previous])}
          runtime={runtimeInfo}
          onUpdateRuntimeSettings={updateRuntimeSettingsFromUi}
          onGetLatestRuntime={getLatestRuntimeFromUi}
          onSaveStdio={saveStdioFromUi}
          onRunPatrolNow={runPatrolNowFromUi}
          onRebuildIndex={rebuildIndexFromUi}
          graphPreferences={graphPreferences}
          onGraphPreferencesChange={changeGraphPreferences}
          trayAvailable={trayAvailable}
          appVersion={effectiveVersion}
          autoUpdate={updater.autoUpdate}
          onToggleAutoUpdate={updater.toggleAutoUpdate}
          onChangeVaultLocation={changeVaultLocationFromUi}
        />
      ) : null}

      <UpdateDialog controller={updater} />
      <AboutDialog open={updater.aboutOpen} version={effectiveVersion} onClose={updater.closeAbout} />

      {modal === "search" ? (
        <SearchOverlay
          notes={notes}
          searchBackend={
            backendEnabledRef.current && backendStatus === "ready"
              ? searchEntriesFromBackend
              : undefined
          }
          onSearchError={(error) => {
            console.error("Unable to search notes on demand", error);
            toast(t("搜索失败：{error}", { error: errorMessage(error) }));
          }}
          onClose={() => setModal(null)}
          onOpen={(id) => {
            void openNote(id);
          }}
        />
      ) : null}

      {modal === "archive" ? (
        <ArchiveModal
          notes={Object.values(archived)}
          metadata={archivedMetadata}
          folders={folders}
          onClose={() => setModal(null)}
          onUnarchive={unarchiveNote}
          onDelete={deleteArchivedNotes}
        />
      ) : null}

      {manageModal === "info" && activeNote && activeMetadata ? (
        <NoteInfoModal
          key={`info-${activeNote.id}`}
          currentNoteId={activeNote.id}
          noteTitle={activeNote.title}
          metadata={activeMetadata}
          noteChoices={Object.values(notes).map((note) => ({ id: note.id, title: note.title.trim() || t("未命名笔记") }))}
          onClose={() => setManageModal(null)}
          onSubmit={commitNoteInfo}
        />
      ) : null}

      {manageModal === "trustReview" && activeNote && activeVerification ? (
        <TrustReviewModal
          key={`trust-${activeNote.id}`}
          verification={activeVerification}
          onClose={() => setManageModal(null)}
          onSubmit={commitTrustReview}
        />
      ) : null}

      {manageModal === "move" && (() => {
        const targetId = moveTargetId ?? activeNote?.id;
        const target = targetId ? notes[targetId] : null;
        if (!target) return null;
        return (
          <MoveModal
            key={`move-${target.id}`}
            currentTitle={target.title}
            onClose={() => {
              setManageModal(null);
              setMoveTargetId(null);
            }}
            onSubmit={commitMoveNote}
            onToast={toast}
          />
        );
      })()}

      {manageModal === "folderDelete" && (() => {
        const folder = folders.find((item) => item.id === folderDeleteTargetId);
        if (!folder) return null;
        const noteCount = Object.values(notes).filter((note) => note.folder === folder.id).length;
        return (
          <FolderDeleteModal
            key={`folder-${folder.id}`}
            folderId={folder.id}
            folderLabel={folder.label}
            noteCount={noteCount}
            onClose={() => {
              setManageModal(null);
              setFolderDeleteTargetId(null);
            }}
            onConfirm={() => deleteFolderFromMemory(folder.id)}
          />
        );
      })()}

      {folderCreateOpen ? (
        <FolderCreateModal
          existingLabels={knownFolderNames(folders)}
          onClose={() => setFolderCreateOpen(false)}
          onCreate={createFolderFromUi}
        />
      ) : null}

      {confirmRequest ? (
        <ConfirmDialog request={confirmRequest} onCancel={() => setConfirmRequest(null)} />
      ) : null}

      <Toast message={toastState?.message ?? ""} action={toastState?.action ?? null} />
    </div>
  );
}
