import { Icon } from "./Icon";
import { t } from "../i18n";

interface LoadErrorPageProps {
  busy: boolean;
  onRetry: () => void;
  message?: string;
}

/** Content-area failure state; other open tabs and the library stay mounted. */
export function LoadErrorPage({ busy, onRetry, message }: LoadErrorPageProps) {
  return (
    <main className="paper is-empty has-load-error" id="paper" aria-label={t("笔记编辑器")} data-mode="edit">
      <section className="empty-page is-error" id="loadErrorPage" aria-labelledby="loadErrorTitle">
        <div className="empty-page-inner">
          <span className="empty-page-mark" aria-hidden="true"><Icon name="ic-tabler-file-search-outline" /></span>
          <h1 className="empty-page-title" id="loadErrorTitle">{t("这篇笔记没有加载出来")}</h1>
          <p className="empty-page-copy">
            {message
              ? t("读取本地知识库失败：{message}", { message })
              : t("文件可能已被移动，或本地索引暂时不可用。已打开的其它笔记和磁盘上的原文不受影响。")}
          </p>
          <div className="empty-page-actions" role="group" aria-label={t("加载失败后的可恢复操作")}>
            <button
              className={`page-action${busy ? " is-busy" : ""}`}
              data-size="large"
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={onRetry}
            >
              <Icon name="ic-tabler-repeat-outline" />
              <span>{busy ? t("正在重新读取…") : t("重新读取")}</span>
            </button>
          </div>
          <p className="empty-page-hint">{t("仍然失败？检查文件是否还在原文件夹，或按 Ctrl+K 搜索其它笔记。")}</p>
        </div>
      </section>
    </main>
  );
}
