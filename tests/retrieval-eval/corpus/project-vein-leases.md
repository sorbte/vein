## 任务租约是什么

租约是可选、按笔记 ID 的 TTL 记录，保存在 `<vault>/.vein/leases/`，由时间惰性判定过期。它只用于同机协作的 AI 写者，不阻塞人工/GUI 写入；存在未过期租约时，来自 MCP 的修改必须带当前 `lease_token`，否则返回 `LEASE_HELD`；错误、过期或已撤销的 token 返回 `LEASE_LOST`。

租约不替代 `expected_revision`：即使持有有效租约，写入仍要满足 revision 检查。

## 操作与默认值

`vein_lease` MCP 工具需要端点启用 `modify` 权限。`action=acquire` 返回不透明 `lease_token`、fencing 与 `expires_at`；`renew` 延长、`release` 释放，两者必须带当前 `lease_token`。默认 TTL 为 600 秒，可配置，也可由工具的 `ttl_seconds` 覆盖。CLI 也提供 `lease` 子命令；成功回执不含租约令牌，顶层返回令牌。

## 令牌何时失效

- 租约过期；
- 主动 `release`；
- 人工保存、接管（takeover）、删除或移动笔记会使旧 token 失效，必要时写 `.revoked` 标记；
- 桌面端「接管 AI 租约」会立即让旧 AI 令牌失效，后续 AI 写入需要重新取得租约或使用新 revision。

## 与并发/幂等的关系

`LEASE_HELD` 与 `LEASE_LOST` 在 CLI 中退出码都为 `6`。MCP 仅 `LEASE_HELD` 属于四类可重试错误之一（`retryable: true`），仍需按提示等到过期、携带有效 token 或请人工接管；`LEASE_LOST` 不标记为可重试，应重新读取并重新申请租约，不要复用旧令牌。`vein_lease` 的输入 schema 中 `renew`/`release` 条件必填 `lease_token`；未知参数或缺失字段返回 `INVALID_INPUT`。

人工编辑不会被租约阻塞；如果 AI 与人工同时改同一篇，仍由 vault 写锁、revision 与原子写入保证检测与冲突处理，不能把租约当作跨设备锁。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/USER_GUIDE.md` 与 `docs/ERROR_CODES.md`（基线提交 `b491699`）整理。
