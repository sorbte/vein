import { Icon } from "./Icon";
import { folderLabel, type Folder, type Note } from "../data/workspace";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  POPUP_CLOSED,
  placePopup,
  rectAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "./usePopupPlacement";

// DSH MarqueeText constants from the design prototype: ignore overflow that
// hides almost nothing, travel at a readable 30px/s, then hold at the far edge.
const NOTE_MARQUEE_MIN_REVEAL = 8;
const NOTE_MARQUEE_PX_PER_MS = 0.03;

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
  onToast,
  largeLibrary = false,
}: LibraryProps) {
  const [noteMenu, setNoteMenu] = useState<{ noteId: string; position: PopupPosition } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ folderId: string; position: PopupPosition } | null>(null);
  const noteMenuPlacement = usePopupPlacement<HTMLElement>(noteMenu?.position ?? POPUP_CLOSED);
  const folderMenuPlacement = usePopupPlacement<HTMLElement>(folderMenu?.position ?? POPUP_CLOSED);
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
    const title = (note.title.trim() || "未命名笔记");
    try {
      await navigator.clipboard.writeText(title);
      onToast?.(`已复制笔记名称《${title}》`);
    } catch {
      onToast?.("复制失败，请检查系统剪贴板权限");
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
      setPagingLiveText(next > highestBatch ? "已加载全部可用笔记。" : "已加载更多笔记。");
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
  return (
    <aside className="library" id="library" aria-label="书库">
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
          <nav className="primary-nav" aria-label="主导航">
            <button
              className="page-action small is-primary sidebar-new-note-btn"
              id="newNoteBtn"
              type="button"
              title="新建笔记"
              onClick={onCreateNewNote}
            >
              <Icon name="ic-tabler-plus-outline" />
              <span>新建笔记</span>
            </button>
            <button
              className={`nav-item${activeView === "graph" ? " is-active" : ""}`}
              type="button"
              data-view="graph"
              title="图谱"
              aria-current={activeView === "graph" ? "page" : undefined}
              onClick={onOpenGraph}
            >
              <Icon name="ic-tabler-share-outline" />
              <span className="nav-label">图谱</span>
            </button>
          </nav>

          <div className="workspace-header">
            <span className="workspace-title">示例知识库</span>
            <div className="workspace-tools">
              <button
                className="workspace-tool-btn"
                type="button"
                aria-label="搜索笔记"
                aria-haspopup="dialog"
                aria-expanded={false}
                title="搜索笔记 (Ctrl + K)"
                onClick={onOpenSearch}
              >
                <Icon name="ic-tabler-search-outline" />
              </button>
              <button
                className="workspace-tool-btn"
                type="button"
                aria-label="归档笔记"
                aria-haspopup="dialog"
                title="归档笔记"
                onClick={onOpenArchive}
              >
                <Icon name="ic-vein-archive-outline" />
              </button>
              <button
                id="workspaceFilterBtn"
                className={`workspace-tool-btn${filterOpen ? " is-active" : ""}`}
                type="button"
                aria-label="筛选笔记"
                aria-haspopup="menu"
                aria-expanded={filterOpen}
                aria-controls="workspaceFilterPop"
                title="视图选项"
                onClick={onToggleFilter}
              >
                <Icon name="ic-tabler-adjustments-horizontal-outline" />
              </button>
            </div>
          </div>

          <div className="note-tree" id="noteTree" role="tree" aria-label="笔记树">
            {revealedFolders.map((folder) => {
              const children = visibleNotes.filter((note) => note.folder === folder.id);
              if (reviewOnly && children.length === 0) return null;
              const open = reviewOnly || (folderOpen[folder.id] ?? largeLibrary);
              const visibleLimit = reviewOnly ? children.length : Math.min(children.length, folderVisibleCounts[folder.id] ?? 5);
              const shownChildren = children.slice(0, visibleLimit);
              const hiddenCount = children.length - shownChildren.length;
              return (
                <div className={`tree-group${open ? " is-open" : ""}`} data-folder={folder.id} key={folder.id}>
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
                    <span className="tree-label">{folder.label || folderLabel(folder.id)}</span>
                    <button
                      className="folder-action-btn"
                      type="button"
                      aria-label={`文件夹操作：${folder.label}`}
                      title="文件夹操作"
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
                      type="button"
                      aria-label={`在“${folder.label}”中新建笔记`}
                      title="新建笔记"
                      onClick={(event) => {
                        event.stopPropagation();
                        onNewNote(folder.id);
                      }}
                    >
                      <Icon name="ic-vein-new-chat" />
                    </button>
                  </div>
                  <div
                    className="tree-children"
                    id={`folder-${folder.id}`}
                    role="group"
                    hidden={!open}
                  >
                    {shownChildren.map((note) => {
                      const current = activeNoteId === note.id && activeView === "editor";
                      return (
                        <div
                          className={`tree-row note-row${current ? " is-current" : ""}${noteMenu?.noteId === note.id ? " has-open-menu" : ""}`}
                          role="treeitem"
                          tabIndex={0}
                          data-note={note.id}
                          aria-current={current ? "true" : undefined}
                          title={note.title || "未命名笔记"}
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
                          onClick={() => onOpenNote(note.id)}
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
                            <span className="note-review-mark" role="img" aria-label="需要评审" title="需要评审">
                              <Icon name="ic-vein-review-mark" />
                            </span>
                          ) : null}
                          <span className="note-title">
                            <span className="note-title-travel">{note.title || "未命名笔记"}</span>
                          </span>
                          <span className="note-row-actions">
                            <button
                              className="note-quick-btn note-quick-more"
                              type="button"
                              aria-label={`更多操作：${note.title || "未命名笔记"}`}
                              title="更多操作"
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
                              aria-label={`归档：${note.title || "未命名笔记"}`}
                              aria-pressed={false}
                              title="归档"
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
                        aria-label={`显示更多「${folder.label || folderLabel(folder.id)}」笔记，还有 ${hiddenCount} 篇`}
                        data-folder-more={folder.id}
                        onClick={() => expandFolder(folder.id, children.length, visibleLimit)}
                      >
                        <span>展开其余 {hiddenCount} 篇笔记</span>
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
                    <span>正在加载更多笔记…</span>
                  </>
                ) : (
                  <>
                    <Icon name="ic-tabler-chevron-down-outline" />
                    <span>上滑加载更多笔记</span>
                  </>
                )}
              </button>
            ) : null}
            {reviewOnly && visibleNotes.length === 0 ? (
              <div className="tree-filter-empty" role="status">
                <span className="tree-filter-empty-icon" aria-hidden="true">
                  <Icon name="ic-tabler-shield-check-outline" />
                </span>
                <strong>当前分类没有笔记</strong>
                <span>切换其它评审分类，或选择全部笔记。</span>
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
          title="查看 AI 访问权限"
          onClick={onToggleAi}
        >
          <span className="ai-glyph" aria-hidden="true">
            <Icon name="ic-vein-spark" size={16} />
          </span>
          <span className="ai-copy">
            <span className="ai-title">AI 可读</span>
            <span className="ai-sub">只读 · 本机 MCP</span>
          </span>
          <Icon name="ic-tabler-chevron-right-outline" className="icon ai-chevron" />
        </button>
      </div>
      <div id="pagingLive" className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{pagingLiveText}</div>

      <section
        className="popover note-row-menu"
        id="noteRowMenu"
        role="menu"
        aria-label={noteMenu ? `${notes[noteMenu.noteId]?.title || "未命名笔记"} · 笔记操作` : "笔记操作"}
        hidden={!noteMenu}
        ref={noteMenuPlacement.ref}
        style={noteMenuPlacement.style}
      >
        <button className="menu-item" type="button" role="menuitem" disabled={!noteMenu || !notes[noteMenu.noteId]} onClick={() => { const id = noteMenu?.noteId; setNoteMenu(null); if (id) onArchiveNote(id); }}>
          <Icon name="ic-vein-archive-outline" />
          <span className="menu-label">归档笔记</span>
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
          <span className="menu-label">重命名 / 移动…</span>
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
          <span className="menu-label">复制笔记名称</span>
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
          <span className="menu-label">在应用中打开</span>
        </button>
      </section>

      <section
        className="popover folder-action-menu"
        id="folderActionMenu"
        role="menu"
        aria-label="文件夹操作"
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
          <span className="menu-label">新建笔记</span>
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
          <span className="menu-label">删除文件夹</span>
        </button>
      </section>
    </aside>
  );
}
