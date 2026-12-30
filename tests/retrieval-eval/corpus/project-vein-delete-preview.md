## 永久删除的权限与确认

永久删除默认关闭：MCP 端点必须启用独立的 `delete` 权限，否则 `vein_delete_preview` 与 `vein_delete` 都返回 `READ_ONLY`（`details.reason = "permission_disabled"`、`details.required_permission = "delete"`）。权限不依赖创建或修改；旧 `read-write` + `allow_delete=true` 才可能迁移出删除权限，其他旧字段不授予删除。

删除前必须先调用只读的 `vein_delete_preview`。它不修改任何笔记，返回 `target`（`id`、`title`、`path`、`folder`、`revision`）、`status`、`freshness`、`trust`、`warnings`、`active_lease`（不含令牌）、`permanent: true`、`recoverable: false`、`attachments_deleted: false`、`confirmation_text`、`preview_token` 与 `expires_at`。AI 必须先展示预览，说明不可逆后果，并等待用户在下一条消息明确确认；`preview_token` 只证明预览过目标与版本，**不代表人工同意**，Vein 无法验证对话中的同意，这是 AI 必须遵守的行为规则，不是系统门禁。

## preview_token 有效期与绑定

`preview_token` 绑定笔记 id 与当前 revision，10 分钟内有效，返回时带 `expires_at`。`vein_delete` 必须携带该 token，以及必填的 `idempotency_key`；服务端先校验 token，再由核心校验 revision、租约与幂等。token 过期、目标或 revision 不匹配时返回 `INVALID_INPUT`（`field: preview_token`，`retryable: false`），必须重新预览并再次确认，不能复用旧 token。

## 幂等重试与响应丢失

删除在锁内按 revision、租约与 `idempotency_key` 校验，通过 pending → unlink → completed 记录实现幂等，记录位于 `.vein/idempotency/deletes.json`，不含正文。若执行成功但响应丢失，使用相同目标、revision、`preview_token` 与 `idempotency_key` 重试；成功后的幂等重放返回 `already_deleted: true` 与回执。对象或 revision 已变化时必须重新预览并再次确认。

## 不可恢复与附件边界

删除是永久删除：没有回收站、软删除或内置撤销，删除不触碰附件。归档（`status: archived`）只是知识状态，不是删除，可在归档管理中取消归档；需要保留但不再使用时优先用 `deprecated` / `archived` / `superseded_by` 表达。只读查询始终允许，永久删除需要在端点显式开启 delete。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/ERROR_CODES.md`、`docs/USER_GUIDE.md`（基线提交 `b491699`）整理。
