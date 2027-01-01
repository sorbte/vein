import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from "react";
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
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropLine, setDropLine] = useState<{ left: number; targetId: string; before: boolean } | null>(null);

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

  const handleDragStart = (event: ReactDragEvent<HTMLDivElement>, id: string) => {
    if (!onReorderTabs) {
      event.preventDefault();
      return;
    }
    setDraggedId(id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  };
  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>, id: string) => {
    if (!onReorderTabs || !draggedId || draggedId === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const tab = event.currentTarget;
    const rect = tab.getBoundingClientRect();
    const before = event.clientX < rect.left + rect.width / 2;
    setDropLine({ left: tab.offsetLeft + (before ? 0 : tab.offsetWidth), targetId: id, before });
  };
  const finishDrag = (event: ReactDragEvent<HTMLDivElement>, id: string) => {
    event.preventDefault();
    if (!onReorderTabs || !draggedId || draggedId === id || !dropLine) {
      setDraggedId(null);
      setDropLine(null);
      return;
    }
    const next = tabs.filter((tab) => tab !== draggedId);
    const targetIndex = next.indexOf(id);
    if (targetIndex < 0) {
      setDraggedId(null);
      setDropLine(null);
      return;
    }
    next.splice(targetIndex + (dropLine.before ? 0 : 1), 0, draggedId);
    onReorderTabs(next);
    setDraggedId(null);
    setDropLine(null);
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
        className="doc-tabs"
        id="docTabs"
        data-tauri-drag-region
        onContextMenu={(event) => openContextMenu(event, null)}
      >
        <div
          className={`doc-tabs-viewport${tabs.length <= 1 ? " single-tab" : ""}`}
          id="docTabsViewport"
          role="tablist"
          aria-label={t("已打开的标签页")}
          ref={viewportRef}
        >
          {tabs.map((id) => {
            const active = id === activeTabId;
            const title = tabTitle(id);
            return (
              <div
                className={`doc-tab${active ? " is-active" : ""}${isBlank(id) ? " is-blank-tab" : ""}${id === "__graph__" ? " is-graph-tab" : ""}${draggedId === id ? " is-dragging" : ""}`}
                data-tab-id={id}
                key={id}
                draggable={Boolean(onReorderTabs)}
                onDragStart={(event) => handleDragStart(event, id)}
                onDragOver={(event) => handleDragOver(event, id)}
                onDrop={(event) => finishDrag(event, id)}
                onDragEnd={() => {
                  setDraggedId(null);
                  setDropLine(null);
                }}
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
                  onClick={() => onSelectTab(id)}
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
          hidden={!dropLine}
          style={{ left: dropLine?.left ?? 0 }}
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
