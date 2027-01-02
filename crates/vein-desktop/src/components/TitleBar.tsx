import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Icon, TabCloseIcon } from "./Icon";
import { AppMenuButton } from "./UpdateCenter";
import {
  POPUP_CLOSED,
  placePopup,
  pointAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "./usePopupPlacement";
import {
  inDesktopShell,
  isWindowMaximized,
  minimizeWindow,
  onNativeResize,
  toggleMaximizeWindow,
} from "../lib/desktop";
import { t } from "../i18n";

interface TitleBarProps {
  tabs: string[];
  activeTabId: string;
  tabTitle: (id: string) => string;
  unreadCount: number;
  libraryVisible: boolean;
  modal: "settings" | "notifications" | null;
  onToggleLibrary: () => void;
  onOpenSettings: () => void;
  onOpenNotifications: () => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTab: () => void;
  onRequestClose: () => void;
  closedTabs?: string[];
  onReopenClosedTab?: () => void;
  onNewNote?: () => void;
  onCloseTabs?: (ids: string[]) => void;
  onReorderTabs?: (tabs: string[]) => void;
  appVersion?: string;
  onCheckUpdates?: () => void;
  onOpenAbout?: () => void;
}

function isBlank(id: string) {
  return id.startsWith("__blank__");
}

interface TabDragSession {
  pointerId: number;
  tabId: string;
  tabEl: HTMLElement;
  title: string;
  startX: number;
  startY: number;
  active: boolean;
  ghost: HTMLDivElement | null;
  newOrder: string[] | null;
  changed: boolean;
  dropVisible: boolean;
  dropLeft: number | null;
}

export function TitleBar({
  tabs,
  activeTabId,
  tabTitle,
  unreadCount,
  libraryVisible,
  modal,
  onToggleLibrary,
  onOpenSettings,
  onOpenNotifications,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onRequestClose,
  closedTabs = [],
  onReopenClosedTab,
  onNewNote,
  onCloseTabs,
  onReorderTabs,
  appVersion = "0.1.0",
  onCheckUpdates,
  onOpenAbout,
}: TitleBarProps) {
  const desktop = inDesktopShell();
  const [maximized, setMaximized] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{ position: PopupPosition; tabId: string | null } | null>(null);
  const { ref: contextMenuRef, style: contextMenuStyle } = usePopupPlacement<HTMLElement>(
    contextMenu?.position ?? POPUP_CLOSED,
  );
  const docTabsRef = useRef<HTMLDivElement>(null);
  const dropLineRef = useRef<HTMLSpanElement>(null);
  const dragRef = useRef<TabDragSession | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dropLine, setDropLine] = useState<number | null>(null);
  const suppressClickRef = useRef(false);
  const suppressPointerIdRef = useRef<number | null>(null);
  const suppressTimerRef = useRef<number | null>(null);
  const focusFrameRef = useRef<number | null>(null);
  const latestDragPropsRef = useRef<{ tabs: string[]; onReorderTabs?: (tabs: string[]) => void }>({
    tabs,
    onReorderTabs,
  });

  const clearSuppressTimer = () => {
    if (suppressTimerRef.current === null) return;
    window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = null;
  };

  const clearSuppress = () => {
    clearSuppressTimer();
    suppressClickRef.current = false;
    suppressPointerIdRef.current = null;
  };

  const scheduleSuppressClear = () => {
    clearSuppressTimer();
    suppressTimerRef.current = window.setTimeout(() => {
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
      suppressPointerIdRef.current = null;
    }, 0);
  };

  const consumeSuppressedClick = () => {
    if (!suppressClickRef.current) return false;
    clearSuppress();
    return true;
  };

  const clearDragVisuals = (session: TabDragSession) => {
    const docTabs = docTabsRef.current;
    const viewport = viewportRef.current;
    // Sweep the rail as well as the tracked node so a render that replaced
    // DOM mid-gesture cannot leave a duplicate ghost or placeholder behind.
    docTabs?.querySelectorAll(".tab-drag-ghost").forEach((ghost) => ghost.remove());
    viewport?.querySelectorAll(".doc-tab.is-drag-placeholder").forEach((tab) => tab.classList.remove("is-drag-placeholder"));
    session.tabEl.classList.remove("is-drag-placeholder");
    docTabs?.classList.remove("is-tab-dragging");
    session.ghost = null;
    try {
      if (session.tabEl.hasPointerCapture(session.pointerId)) {
        session.tabEl.releasePointerCapture(session.pointerId);
      }
    } catch {
      // Synthetic pointers or an already-cancelled gesture may reject capture calls.
    }
  };

  const cancelActiveDrag = () => {
    const session = dragRef.current;
    if (!session) return;
    dragRef.current = null;
    clearDragVisuals(session);
    if (dropLineRef.current) dropLineRef.current.hidden = true;
    setDragTabId(null);
    setDropLine(null);
  };

  const finishDrag = (event: PointerEvent | null, cancelled = false) => {
    const session = dragRef.current;
    if (!session) return;
    if (event && event.pointerId !== session.pointerId) return;
    const wasActive = session.active;
    const changed = session.changed;
    const order = session.newOrder;
    const tabId = session.tabId;
    dragRef.current = null;
    clearDragVisuals(session);
    if (dropLineRef.current) dropLineRef.current.hidden = true;
    setDragTabId(null);
    setDropLine(null);
    if (!wasActive) return;
    // Any started drag can still produce a click on the source select, even
    // when it was cancelled. Arm suppression for this pointer; after a normal
    // pointerup the following click (if any) happens before the macrotask
    // cleanup. Cancellation without pointerup keeps the guard until the pointer
    // is released or a fresh press/key gesture begins.
    clearSuppress();
    suppressClickRef.current = true;
    suppressPointerIdRef.current = session.pointerId;
    if (!cancelled) scheduleSuppressClear();
    if (cancelled || !changed || !order) return;
    const { tabs: currentTabs, onReorderTabs: reorder } = latestDragPropsRef.current;
    if (!reorder) return;
    if (order.length !== currentTabs.length || !order.every((id) => currentTabs.includes(id))) return;
    if (order.every((id, index) => id === currentTabs[index])) return;
    reorder(order);
    if (focusFrameRef.current !== null) window.cancelAnimationFrame(focusFrameRef.current);
    focusFrameRef.current = window.requestAnimationFrame(() => {
      focusFrameRef.current = null;
      const viewport = viewportRef.current;
      if (!viewport) return;
      for (const tabEl of viewport.querySelectorAll<HTMLElement>(".doc-tab")) {
        if (tabEl.dataset.tabId !== tabId) continue;
        tabEl.querySelector<HTMLElement>(".doc-tab-select")?.focus({ preventScroll: true });
        break;
      }
    });
  };

  const activateDrag = (session: TabDragSession, event: PointerEvent) => {
    const docTabs = docTabsRef.current;
    const viewport = viewportRef.current;
    if (!docTabs || !viewport) return false;
    docTabs.querySelectorAll(".tab-drag-ghost").forEach((ghost) => ghost.remove());
    const sourceRect = session.tabEl.getBoundingClientRect();
    const layerRect = docTabs.getBoundingClientRect();
    const ghost = document.createElement("div");
    ghost.className = "tab-drag-ghost is-lifted";
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.left = `${sourceRect.left - layerRect.left}px`;
    ghost.style.top = `${sourceRect.top - layerRect.top}px`;
    ghost.style.width = `${sourceRect.width}px`;
    ghost.style.transform = `translate(${event.clientX - session.startX}px, -1px)`;
    const title = document.createElement("span");
    title.className = "tab-drag-ghost-title";
    title.textContent = session.tabEl.querySelector(".doc-tab-title")?.textContent || session.title;
    ghost.appendChild(title);
    docTabs.appendChild(ghost);
    session.ghost = ghost;
    session.active = true;
    session.tabEl.classList.add("is-drag-placeholder");
    docTabs.classList.add("is-tab-dragging");
    setDragTabId(session.tabId);
    try {
      session.tabEl.setPointerCapture(session.pointerId);
    } catch {
      // Synthetic pointer events may not support capture; window listeners still track the drag.
    }
    return true;
  };

  const updateDropTarget = (session: TabDragSession, clientX: number) => {
    const viewport = viewportRef.current;
    const docTabs = docTabsRef.current;
    if (!viewport || !docTabs) return;
    const { tabs: currentTabs } = latestDragPropsRef.current;
    if (!currentTabs.includes(session.tabId)) {
      session.newOrder = null;
      session.changed = false;
      if (session.dropVisible) {
        session.dropVisible = false;
        session.dropLeft = null;
        setDropLine(null);
        if (dropLineRef.current) dropLineRef.current.hidden = true;
      }
      return;
    }
    const remaining = currentTabs.filter((id) => id !== session.tabId);
    const tabEls = new Map<string, HTMLElement>();
    viewport.querySelectorAll<HTMLElement>(".doc-tab").forEach((tabEl) => {
      const id = tabEl.dataset.tabId;
      if (id) tabEls.set(id, tabEl);
    });
    let insertIndex = remaining.length;
    let beforeRect: DOMRect | null = null;
    for (let index = 0; index < remaining.length; index += 1) {
      const tabEl = tabEls.get(remaining[index]);
      if (!tabEl) continue;
      const rect = tabEl.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        insertIndex = index;
        beforeRect = rect;
        break;
      }
    }
    const next = remaining.slice();
    next.splice(insertIndex, 0, session.tabId);
    const changed = next.length !== currentTabs.length || next.some((id, index) => id !== currentTabs[index]);
    session.newOrder = next;
    session.changed = changed;
    const viewportRect = viewport.getBoundingClientRect();
    const wrapperRect = docTabs.getBoundingClientRect();
    let boundaryContentX: number;
    if (beforeRect) {
      boundaryContentX = beforeRect.left - viewportRect.left + viewport.scrollLeft - 1;
    } else {
      const lastTabEl = remaining.length > 0 ? tabEls.get(remaining[remaining.length - 1]) : null;
      boundaryContentX = lastTabEl
        ? lastTabEl.getBoundingClientRect().right - viewportRect.left + viewport.scrollLeft + 1
        : viewport.clientWidth - 1;
    }
    const left = viewportRect.left - wrapperRect.left + boundaryContentX;
    const previousVisible = session.dropVisible;
    const previousLeft = session.dropLeft;
    session.dropVisible = changed;
    session.dropLeft = changed ? left : null;
    if (changed) {
      if (!previousVisible || previousLeft !== left) setDropLine(left);
    } else if (previousVisible) {
      setDropLine(null);
      if (dropLineRef.current) dropLineRef.current.hidden = true;
    }
  };

  const moveDrag = (event: PointerEvent) => {
    const session = dragRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    if (!session.active) {
      if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < 5) return;
      if (!activateDrag(session, event)) {
        finishDrag(null, true);
        return;
      }
    }
    if (!session.ghost) return;
    event.preventDefault();
    session.ghost.style.transform = `translate(${event.clientX - session.startX}px, -1px)`;
    updateDropTarget(session, event.clientX);
  };

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    let dispose: (() => void) | undefined;
    const refresh = async () => {
      try {
        const next = await isWindowMaximized();
        if (alive) setMaximized(next);
      } catch (error) {
        console.error("Unable to read maximize state", error);
      }
    };
    refresh();
    onNativeResize(refresh).then((unlisten) => {
      if (alive) dispose = unlisten;
      else unlisten();
    });
    return () => {
      alive = false;
      dispose?.();
    };
  }, [desktop]);

  useEffect(() => {
    const active = viewportRef.current?.querySelector<HTMLElement>(".doc-tab.is-active");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".tab-context-menu")) return;
      setContextMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [contextMenu]);

  useEffect(() => {
    latestDragPropsRef.current = { tabs, onReorderTabs };
  }, [tabs, onReorderTabs]);

  useEffect(() => {
    if (dragRef.current) finishDrag(null, true);
  }, [tabs]);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => moveDrag(event);
    const handlePointerUp = (event: PointerEvent) => {
      if (dragRef.current) finishDrag(event);
      else if (suppressClickRef.current && suppressPointerIdRef.current === event.pointerId) scheduleSuppressClear();
    };
    const handlePointerCancel = (event: PointerEvent) => finishDrag(event, true);
    const handleCancel = () => {
      if (dragRef.current) finishDrag(null, true);
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    // Window geometry changes invalidate the ghost anchor and tab midpoints;
    // cancel instead of leaving a stale preview behind. Losing window focus can
    // also swallow the matching pointerup, so treat it as a cancellation too.
    window.addEventListener("resize", handleCancel);
    window.addEventListener("blur", handleCancel);
    const handleAnyPointerDown = (event: PointerEvent) => {
      if (event.button === 0 && event.isPrimary && !dragRef.current) clearSuppress();
    };
    const handleAnyKeyDown = () => {
      if (!dragRef.current) clearSuppress();
    };
    // A fresh user gesture anywhere supersedes a guard left pending by a
    // cancelled pointer sequence, without weakening the delayed-release guard.
    window.addEventListener("pointerdown", handleAnyPointerDown, true);
    window.addEventListener("keydown", handleAnyKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("resize", handleCancel);
      window.removeEventListener("blur", handleCancel);
      window.removeEventListener("pointerdown", handleAnyPointerDown, true);
      window.removeEventListener("keydown", handleAnyKeyDown, true);
    };
  }, []);

  useEffect(() => {
    return () => {
      const session = dragRef.current;
      if (session) {
        dragRef.current = null;
        clearDragVisuals(session);
      }
      clearSuppress();
      if (focusFrameRef.current !== null) {
        window.cancelAnimationFrame(focusFrameRef.current);
        focusFrameRef.current = null;
      }
    };
  }, []);

  const openContextMenu = (event: ReactMouseEvent, tabId: string | null) => {
    if (event.target instanceof Element && event.target.closest(".doc-tab-close, .tab-add-btn, .desktop-window-controls")) return;
    event.preventDefault();
    // A right-click on a real tab must not reach .doc-tabs and overwrite its
    // tabId with the blank-area null menu.
    event.stopPropagation();
    setContextMenu({
      position: placePopup(pointAnchor(event.clientX, event.clientY), 216, 226, { gap: 0 }),
      tabId,
    });
  };

  const closeContextMenu = () => setContextMenu(null);
  const contextIndex = contextMenu?.tabId ? tabs.indexOf(contextMenu.tabId) : -1;
  const closeMenuTabs = (ids: string[]) => {
    if (!ids.length) return;
    if (onCloseTabs) onCloseTabs(ids);
    else for (const id of ids) onCloseTab(id);
    closeContextMenu();
  };

  const handleTabPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    // A deliberate new press supersedes any guard still pending from a drag
    // cancelled while its pointer was down.
    clearSuppress();
    if (!onReorderTabs || !event.isPrimary) return;
    const target = event.target instanceof Element ? event.target : null;
    const selectEl = target?.closest<HTMLElement>(".doc-tab-select") ?? null;
    const tabEl = selectEl?.closest<HTMLElement>(".doc-tab") ?? null;
    const viewport = viewportRef.current;
    const docTabs = docTabsRef.current;
    if (!selectEl || !tabEl || !viewport || !docTabs || !viewport.contains(tabEl)) return;
    const tabId = tabEl.dataset.tabId;
    if (!tabId || !tabs.includes(tabId)) return;
    latestDragPropsRef.current = { tabs, onReorderTabs };
    cancelActiveDrag();
    const domTitle = tabEl.querySelector(".doc-tab-title")?.textContent;
    dragRef.current = {
      pointerId: event.pointerId,
      tabId,
      tabEl,
      title: domTitle || tabTitle(tabId),
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      ghost: null,
      newOrder: null,
      changed: false,
      dropVisible: false,
      dropLeft: null,
    };
  };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-nav" role="group" aria-label={t("窗口与导航")}>
        <button
          className="workspace-tool-btn"
          type="button"
          aria-label={libraryVisible ? t("收起书库") : t("展开书库")}
          aria-pressed={libraryVisible}
          aria-controls="library"
          title={libraryVisible ? t("收起书库 (Ctrl + \\)") : t("展开书库 (Ctrl + \\)")}
          onClick={onToggleLibrary}
        >
          <Icon name="ic-vein-panel-left" />
        </button>
        <button
          className={`nav-item${modal === "settings" ? " is-active" : ""}`}
          type="button"
          data-view="settings"
          title={t("设置")}
          aria-label={t("设置")}
          aria-haspopup="dialog"
          aria-controls="settingsModal"
          aria-expanded={modal === "settings"}
          aria-current={modal === "settings" ? "page" : undefined}
          onClick={onOpenSettings}
        >
          <Icon name="ic-tabler-settings-outline" />
        </button>
        <button
          className={`nav-item${modal === "notifications" ? " is-active" : ""}`}
          type="button"
          data-view="notifications"
          title={t("通知中心")}
          aria-label={t("通知")}
          aria-haspopup="dialog"
          aria-controls="notificationsModal"
          aria-expanded={modal === "notifications"}
          onClick={onOpenNotifications}
        >
          <Icon name="ic-tabler-bell-outline" />
          <span className="nav-unread" aria-hidden="true" hidden={unreadCount === 0} />
        </button>
        {onCheckUpdates && onOpenAbout ? (
          <AppMenuButton
            version={appVersion}
            onCheckUpdates={onCheckUpdates}
            onOpenAbout={onOpenAbout}
          />
        ) : null}
      </div>

      <div
        className={`doc-tabs${dragTabId !== null ? " is-tab-dragging" : ""}`}
        id="docTabs"
        ref={docTabsRef}
        data-tauri-drag-region
        onContextMenu={(event) => openContextMenu(event, null)}
      >
        <div
          className={`doc-tabs-viewport${tabs.length <= 1 ? " single-tab" : ""}`}
          id="docTabsViewport"
          role="tablist"
          aria-label={t("已打开的标签页")}
          ref={viewportRef}
          onPointerDown={handleTabPointerDown}
        >
          {tabs.map((id) => {
            const active = id === activeTabId;
            const title = tabTitle(id);
            return (
              <div
                className={`doc-tab${active ? " is-active" : ""}${isBlank(id) ? " is-blank-tab" : ""}${id === "__graph__" ? " is-graph-tab" : ""}${dragTabId === id ? " is-drag-placeholder" : ""}`}
                data-tab-id={id}
                key={id}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    onCloseTab(id);
                  }
                }}
                onContextMenu={(event) => openContextMenu(event, id)}
              >
                <button
                  className="doc-tab-select"
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-tab-target={id}
                  title={title}
                  onClick={() => {
                    if (consumeSuppressedClick()) return;
                    onSelectTab(id);
                  }}
                >
                  <span className="doc-tab-title">{title}</span>
                </button>
                <button
                  className="doc-tab-close"
                  type="button"
                  aria-label={t("关闭 {title}", { title })}
                  title={t("关闭标签页")}
                  data-tab-close={id}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (consumeSuppressedClick()) return;
                    onCloseTab(id);
                  }}
                >
                  <TabCloseIcon />
                </button>
              </div>
            );
          })}
        </div>
        <div className="tab-controls">
          <button
            className="tab-control-btn tab-add-btn"
            id="newTabBtn"
            type="button"
            aria-label={t("新建标签页")}
            title={t("新建标签页")}
            onClick={onNewTab}
          >
            <svg className="icon" viewBox="4 4 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
        <span
          className="tab-drop-line"
          id="tabDropLine"
          aria-hidden="true"
          hidden={dropLine === null}
          ref={dropLineRef}
          style={{ left: dropLine ?? 0 }}
        />
      </div>

      {contextMenu ? (
        <section
          className="popover tab-context-menu"
          id="tabContextMenu"
          role="menu"
          aria-label={t("标签页操作")}
          ref={contextMenuRef}
          style={contextMenuStyle}
        >
          {contextMenu.tabId ? (
            <>
              <button className="menu-item" type="button" role="menuitem" onClick={() => { const id = contextMenu.tabId; closeContextMenu(); if (id) onCloseTab(id); }}>{t("关闭标签页")}</button>
              <button
                className="menu-item"
                type="button"
                role="menuitem"
                disabled={tabs.length <= 1 || !onCloseTabs}
                onClick={() => closeMenuTabs(tabs.filter((id) => id !== contextMenu.tabId))}
              >
                {t("关闭其它标签页")}
              </button>
              <button
                className="menu-item"
                type="button"
                role="menuitem"
                disabled={contextIndex < 0 || contextIndex >= tabs.length - 1 || !onCloseTabs}
                onClick={() => closeMenuTabs(tabs.slice(contextIndex + 1))}
              >
                {t("关闭右侧标签页")}
              </button>
              <span className="menu-separator" role="separator" />
            </>
          ) : null}
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            onClick={() => {
              closeContextMenu();
              if (onNewNote) onNewNote();
              else onNewTab();
            }}
          >
            {t("新建笔记")}
          </button>
          <button
            className="menu-item"
            type="button"
            role="menuitem"
            disabled={closedTabs.length === 0 || !onReopenClosedTab}
            onClick={() => {
              closeContextMenu();
              onReopenClosedTab?.();
            }}
          >
            {t("重新打开已关闭的标签页")}
          </button>
        </section>
      ) : null}

      <div className={`desktop-window-controls${desktop ? " is-desktop" : ""}`} role="group" aria-label={t("窗口控制")}>
        <button
          className="desktop-window-btn"
          type="button"
          aria-label={t("最小化窗口")}
          title={t("最小化")}
          onClick={() => void minimizeWindow().catch((error) => console.error(error))}
        >
          <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M6 12h12" />
          </svg>
        </button>
        <button
          className="desktop-window-btn"
          type="button"
          aria-label={maximized ? t("还原窗口") : t("最大化窗口")}
          title={maximized ? t("还原") : t("最大化")}
          onClick={() => {
            void toggleMaximizeWindow()
              .then(setMaximized)
              .catch((error) => console.error(error));
          }}
        >
          {maximized ? (
            <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="8" width="11" height="11" rx="1" />
              <path d="M8 8V5h11v11h-3" />
            </svg>
          ) : (
            <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
              <rect x="6" y="6" width="12" height="12" rx="1" />
            </svg>
          )}
        </button>
        <button
          className="desktop-window-btn desktop-window-close"
          type="button"
          aria-label={t("关闭窗口")}
          title={t("关闭")}
          onClick={onRequestClose}
        >
          <Icon name="ic-tabler-x-outline" />
        </button>
      </div>
    </header>
  );
}
