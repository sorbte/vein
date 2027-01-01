# 开发指南

本文说明如何从源码开发、构建与测试知脉（Vein）。用户安装与界面使用见 [USER_GUIDE.md](USER_GUIDE.md)，提交与版本流程见 [CONTRIBUTING.md](../CONTRIBUTING.md)，发布与渠道见 [RELEASE.md](RELEASE.md)，组件与数据模型见 [ARCHITECTURE.md](ARCHITECTURE.md)，测试范围与记录见 [TESTING.md](TESTING.md)。

## 1. 前置条件

### Rust

- Rust `1.100.1` 或更新的稳定版本（见根目录 [Cargo.toml](../Cargo.toml) 的 `rust-version`）；workspace 使用 edition 2024。`1.100.1` 是实测构建边界，CI 在 Linux 上以它运行完整 Rust 检查，并同时验证当前稳定版；只做 CLI/核心开发时无需 Tauri 系统依赖。
- 安装 `rustfmt` 与 `clippy` 组件，CI 会运行格式检查与 Clippy。
- 首次构建会下载 workspace 的 Cargo 依赖；构建桌面端还需要 Tauri 系统依赖（见下）。

### Node.js 与 pnpm

- Node.js 24（CI 与发布工作流使用该版本）。前端构建工具 Vite 8 的 `engines` 要求为 `^20.19.0 || >=22.12.0`；不建议使用更旧的 Node。
- pnpm **11.21.0**。前端 [package.json](../crates/vein-desktop/package.json) 通过 `packageManager` 固定该版本；可在仓库外启用 Corepack，或按 pnpm 官方文档安装对应版本。
- 仓库根目录**没有**前端 `package.json`。所有前端 `pnpm` 命令都必须在 `crates/vein-desktop` 下运行。

### Tauri 2 系统依赖（仅桌面端）

完整的最新列表以 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/) 为准。本项目 CI 在 Ubuntu 上安装的桌面依赖为：

```sh
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libxdo-dev libssl-dev libgtk-3-dev pkg-config patchelf
```

- **Windows**：Microsoft C++ Build Tools（带 Windows SDK）以及 Microsoft Edge WebView2 Runtime；Windows 11 通常已经内置 WebView2。打包时还需要 NSIS（Tauri 可自动获取/使用）。
- **macOS**：Xcode Command Line Tools（`xcode-select --install`）。构建通用镜像还需要两个 Rust 目标：

  ```sh
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  ```

- **Linux**：上面列出的 GTK/WebKitGTK 等开发包，以及运行期所需的 WebKitGTK 与托盘库。独立 CLI 包的构建不需要这些桌面依赖。

## 2. 获取代码与安装依赖

```sh
git clone https://github.com/sorbte/vein.git
cd vein

cd crates/vein-desktop
pnpm install --frozen-lockfile
```

Rust 依赖由第一次 `cargo` 命令自动获取，无需单独执行安装步骤。

## 3. 日常开发

### 运行桌面端

在 `crates/vein-desktop` 下：

```sh
pnpm tauri dev
```

该命令会启动 Vite 开发服务器（`127.0.0.1:1420`，与 Tauri 配置中的 `devUrl` 对应）并打开原生窗口。Vite 端口是固定端口；如果 1420 已被占用，请先停止占用它的进程。首次启动会显示固定 680 × 520 的「选择笔记库位置」小窗口，只有确认后才创建或打开文件；开发时推荐用 `VEIN_VAULT`（或 `--vault`）直接打开隔离的测试库，避免改动个人笔记：

```sh
# macOS / Linux
export VEIN_VAULT="<ABSOLUTE_VAULT_PATH>"
pnpm tauri dev
```

```powershell
# Windows PowerShell
$env:VEIN_VAULT = "<ABSOLUTE_VAULT_PATH>"
pnpm tauri dev
```

只想调试前端界面时，可以在同一目录运行 `pnpm dev` 并在浏览器打开 `http://127.0.0.1:1420/`。这是没有原生后端的演示模式：不会把编辑写入真实 Markdown，HTTP 设置、巡检与系统托盘等运行时能力也不可用；`?state=...` 仅用于切换界面状态预览。

### 运行 CLI

在仓库根目录：

```sh
cargo run -p vein-cli -- --help
cargo run -p vein-cli -- --vault "<ABSOLUTE_VAULT_PATH>" init
cargo run -p vein-cli -- --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

`vein` 可执行文件名由 [crates/vein-cli/Cargo.toml](../crates/vein-cli/Cargo.toml) 定义。开发时请使用临时/测试 vault，不要把仓库本身当作默认 vault。命令与一键接入配置的完整说明见 [CLI_REFERENCE.md](CLI_REFERENCE.md)。

### 常用检查

```sh
# 仓库根目录
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets -- --test-threads=1
```

```sh
# crates/vein-desktop
pnpm typecheck
pnpm build
```

`pnpm build` 会先执行 `tsc --noEmit`，再执行 Vite 生产构建。Tauri 编译会嵌入前端 `dist`；在干净检出中先构建前端，再运行需要嵌入桌面的 Rust 测试或打包。

### 前端纯逻辑测试

以下 19 个 `.test.ts` 文件可以由 Node.js 24 的测试运行器直接执行（无需启动 Vite）；CI 的 Frontend job 会逐个运行它们：

```sh
# crates/vein-desktop
node --test src/graph/graph.test.ts
node --test src/lib/editorLayout.test.ts
node --test src/lib/noteStyle.test.ts
node --test src/lib/noteView.test.ts
node --test src/lib/updateDisplay.test.ts
node --test src/lib/patrolFilter.test.ts
node --test src/lib/httpClientConfig.test.ts
node --test src/lib/folders.test.ts
node --test src/lib/writePermissions.test.ts
node --test src/lib/overlayScrollbars.test.ts
node --test src/lib/backlinks.test.ts
node --test src/editor/emptyState.test.ts
node --test src/lib/linkEditing.test.ts
node --test src/editor/secretMarkdown.test.ts
node --test src/editor/richTextInline.test.ts
node --test src/lib/secretPrune.test.ts
node --test src/lib/lazyDesktop.test.ts
node --test src/lib/presentation.test.ts
node --test src/i18n/i18n.test.ts
```

### 前端 UI 交互测试（真实浏览器）

桌面端的关键交互由 [desktop-ui.test.mjs](../crates/vein-desktop/tests/desktop-ui.test.mjs) 在无头 Chrome/Chromium 中通过原生 DevTools 协议验证，覆盖编辑器富文本工具栏与弹层、行内颜色/背景色与自定义取色器、行内代码、链接/加密胶囊及其点击边界、行高与块缩进、块级呈现的保存与重载、书库与弹窗、设置与权限控件、界面语言切换与持久化、启动页、更新与关于、笔记正文按需加载后的浏览器状态等。完整用例在无头 Chrome 与 mock Tauri 命令上运行；真实 Rust 后端的加载/保存契约由桌面 crate 测试覆盖。

```sh
# crates/vein-desktop（先构建，再跑 UI 测试）
pnpm build
pnpm test:ui
```

测试会从 `CHROME_PATH`/`VEIN_BROWSER` 或系统常见安装路径查找 Google Chrome/Chromium；若环境没有浏览器，需先安装或设置路径，不存在时会明确失败而不是静默跳过。

### Rust 测试与能力测试

```sh
# 快速相关测试（示例：仅核心/CLI/MCP）
cargo test -p vein-core -p vein-cli -p vein-mcp --all-targets --locked -- --test-threads=1

# 运行时的导出/巡检/HTTP 宿主
cargo test -p vein-runtime --all-targets --locked -- --test-threads=1

# 桌面后端/命令层（需要已构建前端 dist）
cargo test -p vein-desktop --all-targets --locked -- --test-threads=1
```

为避免文件监听与锁相关用例相互干扰，CI 在所有平台以 `--test-threads=1` 串行运行测试。能力与安全模拟、固定检索评测、性能复现与长稳入口见 [TESTING.md](TESTING.md) 和 [tests/qa/README.md](../tests/qa/README.md)。

### 调试诊断日志（仅开发构建）

开发构建可显式启用结构化 JSONL 诊断日志来观察索引应用、查询、写入同步、桌面启动与工具调用耗时；默认关闭，发布构建（`debug_assertions` 关闭）编译移除，且只接受数字/布尔/编译期常量代码字段，不接受笔记正文、路径、查询、密钥或密文。启用方式、事件与隐私边界见 [DIAGNOSTICS.md](DIAGNOSTICS.md)。

### 提交与交付

提交时机、提交信息模板、版本递增与交付判定统一见 [CONTRIBUTING.md](../CONTRIBUTING.md) 的「提交纪律」与「版本递增与交付」。开发完成后不在本文重复这些规则；本地交付安装时按 [RELEASE.md](RELEASE.md) 构建和核对版本。

## 4. 构建与打包

### 开发版桌面可执行文件

在 `crates/vein-desktop` 下（需先构建前端供 Tauri 嵌入；独立构建使用官方 Tauri CLI，直接 `cargo build` 仍会连接开发服务器）：

```sh
pnpm tauri build --no-bundle
```

输出位于仓库的 `target/release/`（Windows 为 `vein-desktop.exe`，需与同目录的 `WebView2Loader.dll` 一起使用）。普通构建使用 Cargo 包版本 `0.1.0`，运行时的 `channel` 为 `development`；它不是预览发行版。要本地体验真实预览更新，可用 `VEIN_APP_VERSION`、`VEIN_RELEASE_CHANNEL=preview` 注入构建；正式预览资产由发布流水线注入当前版本。

### Windows x64 桌面预览便携包

```sh
# 仓库根目录
node scripts/package-desktop.mjs preview
node scripts/package-desktop.mjs preview --dry-run
```

脚本只支持 Windows x64、只支持 preview 渠道，读取 [release/preview.json](../release/preview.json)，生成未签名、无安装器的桌面便携 ZIP 到 `target/package/preview/`，不会提交或推送 Git。`production`/`stable` 参数会被拒绝。版本规则、产物结构与限制见 [RELEASE.md](RELEASE.md) 与 [release/README.md](../release/README.md)。

### 原生预览安装包

在对应平台安装好 Rust、Node.js、pnpm 与 Tauri 打包依赖后，可在仓库根目录执行 `node scripts/build-release.mjs`，只构建当前主机的 preview 桌面产物，输出到 `target/release-artifacts/`，不会修改版本文件，也不会发布。三平台完整预发布由 [.github/workflows/release.yml](../.github/workflows/release.yml) 完成。

### 独立轻量 CLI 包

只需要 Rust 与 Node.js，不依赖 Tauri/WebView 或桌面安装：

```sh
node scripts/package-cli.mjs preview --dry-run
node scripts/package-cli.mjs preview --output-dir target/release-artifacts --checksums
node scripts/smoke-cli.mjs
```

脚本构建 `vein-cli` release 二进制、注入 preview 版本并打包当前平台归档；归档命名、内容与解包冒烟见 [RELEASE.md §3.3](RELEASE.md#33-独立轻量-cli-包) 与 [release/README.md](../release/README.md)。`--output-dir` 可复制归档，`--checksums` 额外写 `.sha256`，脚本不修改版本文件、不提交、不推送、不发布。

## 5. 持续集成

- **[.github/workflows/ci.yml](../.github/workflows/ci.yml)** 在推送到 `main`、Pull Request 与手动触发时运行：
  - **Rust**：Linux `1.100.1`（MSRV）与 Linux/Windows/macOS 当前稳定版；先构建供 Tauri 嵌入的前端 `dist`，再运行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo test --workspace --all-targets -- --test-threads=1`。
  - **CLI 轻量包**：Windows/Ubuntu 22.04/macOS 三个原生 runner 构建归档、生成校验和并执行解包冒烟，上传临时 artifact，不发布。
  - **Frontend**：Ubuntu 上运行 `pnpm typecheck`、19 个纯逻辑测试文件、`pnpm build`，随后在真实 Chrome 中运行 `pnpm test:ui`。
- **[.github/workflows/capabilities.yml](../.github/workflows/capabilities.yml)** 在三平台运行 `vein-core`/`vein-cli`/`vein-mcp` 的全部测试（含新增加密/Agent 泄漏模拟与已有 secret/HTTP/索引测试）及 10 秒 HTTP soak 冒烟；不运行 8 小时 soak、桌面 GUI 或发布步骤。记录与范围见 [TESTING.md](TESTING.md)。
- **[.github/workflows/release.yml](../.github/workflows/release.yml)** 仅处理 preview 标签与手动演练；它同时构建桌面安装包与独立 CLI 包，只有标签 push 才创建 Pre-release。详见 [RELEASE.md](RELEASE.md)。

## 6. 目录结构

| 路径 | 作用 |
|---|---|
| [crates/vein-core/](../crates/vein-core/) | 领域模型、Markdown/frontmatter、vault、锁、索引、增量变更日志、检索、链接图、doctor、`NoteService`、诊断日志 |
| [crates/vein-runtime/](../crates/vein-runtime/) | 桌面设置、HTTP/HTTPS MCP 托管、文件监听、开机自启、只读巡检、通知与 HTML 导出 |
| [crates/vein-mcp/](../crates/vein-mcp/) | MCP 18 个工具、JSON-RPC、stdio 传输与无状态 Streamable HTTP 子集 |
| [crates/vein-cli/](../crates/vein-cli/) | `vein` 二进制、`setup`、笔记/文件夹/密钥备份、索引刷新、doctor、MCP stdio |
| [crates/vein-desktop/](../crates/vein-desktop/) | React/TypeScript 前端、Tauri 命令与原生壳 |
| [crates/vein-desktop/src-tauri/](../crates/vein-desktop/src-tauri/) | Tauri 壳、桌面后端、正文按需加载、参数与安全辅助、桌面集成测试与基准例子 |
| [scripts/](../scripts/) | 版本校验、桌面与 CLI 打包/冒烟、检索评测、HTTP 长稳入口 |
| [tests/qa/](../tests/qa/) | 能力矩阵 CSV、实际执行记录、证据与 QA 说明 |
| [tests/retrieval-eval/](../tests/retrieval-eval/) | 真实论文与项目语料、固定 50 题、冻结标注与基线结果 |
| [skills/](../skills/) | 可移植 Agent Skill 与安装说明 |
| [release/](../release/) | 渠道版本源、发布目录说明与发布说明 |
| [docs/](../docs/) | 当前用户、集成者与贡献者文档 |

根目录没有前端工程清单；Cargo workspace 的成员与共享版本、Rust 版本、许可证在 [Cargo.toml](../Cargo.toml) 中集中声明。

## 7. 排障提示

- 在仓库根目录运行 `pnpm` 会找不到前端脚本：请先 `cd crates/vein-desktop`。
- 桌面端按应用标识符使用单实例锁（Windows/macOS 可用；Linux 依赖会话 D-Bus，总线不可用时会退化为允许多实例）。重复启动会短暂创建第二个进程来转发激活，随后立即退出；已有实例会被唤回。调试时若已有实例在运行，需先退出已有实例才能重新启动；前端演示模式（`pnpm dev`）不受此限制。
- 原生窗口打开失败或缺少系统库时，先核对 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/) 与上面的 Linux 包列表。
- 索引缓存损坏不会修改 Markdown：在设置中“重建索引”，或运行 `vein --vault "<ABSOLUTE_VAULT_PATH>" reindex`。不要为重建索引而删除 vault 中的旧笔记。
- 直接修改 Markdown（不经写入工具）后搜索看不到新内容：运行 `vein index refresh` 或 `vein search --refresh "<query>"`；同一大小且 mtime 未变化的极端编辑还需 `vein doctor --check` 做完整哈希校验。搜索不再每次查询自动扫描全库。
- 外部编辑器与桌面端同时修改同一篇笔记时，桌面端可能提示保存冲突；请先在“从磁盘重新加载”和“还原到上次保存”之间做出选择并合并内容，不要强行覆盖。
- 需要观察索引/查询/写入/桌面启动耗时与规模时，在开发构建按 [DIAGNOSTICS.md](DIAGNOSTICS.md) 启用诊断日志；发布构建不包含该能力，若日志路径不可写也不会影响正常操作。
