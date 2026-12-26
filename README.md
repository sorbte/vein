<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="crates/vein-desktop/public/brand/vein-logo-white.svg">
    <img src="crates/vein-desktop/public/brand/vein-logo-black.svg" width="88" alt="知脉 Vein 标志">
  </picture>
</p>

# 知脉（Vein）· Vein

[![CI](https://github.com/sorbte/vein/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sorbte/vein/actions/workflows/ci.yml)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#许可证)

[中文](#中文) | [English](#english)

<a id="中文"></a>

## 中文

**本地优先的 Markdown 个人知识库，为人的阅读与 AI 协作而设计。**

知脉把笔记保存在本机的普通 Markdown 文件里：YAML frontmatter 记录标题、标签、核实、时效与信任信息，正文可用任何文本编辑器打开。桌面端提供块编辑与阅读、书库与标签页、大纲、反向链接和三维图谱；`vein` CLI 与 MCP 服务让 AI 客户端按需检索、写入、核实和评审同一份知识。全文索引是可丢弃、可重建的缓存，不会成为第二份知识库。

### 当前状态

- 当前公开预览版为 **`0.1.0-preview.8`**。项目仍在开发调试阶段，**只发布 preview 渠道预览版，不提供生产版/正式版**；预览版的功能、数据格式和接口仍可能调整，升级前请备份 vault。
- 预览产物**未进行代码签名或公证，也不包含自动更新**。Windows SmartScreen 或 macOS Gatekeeper 可能拦截首次启动；macOS 上可在“系统设置 → 隐私与安全性”中允许打开，具体提示随系统版本而异，不保证所有环境都能放行。
- 当前版本不包含遥测或云同步，应用不会主动上传笔记。

#### 下载

请从 [GitHub Releases](https://github.com/sorbte/vein/releases) 获取预览版（GitHub Pre-release，英文标题 `Vein <version> · Preview`）。`0.1.0-preview.8` 的构建产物名称如下，**实际可用资产以 Releases 页面为准**；发布页同时提供 `SHA256SUMS.txt`，下载后请核对。

| 平台 | 预期文件 | 说明 |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.8-windows-x64-setup.exe` | NSIS 安装器；运行需要 WebView2 Runtime（Windows 11 通常已内置） |
| Linux x64 | `vein-0.1.0-preview.8-linux-x64.deb` | Debian/Ubuntu 系安装包；需要系统提供 WebKitGTK 运行环境 |
| macOS（Intel 与 Apple Silicon） | `vein-0.1.0-preview.8-macos-universal.dmg` | 通用应用镜像；未签名、未公证 |

这是开发调试阶段的预览版，不是生产/正式版本：请先备份已有知识库，不要把它当作唯一副本。未签名应用的启动提示不代表文件已被验证，请只使用官方发布页的产物并核对校验值。

### 功能概览

#### 编写与组织

- 以 Markdown + YAML frontmatter 为唯一真源；未知 frontmatter 字段、原有换行风格和正文在读取时保留，索引缓存可以整体删除并重建。
- Tauri 2 + React 19 + TypeScript 桌面端：结构化块编辑与阅读模式，支持标题、列表、待办、引用、提示块、代码块、表格与分割线；支持工具栏、斜杠命令和 `[[` 链接补全。
- 多标签页书库、归档管理、笔记信息（类型、状态、标签、复核日期、失效日期、适用范围、来源与替代笔记）、重命名/移动、信任状态与 Markdown 复制、单篇 HTML 导出。
- 双主题（纸白 / 墨台）与全局/单篇阅读样式（页宽、字号、段间距、中英文间距）；左侧书库和右侧脉络/附加功能栏可调整宽度或隐藏。

#### 连接与检索

- 双向链接、块引用、嵌入与未解析引用；大纲、反向链接面板和三维自由链式图谱支持搜索、缩放、筛选与节点上限设置。
- `vein` CLI 与 MCP 的全文检索使用 Tantivy，支持中英文混合查询和代码/错误码，可按标签、类型以及时效/信任状态过滤；搜索结果会报告因过期、非活跃或未信任而被省略的数量。
- 桌面端 `Ctrl/⌘ + K` 快速搜索当前已载入的笔记（标题、标签与正文）；完整索引检索请使用 `vein search` 或 MCP 的 `vein_search`。

#### 时效、信任与 AI 协作

- 每篇笔记有独立的核实与信任记录：`verified_at`、核实者类型与依据、建议复核日期、失效日期、替代笔记。非人工来源（导入、扫描、AI、legacy）的笔记在正文变化后会使信任评审失效；人工创建的笔记按来源默认可信，普通编辑不会自动降级。
- 读取时按 vault 时区计算 `fresh`、`review_due`、`unverified`、`expired`、`inactive` 等派生状态，不写回 Markdown。默认检索只返回活跃、未过期且有效可信的笔记。
- MCP 支持 stdio 与由桌面应用托管的本机 HTTP/HTTPS 两个入口，**默认都关闭**；HTTP/HTTPS 启用后默认只读、默认只监听回环地址（HTTPS 可在配置 TLS 后改为非回环监听），写入需显式开启；stdio 启用后默认读写，可在设置或配置中改为只读、仅创建或读写。共 9 个工具，覆盖检索、读取、创建、更新、核实、信任、移动、删除与任务级租约。
- 写入带 `expected_revision` 乐观并发、vault 锁、原子替换与幂等键；长任务可用租约，人工接管会使旧 AI 令牌失效。信任与时效是质量/来源流程，**不是防提示注入的安全边界**。

#### 本地运行

- 只读后台巡检（待复核/过期/信任失效、断链/索引健康）、应用内通知中心、系统通知、系统托盘驻留与开机自启；可手动立即运行巡检。
- 设置与巡检状态保存在本机用户配置目录；HTTP/HTTPS 的令牌与 TLS 材料只保存在桌面配置中，不写入 vault。
- 定时巡检不会修改笔记、不会自动核实或信任，也不会调用 AI。默认关闭窗口即退出并停止 HTTP 与巡检等后台服务；只有开启“关闭窗口时驻留系统托盘”且托盘可用时，关窗才隐藏并继续保持后台服务。显式退出始终会停止全部后台服务。

### 工作方式

```text
人 ───────────── 桌面端（Tauri 2 + React 19）──┐
AI 客户端 ────── MCP stdio（vein 进程）────────┤
AI 客户端 ────── HTTP/HTTPS MCP（桌面托管）────┼── vein-core（NoteService）──► Markdown vault（唯一真源）
脚本 / 终端 ──── vein CLI ────────────────────┘                              └──► 可重建缓存（Tantivy 索引、清单、链接图）
```

CLI、MCP 与桌面端调用同一套 `vein-core` 服务，读取和写入同一份 Markdown；索引只是派生缓存。MCP 不会让 AI“自动记得”——需要在客户端配置连接，并把“处理技术任务前先检索知脉”写进客户端规则或提示中。

### 快速开始

#### 从源码运行桌面端

需要 Rust stable（`rust-version = "1.95"` 及以上）、Node.js 24、pnpm 11.21.0，以及对应平台的 Tauri 2 系统依赖。完整说明与 Linux 软件包列表见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

```sh
git clone https://github.com/sorbte/vein.git
cd vein/crates/vein-desktop
pnpm install --frozen-lockfile
pnpm tauri dev
```

需要构建可执行文件时，在同一目录运行 `pnpm tauri build --no-bundle`（输出在仓库的 `target/release/`，渠道为 `development`）。若要从源码使用 MCP stdio，请在仓库根目录构建 CLI：

```sh
cargo build --release -p vein-cli
```

生成的 `vein`（Windows 为 `vein.exe`）位于 `target/release/`。当前发布流水线只打包桌面安装器，不单独随附 CLI；仅安装桌面安装包时，可使用由桌面应用托管的本机 HTTP/HTTPS MCP。

#### 首次启动

桌面端默认打开系统“文档”目录下的 `Vein` vault；可用 `--vault <DIR>` 或 `VEIN_VAULT` 指定其他目录。全新的 vault 会创建 `.vein/config.toml`、`notes/`、`assets/`，并写入一篇可编辑、可归档的“入门笔记”；已初始化过的空库不会再补写。CLI 使用前需要先初始化：

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" init
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

### 文档

| 文档 | 内容 |
|---|---|
| [docs/README.md](docs/README.md) | 完整文档地图与阅读顺序 |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | 安装、界面使用、备份与体验版边界 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 前置条件、开发、构建、测试与 CI |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 组件、vault 数据模型、索引、MCP、权限与安全边界 |
| [docs/MCP_CLIENT_SETUP.md](docs/MCP_CLIENT_SETUP.md) | AI 客户端接入、工具与权限、HTTP/HTTPS 与 TLS |
| [skills/vein-knowledge/SKILL.md](skills/vein-knowledge/SKILL.md) | 可移植 AI skill：文章入库、去重、元数据、核实/信任与 wikilink 流程（安装见 [skills/README.md](skills/README.md)） |
| [docs/RELEASE.md](docs/RELEASE.md) | 仅 preview 的版本规则、英文发布命名与预发布流水线 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 贡献流程、工程约定与许可证 |
| [SECURITY.md](SECURITY.md) | 私密报告漏洞与安全模型 |
| [SUPPORT.md](SUPPORT.md) | 获取支持、问题报告与数据恢复提示 |
| [CHANGELOG.md](CHANGELOG.md) | 公开发布的变更记录 |

### 参与贡献

欢迎报告问题、改进文档和提交代码。开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；安全问题请遵循 [SECURITY.md](SECURITY.md) 私下报告，不要创建公开 Issue。

### 许可证

本项目以 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双许可证发布，SPDX 标识为 `MIT OR Apache-2.0`。

Copyright © 2026 Vein contributors

---

<a id="english"></a>

## English

**A local-first, Markdown-native personal knowledge base for people and AI assistants.**

Vein keeps your notes as ordinary Markdown files on your computer. YAML frontmatter carries titles, tags, verification, freshness and trust information, while the note body stays readable in any text editor. The desktop app provides block editing and reading, a library with tabs, outlines, backlinks and a 3D graph. The `vein` CLI and MCP server let AI clients search, write, verify and review the same knowledge on demand. Full-text indexes are disposable, rebuildable caches, never a second copy of your knowledge.

### Status

- Current public preview: **`0.1.0-preview.8`**. During development Vein publishes **preview builds only**; production/stable releases are disabled. Preview features, data formats and interfaces may change; back up your vault before upgrading.
- Preview builds are **not code-signed or notarized and have no auto-update**. Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”; the exact prompt depends on your OS version and is not guaranteed to succeed.
- No telemetry or cloud sync is included; the app does not upload your notes.

#### Download

Get preview builds from [GitHub Releases](https://github.com/sorbte/vein/releases). Releases use English names (title `Vein <version> · Preview`, assets `vein-<version>-...`). The expected assets for `0.1.0-preview.8` are listed below; **check the Releases page for the assets that are actually available**, together with `SHA256SUMS.txt`.

| Platform | Expected file | Notes |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.8-windows-x64-setup.exe` | NSIS installer; requires the WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.1.0-preview.8-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime |
| macOS (Intel and Apple Silicon) | `vein-0.1.0-preview.8-macos-universal.dmg` | Universal app image; unsigned and not notarized |

This is a development preview, not a production/stable release. Back up your vault and do not treat it as your only copy. A warning from SmartScreen or Gatekeeper does not mean the file was verified; use only assets from the official release page and check their checksums.

### Features

- **Markdown as the source of truth.** Notes are Markdown files with YAML frontmatter. Unknown frontmatter fields, line-ending style and body text are preserved; the search cache can be deleted and rebuilt.
- **Desktop workspace.** Tauri 2 + React 19 + TypeScript app with block editing and reading, headings, lists, tasks, quotes, callouts, code blocks, tables and dividers; toolbar, slash commands and `[[` link completion. A tabbed library, archive management, note metadata, rename/move, trust status, Markdown copy and single-note HTML export are included, along with paper-white/dark themes and global or per-note reading styles.
- **Connections and retrieval.** Wikilinks, block references, embeds and unresolved references; outline and backlink panels; a searchable, zoomable 3D graph with filters and a node cap. `vein` CLI and MCP full-text search uses Tantivy with Chinese/English and code/error-code tokenization, tag/kind/freshness/trust filters and counts of omitted results. Desktop `Ctrl/⌘ + K` searches notes currently loaded in memory; use `vein search` or MCP `vein_search` for the indexed search.
- **Freshness and trust.** Independent verification and trust records (verifier type, basis, review date, expiry, superseded pointer and a trust review). For notes from non-human origins (import, scan, AI, legacy), body edits invalidate the trust review; human-authored notes are trusted by origin and ordinary edits do not demote them. Derived states such as `fresh`, `review_due`, `unverified`, `expired` and `inactive` are computed at read time. Default search returns only active, non-expired, effectively trusted notes.
- **AI access.** MCP over stdio and desktop-hosted local HTTP/HTTPS, both **disabled by default**. Once enabled, HTTP/HTTPS is read-only by default and listens on loopback by default (HTTPS can bind a non-loopback address once TLS is configured); writes must be enabled explicitly. Stdio is read-write by default when enabled and can be changed to read-only or create-only in settings or configuration (its modes are read-only, create-only and read-write). Nine tools cover search, read, create, update, verify, trust, move, delete and optional task leases. Writes use `expected_revision`, a vault lock, atomic replacement and idempotency keys.
- **Portable agent skill.** [`skills/vein-knowledge/SKILL.md`](skills/vein-knowledge/SKILL.md) gives AI clients a repeatable workflow for ingesting and organizing articles in Vein: search before writing, high-signal metadata, honest verify/trust steps, precise wikilinks, and post-write retrieval checks. Installation notes are in [`skills/README.md`](skills/README.md).
- **Local runtime.** Read-only background patrol (review/expiry/trust, link and index health), in-app notifications, system notifications, tray residency and login autostart. Patrol never edits notes, verifies notes or calls AI. Settings, tokens and TLS material live in the per-user desktop config, not in the vault.

### How it fits together

```text
People ─────── desktop app (Tauri 2 + React 19) ──┐
AI clients ─── MCP over stdio (vein process) ──────┤
AI clients ─── HTTP/HTTPS MCP (desktop-hosted) ───┼── vein-core (NoteService) ──► Markdown vault (source of truth)
Scripts ────── vein CLI ──────────────────────────┘                                └── rebuildable caches (Tantivy, manifest, link graph)
```

The CLI, MCP server and desktop app share one `vein-core` service and one Markdown vault. Configuring MCP alone does not make an AI automatically remember; add a client instruction such as “search Vein before technical tasks”.

### Quick start

#### Run from source

You need Rust stable (`rust-version = "1.95"` or newer), Node.js 24, pnpm 11.21.0, and the Tauri 2 system prerequisites for your platform. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for details and the Linux package list.

```sh
git clone https://github.com/sorbte/vein.git
cd vein/crates/vein-desktop
pnpm install --frozen-lockfile
pnpm tauri dev
```

To build an unpacked development binary, run `pnpm tauri build --no-bundle` in the same directory; output goes to the repository's `target/release/` and reports the `development` channel. To use MCP over stdio from source, build the CLI at the repository root:

```sh
cargo build --release -p vein-cli
```

The resulting `vein` (`vein.exe` on Windows) is in `target/release/`. The current release workflow packages desktop installers only and does not ship the CLI; with an installer alone, use the desktop-hosted HTTP/HTTPS MCP.

On first launch the desktop app opens the `Vein` folder under your system Documents directory unless `--vault <DIR>` or `VEIN_VAULT` is set. A genuinely new vault gets `.vein/config.toml`, `notes/`, `assets/` and one editable, archivable welcome note. The CLI requires initialization first:

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" init
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

### Documentation

The detailed documentation is primarily in Chinese:

- [docs/README.md](docs/README.md) — documentation map
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — installation, desktop workflows, backup and preview limitations
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — prerequisites, development, builds, tests and CI
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, vault model, indexing, MCP, permissions and security boundaries
- [docs/MCP_CLIENT_SETUP.md](docs/MCP_CLIENT_SETUP.md) — AI client setup, tools, HTTP/HTTPS and TLS
- [docs/RELEASE.md](docs/RELEASE.md) — channels, version rules and release workflow
- [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [SUPPORT.md](SUPPORT.md) · [CHANGELOG.md](CHANGELOG.md)

### Contributing and security

Contributions and issue reports are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. Report security issues privately as described in [SECURITY.md](SECURITY.md); do not open a public issue for an unfixed vulnerability.

### License

Licensed under either [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. SPDX: `MIT OR Apache-2.0`.

Copyright © 2026 Vein contributors
