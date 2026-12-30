# 调试诊断日志

知脉提供一个**仅开发构建可用**的结构化诊断日志，用于观察索引增量应用、搜索、写入同步、ID 缓存、桌面启动/按需读取、CLI 命令与 MCP 工具调用的耗时和规模。它不是面向最终用户的遥测，默认关闭，发布构建会编译移除，不影响笔记行为、权限或错误结果。

## 启用与关闭

仅当构建开启 `debug_assertions`（`cargo run`、`cargo test` 等 debug 构建）时，才会读取以下环境变量：

```powershell
# 写入 JSON Lines 文件（文件不存在会创建；父目录必须已存在）
$env:VEIN_DIAGNOSTICS_FILE = "E:\temp\vein-debug.jsonl"
cargo run -p vein-cli -- --vault "<ABSOLUTE_VAULT_PATH>" search "测试"
Remove-Item Env:VEIN_DIAGNOSTICS_FILE
```

```sh
# 写到 stderr（不污染 MCP stdio 的 stdout）
VEIN_DIAGNOSTICS=1 cargo run -p vein-cli -- --help
```

- `VEIN_DIAGNOSTICS_FILE` 优先于 `VEIN_DIAGNOSTICS`；两者都未设置或文件无法打开时静默关闭，不报错、不改业务结果。
- 接受的真值为 `1`、`true`、`yes`、`on`（忽略大小写）；其他值视为关闭。
- 每个进程首次记录时决定输出目标，之后不会在进程中途重新读取环境变量；需要更换路径时重启进程。
- 写入使用追加模式；多个进程写同一文件时各写整行。跨进程的全局行顺序以时间戳与 PID 为准，不保证严格顺序。日志路径不要放在 vault 内，避免被扫描或误提交。
- **发布构建（`debug_assertions` 关闭，例如 `cargo build --release`）不包含启用入口**：即使设置了上述环境变量也不会创建日志文件或输出诊断事件。普通源码构建的 `vein --version` 与打包构建的版本说明见 [CLI_REFERENCE.md](CLI_REFERENCE.md)。

手动核对发布构建不落盘示例：

```powershell
cargo build --release -p vein-cli
$env:VEIN_DIAGNOSTICS_FILE = "$env:TEMP\vein-release-debug-check.jsonl"
.\target\release\vein.exe --help | Out-Null
Test-Path $env:VEIN_DIAGNOSTICS_FILE   # 应为 False
Remove-Item Env:VEIN_DIAGNOSTICS_FILE
```

## 输出格式与隐私边界

每行是一条 JSON 对象：

```json
{"ts":"2026-12-31T01:00:00.000Z","pid":12345,"event":"core.search","elapsed_ms":3.120,"hits":2,"omitted_expired":0,"omitted_inactive":0,"omitted_untrusted":0,"stale_snapshot":false}
```

- `ts` 为 UTC RFC 3339 毫秒时间，`pid` 为进程 ID，`event` 为编译期静态事件名。
- 字段值只允许：无符号计数、字节数、有限毫秒数、布尔值、编译期静态代码字符串（如错误码、命令类别、固定 actor 类别）。API 不接受任意 `String`，也不读取环境变量值、文件路径、笔记标题/正文、查询文本、稳定 ID、密钥库内容、令牌、PEM 或密文作为字段。
- 启用或关闭日志不改变返回码、写入结果、顺序或权限判断；写入失败被忽略。
- 不要把该文件与第三方 DLP 混为一谈：它受限于上述值类型设计，日志访问本身仍应按本机敏感运行信息保护，并仅写入仓库外或临时目录的受控位置。
- 完整事件数据可能包含规模/时间等性能概况，但不会包含秘密的明文、Base64 形式、PEM 内容或笔记正文；因此无法用 canary 从诊断日志中回显秘密。安全测试的 never-leak 扫描范围与限制见 [TESTING.md](TESTING.md)。

## 事件表

`core.*` 事件只在对应操作成功返回后记录；`cli.command` 与 `mcp.tool` 在已解析/分发的调用返回时记录，并用 `ok` 区分成功或失败（记录失败不会改变原有返回码或错误输出）。未注册的 MCP 工具名映射为静态代码 `unknown`，不会记录原始工具名。计时为墙钟时间，不能替代专业 CPU profiler。

| 事件 | 主要字段 | 含义 |
|---|---|---|
| `core.reconcile` | `elapsed_ms`、`changed`、`rebuilt`、`read_files`、`skipped_reads`、`upserts`、`deletes`、`strict_hash` | 全量对账/显式刷新的扫描与增量索引结果 |
| `core.pending` | `elapsed_ms`、`changed`、`applied`、`remaining`、`read_files`、`rebuilt` | 写入待处理变更日志的实际应用 |
| `core.search` | `elapsed_ms`、`hits`、`omitted_expired`、`omitted_inactive`、`omitted_untrusted`、`stale_snapshot` | 查询执行耗时与省略/快照情况 |
| `core.create` | `elapsed_ms`、`actor`、`created`、`idempotent_replay` | 新建笔记总耗时（含写后索引尝试）与幂等重放 |
| `core.write_sync` | `elapsed_ms`、`deferred` | 写后尝试应用待处理索引是否成功或被推迟 |
| `core.refresh` | `elapsed_ms`、`changed`、`rebuilt`、`read_files`、`skipped_reads`、`upserts`、`deletes`、`strict_hash` | 显式 `refresh_index` / `reconcile` / `reconcile_strict` 路径的结果（全量扫描但只增量写索引） |
| `desktop.bootstrap` | `elapsed_ms`、`notes`、`payload_bytes`、`content_bytes`、`body_reads` | 桌面后端启动元数据载荷的耗时与大小（不包含 WebView 渲染） |
| `desktop.read_note` | `elapsed_ms`、`markdown_bytes`、`content_loaded` | 桌面端打开/读取单篇笔记正文 |
| `mcp.tool` | `tool`、`elapsed_ms`、`ok` | 一次已分发的 MCP 工具调用（成功或失败）；`tool` 为已注册工具名或 `unknown` 静态代码 |
| `cli.command` | `command`、`elapsed_ms`、`ok` | 一次已解析 CLI 子命令的耗时与成败；`--help`/`--version` 不进入子命令，不记录 |

示例分析：将 JSON Lines 导入任意 JSON 处理工具后，可按 `event`、`tool`/`command` 聚合耗时和规模；不要将日志提交到 Git，不要把它与真实笔记库放在同一目录，也不要在公开 Issue 中附带含本机路径的日志。发布前的 HTTP 长稳使用独立的 CSV/内存采样入口，见 [TESTING.md](TESTING.md)。

## 代码位置与验证

实现位于 [crates/vein-core/src/diagnostics.rs](../crates/vein-core/src/diagnostics.rs)，调用点保持在业务边界；新增事件必须遵守静态名称与窄值类型约束，不接收用户内容。单元测试验证禁用 sink 时不写文件、文件 sink 输出可解析 JSON 且字段类型符合约束。独立本地冒烟 `RUN-DIAG-02`（见 [execution_results.csv](../tests/qa/execution_results.csv) 与 [诊断验证记录](../tests/qa/evidence/diagnostics-verification-postreview.log)）验证 debug CLI 的环境变量文件/stderr 开关、合成 canary 与笔记标题/vault 路径不进入日志，以及 release 二进制带同样环境变量执行真实 `init/create/list/search` 后不创建文件、不输出诊断事件。修改该能力时同步更新本文与 [SECURITY.md](../SECURITY.md)。
