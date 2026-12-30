## 四个独立写权限

Vein 的 MCP 端点分别管理 `create`（创建）、`modify`（修改）、`delete`（删除）、`encrypt`（加密）四个权限，规范顺序为创建、修改、删除、加密。四项彼此独立、任意组合，没有前置依赖：只勾选「修改」不会自动补上「创建」，取消「创建」也不会清空其他项。全不选即只读。

读取与检索工具 `vein_search`、`vein_read`、`vein_folders` 始终允许，不需要任何写权限。

## 工具与权限映射

- 始终允许：`vein_search`、`vein_read`、`vein_folders`。
- `create`：`vein_create`。
- `modify`：`vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_lease`，以及还需要 `encrypt` 的 `vein_secret_update`。
- `delete`：`vein_delete_preview`、`vein_delete`；仍须先预览、取得用户明确确认，并满足 revision、租约和幂等约束。
- `encrypt`：`vein_secret_list`、`vein_secret_use`、`vein_secret_reveal`、`vein_secret_encrypt`、`vein_secret_update`。五个秘密工具都要求 `encrypt`；`vein_secret_update` 还要求 `modify`，先检查 `encrypt`，再检查 `modify`。

## 默认状态与旧配置迁移

stdio 默认关闭；启用后默认只授予「创建」「修改」，不授予「删除」或「加密」。HTTP 与 HTTPS 是两个独立端点，默认均关闭；各自开启后默认不授予任何权限（只读），可独立开启四项权限。「删除」与「加密」默认关闭，必须显式开启。

每个端点以权威 `permissions` 列表持久化。旧 `mode`/`write_mode` 档位、`write_enabled`、`allow_delete` 只用于迁移旧配置与输出保守兼容镜像，任何旧字段或旧预设都不会授予 `encrypt`；缺少 `permissions` 时，新的 stdio 默认 `["create","modify"]`、HTTP/HTTPS 为空集。旧 `read-write` + `allow_delete=true` 才迁移出删除权限，`allow_delete=true` 在非 `read-write` 下按失败关闭忽略；`write_enabled` 与 `write_mode` 冲突按只读失败关闭。旧版共用单张 `[http]` 表迁移时，旧共享令牌与写权限复制给两个端点，但旧 `allow_delete` 不被继承。

## READ_ONLY 权限错误

缺少所需权限时返回 `READ_ONLY`，`details.reason = "permission_disabled"`，并带：

- `details.required_permission`：`create`、`modify`、`delete` 或 `encrypt`；
- `details.permissions`：当前已授予权限列表；
- `details.tool`：被调用的工具名。

权限错误为 `retryable: false`，`hint` 只要求调整权限或停止，不会建议改用 CLI 或直接改文件绕过。权限检查优先于核心校验：只读端点上即使目标 ID 不存在，写工具也返回 `READ_ONLY`。

秘密工具还有密钥库条件：HTTP/HTTPS 端点未开启 `encrypt` 时（默认只读）全部秘密工具（包括 `vein_secret_list`）返回 `READ_ONLY`；未附加配置目录时返回 `READ_ONLY`（`details.reason = "secret_keystore_not_configured"`）；密钥库未初始化时，`vein_secret_list` 返回 `initialized=false, secrets=[]`，其余秘密工具返回 `NOT_FOUND`（`details.reason = "secret_keystore_not_initialized"`）。

## 来源

依据仓库 `docs/MCP_CLIENT_SETUP.md`、`docs/ARCHITECTURE.md`、`docs/ERROR_CODES.md`（基线提交 `b491699`）整理。
