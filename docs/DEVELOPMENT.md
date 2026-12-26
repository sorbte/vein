# 开发指南

本文说明如何从源码开发、构建与测试知脉（Vein）。用户安装与界面使用见 [USER_GUIDE.md](USER_GUIDE.md)，发布与版本规则见 [RELEASE.md](RELEASE.md)，组件与数据模型见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 前置条件

### Rust

- Rust stable，版本至少为 `1.95`（见根目录 [Cargo.toml](../Cargo.toml) 的 `rust-version`）；workspace 使用 edition 2024。
- 安装 `rustfmt` 与 `clippy` 组件，CI 会运行格式检查与 Clippy。
- 首次构建会下载 workspace 的全部 Cargo 依赖；Linux 还需要 `pkg-config` 等系统工具。

### Node.js 与 pnpm

- Node.js 24（CI 与发布工作流使用该版本）。前端构建工具 Vite 8 的 `engines` 要求为 `^20.19.0 || >=22.12.0`；不建议使用更旧的 Node。
- pnpm **11.21.0**。前端 [package.json](../crates/vein-desktop/package.json) 通过 `packageManager` 固定该版本；可在仓库外启用 Corepack，或按 pnpm 官方文档安装对应版本。
- 仓库根目录**没有**前端 `package.json`。所有前端 `pnpm` 命令都必须在 `crates/vein-desktop` 下运行。

### Tauri 2 系统依赖

桌面端使用 Tauri 2（Rust 壳 + React 前端）。不同系统的依赖不同；完整的最新列表以 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/) 为准。本项目 CI 在 Ubuntu 上安装的桌面依赖为：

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

- **Linux**：上面列出的 GTK/WebKitGTK 等开发包，以及运行期所需的 WebKitGTK 与托盘库。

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

该命令会启动 Vite 开发服务器（`127.0.0.1:1420`，与 Tauri 配置中的 `devUrl` 对应）并打开原生窗口。Vite 端口是固定端口；如果 1420 已被占用，请先停止占用它的进程，不要另外再启动一个开发服务器。

默认会打开系统“文档”目录下的 `Vein` vault；可在启动前设置 `VEIN_VAULT` 使用隔离的测试库，避免改动个人笔记：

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

`vein` 可执行文件名由 [crates/vein-cli/Cargo.toml](../crates/vein-cli/Cargo.toml) 定义。开发时请使用临时/测试 vault，不要把仓库本身当作默认 vault。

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
pnpm test:icons
```

`pnpm build` 会先执行 `tsc --noEmit`，再执行 Vite 生产构建。`pnpm test:icons` 校验设计图标 sprite 与实际引用一致，不需要浏览器。

### 前端纯逻辑测试

两个 `.test.ts` 文件可以直接由 Node.js 24 的测试运行器执行（无需先启动 Vite）：

```sh
# crates/vein-desktop
node --test src/graph/graph.test.ts
node --test src/lib/noteStyle.test.ts
```

### 真实浏览器 UI 回归

在 `crates/vein-desktop` 下：

```sh
pnpm test:ui:all
```

该脚本会自行启动 Vite（默认 `http://127.0.0.1:1420/`），依次运行 UI smoke、编辑器、干净编辑器、浮层定位、书库标题轮播、设置下拉与设计同步套件，最后停止服务器。它需要本机有 Chromium 系浏览器（Chrome、Chromium 或 Edge）并支持无头模式与远程调试：

- 解析顺序为 `VEIN_BROWSER`、`CHROME_PATH`，然后是各系统常见安装路径与 `PATH`。
- 端口被占用时可用 `VEIN_UI_PORT` 指定空闲端口；脚本会以该端口启动 Vite 并传递对应 URL。
- 也可分别运行 `pnpm test:ui`、`pnpm test:editor`、`pnpm test:clean`、`pnpm test:popup`、`pnpm test:marquee`、`pnpm test:selects`、`pnpm test:designsync`。其中需要自行提供运行中的 Vite（或设置 `VEIN_UI_URL`）的脚本，请先运行 `pnpm dev`。

这些测试通过 Chrome DevTools Protocol 驱动真实浏览器中的 Vite 页面，并覆盖无头窗口尺寸下的交互与计算样式；它们不等同于在打包后的原生 WebView 窗口中逐项人工验收。Rust 侧另有 `vein-desktop` 的后端、命令层与运行时集成测试；为避免文件监听与锁相关用例相互干扰，CI 在所有平台以 `--test-threads=1` 串行运行 workspace 测试。

### 可选：合成基准

`vein-bench` 是内部的合成性能与检索质量基准（`publish = false`），不会读取真实 vault。使用说明与限制见 [crates/vein-bench/README.md](../crates/vein-bench/README.md)：

```sh
cargo run --release -p vein-bench -- --quality-only
cargo run --release -p vein-bench -- --notes 2000 --repeats 7 --rebuild-samples 3
```

它的合成样本不代表真实知识库的规模或查询分布，结果也不应被当作产品性能承诺。基准数值仅作**同机同配置的参考基线**，不设跨设备硬门槛：CPU、磁盘、后台负载和系统版本变化时需重新建立参考值；优化验证只与同一设备、同一参数的前次结果比较，并避免把小差异当作确定收益。

GitHub Actions 还提供手动触发的 `Benchmark smoke` 工作流（`.github/workflows/benchmark.yml`）：在 Ubuntu、Windows 和 macOS 上运行 2000 篇 / 3 repeats / 1 rebuild 的预设合成基准，并上传 JSON 产物，用于跨平台回归参考。它不是发布门禁，也不替代同机对比。

## 4. 构建与打包

### 开发版桌面可执行文件

在 `crates/vein-desktop` 下：

```sh
pnpm tauri build --no-bundle
```

输出位于仓库的 `target/release/`（Windows 为 `vein-desktop.exe`，需与同目录的 `WebView2Loader.dll` 一起使用）。普通构建使用 Cargo 包版本 `0.1.0`，运行时的 `channel` 为 `development`；它不是预览或生产发行版。

### Windows x64 便携包（预览/生产）

渠道打包脚本会在仓库根目录或前端目录执行，并读取 `release/<channel>.json` 中的版本：

```sh
# 仓库根目录
node scripts/package-desktop.mjs preview
node scripts/package-desktop.mjs production
```

```sh
# crates/vein-desktop
pnpm package:preview
```

脚本**只支持 Windows x64**，生成未签名、无安装器的便携 ZIP，位于 `target/package/<channel>/`，不会提交或推送 Git。`production` 对应小范围生产渠道（当前优先 Windows，Linux/macOS 原生体验未人工验收）；`--dry-run` 只校验版本与输出路径，不构建也不写文件。版本规则、产物结构及限制见 [RELEASE.md](RELEASE.md) 与 [release/README.md](../release/README.md)。

### 原生安装包（预览/生产）

在对应平台安装好 Rust、Node.js、pnpm 与 Tauri 打包依赖后，可在仓库根目录执行：

```sh
node scripts/build-release.mjs
node scripts/build-release.mjs production
```

默认构建 **preview** 渠道，也可传入 `production`；只构建**当前主机**的产物，支持 Windows x64、Linux x64 与 macOS 通用镜像，输出到 `target/release-artifacts/`，不会修改版本文件，也不会发布。三平台由 `.github/workflows/release.yml` 在标签下构建并发布；手动触发可用 `channel` 输入只构建候选 artifacts，具体见 [RELEASE.md](RELEASE.md)。

## 5. 持续集成

[.github/workflows/ci.yml](../.github/workflows/ci.yml) 在推送到 `main`、Pull Request 与手动触发时运行：

- **Rust**（Ubuntu、Windows、macOS）：先构建将被 Tauri 编译期嵌入的前端 `dist`（`pnpm install --frozen-lockfile && pnpm build`），再运行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo test --workspace --all-targets -- --test-threads=1`。干净检出中 `crates/vein-desktop/dist` 不存在，因此这一步不能省略。
- **Frontend**（Ubuntu）：使用 Node.js 24 与 pnpm 11.21.0，运行 `pnpm typecheck`、`pnpm build`、`pnpm test:icons`。
- **Desktop UI**（Ubuntu、Windows、macOS）：安装前端依赖后运行 `pnpm test:ui:all`，由脚本解析并启动本机的 Chromium 系浏览器。

预览版发布使用独立的 `.github/workflows/release.yml`；它会校验 `release/preview.json`，在三个原生 runner 上构建安装包，并仅在标签构建时创建 GitHub Pre-release。详见 [RELEASE.md](RELEASE.md)。

## 6. 目录结构

| 路径 | 作用 |
|---|---|
| [crates/vein-core/](../crates/vein-core/) | 领域模型、Markdown/frontmatter、vault、锁、索引、检索、链接图、doctor、`NoteService` |
| [crates/vein-runtime/](../crates/vein-runtime/) | 桌面设置、HTTP/HTTPS MCP 托管、文件监听、开机自启、只读巡检、通知与 HTML 导出 |
| [crates/vein-mcp/](../crates/vein-mcp/) | MCP 工具定义、JSON-RPC、stdio 传输与无状态 Streamable HTTP 子集 |
| [crates/vein-cli/](../crates/vein-cli/) | `vein` 二进制：初始化、读写、核实/信任、索引、doctor、MCP stdio 等 |
| [crates/vein-desktop/](../crates/vein-desktop/) | React/TypeScript 前端、Tauri 命令与原生壳 |
| [crates/vein-desktop/src-tauri/](../crates/vein-desktop/src-tauri/) | Tauri 壳、`desktop_backend.rs`、参数解析、安全辅助与桌面集成测试 |
| [crates/vein-bench/](../crates/vein-bench/) | 内部合成基准，不进入发布二进制 |
| [scripts/](../scripts/) | 发布元数据校验、原生安装包构建与 Windows 便携包打包 |
| [release/](../release/) | 渠道版本源与发布流程说明 |
| [docs/](../docs/) | 当前用户与开发文档；`docs/archive/` 只说明早期内部记录未公开 |

根目录没有前端工程清单；Cargo workspace 的成员与共享版本、Rust 版本、许可证在 [Cargo.toml](../Cargo.toml) 中集中声明。

## 7. 排障提示

- 在仓库根目录运行 `pnpm` 会找不到前端脚本：请先 `cd crates/vein-desktop`。
- `pnpm test:ui:all` 报找不到浏览器时，安装 Chrome/Chromium/Edge 或设置 `VEIN_BROWSER`；报端口被占用时，停止已有开发服务器或设置 `VEIN_UI_PORT`。
- 原生窗口打开失败或缺少系统库时，先核对 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/) 与上面的 Linux 包列表。
- 索引缓存损坏不会修改 Markdown：在设置中“重建索引”，或运行 `vein --vault "<ABSOLUTE_VAULT_PATH>" reindex`。不要为重建索引而删除 vault 中的笔记。
- 外部编辑器与桌面端同时修改同一篇笔记时，桌面端可能提示保存冲突；请先在“从磁盘重新加载”和“还原到上次保存”之间做出选择并合并内容，不要强行覆盖。
