# CLI 参考

`vein` 是知脉的独立命令行工具，发布为不包含桌面端的轻量包。它可以直接读写 Markdown 笔记库、运行索引与健康检查，并通过 stdio 提供 MCP 服务，不需要安装 Tauri 桌面端。需要图形界面时才安装桌面版；桌面托管的 HTTP/HTTPS MCP 仍由桌面应用运行。

本文给出常用命令与参数概览；任一命令的完整参数以 `vein <命令> --help` 为准。错误码与退出码见 [ERROR_CODES.md](ERROR_CODES.md)。

## 全局参数

```text
vein [--vault <PATH>] [--cache-dir <PATH>] [--config-dir <PATH>] <COMMAND>
```

- `--vault` / `VEIN_VAULT`：笔记库目录；未指定时使用当前目录。
- `--cache-dir` / `VEIN_CACHE_DIR`：派生索引缓存位置，默认在系统用户缓存目录。
- `--config-dir` / `VEIN_CONFIG_DIR`：本机配置与密钥库目录，默认在系统用户配置目录。它不在 vault 内。

示例中的 `<ABSOLUTE_VAULT_PATH>`、`<NOTE_ID>` 等是占位符，请替换为实际值。

## 初始化与健康检查

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" init
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor --check
vein --vault "<ABSOLUTE_VAULT_PATH>" reindex
vein --vault "<ABSOLUTE_VAULT_PATH>" index refresh
vein --vault "<ABSOLUTE_VAULT_PATH>" index status
```

- `init` 创建 `.vein/config.toml`、`notes/` 与 `assets/`；已初始化的库不会被重置。可用 `--timezone` 指定 IANA 时区。
- `doctor` 只读检查笔记、链接、信任、租约与索引；`--check` 强制对每个 Markdown 计算完整哈希，适用于不信任文件时间戳的场景。
- `reindex` 只重建可丢弃的派生索引；删除缓存目录也会触发重建，不会修改笔记正文。
- `index refresh` 扫描并只将变化应用到当前已提交索引（缓存缺失/损坏时才重建），用于发现没有经过知脉写入工具的 Markdown 直接编辑；输出 `changed`、`read_files`、`upserts`、`deletes`、`rebuilt`、`strict_hash`、`generation` 等 JSON 字段。

`config get` 打印当前 vault 配置；`config set-stdio` 显式开关 stdio MCP 并管理独立权限：

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" config set-stdio --enabled true --allow-create false --allow-modify false --allow-delete false --allow-encrypt false
vein --vault "<ABSOLUTE_VAULT_PATH>" config set-stdio --enabled true --allow-create true --allow-modify true
vein --vault "<ABSOLUTE_VAULT_PATH>" config set-stdio --enabled false
```

独立的 `--allow-create`、`--allow-modify`、`--allow-delete`、`--allow-encrypt` 可分别覆盖对应能力；旧 `--mode` 仅作保守迁移预设，不会授予「加密」。stdio 首次启用默认授予创建与修改，不包含删除或加密；HTTP/HTTPS 默认只读。

## 笔记与检索

### 列出与搜索

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" list
vein --vault "<ABSOLUTE_VAULT_PATH>" list --folder "项目" --kind project --tag rust --status any --sort updated --limit 20
vein --vault "<ABSOLUTE_VAULT_PATH>" list --json
vein --vault "<ABSOLUTE_VAULT_PATH>" search "错误码" --limit 8
vein --vault "<ABSOLUTE_VAULT_PATH>" search "TLS" --tags 安全,网络 --kind knowledge
vein --vault "<ABSOLUTE_VAULT_PATH>" search "new phrase" --refresh
```

- `list` 列出笔记元数据：默认显示未归档笔记（包括未信任、过期或已弃用项，并在字段中如实标注），`--archived` 或 `--status archived` 纳入归档，`--status any|active|deprecated|archived` 过滤状态，`--limit 0` 表示不限制（默认 50）。默认按更新时间倒序，`--sort updated|created|title` 可调；`--tag` 可重复，多个标签为 AND。默认人类可读表格，`--json` 输出完整元数据列表，不返回正文或密文。
- `search` 使用派生的全文索引，支持中英文与代码/错误码。`--tags` 为逗号分隔的 AND 过滤，`--kind` 过滤类型；`--include-expired`、`--include-inactive`、`--include-untrusted` 分别放宽默认的 active、未过期、有效可信过滤。结果会报告各过滤条件省略的数量。通过 CLI/MCP/桌面写入的变更会自动进入待处理索引队列；`--refresh` 在查询前显式扫描并应用外部直接编辑，普通查询不扫描全库。
- 索引与笔记库的关系、外部直接编辑后的刷新方式见 [ARCHITECTURE.md §6](ARCHITECTURE.md#6-索引一致性与并发) 与下方「索引刷新」。

### 索引刷新

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" index refresh
vein --vault "<ABSOLUTE_VAULT_PATH>" search "修改后的词" --refresh
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor --check
```

通过 CLI/MCP/桌面正常写入、创建、更新、移动或删除的笔记会写入待处理变更记录，下一次搜索或刷新只应用待处理路径，不需要全库扫描。直接修改 Markdown 文件（不经过知脉写入接口）不会被每次搜索自动发现：请运行 `index refresh`，或在 `search` 时加 `--refresh`（等价于先刷新再查询）；这标志只影响索引缓存，不修改笔记。`doctor --check` 会额外强制哈希每个文件，用于同一大小且 mtime 未变的极端外部编辑；不要通过删除笔记或手工改缓存来刷新。

### 读取与写入

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" read --id "<NOTE_ID>"
vein --vault "<ABSOLUTE_VAULT_PATH>" read --path "notes/example.md"

vein --vault "<ABSOLUTE_VAULT_PATH>" create "示例笔记" --body "## 正文" --verified --verification-basis "已对照官方文档"
vein --vault "<ABSOLUTE_VAULT_PATH>" update "<NOTE_ID>" --expected-revision "<REVISION>" --body-file body.md

vein --vault "<ABSOLUTE_VAULT_PATH>" verify "<NOTE_ID>" --expected-revision "<REVISION>" --verification-basis "已实测"
vein --vault "<ABSOLUTE_VAULT_PATH>" trust "<NOTE_ID>" --expected-revision "<REVISION>" --trusted true --basis "来源与内容已评审"
vein --vault "<ABSOLUTE_VAULT_PATH>" move "<NOTE_ID>" --expected-revision "<REVISION>" --new-path "notes/new-name.md"
vein --vault "<ABSOLUTE_VAULT_PATH>" delete "<NOTE_ID>" --expected-revision "<REVISION>" --idempotency-key "<KEY>"
```

- 写入与修改必须携带当前 `revision`；不一致返回 `REVISION_CONFLICT` 且不覆盖文件。利用 `--idempotency-key` 可在响应丢失后安全重试创建；`delete` 的幂等键必填。
- 删除是永久删除，没有回收站、软删除或内置撤销。`adopt <path>` 是人工入口：把没有受管 frontmatter 的 Markdown 原文保留为正文并纳入管理；已声明但不支持的格式版本不会被纳管或改写。
- 创建时 `--verified` 需要真实的核实依据；没有实际核实不要声明已验证。AI 通过 MCP 创建时不能把来源声明为人工。
- `lease acquire|renew|release|takeover|status <NOTE_ID>` 管理同机 AI 写者的任务租约，与 `expected_revision` 独立。

### 文件夹、链接与图谱

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" folders
vein --vault "<ABSOLUTE_VAULT_PATH>" folders create "读书笔记"
vein --vault "<ABSOLUTE_VAULT_PATH>" folders delete "读书笔记"
vein --vault "<ABSOLUTE_VAULT_PATH>" graph
vein --vault "<ABSOLUTE_VAULT_PATH>" backlinks "<NOTE_ID>"
```

- 文件夹是书库展示分组，不是磁盘目录。`folders` 默认列出内置与已持久化文件夹及未归档笔记数；`folders create/delete` 只维护 `.vein/folders.toml`。删除只移除自定义文件夹记录，不删除笔记；笔记若仍归属该名称，输出会提示仍存在及笔记数。
- `graph` 打印由当前 Markdown 链接派生的链接图；`backlinks` 返回指向某笔记或其块的反向链接。它们是派生视图，不写回笔记。

## 加密秘密

密钥库位于本机配置目录，不在 vault 与索引中。秘密内容通过 stdin 或交互输入传给命令，不接受命令行明文参数，也不会在列表或错误中输出密钥。

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" secret init
vein --vault "<ABSOLUTE_VAULT_PATH>" secret list
vein --vault "<ABSOLUTE_VAULT_PATH>" secret rotate
printf '%s' '实际秘密内容' | vein --vault "<ABSOLUTE_VAULT_PATH>" secret add "<NOTE_ID>" --display "登录凭据" --kind password
vein --vault "<ABSOLUTE_VAULT_PATH>" secret show "<SECRET_ID>"
vein --vault "<ABSOLUTE_VAULT_PATH>" secret export backup.veinkey
vein --vault "<ABSOLUTE_VAULT_PATH>" secret import backup.veinkey
```

- `secret init` 初始化本机密钥库；`secret rotate` 只重新包裹现有数据密钥，不改写笔记。Windows 用当前用户 DPAPI 保护主密钥，其他平台用同目录 `0600` 设备密钥文件；主密钥只在进程内存中解开。
- `secret add` 从 stdin 读取并去掉末尾换行后追加行内密文字段；`--display` 是可见的单行标签（可为空，最多 160 个 Unicode 字符），旧参数 `--label` 仍作为别名。`--kind` 可选 `password`、`api-key`、`token`、`private-key`、`certificate`、`totp` 或 `generic`。
- `secret show` 只在标准输入和输出均为交互终端、且再次输入秘密 ID 确认后打印明文；它不受 MCP 权限控制，但请只在明确需要时使用，输出会进入终端历史和可复制的上下文。
- `secret list` 只返回密钥库状态与秘密元数据，不显示明文或密文。
- `secret export <FILE>` 读取恢复口令（交互隐藏输入并二次确认，或从非交互 stdin 读取一行）并写出加密的 `.veinkey` 备份；默认拒绝覆盖已有文件，`--force` 才会覆盖。`secret import <FILE>` 只读取一次口令，完整校验后再原子替换本机密钥库；错误口令或损坏备份不会改变现有密钥库，也不会修改任何笔记。恢复口令至少 12 个 Unicode 字符，丢失后无法恢复。
- 秘密工具在 MCP 端点需要「加密」权限，更新字段还需要「修改」；详细边界见 [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md)。

## 给 AI 客户端一键生成配置

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" setup
vein --vault "<ABSOLUTE_VAULT_PATH>" setup --client cursor
vein --vault "<ABSOLUTE_VAULT_PATH>" setup --print --client codex
vein --vault "<ABSOLUTE_VAULT_PATH>" setup --permissions read-only
```

- `setup` 默认面向 Claude Desktop，生成或安全合并本地 stdio 客户端配置，并启用该 vault 的 stdio MCP。可用 `--client claude-desktop|cursor|claude-code|vscode|codex` 选择客户端，`--config <PATH>` 指定 JSON 配置文件，`--print` 只输出配置而不写入磁盘。
- 配置使用当前 `vein` 可执行文件的绝对路径与 `mcp` 子命令，并绑定当前或指定的 vault；显式传入的 `--config-dir` / `--cache-dir` 也会写入配置，确保密钥库与缓存路径一致。
- 写入只更新对应 `vein` 条目，保留其他 MCP 服务端与未知配置；内容无变化时不重写，配置损坏或类型不符时拒绝写入并保持原文件不变。发生改动前会生成 `<配置路径>.bak`，配置文件以原子方式替换。
- 省略 `--permissions` 时保留已有 stdio 权限并只把 stdio 置为启用（新库沿用默认的「创建、修改」，不包含删除或加密）；`--permissions read-only` 或 `--permissions create,modify` 等可显式设置。`--print` 不写 vault 配置，因此仅输出配置；需要真正启用 stdio 时去掉 `--print`。
- VS Code 使用其 `servers` JSON 形状；Codex 的 `config.toml` 不会被自动重写（避免破坏注释与未知项），`--print --client codex` 输出可手动粘贴的 `[mcp_servers.vein]` 配置。其他客户端可使用默认通用 JSON 输出。
- 写入后会输出 JSON 摘要，包含客户端、配置路径、动作、备份路径、vault、命令/参数与 stdio 权限；不包含任何令牌或口令。重启 AI 客户端后使其生效。

`vein --vault "<ABSOLUTE_VAULT_PATH>" mcp` 运行按行 JSON-RPC 的 stdio MCP 服务；它要求 stdio 已通过 `config set-stdio` 或 `setup` 启用，stdin 结束时退出，stdout 只写协议响应、诊断信息写入 stderr。桌面托管的 HTTP/HTTPS 端点由桌面应用管理，不随 CLI-only 包提供。

## 轻量 CLI 包

预览流水线（仅在标签发布或手动构建工作流中）生成不包含桌面端的 `vein-cli-<version>-<platform>` 归档：

- Windows x64：`vein-cli-<version>-windows-x64.zip`
- Linux x64：`vein-cli-<version>-linux-x64.tar.gz`
- macOS 通用：`vein-cli-<version>-macos-universal.tar.gz`

解压后运行 `vein`（Windows 为 `vein.exe`）即可。打包脚本会把 `release/preview.json` 的版本注入可执行文件，因此 `vein --version` 与归档、`release.json` 中的版本一致（普通源码构建仍显示 Cargo 工作区版本）。包内只包含可执行文件、许可证、CLI 说明与机器可读版本信息，不含桌面二进制或 WebView/Tauri 运行库，也不需要桌面端进程。具体当前可用资产与校验值以 [GitHub Releases](https://github.com/sorbte/vein/releases) 为准。

## 退出码

CLI 失败时将 `error: <错误码>: <说明>` 写到 stderr，并使用与错误类别对应的非零退出码。完整错误码、退出码、MCP 错误对象与恢复建议见 [ERROR_CODES.md](ERROR_CODES.md)。
