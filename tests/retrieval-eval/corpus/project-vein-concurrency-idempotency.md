## vault 写锁与 BUSY

写入先取得 vault 写锁：进程内 FIFO 公平互斥，加上 `<vault>/.vein/locks/vault.lock` 的跨进程咨询锁；默认等待 5 秒，超时报 `BUSY`（CLI 退出码 `5`）。同进程等待者按排队顺序获锁，减少持续读请求反复插队导致写者饥饿；跨进程文件锁仍是轮询式咨询锁，不提供跨进程公平性承诺。首次持锁会清理遗留的 `.vein-tmp-*` 临时文件。

索引维护不占用该锁，而由独立的 `<vault>/.vein/locks/index.lock` 串行化。`BUSY` 也可能来自索引锁竞争或写操作尚未提交。MCP 协议处理层遇到 `BUSY` 时，会自动做最多两次、带抖动的短暂退避重试；仍忙才把可重试的 `BUSY` 返回客户端。不要删除锁文件或绕过并发控制，应退避后重试。

## 原子写入与版本检查

更新时在 vault 锁内读取当前完整文件字节，计算 `blake3:<hex>` 作为 `revision`，与 `expected_revision` 比较；不一致返回 `REVISION_CONFLICT`（退出码 `4`），不写入。合并元数据与正文、校验输入并保留未知字段后，写同目录临时文件、同步，再原子替换目标。Markdown 提交成功并释放锁后，只在 `index.lock` 立即可用时尝试刷新索引；拿不到或失败都不撤销 Markdown，写入结果带 `index_deferred` 警告。

外部编辑器不遵守锁与 revision，可能在竞争窗口中覆盖或造成冲突；Vein 能检测 revision 与摘要变化并报冲突，但不能阻止所有外部竞争。

## 幂等与 request_id

`request_id` 是内部创建幂等标记，不进入结构化响应，但会随完整 `raw` 原文返回。MCP 的 `vein_create` 支持 `idempotency_key`（不修改路径）。删除流程在锁内校验 revision、租约与 `idempotency_key`，通过 pending → unlink → completed 记录实现幂等重试；记录保存在 `.vein/idempotency/deletes.json`，不包含正文。`vein_delete` 必须携带 `idempotency_key` 与 `vein_delete_preview` 签发的 `preview_token`；响应丢失时使用相同目标、revision、`preview_token` 与 `idempotency_key` 重试，成功后的幂等重放会标明已删除。

## 租约与 revision

AI 写入还会校验该笔记的有效租约：存在未过期租约但请求未带当前 `lease_token` 时返回 `LEASE_HELD`；错误/过期/已撤销 token 返回 `LEASE_LOST`。租约不替代 `expected_revision`，也不阻塞人工/GUI 写入。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/ERROR_CODES.md` 与 `crates/vein-mcp/src/server.rs`、`crates/vein-cli/src/main.rs`（基线提交 `b491699`）整理。
