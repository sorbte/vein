## 修订与 expected_revision

Vein 的写入采用乐观并发控制。笔记文件的完整字节计算 `blake3:<hex>` 作为 `revision`；更新时在 vault 写锁内读取当前完整文件字节，与调用方 `expected_revision` 比较，不一致就返回 `REVISION_CONFLICT`，不写入任何内容，并带回当前 revision 供合并后重试。CLI 退出码为 `4`，MCP 中 `retryable` 为 `true`，`structuredContent.error.current_revision` 为当前版本。

普通 `vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_delete`、AI 更新、桌面保存都受 revision 检查或对应约束；`vein_secret_update` 也接收 `expected_revision`，并发冲突返回 `REVISION_CONFLICT`，先重新读取再按最新 revision 重试。

## 正确恢复方式

1. 不要强制覆盖或用旧 revision 原样重放。
2. 重新读取当前笔记，合并自己的修改意图；
3. 用最新 `revision` 作为 `expected_revision` 重试。
4. 如果 MCP 能写入，还要校验该笔记的有效租约（若有未过期租约，需带当前 `lease_token`，否则 `LEASE_HELD`/`LEASE_LOST`）。

桌面端提示冲突时，可「从磁盘重新加载」载入最新文件，或「还原到上次保存」丢弃未保存改动，然后重新应用修改。外部编辑器不遵守 vault 锁与 revision，可能在竞争窗口中覆盖；Vein 能检测 revision 与摘要变化并在 GUI 报冲突，但不能阻止所有外部竞争。

## 与信任/核实的关系

`verified_at` 与 `trust` 不受普通编辑推进：普通编辑更新 `updated_at`，不推进 `verified_at`，也不重算 `review_after`。对非 `human` 来源的笔记，正文变化会清除或使信任评审失效（BLAKE3 摘要不匹配）；元数据变化不影响评审。人工创建（`origin: human`）的笔记按来源默认可信，普通编辑不会自动降级。信任/核实声明不等于独立事实核查，也不能阻止提示注入。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/ERROR_CODES.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/USER_GUIDE.md` 与 `crates/vein-cli/src/main.rs`（基线提交 `b491699`）整理。
