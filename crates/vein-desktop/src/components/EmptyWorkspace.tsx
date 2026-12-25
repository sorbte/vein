import { Icon } from "./Icon";

interface EmptyWorkspaceProps {
  onCreate: () => void;
  /** True when other active notes still exist, e.g. a closed tab or an empty draft. */
  hasActiveNotes?: boolean;
}

export function EmptyWorkspace({ onCreate, hasActiveNotes = true }: EmptyWorkspaceProps) {
  const copy = hasActiveNotes
    ? "这里还没有内容。写下一条新的笔记，或从书库打开一篇。"
    : "这里还没有笔记。写下一篇，开始记录。";
  const hint = hasActiveNotes
    ? "也可以从左侧笔记树打开已有笔记，或按 Ctrl+K 搜索"
    : "它会保存为本机的 Markdown 文件，随时可以修改或删除";
  return (
    <main className="paper is-empty" id="paper" aria-label="笔记编辑器" data-mode="edit">
      <section className="empty-page" id="emptyPage" aria-labelledby="emptyPageTitle">
        <div className="empty-page-inner">
          <span className="empty-page-mark" aria-hidden="true">
            <Icon name="ic-tabler-file-plus-outline" />
          </span>
          <h1 className="empty-page-title" id="emptyPageTitle">从一张空白的纸开始</h1>
          <p className="empty-page-copy">{copy}</p>
          <div className="empty-page-actions" role="group" aria-label="空白页快捷入口">
            <button className="page-action is-primary is-large" type="button" onClick={onCreate}>
              <Icon name="ic-tabler-file-plus-outline" />
              <span>新建笔记</span>
            </button>
          </div>
          <p className="empty-page-hint">{hint}</p>
        </div>
      </section>
    </main>
  );
}
