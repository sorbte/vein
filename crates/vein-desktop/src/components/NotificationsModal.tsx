import { Icon } from "./Icon";
import { t } from "../i18n";
import type { NotificationItem } from "../data/workspace";

interface NotificationsModalProps {
  items: NotificationItem[];
  filter: "all" | "unread";
  onFilterChange: (filter: "all" | "unread") => void;
  onReadAll: () => void;
  onDeleteAll: () => void;
  onOpenItem: (item: NotificationItem, trigger?: HTMLElement | null) => void;
  onClose: () => void;
  pinnedNoticeId?: string | null;
}

export function NotificationsModal({
  items,
  filter,
  onFilterChange,
  onReadAll,
  onDeleteAll,
  onOpenItem,
  onClose,
  pinnedNoticeId = null,
}: NotificationsModalProps) {
  const unread = items.filter((item) => item.unread).length;
  const allCleared = items.length === 0;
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
          <h1 className="notifications-modal-title" id="notificationsModalTitle">{t("通知")}</h1>
          <div className="app-modal-head-actions">
            <button className="modal-close-btn" type="button" aria-label={t("关闭通知中心")} title={t("关闭 (Esc)")} onClick={onClose}>
              <Icon name="ic-tabler-x-outline" />
            </button>
          </div>
        </header>
        <div className="app-modal-body notifications-modal-body">
          <div className="notice-toolbar">
            <div
              className="segmented notice-filter"
              role="tablist"
              aria-label={t("通知筛选")}
              style={{ "--segment-count": 2, "--segment-index": filter === "all" ? 0 : 1 } as React.CSSProperties}
            >
              <span className="segment-indicator" aria-hidden="true" />
              <button className={`segmented-btn${filter === "all" ? " is-active" : ""}`} type="button" role="tab" aria-selected={filter === "all"} tabIndex={filter === "all" ? 0 : -1} onClick={() => onFilterChange("all")}>
                {t("全部")} <span className="segmented-count" id="noticeAllCount">{items.length}</span>
              </button>
              <button className={`segmented-btn${filter === "unread" ? " is-active" : ""}`} type="button" role="tab" aria-selected={filter === "unread"} tabIndex={filter === "unread" ? 0 : -1} onClick={() => onFilterChange("unread")}>
                {t("未读")} <span className="segmented-count" id="noticeUnreadCount">{unread}</span>
              </button>
            </div>
            <div className="notice-toolbar-actions">
              <button id="notificationsDeleteAllBtn" className="page-action is-danger" type="button" disabled={allCleared} onClick={onDeleteAll}>
                {t("全部删除")}
              </button>
              <button id="notificationsReadAllBtn" className="page-action" type="button" disabled={unread === 0} onClick={onReadAll}>
                {t("全部已读")}
              </button>
            </div>
          </div>
          {visible.length ? (
            <div className="notice-list" aria-live="polite">
              {groups.map((group) => (
                <section className="notice-group" aria-label={t("{group}的通知", { group: group.name })} key={group.name}>
                  <span className="notice-group-label">{group.name}</span>
                  {group.items.map((item) => (
                    <article className={`notice-item${item.unread ? " is-unread" : ""}`} key={item.id} data-notice-id={item.id}>
                      <span className="notice-dot" aria-hidden="true" />
                      <div className="notice-body">
                        <div className="notice-meta">
                          <span className="notice-kind">{item.kind}</span>
                          <span>{item.time}</span>
                          {item.unread ? <span>{t("· 未读")}</span> : null}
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
              <Icon name={allCleared ? "ic-tabler-bell-outline" : "ic-tabler-circle-check-outline"} />
              <h2>{allCleared ? t("还没有通知") : t("没有未读通知了")}</h2>
              <p>{t("巡检与复核提醒会出现在这里。")}</p>
              {allCleared ? null : (
                <button className="page-action" type="button" onClick={() => onFilterChange("all")}>{t("查看全部")}</button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
