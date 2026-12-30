## 错误码总览

Vein CLI 失败时向 stderr 输出 `error: <错误码>: <说明>`，并按错误类别返回退出码。MCP 工具执行失败时返回 `isError: true`，在 `structuredContent.error` 中保留稳定 `code` 与 `message`，并尽量带 `current_revision`、`expires_at`、`details`、`hint`、`retryable`、`field`；文本结果也带出 `hint:` 与 `retryable:`。

## 命令行退出码对照

| 退出码 | 错误码 |
|---|---|
| `0` | 成功 |
| `1` | `INTERNAL`：未归类的内部或文件系统失败 |
| `2` | `INVALID_INPUT` 或 `PATH_OUTSIDE_VAULT` |
| `3` | `NOT_FOUND` |
| `4` | `REVISION_CONFLICT` |
| `5` | `BUSY` |
| `6` | `LEASE_HELD` 或 `LEASE_LOST` |
| `7` | `TARGET_EXISTS` 或 `AMBIGUOUS_ID` |
| `8` | `INDEX_UNAVAILABLE` |
| `9` | `READ_ONLY` |

## 稳定错误码与恢复动作

- `INVALID_INPUT`：必填字段缺失、类型不对、互斥参数同时出现、未知参数、非法日期或文件夹名。按详情修正请求。未知参数会带 `field`（首个未知参数）与 `details.unknown_arguments`（全部未知参数）。
- `PATH_OUTSIDE_VAULT`：路径越出 vault 根目录，或指向被忽略/不允许的位置；改用 vault 相对路径或稳定 ID。
- `NOT_FOUND`：笔记 ID/路径、密钥条目或文件夹不存在；密钥库未初始化时也可能返回此码。
- `AMBIGUOUS_ID`：多篇笔记声明同一稳定 ID；不要猜测目标。
- `TARGET_EXISTS`：目标路径、文件夹名或密钥条目已存在。
- `REVISION_CONFLICT`：读取的是旧版本，写入时文件已变化；重新读取当前笔记，合并意图后用当前 `revision` 重试，不能原样重放旧修订。
- `BUSY`：另一进程短暂持有 vault 锁或索引锁；退避后重试，不要删除锁文件或绕过并发控制。
- `LEASE_HELD`：其他写者持有未过期的任务租约；等待过期、携带有效令牌或由人工接管。
- `LEASE_LOST`：租约令牌已过期、被释放或被人工操作撤销；重新读取并重新申请，不复用旧令牌。
- `INDEX_UNAVAILABLE`：派生索引缺失、损坏或被占用且无法完成重建；先重试，仍失败时运行 `vein reindex` 重建派生缓存，不改写 Markdown。
- `READ_ONLY`：端点未开启所需权限，或缺少密钥库配置；查看端点权限，只开启完成任务所需能力。
- `INTERNAL`：文件系统错误或其他非业务错误；不要自动重试可能重复写入的请求。

## retryable 的边界

只有 `REVISION_CONFLICT`、`LEASE_HELD`、`BUSY`、`INDEX_UNAVAILABLE` 四类在 MCP 中标记 `retryable: true`；即使可重试，也必须先按 `hint` 修正（例如版本冲突先重读）。权限错误、参数错误和 `preview_token` 问题为 `false`。权限错误（如 `READ_ONLY`）的 `hint` 只要求用户调整权限或停止，不会建议改用 CLI 或直接改文件绕过。

`READ_ONLY` 的 `details.reason` 常为 `permission_disabled`，带 `details.required_permission`（`create`/`modify`/`delete`/`encrypt`）、`details.permissions`（当前已授予列表）和 `details.tool`。密钥库未初始化时秘密工具返回 `NOT_FOUND`（`details.reason = "secret_keystore_not_initialized"`），提示由桌面端或本地 CLI 初始化。

## 来源

依据仓库 `docs/ERROR_CODES.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/ARCHITECTURE.md` 与 `crates/vein-cli/src/main.rs`（基线提交 `b491699`）整理。
