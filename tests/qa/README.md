# 能力与安全 QA 资产（tests/qa）

本目录是预览仓库能力验收的固定范围、模拟测试与长稳入口。它不替代既有单元/集成测试。
QA 工作流阶段只在该目录和专属测试/脚本内工作，不改产品源码、顶层文档或版本，也不提交/发布；
固定矩阵冻结后的最终守卫、诊断事件、全量回归与证据追加由 lead 集成，提交/推送由 lead 执行。
最终结果以 `execution_results.csv`、本文件的结果摘要与实际 CI 记录为准。

## 文件

| 文件 | 作用 |
|---|---|
| `capability_matrix.csv` | **先固定的目标矩阵**：范围、能力、目标、验收口径、固定标注、参考基线（`reference_only`）、`baseline_is_gate=false`、平台/CI 覆盖、执行入口与结果引用组。共 27 行、16 列。 |
| `execution_results.csv` | **实际执行记录**（独立于目标矩阵）：日期（UTC）、环境、运行时 commit、用例组、命令、真实结果、指标、证据/日志引用与备注。失败或未运行都如实记录；不回写目标矩阵。 |
| `evidence/` | 本轮实际运行生成的日志摘要、短时 soak CSV，以及完整 8h soak 的脱敏 CSV/日志副本；文件内不写本机用户名或绝对仓库路径。 |
| `../../crates/vein-cli/tests/qa_security.rs` | 隔离的 CLI + stdio MCP 安全模拟（真实 `vein` 子进程）。 |
| `../../crates/vein-mcp/tests/qa_security.rs` | 隔离的 MCP 协议工具 + 真实回环 HTTP 传输安全模拟（进程内公共 API）。 |
| `../../crates/vein-mcp/tests/qa_http_soak.rs` | 默认 `#[ignore]` 的真实 HTTP MCP 长稳入口（短时 smoke 与最终发布前 8h 共用）。 |
| `../../scripts/soak-http.mjs` | 长稳入口的跨平台包装/说明脚本；拒绝超过 10 分钟但未显式 `--confirm-long` 的运行。 |
| `../../.github/workflows/capabilities.yml` | 能力 CI：三平台运行能力/安全/秘密/HTTP 测试与 10s soak smoke；不跑 8h、不跑桌面 GUI、不发布。 |

## 不可变标注与基线口径

- `capability_matrix.csv` 在开始执行前固定；**跑分/测试之后不得按结果改写目标、标注或验收口径**。
- 矩阵每行 `baseline_mode=reference_only` 且 `baseline_is_gate=false`。`expected_baseline`
  只说明参考来源（例如任务 6 的固定检索评测结果、任务 3 的桌面实测、或 N/A），
  **不是通过门槛**；断言失败只来自本行 `acceptance_criteria` 的功能/安全条件。
- 检索质量引用任务 6 的固定语料、50 个问题与冻结标注（`tests/retrieval-eval/questions.csv`、
  `labels-freeze.json`、`corpus/manifest.json`）及其评测结果；本任务不重复实现检索评测，
  也不把 Hit@3/MRR 阈值写进 CI 或本目录测试。
- 环境/证据引用不放进矩阵的目标或标注列，只放 `execution_results.csv` 的 `evidence_ref`、
  `metrics` 与 `notes`。证据记录的是实际输出/退出码，未运行就写 `not_run` 并说明原因。

## 能力矩阵覆盖（27 行）

- 测试资产：`META-01`（CSV 可解析与基线标志）。
- 检索质量：`RQ-01`（引用任务 6 固定评测，不设门槛）、`RQ-02`（默认过滤/省略/索引警告，既有测试）。
- 索引/重建/增量：`IDX-01`（全量重建/状态）、`IDX-02`（增量/外部编辑对账）、`IDX-03`（秘密不入索引/缓存/搜索）。
- 笔记 CRUD/乐观并发/租约/删除预览：`NOTE-01`..`NOTE-03`；文件夹：`NOTE-04`；备份/恢复与崩溃：`NOTE-05`。
- 密钥库备份/恢复/轮换与多行 PEM 往返：`BK-01`。
- 加密秘密新增能力：`SEC-01`（password/api-key/private-key）、`SEC-02`（`用户名:密码` + HTTP Basic）、
  `SEC-03`（多行 PEM 加解密/更新/轮换/导出导入）、`SEC-04`（HTTP header 注入拒绝）、
  `SEC-05`（密钥库/元数据只读）、`SEC-06`（stdio 只读默认与独立 encrypt/modify）、
  `SEC-07`（HTTP 默认只读/401/授权路径）、`SEC-08`（Agent 流程全输出扫描）、
  `SEC-09`（CLI/MCP stderr/stdout 扫描；无专用调试日志时的口径）、`SEC-10`（runtime HTML 导出，既有测试）。
- 跨平台/CI：`PLAT-01`（Windows 本机真实执行）、`PLAT-02`（capabilities.yml；已在最终 6ec33f7 的三平台运行中通过，见 `RUN-CI-REMOTE-03`）。
- 长稳：`SOAK-01`（短时 smoke）、`SOAK-02`（最终发布前 8h；固定矩阵保留冻结时的“本轮不运行”目标，冻结后按用户显式要求在 `e8274cf` 完成 `RUN-SOAK-8H-02`，见下文）。
- 桌面启动与长稳：`DESK-01`（引用任务 3/其他工作流，预留；本任务不启动 GUI）。

## 运行方法

### 新增安全模拟测试

在仓库根目录执行（Windows 上本地真实运行；Linux/macOS 由 CI 运行同一命令）：

```sh
cargo test -p vein-cli --test qa_security -- --test-threads=1
cargo test -p vein-mcp --test qa_security -- --test-threads=1
```

测试只使用 `tempfile` 临时目录和固定合成 canary（账户/密码、API Key、多行 PEM 私钥字符串），
不会读取或写入真实用户的 vault、配置、密钥库或任何真实凭据；测试进程结束自动清理临时目录。
回环 HTTP 测试服务是本测试文件内的 TCP 测试替身，不是产品功能，也不访问外网。

固定断言要点：

- 三类秘密经 CLI `secret add --kind password|api-key|private-key` 写入后，Markdown 只含
  `[显示文本](vein-secret:<payload>)` 行内密文字段；**明文、标准 Base64、PEM 内容与密文 payload**
  不出现在 Markdown 明文区、vault/config/cache 文件、公开搜索/read/secret list/backlinks/graph/doctor JSON、
  CLI stdout/stderr 及普通错误中。`vein_read` 的 JSON/文本会返回行内密文引用（设计语义），
  显式 `vein_secret_reveal` 才会返回对应明文。
- `vein_secret_use` 以 `header_prefix: "Basic "` 注入 `用户名:密码` 秘密：当 `Authorization` 头
  且前缀为 `Basic`（忽略大小写）时，含 `:` 的原始秘密按 RFC 7617 标准 Base64 编码后发送；不含 `:`
  的已预编码秘密原样发送（兼容）。两个独立用例分别覆盖原始 `用户名:密码` 与预编码秘密；
  本地回环服务校验 `Authorization: Basic <base64>` 后返回 200，并故意回显 header、明文与 URL
  编码形式；工具只返回遮蔽后的响应（`secret_returned=false`、`redacted=true`），错误与 stderr 不反射。
- 多行 PEM 私钥不能注入 HTTP header；`header_prefix` 含 CR/LF、`header` 为 `Host` 都在发请求前
  返回 `INVALID_INPUT`，回环监听在拒绝后没有新连接。
- 未授权路径：stdio 默认仅 `create+modify`（无 `encrypt`），全部秘密工具返回 `READ_ONLY`
  （`required_permission=encrypt`）；开启 `encrypt` 但无 `modify` 时 `vein_secret_update` 返回
  `required_permission=modify`；HTTP 默认 `NONE`（只读），无/错 token 返回 401；所有未授权响应扫描无 canary。
- Agent 常见流程：`tools/list`（当前 18 个只读/写/秘密工具）→ `prompts/get skill` →
  `vein_search` → `vein_read` → `vein_folders`/`vein_list`/`vein_backlinks` →
  `vein_secret_list` → 未知参数错误 → 显式授权 `vein_secret_reveal`。所有返回文本递归取字符串
  （含未转义多行文本）并同时扫描紧凑 JSON，覆盖明文、标准 Base64、URL 编码、PEM 内容与密文 payload。
- 未知参数（如 `vein_read` 同时传 `id` 与 `path`、`vein_secret_list`/`vein_secret_reveal` 的未知参数）
  按既有 `INVALID_INPUT` 契约返回，不静默忽略，不把 payload/明文回显到错误里。
- 日志：当前安全/QA 测试不启用诊断开关，捕获并扫描每个 CLI/MCP 子进程的 stdout/stderr、HTTP/MCP 响应与错误文本。
  矩阵冻结后 lead 新增了仅 debug 编译保留的结构化诊断模块（见 `docs/DIAGNOSTICS.md`；`VEIN_DIAGNOSTICS=1` 输出到 stderr，
  `VEIN_DIAGNOSTICS_FILE=<path>` 追加 JSONL；发布构建编译移除、默认关闭），并已接入索引/查询/写入/桌面/CLI/MCP 事件。
  所有事件只允许计数、字节、耗时、布尔与编译期静态代码字段，不接受正文、查询、路径、令牌、密码、PEM 或密文，故无法携带 canary；
  诊断启用与发布排除由 lead 的独立测试/发布冒烟覆盖（见执行结果补充行），不改变已冻结的 `SEC-09` 目标。
  未来若扩展字段类型或新增日志，仍须按同一 never-leak canary 口径补测；桌面 GUI 日志不在本目录自动化范围（见 `DESK-01`）。
- `vein secret show` 在非交互管道/重定向下被拒绝（stdout 为空、stderr 无明文）；交互式 TTY 成功路径
  不在自动化测试内（Windows 测试无 PTY），其解密正确性由 core `SecretStore` 与显式授权
  `vein_secret_reveal` 路径覆盖。
- 多行 PEM：core `SecretStore` 解密、MCP `vein_secret_update` 重加密、`rotate_master_key`、
  `export_backup`（口令≥12 字符、PBKDF2-HMAC-SHA256 600,000 次、ChaCha20-Poly1305）→
  `import_backup` 到新配置目录后仍逐字节等于最新 PEM；轮换与导入不改写 Markdown；错误口令在创建
  新密钥库前拒绝且不泄漏。

### 既有能力/安全测试（由 CI 同一命令覆盖）

```sh
cargo test -p vein-core -p vein-cli -p vein-mcp --all-targets --locked -- --test-threads=1
```

该命令覆盖既有 `secret_cli`、`secret_tools`、`protocol`、`http_transport`、`http_hosting`
（运行 `vein-runtime` 时属另一命令）、索引/缓存/服务/并发/删除/文件夹/恢复等测试，并编译默认忽略的
`qa_http_soak`。`cargo test -p vein-runtime --test export_html -- --test-threads=1` 用于既有导出测试。

### 短时 HTTP 长稳 smoke（本轮实际执行，10–30 秒）

```sh
# 直接运行 ignored 入口（默认写 target/qa-soak/soak-<unix>.csv）
VEIN_SOAK_SECONDS=20 cargo test -p vein-mcp --test qa_http_soak -- --ignored --nocapture
# 或通过包装脚本（默认 15s；--out 相对仓库根目录）
node scripts/soak-http.mjs --seconds 20 --concurrency 2 --interval-ms 25 \
  --out tests/qa/evidence/soak-smoke-<utc>.csv
```

本轮短时 smoke 的实际数值与证据只能以 `execution_results.csv` 的 `RES-SMOKE` 行与本目录
`evidence/` 下的 CSV/日志为准；**短时 smoke 通过不等于 8 小时通过**。

### 最终发布前 8 小时 HTTP 长稳（本轮已按用户要求执行）

仅按用户显式要求在最终发布前验收阶段执行；不在普通 CI、不作为默认开发检查运行：

```sh
node scripts/soak-http.mjs --seconds 28800 --concurrency 2 --interval-ms 50 \
  --sample-ms 60000 --locked --out <发布产物或仓库外目录>/soak-8h.csv --confirm-long
# 或（直接改走 release 测试构建时同样显式设置 60 秒采样）：
VEIN_SOAK_SECONDS=28800 VEIN_SOAK_CONCURRENCY=2 VEIN_SOAK_INTERVAL_MS=50 \
VEIN_SOAK_SAMPLE_MS=60000 VEIN_SOAK_CSV=<...>/soak-8h.csv \
  cargo test --release -p vein-mcp --test qa_http_soak --locked -- --ignored --nocapture
```

**8h 流程**：① 在专用终端/机器上显式触发（`VEIN_SOAK_SECONDS=28800`，包装脚本需 `--confirm-long`）；
② 持续写入 CSV（`timestamp,elapsed_s,requests,errors,latency_ms_p50,latency_ms_p95,live_bytes,peak_bytes,rss_bytes,threads,handles_or_fds,max_in_flight,concurrency,interval_ms,note`），
每行 flush；③ 测试自带增长检测：warmup（默认时长 20%，夹在 2–30s）之后，live heap 相对首个
post-warmup 基准增长超过 `VEIN_SOAK_MAX_GROWTH_BYTES`（默认 32 MiB），或连续
`VEIN_SOAK_GROWTH_WINDOW`（默认 5）个采样点每次增长 ≥ `VEIN_SOAK_GROWTH_STEP_BYTES`（默认 256 KiB）
且累计 ≥ `VEIN_SOAK_GROWTH_MIN_BYTES`（默认 2 MiB），判定为持续增长：写入 `note=STOP:<原因>` 行、
停止负载、优雅关闭真实 HTTP 服务并 panic（进程退出码非 0）；请求错误数超过
`VEIN_SOAK_MAX_ERRORS`（默认 0）同样失败；④ **停止步骤**：一旦出现持续增长或异常，立即停止，
保留 CSV/日志，定位并修复分配来源，**从头重跑整个长稳**（不续跑失败运行）；⑤ 只有无 `STOP` 行、无错误、
CSV/证据完整且 live heap 无持续增长，才可作为最终发布前验收证据；⑥ 8h 结果写入发布记录，
不得把本轮短时 smoke 写成 8h。

**本轮实际结果（`RUN-SOAK-8H-02`，满足验收条件）**：2026-12-30T23:28:57Z 开始、2026-12-31T07:28:56Z 完成（北京时间 2026-12-31 07:28:57–15:28:56），最终工作树 `e8274cf`，Windows 11 x64、rustc 1.100.1，按包装脚本的 debug 测试构建执行上述 `--sample-ms 60000 --locked --confirm-long` 命令，输出在仓库外运行目录（`soak-8h-20261230T232701Z`）。CSV 数据 481 行（不含表头）= 1 warmup + 479 sample + 1 complete；`elapsed_s=28800.037`（测试运行器 `finished in 28800.67s`），累计 **1,069,094 请求、0 错误、无 `STOP`**，`exit_code=0`、`1 passed / 0 failed`。post-warmup 基线堆 34,782,649 B、最终堆 34,137,466 B、`final_growth_bytes=0`；期间最小/最大堆 34,765,541–35,171,157 B（最大较基线 +388,508 B，低于 32 MiB 阈值且未持续增长），峰值堆 53,922,828 B；结束时 RSS 46,526,464 B、线程 14、句柄 145。脱敏证据副本：[soak-8h CSV](evidence/soak-8h-20261230T232701Z.csv)、[soak-8h 日志](evidence/soak-8h-20261230T232701Z.log)；结果 CSV 追加 `RUN-SOAK-8H-02`（`RES-SOAK-8H-PASSED`）。

**固定矩阵与边界**：矩阵中的 `SOAK-02` 在冻结时仍为 `reserved` / `RES-SOAK-8H-NOT-RUN`，本任务不修改矩阵目标、标注或门槛，只在结果 CSV 追加执行行；证据来源列/`evidence_source` 的冻结文字不改写。本结果是本地 debug 测试入口、60 秒采样、只读 HTTP MCP 长稳；不包含桌面 GUI、原生 WebView/DPAPI 或全产品驻留，正式发布前仍需由发布流程在最终候选产物上确认是否复跑并签认。

**未计入通过的前序尝试**：`soak-8h-20261230T2152Z` 在 2,391 秒（87,665 请求、0 错误、无 `STOP`）按用户要求中断；`soak-8h-20261230T230453Z` 与 `soak-8h-20261230T230717Z` 在 C 依赖构建阶段因终端沙箱临时目录和工作区 `target` 继承权限失败而未进入测试、没有 CSV。上述尝试均不计通过（证据留在仓库外运行目录）；清理并修复构建 target 后，`soak-8h-20261230T232701Z` 从零完整运行并通过。

长稳入口的设计细节：

- 进程内启动真实 `vein_mcp::http::HttpServerHandle`（`127.0.0.1:0`，合成测试 bearer token，权限只读 NONE），
  经真实 TCP/HTTP 持续发送 `ping`、`tools/list`、`vein_search`、`vein_read` JSON-RPC 请求；
  每个请求校验 HTTP 200、JSON-RPC 版本、id、result 及工具内容（公开锚点可命中/可读）。
- 并发：`VEIN_SOAK_CONCURRENCY` 个工作线程各自顺序请求并带 `interval` 暂停，记录配置并发与实际
  `max_in_flight`；延迟为该采样窗口内的毫秒 p50/p95（nearest-rank）；不保留全量延迟数组以避免
  测试自身内存随请求数增长。
- 内存：`#[global_allocator]` 计数分配器真实记录整进程 `live_bytes`（已分配未释放）与 `peak_bytes`；
  OS 指标尽力采集（Linux `/proc/self/status` + `/proc/self/fd`；macOS `ps` + `/dev/fd`；
  Windows `powershell Get-Process` 的 WorkingSet64/Threads/HandleCount），每 ≥5 秒采样一次并复用最近值，
  不可用写空。跨平台主判定使用计数分配器的 live heap，不依赖 OS 采样成功。
- CSV 至少包含要求列；`requests`、`errors` 为累计值，`note` 为 `warmup`/`sample`/`STOP:<原因>`/
  `complete`/`stopped`。

## CI 设计（`.github/workflows/capabilities.yml`）

- 触发：`push` 到 `main`、`pull_request`、`workflow_dispatch`；`permissions: contents: read`；
  `concurrency` 按 ref 取消旧运行。
- `matrix.os`: `ubuntu-latest`、`windows-latest`、`macos-latest`；stable Rust；`Swatinem/rust-cache@v2`；
  checkout 时 `persist-credentials: false`。
- 步骤一（单行跨平台命令，默认 shell 在 Windows 为 pwsh、Linux/macOS 为 bash）：
  `cargo test -p vein-core -p vein-cli -p vein-mcp --all-targets --locked -- --test-threads=1`；
  包含新 `qa_security` 测试与既有 secret/HTTP/索引/操作测试；`qa_http_soak` 被编译但默认忽略不运行。
- 步骤二：10 秒短时 soak smoke（`VEIN_SOAK_SECONDS=10`，`--ignored --nocapture`），验证忽略入口在三个
  平台真实可用；不含 8h、不含桌面 GUI、不发布、不提交/写仓库（CSV 默认在 gitignored 的 `target/qa-soak/`）。
- QA 工作流执行时只在本机验证了命令与结构；推送 `main` 后由真实 GitHub Actions 三平台运行。前序
  `287a997`、`2f67c3d`、`8afab94` 的失败/取消促成了三项修复：Rust 1.101 的 desktop Clippy 新 lint、
  Linux 下 soak 测试的未使用导入、Windows 临时路径别名导致的 CLI smoke 误报比较。最终 `6ec33f7` 的 CI
  （8/8 jobs）与 Capabilities QA（3/3 jobs）均 completed/success；见 `RUN-CI-REMOTE-02/03`、
  `evidence/ci-remote-6ec33f7-summary.log` 与 Actions 页面。不把先前排队/取消/失败或未完成写成通过。

## 未覆盖/预留/阻塞

- **桌面启动与长稳**（`DESK-01`）：桌面 GUI 冷启动、1k/10k 内存/正文按需加载由任务 3 与桌面测试/发布流程
  负责；本任务未启动 GUI，未读取真实桌面配置或日志，相关数值只作 reference_only 引用。
- **HTML 导出的行内字段**：既有 `export_html` 测试覆盖旧式围栏不导出密文/明文；行内加密字段在 HTML
  导出中只保留显示文本由运行时/桌面实现与 SECURITY 文档约定，本任务受写入范围限制未新增 vein-runtime
  测试（`SEC-10` 标注为 `existing_test_partial`，不声称已新增验证）。
- **检索评测**：由任务 6 的固定语料/问题/标注与评测结果负责；本任务只引用，不重复实现、不设门槛。
- **8 小时长稳**：固定矩阵冻结时 `SOAK-02` 为预留；冻结后已按用户要求完成 `RUN-SOAK-8H-02`（本地只读 HTTP MCP、debug 测试构建、60 秒采样），结果与边界见上文及 `docs/TESTING.md` 2.5。前序中断/构建失败尝试不计通过；桌面 GUI/原生 WebView/全产品驻留长稳仍未完成。
- **`vein secret show` 交互成功路径**：需要真实 TTY；自动化只验证非交互拒绝、core 解密与显式
  `vein_secret_reveal` 路径。
- **诊断日志**：固定矩阵冻结时无专用日志；冻结后 lead 新增并接入 debug-only 诊断模块（默认关闭、发布编译移除、窄值类型），由 `docs/DIAGNOSTICS.md` 和独立验证覆盖；未改变固定矩阵目标/标注，也不把桌面 GUI 日志计入自动化覆盖。
- Linux/macOS/Windows 的三平台 CI 已由最终 `6ec33f7` 的 Actions 实际验证（`RUN-CI-REMOTE-02/03`）；
  真实桌面原生 GUI/WebView/DPAPI 与长稳仍属于未完成的手工/发布前验收，Windows 本地的实际覆盖见
  `execution_results.csv`。

## 读取结果

`execution_results.csv` 列：
`run_id,run_group,date_utc,environment,commit_at_run,case_ids,command,actual_result,metrics,evidence_ref,notes`。
`run_group` 通常对应 `capability_matrix.csv` 的 `result_ref`（分号分隔多个组）；冻结后追加的补充结果行可使用独立实际结果组标签（如 `RES-SOAK-8H-PASSED`、`RES-DIAG`、`RES-LINT`、`RES-CI-REMOTE`），不要求矩阵已有同名引用，也不回写矩阵。`actual_result` 仅使用
`passed`/`failed`/`not_run`/`completed`/`external_reference` 等真实状态；任务 6 的检索基线由外部任务产生，本表以
`external_reference` 引用且不当作门槛。详细指标与日志摘要放在 `metrics`/`evidence_ref`/`notes`，
不修改矩阵中的目标与标注。`date_utc` 为证据落盘/记录时间（UTC）；并行任务持续提交时
`commit_at_run` 以运行时 HEAD 加 `-dirty` 记录工作区含未提交改动。

## 最终结果摘要（独立审查修复后；完整明细见 execution_results.csv）

- 独立审查复现并修复了一个写路径回归：按 id 的写操作曾误用 manifest 派生目录，使外部复制出的重复 id
  未被拒绝并改写其中一篇。现在 `update`/`verify`/`trust`/`move`/`delete`/租约 全部回到 `IdPathCache`
  的源目录校验；新增 `service_notes` 两项回归测试（外部重复 id 阻断写入、移除重复后可写；外部唯一新 id
  无需刷新即可按 id 写入）。以下最终行是修复后的有效结果；修复前的 `RUN-SUITE-04`、`RUN-RUNTIME-01`、
  `RUN-DESKTOP-02`、`RUN-DIAG-01`、`RUN-CLI-PKG-01`、`RUN-EVAL-FINAL-01` 保留为历史记录，不再作为最终结果。
  `RUN-FRONTEND-01` 验证的是其后未再改动的前端源码与测试，仍有效。
- 审查后另有三次 CI 兼容修复（`2f67c3d`、`8afab94`、`6ec33f7`）：移除 desktop BOM 前缀剥离前多余的
  `.as_slice()`、ignored soak 测试改用全限定 `std::process::Command`、smoke-cli 的 Windows 路径比较规范化。
  它们只涉及对应的 lint/条件编译/冒烟脚本，不改变产品行为或 CLI 包内容。本机双工具链 Clippy 见
  `RUN-LINT-01`（1.101.0 与 1.100.1 均 exit 0）；最终 `6ec33f7` 的 CI/Capabilities 三平台结果见
  `RUN-CI-REMOTE-02/03`，其中三平台 CLI 包构建与冒烟、两个 Linux Rust、Windows Rust、macOS Rust 和前端全部成功；
  修复后的最终桌面定向复跑为 `RUN-DESKTOP-04`。
- 最终 core/CLI/MCP 干净串行全量（`RUN-SUITE-05`，`--all-targets --locked`，26 targets）：
  **231 passed / 0 failed / 1 ignored**（`qa_http_soak` 默认忽略未运行），其中 core 140、CLI 42、MCP 49；
  `service_notes` 10/10、`frontmatter_format` 12/12、`incremental_index` 4/4、`secrets` 14/14、`search_cache` 10/10；
  证据 `evidence/final-core-cli-mcp-postreview-20261230.log`。该本地运行早于三次 CI 兼容提交；它们不改
  core/CLI/MCP 库代码（soak 仅改 ignored 测试内的命令调用写法），最终源码由 `RUN-CI-REMOTE-02/03` 在三平台
  实际执行完整 core/CLI/MCP 测试与 10 秒 smoke。此前 `RUN-SUITE-01` 的 2 个 `crash_recovery` 失败
  （已由 perf-core 修复，定向 `RUN-CRASH-RERUN-01` 7/7 通过）与 `RUN-SUITE-02` 的并发构建 `os error 32`
  环境失败均保留在结果 CSV，未被抹去。
- 全 workspace 单命令尝试（`RUN-WORKSPACE-01`，修复前代码，且修复不改该测试前提）在 desktop lib 的既有
  Windows symlink 权限测试 `failed_copy_removes_partial_target_and_leaves_source` 处以 OS 1314 失败并停止：
  到停止前 278 passed / 1 failed / 1 ignored。**不把它记为 workspace 通过**；修复后也未再以单命令重跑
  workspace（避免把分开运行伪装成单命令通过）。修复后的其余目标为 `RUN-RUNTIME-02` **108 passed**、
  `RUN-DESKTOP-04` **127 passed / 0 failed / 1 ignored / 1 environment-filtered**（显式过滤上述 symlink
  权限测试，未声称通过）；连同 `RUN-SUITE-05`，最终分项合计 **466 passed / 0 failed / 2 ignored / 1 environment-filtered**。
  证据分别为 `evidence/final-workspace-20261230.log`、`evidence/final-runtime-postreview-20261230.log`、
  `evidence/final-desktop-ci-fix-20261230.log`。
- 安全模拟（Windows 真实运行）：CLI `qa_security` **5 passed / 0 failed**、MCP `qa_security`
  **2 passed / 0 failed**；既有 `secret_cli` 3/3、`secret_tools` 9/9、`http_transport` 12/12、
  `http_hosting` 8/8、`export_html` 5/5 通过。Basic auth 的原始 `用户名:密码` 与预编码秘密两条
  路径均在 lead 修复后通过；测试只使用合成 canary 与临时目录。
- 最终开发诊断模块独立验证（`RUN-DIAG-02`，修复后重建的 debug/release 二进制）：debug JSONL 8 行/8 条合法 JSON，事件覆盖 `cli.command`、
  `core.create`、`core.write_sync`、`core.search`、`core.pending`；字段仅时间/进程号/静态事件及窄值类型；
  合成 canary、笔记标题、vault/cache 路径均未出现；`VEIN_DIAGNOSTICS=1` 的 stderr 不污染 stdout；
  release 构建的 `init/create/list/search` 带两种环境变量均退出 0 且**不创建日志文件、不输出事件**。
  证据 `evidence/diagnostics-verification-postreview.log`；原始 debug JSONL 留在仓库外，未提交。
- 最终前端验证（`RUN-FRONTEND-01`）：`pnpm typecheck`、`pnpm build`、16 个纯逻辑文件 **116/116**、无头真实 Chrome UI
  **48/48** 全部通过（合计 164/164，0 失败/跳过），证据 `evidence/frontend-verification-20261230.log`；
  这是 Chrome + mock Tauri，不是原生 WebView/DPAPI 手工验收。
- 最终 CLI 轻量包（`RUN-CLI-PKG-02`，仅 Windows 本机，修复后重建）：`vein-cli-0.2.0-preview.12-windows-x64.zip`
  为 15,652,194 字节，二进制 SHA-256 `c050ec9be0b469fe7d13fc9679d5d9c252b03436804c00a06b0d041fc8c34c8e`，
  `--version` 为 `vein 0.2.0-preview.12`；
  解包冒烟验证二进制/许可/README/release.json/SHA256SUMS 且无桌面文件，命令覆盖 init、config、create、list、
  index refresh、folders、doctor、secret list、setup（--print 与 claude-desktop）全部通过；证据
  `evidence/cli-package-build-postreview-20261230.log`、`evidence/cli-package-smoke-postreview-20261230.log`。归档位于忽略的
  `target/release-artifacts/`，未提交、未发布。最终 `6ec33f7` 的远端 CI 已在本机之外实际完成 Windows、
  Linux、macOS 三个轻量包构建与冒烟（3/3 success，`RUN-CI-REMOTE-02`）；修复 Windows 路径比较后的
  smoke-cli 同时通过远端 Windows job；未发布任何包。
- 最终检索复测（`RUN-EVAL-FINAL-02`，仅参考、非门槛）：审查修复后的 release CLI 在 37 篇/50 题/冻结标注上
  37/37 导入可见性通过，Top1 47/50、Hit@3 49/50、MRR 0.96，与 `b491699` 基线逐题比较
  improved 0、regressed 0、unchanged 50；结果文件为 `tests/retrieval-eval/results/final-20261230-postreview-*`，
  证据 `evidence/eval-final-postreview-20261230.log`。任务 6 的基线记录保留为 `external_reference`；
  评测完成不当作质量门槛通过/失败。桌面 1k/10k 数据是桌面工作流的真实 Rust 后端基准（见
  `docs/TESTING.md §2.4`），不是原生 GUI 冷启动，也未由 QA 工作流重新测量。
- 短时 HTTP 长稳 smoke（`RUN-SMOKE-01`，20s，只读 HTTP 路径，未经过本次修复的按 id 写路径，未重跑）：**1364 requests / 0 errors / p50≈2.3–4.2ms /
  p95≈5.8–12.5ms / live heap 约 34.1–35.0MB 稳定（final_growth=0）/ peak 53.9MB / RSS 63.95→65.86MB /
  threads 21→20 / handles 145→144**；证据 `evidence/soak-smoke-20261230T165356Z.csv` 与 `.log`。
  **这是 20 秒 smoke，不是 8 小时通过**；RSS 小幅上升来自分配器/运行时保留，活堆未持续增长。
  最终 `6ec33f7` 的远端 Capabilities QA 另在三平台各实际执行 10 秒 smoke（`RUN-CI-REMOTE-03`），全部成功。
- 完整 8 小时只读 HTTP MCP 长稳（`RUN-SOAK-8H-02`，用户显式要求，冻结矩阵后追加）：**实测 28,800.037 秒、CSV 数据 481 行、1,069,094 请求、0 错误、无 `STOP`、`exit_code=0`、`final_growth_bytes=0`，满足验收条件**；证据 `evidence/soak-8h-20261230T232701Z.csv` 与脱敏日志 `.log`，详见上文。
- 未运行（CSV 标记 `not_run`）：桌面原生 GUI/启动/长稳、`vein secret show` 的交互 TTY
  成功路径；任务 6 检索基线与最终复测均只作参考。最终远端 `RUN-CI-REMOTE-02/03` 均已成功；先前
  `52785922447`、`52825172431`、`52827015193`、`52827671896` 的失败/取消及修复过程保留在 GitHub；
  相关本地失败/修复记录在结果 CSV，不把未完成写成通过。
