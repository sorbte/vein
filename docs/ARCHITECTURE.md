# 架构

本文描述知脉（Vein）当前源码的实现结构与边界，不是早期设计目标或路线图。产品定位与快速开始见 [README.md](../README.md)，当前版本与发布状态见 [RELEASE.md](RELEASE.md) 与 [release/preview.json](../release/preview.json)，数据格式版本与迁移承诺见 [COMPATIBILITY.md](COMPATIBILITY.md)。

## 1. 目标与边界

知脉的核心约定是：

1. **Markdown 是唯一真源。** vault 内的 Markdown 文件（YAML frontmatter + 正文）与附件决定知识是什么；索引、链接图、反向链接和巡检结果都是可丢弃、可重建的派生数据。
2. **本地优先。** 笔记、设置与索引默认只在本机；不包含账户、云同步、跨设备协作或 CRDT。桌面端、CLI 与 MCP 只协调同一台机器上的同一物理 vault。
3. **写入不静默覆盖。** 所有写入经共享的 `vein-core::NoteService`，使用 vault 级锁、完整文件字节的 BLAKE3 `revision`、原子替换，以及可选的幂等键与任务租约。
4. **时间与信任可解释。** 日期是源数据，时效状态在读取时按 vault 时区计算；信任是带正文摘要的评审记录，与时效独立。它们不是防提示注入的硬性隔离。

明确不在当前范围内：云同步/多用户权限系统、跨设备同时写入与合并、移动端、向量检索、内置版本历史或回收站、静默自更新（不确认即安装或重启）、遥测、对普通笔记的静态加密。删除是永久删除；归档（`status: archived`）只是知识状态。AI 访问默认关闭；MCP HTTP/HTTPS 默认只读；通过 MCP 永久删除与使用加密秘密的能力默认关闭，需在各端点显式开启。可选的加密秘密内容（§4.4）只把密文和算法参数写进 Markdown：行内字段的密文只在链接目标中，旧式围栏块继续兼容；密钥由程序侧 JSON 密钥库托管，不在 vault 中。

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
- **`vein` CLI** 提供 `init`、`search`（可显式 `--refresh`）、`list`、`read`、`create`、`update`、`verify`、`trust`、`move`、`delete`、`adopt`、`lease`、`folders`（列出/创建/删除）、`config`、`doctor`、`reindex`、`index refresh`/`status`、`graph`、`backlinks`、`secret`（含恢复备份导出/导入）、`setup`（客户端配置）与 `mcp`（stdio）等子命令；定义与参数见 [crates/vein-cli/src/main.rs](../crates/vein-cli/src/main.rs) 与 [CLI_REFERENCE.md](CLI_REFERENCE.md)。
- **MCP stdio** 由客户端启动 `vein mcp --vault <DIR>`，随 stdin EOF 退出；**MCP HTTP/HTTPS** 由桌面应用内的 `vein-runtime` 托管，不能在没有桌面进程时单独运行。二者都复用 [crates/vein-mcp/src/server.rs](../crates/vein-mcp/src/server.rs) 的消息处理与 [tools.rs](../crates/vein-mcp/src/tools.rs) 的工具实现。

## 3. 仓库结构

| 路径 | 职责 |
|---|---|
| [crates/vein-core/src/model.rs](../crates/vein-core/src/model.rs) | 元数据、状态、时效、信任评估与写入输入模型 |
| [crates/vein-core/src/markdown.rs](../crates/vein-core/src/markdown.rs) | frontmatter 解析/序列化；保留未知字段与换行风格 |
| [crates/vein-core/src/secret/](../crates/vein-core/src/secret/) | 加密秘密行内字段与旧围栏块、AEAD、程序侧 JSON 密钥库、恢复备份与 OS 凭据保护 |
| [crates/vein-core/src/service.rs](../crates/vein-core/src/service.rs) | `NoteService`：初始化、读写、核实/信任、移动/删除、租约、搜索与索引入口 |
| [crates/vein-core/src/id_cache.rs](../crates/vein-core/src/id_cache.rs) | 经元数据校验的内存 id→路径缓存与增量重读 |
| [crates/vein-core/src/index.rs](../crates/vein-core/src/index.rs) | Tantivy 索引、generation/manifest/graph 缓存、对账与重建 |
| [crates/vein-core/src/links.rs](../crates/vein-core/src/links.rs) | 标准链接、wikilink、块引用、嵌入的解析与链接图/诊断 |
| [crates/vein-core/src/search.rs](../crates/vein-core/src/search.rs) | 查询构造、过滤、排序、片段与省略计数 |
| [crates/vein-core/src/diagnostics.rs](../crates/vein-core/src/diagnostics.rs) | 仅开发构建可用的结构化诊断日志；发布编译移除 |
| [crates/vein-core/src/doctor.rs](../crates/vein-core/src/doctor.rs) | 只读健康检查（笔记、链接、索引、租约、时效/信任） |
| [crates/vein-core/src/lock.rs](../crates/vein-core/src/lock.rs) / [lease.rs](../crates/vein-core/src/lease.rs) | 进程内 + 跨进程 vault 写锁与索引对账锁；任务级租约与撤销标记 |
| [crates/vein-mcp/src/](../crates/vein-mcp/src/) | 工具 schema、JSON-RPC、stdio 与 HTTP 传输 |
| [crates/vein-runtime/src/](../crates/vein-runtime/src/) | 桌面设置、HTTP 宿主、监听、巡检、通知、自启、导出 |
| [crates/vein-desktop/src/](../crates/vein-desktop/src/) | React 编辑器、书库、图谱、设置及其状态管理 |
| [crates/vein-desktop/src-tauri/src/](../crates/vein-desktop/src-tauri/src/) | Tauri 壳、`desktop_backend.rs`、`runtime_glue.rs`、参数与安全辅助 |
| [scripts/](../scripts/) | 版本校验、桌面/CLI 打包与冒烟、检索评测、HTTP 长稳入口 |
| [tests/qa/](../tests/qa/)、[tests/retrieval-eval/](../tests/retrieval-eval/) | 固定能力矩阵与证据、真实论文检索评测与冻结标注/基线 |

Rust workspace 成员与共享版本见 [Cargo.toml](../Cargo.toml)；前端依赖与脚本见 [crates/vein-desktop/package.json](../crates/vein-desktop/package.json)。

## 4. Vault、Markdown 与链接

### 4.1 目录

```text
<vault>/
  .vein/
    config.toml               # 时区、默认复核策略、忽略路径、stdio 开关与独立 permissions 等
    folders.toml              # 显式创建的自定义文件夹名（含尚无笔记的空文件夹）
    locks/vault.lock          # 跨进程 vault 写锁（运行时状态，不备份）
    locks/index.lock          # 跨进程索引对账锁（运行时状态，不备份）
    leases/                   # 租约记录与 .revoked 标记（运行时状态）
    idempotency/              # 创建/删除的幂等记录，不含正文
    desktop-welcome.done      # 桌面首次启动写入入门笔记后的标记
  notes/                      # 默认的新笔记位置；也可用其他子目录
  assets/                     # 可选附件
```

索引缓存**不在 vault 内**。默认根目录按平台取用户缓存（Windows `%LOCALAPPDATA%\vein\cache`，Linux `$XDG_CACHE_HOME/vein` 或 `~/.cache/vein`，macOS `~/Library/Caches/vein`），也可用 `--cache-dir` 或 `VEIN_CACHE_DIR` 覆盖。扫描 vault 时只看普通 `.md` 文件：跳过隐藏目录（包括 `.vein`）、符号链接和 `ignored_paths`，要求规范化后仍在 vault 根目录内。实现上按目录解析一次规范化路径并在该次扫描中复用，避免对每个文件重复解析；仍会跳过无法解析或不在规范根目录内的目录内容。

### 4.2 Frontmatter 与标识

一篇受管笔记有 `schema: 1`、稳定 ULID `id`（创建后不变）、`title`、`created_at`、`updated_at`，并可带 `summary`、`kind`（`knowledge` / `project` / `log`）、`status`（`active` / `deprecated` / `archived`）、`folder`、`tags`、`aliases`、`applies_to`、`sources`、`superseded_by`、`verified_at`、`verified_by`（`human` / `ai`）、`verification_basis`、`review_after`、`expires_at`、`trust`、`origin` 以及信任评审字段。`request_id` 是内部创建幂等标记，不进入结构化响应，但会随完整 `raw` 原文返回。

- `folder` 是书库的展示分组名，不是磁盘目录，也不改变笔记文件路径；显式 `folder` 优先，缺失时沿用旧版桌面端的标签映射（入门→入门、编辑器/全功能对照/全功能展示→全功能展示、设计原则→原则、工作方式→工作方式、项目/记录→项目），两者都没有才归入「草稿」。规范化后不超过 60 个字符，禁止路径分隔符与控制字符；`folder` 由 `vein_core::folders` 统一计算，`vein_read`/`vein_create`/`vein_update`/`vein_verify`/`vein_trust` 等 `NoteView`/`ReadResult` 响应与 MCP `vein_folders` 使用同一套规则。桌面端显式创建的自定义文件夹持久化在 `.vein/folders.toml`（`folders = [...]`，原子替换；不创建磁盘目录、不改笔记 frontmatter）：`NoteService::folders()` 合并标准文件夹、笔记当前使用的文件夹与持久化空文件夹（空文件夹 `note_count=0`、`built_in=false`），`create_folder` 校验空名/非法字符/重复名（含内置与已用名称）后落盘，`delete_folder` 仅移除自定义的持久化记录、不处理笔记归属。读取损坏或 I/O 失败的 `folders.toml` 时，`folders()` 仍返回其余文件夹并附带 `warnings`，不覆盖损坏文件；写操作返回明确错误。只有显式创建会写入该文件，Tauri 模式下仅通过 `vein_create` 传新 `folder` 不会固定该空分组。
- 标题只存在于 frontmatter 的 `title`；正文不使用 `title` 作为一级标题。MCP 入口（`vein_create`、`vein_update` 的 `body`/`append`）在调用 `NoteService` 前做块级启发式检查：拒绝一级 ATX 标题（包括块引用/列表项内的，代码围栏、缩进代码与 HTML 注释除外）和顶级 Setext H1（`Title` + `===`）；`body` 以可解析为 YAML 映射的 `---` 块开头时按误塞入的 frontmatter 拒绝。两者均返回 `INVALID_INPUT`；`vein_core` 本身保留对普通 Markdown 的宽容，桌面与 CLI 人工写入不受此限制。

- 日期字段为 `YYYY-MM-DD`；系统时间为 RFC 3339 UTC。按文本语义解析，不依赖 YAML 隐式类型。
- 未知的 frontmatter 字段在序列化时保留；YAML 注释和排版不保证保留。
- `schema` 是受管 frontmatter 的唯一显式格式版本（当前仅支持整数 `1`，与产品版本和索引缓存版本是不同维度）。缺失 `schema` 的文件按未纳管处理，不猜测为 v1；`schema` 非整数、为 `0`/负数或高于当前支持的版本时，解析层返回 `INVALID_NOTE_SCHEMA`/`UNSUPPORTED_NOTE_SCHEMA` 机读问题并保留原文。读取/迁移/回滚承诺与例外见 [COMPATIBILITY.md](COMPATIBILITY.md)。
- 无完整受管 frontmatter 的 Markdown 被视为**未纳管**：桌面书库会跳过并给出警告；可用人工 CLI `vein adopt <path>` 纳管。`adopt` 保留原文件全部文本为正文并分配新 id/系统字段，但明确拒绝已声明不支持或非法 `schema` 的文件，避免把未来格式折入 v1 外壳；缺少 `schema` 的普通未纳管文件仍可人工纳管。MCP 不提供纳管工具。
- `schema`、`id`、时间戳、核实与信任字段不能经普通 `vein_update` 改写；`verified_at` 只由创建声明或 `vein_verify` 改变，信任字段只由 `vein_trust` 或桌面信任操作改变。未知字段会保留。
- 通过 `vein_update`（或桌面保存）修改标题时，若调用未显式提供 `aliases`，旧标题会追加到 `aliases`，让既有标题式链接继续解析；若库中已有其它笔记的标题、别名、文件名 stem 或路径占用同一名称，则不添加（原链接本就歧义，避免新增别名导致别的笔记链接变歧义）。调用方显式传入 `aliases` 时以传入值为准。桌面端随后同步文件名的移动仍会改写旧式标题/路径链接，但不会改写 `id:` 绑定链接。

### 4.3 链接

解析器支持：

- 标准 Markdown 相对链接 `[文字](notes/other.md#heading)`；
- 身份绑定 wikilink `[[id:<ULID>]]`、`[[id:<ULID>|显示文字]]`、`[[id:<ULID>#标题]]`（以及块引用/嵌入形式）：只按 frontmatter 的唯一稳定 `id` 查找目标，不查询标题、别名或路径；id 缺失或重复 id 分别按未解析/歧义处理，不会回退到同名标题；
- 旧式 `[[笔记]]`、`[[笔记|别名]]`、`[[笔记#标题]]`：按标题、frontmatter 别名或文件名解析，其中标题/别名即使含 `/` 也参与匹配（旧的路径后缀匹配在含 `/` 时同时生效）；多候选歧义时报告而不是静默选择；
- 块末尾的 `^block-id`（字母数字/连字符，单篇内唯一）与 `[[笔记#^block-id]]` 块引用；
- `![[笔记]]` / `![[笔记#^block-id]]` 嵌入。代码围栏和行内代码中的链接不参与解析。

新链接由桌面端工具栏插入、`[[` 补全和选中文字转链接写入 `id:<ULID>` 目标（同时保存显示文字）；演示模式或非 ULID 的前端 id 继续使用旧式标题目标。`id:` 链接的显示文字是源文件里的普通文本，目标改名不会自动改写它；解析、打开与反向链接不依赖该显示文字。既可读也可用：`[[笔记]]` 仍保留给外部工具和旧内容。链接、反向链接和三维图谱由源文件内容派生。移动笔记（`vein_move` 或 GUI 重命名）会保留稳定 id，在 vault 锁内移动文件，再尽力改写入站链接（标准链接、旧式 wikilink、块引用、嵌入）；`id:` 绑定链接不随移动或改名改写，跨多篇不是事务，结果以 `backlinks.updated/failed` 返回，失败不回滚移动。附件不随笔记移动；外部工具直接移动/改名产生的断链与相对附件问题由 `doctor` 报告。嵌入环、重复块 ID、歧义与缺失锚点都作为诊断记录。

### 4.4 加密秘密：行内字段、密钥库、恢复备份与权限

- **Markdown 以行内密文引用为主。** 新式字段写作 `[显示文本](vein-secret:<base64url(紧凑 SecretBlock JSON)>)`：payload 是不带填充的 base64url，解码后为 `{"v":1,"id":"sec_…","alg":"chacha20-poly1305","nonce":"…","ciphertext":"…"}`，其中 nonce 与 ciphertext（含认证标签）为 base64；显示文本中的 `\` 与 `]` 以反斜杠转义。显示文本必须单行、可为空、最多 160 个 Unicode 字符，不允许 CR/LF、其他控制字符或 U+2028/U+2029；`render_inline_secret` 会把绕过校验的异常换行/控制字符防御性折叠为空格，避免多行 token 泄漏 payload。密文 payload 只在链接目标中，外层显示文本是可在编辑器中直接修改的普通文字（空标签保留字段结构与 payload，界面用可点击占位热区补回；字段在界面中不显示锁标记、无下划线）；块内没有任何密钥、包裹后的密钥、KDF 盐值或权威策略，标签与类型也不在块内。`id` 由程序随机生成（`sec_<ULID>`），用于引用程序侧密钥库；加密使用 ChaCha20-Poly1305，AAD 绑定版本、id 与算法，不能把密文挪到另一个 id。core 的 extract/mask/replace（MCP/CLI 共用）按 CommonMark 风格忽略反引号行内代码内的同形文本（支持单/多反引号、跨行 code span，未闭合按字面）：代码里的示例不是字段、不参与更新或重复 id 判断，遮罩保留代码字面；前端单反引号代码示例也不会变成字段，实际字段不要放进行内代码。旧式 `vein-secret` 代码围栏块（块体为同一 SecretBlock JSON）仍保持后向兼容的读取、解密与遮罩（索引、搜索片段与 runtime 导出会遮罩它；MCP `vein_secret_update` 命中旧围栏时保持围栏形态），不会被自动改写为新式字段；桌面端只把行内字段渲染为加密控件，旧围栏在编辑器内按普通代码围栏显示，但桌面 HTML 导出会将其替换为不含密文的占位提示。
- **程序侧 JSON 密钥库。** 每个 vault 的密钥库位于用户配置目录 `secrets/secrets-<blake3(canonical vault path) 前 32 位 hex>.json`（绝不在 vault 中）。桌面端打开「设置 → 加密密钥」分类、首次加密时调用 `init_or_open` 自动生成 32 字节随机主密钥；CLI 的 `vein secret init` 与 `vein secret add` 也会自动初始化。Windows 上用当前用户 DPAPI 保护（应用固定附加熵），其他平台用同目录下 `0600` 的随机设备密钥文件保护；主密钥只在进程内存中解开，JSON 中仅保存受保护的主密钥与由主密钥包裹的、每个秘密独立的随机数据密钥。整份 JSON 带有以主密钥计算的 keyed BLAKE3 完整性字段（覆盖旧策略兼容字段、密钥包裹与元数据），加载时校验失败即拒绝使用；密钥库变更持有 vault 锁、校验后原子替换，Unix 权限设为 `0600`。主密钥只由程序生成：UI 不接受用户自定义密钥、不展示真实密钥、没有复制密钥按钮。
- **主密钥轮换与恢复备份。** 桌面端「更换主密钥」或 `vein secret rotate` 生成新的随机主密钥，只用它重新包裹全部现有数据密钥，更新指纹与 `rotated_at`，不改写 Markdown 密文；当前密钥库中的旧主密钥被替换，但旧密钥库文件或此前导出的恢复备份作为独立副本仍可能恢复出同一数据密钥。桌面端「加密密钥 → 导出恢复备份 / 导入恢复」使用 `.veinkey`（JSON 信封，载荷已加密）：恢复口令至少 12 个 Unicode 字符；PBKDF2-HMAC-SHA256 以 16 字节随机盐和 600,000 次迭代派生密钥，再以 ChaCha20-Poly1305（AAD 绑定备份格式与版本）加密。载荷包含主密钥、各秘密的数据密钥包裹与元数据（keystore 版本、指纹、创建/轮换时间、id/kind/label/时间戳/旧策略字段），不含任何笔记正文。导入先验证口令与 AAD、主密钥指纹、每个数据密钥包裹可解和元数据合法，再原子替换本机当前密钥库，并只在新 vault 路径及保护方式下重新保护主密钥；笔记不被改写。恢复口令丢失无法恢复；导入会替换本机密钥库，导入前存在但备份中没有的秘密条目会消失，笔记 Markdown 不被修改。即使 `secret_key_status` 读取失败或密钥库损坏，导入恢复备份仍可用；导入成功后才刷新状态。
- **更新、移除与边界。** 桌面编辑 popup 保存与 `vein_secret_update` 调用 `SecretStore::update_secret`：复用同一数据密钥、以新 nonce 重新加密，保留外层显示文本；MCP 流程先更新密钥库中的秘密元数据（`updated_at`），再按 `expected_revision` 与租约写回笔记，两步不是同一事务：冲突或笔记写入失败时不返回成功且不改变笔记正文，但密钥库 `updated_at` 可能已更新；桌面弹窗则先把新密文 payload 写回字段并进入自动保存，后续笔记保存失败/冲突同样保留旧密文可解。DEK 不变，旧密文对象或旧文件副本若被复制保留仍可解出旧值，不能说旧密文立即失效。编辑弹窗中的明文只存在于受信任前端内存；`secret_decrypt` 命令会把明文返回给内置 WebView。桌面「移除加密」先把字段替换为纯文本显示标签、清理撤销/重做历史中仍引用该 id 的快照（笔记编辑不可撤销，撤销不会复活字段），再通过 `onSecretUnreferenced` 把 id 交给 App 的待清理集合；App 只在当前笔记成功保存且没有其它脏笔记时调用 `secret_prune(ids)`。后端扫描当前 vault 所有已落盘笔记（行内字段与旧围栏；反引号行内代码示例不计入），仅删除不再被任何笔记引用的密钥库条目，仍被任何笔记引用则保留且不返回（一次 prune 成功返回后本次请求的 id 从内存队列退休，之后再次从编辑器移除该 id 会重新入队）；保存失败/冲突或未保存退出时条目保留；读取笔记或密钥库失败/损坏时整体失败、不删除且不影响已成功的保存；未引用但条目已不存在或密钥库缺失也按清理成功返回，且 `secret_prune` 不自动初始化密钥库。核心 `prune_unreferenced_secrets` 在同一个 `VaultLock` 内完成扫描与一次批量删除/原子写回；待清理队列不持久化，退出或未完成清理可能留下未引用条目，但不会误删仍被引用的密钥。`vein_secret_encrypt` / `secret_create` 生成后若未写入笔记、被取消或撤销，可能留下未使用的密钥库条目。旧 `SecretPolicy`（`allow_plaintext_to_chat` / `allow_url_prefixes`）只作为密钥库完整性与迁移兼容数据保留并校验，不再执行，也不出现在 `SecretSummary`、CLI 列表或 MCP 列表中。
- **读取、索引、导出与能力。** 原文读取（`vein_read` 的 `raw`/`body`）保留密文引用与显示文本；`extract_text_and_code` 与搜索片段先调用 `mask_secret_blocks`，把行内字段替换为显示文本、把旧式围栏块遮罩为空行（围栏部分行数保留），所以全文索引、片段与链接/图谱派生都看不到密文，也看不到误写在围栏里的明文；反引号行内代码中的同形字段文本保持代码字面，不参与字段提取，也不会被替换成显示文本。`vein-runtime` 的独立 HTML 导出在渲染前执行同一遮罩；桌面端“导出为独立 HTML”把行内加密字段降为外层显示文本并移除 `data-secret` 密文 payload，旧式围栏块替换为不含密文或围栏文本的占位提示（`此处原有一块加密内容，独立 HTML 导出不包含密文。`），其他代码块保持正常 pre/code 输出；编辑器内旧围栏仍按普通代码块显示（不作为加密控件）。MCP 的 `vein_secret_list` 只返回密钥库状态与秘密元数据（不含策略、密钥、密文或明文）；`vein_secret_use` 当前只支持 `http_request`：由程序解密并在服务端注入 HTTP Header（默认 `Authorization: Bearer …`），仅返回状态码与经已知明文（原文、标准 base64、JSON 转义与 URL 编码常见形式）遮蔽、限制为 64 KiB 的响应正文（遮蔽是尽力而为）；它没有每秘密 URL 白名单，只接受 https 或回环 http，拒绝 userinfo/query/fragment 及编码路径穿越，不跟随重定向。`vein_secret_reveal` 不再有程序侧策略门禁，只由工具/协议指令约束“仅在用户当前对话明确要求或允许时返回明文”。全部五个秘密工具都需要端点启用 `encrypt`，`vein_secret_update` 还需 `modify`。CLI `vein secret add` 从 stdin 读值并追加行内字段，`show` 要求标准输入与输出均为交互终端并输入 id 确认后才打印明文（TTY 或重定向输出拒绝）。桌面端面板与编辑器的细接入见 §8。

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
  CURRENT                   # 原子替换的文本指针，指向当前 generation
  pending/<ULID>.json       # 写前变更记录：path + expected_revision（删除/移走为缺省）
  graph-pending/<ULID>.json # 链接图 SourceDoc 变化的延迟刷新记录
  gen-<ULID>/
    tantivy/                # Tantivy 索引
    manifest.json           # path → {id, request_id, size, mtime_ns, revision, source_digest}
    manifest.meta           # manifest 格式 schema 2
    graph.json              # 解析后的链接/块/标题与链接图缓存
```

`v2` 是当前索引缓存目录/API 的格式版本（`format_version=v2`）；manifest 内部另有 `manifest.meta` schema 2。缓存不存在、版本/旧 schema 不符或损坏时，会在新 generation 从 Markdown 重建一次并原子切换 `CURRENT`，不改写笔记；失败/崩溃遗留的旧 generation 在下次成功的对账/刷新后清理。`pending/` 与 `graph-pending/` 是新增的派生内部日志，不是知识副本。缓存路径随 vault 规范路径变化；移动 vault 后最多重新构建一次索引，不丢笔记。

### 6.2 写入、删除与移动

1. 取得 vault 写锁（进程内 FIFO 公平互斥 + `<vault>/.vein/locks/vault.lock` 的跨进程咨询锁，默认等待 5 秒，超时报 `BUSY`）。同进程等待者按排队顺序获锁，减少持续读请求反复插队导致写者饥饿；跨进程文件锁仍是轮询式咨询锁，不提供跨进程公平性承诺。首次持锁会清理遗留的 `.vein-tmp-*` 临时文件。索引维护不占用该锁，而由独立的 `<vault>/.vein/locks/index.lock` 串行化。
2. 更新时读取当前完整文件字节，计算 `blake3:<hex>` 作为 `revision`，与调用方 `expected_revision` 比较；不一致返回 `REVISION_CONFLICT` 与当前 revision，不写入。AI 写入还会校验该笔记的有效租约。
3. 合并元数据与正文，校验输入并保留未知字段；对非 `human` 来源的笔记，正文变化时清除信任评审。
4. 写前变更记录：在 Markdown 原子替换前，先为受影响的路径写入唯一的 `pending/<ULID>.json`，包含目标预期 revision（删除/移走为缺省）。若已有已提交缓存却无法写入该日志，则移除 `CURRENT` 指针，使下一次索引操作从 Markdown 重建，而不是信任可能陈旧的数据。Markdown 提交成功并释放 vault 锁后，只在 `index.lock` 立即可用时尝试增量应用待处理记录，不排队等待 Tantivy 提交；拿到就尝试应用，拿不到或失败都不撤销 Markdown，结果带 `index_deferred` 警告，由下一次 search/graph/backlinks/refresh 应用并恢复。
5. 删除时在锁内校验 revision、租约与 `idempotency_key`，通过 pending → unlink → completed 记录实现幂等重试；`.vein/idempotency/deletes.json` 不含正文。删除是永久删除，无回收站。MCP 入口在进入该流程前先校验端点的独立 `delete` 权限与 `vein_delete_preview` 签发的 `preview_token`（绑定 id 与 revision，10 分钟有效）；令牌只校验预览与版本，不是人工同意。
6. 移动在锁内原子完成并保留文件字节，再尽力更新入站链接；不会移动附件或目录。

任何进程都不能绕过同一套 `NoteService` 写入；外部编辑器不遵守锁与 revision，因此可能在竞争窗口中覆盖或造成冲突。知脉能检测 revision 与摘要变化并在 GUI 报冲突，但不能阻止所有外部竞争。

### 6.3 对账与搜索

- **写入/显式刷新驱动，不在每次搜索前扫描全库。** 无待处理记录时，`search` 直接打开最近已提交的 generation；不调用 `scan_note_files`、不取得 `index.lock`、不加载 manifest/graph，也不再与磁盘逐文件对账。写入待处理记录（`pending`）时，`search` 仅在 `index.lock` 立即可用时读取这些路径，只有磁盘实际 revision 或“已缺失”状态与记录的预期一致才执行 Tantivy delete-term/add、manifest 增量更新并删除已消费记录；不匹配的在途/陈旧记录会被跳过并保留，不误删、不误改、不重复应用，结果带 `pending` 警告。`index.lock` 忙或尚无已提交索引时回退到最近已提交快照或等待首次构建，因并发写入产生的差异在 `warnings` 中说明。
- **外部直接编辑需显式刷新。** 不经过知脉写入工具的 Markdown 修改不会由普通 `search` 自动发现。`NoteService::refresh_index()`（CLI `vein index refresh` 或 `vein search --refresh`；MCP `vein_search` 的 `refresh: true`）先扫描一次目录/元数据，再只对变化路径重新读取并增量应用到现有 generation；仅在缓存缺失/损坏/旧 schema 时重建。`reconcile_strict()` / `doctor --check` 对所有 Markdown 强制计算完整哈希，覆盖同一大小且 mtime 未变的极端编辑。`doctor` 仍以 vault 锁做一致的全库源真值扫描；`reindex` 全量生成新 generation。
- **链接图延迟刷新。** search 与 graph/backlinks 共用已提交 generation 与待处理增量。应用 `pending` 时按旧 manifest 的 `source_digest` 判断 `SourceDoc` 是否变化，只有新路径、删除、标题/链接等会影响链接图的路径才写入 `graph-pending`；仅元数据、信任或摘要更新不重写 `graph.json`。`graph`/`backlinks` 调用时从磁盘重读相关路径并重建/落盘链接图，无相关待处理记录时直接读取已提交 `graph.json`。
- **按 ID 的目录。** `read_by_id` 与按 id 执行的写操作（`update`/`verify`/`trust`/`move`/`delete`/租约）都使用共享的内存 id→路径快照，每次用文件元数据（路径集合、`size`/`mtime_ns`）校验并按需重读新增或变化文件；命中的候选文件仍从磁盘读取并重新核对 id；外部新增、重复 id、外部改名或删除会触发校验/重建，重复 id 在写入前返回 `AMBIGUOUS_ID`，不会凭 manifest 快照任选一篇改写。只有 `create` 写入前的 ULID 随机候选碰撞与幂等 `request_id` 查找使用由 manifest+pending 叠加的 `ManifestCatalog`（以 manifest stamp 检测跨进程更新），缓存缺失、损坏或旧格式时回退全量校验扫描；候选仍从磁盘复核，重试不会重复创建或覆盖。该快照不会自动纳入外部直接新增且尚未显式刷新的文件，因此这些外部文件的 id/`request_id` 在刷新前不参与 `create` 的这两项查重；需要外部文件参与时先执行 `index refresh` 或 `search --refresh`。
- `reconcile`/`refresh_index`/`search`/`graph`/`backlinks`/`reindex`/`index_status` 仅在需要更新缓存时短暂取得 `index.lock`，不获取 vault 锁；`doctor` 仍固定 vault 锁做一致扫描，仅在缓存对账阶段短暂取得 `index.lock`。在 Windows 上显式全量扫描/刷新使用一次 `FindFirstFileW` 遍历获取大小与 mtime，遇重解析点回退规范路径检查；其他平台等价回退为路径枚举后逐个 `stat`。这些扫描始终遵守“仅普通 `.md` 且在 vault 根目录内”，不会跳过外部编辑，只改变其触发时机。
- `doctor` 是按路径流式读取的：每篇笔记读取后立即提取诊断图所需的 `SourceDoc`、trust/新鲜度与附件检查结果，只保留紧凑的路径/ID/替代指针，不把整库 `LoadedNote` 同时常驻。全量重建索引时 `graph.json` 借用现有 sources/graph 序列化，并在索引提交后先释放文档数据再做图缓存编码。
- 解析失败的笔记不阻塞其他文件；链接图会随目标集合变化重建解析结果。索引以 vault 相对 POSIX 路径为主键；id 重复时按 id 读取返回 `AMBIGUOUS_ID`，doctor 报告重复。
- 全文索引使用 `tantivy-jieba` 的中文分词器与独立代码分词器；`query` 文本不会作为原始 Tantivy QueryParser 表达式执行。搜索按标题/别名/标签/摘要/正文/代码词项加权和标签、类型、时效、信任过滤，再回到源文件校验并生成结果与警告。读取正文从不依赖索引副本。
- 搜索的候选快照与返回的元数据/片段可能因并发写入而略有先后；应用以读到的源文件重新计算状态，并在结果中说明变化。陈旧 pending 记录目前不会被自动清除（需后续安全 prune），但不会被误应用。
### 6.4 租约

租约是可选的、按笔记 id 的 TTL 记录，保存在 `.vein/leases/`，由时间惰性判定过期；它只用于同机协作的 AI 写者，不阻塞人工/GUI 写入。存在未过期租约时，来自 MCP 的修改必须带当前 `lease_token`，否则 `LEASE_HELD`；错误/过期/已撤销 token 返回 `LEASE_LOST`。人工保存、接管、删除或移动会使旧 token 失效（必要时写 `.revoked` 标记）；租约不替代 `expected_revision`。默认 TTL 600 秒，可配置或由工具的 `ttl_seconds` 覆盖。

## 7. MCP

- **入口与访问策略**：stdio 默认关闭，启用后默认授予「创建」「修改」、不授予「删除」或「加密」；HTTP 与 HTTPS 是两个独立端点，默认均关闭、各自开启后不授予任何权限（只读）。每个端点独立管理 `create` / `modify` / `delete` / `encrypt` 四个权限（规范顺序为创建、修改、删除、加密），无前置依赖；每个端点都以权威 `permissions` 列表持久化（stdio 保留 `mode` / `allow_delete`、桌面配置保留 `write_mode` / `write_enabled` / `allow_delete` 旧镜像，旧字段从不授予 `encrypt`）；HTTP 与 HTTPS 各有独立的 Bearer 令牌、监听地址与端口，HTTPS 另有独立 TLS 配置；桌面设置持久化为 `[http]` 与 `[https]` 两张表，读取旧版共用单表配置时迁移并把旧共享令牌/写权限复制给两个端点。各端点以 `permissions` 为权威，缺少该字段时从旧字段迁移；旧 `mode` / `write_mode` 三档与旧 `allow_delete` 只表达创建/修改/删除，从不授予 `encrypt`（只有旧 `read-write` + `allow_delete=true` 会得到删除；无旧字段的新配置默认 stdio 为创建+修改、HTTP/HTTPS 为空集），`write_enabled` 与 `write_mode` 冲突按只读失败关闭，旧 `allow_delete=true` 在非 `read-write` 下仍按失败关闭忽略；部分组合写回时旧镜像降为只读/不允许删除（旧镜像不表达 `encrypt`），避免旧客户端扩大权限或获得加密能力；旧版共用单表配置不继承 `allow_delete`。stdio 与 HTTP/HTTPS 共享 18 个工具：`vein_search`、`vein_read`、`vein_folders`、`vein_list`、`vein_backlinks`、`vein_create`、`vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_delete_preview`、`vein_delete`、`vein_lease`、`vein_secret_list`、`vein_secret_use`、`vein_secret_reveal`、`vein_secret_encrypt`、`vein_secret_update`；`vein_search` / `vein_read` / `vein_folders` / `vein_list` / `vein_backlinks` 始终允许，`vein_create` 只需 `create`，`vein_update` / `vein_verify` / `vein_trust` / `vein_move` / `vein_lease` 只需 `modify`，`vein_delete_preview` / `vein_delete` 只需 `delete`；缺所需权限时返回 `READ_ONLY`（`details.reason = "permission_disabled"`、`required_permission`、`permissions` 与 `tool`）。五个秘密工具都需要 `encrypt`，`vein_secret_update` 还同时需要 `modify`（先检查 `encrypt`，再检查 `modify`）；stdio CLI 与桌面 HTTP/HTTPS 启动时都把本机配置目录传入 MCP 连接，工具再用该目录和 vault 根派生密钥库路径。密钥库未初始化时 `vein_secret_list` 返回 `initialized=false`，其余秘密工具（含 `vein_secret_encrypt` 与 `vein_secret_update`）返回 `NOT_FOUND`（`reason=secret_keystore_not_initialized`）；未附加配置目录时返回 `READ_ONLY`（`reason=secret_keystore_not_configured`）。桌面端打开「加密密钥」分类或首次加密秘密会自动初始化密钥库；`vein_secret_use` 不带每秘密白名单，只做 https/回环 http 与 URL 结构限制，`vein_secret_reveal` 不再有程序侧策略门禁，仅由工具/协议指令要求用户在当前对话明确请求后调用。
- **只读列表、反链与显式刷新**：`vein_list` 复用书库列表/搜索过滤与分页语义（默认只返回有效 trusted、未过期、非 inactive；显式 `include_*`/`status`/`freshness` 可放宽评审范围，`limit` 1–100 默认 20），只返回元数据并遮罩/截断文本；`vein_backlinks` 复用 `NoteService::backlinks`，支持 block、分页与遮罩后的上下文，目标不存在/ID 重复分别返回 `NOT_FOUND`/`AMBIGUOUS_ID`。两者与 `vein_search`/`vein_read`/`vein_folders` 一样始终只读可用。`vein_search` 新增可选 `refresh: true`，在查询前调用 `NoteService::refresh_index()` 做一次增量对账，满足外部直接编辑后的 AI 驱动刷新；默认不扫描全库。
- **提示词与规范声明**：`initialize` 除 `instructions` 外声明 `prompts` 能力；`prompts/list` 列出 `skill`，`prompts/get` 返回 `/skill` 指令说明与构建时嵌入的 `skills/vein-knowledge/SKILL.md` 正文（去除 YAML frontmatter），并接受可选的 `task` 字符串参数。prompts 不写入数据、不检查 MCP 写权限。`instructions` 与工具描述声明工具命名（18 个 `vein_*` 工具）、笔记元数据字段、`title`/`body` 边界、`folder` 选择规则、信任/删除规则，以及加密秘密规则（所有秘密工具需 `encrypt`、`vein_secret_update` 还需 `modify`、`vein_secret_encrypt` 生成的 `field` 须原样写入笔记、`vein_secret_update` 先更新密钥库再写笔记的非事务更新、`vein_secret_reveal` 仅限用户当前对话明确请求，以及 `vein_secret_use` 的 URL 结构限制与无策略/白名单/Authorization+Basic 编码规则）。
- **删除预览与确认**：`vein_delete_preview`（`readOnlyHint: true`）只读返回目标元数据、revision、警告、租约摘要、`confirmation_text` 与短期 `preview_token`；`vein_delete` 必须携带该 token 与必填的 `idempotency_key`，先校验 token 再由 `NoteService` 校验 revision、租约与幂等。token 过期、目标或 revision 不匹配时返回 `INVALID_INPUT`（`field: preview_token`）并提示重新预览确认；token 只证明预览与版本匹配，不代表人工同意，知脉无法验证对话中的同意，AI 须先展示预览并在用户下一条明确确认后再调用。删除不触碰附件；响应丢失时用同一 `idempotency_key` 与 `preview_token` 重试，成功后幂等重放返回 `already_deleted: true` 与 `receipt`。
- **工具 schema、回执与错误**：每个工具定义带 `title` 与 `annotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`；除 `vein_secret_use` 的 `openWorldHint: true` 外均为 `false`），输入 schema 声明 `additionalProperties: false` 及 `oneOf`/条件约束（`vein_read` 的 id/path、`vein_create` 的 verified 条件、`vein_update` 的 body/append 互斥、`vein_verify` 的 review 互斥、`vein_lease` 的 renew/release 令牌），未知参数返回 `INVALID_INPUT` 并带 `field` 与 `details.unknown_arguments`。写工具（create/update/verify/trust/move/delete/lease/secret_update）成功时在 `structuredContent.receipt` 附带统一回执（`tool`、`ok`、`summary`、`target`、`changed`、`warnings`，可选 `revision_before`/`revision_after`/`state`）；`vein_secret_update` 的 `changed` 为 `["body","secret"]`，`vein_secret_encrypt` 不写笔记、不返回回执；`vein_lease` 回执不含租约令牌，顶层仍返回令牌（`token`）。工具错误使用 `isError: true`，`structuredContent.error` 保留 `code`/`message`/`current_revision`/`expires_at`/`details` 并新增 `hint`、`retryable`（仅 `REVISION_CONFLICT`、`LEASE_HELD`、`BUSY`、`INDEX_UNAVAILABLE` 为 `true`）与 `field`；文本结果同步带出 `hint`/`retryable`。权限错误不会建议用 CLI 或直接改文件绕过；`details.required_permission` 还可能是 `encrypt`，密钥库未初始化时返回 `NOT_FOUND` 并提示由桌面端或 CLI 初始化。
- **加密秘密工具**：全部五个秘密工具都要求端点启用 `encrypt`，`vein_secret_update` 还同时要求 `modify`。`vein_secret_list` 只返回 `keystore` 状态与 `secrets` 元数据（`id`、`kind`、`label`、`created_at`、`updated_at`），不含策略、密钥、密文或明文；`vein_secret_use` 的 `block` 接受旧 `SecretBlock` JSON 对象、完整行内字段 `[显示](vein-secret:<payload>)` 或 `vein-secret:<payload>` 字符串，当前只支持 `action=http_request`，支持 GET/POST/PUT/PATCH/DELETE、`url`、可选 `method`/`header`（默认 `Authorization`，拒绝 Host/Content-Length 等保留头）/`header_prefix`（默认 `Bearer `；Authorization + `Basic` 时，含冒号的 `用户名:密码` 做标准 Base64，不含冒号视为已预编码凭据）/`body`/`content_type`，拒绝含控制字符的秘密做 Header 注入，20 秒超时、不跟随重定向、响应上限 64 KiB，返回 `status`、遮蔽后的 `body`、`redacted` 与 `secret_returned:false`；URL 只接受 https 或回环 http，拒绝 userinfo/query/fragment 与编码点段/斜杠/反斜杠/二次编码，没有每秘密 URL 白名单。`vein_secret_reveal` 不再有程序侧 `allow_plaintext_to_chat` 门禁，`block` 同样接受上述三种密文引用形式，只有用户在当前对话明确要求查看或允许返回明文时才应调用；一旦返回，明文进入上下文且无法撤回，这依赖客户端/模型遵守工具与协议指令，不是服务端密码学门禁。`vein_secret_encrypt` 输入 `display_text`/`plaintext`（`display_text` 必须单行、可为空、最多 160 个 Unicode 字符，不允许换行/控制字符或 U+2028/U+2029；校验失败不写入），在程序侧加密并登记新秘密（不写笔记、不返回密钥或明文），返回 `secret_id`、完整行内 `field`、`block`、`kind`/`label`/时间戳、`note_written:false`、`secret_returned:false`；AI 把 `field` 原样放进 `vein_create`/`vein_update` 正文即可写入。`vein_secret_update` 输入笔记 `id`、`expected_revision`、`secret_id`、`plaintext` 与可选 `lease_token`，复用现有数据密钥与新 nonce，先更新密钥库中的秘密元数据（`updated_at`）再按 `expected_revision` 与租约写回笔记中的字段，保留外层显示文本；两步不是同一事务：冲突或笔记写入失败时不返回成功且不改变笔记正文，但密钥库 `updated_at` 可能已更新，DEK 不变使旧密文仍可解。笔记中该 `secret_id` 必须恰好出现一处（反引号行内代码示例不计入），成功后返回新 revision、`field`、`block`、`inline`、`secret_returned:false` 与 receipt，不返回明文；并发冲突返回 `REVISION_CONFLICT`，需重新读取后按新 revision 重试。MCP 工具不接收任何密钥参数，密文只在程序侧密钥库解密；`vein_secret_list` 的 `readOnlyHint` 为 true；`vein_secret_reveal` 的 `readOnlyHint` 为 false、`idempotentHint` 为 true、`openWorldHint` 为 false（避免客户端按只读自动放行），调用仍须用户在当前对话明确请求；`vein_secret_use` 是唯一 `openWorldHint:true` 的工具，`vein_secret_encrypt`/`vein_secret_update` 是写类工具（readOnly/destructive/idempotent 均为 false）。旧 `SecretPolicy` 字段仅为密钥库完整性兼容保留，不执行，也不出现在响应摘要中；`block` 若被改动、使用了别的秘密 id 或未知密钥库条目，认证/查找失败，不返回明文。
- **传输**：stdio 为按行 JSON-RPC 2.0，stdout 只写响应；HTTP/HTTPS 为无状态 Streamable HTTP 子集，单端点 `POST /mcp`、JSON 响应，通知/响应返回 `202`，不支持会话头、GET SSE 或 DELETE，请求体上限 2 MiB。支持的协议版本为 `2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25`，未知版本回报 `2025-11-25`。
- **鉴权与网络**：每个端点使用自己的 Bearer 令牌并做常量时间比较；缺失/错误令牌返回 `401`，一个端点的令牌不能访问另一个端点。明文 HTTP 只允许绑定回环地址；非回环必须使用 HTTPS。HTTPS 使用配置的 PEM 证书/私钥；首次启用且未提供时会生成自签名证书（SAN：`localhost`、`127.0.0.1`、`::1`）。HTTP 与 HTTPS 可单独或同时运行，各自拥有监听地址/端口、令牌与写入权限；同时启用时不能使用相同的地址与端口。
- **一致性**：所有工具进入同一个 `handle_message` 与 `call_tool`，复用 `NoteService` 的写锁、revision、租约、幂等、路径与 `folder` 校验；请求处理还包含正文一级标题/frontmatter 校验。HTTP 与 stdio 共用同一套 JSON-RPC 方法（含 `prompts/list`、`prompts/get`）；HTTP 是 JSON 子集，不是带服务器推送的完整 Streamable HTTP 实现；客户端兼容性由客户端决定。

配置、权限、工具参数与错误恢复详见 [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md)，安全边界见 [../SECURITY.md](../SECURITY.md)。

## 8. 桌面端与运行时

- **元数据优先启动、正文按需读取**：`workspace_bootstrap`/`workspace_snapshot` 只读取受管笔记的 frontmatter 头部与元数据，不再读取全部正文或计算全量 revision；返回的 `WireNote` 带 `contentLoaded=false`、空 `markdown`/`revision`（旧 payload/mock 缺该字段时按已加载处理）。非人工来源但声明可信的笔记在正文未载入前以 `review`+`provisional` 保守展示，不会在启动期误显示为有效 trusted；打开后从完整正文重新计算精确 trust/摘要。前端在打开标签、编辑、保存、信任/核实、归档、重命名、拖拽换组等任何使用正文或 revision 的路径前先调用 `vein_read`（可带启动时的路径提示，失效时回退按 id），加载前不挂载可编辑空块、不自动保存、不以空正文覆盖磁盘；带竞态序号与加载去重，旧 mock 兼容。`vein_read` 仍返回完整正文、revision、精确 trust 与警告。
- **按需索引、图谱与搜索**：启动过程与 5 秒运行时轮询不再触发索引状态重建（`runtime_snapshot(include_index=false)`）；设置/数据页、全文搜索、图谱与反链按需使用后端 `vein_search`/`vein_graph` 与 core 缓存。前端本地快速搜索在无后端结果或失败时回退已加载笔记的标题/标签/摘要，并明确提示；图谱与反向链接优先使用后端链接图，同时合并本地未保存编辑；评审“断链”在需要时按需补全未加载来源。该设计以启动延迟换取打开/首次搜索/图谱的一次性成本：10k 首次按需建索引约 5 秒，期间 core 后端互斥锁可能让写请求短暂排队；未加载笔记的正文编辑功能不可用，这是明确的边界而非静默降级。
- **首次启动与笔记库位置**：`AppState::open` 先判断启动来源：显式 `--vault` / `VEIN_VAULT` 直接尝试打开，失败仍显示加载错误页；否则读取本机配置目录的 `vault-location.json`，已记录且可用的笔记库直接打开主窗口，缺失/不可访问/不是知脉笔记库时进入恢复态 `onboarding`，没有记录则进入选择态，默认候选为 `Documents/Vein`，不会自动创建文件。`vault_location.rs` 的 `probe_vault` 区分新建、已有、非空不可用与不可访问；`onboarding_open_vault` / `onboarding_retry_vault` 使用异步 Tauri 命令，避免在事件循环主线程执行建库与创建主 WebView 造成阻塞；前者只在用户确认后打开/创建后端，恢复态的重试不允许借机创建空库。主窗口与 `onboarding` 在 `tauri.conf.json` 中都为 `create: false`，setup 按待处理状态只创建其中一个；`onboarding` 为固定 680 × 520、不可调整/最大化、无系统装饰的窗口，前端在 `index.html?window=onboarding` 渲染 `Onboarding.tsx`（自绘标题栏只保留最小化/关闭，无品牌标识与底部分割线，内容与底部操作栏四周统一 32px 留白）。此时关闭小窗且没有主窗口会退出应用。`vault_change_location` 先由界面保存当前未落盘修改，再在后端锁内停止旧运行时、校验目标：空或不存在的目标复制到新库（跳过锁、租约与索引等临时状态，原库保留），已有知脉笔记库直接切换；打开或保存位置失败时回滚并重开旧库。`SettingsModal.tsx` 的“数据与索引”页显示当前路径/笔记数并提供「更改位置…」，成功后重新载入界面以连接新库。
- **书库文件夹与拖拽**：`Library.tsx` 的标题为「笔记库」，视图选项（筛选）按钮右侧是「新建文件夹」；`FolderCreateModal.tsx` 在输入框下校验空名、60 字符、路径分隔符/控制字符与重名，并调用 `vein_create_folder`。`App.tsx` 在 bootstrap 后调用 `vein_folders`，用 `lib/folders.ts` 把内置分组、笔记使用的分组和持久化的空自定义文件夹合并为侧栏树；空自定义文件夹来自 `.vein/folders.toml`，`vein_delete_folder` 只移除自定义持久化记录，内置「原则」「工作方式」「项目」「草稿」始终保留为空分组并显示提示。笔记行用 Pointer Events 拖拽（鼠标移动 6 px 启动、触屏长按 400 ms 启动，菜单按钮不触发），显示目标高亮、ghost 与「松开移至此处」，靠侧栏上下边缘自动滚动；释放后先等待/合并该笔记的在途保存，再保存新 `folder`，失败只回滚分组字段，成功 Toast 6.5 秒内可撤销。触屏长按以笔记行的 `touch-action: none` 换取拖拽识别，代价是从笔记行起手不能纵向滚动列表（可从文件夹行或空白处滚动）。
- **全局悬浮滚动条**：`lib/overlayScrollbars.ts` 在 `main.tsx` 挂载应用后安装；`app.css` 隐藏原生滚动条，模块为实际可滚动的区域在固定层上投影 4 px / 6 px 的细滑块（13 px 命中热区、至少 28 px 长），支持拖动滑块、点击轨道与在轨道上滚轮，滚动后保持 1100 ms 再以 140 ms 渐隐，并自动纳入动态弹层与 portal。`.app` 内的层使用 z-index 118（低于 Toast 120），portal 到 `body` 的层使用 z-index 1000；标签栏 `#docTabsViewport` 与 `.library-main` 不投影悬浮滚动条。
- **反向链接与链接定位**：`lib/backlinks.ts` 从后端链接图记录与当前载入的 `notes` 本地正文合并派生 `DerivedBacklink`：扫描 `lead`/`p`/`quote`/`callout`/`list`/`tasks` 块 HTML 中的 `a.wikilink[data-link]`，按 core 的 wiki 规则解析目标：`id:<ULID>` 仅按唯一稳定 id 匹配（候选数组里缺 id 或同 id 多候选都不解析，也不回退标题；磁盘上重复 id 的文件由核心读取返回 `AMBIGUOUS_ID` 与 doctor 报告，桌面端按 id 建表只保留一条）；旧式目标无论是否含 `/` 都按标题、frontmatter aliases（忽略大小写）匹配，另外无 `/` 时按文件名 stem、含 `/` 时按 Markdown 文件相对路径后缀匹配；多篇笔记命中同一目标视为歧义并忽略，只在 Markdown 规则零命中时回退前端 id。工具栏插入、`[[` 补全与选中文字转链接对 ULID 笔记写入 `id:<ULID>` 目标（保存为 `[[id:<ULID>|显示文字]]`），演示模式或非 ULID 前端 id 仍写旧式标题目标。按目标出现序号生成记录（来源 id/标题、类型、引文、所在小节、原始目标与 `occurrence`）；未解析目标忽略。桌面后端 `WireNote` 额外输出 `aliases`，前端 `Note` 保留 `path`/`aliases`，保存后若文件名或别名变化则同步这两个字段供后续解析。该实现是已载入笔记正文的即时派生，不读取后端 LinkGraph，也不扫描表格单元格等其它块，覆盖范围与 core 的完整链接图不同。三维图谱的 `graph/dataset.ts` 与评审/巡检的 `lib/review.ts` 的断链判定也复用这套身份解析：`id:` 目标按稳定 id 查找，旧式目标按 `#标题`/`#^块` 锚点前的名称对照标题，因此新链接不会被误报为未解析引用。`App.tsx` 用 `deriveBacklinks` 生成面板数据（后端与演示模式都只显示派生结果，不再回退静态种子记录）；点击反向链接打开来源并请求 `occurrence` 定位，`Ctrl/⌘` 使用新标签打开。正文 `a.wikilink` 在阅读模式或 `Ctrl/⌘` 点击时由 App 解析并打开；带 `#标题` 的目标会请求 `anchor` 定位，按标题文本或与 core 一致的 slug 规则匹配唯一标题，重复标题不猜测定位；`#^块` 可以打开目标笔记但编辑器目前无法把 Markdown 块 ID 映射到前端块，不会滚动到对应块。`PaperEditor.tsx` 在加载后查找第 `occurrence` 个同目标链接或唯一标题块，滚动到块中心并临时高亮 `.block-unit.is-link-reveal`，完成后通过请求 id 向 App 确认清除；定位请求会取消该次导航的滚动恢复，避免覆盖跳转结果；若目标标签在跳转完成前被切走，App 会清除陈旧请求。反向链接页签和标题按去重后的来源笔记数显示，列表保留每处引用。可编辑内联文本在链接边界拆分（例如待办、列表或正文中按 Enter）时，空 `<a>` 克隆壳由 `sanitizeInlineHtml` 丢弃，绝不以 `data-link`（真实稳定身份常为 `id:<ULID>`）充当可见标签；有文字的链接保留标签、目标、`href` 与 class，稳定 id 只保存在链接的 `data-link` 中。
- **标签页视图状态**：`App.tsx` 的 `tabViewStatesRef` 按标签保存模式、脉络/附加功能状态、`contextTab`、当前活动标题与 `docScroller` 滚动位置，`saveCurrentTabView` / `restoreTabView` 在打开、切换、关闭、归档与新建路径上调用；`restoreTabView` 没有记录时沿用 `noteViewDefaults` 的首次打开默认值，并把 `contextTab` 重置为大纲、活动标题置为该笔记首个标题或空，再通过 `requestAnimationFrame` 在 PaperEditor 重新挂载后恢复滚动；新建标签与新建笔记同样重置为大纲与空活动标题。`applyBackendBootstrap` 清空该 Map 与待恢复滚动。标签切换不清空正文状态（输入时已写入 App state），但光标与选区不是已保存状态的一部分。
- **界面**：`crates/vein-desktop/src/App.tsx` 管理书库、标签页、元数据/信任/归档/移动弹窗与设置；`PaperEditor.tsx` 实现块编辑、阅读、大纲、反向链接和单篇阅读样式；`GraphView.tsx` + `graph/` 实现图谱，其中 `graph/archived.ts` 统一归档笔记的标签、摘要与无障碍文案：`engine.ts` 把归档节点画成空心实线圆环并使用弱化标签颜色，活跃节点为实心点，未解析引用为虚线空心环，归档节点不参与光晕；`SettingsModal.tsx` 负责七个设置分类（导航顺序为 AI 与 MCP、加密密钥、巡检与通知、数据与索引、图谱、外观、更新与关于），提供 stdio 与两个**完全独立的 HTTP / HTTPS 区块**：各自有开关（开启后才展开）、多选写权限控件（「创建」「修改」「删除」「加密」四项彼此独立可任意组合，全不选为只读，读取/检索始终允许；只有勾选「加密」才能使用加密内容；直接以权威 `permissions` 列表保存，旧 `write_mode`/`write_enabled`/`allow_delete` 仅用于迁移输入和保守镜像且从不授予 `encrypt`）、独立 Bearer 访问令牌（生成/轮换/复制）、监听地址与端口、客户端配置二级弹窗（HTTPS 另有 TLS 证书）；每个客户端配置弹窗只保存/复制本协议的一份 JSON；“诊断详情”按端点显示统一的写权限摘要（如“创建、修改、删除、加密”）；归档管理按归档时的来源文件夹标签分组（优先 `archiveReturnLabel`，再按标签、显式 folder、笔记标签回退，并按书库文件夹树顺序排列）；取消归档时清除来源记录。设置中的持久化开关、写权限复选项与自动更新按各自真实 Promise 维护 pending，`interaction-states.css` 给目标态滑块内嵌旋转环、复选项行尾 spinner，并为密钥读取、加密内容“正在解密…”补上旋转环与 `prefers-reduced-motion`；主题三态点击后立即应用，不经过伪加载。设置页的 MCP 配置/权限/开关、巡检与保存配置、索引重建等成功结果只通过顶部 Toast 反馈，不再追加行内成功条或底部常驻摘要；校验、应用、密钥与巡检失败仍保留就地错误原因，诊断详情按钮贴右并可展开完整信息。MCP、巡检、密钥卡片、图谱/外观/更新底部及 AI 访问弹窗的重复说明注记已移除，卡片必要描述、键指纹提示、密钥保护/备份能力与 AI 明文边界不变。`lib/folders.ts` 统一书库归组（显式 `folder` 优先，缺失时沿用旧标签映射，最后落入草稿；自定义文件夹使用编码后的 UI id），`lib/httpClientConfig.ts` 生成按协议客户端配置的纯逻辑，`lib/writePermissions.ts` 负责四项独立权限的排序、切换、摘要与访问标签，均供 Node 测试；`DocumentModals.tsx` 的笔记信息表单提供 `folder` 字段；桌面后端 `WireMetadata.folder` 透传该字段，旧前端省略字段时保留原值、空字符串清空；`UpdateCenter.tsx` 渲染“…”应用菜单、软件更新弹窗与不含 logo 的“关于知脉”：关于弹窗顶部采用与通知中心一致的 16px 标题和统一关闭按钮，正文居中展示“知脉 Vein”字标、品牌蓝紫细线、简介与双栏版本/GitHub 信息卡，仅保留软件名、一项简介、实际版本号与 GitHub 仓库链接（链接用达标的链接蓝并带外链图标）。`IconMark.tsx` 在浅/深色统一使用新彩色主标志；`NotificationsModal.tsx` 右上角只有统一关闭按钮，工具栏提供无图标的“全部删除”（危险底色）与“全部已读”，并按未读/通知总数维护禁用态与独立空态。`PatrolDetailDialog.tsx` 在通知中心之上渲染二级巡检详情，顶部采用标准 16px“巡检详情”标题与同一关闭按钮，正文保留报告标题、只读元信息、摘要、发现、统一“笔记筛选”与底栏；历史无快照防御态只展示通知自身标题、时间与正文并标“历史通知”和未保存明细。全部弹窗（表单、确认、设置内二级、更新、关于、通知与巡检）共用 24px 四边安全区；`tokens.css` 中 `--modal-inset` 与 `--modal-footer-inset-bottom` 均为 24px，`pages.css` / `updates.css` 不再按区域单独使用 16/18/20/22px 外部补丁，关闭按钮以 32px 点击盒外沿对齐，正文内部间距保持不变。`useUpdater.ts`/`updaterClient.ts` 协调更新状态、自动检查/下载与浏览器演示后端。绝大多数可见标签为中文，`README.md` 提供英文概览，`README.zh.md` 提供中文版。
- **编辑器布局与提示**：`PaperEditor.tsx` 按实测可用宽度决定将哪些尾部工具移入“更多编辑操作”（保留固定的块类型、标题级别、插入链接入口；锁图标「插入加密内容」属于可收纳的插入组，工具栏收紧时优先收纳表格与分割线，工具栏至少保留 260 px，窗口不超过 1284 px 时收紧间距）；`src/lib/editorLayout.ts` 的纯函数接受 `ToolbarMetrics`，默认值对应真实 CSS（图标按钮 32px、组间隙 2px、分隔符 8px、内距 4px、溢出按钮 32px+2px margin），`PaperEditor.tsx` 从工具栏 computed style 读取实际值，块类型/标题选择器宽度仍用 DOM 测量，避免旧 28px 估算让“更多编辑操作”滑到编辑/阅读切换条下。`App.tsx` 用同一工具栏预算实测头部与页面/边缘 gutter，约束左右栏拖拽、键盘调整、隐藏重开与窗口缩放，避免 CSS 过渡期间侵入顶栏；书库头部成为宽度容器，实际宽度不超过 204px 时隐藏栏目名并让四枚工具贴右（180px 最小宽度下全部完整，220px 恢复标题）。大纲以单行省略显示，悬停/键盘焦点滚动，ResizeObserver 重测并处理减少动态效果；工具栏与 `[[` 补全把 wikilink 程序化插入后通过 `editor/emptyState.ts` 同步 contenteditable 的 `data-empty`（`Editable.tsx` 输入路径共用同一判断），避免空块占位提示叠在真实链接文字上；复制 stdio / HTTP 配置等反馈通过 `Dialogs.tsx` 的可见 Toast（`is-visible`）呈现。
- **控件尺寸系统**：桌面端 `styles/tokens.css` 定义 `--control-*` 三档变量（高度 28/32/40、字号 12/13/14、图标 14/16/18、输入/按钮内距、gap、圆角，以及 `--checkbox-size`、`--switch-width/height`、`--segment-pad`、`--switch-spinner`），`[data-size="small|medium|large"]` 在控件或模块根上整体切换，默认 medium；`.page-action.small` / `.is-large` 与 `.onboarding-button.small` 仅保留兼容别名。`app.css` / `pages.css` / `states.css` / `interaction-states.css` / `updates.css` / `onboarding.css` 中的按钮、图标按钮、输入框/文本域、下拉触发器与选项、远程搜索、日期/时间输入与弹层（时间轮盘行高与内边距随档位计算）、选项胶囊、开关、待办复选、分段控件、轻链接、应用菜单项均消费这组变量；桌面端 63 处旧 `page-action small` 已移除并回到默认 medium。特殊紧凑模块显式使用 `data-size="small"`：代码块标题栏（`.block-code-head`，输入与图标同为 28/12/14）、表格工具条（`.table-tools`）、书库文件夹快捷按钮（`.folder-action-btn` / `.folder-new-btn`）、图谱浮层（`.graph-inspector` / `.graph-zoom`）；首次启动主行动按钮使用 large、路径选择按钮使用 small。标题栏/标签栏 chrome 维持 28px 密度、块把手与笔记行微型快捷操作保持各自的专用命中区，不属于通用控件档位。写权限「创建 / 修改 / 删除 / 加密」触发框统一为 200px，摘要过长时单行省略且 `title` 保留完整文字；展开列表带右侧 hint 时独立使用至少 240px，无 hint 列表仍与触发框一致/至少 200px，普通设置下拉保持 200px。`tests/desktop-ui.test.mjs` 在真实 Chrome 中核对编辑器/设置页控制高度、字号、图标与三档 `data-size` 的计算值，以及写权限触发器 200px、带 hint 列表 240px、选项标签与释义不截断。
- **链接插入与编辑**：`PaperEditor.tsx` 在编辑态对 `#blocks` 内的 `a.wikilink` 监听悬停/移出并在 160 ms 后收起四图标工具条（打开笔记、编辑链接、复制链接、移除链接）；工具条位置随换行重算，滚动/缩放收起。进入编辑态时移除链接的 `href`/`contenteditable`，普通点击放置光标、`Ctrl/⌘` 点击或工具条“打开笔记”调用 `onOpenWikilink`，阅读态左键直接打开；存储的 HTML 仍由 `sanitizeInlineHtml` 还原可点击锚点。链接蓝字无下划线（`--wikilink`：浅色 `#1f6feb`/深色 `#7aaaff`，悬停浅蓝底与 `focus-visible` 描边），独立 HTML 导出的内联样式同步为蓝字无下划线。`PaperEditor.tsx` 的根 `beforeinput` 捕获处理器把位于链接或加密字段文字末尾/父级紧跟其后的普通输入重定向到元素之后的文本节点（元素中间输入仍走既有内联编辑；空加密标签的占位点击仍可补写显示文字）。中文输入法组合通过 `compositionstart` 处理：识别链接或非空加密字段在标签末尾、父级紧后边界、紧后文本节点 offset 0 与包裹容器内末尾的真实边界，在实际光标边界插入临时零宽文本锚点作为组合起点；组合开始前先结算此前输入，组合期间跳过 live DOM 规范化并暂停逐次历史与自动保存，任务、列表、表格与代码块输入路径同样受组合状态约束；`compositionend` 清理锚点、保留光标与提交文字，统一规范化后按一次编辑提交（取消或未变化时不新增历史也不清空重做），避免 Chromium 丢失 preedit、记录中间态或把中文、全角标点并入标签（标签中间组合仍走内联编辑）。工具栏「插入链接」与悬停铅笔编辑复用 `components/editor/LinkEditForm.tsx` 的 `.popover.link-edit-form`（`variant` 区分 insert/edit；portal 到 `body`；仅「文本 / 链接 / 确定」两字段与深色主按钮 `page-action is-primary`，没有清空 X、取消按钮、旧标题或状态行）。插入入口仅在当前有正文光标或选区时启用，无光标时按钮禁用；有选区时文本默认选中文字、确认前不改正文；若克隆选区起止节点位于已有 `a.wikilink` 内，`LinkEditForm.validateDraft` 与 `saveInsertLink` 会拒绝确认，在链接字段显示内联错误并保留表单，避免产生会被外层链接拍平的嵌套结构；只有光标时先在光标处替换为真实 `a.wikilink[data-insert-link-draft]` 占位「链接」，「文本」输入经由 `onDraftChange` 实时改写占位文字，输入或选择目标时实时更新占位链接的 `data-link`（目标解析与稳定 ID 规则见下），按 Esc（先收列表再关弹窗）或再次点击工具栏插入按钮会移除占位并恢复原光标/选区；点击弹窗外也会移除占位但不抢回焦点，确认时再写回或补全占位并调用 `commitEditedInlineTarget`。编辑已有链接时表单打开保留当前文本与目标；`LinkEditForm` 的 `onDraftChange` 驱动 `syncEditLinkDraft` 实时更新正文 `textContent`/`data-link`（文本仍自动跟随目标标题时同步更新），取消则恢复打开前的文字与目标，确认后写入历史与自动保存。共享 `components/editor/RemoteSearch.tsx` 提供搜索图标+输入框（无清空 X）与 body portal 结果列表（锚在触发器下方约 6px、宽度随触发器；180 ms 防抖、过期 token、加载/无结果/选中状态、单行标题+右侧标签/更新时间+选中勾）；两种链接表单的结果加载后都不预选任何候选，首次按 ↓ 选中首项、首次按 ↑ 选中末项，之后循环，Enter/「确定」采用高亮候选或当前输入，加载期间不提交。编辑和插入表单分别锚定在链接、选区或占位下方约 10px；`lib/linkEditing.ts` 维护目标搜索排序、`pendingLinkCandidate` 与编辑目标的初始值/稳定 id 保留规则，供组件与 Node 测试共用；所有写入复用 `recordEdit` 与自动保存，可撤销/重做。

- **加密秘密的桌面接入**：`SettingsModal.tsx` 在「AI 与 MCP」之后增加带锁图标的「加密密钥」分类；切换到该页会自动调用 `secret_key_status`（经 `SecretStore::init_or_open` 确保当前 vault 的密钥库初始化），展示真实 `KeyStoreStatus` 的主密钥卡片：已自动生成状态、`MK-…` 指纹、保护方式（`windows-dpapi` 显示为系统凭据、`device-file` 显示为设备密钥文件）、创建/最近轮换时间、真实 `secrets_count` 与“已启用”状态；界面不显示真实密钥，也不提供自定义密钥输入或复制密钥按钮。若 `secret_key_status` 读取失败或密钥库损坏，页面展示错误、重试与不可用卡片；更换主密钥和导出恢复备份禁用，导入恢复保持可用，只有导入成功后才刷新状态。确认「更换主密钥」调用 `secret_key_rotate`（只重新包裹全部现有数据密钥，不改写笔记）；导出恢复备份时要求两次口令一致且恢复口令至少 12 个 Unicode 字符，调用 `secret_key_export` 后把返回的 `.veinkey` 文本交给 `downloadTextFile`（下载位置由系统/WebView 行为决定）；导入恢复读取 `.veinkey` 文件并调用 `secret_key_import`，后端先验证再替换本机密钥库且不改写笔记。`PaperEditor.tsx` 通过 `lib/secrets.ts` 接入行内加密字段：工具栏锁图标属于插入组（窄宽度下表格与分割线先被收纳，锁按钮保留更久），仅当前有正文光标或选区时启用；只有光标时先在该处创建 DOM-only 的 `.vein-secret-field[data-secret-draft]` 占位（默认显示「加密文本」，不写模型、无密文 payload），`SecretInsertForm` 通过 `onDisplayChange` 实时改写占位标签；取消按钮、Esc 或再次点击锁按钮会经 `closeSecretInsertPopover` 移除占位并恢复光标；点击弹窗外也会移除占位但不抢回焦点。选中文字时用选区文字预填显示文本，确认前不创建占位；插入 popup 锚定选区或占位下方约 10px；显示文本必须单行（可为空、最多 160 个 Unicode 字符、无换行/控制字符或 U+2028/U+2029），空标签仍保留字段与 payload 且可点击占位区域补写（正常字段与占位文字使用 inline，空标签用 inline-block 占位热区）；行内字段与占位统一为红色、无锁标记、无下划线（`--encrypted`：浅色 `#dc2626`/深色 `#f25a5a`，悬停浅红底；`.vein-secret-mark` 为存储/DOM 兼容保留但 `display:none`）；前端采用与 core 一致的最大反引号 run/跨行/未闭合 code span 语义，且插入、直接编辑与序列化均执行单行、≤160 Unicode 字符、无控制字符校验；实际加密内容必须非空，确认后由 `secret_create` 生成新秘密并把行内字段插入当前块，随后走既有自动保存。编辑态下外层显示文本可直接点入修改（不重新加密、密文 payload 不变）；只有光标时 `submitSecretInsert` 成功后把占位替换为带 `data-secret` 的正式字段（失败保留占位并显示内联错误），光标位于字段显示文字末尾或字段紧后继续输入普通文字时，新文字落到字段外（中间输入仍修改显示文字；中文输入法的预编辑与提交中文、全角标点在末尾或紧后同样留在字段外，字段内组合仍修改显示文字）；加密字段内仅支持纯文本，格式与链接工具不作用于字段内部。清除格式、行内代码、粗体、链接、粘贴或插入字段等选区操作若跨过或部分覆盖加密字段会被拒绝，避免删除或重建字段；字段前有奇数个连续反斜杠时，序列化会补一个反斜杠，防止 token 的 `[` 被 Markdown 转义而把 payload 泄漏为普通文本。编辑态悬停字段只出现编辑（铅笔）与移除（断开链接）两个纯图标工具条（`showSecretHoverBar` 仅 `mode=edit`），没有独立的全页查看页签或查看图标；`handleBlocksPointerMove` 在字段内移动时保底重开已关闭的编辑工具条或阅读预览并校正位置；编辑 popup 经 `secret_decrypt` 显示并可复制/编辑实际内容，定位在字段下方约 10px；阅读模式悬停字段改为显示 `SecretReadPreview` 只读明文卡片（`role=dialog`、260px 宽，浅灰圆角内容区使用 `background: var(--settings-input-bg)`，标题「加密内容」、右上角 28×28 的 `secretReadCopy` 复制按钮；`decryptSecret` 在卡片本地状态保存明文，复制成功后显示勾选与「已复制」；卡片不含输入框或编辑操作，鼠标可从字段移入卡片保持，离开字段与卡片 160ms 后收起；文档捕获的滚动（含表格/代码块内部滚动）、缩放、点击外部、切回编辑或切换字段时立即收起并重置复制状态）；保存调用 `secret_update` 重新加密并更新密钥库记录，成功后把新密文 payload 写回字段并进入笔记自动保存，外层文本不变；密钥库更新与随后的笔记保存不是同一事务，笔记保存失败/冲突时字段改动不落盘，但 DEK 不变所以旧密文仍可解。移除立即把字段恢复为纯文本显示标签、降级撤销/重做历史中仍引用该 `secret_id` 的快照，并通过 `onSecretUnreferenced` 把 id 记入 App 的待清理集合，不在移除时调用 `secret_remove`，也不会当场删除密钥库条目；`secret_remove` 命令仍保留用于直接丢弃条目。`App.tsx` 在笔记成功保存（含归档/移动触发的保存）且没有其它脏笔记时，经 `lib/secretPrune.ts` 的纯逻辑调用 `secret_prune`，后端扫描全部落盘笔记后只清理无引用条目；一次 `prune` 调用成功后从内存队列退休全部请求的 ids（仍被引用的条目留在密钥库，之后再次移除该 id 时重新入队）；读取/密钥库失败时整体失败、不删除并保留下次重试；队列仅存于当前会话内存，退出或未完成清理可能留下未引用条目但不会误删被引用密钥；`secret_prune` 委托核心持同一 `VaultLock` 完成全库扫描与一次批量删除/原子写回，不初始化密钥库。`markdown.ts` 的 `stripSecretPayloadsForExport` 在桌面“导出为独立 HTML”时把行内字段降为显示文本并移除 `data-secret` payload，`renderExportCodeBlock` 把旧式 `vein-secret` 围栏块替换为不含密文或围栏文本的占位提示（`此处原有一块加密内容，独立 HTML 导出不包含密文。`；其他代码块照常输出），`sanitizeInlineHtml` 只按校验后的显示文本与 payload 重建字段（空标签合法）；导出还会对文档标题、标题块、表格单元格、普通代码块、行内代码示例中的同形 token 或裸 payload 做统一掩码/占位，确保不输出密文。桌面编辑器内仍不把旧式围栏块渲染为加密控件，仍按普通代码块显示；这只限制编辑器呈现，不影响导出遮罩。
- **Tauri 命令层**：`src-tauri/src/lib.rs` 暴露 `workspace_bootstrap`、`vein_create/save/verify_personal/trust_review/set_status/delete/read/rename`、`vein_folders`/`vein_create_folder`/`vein_delete_folder`、`vein_graph`/`vein_search`、`secret_key_status`/`secret_key_rotate`/`secret_key_export`/`secret_key_import`、`secret_create`/`secret_decrypt`/`secret_update`/`secret_remove`/`secret_prune`、`onboarding_context`/`vault_probe`/`vault_pick_folder`/`onboarding_open_vault`/`onboarding_retry_vault`/`vault_change_location`、`runtime_*`、`update_*` 与窗口命令。`desktop_backend.rs` 将请求映射到 `NoteService` 与 `DesktopRuntime`，在首次打开真正的新 vault 时调用 `bootstrap` 并只写入一次入门笔记；既有空库或含未纳管 Markdown 的目录不注入。`vein_read` 接受启动时的可选路径提示，命中且 id 匹配时直接按路径读取，失效则回退按 id。
- **图谱视图模式与全屏**：`graph/types.ts` 与 `graph/layout.ts` 共享 `classic`（默认「经典星团」，420 单位剔除、固定相机平移范围）与 `wander`（「无界漫游」，按画布窗口裁剪、不设平移边界）两种模式；`GraphView.tsx` 在两者间复用同一画布、节点上限与 81 个相机相对星尘，`wander` 还给星尘叠加漂浮/呼吸并在系统减少动态效果时停用。`[ui].graph_mode` 随桌面设置持久化，缺失时按 `classic` 加载，旧未知值在读取时规范化回写；`App.tsx` 负责沉浸全屏状态，并通过 Tauri 命令 `window_set_fullscreen` 切换原生全屏，`Esc`、切换标签或打开弹窗都会退出。全屏只保留画布与右下角视图控制（退出全屏 + 缩放），画布铺满窗口，控制组仍保持距窗口右/下各 25px。
- **应用内更新**：`src-tauri/src/updater.rs` 提供 `UpdateManager`。它请求官方仓库 `https://github.com/sorbte/vein/releases` 的公开 Release 列表，按渠道选择最高语义版本（预览构建使用 prerelease 发布，不提供不高于当前版本的发布），并按当前平台选择安装包与 `SHA256SUMS.txt`；下载地址必须匹配官方发布前缀。下载在后台线程流式写入配置目录 `updates/` 的按下载代次命名暂存文件，同时计算 SHA-256，与校验清单核对大小和摘要。取消会立即将状态恢复为可重新下载，并令旧代次线程的进度、成功或错误结果全部失效；旧线程只清理自己的暂存文件，不能覆盖新下载。失败会清理未完成文件。成功的安装包及摘要保存在 `update-state.json`（自动更新开关、上次检查时间、待安装包）；重启时仅在待安装版本仍高于当前版本且属于当前渠道时恢复“已下载并通过校验”，已升级到该版本或更高版本后自动清理旧包，避免重复安装、阻塞后续更新或降级。前端点击“重启并安装”会先等待或保存尚未落盘的笔记修改，保存失败/冲突时取消安装；安装命令会再次核对版本、本地文件摘要，然后启动系统安装程序并退出应用；不执行无确认的安装或重启，不替换应用可执行文件。自动更新仅自动检查与下载，默认关闭；手动检查、下载与安装始终由顶栏“…”应用菜单或更新弹窗触发。预览版更新也不依赖 Tauri updater 插件或发布侧签名清单。
- **单实例**：桌面壳在 setup 之前注册 `tauri-plugin-single-instance`，并把后端初始化延后到 Tauri setup 中进行。Windows 使用命名互斥量、macOS 使用 Unix socket、Linux 使用会话 D-Bus 来识别已有实例；Linux 会话总线不可用时插件会记录警告并退化为允许启动新实例。正常情况下，重复启动由插件把激活转发给首个实例并立即退出，不会初始化后端、HTTP/巡检/文件监听、WebView 或托盘；首个实例调用 `show_main_window` 显示、取消最小化并聚焦已有窗口（没有主窗口时优先显示首次设置的 `onboarding` 小窗）。单实例锁不包含 vault 参数；通过设置页更换位置时可直接在已有实例内完成，无需退出；启动时传入的 `--vault` 等参数在已有实例上不会生效，需先退出已有实例。
- **启动可见性**：主窗口与首次设置小窗在配置中都为隐藏且不自动创建，setup 按 `AppState` 的待处理状态只创建 `onboarding` 或 `main` 之一，并沿用初始可见性判断（`--hidden`、托盘可用与启动期间是否收到再次启动请求）。`StartupVisibility` 记录启动是否完成及是否收到再次启动请求；`--hidden` 开机自启在托盘可用时保持隐藏，但初始化期间到达的再次启动请求仍会在就绪后唤回当前窗口；托盘不可用时回退为显示窗口。`onboarding` 创建后会再次强制退出全屏，确保固定小窗约束生效。前端在 `backendStatus === "loading"` 持续超过 4 秒后把 `LaunchScreen` 切到设计稿的 slow 文案（`知识库有点大，正在整理本地索引与连接…`）；加载成功、失败或开始新的加载尝试时清理计时器并复位。`LaunchScreen.tsx` 使用 `public/brand/vein-logo-loading.svg`（来自用户提供的 `logo-loading.svg`，保留原始 3.4 秒液滴形变帧序列，裁到 812×812 等比方舞台）作为左侧 164–176px 形变主标志；右侧 244px 左对齐列承载「知脉」、VEIN、状态文案与弧形流星尾进度，文字列下移 30px 使「知脉」起始位置与 V 形可视顶部齐平、整列高度与标志可视高度相近。进度由两端渐隐的浅弧轨道和两道从透明紫渐变到蓝/亮青头的流星尾组成，半周期错开循环。`prefers-reduced-motion` 时 `<picture>` 切换到 `vein-logo-loading-still.svg` 的 0 秒首帧，流星尾停为居中的单条静态尾迹；启动页仍使用三句文案轮换与不定进度语义，slow 阈值仍为 4 秒。
- **保存与并发**：前端在编辑后约 700 ms 自动保存，`Ctrl/⌘ + S` 立即保存；每次保存携带载入时的 revision。若源文件被外部修改，`REVISION_CONFLICT` 会显示冲突提示，需从磁盘重新加载并合并。运行时会通过 `notify` 记录 vault 变化，但当前桌面端不会因外部编辑自动重载正在显示的笔记；请使用“从磁盘重新加载”或重新打开笔记。正确性来自每次操作的对账与 revision。
- **运行时**：`DesktopRuntime`（[crates/vein-runtime/src/lib.rs](../crates/vein-runtime/src/lib.rs)）组合设置、HTTP/HTTPS 宿主、递归监听、巡检调度、系统通知、自启与托盘驻留。设置持久化到本机 `desktop-settings.toml`（各端点的 `permissions` 列表与兼容镜像等），巡检状态与通知中心在 `patrol-state.json`；两者不在 vault。HTTP/HTTPS、自启和巡检开关默认关闭，应用内通知默认开启。
- **巡检**：调度器读取 `PatrolSchedule`（本地时间五段 Cron，兼容旧的 Daily/Interval 值），按 `PatrolScope`（时效/信任、链接结构、索引健康）调用只读 `doctor`；按稳定 finding key 去重：新出现通知一次，持续存在不重复，消失后再出现重新通知。巡检只写用户配置目录的状态，不写 Markdown，不调用 AI。系统通知失败只记录到巡检结果，不影响笔记或索引。每条应用内巡检通知保存产生它的 `PatrolRun` 快照（`run`，随 `patrol-state.json` 持久化），因此打开较旧通知仍展示那一次巡检的发现。缺少该字段的旧格式持久化通知无法与后来的巡检安全配对：运行时加载 `patrol-state.json` 时直接移除这些旧通知并原子写回状态，保留去重键、最近巡检与其他有效通知；若写回失败，本次会话仍排除旧通知并记录启动 warning，下次重试。桌面端把运行时巡检通知的目标映射为带具体类别的 `patrol:*`（`patrol:review`、`patrol:expired`、`patrol:link`、`patrol:inspect`）：点击“查看”在通知中心上方打开二级巡检详情，只显示该通知自己的快照；不带快照的运行时通知绝不回退到最新 `recentPatrol`，前端防御路径只显示通知自己的标题、时间与正文并标注“历史通知”，发现区说明未保存逐项明细（浏览器演示模式使用独立演示快照）；只有“笔记筛选”会关闭通知中心与详情，并按通知目标切换书库的评审分类（断链/引用、待复核或已过期；`patrol:inspect` 回退为全部评审相关笔记），不会停留在一个看起来没有变化的宽泛视图上。二级详情打开期间，对应已读通知即使处于“未读”筛选也保持挂载，关闭时焦点回到原“查看”按钮。旧演示通知的 `filter:review`、`note:*`、`settings:*` 目标保留直接跳转语义。通知中心工具栏还提供无图标的“全部已读”和“全部删除”：前者将所有未读标为已读；后者经 Tauri `runtime_clear_all_notifications` / `vein-runtime` 的 `clear_all_notifications` 原子清空持久化通知列表中全部已读与未读项，并将界面筛选重置为“全部”。运行时清空仅替换 `notifications` 数组，保留 `notified_keys`、`recent_run`、`last_run_at` 与巡检配置；空列表调用幂等，写入失败则返回错误且内存保持原列表。清空后通知中心显示“还没有通知”且无“查看全部”，仍有历史通知但未读为零时保持“没有未读通知了”与“查看全部”。原有 `clear_read_notifications` 与对应命令仅保留兼容，当前界面不再调用。成功结果通过顶部 Toast 提示，失败使用错误 Toast。
- **后台驻留**：只有开启“关闭窗口时驻留系统托盘”且系统托盘可用时，关闭窗口才会隐藏到托盘并继续运行 HTTP 与巡检等后台服务；否则关闭窗口会退出应用并停止这些运行时服务。显式退出始终会停止监听、调度器与 HTTP 宿主。开机自启注册 `--hidden --vault <abs> --cache-dir <abs> --config-dir <abs>`，不携带任何令牌。
- **导出**：`vein-runtime` 的 `export_note_html` 提供不执行脚本、无远程资源、带 CSP 与协议检查的单篇 HTML 输出，并在渲染前调用 `mask_secret_blocks`：行内加密字段降为可见显示文本，旧式 `vein-secret` 围栏块替换为空行，均不含密文。桌面“更多操作 → 导出为独立 HTML”由前端根据当前笔记内容生成并下载 HTML，不写回 vault；`stripSecretPayloadsForExport` 把行内字段降为显示文本并移除 `data-secret` 密文 payload，`renderExportCodeBlock` 把旧式 `vein-secret` 围栏块替换为不含密文或围栏文本的占位提示（`此处原有一块加密内容，独立 HTML 导出不包含密文。`），其他代码块保持正常 `pre`/`code` 输出；标题、表格单元格、代码块和行内代码中出现的同形 token 或裸 payload 也经统一遮罩/占位，不输出密文；编辑器内旧围栏仍按普通代码块显示。两者都不应被视为对原始 Markdown 的替代备份。

## 9. 安全与隐私边界

- 普通 vault 与桌面配置是**本地明文**。磁盘加密、系统账户隔离、备份加密由用户负责；应用不提供端到端加密。可选的加密秘密内容例外：行内字段的密文只在链接目标中、外层显示文本可见，旧式围栏块继续兼容；密钥位于用户配置目录的 `secrets/*.json`（DPAPI 或设备文件保护），不在 vault 中。桌面端「加密密钥」可导出/导入口令保护的 `.veinkey` 恢复备份；恢复口令丢失即无法恢复，丢失密钥库或设备密钥、或移动 vault 路径改变派生密钥库路径，也会使旧密文无法由本机密钥库解密，迁移前应先导出备份。桌面 UI 已接入行内字段与密钥面板，不显示或复制真实密钥。普通笔记与搜索缓存中仍可能包含用户误写的明文；只有行内字段的链接目标与旧 `vein-secret` 围栏会被遮罩，普通正文不会自动加密。
- Bearer 令牌、TLS 证书/私钥、巡检状态与通知内容保存在用户配置目录。令牌/私钥不应出现在日志、截图、聊天或仓库；Unix 上配置文件以 `0600` 写入，Windows 依赖用户目录 ACL。
- 加密秘密的边界：非 Windows 平台当前用同目录 `0600` 的设备密钥文件保护主密钥，弱于系统钥匙串；任何拥有同一 OS 账户与文件/进程访问权的程序都可能读取密钥库、DPAPI 或设备密钥，或运行 `vein secret show`（其仅要求交互终端确认，不是密码学门禁）。因此它防的是明文进入 Markdown、索引、日志与模型上下文，以及误泄漏的常规路径，不是对同账户恶意程序的强隔离。主密钥由桌面端打开加密密钥页/首次加密自动初始化或 `vein secret init` 创建；更换主密钥只重新包裹现有数据密钥，不改写笔记；更新/重新加密复用同一数据密钥与新 nonce，旧密文副本与旧备份仍可能解出旧值；移除加密立即降级字段与撤销历史，但密钥库条目只在笔记成功保存且无其它脏笔记后由 `secret_prune` 扫描全库未引用条目再清理；保存失败/冲突/未保存退出时保留条目。`vein_secret_reveal` 已无程序侧策略门禁，仅在用户于当前对话明确请求或允许时由客户端/模型遵守，不是服务端强制；`vein_secret_use` 没有每秘密目的地白名单，可向任意 https（或回环 http）目标发送秘密，是端点 `encrypt` 权限下的强能力。端点的 Bearer 持有者在启用 `encrypt` 后可调用这些工具；不要把端点令牌给不可信客户端。
- HTTP 传输只使用 Bearer 令牌，不提供多用户身份认证、CORS 或浏览器登录。非回环监听必须启用 TLS；自签名证书只适合本地/调试，远程访问应替换证书或置于受控 TLS 代理之后。
- WebView 端按块渲染 Markdown，并清洗行内标签；不执行笔记中的脚本，也不加载远程图片或远程资源。桌面端当前不打开外部链接（fail-closed）：链接被按内部链接解析，不会交给系统浏览器；导出不加载远程资源。Tauri 配置启用显式生产 CSP 与更宽的本地开发 CSP，并关闭 `withGlobalTauri`（[tauri.conf.json](../crates/vein-desktop/src-tauri/tauri.conf.json)）；capabilities 只开放列出的核心窗口权限，应用命令目前不加独立命令级 ACL。
- 桌面设置页需要展示、复制、生成和编辑 HTTP 令牌与 TLS 证书/私钥，因此受信任的内置前端会从运行时快照获得这些值。这是当前预览版的已知边界：CSP、`withGlobalTauri=false` 与 Markdown 净化用于降低脚本注入风险；加密与密钥库操作经 Tauri 命令在 Rust 侧完成，密钥库不进入 WebView，但编辑弹窗必须通过 `secret_decrypt` 把实际明文放入受信任 WebView 内存供显示、复制与保存，该内存可被内置前端脚本读取，不是内存隔离边界；界面不显示或复制真实的主密钥/数据密钥。不要向桌面窗口加载第三方页面或不受信任的脚本。
- 信任/时效标签、“AI 删除前须获用户同意”与 `preview_token` 都不是用户同意验证或系统审批。MCP 工具不能验证聊天中的用户同意；`preview_token` 只绑定被预览的 id 与 revision、10 分钟内有效，用于校验预览与版本，不代表人工同意。系统强制的不变量是独立的 `permissions` 权限列表（创建、修改、删除、加密四项；「删除」与「加密」默认关闭且需显式开启，旧配置/旧预设不会隐式授予 `encrypt`）、删除预览令牌、revision、锁、租约、幂等、路径与原子写入；权限错误不会提示用 CLI 或直接改文件绕过。`vein_secret_reveal` 的“仅用户在对话中明确请求”与秘密工具的 `encrypt` 门控不同：前者是客户端/模型行为规则，不是聊天同意验证或服务端审批。
- 未签名/未公证的预览包不提供发布链完整性保证；应用内更新只走官方 GitHub Releases，并用发布页 `SHA256SUMS.txt` 校验安装包 SHA-256，但这不是代码签名、公证或防篡改的发布签名链。自动更新下载时会通过 HTTPS 读取公开发布数据；默认尊重环境/系统代理，下载不携带用户凭据，不访问 vault 内容。

## 10. 测试与 CI

自动化测试按层组织：`vein-core` 覆盖领域/存储/索引与增量待处理队列/搜索/链接/租约/加密与密钥库/doctor；`vein-cli` 覆盖 CLI 命令、`setup`/轻量包相关命令、stdio MCP、崩溃恢复与安全模拟；`vein-mcp` 覆盖协议/18 工具/HTTP/TLS/权限/回执/Basic 认证与秘密工具；`vein-runtime` 覆盖设置、HTTP 宿主、巡检、监听与导出；`vein-desktop` 覆盖命令层、元数据优先启动/按需正文/保存保护与基准例子；前端覆盖 16 个纯逻辑测试文件与真实 Chrome UI 交互回归。具体范围、固定能力矩阵 CSV、真实论文检索评测基线、加密/PEM/账户密码/Agent 泄漏模拟与 8 小时发布前长稳要求统一见 [TESTING.md](TESTING.md)；运行命令与本地/CI 说明见 [DEVELOPMENT.md](DEVELOPMENT.md)，QA 证据见 [tests/qa/README.md](../tests/qa/README.md)，评测材料见 [tests/retrieval-eval/README.md](../tests/retrieval-eval/README.md)。

[.github/workflows/ci.yml](../.github/workflows/ci.yml) 在三平台构建嵌入 Tauri 的前端 `dist`，运行 Rust 格式、Clippy、工作区测试、CLI 轻量包构建与冒烟，以及前端 typecheck/纯逻辑/构建/Chrome UI 回归；Rust 矩阵包含 Linux `1.100.1` 边界与当前稳定版。[.github/workflows/capabilities.yml](../.github/workflows/capabilities.yml) 在三平台运行 core/CLI/MCP 能力与安全测试及短时 HTTP 冒烟；不运行 8 小时长稳、桌面 GUI 或发布。预览发布流水线（桌面 + 独立 CLI 包）见 [RELEASE.md](RELEASE.md)。
## 11. 关键入口速查

| 想了解 | 文件 |
|---|---|
| CLI 子命令与参数 | [crates/vein-cli/src/main.rs](../crates/vein-cli/src/main.rs)、[CLI_REFERENCE.md](CLI_REFERENCE.md) |
| MCP 工具 schema 与行为 | [crates/vein-mcp/src/tools.rs](../crates/vein-mcp/src/tools.rs)、[protocol.rs](../crates/vein-mcp/src/protocol.rs) |
| 加密秘密行内/围栏密文、密钥库与恢复备份；桌面接入 | [crates/vein-core/src/secret/](../crates/vein-core/src/secret/)、[crates/vein-cli/src/main.rs](../crates/vein-cli/src/main.rs)、[crates/vein-desktop/src/components/SettingsModal.tsx](../crates/vein-desktop/src/components/SettingsModal.tsx)、[crates/vein-desktop/src/components/PaperEditor.tsx](../crates/vein-desktop/src/components/PaperEditor.tsx) |
| HTTP 传输与鉴权 | [crates/vein-mcp/src/http.rs](../crates/vein-mcp/src/http.rs) |
| 桌面运行时设置与校验 | [crates/vein-runtime/src/settings.rs](../crates/vein-runtime/src/settings.rs)、[http_host.rs](../crates/vein-runtime/src/http_host.rs) |
| 巡检与通知 | [crates/vein-runtime/src/patrol.rs](../crates/vein-runtime/src/patrol.rs)、[notifier.rs](../crates/vein-runtime/src/notifier.rs) |
| 桌面设置界面 | [crates/vein-desktop/src/components/SettingsModal.tsx](../crates/vein-desktop/src/components/SettingsModal.tsx) |
| 桌面后端与运行时接线 | [crates/vein-desktop/src-tauri/src/desktop_backend.rs](../crates/vein-desktop/src-tauri/src/desktop_backend.rs)、[runtime_glue.rs](../crates/vein-desktop/src-tauri/src/runtime_glue.rs) |
| 开发诊断日志 | [crates/vein-core/src/diagnostics.rs](../crates/vein-core/src/diagnostics.rs)、[DIAGNOSTICS.md](DIAGNOSTICS.md) |
| 测试矩阵与证据 | [docs/TESTING.md](TESTING.md)、[tests/qa/](../tests/qa/)、[tests/retrieval-eval/](../tests/retrieval-eval/) |
| 发布流程 | [release/README.md](../release/README.md)、[RELEASE.md](RELEASE.md) |

早期架构规格（包含已移除的 egui 方案与未实现设想）属于内部历史材料，已从公开仓库移除，不是当前契约。
