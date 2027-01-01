# 测试与验收

本文说明知脉（Vein）的测试范围、如何运行、如何记录，以及最终发布前的长稳门槛。测试不替代安全审查；所有行为变更仍需按 [CONTRIBUTING.md](../CONTRIBUTING.md) 验证、提交并审查。

## 1. 原则与记录

- **目标和标注先固定，结果后记录。** 能力矩阵、检索问题的预期目标、语料来源和验收口径在执行前写入仓库；跑完后只追加/更新独立结果记录和证据，不改目标或标注来迎合结果。检索标注的冻结哈希见 [tests/retrieval-eval/labels-freeze.json](../tests/retrieval-eval/labels-freeze.json)。
- **预期基线只作参考，不是门槛。** 能力矩阵每行均为 `baseline_mode=reference_only` 与 `baseline_is_gate=false`。通过与否只来自功能、安全、并发与恢复等验收条件；检索 Hit@3/MRR 或性能基线的下降用于分析和报告，不自动作为测试失败门槛。
- **真实执行、可复现、可追溯。** 未运行的平台/项目如实记为 `not_run` 并说明原因；不伪造结果、不弱化断言。测试只使用临时 vault、合成 canary、固定来源的公开论文，不读取用户真实笔记或凭据。
- **记录机器可读。** 能力范围和目标在 [tests/qa/capability_matrix.csv](../tests/qa/capability_matrix.csv)，实际执行与指标在 [tests/qa/execution_results.csv](../tests/qa/execution_results.csv)，证据摘要在 [tests/qa/evidence/](../tests/qa/evidence/)，详细说明见 [tests/qa/README.md](../tests/qa/README.md)。

## 2. 测试范围

### 2.1 代码与交互回归

| 层次 | 范围与关键场景 | 入口 |
|---|---|---|
| Rust 单元与集成 | 领域模型、frontmatter `schema` 版本与非法/未来版本拒写、存储/锁/租约/乐观并发与幂等、索引/增量待处理队列/崩溃恢复、搜索过滤与遮罩、加密秘密/密钥库/恢复备份、CLI 命令与 stdio MCP、MCP 协议/权限/HTTP/TLS、运行时导出/巡检/监听/HTTP 宿主、桌面后端与保存信任语义 | `cargo test --workspace --all-targets --locked -- --test-threads=1` |
| 前端纯逻辑 | 图谱、布局、笔记样式、权限映射、写权限、反向链接、链接编辑、加密字段 Markdown、富文本行内净化与往返、块级呈现记忆、待清理队列、桌面按需正文状态、界面语言偏好与英文词典（占位符、文件夹显示名）等 19 个 `.test.ts` | [DEVELOPMENT.md §前端纯逻辑测试](DEVELOPMENT.md#前端纯逻辑测试) |
| 前端真实浏览器交互 | Chrome 无头 + DevTools 协议下的块编辑/阅读、富文本工具栏/取色器/列表/行高、行内代码与胶囊点击边界、链接与 IME、加密字段显示/复制/移除/导出、书库/弹窗/设置/权限、界面语言切换与持久化/非法值修复、启动页、通知、更新与按需正文加载后的界面状态 | `pnpm build && pnpm test:ui`（`crates/vein-desktop`） |
| 桌面后端数据流 | bootstrap 只返回元数据、打开时读取正文与 revision、保存前正文保护、链接/图谱按需获取、1k/10k 启动基准、跨进程/版本冲突 | `cargo test -p vein-desktop --all-targets --locked -- --test-threads=1`；`cargo run --release -p vein-desktop --example bootstrap_bench -- 1000 10000` |

### 2.2 能力矩阵与安全模拟

固定矩阵共 27 行、16 列，覆盖以下域（完整目标/验收条件以 CSV 为准）：

- 测试资产元数据：两份 CSV 可被标准 CSV 解析器读取、冻结标志与结果引用一致。
- 检索质量：引用固定检索评测（不重复实现、不设阈值门槛）以及默认搜索过滤/省略计数/并发快照警告。
- 索引与重建：全量重建、显式增量刷新、外部编辑对账、索引缓存与搜索不出现秘密明文/密文。
- 笔记操作：创建/读取/更新/删除预览与幂等、乐观并发、租约、文件夹、备份与崩溃恢复。
- 加密秘密（新增能力）：password / API key / private-key 三类秘密在 Markdown 仅保存密文引用，明文、Base64、PEM、payload 不出现在 vault/cache、`vein_read`/搜索/列表/反链/图谱/doctor JSON、CLI/MCP 错误与 stdout/stderr。
- 账户密码登录：使用 `用户名:密码` 形式的 `kind=password` 秘密，通过 `vein_secret_use` 注入 `Authorization`。修复后，`header_prefix: "Basic "` 会对含冒号的原始凭据按 RFC 7617 做标准 Base64；不含冒号的预编码凭据原样发送以保留兼容。回环标准 Basic 服务对正确凭据返回 200，并故意回显 header/明文/URL 编码形式；工具响应只能含遮蔽后的内容，`secret_returned=false`、`redacted=true`。
- PEM 私钥：多行 PEM 可以加密/解密/更新/轮换/导出导入并逐字节保持；不允许注入 HTTP Header（含控制字符时在发请求前拒绝，不泄漏内容）。
- 权限与 Agent 模拟：stdio 默认只读/授权组合、HTTP 默认只读/错误令牌 401、权限拒绝不绕过；按真实 AI 客户端流程调用 `tools/list`、`prompts/get skill`、检索/读取/列表/反链、秘密元数据、未知参数错误与显式授权 reveal，对所有返回文本递归扫描 canary，密文引用按语义允许，明文只能通过显式授权路径返回。
- 跨平台与长稳：Windows 本机实际执行 + Linux/macOS/Windows CI 能力工作流；短时 HTTP smoke 与最终发布前 8 小时长稳分开记录。

实际结果以 [execution_results.csv](../tests/qa/execution_results.csv) 为准；其中 `passed`、`failed`、`not_run` 均如实保留，详细运行环境、命令、指标与证据路径在同一行。矩阵冻结后新增的开发诊断日志（见 [DIAGNOSTICS.md](DIAGNOSTICS.md)）不改动固定目标；其“默认关闭/发布移除/不记录敏感数据”由独立测试与发布构建冒烟验证，记录在 [DIAGNOSTICS.md](DIAGNOSTICS.md) 与执行结果补充行。

### 2.3 检索质量评测

固定评测集位于 [tests/retrieval-eval/](../tests/retrieval-eval/README.md)：

- **37 篇受管笔记语料**：25 篇真实 arXiv 论文（23 篇 CC BY 4.0 保存摘要 + 精选正文节选 + 结论；2 篇非 CC-BY 全文许可仅保存摘要与元数据，不复制受限全文）与 12 篇基于当前仓库文档/源码整理的项目笔记。每篇的来源、作者、年份、URL、许可证据、采集日期与正文 SHA-256 记录在 [SOURCES.md](../tests/retrieval-eval/SOURCES.md) 与 manifest。
- **50 个固定问题**，预期目标以 `|` 分隔，第一个为主目标；类别覆盖 RAG 检索（8）、加密/TLS/密钥（7）、认证与访问（5）、备份恢复（4）、缓存/索引/数据库（8）、Agent 安全（6）、Vein 项目文档（12）；语言模式覆盖中英混写（20）、跨语言（13）、英文（9）、错误码（6）、中文改写（2）。
- **冻结标注**：`questions.csv` SHA-256 `e4401ebcd829277656e877b2dea98633fdcc840ecf856fd15bd67bb41a25a470`，冻结时间 2026-12-30T16:26:53.991Z，基线提交 `b491699`；脚本每次运行前校验，拒绝覆盖已有结果文件（除非显式允许）。
- **参考基线（b491699 的 CLI 快照，仅参考，非门槛）**：Top-1 47/50 = 0.94，Hit@3 49/50 = 0.98，MRR 0.96；主目标口径相同。语言模式 Top-1：跨语言 10/13 = 0.769，其余 1.00；类别 Hit@3：备份恢复 3/4 = 0.75，其余 1.00。
- **最终集成复测（同样仅参考，非门槛）**：2026-12-30T19:32:17Z 完成 `RUN-EVAL-FINAL-02`（独立审查修复后的最终二进制）；最终 release CLI `0.2.0-preview.12`（SHA-256 `c050ec9be0b469fe7d13fc9679d5d9c252b03436804c00a06b0d041fc8c34c8e`）在同一冻结标注与语料上 37/37 导入可见性通过，Top1 47/50 = 0.94、Hit@3 49/50 = 0.98、MRR 0.96；与基线逐题对比 improved 0、regressed 0、unchanged 50、missing 0。结果见 [tests/retrieval-eval/results/](../tests/retrieval-eval/results/) 的 `final-20261230-postreview-*`，证据见 [execution_results.csv](../tests/qa/execution_results.csv) 与 [eval-final-postreview-20261230.log](../tests/qa/evidence/eval-final-postreview-20261230.log)。`exit=0` 只表示评测完成，命中率/基线差值不参与测试通过判定。
- **失配与解释**：q24（中文问 Kintsugi 去中心化密钥恢复）因目标只有英文摘要且 Top3 全为中文项目文档而未进前 3；q11/q33 在跨语言同主题竞争中排第 2。整体高分受语料规模小、领域集中与术语重叠影响，不能据此断言无需语义/跨语言增强；当前未改任何检索排序或引入嵌入模型，是否引入由后续更大规模评测决定。

运行（Node 24 标准库、无需 `npm install`）：

```sh
node scripts/eval-retrieval.mjs
node scripts/eval-retrieval.mjs --bin "<VEIN_BIN>" --output-dir "<TEMP_OUT>" \
  --compare-baseline tests/retrieval-eval/results/baseline-summary.json
```

脚本成功退出码不因命中率或相对基线的变化而失败；只有输入/标注篡改/执行错误返回非零。结果 CSV/JSON 默认写入 `tests/retrieval-eval/results/`（按时间戳命名，不覆盖基线）。

### 2.4 性能测量

- **检索与新建（`vein-core`）**：在 1,000 与 10,000 篇合成真实 Markdown 文件上记录 search、reconcile、create（普通/幂等/重放）等中位数与 p95。本轮同机 release 参考数据见下表。
- **桌面启动（`vein-desktop`）**：1,000 与 10,000 篇真实文件构成的测试 vault，测量 bootstrap、folders、首次单篇读取、序列化载荷与堆/进程内存。该基准测真实 Rust 后端，不含 WebView 渲染，不冒充完整 GUI 冷启动；真实 Chrome UI 回归覆盖按需加载交互。可复现入口：`cargo run --release -p vein-desktop --example bootstrap_bench -- 1000 10000`。

> 本节记录的是本轮同机参考数据；不把中位数/内存数值当作绝对门槛，也不把桌面后端基准表述成真实 GUI 实测。

**检索与新建（Windows 11，Intel i7-11700 8c/16t，Rust 1.100.1，release；1k 为 21 个样本、10k 为 11 个样本；合成真实 Markdown 库）：**

| 操作（`service.*`） | 1k 修复前 p50 / p95 | 1k 修复后 p50 / p95 | 10k 修复前 p50 / p95 | 10k 修复后 p50 / p95 |
|---|---:|---:|---:|---:|
| 搜索（宽泛查询，无变化） | 22.0 / 27.1 ms | 5.7 / 6.2 ms | 120.7 / 138.2 ms | 18.9 / 25.2 ms |
| 搜索（短语，无变化） | 21.4 / 24.2 ms | 6.1 / 7.3 ms | 127.4 / 138.4 ms | 16.3 / 20.1 ms |
| 写入后的搜索 | 34.2 / 42.8 ms | 25.3 / 29.8 ms | 119.8 / 136.5 ms | 28.6 / 36.7 ms |
| 新建（不带幂等键） | 101.1 / 115.2 ms | 69.5 / 81.1 ms | 313.6 / 360.0 ms | 99.6 / 114.8 ms |
| 新建（带幂等键，首次） | 218.0 / 333.2 ms | 92.1 / 122.9 ms | 1,444.6 / 1,488.4 ms | 121.4 / 132.4 ms |
| 幂等重放 | 30.3 / 37.0 ms | 0.8 / 0.9 ms | 126.8 / 152.2 ms | 1.5 / 1.7 ms |
| 冷缓存首次新建 | 226.5 ms | 93.0 ms | 1,686.3 ms | 429.5 ms |
| 显式全量对账（无变化） | 15.5 / 20.3 ms | 17.1 / 22.7 ms | 97.9 / 106.4 ms | 108.4 / 133.7 ms |

解释：普通搜索现在直接读取已提交索引的生成快照，不再在每次查询前扫描全库（纯 `search` 的 10k 中位数由约 121 ms 降到 19 ms）；写入与显式刷新只消费待处理变更日志中的路径。新建路径不再为检查新 ID/幂等键读取全库，带幂等键的新建在 10k 上由约 1.44 s 降到约 0.12 s。显式全量对账本身仍会扫描元数据，因新增待处理记录/操作开销略有上升（约 98→108 ms，仅参考）。quality 锚点 18/18、Top-1 12/12、MRR 1.0 保持不变。检索质量最终以固定真实语料评测的参考基线为准，速度优化不应改变已冻结标注下的命中语义。

**桌面后端（Windows 11，release，合成真实 Markdown 文件约 4.4 KiB/篇，1k 约 4.3 MiB、10k 约 43.1 MiB 正文；同一数据与构建方式下前后对比）：**

| 指标 | 修复前 1k | 修复后 1k | 修复前 10k | 修复后 10k |
|---|---:|---:|---:|---:|
| `bootstrap` 时间 | 820.4 ms | 304.2 ms | 8,174.4 ms | 1,605.0 ms |
| bootstrap JSON 载荷 | 4,712.9 KiB | 777.1 KiB | 47,111.0 KiB | 7,752.7 KiB |
| 启动（open + bootstrap + folders） | 961.6 ms | 701.3 ms | 9,747.3 ms | 2,976.3 ms |
| 堆峰值（bootstrap 后） | 83.8 MiB | 2.1 MiB | 271.0 MiB | 22.1 MiB |
| RSS 峰值（bootstrap 后） | 98.0 MiB | 15.2 MiB | 294.0 MiB | 35.7 MiB |
| 首次按需读取正文 | 129.8 ms（按 id） | 1.1 ms（带 path hint）；348.7 ms（按 id） | 1,402.0 ms（按 id） | 0.7 ms（带 path hint）；1,809.2 ms（按 id） |

修复后把索引/图谱/搜索移出启动路径；打开设置的数据页或首次使用索引/图谱/搜索时才会按需计算（实测 1k 约 1.2 s、10k 约 5.2 s，10k 堆峰值约 265 MiB / RSS 约 281 MiB）。按 id 读取或首篇之后的首次保存仍可能触发 core 的 id 缓存建设（10k 按 id 读取约 1.8 s）；path hint 打开已避免该成本。这些是桌面 Rust 后端的测量，不含 WebView 渲染，也不是内存泄漏结论。修复前基准取自 core 尚未重构的状态，修复后受并行 core 改动影响；对比只作参考。

> 审查后续修复：按 id 的写操作（`update`/`verify`/`trust`/`move`/`delete`/租约）曾误用按 manifest 构造的派生目录，导致外部新增或复制的笔记在未显式刷新时被漏掉或歧义未被拒绝；已恢复为源目录校验的 `IdPathCache` 路径，并补了两个回归测试（见 `RUN-SUITE-05`）。上面的性能表测的是搜索与新建路径，`create` 的目录快照查找未改；本轮没有对上述按 id 写操作做前后吞吐复测，也不据此声称其性能。

### 2.5 长稳与 HTTP 浸泡

入口由 [scripts/soak-http.mjs](../scripts/soak-http.mjs) 包装 ignored 测试 `crates/vein-mcp/tests/qa_http_soak.rs`。它启动真实 `HttpServerHandle`（回环、合成 Bearer 令牌、只读权限），并发发送 `ping`、`tools/list`、`vein_search`、`vein_read`，校验 HTTP 状态与 JSON-RPC 响应。

- CSV 列：`timestamp,elapsed_s,requests,errors,latency_ms_p50,latency_ms_p95,live_bytes,peak_bytes,rss_bytes,threads,handles_or_fds,max_in_flight,concurrency,interval_ms,note`。
- 内存：进程内计数分配器记录 live/peak heap（跨平台主判据）；OS RSS、线程与句柄/fd 尽力采集（Linux `/proc`、macOS `ps`/`/dev/fd`、Windows `Get-Process`）。
- 增长判定：warmup（20% 时长，2–30 秒）后相对首个样本增长超过 `VEIN_SOAK_MAX_GROWTH_BYTES`（默认 32 MiB），或连续 `VEIN_SOAK_GROWTH_WINDOW`（默认 5）个采样点每次增长 ≥ `VEIN_SOAK_GROWTH_STEP_BYTES`（默认 256 KiB）且累计 ≥ `VEIN_SOAK_GROWTH_MIN_BYTES`（默认 2 MiB）时，写入 `STOP:<原因>`、停止负载并非零退出；请求错误超过 `VEIN_SOAK_MAX_ERRORS`（默认 0）也失败。
- 短时冒烟（约 20 秒，3 平台 CI 中为 10 秒）：真实结果为 **1,364 请求、0 错误、p50≈3 ms、p95≈6–12 ms、live heap 稳定约 34.7 MiB、final growth 0**；证据 [soak-smoke CSV](../tests/qa/evidence/soak-smoke-20261230T165356Z.csv)。短时 smoke 不等于 8 小时通过。
- **8 小时在最终发布候选/发布前验收阶段由用户显式触发**，不在普通 CI 中运行，也不作为默认开发检查；包装脚本需 `--confirm-long`。本次为控制日志体积，按用户要求每 60 秒采样（脚本默认 1000 ms，可通过 `--sample-ms` 调整）：

  ```sh
  node scripts/soak-http.mjs --seconds 28800 --concurrency 2 --interval-ms 50 \
    --sample-ms 60000 --locked --out <仓库外目录>/soak-8h.csv --confirm-long
  ```

  出现任何持续增长或错误时立即停止并保留证据（CSV/日志），定位并修复分配或句柄来源后**从头重跑**，不能续跑失败记录或把部分时长计作通过；只有无 `STOP` 行、无错误、CSV 完整且资源无持续增长，才可作为发布前验收证据。结果写入发布记录，不把本轮短时冒烟写成 8 小时。
- **本轮实际完成并满足验收条件（`RUN-SOAK-8H-02`）**：2026-12-30T23:28:57Z 开始、2026-12-31T07:28:56Z 完成（北京时间 2026-12-31 07:28:57–15:28:56），最终工作树 `e8274cf`，Windows 11 x64、rustc 1.100.1，按包装脚本的 debug 测试构建执行上述 `--sample-ms 60000 --locked --confirm-long` 命令（输出在仓库外）。CSV 数据 481 行（不含表头）= 1 warmup + 479 sample + 1 complete；测试结束 `elapsed_s=28800.037`（测试运行器 `finished in 28800.67s`），累计 **1,069,094 请求、0 错误、无 `STOP`**，`exit_code=0`、`1 passed / 0 failed`。post-warmup 基线堆 34,782,649 B，最终堆 34,137,466 B，`final_growth_bytes=0`；期间最小/最大堆 34,765,541–35,171,157 B（最大较基线 +388,508 B，远低于 32 MiB 阈值且未持续增长），峰值堆 53,922,828 B；结束时 RSS 46,526,464 B、线程 14、句柄 145。证据：[soak-8h CSV](../tests/qa/evidence/soak-8h-20261230T232701Z.csv)（SHA-256 `08157aa2…a51005e`）、[脱敏日志](../tests/qa/evidence/soak-8h-20261230T232701Z.log)（SHA-256 `2fcfa2d5…b561a3`），完整记录见 [execution_results.csv](../tests/qa/execution_results.csv) 的 `RUN-SOAK-8H-02`。
- 边界说明：这次是用户要求的只读 HTTP MCP 8 小时长稳（debug 测试构建、本地 Windows），不包含桌面 GUI、全产品驻留或原生 WebView/DPAPI；正式发布前发布流程仍应在最终候选产物上确认是否需要复跑并完成发布签认。此前一次 2,391 秒的中断运行以及两次构建环境失败（未进入测试、没有 CSV）均不计为通过；最终从零重跑得到上面的完整结果。

### 2.6 本轮测试限制

- 本机环境为 Windows；Linux 与 macOS 的能力/安全测试由 [.github/workflows/capabilities.yml](../.github/workflows/capabilities.yml) 在三平台运行。最终推送 `6ec33f7` 的真实 GitHub Actions 结果：CI 8/8 jobs、Capabilities QA 3/3 jobs 均成功（详见 [execution_results.csv](../tests/qa/execution_results.csv) 的 `RUN-CI-REMOTE-02/03` 与 [远端结果摘要](../tests/qa/evidence/ci-remote-6ec33f7-summary.log)）；这包含三平台 Rust、前端、CLI 轻量包构建/冒烟和 10 秒 smoke，不等于 8h 长稳。桌面 GUI 的原生 WebView/DPAPI 手工验收、Linux/macOS 真实桌面体验与 Windows 同等覆盖仍未在本轮完成。
- 8 小时只读 HTTP MCP 长稳已按 `RUN-SOAK-8H-02` 上述条件完成；桌面 GUI 长时间驻留、原生 WebView/DPAPI 与全产品泄漏观察仍未完成，不能由本次测试替代。
- `vein secret show` 的成功交互路径需要真实 TTY；自动化覆盖非交互拒绝、core 解密与显式授权 `vein_secret_reveal` 路径。
- 论文中 2 篇因非 CC-BY 全文许可只保存摘要，问答信息量受限；项目笔记为对仓库文档/源码的独立整理，未来产品行为变化需更新语料并重新冻结标注/基线。
- 诊断日志只在开发构建启用；发布构建的关闭与不落盘由发布构建冒烟验证，对桌面真实 GUI 日志的自动化覆盖有限。

## 3. 一键运行与记录

```sh
# 核心/CLI/MCP 测试与详细能力；CI 也运行同一命令
cargo test -p vein-core -p vein-cli -p vein-mcp --all-targets --locked -- --test-threads=1

# 安全模拟
cargo test -p vein-cli --test qa_security --locked -- --test-threads=1
cargo test -p vein-mcp --test qa_security --locked -- --test-threads=1

# 20 秒 HTTP 冒烟（真实回环服务；非 8 小时）
node scripts/soak-http.mjs --seconds 20 --concurrency 2 --interval-ms 25 \
  --out tests/qa/evidence/soak-smoke-<utc>.csv

# 固定检索评测（基线仅参考）
node scripts/eval-retrieval.mjs
```

每次实际执行按 [tests/qa/README.md](../tests/qa/README.md) 的列约定追加到 `execution_results.csv`，并在 `evidence/` 保留日志/CSV 摘要；不要回写 `capability_matrix.csv` 的 `target`、`fixed_annotation`、`expected_baseline` 或 `baseline_is_gate`。目标、标注或语料若因真实产品变化确需更新，须作为新的可审查变更重新冻结并重新记录基线，不能把旧结果改写成新目标的结果。
