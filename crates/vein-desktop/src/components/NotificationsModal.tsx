import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import type { NotificationItem } from "../data/workspace";

interface NotificationsModalProps {
  items: NotificationItem[];
  filter: "all" | "unread";
  onFilterChange: (filter: "all" | "unread") => void;
  onReadAll: () => void;
  onClearRead?: () => void;
  onOpenItem: (item: NotificationItem, trigger?: HTMLElement | null) => void;
  onClose: () => void;
  pinnedNoticeId?: string | null;
}

export function NotificationsModal({
  items,
  filter,
  onFilterChange,
  onReadAll,
  onClearRead,
  onOpenItem,
  onClose,
  pinnedNoticeId = null,
}: NotificationsModalProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("#notificationsMoreBtn, #notificationsMoreMenu")) return;
      setMoreOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [moreOpen]);
  const unread = items.filter((item) => item.unread).length;
  // Keep the notice that opened a secondary patrol dialog mounted even after
  // it becomes read, so closing that dialog can return focus to its button.
  const visible =
    filter === "unread"
      ? items.filter((item) => item.unread || item.id === pinnedNoticeId)
      : items;
  const groups = visible.reduce<Array<{ name: string; items: NotificationItem[] }>>((result, item) => {
    const existing = result.find((group) => group.name === item.group);
    if (existing) existing.items.push(item);
    else result.push({ name: item.group, items: [item] });
    return result;
  }, []);
  return (
    <div className="app-modal-backdrop" id="notificationsModal" onMouseDown={onClose}>
      <section
        className="app-modal notifications-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notificationsModalTitle"
        tabIndex={-1}
        style={{ position: "relative" }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="app-modal-head">
          <h1 className="notifications-modal-title" id="notificationsModalTitle">通知</h1>
          <div className="app-modal-head-actions">
            <button
              className="modal-close-btn"
              id="notificationsMoreBtn"
              type="button"
              aria-label="通知菜单"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-controls="notificationsMoreMenu"
              title="巡检与通知选项"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <Icon name="ic-tabler-dots-outline" />
            </button>
            <button className="modal-close-btn" type="button" aria-label="关闭通知中心" title="关闭 (Esc)" onClick={onClose}>
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
          <div
            className="popover more-menu notifications-more-menu"
            id="notificationsMoreMenu"
            role="menu"
            aria-label="显示与保留选项"
            hidden={!moreOpen}
            style={{ position: "absolute", top: 48, right: 20, width: 224, maxHeight: "none" }}
          >
            <button className="menu-item" type="button" role="menuitem" disabled={unread === 0} onClick={() => { setMoreOpen(false); onReadAll(); }}>
              <Icon name="ic-tabler-check-outline" /><span className="menu-label">全部标为已读</span>
            </button>
            <button
              className="menu-item"
              type="button"
              role="menuitem"
              disabled={items.every((item) => item.unread) || !onClearRead}
              onClick={() => {
                setMoreOpen(false);
                onClearRead?.();
              }}
            >
              <Icon name="ic-tabler-trash-outline" /><span className="menu-label">清除已读通知</span>
            </button>
          </div>
        </header>
        <div className="app-modal-body notifications-modal-body">
          <div className="notice-toolbar">
            <div
              className="segmented notice-filter"
              role="tablist"
              aria-label="通知筛选"
              style={{ "--segment-count": 2, "--segment-index": filter === "all" ? 0 : 1 } as React.CSSProperties}
            >
              <span className="segment-indicator" aria-hidden="true" />
              <button className={`segmented-btn${filter === "all" ? " is-active" : ""}`} type="button" role="tab" aria-selected={filter === "all"} tabIndex={filter === "all" ? 0 : -1} onClick={() => onFilterChange("all")}>
                全部 <span className="segmented-count">{items.length}</span>
              </button>
              <button className={`segmented-btn${filter === "unread" ? " is-active" : ""}`} type="button" role="tab" aria-selected={filter === "unread"} tabIndex={filter === "unread" ? 0 : -1} onClick={() => onFilterChange("unread")}>
                未读 <span className="segmented-count">{unread}</span>
              </button>
            </div>
            <button className="page-action" type="button" disabled={unread === 0} onClick={onReadAll}>
              <Icon name="ic-tabler-check-outline" />
              <span>全部标为已读</span>
            </button>
          </div>
          {visible.length ? (
            <div className="notice-list" aria-live="polite">
              {groups.map((group) => (
                <section className="notice-group" aria-label={`${group.name}的通知`} key={group.name}>
                  <span className="notice-group-label">{group.name}</span>
                  {group.items.map((item) => (
                    <article className={`notice-item${item.unread ? " is-unread" : ""}`} key={item.id} data-notice-id={item.id}>
                      <span className="notice-dot" aria-hidden="true" />
                      <div className="notice-body">
                        <div className="notice-meta">
                          <span className="notice-kind">{item.kind}</span>
                          <span>{item.time}</span>
                          {item.unread ? <span>· 未读</span> : null}
                        </div>
                        <h2>{item.title}</h2>
                        <p>{item.body}</p>
                        <button className="quiet-link" type="button" onClick={(event) => onOpenItem(item, event.currentTarget)}>
                          <span>{item.action}</span>
                          <Icon name="ic-tabler-chevron-right-outline" />
                        </button>
                      </div>
                    </article>
                  ))}
                </section>
              ))}
            </div>
          ) : (
            <div className="notice-empty">
              <Icon name="ic-tabler-circle-check-outline" />
              <h2>没有未读通知了</h2>
            <p>巡检与复核提醒会出现在这里。</p>
            <button className="page-action" type="button" onClick={() => onFilterChange("all")}>查看全部</button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
