import { Icon } from "./Icon";
import type { Folder, Note } from "../data/workspace";
import { folderDisplayName } from "../lib/folders";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  POPUP_CLOSED,
  placePopup,
  rectAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "./usePopupPlacement";
import { t } from "../i18n";

// DSH MarqueeText constants from the design prototype: ignore overflow that
// hides almost nothing, travel at a readable 30px/s, then hold at the far edge.
const NOTE_MARQUEE_MIN_REVEAL = 8;
const NOTE_MARQUEE_PX_PER_MS = 0.03;

// Drag-to-refolder constants (design confirmation: library-drag-note-dragging).
const DRAG_MOUSE_THRESHOLD_PX = 6;
const DRAG_TOUCH_HOLD_MS = 400;
const DRAG_TOUCH_TOLERANCE_PX = 8;
const DRAG_EDGE_PX = 48;
const DRAG_MAX_SCROLL_PX = 14;
const DRAG_CLICK_GUARD_MS = 600;

interface NoteDragState {
  noteId: string;
  title: string;
  sourceFolderId: string;
  pointerId: number;
  targetFolderId: string | null;
}

interface LibraryProps {
  notes: Record<string, Note>;
  folders: Folder[];
  activeNoteId: string | null;
  folderOpen: Record<string, boolean>;
  reviewOnly: boolean;
  reviewMatchIds?: Set<string>;
  activeView: "editor" | "graph";
  aiOpen: boolean;
  onToggleFolder: (folderId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenGraph: () => void;
  onCreateNewNote: () => void;
  onOpenSearch: () => void;
  onOpenArchive: () => void;
  onToggleFilter: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  filterOpen: boolean;
  onToggleAi: () => void;
  onNewNote: (folderId: string) => void;
  onArchiveNote: (noteId: string) => void;
  onRequestMove?: (noteId: string) => void;
  onRequestDeleteFolder?: (folderId: string) => void;
  /** Drop handler: persists `metadata.folder` for the dragged note. */
  onMoveNoteToFolder?: (noteId: string, targetFolderId: string) => void;
  onOpenNewFolder?: () => void;
  newFolderOpen?: boolean;
  onToast?: (message: string) => void;
  largeLibrary?: boolean;
}

export function Library({
  notes,
  folders,
  activeNoteId,
  folderOpen,
  reviewOnly,
  reviewMatchIds,
  activeView,
  aiOpen,
  onToggleFolder,
  onOpenNote,
  onOpenGraph,
  onCreateNewNote,
  onOpenSearch,
  onOpenArchive,
  onToggleFilter,
  filterOpen,
  onToggleAi,
  onNewNote,
  onArchiveNote,
  onRequestMove,
  onRequestDeleteFolder,
  onMoveNoteToFolder,
  onOpenNewFolder,
  newFolderOpen,
  onToast,
  largeLibrary = false,
}: LibraryProps) {
  const [noteMenu, setNoteMenu] = useState<{ noteId: string; position: PopupPosition } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ folderId: string; position: PopupPosition } | null>(null);
  const noteMenuPlacement = usePopupPlacement<HTMLElement>(noteMenu?.position ?? POPUP_CLOSED);
  const folderMenuPlacement = usePopupPlacement<HTMLElement>(folderMenu?.position ?? POPUP_CLOSED);
  const [drag, setDrag] = useState<NoteDragState | null>(null);
  const dragStateRef = useRef<NoteDragState | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  const suppressNoteClickRef = useRef<{ noteId: string; until: number } | null>(null);
  const dragCallbacksRef = useRef({ onMoveNoteToFolder });
  dragCallbacksRef.current.onMoveNoteToFolder = onMoveNoteToFolder;
  const [folderVisibleCounts, setFolderVisibleCounts] = useState<Record<string, number>>({});
  const [loadedBatches, setLoadedBatches] = useState(1);
  const [batchLoading, setBatchLoading] = useState(false);
  const [pagingLiveText, setPagingLiveText] = useState("");
  const batchTimerRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const noteRowRefs = useRef(new Map<string, HTMLDivElement>());
  const marqueeFramesRef = useRef(new Map<string, number>());
  const restNoteMarquee = (row: HTMLElement | null) => {
    if (!row) return;
    const noteId = row.dataset.note ?? "";
    const pending = marqueeFramesRef.current.get(noteId);
    if (pending !== undefined) {
      window.cancelAnimationFrame(pending);
      marqueeFramesRef.current.delete(noteId);
    }
    const title = row.querySelector<HTMLElement>(".note-title");
    if (!title) return;
    delete title.dataset.marquee;
    title.style.removeProperty("--note-marquee-range");
    title.style.removeProperty("--note-marquee-duration");
  };
  const applyNoteMarquee = (row: HTMLElement | null, force: boolean): void => {
    if (!row?.isConnected || !isNoteMarqueeActive(row, force)) return;
    const title = row.querySelector<HTMLElement>(".note-title");
    if (!title || title.dataset.marquee !== undefined) return;
    const range = title.scrollWidth - title.clientWidth;
    if (range <= NOTE_MARQUEE_MIN_REVEAL) return;
    title.style.setProperty("--note-marquee-range", `${range}px`);
    title.style.setProperty("--note-marquee-duration", `${Math.round(range / NOTE_MARQUEE_PX_PER_MS)}ms`);
    title.dataset.marquee = "";
  };
  const startNoteMarquee = (row: HTMLElement | null, { force = false } = {}) => {
    if (!row?.isConnected) return;
    const noteId = row.dataset.note ?? "";
    const title = row.querySelector<HTMLElement>(".note-title");
    if (!title || title.dataset.marquee !== undefined || marqueeFramesRef.current.has(noteId)) return;
    // Measure after hover swaps in the action strip; measuring at rest would
    // under-report the overflow. Cancelling a pending frame reuses rest/reset.
    const frame = window.requestAnimationFrame(() => {
      marqueeFramesRef.current.delete(noteId);
      applyNoteMarquee(row, force);
    });
    marqueeFramesRef.current.set(noteId, frame);
  };
  function isNoteMarqueeActive(row: HTMLElement, force = false): boolean {
    return (
      force ||
      row.classList.contains("has-open-menu") ||
      row.matches(":hover") ||
      row.matches(":focus-visible") ||
      row.matches(":has(.note-quick-btn:focus-visible)")
    );
  }
  useEffect(
    () => () => {
      if (batchTimerRef.current !== null) window.clearTimeout(batchTimerRef.current);
      for (const frame of marqueeFramesRef.current.values()) window.cancelAnimationFrame(frame);
      marqueeFramesRef.current.clear();
      gestureCleanupRef.current?.();
      gestureCleanupRef.current = null;
      ghostRef.current?.remove();
      ghostRef.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!largeLibrary) return;
    setFolderVisibleCounts({});
    setLoadedBatches(1);
    setBatchLoading(false);
    setPagingLiveText("");
  }, [largeLibrary]);
  useEffect(() => {
    if (!noteMenu && !folderMenu) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("#noteRowMenu, #folderActionMenu, .note-quick-more, .folder-action-btn")) return;
      setNoteMenu(null);
      setFolderMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setNoteMenu(null);
        setFolderMenu(null);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [noteMenu, folderMenu]);
  useEffect(() => {
    const noteId = noteMenu?.noteId;
    if (!noteId) return;
    const row = noteRowRefs.current.get(noteId) ?? null;
    // Effects run after the open-menu row class/actions are committed, so this
    // frame already has its final layout and can settle synchronously.
    applyNoteMarquee(row, true);
    return () => restNoteMarquee(row);
    // Only menu ownership changes should start/rest this row's title.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteMenu?.noteId]);
  const menuPosition = (trigger: HTMLElement, width = 188, height = 190): PopupPosition => {
    return placePopup(rectAnchor(trigger.getBoundingClientRect()), width, height, { align: "end" });
  };
  const copyNoteName = async (note: Note) => {
    const title = (note.title.trim() || t("未命名笔记"));
    try {
      await navigator.clipboard.writeText(title);
      onToast?.(t("已复制笔记名称《{title}》", { title }));
    } catch {
      onToast?.(t("复制失败，请检查系统剪贴板权限"));
    }
  };
  const visibleNotes = Object.values(notes).filter(
    (note) => !reviewOnly || (reviewMatchIds ? reviewMatchIds.has(note.id) : note.reviewRequired),
  );
  const noteTitleSignature = visibleNotes.map((note) => `${note.id}\u0000${note.title}`).join("\u0001");
  useEffect(() => {
    for (const row of noteRowRefs.current.values()) restNoteMarquee(row);
    // Titles changing must stop any travel so the new text starts from its edge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteTitleSignature]);
  const highestBatch = folders.reduce((highest, folder) => Math.max(highest, folder.batch ?? 0), 0);
  const allBatchesLoaded = !largeLibrary || loadedBatches > highestBatch;
  const loadNextBatch = () => {
    if (!largeLibrary || reviewOnly || batchLoading || allBatchesLoaded) return;
    setBatchLoading(true);
    setPagingLiveText("");
    batchTimerRef.current = window.setTimeout(() => {
      batchTimerRef.current = null;
      const next = loadedBatches + 1;
      setLoadedBatches(next);
      setBatchLoading(false);
      setPagingLiveText(next > highestBatch ? t("已加载全部可用笔记。") : t("已加载更多笔记。"));
    }, 380);
  };
  const revealedFolders = folders.filter((folder) => !largeLibrary || (folder.batch ?? 0) < loadedBatches);
  const expandFolder = (folderId: string, total: number, currentCount: number) => {
    const next = Math.min(total, currentCount + 5);
    setFolderVisibleCounts((previous) => ({ ...previous, [folderId]: next }));
    window.requestAnimationFrame(() => {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(`#folder-${CSS.escape(folderId)} > .note-row`),
      ).filter((row) => !row.hidden);
      rows[Math.min(currentCount, rows.length - 1)]?.focus({ preventScroll: true });
    });
  };

  const suppressNoteClick = (noteId: string) => {
    suppressNoteClickRef.current = { noteId, until: Date.now() + DRAG_CLICK_GUARD_MS };
    window.setTimeout(() => {
      const current = suppressNoteClickRef.current;
      if (current && current.noteId === noteId && Date.now() >= current.until) {
        suppressNoteClickRef.current = null;
      }
    }, DRAG_CLICK_GUARD_MS + 50);
  };

  /**
   * Pointer-driven drag: mouse starts after a small movement threshold, touch
   * after a ~400ms hold (movement/pointer-up cancels the hold). Pointer capture
   * keeps receiving moves outside the window while `elementFromPoint` decides
   * whether the pointer is over another folder row.
   */
  const beginNoteDrag = (event: ReactPointerEvent<HTMLDivElement>, note: Note) => {
    if (reviewOnly || !dragCallbacksRef.current.onMoveNoteToFolder) return;
    if (!event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, a, input, textarea, select, [role='menu']")
    ) {
      return;
    }
    if (gestureCleanupRef.current) return;

    const row = event.currentTarget;
    const pointerId = event.pointerId;
    const pointerType = event.pointerType || "mouse";
    const startX = event.clientX;
    const startY = event.clientY;
    let lastX = startX;
    let lastY = startY;
    let phase: "pending" | "active" | "done" = "pending";
    let targetFolderId: string | null = null;
    let touchTimer: number | null = null;
    let autoScrollFrame = 0;
    let captured = false;
    const title = note.title.trim() || t("未命名笔记");
    const sourceFolderId = note.folder;

    function updateGhost(x: number, y: number) {
      const ghost = ghostRef.current;
      if (!ghost) return;
      const maxLeft = Math.max(8, window.innerWidth - 252);
      ghost.style.left = `${Math.round(Math.min(x + 12, maxLeft))}px`;
      ghost.style.top = `${Math.round(Math.max(8, y - 38))}px`;
    }

    function resolveTarget(x: number, y: number): string | null {
      const hit = document.elementFromPoint(x, y);
      const folderRow = hit instanceof Element ? hit.closest<HTMLElement>(".folder-row") : null;
      const group = folderRow?.closest<HTMLElement>(".tree-group");
      const folderId = group?.dataset.folder ?? null;
      if (!group || !folderId || !mainRef.current?.contains(group)) return null;
      if (folderId === sourceFolderId) return null;
      return folderId;
    }

    function applyTarget(next: string | null) {
      if (next === targetFolderId) return;
      targetFolderId = next;
      const current = dragStateRef.current;
      if (!current) return;
      const updated = { ...current, targetFolderId: next };
      dragStateRef.current = updated;
      setDrag(updated);
    }

    function updateTargetAt(x: number, y: number) {
      applyTarget(resolveTarget(x, y));
    }

    function autoScrollTick() {
      autoScrollFrame = 0;
      if (phase !== "active") return;
      const scroller = mainRef.current;
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        let delta = 0;
        if (lastY < rect.top + DRAG_EDGE_PX) {
          const intensity = Math.min(1, (rect.top + DRAG_EDGE_PX - lastY) / DRAG_EDGE_PX);
          delta = -Math.ceil(intensity * DRAG_MAX_SCROLL_PX);
        } else if (lastY > rect.bottom - DRAG_EDGE_PX) {
          const intensity = Math.min(1, (lastY - (rect.bottom - DRAG_EDGE_PX)) / DRAG_EDGE_PX);
          delta = Math.ceil(intensity * DRAG_MAX_SCROLL_PX);
        }
        if (delta !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop = before + delta;
          if (scroller.scrollTop !== before) {
            updateGhost(lastX, lastY);
            updateTargetAt(lastX, lastY);
          }
        }
      }
      autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
    }

    function createGhost() {
      ghostRef.current?.remove();
      const ghost = document.createElement("div");
      ghost.className = "note-drag-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.dataset.noteDragGhost = note.id;
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "icon");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("focusable", "false");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "/icons.svg#ic-tabler-file-outline");
      icon.appendChild(use);
      const label = document.createElement("span");
      label.className = "note-drag-ghost-title";
      label.textContent = title;
      ghost.append(icon, label);
      document.body.appendChild(ghost);
      ghostRef.current = ghost;
      updateGhost(lastX, lastY);
    }

    function activate() {
      if (phase !== "pending") return;
      phase = "active";
      if (touchTimer !== null) {
        window.clearTimeout(touchTimer);
        touchTimer = null;
      }
      createGhost();
      const initial: NoteDragState = {
        noteId: note.id,
        title,
        sourceFolderId,
        pointerId,
        targetFolderId: null,
      };
      dragStateRef.current = initial;
      targetFolderId = null;
      setDrag(initial);
      try {
        row.setPointerCapture(pointerId);
        captured = true;
      } catch {
        // Synthetic pointer events may not support capture; window listeners still track the drag.
        captured = false;
      }
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Selection clearing is best-effort.
      }
      updateGhost(lastX, lastY);
      updateTargetAt(lastX, lastY);
      autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
    }

    function teardown() {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("contextmenu", onContextMenu, true);
      row.removeEventListener("lostpointercapture", onLostCapture);
      if (touchTimer !== null) {
        window.clearTimeout(touchTimer);
        touchTimer = null;
      }
      if (autoScrollFrame) {
        window.cancelAnimationFrame(autoScrollFrame);
        autoScrollFrame = 0;
      }
      if (captured) {
        try {
          row.releasePointerCapture(pointerId);
        } catch {
          // Capture may already have been released by the browser.
        }
        captured = false;
      }
      ghostRef.current?.remove();
      ghostRef.current = null;
      if (gestureCleanupRef.current === cancelOnUnmount) gestureCleanupRef.current = null;
    }

    function finishGesture(cancelled: boolean) {
      if (phase === "done") return;
      const wasActive = phase === "active";
      const dropTarget = targetFolderId;
      phase = "done";
      if (wasActive) suppressNoteClick(note.id);
      teardown();
      if (dragStateRef.current?.pointerId === pointerId) dragStateRef.current = null;
      setDrag(null);
      if (!cancelled && wasActive && dropTarget && dropTarget !== sourceFolderId) {
        dragCallbacksRef.current.onMoveNoteToFolder?.(note.id, dropTarget);
      }
    }

    function cancelOnUnmount() {
      if (phase === "done") return;
      phase = "done";
      teardown();
      if (dragStateRef.current?.pointerId === pointerId) dragStateRef.current = null;
    }

    function onMove(event: PointerEvent) {
      if (event.pointerId !== pointerId || phase === "done") return;
      lastX = event.clientX;
      lastY = event.clientY;
      if (phase === "pending") {
        const distance = Math.hypot(lastX - startX, lastY - startY);
        if (pointerType === "touch") {
          if (distance > DRAG_TOUCH_TOLERANCE_PX) finishGesture(true);
          return;
        }
        if (distance < DRAG_MOUSE_THRESHOLD_PX) return;
        activate();
      }
      if (phase !== "active") return;
      if (event.cancelable) event.preventDefault();
      updateGhost(lastX, lastY);
      updateTargetAt(lastX, lastY);
    }

    function onUp(event: PointerEvent) {
      if (event.pointerId !== pointerId || phase === "done") return;
      if (phase === "pending") {
        finishGesture(true);
        return;
      }
      lastX = event.clientX;
      lastY = event.clientY;
      updateTargetAt(lastX, lastY);
      finishGesture(false);
    }

    function onCancel(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      finishGesture(true);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || phase !== "active") return;
      event.preventDefault();
      event.stopPropagation();
      finishGesture(true);
    }

    function onBlur() {
      if (phase !== "done") finishGesture(true);
    }

    function onLostCapture() {
      if (phase === "active") finishGesture(true);
    }

    function onContextMenu(event: MouseEvent) {
      if (phase !== "done") event.preventDefault();
    }

    gestureCleanupRef.current = cancelOnUnmount;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("contextmenu", onContextMenu, true);
    row.addEventListener("lostpointercapture", onLostCapture);
    if (pointerType === "touch") {
      touchTimer = window.setTimeout(() => {
        touchTimer = null;
        if (phase === "pending") activate();
      }, DRAG_TOUCH_HOLD_MS);
    }
  };

  return (
    <aside className="library" id="library" aria-label={t("书库")}>
      <div className="library-scroll-region">
        <div
          className="library-main"
          ref={mainRef}
          onScroll={(event) => {
            if (!largeLibrary || reviewOnly || batchLoading || allBatchesLoaded) return;
            const el = event.currentTarget;
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 52) loadNextBatch();
          }}
        >
          <nav className="primary-nav" aria-label={t("主导航")}>
            <button
              className="page-action is-primary sidebar-new-note-btn"
              id="newNoteBtn"
              type="button"
              title={t("新建笔记")}
              onClick={onCreateNewNote}
            >
              <Icon name="ic-tabler-plus-outline" />
              <span>{t("新建笔记")}</span>
            </button>
            <button
              className={`nav-item${activeView === "graph" ? " is-active" : ""}`}
              type="button"
              data-view="graph"
              title={t("图谱")}
              aria-current={activeView === "graph" ? "page" : undefined}
              onClick={onOpenGraph}
            >
              <Icon name="ic-tabler-share-outline" />
              <span className="nav-label">{t("图谱")}</span>
            </button>
          </nav>

          <div className="workspace-header">
            <span className="workspace-title">{t("笔记库")}</span>
            <div className="workspace-tools">
              <button
                className="workspace-tool-btn"
                type="button"
                aria-label={t("搜索笔记")}
                aria-haspopup="dialog"
                aria-expanded={false}
                title={t("搜索笔记 (Ctrl + K)")}
                onClick={onOpenSearch}
              >
                <Icon name="ic-tabler-search-outline" />
              </button>
              <button
                className="workspace-tool-btn"
                type="button"
                aria-label={t("归档笔记")}
                aria-haspopup="dialog"
                title={t("归档笔记")}
                onClick={onOpenArchive}
              >
                <Icon name="ic-vein-archive-outline" />
              </button>
              <button
                id="workspaceFilterBtn"
                className={`workspace-tool-btn${filterOpen ? " is-active" : ""}`}
                type="button"
                aria-label={t("筛选笔记")}
                aria-haspopup="menu"
                aria-expanded={filterOpen}
                aria-controls="workspaceFilterPop"
                title={t("视图选项")}
                onClick={onToggleFilter}
              >
                <Icon name="ic-tabler-adjustments-horizontal-outline" />
              </button>
              <button
                id="workspaceNewFolderBtn"
                className="workspace-tool-btn"
                type="button"
                aria-label={t("新建文件夹")}
                aria-haspopup="dialog"
                aria-controls="newFolderModal"
                aria-expanded={newFolderOpen}
                title={t("新建文件夹")}
                onClick={onOpenNewFolder}
              >
                <Icon name="ic-tabler-folder-plus" />
              </button>
            </div>
          </div>

          <div
            className={`note-tree${drag ? " is-note-dragging" : ""}`}
            id="noteTree"
            role="tree"
            aria-label={t("笔记树")}
          >
            {revealedFolders.map((folder) => {
              const children = visibleNotes.filter((note) => note.folder === folder.id);
              if (reviewOnly && children.length === 0) return null;
              const open = reviewOnly || (folderOpen[folder.id] ?? largeLibrary);
              const visibleLimit = reviewOnly ? children.length : Math.min(children.length, folderVisibleCounts[folder.id] ?? 5);
              const shownChildren = children.slice(0, visibleLimit);
              const hiddenCount = children.length - shownChildren.length;
              const dropTarget = drag?.targetFolderId === folder.id;
              const folderName = folderDisplayName(folder);
              return (
                <div
                  className={`tree-group${open ? " is-open" : ""}${dropTarget ? " is-drop-target" : ""}`}
                  data-folder={folder.id}
                  key={folder.id}
                >
                  <div
                    className="tree-row folder-row"
                    role="treeitem"
                    tabIndex={0}
                    aria-expanded={open}
                    aria-controls={`folder-${folder.id}`}
                    onClick={() => onToggleFolder(folder.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onToggleFolder(folder.id);
                      }
                    }}
                  >
                    <span className="tree-swap" aria-hidden="true">
                      <Icon name="ic-tabler-folder-outline" className="icon tree-folder tree-folder-closed" />
                      <Icon name="ic-tabler-folder-open-outline" className="icon tree-folder tree-folder-open" />
                      <svg className="icon tree-chevron" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M8 5.5 18 12 8 18.5Z" fill="currentColor" />
                      </svg>
                    </span>
                    <span className="tree-label">{folderName}</span>
                    {dropTarget ? (
                      <span className="folder-drop-hint" aria-hidden="true">{t("松开移至此处")}</span>
                    ) : (
                      <>
                        <button
                          className="folder-action-btn"
                          data-size="small"
                          type="button"
                          aria-label={t("文件夹操作：{folder}", { folder: folderName })}
                          title={t("文件夹操作")}
                          aria-expanded={folderMenu?.folderId === folder.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            const rectPosition = menuPosition(event.currentTarget, 188, 100);
                            const folderId = folder.id;
                            setFolderMenu((current) => current?.folderId === folderId ? null : { folderId, position: rectPosition });
                            setNoteMenu(null);
                          }}
                        >
                          <Icon name="ic-tabler-dots-outline" />
                        </button>
                        <button
                          className="folder-new-btn"
                          data-size="small"
                          type="button"
                          aria-label={t("在“{folder}”中新建笔记", { folder: folderName })}
                          title={t("新建笔记")}
                          onClick={(event) => {
                            event.stopPropagation();
                            onNewNote(folder.id);
                          }}
                        >
                          <Icon name="ic-vein-new-chat" />
                        </button>
                      </>
                    )}
                  </div>
                  <div
                    className="tree-children"
                    id={`folder-${folder.id}`}
                    role="group"
                    hidden={!open}
                  >
                    {children.length === 0 ? (
                      <div className="tree-empty" data-folder-empty={folder.id}>
                        <span className="tree-empty-text">{t("空文件夹 · 把笔记拖到这里，或点 + 新建笔记")}</span>
                      </div>
                    ) : null}
                    {shownChildren.map((note) => {
                      const current = activeNoteId === note.id && activeView === "editor";
                      const draggingSource =
                        drag?.noteId === note.id && drag.sourceFolderId === note.folder;
                      const noteDisplayTitle = note.title || t("未命名笔记");
                      return (
                        <div
                          className={`tree-row note-row${current ? " is-current" : ""}${noteMenu?.noteId === note.id ? " has-open-menu" : ""}${draggingSource ? " is-drag-source" : ""}`}
                          role="treeitem"
                          tabIndex={0}
                          data-note={note.id}
                          aria-current={current ? "true" : undefined}
                          title={noteDisplayTitle}
                          key={note.id}
                          ref={(node) => {
                            if (node) noteRowRefs.current.set(note.id, node);
                            else {
                              noteRowRefs.current.delete(note.id);
                              const frame = marqueeFramesRef.current.get(note.id);
                              if (frame !== undefined) {
                                window.cancelAnimationFrame(frame);
                                marqueeFramesRef.current.delete(note.id);
                              }
                            }
                          }}
                          onPointerDown={(event) => beginNoteDrag(event, note)}
                          onClick={(event) => {
                            const suppressed = suppressNoteClickRef.current;
                            if (
                              suppressed &&
                              suppressed.noteId === note.id &&
                              Date.now() <= suppressed.until
                            ) {
                              suppressNoteClickRef.current = null;
                              event.preventDefault();
                              event.stopPropagation();
                              return;
                            }
                            onOpenNote(note.id);
                          }}
                          onPointerOver={(event) => {
                            if (event.pointerType === "touch") return;
                            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                            startNoteMarquee(event.currentTarget);
                          }}
                          onPointerOut={(event) => {
                            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                            if (isNoteMarqueeActive(event.currentTarget)) return;
                            restNoteMarquee(event.currentTarget);
                          }}
                          onFocusCapture={(event) => startNoteMarquee(event.currentTarget)}
                          onBlurCapture={(event) => {
                            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                            if (isNoteMarqueeActive(event.currentTarget)) return;
                            restNoteMarquee(event.currentTarget);
                          }}
                          onKeyDown={(event) => {
                            if (event.target instanceof Element && event.target.closest(".note-quick-btn")) return;
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              onOpenNote(note.id);
                            }
                          }}
                        >
                          {note.reviewRequired ? (
                            <span className="note-review-mark" role="img" aria-label={t("需要评审")} title={t("需要评审")}>
                              <Icon name="ic-vein-review-mark" />
                            </span>
                          ) : null}
                          <span className="note-title">
                            <span className="note-title-travel">{noteDisplayTitle}</span>
                          </span>
                          <span className="note-row-actions">
                            <button
                              className="note-quick-btn note-quick-more"
                              type="button"
                              aria-label={t("更多操作：{title}", { title: noteDisplayTitle })}
                              title={t("更多操作")}
                              aria-expanded={noteMenu?.noteId === note.id}
                              onClick={(event) => {
                                event.stopPropagation();
                                const noteId = note.id;
                                const rectPosition = menuPosition(event.currentTarget, 188, 176);
                                setNoteMenu((current) => current?.noteId === noteId ? null : { noteId, position: rectPosition });
                                setFolderMenu(null);
                              }}
                            >
                              <Icon name="ic-tabler-dots-outline" />
                            </button>
                            <button
                              className="note-quick-btn note-quick-archive"
                              type="button"
                              aria-label={t("归档：{title}", { title: noteDisplayTitle })}
                              aria-pressed={false}
                              title={t("归档")}
                              onClick={(event) => {
                                event.stopPropagation();
                                onArchiveNote(note.id);
                              }}
                            >
                              <Icon name="ic-vein-archive-outline" />
                            </button>
                          </span>
                        </div>
                      );
                    })}
                    {hiddenCount > 0 ? (
                      <button
                        className="tree-show-more"
                        type="button"
                        aria-expanded="false"
                        aria-label={t("显示更多「{folder}」笔记，还有 {count} 篇", { folder: folderName, count: hiddenCount })}
                        data-folder-more={folder.id}
                        onClick={() => expandFolder(folder.id, children.length, visibleLimit)}
                      >
                        <span>{t("展开其余 {count} 篇笔记", { count: hiddenCount })}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {largeLibrary && !reviewOnly ? (
              <button
                className={`tree-load-more${batchLoading ? " is-loading" : ""}`}
                id="treeLoadMore"
                type="button"
                hidden={allBatchesLoaded && !batchLoading}
                disabled={batchLoading}
                aria-busy={batchLoading}
                onClick={loadNextBatch}
              >
                {batchLoading ? (
                  <>
                    <span className="tree-load-spinner" aria-hidden="true" />
                    <span>{t("正在加载更多笔记…")}</span>
                  </>
                ) : (
                  <>
                    <Icon name="ic-tabler-chevron-down-outline" />
                    <span>{t("上滑加载更多笔记")}</span>
                  </>
                )}
              </button>
            ) : null}
            {reviewOnly && visibleNotes.length === 0 ? (
              <div className="tree-filter-empty" role="status">
                <span className="tree-filter-empty-icon" aria-hidden="true">
                  <Icon name="ic-tabler-shield-check-outline" />
                </span>
                <strong>{t("当前分类没有笔记")}</strong>
                <span>{t("切换其它评审分类，或选择全部笔记。")}</span>
              </div>
            ) : null}
          </div>
        </div>
        <span className="library-scroll-fade" aria-hidden="true" />
      </div>

      <div className="library-foot">
        <button
          className="ai-access"
          id="aiAccessBtn"
          type="button"
          aria-expanded={aiOpen}
          aria-haspopup="dialog"
          aria-controls="aiAccessModal"
          title={t("查看 AI 访问权限")}
          onClick={onToggleAi}
        >
          <span className="ai-glyph" aria-hidden="true">
            <Icon name="ic-vein-spark" size={16} />
          </span>
          <span className="ai-copy">
            <span className="ai-title">{t("AI 可读")}</span>
            <span className="ai-sub">{t("只读 · 本机 MCP")}</span>
          </span>
          <Icon name="ic-tabler-chevron-right-outline" className="icon ai-chevron" />
        </button>
      </div>
      <div id="pagingLive" className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{pagingLiveText}</div>

      <section
        className="popover note-row-menu"
        id="noteRowMenu"
        role="menu"
        aria-label={noteMenu ? t("{title} · 笔记操作", { title: notes[noteMenu.noteId]?.title || t("未命名笔记") }) : t("笔记操作")}
        hidden={!noteMenu}
        ref={noteMenuPlacement.ref}
        style={noteMenuPlacement.style}
      >
        <button className="menu-item" type="button" role="menuitem" disabled={!noteMenu || !notes[noteMenu.noteId]} onClick={() => { const id = noteMenu?.noteId; setNoteMenu(null); if (id) onArchiveNote(id); }}>
          <Icon name="ic-vein-archive-outline" />
          <span className="menu-label">{t("归档笔记")}</span>
        </button>
        <button
          className="menu-item"
          type="button"
          role="menuitem"
          disabled={!noteMenu || !onRequestMove}
          onClick={() => {
            const id = noteMenu?.noteId;
            setNoteMenu(null);
            if (id) onRequestMove?.(id);
          }}
        >
          <Icon name="ic-tabler-pencil-outline" />
          <span className="menu-label">{t("重命名 / 移动…")}</span>
        </button>
        <div className="menu-separator" role="separator" />
        <button
          className="menu-item"
          type="button"
          role="menuitem"
          disabled={!noteMenu || !notes[noteMenu.noteId]}
          onClick={() => {
            const note = noteMenu ? notes[noteMenu.noteId] : null;
            setNoteMenu(null);
            if (note) void copyNoteName(note);
          }}
        >
          <Icon name="ic-tabler-copy-outline" />
          <span className="menu-label">{t("复制笔记名称")}</span>
        </button>
        <button
          className="menu-item"
          type="button"
          role="menuitem"
          disabled={!noteMenu || !notes[noteMenu.noteId]}
          onClick={() => {
            const id = noteMenu?.noteId;
            setNoteMenu(null);
            if (id) onOpenNote(id);
          }}
        >
          <Icon name="ic-tabler-external-link-outline" />
          <span className="menu-label">{t("在应用中打开")}</span>
        </button>
      </section>

      <section
        className="popover folder-action-menu"
        id="folderActionMenu"
        role="menu"
        aria-label={t("文件夹操作")}
        hidden={!folderMenu}
        ref={folderMenuPlacement.ref}
        style={folderMenuPlacement.style}
      >
        <button
          className="menu-item"
          type="button"
          role="menuitem"
          onClick={() => {
            const id = folderMenu?.folderId;
            setFolderMenu(null);
            if (id) onNewNote(id);
          }}
        >
          <Icon name="ic-tabler-file-plus-outline" />
          <span className="menu-label">{t("新建笔记")}</span>
        </button>
        <div className="menu-separator" role="separator" />
        <button
          className="menu-item is-danger"
          type="button"
          role="menuitem"
          disabled={!folderMenu || !onRequestDeleteFolder}
          onClick={() => {
            const id = folderMenu?.folderId;
            setFolderMenu(null);
            if (id) onRequestDeleteFolder?.(id);
          }}
        >
          <Icon name="ic-tabler-trash-outline" />
          <span className="menu-label">{t("删除文件夹")}</span>
        </button>
      </section>
    </aside>
  );
}
