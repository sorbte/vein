# 错误码与恢复

本文面向脚本、CI 和 AI 客户端集成方，说明命令行与 MCP 暴露的稳定错误码及建议的恢复动作。具体命令参数见 [CLI_REFERENCE.md](CLI_REFERENCE.md) 与 [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md)。

## 命令行退出码

命令行失败时向 stderr 输出 `error: <错误码>: <说明>`，并按错误类别返回退出码：

| 退出码 | 含义 |
|---|---|
| `0` | 命令成功 |
| `1` | `INTERNAL`：未归类的内部或文件系统失败 |
| `2` | `INVALID_INPUT` 或 `PATH_OUTSIDE_VAULT`：参数、日期、内容或路径不合法 |
| `3` | `NOT_FOUND`：笔记、文件夹、秘密或索引不存在 |
| `4` | `REVISION_CONFLICT`：笔记在读取后已被修改 |
| `5` | `BUSY`：笔记库或索引锁暂时不可用，可稍后重试 |
| `6` | `LEASE_HELD` 或 `LEASE_LOST`：另一个写者持有租约，或租约已失效 |
| `7` | `TARGET_EXISTS` 或 `AMBIGUOUS_ID`：目标已存在，或同一稳定 ID 对应多篇笔记 |
| `8` | `INDEX_UNAVAILABLE`：索引缓存损坏或无法读取/重建 |
| `9` | `READ_ONLY`：当前端点未授予所需能力 |

## 稳定错误码

| 错误码 | 常见原因 | 建议动作 |
|---|---|---|
| `INVALID_INPUT` | 必填字段缺失、类型不对、互斥参数同时出现、未知参数、非法日期或文件夹名 | 按错误详情修正请求；不要把无效输入写入笔记 |
| `PATH_OUTSIDE_VAULT` | 传入的路径越出笔记库根目录或指向被忽略/不允许的位置 | 改用笔记库相对路径或稳定 ID |
| `NOT_FOUND` | 笔记 ID/路径、密钥条目或文件夹不存在；密钥库未初始化也可能使用此码 | 重新读取或列出可用目标；必要时先在本地初始化密钥库 |
| `AMBIGUOUS_ID` | 多篇笔记声明同一个稳定 ID | 人工检查并修正重复 ID，不要猜测目标 |
| `TARGET_EXISTS` | 目标路径、文件夹名或密钥条目已存在 | 换用新名称，或先读取再按 revision 更新 |
| `REVISION_CONFLICT` | 读取的是旧版本，写入时文件已变化 | 重新读取当前笔记，合并意图后用当前 `revision` 重试 |
| `BUSY` | 另一进程短暂持有笔记库锁或索引锁 | 退避后重试；不要删除锁文件或绕过并发控制 |
| `LEASE_HELD` | 其他写者持有未过期的任务租约 | 等待租约过期、携带有效租约令牌，或由人工接管 |
| `LEASE_LOST` | 租约令牌已过期、被释放或被人工操作撤销 | 重新读取并重新申请租约，不要复用旧令牌 |
| `INDEX_UNAVAILABLE` | 派生索引缺失、损坏或被占用且无法完成重建 | 先重试；仍失败时运行 `vein reindex` 重建派生缓存，不改写 Markdown |
| `READ_ONLY` | 端点未开启所需权限，或缺少密钥库配置 | 查看端点权限并只开启完成任务所需的能力 |
| `INTERNAL` | 文件系统错误、未预期失败或其他非业务错误 | 保留错误信息与复现步骤；不要自动重试可能重复写入的请求 |

### Frontmatter 版本问题

解析与诊断层还会用以下机读代号标记 `schema` 版本问题（它们不是 CLI 退出码类别；原始文件保持不变）：

- `MISSING_NOTE_SCHEMA`：未声明 `schema`，按未纳管 Markdown 处理；可人工 `vein adopt`，不会自动升级为 v1。
- `INVALID_NOTE_SCHEMA`：`schema` 不是 YAML 整数（例如字符串、布尔、空值、列表等）；不得改写。
- `UNSUPPORTED_NOTE_SCHEMA`：`schema` 是当前不支持的整数（如 `0`、负数或高于当前版本）；不得按 v1 读取或改写，`vein adopt` 返回 `INVALID_INPUT`。

完整迁移、回滚与兼容窗口见 [COMPATIBILITY.md](COMPATIBILITY.md)。

## MCP 错误对象

MCP 工具执行失败时返回 `isError: true`，并在 `structuredContent.error` 中保留稳定错误码及可用上下文：

- `code`、`message`：稳定错误码与说明。
- `current_revision`：仅在版本冲突时返回，供重新读取和重试。
- `expires_at`：仅在租约或限时操作相关错误时返回。
- `details`：结构化补充信息，例如 `field`、`reason`、`required_permission`、`permissions`、`tool`。
- `hint`、`retryable`、`field`：建议的下一步、是否可安全重试及应修改的字段。

仅 `REVISION_CONFLICT`、`LEASE_HELD`、`BUSY` 与 `INDEX_UNAVAILABLE` 会标记 `retryable: true`；版本冲突必须先重新读取，不能原样重放旧修订。权限不足返回 `READ_ONLY`，常见 `details.reason = "permission_disabled"`，并带有 `required_permission` 和当前 `permissions`。这类错误不会建议用 CLI 或直接改文件绕过权限。

## 删除与幂等

永久删除没有回收站或撤销。MCP 删除必须先经 `vein_delete_preview` 获取绑定目标与 revision 的短期 `preview_token`，并由用户明确确认后再调用 `vein_delete`；令牌不是人工同意。响应丢失时，使用相同目标、revision、`preview_token` 与 `idempotency_key` 重试；成功后的幂等重放会标明已删除。对象或 revision 已变化时必须重新预览并再次确认。

## 相关文档

- [数据格式与兼容承诺](COMPATIBILITY.md)
- [MCP 客户端接入](MCP_CLIENT_SETUP.md)
- [CLI 参考](CLI_REFERENCE.md)
