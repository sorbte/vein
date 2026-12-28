# 架构

本文描述知脉（Vein）`0.1.0-preview.10` 的实现结构，以及维护本地优先、可迁移数据所需遵守的边界。它是当前实现的说明，不是早期设计目标或路线图；早期内部规格与过程记录未随公开仓库发布，说明见 [archive/README.md](archive/README.md)。

## 1. 目标与边界

知脉的核心约定是：

1. **Markdown 是唯一真源。** vault 内的 Markdown 文件（YAML frontmatter + 正文）与附件决定知识是什么；索引、链接图、反向链接和巡检结果都是可丢弃、可重建的派生数据。
2. **本地优先。** 笔记、设置与索引默认只在本机；不包含账户、云同步、跨设备协作或 CRDT。桌面端、CLI 与 MCP 只协调同一台机器上的同一物理 vault。
3. **写入不静默覆盖。** 所有写入经共享的 `vein-core::NoteService`，使用 vault 级锁、完整文件字节的 BLAKE3 `revision`、原子替换，以及可选的幂等键与任务租约。
4. **时间与信任可解释。** 日期是源数据，时效状态在读取时按 vault 时区计算；信任是带正文摘要的评审记录，与时效独立。它们不是防提示注入的硬性隔离。

明确不在当前范围内：云同步/多用户权限系统、跨设备同时写入与合并、移动端、向量检索、内置版本历史或回收站、静默自更新（不确认即安装或重启）、遥测、加密静态存储。删除是永久删除；归档（`status: archived`）只是知识状态。AI 访问默认关闭；MCP HTTP/HTTPS 默认只读。

## 2. 组件与进程模型

```text
                ┌─────────────────────────── vein-desktop ───────────────────────────┐
                │ React 19 + TypeScript UI（crates/vein-desktop/src）                  │
                │        │ Tauri invoke / events                                    │
                │ Tauri Rust 壳（src-tauri）：窗口、托盘、命令、DesktopBackend         │
                │        ├── vein-runtime：设置、HTTP/HTTPS MCP 托管、监听、巡检、通知、  │
                │        │                  开机自启、系统托盘驻留、HTML 导出              │
                │        └── vein-core：NoteService / 索引 / 链接图 / 锁 / 租约           │
                └──────────────────────────────────────────────────────────────────────┘
                ┌──────────────────┐   ┌─────────────────────────────────────────────┐
AI 客户端 ────► │ MCP stdio（vein）│──►│ vein-core::NoteService                      │
AI 客户端 ────► │ MCP HTTP(S)       │──►│ 同一套工具、权限、锁与 revision 语义         │
脚本/终端 ────► │ vein CLI          │──►│                                             │
                └──────────────────┘   └──────────────────┬──────────────────────────┘
                                                         │
                                    ┌────────────────────┴─────────────────────┐
                                    ▼                                          ▼
                            Markdown vault（真源）                    可重建缓存（用户缓存目录）
                            Markdown + YAML frontmatter              Tantivy 索引 / manifest / graph
```

- **桌面应用**是 Tauri 2 壳加 WebView 中的 React 前端，不是独立的 Web 服务。界面通过 Tauri 命令调用 Rust；`crates/vein-desktop/src/lib/backend.ts` 在 `isTauri()` 为真时调用原生后端，否则退化为仅内存的 Vite 界面演示（不写真实 vault，也不启动 HTTP 或巡检）。
- **`vein` CLI** 提供 `init`、`search`、`read`、`create`、`update`、`verify`、`trust`、`move`、`delete`、`adopt`、`lease`、`config`、`doctor`、`reindex`、`index status`、`graph`、`backlinks` 与 `mcp`（stdio）等子命令；定义见 [crates/vein-cli/src/main.rs](../crates/vein-cli/src/main.rs)。
- **MCP stdio** 由客户端启动 `vein mcp --vault <DIR>`，随 stdin EOF 退出；**MCP HTTP/HTTPS** 由桌面应用内的 `vein-runtime` 托管，不能在没有桌面进程时单独运行。二者都复用 [crates/vein-mcp/src/server.rs](../crates/vein-mcp/src/server.rs) 的消息处理与 [tools.rs](../crates/vein-mcp/src/tools.rs) 的工具实现。

## 3. 仓库结构

| 路径 | 职责 |
|---|---|
| [crates/vein-core/src/model.rs](../crates/vein-core/src/model.rs) | 元数据、状态、时效、信任评估与写入输入模型 |
| [crates/vein-core/src/markdown.rs](../crates/vein-core/src/markdown.rs) | frontmatter 解析/序列化；保留未知字段与换行风格 |
| [crates/vein-core/src/service.rs](../crates/vein-core/src/service.rs) | `NoteService`：初始化、读写、核实/信任、移动/删除、租约、搜索与索引入口 |
| [crates/vein-core/src/index.rs](../crates/vein-core/src/index.rs) | Tantivy 索引、generation/manifest/graph 缓存、对账与重建 |
| [crates/vein-core/src/links.rs](../crates/vein-core/src/links.rs) | 标准链接、wikilink、块引用、嵌入的解析与链接图/诊断 |
| [crates/vein-core/src/search.rs](../crates/vein-core/src/search.rs) | 查询构造、过滤、排序、片段与省略计数 |
| [crates/vein-core/src/doctor.rs](../crates/vein-core/src/doctor.rs) | 只读健康检查（笔记、链接、索引、租约、时效/信任） |
| [crates/vein-core/src/lock.rs](../crates/vein-core/src/lock.rs) / [lease.rs](../crates/vein-core/src/lease.rs) | 进程内 + 跨进程 vault 锁；任务级租约与撤销标记 |
| [crates/vein-mcp/src/](../crates/vein-mcp/src/) | 工具 schema、JSON-RPC、stdio 与 HTTP 传输 |
| [crates/vein-runtime/src/](../crates/vein-runtime/src/) | 桌面设置、HTTP 宿主、监听、巡检、通知、自启、导出 |
| [crates/vein-desktop/src/](../crates/vein-desktop/src/) | React 编辑器、书库、图谱、设置及其状态管理 |
| [crates/vein-desktop/src-tauri/src/](../crates/vein-desktop/src-tauri/src/) | Tauri 壳、`desktop_backend.rs`、`runtime_glue.rs`、参数与安全辅助 |
| [scripts/](../scripts/) | 版本校验、原生安装包构建与 Windows 便携包打包 |

Rust workspace 成员与共享版本见 [Cargo.toml](../Cargo.toml)；前端依赖与脚本见 [crates/vein-desktop/package.json](../crates/vein-desktop/package.json)。

## 4. Vault、Markdown 与链接

### 4.1 目录

```text
<vault>/
  .vein/
    config.toml               # 时区、默认复核策略、忽略路径、stdio 开关等
    locks/vault.lock          # 跨进程咨询锁（运行时状态，不备份）
    leases/                   # 租约记录与 .revoked 标记（运行时状态）
    idempotency/              # 创建/删除的幂等记录，不含正文
    desktop-welcome.done      # 桌面首次启动写入入门笔记后的标记
  notes/                      # 默认的新笔记位置；也可用其他子目录
  assets/                     # 可选附件
```

索引缓存**不在 vault 内**。默认根目录按平台取用户缓存（Windows `%LOCALAPPDATA%\vein\cache`，Linux `$XDG_CACHE_HOME/vein` 或 `~/.cache/vein`，macOS `~/Library/Caches/vein`），也可用 `--cache-dir` 或 `VEIN_CACHE_DIR` 覆盖。扫描 vault 时只看普通 `.md` 文件：跳过隐藏目录（包括 `.vein`）、符号链接和 `ignored_paths`，要求规范化后仍在 vault 根目录内。实现上按目录解析一次规范化路径并在该次扫描中复用，避免对每个文件重复解析；仍会跳过无法解析或不在规范根目录内的目录内容。

### 4.2 Frontmatter 与标识

一篇受管笔记有 `schema: 1`、稳定 ULID `id`（创建后不变）、`title`、`created_at`、`updated_at`，并可带 `summary`、`kind`（`knowledge` / `project` / `log`）、`status`（`active` / `deprecated` / `archived`）、`tags`、`aliases`、`applies_to`、`sources`、`superseded_by`、`verified_at`、`verified_by`（`human` / `ai`）、`verification_basis`、`review_after`、`expires_at`、`trust`、`origin` 以及信任评审字段。`request_id` 是内部创建幂等标记，不进入结构化响应，但会随完整 `raw` 原文返回。

- 日期字段为 `YYYY-MM-DD`；系统时间为 RFC 3339 UTC。按文本语义解析，不依赖 YAML 隐式类型。
- 未知的 frontmatter 字段在序列化时保留；YAML 注释和排版不保证保留。
- 无完整受管 frontmatter 的 Markdown 被视为**未纳管**：桌面书库会跳过并给出警告；可用人工 CLI `vein adopt <path>` 纳管。`adopt` 保留原文件全部文本为正文并分配新 id/系统字段；MCP 不提供纳管工具。
- `schema`、`id`、时间戳、核实与信任字段不能经普通 `vein_update` 改写；`verified_at` 只由创建声明或 `vein_verify` 改变，信任字段只由 `vein_trust` 或桌面信任操作改变。未知字段会保留。

### 4.3 链接

解析器支持：

- 标准 Markdown 相对链接 `[文字](notes/other.md#heading)`；
- `[[笔记]]`、`[[笔记|别名]]`、`[[笔记#标题]]`，按标题、别名或文件名解析，歧义时报告而不是静默选择；
- 块末尾的 `^block-id`（字母数字/连字符，单篇内唯一）与 `[[笔记#^block-id]]` 块引用；
- `![[笔记]]` / `![[笔记#^block-id]]` 嵌入。代码围栏和行内代码中的链接不参与解析。

链接、反向链接和三维图谱由源文件内容派生。移动笔记（`vein_move` 或 GUI 重命名）会保留稳定 id，在 vault 锁内移动文件，再尽力改写入站链接（标准链接、wikilink、块引用、嵌入）；跨多篇不是事务，结果以 `backlinks.updated/failed` 返回，失败不回滚移动。附件不随笔记移动；外部工具直接移动/改名产生的断链与相对附件问题由 `doctor` 报告。嵌入环、重复块 ID、歧义与缺失锚点都作为诊断记录。

## 5. 时效与信任

### 5.1 读取时计算的时效状态

`today` 取 vault 配置时区的当天日期。判定优先级从高到低（[model.rs](../crates/vein-core/src/model.rs) 的 `evaluate_freshness`）：

1. `inactive`：`status` 为 `archived`、`deprecated`，或 `superseded_by` 存在（原因 `archived` / `deprecated` / `superseded`）。
2. `expired`：`active` 且 `today > expires_at`。
3. `unverified`：没有 `verified_at`。
4. `review_due`：`today >= review_after`。
5. `fresh`：其余情况。

这些状态不写回 Markdown。普通编辑更新 `updated_at` 但不会推进 `verified_at`，也不重算 `review_after`；`vein_verify` 才写入核实日期、核实者与依据，并按显式日期/策略或 vault 默认策略计算复核日期。`review_policy` 与 `review_after` 互斥；`review_policy=none` 或 `review_after=null` 清除复核日期。若笔记已过期，核实必须同时给出未来 `expires_at` 或显式清空，否则仍会被判为过期。默认复核天数见 [config.rs](../crates/vein-core/src/config.rs)（normal 180、fast 90、slow 365 天，可配置）。

### 5.2 信任

- `vein_trust`（MCP 入口记为 AI）提升为 `trusted` 时必须给出非空 `basis`，同时记录评审时间、`trust_reviewed_by` 与当前正文的 BLAKE3 摘要；对非 `human` 来源的笔记，正文变化会清除或使评审失效，元数据变化不影响。人工创建的笔记按来源默认可信，普通正文编辑不会自动降级。`trusted=false` 清除评审并回到 `untrusted`。
- 人工创建的笔记（`origin: human`）默认可信，普通编辑不会降级；显式设为未信任后保持未信任。导入、扫描、AI 创建与旧的无来源笔记默认未信任，需要满足评审字段与摘要校验才有效可信。AI 不能通过 `vein_create` 声明自己为 human 来源。
- 默认搜索返回 `active`、未过期且有效 `trusted` 的命中；`include_expired`、`include_inactive`、`include_untrusted` 可分别放宽以用于复核，并在结果中带警告。`vein_read` 始终可读取这些笔记。`omitted_expired` / `omitted_inactive` / `omitted_untrusted` 报告被过滤掉的匹配数。
- `vein_verify` 与 `vein_trust` 独立：核实表示“在某日确认过”，信任表示“经过来源/质量评审”。二者都是声明或评审记录，不等于独立事实核查或安全认证，也不能阻止提示注入。

## 6. 索引、一致性与并发

### 6.1 缓存布局

```text
<cache-root>/<blake3(canonical-vault-path) 的前 32 位十六进制>/v2/
  CURRENT                 # 原子替换的文本指针，指向当前 generation
  gen-<ULID>/
    tantivy/              # Tantivy 索引
    manifest.json         # path → {id, size, mtime_ns, revision}
    graph.json            # 解析后的链接/块/标题与链接图缓存
```

`v2` 是当前索引格式版本。缓存不存在、版本不符或损坏时会在新 generation 构建，再原子切换 `CURRENT`，旧 generation 待清理。manifest 是文件对账快照；`search`、`doctor`、`reindex` 与 `index status` 使用它。缓存路径随 vault 的规范路径变化；移动 vault 后最多重新构建一次索引，不丢笔记。

### 6.2 写入、删除与移动

1. 取得 vault 锁（进程内 FIFO 公平互斥 + `<vault>/.vein/locks/vault.lock` 的跨进程咨询锁，默认等待 5 秒，超时报 `BUSY`）。同进程等待者按排队顺序获锁，减少持续读请求反复插队导致写者饥饿；跨进程文件锁仍是轮询式咨询锁，不提供跨进程公平性承诺。首次持锁会清理遗留的 `.vein-tmp-*` 临时文件。
2. 更新时读取当前完整文件字节，计算 `blake3:<hex>` 作为 `revision`，与调用方 `expected_revision` 比较；不一致返回 `REVISION_CONFLICT` 与当前 revision，不写入。AI 写入还会校验该笔记的有效租约。
3. 合并元数据与正文，校验输入并保留未知字段；对非 `human` 来源的笔记，正文变化时清除信任评审。
4. 写同目录临时文件、同步，再原子替换目标；Markdown 提交成功后才尝试更新索引。索引失败不撤销 Markdown，写入结果带 `index_deferred` 警告，由后续对账修复。
5. 删除时在锁内校验 revision、租约与 `idempotency_key`，通过 pending → unlink → completed 记录实现幂等重试；`.vein/idempotency/deletes.json` 不含正文。删除是永久删除，无回收站。
6. 移动在锁内原子完成并保留文件字节，再尽力更新入站链接；不会移动附件或目录。

任何进程都不能绕过同一套 `NoteService` 写入；外部编辑器不遵守锁与 revision，因此可能在竞争窗口中覆盖或造成冲突。知脉能检测 revision 与摘要变化并在 GUI 报冲突，但不能阻止所有外部竞争。

### 6.3 对账与搜索

- 每次 `search`、`doctor`、`graph`/反向链接或写入后尝试同步时，将对磁盘与 manifest 对比：`size`/`mtime_ns` 未变走快速跳过；变化则重新读取并比较内容哈希；新增/删除/变更路径在同一个 Tantivy 提交中 delete-term 后 add，再原子写 manifest。`doctor --check`（CLI `--check`）强制对每个 Markdown 计算哈希，用于不信任 mtime 的场景。按 id 读取只访问源文件与租约，不触发索引对账。
- 对账仍逐个文件读取元数据以发现不经过应用的外部修改；目录级规范化缓存只减少重复的路径解析，不会跳过文件枚举、`size`/`mtime_ns` 比较或必要的哈希校验。Windows 上对账枚举把目录遍历与文件大小/`mtime` 读取合并为一次 `FindFirstFileW` 遍历（遇到重解析点回退到符号链接/规范路径检查），其他平台等价回退为路径枚举后逐个 `stat`。父目录规范化、临时文件与锁文件处理均不改变上文“仅普通 `.md` 且在 vault 根目录内”的扫描边界。
- `doctor` 是按路径流式读取的：每篇笔记读取后立即提取诊断图所需的 `SourceDoc`、trust/新鲜度与附件检查结果，只保留紧凑的路径/ID/替代指针，不把整库 `LoadedNote`（原始字节、解析副本和正文）同时常驻。全量重建索引时，`graph.json` 直接借用现有 sources/graph 序列化而不整份克隆，并在索引提交后先释放文档数据再做图缓存编码。
- 解析失败的笔记不阻塞其他文件；链接图会随目标集合变化重建派生解析结果。索引以 vault 相对 POSIX 路径为主键；id 重复时按 id 读取返回 `AMBIGUOUS_ID`，doctor 报告重复。
- 全文索引使用 `tantivy-jieba` 的中文分词器与独立代码分词器；`query` 文本不会作为原始 Tantivy QueryParser 表达式执行。搜索先按标题/别名/标签/摘要/正文/代码词项加权和标签、类型、时效、信任过滤，再回到源文件校验并生成结果与警告。读取正文从不依赖索引副本。
- 搜索的候选快照与返回的元数据/片段可能因并发写入而略有先后；应用以读到的源文件重新计算状态，并在结果中说明变化。

### 6.4 租约

租约是可选的、按笔记 id 的 TTL 记录，保存在 `.vein/leases/`，由时间惰性判定过期；它只用于同机协作的 AI 写者，不阻塞人工/GUI 写入。存在未过期租约时，来自 MCP 的修改必须带当前 `lease_token`，否则 `LEASE_HELD`；错误/过期/已撤销 token 返回 `LEASE_LOST`。人工保存、接管、删除或移动会使旧 token 失效（必要时写 `.revoked` 标记）；租约不替代 `expected_revision`。默认 TTL 600 秒，可配置或由工具的 `ttl_seconds` 覆盖。

## 7. MCP

- **入口**：stdio 默认关闭；HTTP/HTTPS 默认关闭、只读。stdio 模式可为 `read-only` / `create-only` / `read-write`；HTTP/HTTPS 共用 Bearer 令牌和一个写入开关（只读或读写）。两者共享 9 个工具：`vein_search`、`vein_read`、`vein_create`、`vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_delete`、`vein_lease`。
- **传输**：stdio 为按行 JSON-RPC 2.0，stdout 只写响应；HTTP/HTTPS 为无状态 Streamable HTTP 子集，单端点 `POST /mcp`、JSON 响应，通知/响应返回 `202`，不支持会话头、GET SSE 或 DELETE，请求体上限 2 MiB。支持的协议版本为 `2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25`，未知版本回报 `2025-11-25`。
- **鉴权与网络**：Bearer 令牌常量时间比较；未授权返回 `401`。明文 HTTP 只允许绑定回环地址；非回环必须使用 HTTPS。HTTPS 使用配置的 PEM 证书/私钥；首次启用且未提供时会生成自签名证书（SAN：`localhost`、`127.0.0.1`、`::1`）。HTTP 与 HTTPS 各自拥有监听地址/端口，共用令牌和写入权限，不能使用相同的地址与端口。
- **一致性**：所有工具进入同一个 `handle_message` 与 `call_tool`，复用 `NoteService` 的写锁、revision、租约、幂等与路径校验。HTTP 是 JSON 子集，不是带服务器推送的完整 Streamable HTTP 实现；客户端兼容性由客户端决定。

配置、权限、工具参数与错误恢复详见 [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md)，安全边界见 [../SECURITY.md](../SECURITY.md)。

## 8. 桌面端与运行时

- **界面**：`crates/vein-desktop/src/App.tsx` 管理书库、标签页、元数据/信任/归档/移动弹窗与设置；`PaperEditor.tsx` 实现块编辑、阅读、大纲、反向链接和单篇阅读样式；`GraphView.tsx` + `graph/` 实现图谱，其中 `graph/archived.ts` 统一归档笔记的标签、摘要与无障碍文案：`engine.ts` 把归档节点画成空心实线圆环并使用弱化标签颜色，活跃节点为实心点，未解析引用为虚线空心环，归档节点不参与光晕；`SettingsModal.tsx` 负责六个设置分类（含“更新与关于”）；`UpdateCenter.tsx` 渲染“…”应用菜单、软件更新弹窗与“关于知脉”；`PatrolDetailDialog.tsx` 在通知中心之上渲染二级巡检详情，`useUpdater.ts`/`updaterClient.ts` 协调更新状态、自动检查/下载与浏览器演示后端。绝大多数可见标签为中文，`README.md` 提供英文概览，`README.zh.md` 提供中文版。
- **编辑器布局与提示**：`PaperEditor.tsx` 按实测可用宽度与 `src/lib/editorLayout.ts` 的纯公式决定将哪些尾部工具移入“更多编辑操作”（保留固定的块类型、标题级别、插入链接入口，工具栏至少保留 260 px，窗口不超过 1284 px 时收紧间距）；`App.tsx` 用同一工具栏预算实测头部与页面/边缘 gutter，约束左右栏拖拽、键盘调整、隐藏重开与窗口缩放，避免 CSS 过渡期间侵入顶栏。大纲以单行省略显示，悬停/键盘焦点滚动，ResizeObserver 重测并处理减少动态效果；复制 stdio 配置等反馈通过 `Dialogs.tsx` 的可见 Toast（`is-visible`）呈现。
- **Tauri 命令层**：`src-tauri/src/lib.rs` 暴露 `workspace_bootstrap`、`vein_create/save/verify_personal/trust_review/set_status/delete/read/rename`、`runtime_*`、`update_*` 与窗口命令。`desktop_backend.rs` 将请求映射到 `NoteService` 与 `DesktopRuntime`，在首次打开真正的新 vault 时调用 `bootstrap` 并只写入一次入门笔记；既有空库或含未纳管 Markdown 的目录不注入。
- **应用内更新**：`src-tauri/src/updater.rs` 提供 `UpdateManager`。它请求官方仓库 `https://github.com/sorbte/vein/releases` 的公开 Release 列表，按渠道选择最高语义版本（预览构建使用 prerelease 发布，不提供不高于当前版本的发布），并按当前平台选择安装包与 `SHA256SUMS.txt`；下载地址必须匹配官方发布前缀。下载在后台线程流式写入配置目录 `updates/` 的按下载代次命名暂存文件，同时计算 SHA-256，与校验清单核对大小和摘要。取消会立即将状态恢复为可重新下载，并令旧代次线程的进度、成功或错误结果全部失效；旧线程只清理自己的暂存文件，不能覆盖新下载。失败会清理未完成文件。成功的安装包及摘要保存在 `update-state.json`（自动更新开关、上次检查时间、待安装包）；重启时仅在待安装版本仍高于当前版本且属于当前渠道时恢复“已下载并通过校验”，已升级到该版本或更高版本后自动清理旧包，避免重复安装、阻塞后续更新或降级。前端点击“重启并安装”会先等待或保存尚未落盘的笔记修改，保存失败/冲突时取消安装；安装命令会再次核对版本、本地文件摘要，然后启动系统安装程序并退出应用；不执行无确认的安装或重启，不替换应用可执行文件。自动更新仅自动检查与下载，默认关闭；手动检查、下载与安装始终由顶栏“…”应用菜单或更新弹窗触发。预览版更新也不依赖 Tauri updater 插件或发布侧签名清单。
- **单实例**：桌面壳在 setup 之前注册 `tauri-plugin-single-instance`，并把后端初始化延后到 Tauri setup 中进行。Windows 使用命名互斥量、macOS 使用 Unix socket、Linux 使用会话 D-Bus 来识别已有实例；Linux 会话总线不可用时插件会记录警告并退化为允许启动新实例。正常情况下，重复启动由插件把激活转发给首个实例并立即退出，不会初始化后端、HTTP/巡检/文件监听、WebView 或托盘；首个实例调用 `show_main_window` 显示、取消最小化并聚焦已有主窗口。单实例锁不包含 vault 参数：需切换 vault 时应先退出已有实例。
- **启动可见性**：主窗口在配置中以隐藏状态创建，后端与托盘就绪后才由 setup 调用 `show_main_window` 显示，避免初始化期间出现空白窗口。`StartupVisibility` 记录启动是否完成及是否收到再次启动请求；`--hidden` 开机自启在托盘可用时保持隐藏，但初始化期间到达的再次启动请求仍会在就绪后唤回窗口；托盘不可用时回退为显示窗口。
- **保存与并发**：前端在编辑后约 700 ms 自动保存，`Ctrl/⌘ + S` 立即保存；每次保存携带载入时的 revision。若源文件被外部修改，`REVISION_CONFLICT` 会显示冲突提示，需从磁盘重新加载并合并。运行时会通过 `notify` 记录 vault 变化，但当前桌面端不会因外部编辑自动重载正在显示的笔记；请使用“从磁盘重新加载”或重新打开笔记。正确性来自每次操作的对账与 revision。
- **运行时**：`DesktopRuntime`（[crates/vein-runtime/src/lib.rs](../crates/vein-runtime/src/lib.rs)）组合设置、HTTP/HTTPS 宿主、递归监听、巡检调度、系统通知、自启与托盘驻留。设置持久化到本机 `desktop-settings.toml`，巡检状态与通知中心在 `patrol-state.json`；两者不在 vault。HTTP/HTTPS、自启和巡检开关默认关闭，应用内通知默认开启。
- **巡检**：调度器读取 `PatrolSchedule`（本地时间五段 Cron，兼容旧的 Daily/Interval 值），按 `PatrolScope`（时效/信任、链接结构、索引健康）调用只读 `doctor`；按稳定 finding key 去重：新出现通知一次，持续存在不重复，消失后再出现重新通知。巡检只写用户配置目录的状态，不写 Markdown，不调用 AI。系统通知失败只记录到巡检结果，不影响笔记或索引。每条应用内巡检通知保存产生它的 `PatrolRun` 快照（`run`，随 `patrol-state.json` 持久化；旧状态没有该字段时按缺失兼容），因此打开较旧通知仍展示那一次巡检的发现。桌面端把运行时巡检通知的目标映射为带具体类别的 `patrol:*`（`patrol:review`、`patrol:expired`、`patrol:link`、`patrol:inspect`）：点击“查看”在通知中心上方打开二级巡检详情，显示该通知携带的巡检快照（旧数据回退到 `recentPatrol`）；只有“笔记筛选”会关闭通知中心与详情，并按通知目标切换书库的评审分类（断链/引用、待复核或已过期；`patrol:inspect` 回退为全部评审相关笔记），不会停留在一个看起来没有变化的宽泛视图上。二级详情打开期间，对应已读通知即使处于“未读”筛选也保持挂载，关闭时焦点回到原“查看”按钮。旧演示通知的 `filter:review`、`note:*`、`settings:*` 目标保留直接跳转语义。
- **后台驻留**：只有开启“关闭窗口时驻留系统托盘”且系统托盘可用时，关闭窗口才会隐藏到托盘并继续运行 HTTP 与巡检等后台服务；否则关闭窗口会退出应用并停止这些运行时服务。显式退出始终会停止监听、调度器与 HTTP 宿主。开机自启注册 `--hidden --vault <abs> --cache-dir <abs> --config-dir <abs>`，不携带任何令牌。
- **导出**：`vein-runtime` 的 `export_note_html` 提供不执行脚本、无远程资源、带 CSP 与协议检查的单篇 HTML 输出；桌面“更多操作 → 导出为独立 HTML”当前由前端根据当前笔记内容生成并下载 HTML，不写回 vault。两者都不应被视为对原始 Markdown 的替代备份。

## 9. 安全与隐私边界

- vault 与桌面配置是**本地明文**。磁盘加密、系统账户隔离、备份加密由用户负责；应用不提供端到端加密。
- Bearer 令牌、TLS 证书/私钥、巡检状态与通知内容保存在用户配置目录。令牌/私钥不应出现在日志、截图、聊天或仓库；Unix 上配置文件以 `0600` 写入，Windows 依赖用户目录 ACL。
- HTTP 传输只使用 Bearer 令牌，不提供多用户身份认证、CORS 或浏览器登录。非回环监听必须启用 TLS；自签名证书只适合本地/调试，远程访问应替换证书或置于受控 TLS 代理之后。
- WebView 端按块渲染 Markdown，并清洗行内标签；不执行笔记中的脚本，也不加载远程图片或远程资源。桌面端当前不打开外部链接（fail-closed）：链接被按内部链接解析，不会交给系统浏览器；导出不加载远程资源。Tauri 配置启用显式生产 CSP 与更宽的本地开发 CSP，并关闭 `withGlobalTauri`（[tauri.conf.json](../crates/vein-desktop/src-tauri/tauri.conf.json)）；capabilities 只开放列出的核心窗口权限，应用命令目前不加独立命令级 ACL。
- 桌面设置页需要展示、复制、生成和编辑 HTTP 令牌与 TLS 证书/私钥，因此受信任的内置前端会从运行时快照获得这些值。这是当前预览版的已知边界：CSP、`withGlobalTauri=false` 与 Markdown 净化用于降低脚本注入风险，但尚未把秘密操作全部移到 Rust 侧；不要向桌面窗口加载第三方页面或不受信任的脚本。
- 信任/时效标签与“AI 删除前须获用户同意”是行为流程，不是系统门禁。MCP 工具不能验证聊天中的用户同意，也不提供审批令牌；系统只能强制 revision、锁、租约、幂等、路径与原子写入不变量。
- 未签名/未公证的预览包不提供发布链完整性保证；应用内更新只走官方 GitHub Releases，并用发布页 `SHA256SUMS.txt` 校验安装包 SHA-256，但这不是代码签名、公证或防篡改的发布签名链。自动更新下载时会通过 HTTPS 读取公开发布数据；默认尊重环境/系统代理，下载不携带用户凭据，不访问 vault 内容。

## 10. 测试与 CI

仓库包含以下自动化测试层：

- `vein-core` 单元/集成测试：Markdown/链接/存储与锁、服务读写、租约/移动/删除、搜索缓存、来源与信任等；
- `vein-cli`：CLI 与 stdio MCP 的工具/协议/崩溃恢复测试；
- `vein-mcp`：协议与 HTTP 传输测试（鉴权、权限、TLS、请求限制等）；
- `vein-runtime`：设置校验、HTTP 宿主、巡检流程、监听、导出等；
- `vein-desktop`：Tauri 命令层、桌面后端、单实例/Toast 壳契约与工作区集成测试；`updater.rs` 的单元测试用本地 mock HTTP 覆盖版本选择、校验清单、完整下载/摘要校验/持久化、校验失败与取消/错误路径，另有需网络的手动忽略测试验证真实 GitHub 预览发布；
- 前端：`pnpm typecheck`、`pnpm build` 与受版本控制的 Node 纯逻辑测试（含 `editorLayout.test.ts` 的顶栏收纳、侧栏预算与大纲滚动节奏，`noteView.test.ts` 的默认阅读/编辑模式与脉络状态，`updateDisplay.test.ts` 的自动检查周期、体积/时间格式与错误标题，`patrolFilter.test.ts` 的巡检目标到评审分类映射，以及 `graph.test.ts` 中归档节点标签/摘要等回归断言）；

[.github/workflows/ci.yml](../.github/workflows/ci.yml) 在三平台先构建嵌入 Tauri 的前端 `dist`，再运行 Rust 格式、Clippy 与测试；另设前端 typecheck、纯逻辑测试与构建。预览发布流水线见 [RELEASE.md](RELEASE.md)。测试命令与本地运行步骤见 [DEVELOPMENT.md](DEVELOPMENT.md)。

## 11. 关键入口速查

| 想了解 | 文件 |
|---|---|
| CLI 子命令与参数 | [crates/vein-cli/src/main.rs](../crates/vein-cli/src/main.rs) |
| MCP 工具 schema 与行为 | [crates/vein-mcp/src/tools.rs](../crates/vein-mcp/src/tools.rs)、[protocol.rs](../crates/vein-mcp/src/protocol.rs) |
| HTTP 传输与鉴权 | [crates/vein-mcp/src/http.rs](../crates/vein-mcp/src/http.rs) |
| 桌面运行时设置与校验 | [crates/vein-runtime/src/settings.rs](../crates/vein-runtime/src/settings.rs)、[http_host.rs](../crates/vein-runtime/src/http_host.rs) |
| 巡检与通知 | [crates/vein-runtime/src/patrol.rs](../crates/vein-runtime/src/patrol.rs)、[notifier.rs](../crates/vein-runtime/src/notifier.rs) |
| 桌面设置界面 | [crates/vein-desktop/src/components/SettingsModal.tsx](../crates/vein-desktop/src/components/SettingsModal.tsx) |
| 桌面后端与运行时接线 | [crates/vein-desktop/src-tauri/src/desktop_backend.rs](../crates/vein-desktop/src-tauri/src/desktop_backend.rs)、[runtime_glue.rs](../crates/vein-desktop/src-tauri/src/runtime_glue.rs) |
| 发布流程 | [release/README.md](../release/README.md)、[RELEASE.md](RELEASE.md) |

早期架构规格（包含已移除的 egui 方案与未实现设想）属于内部历史材料，已从公开仓库移除，不是当前契约。
