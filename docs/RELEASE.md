# 发布与版本

本文说明知脉（Vein）的发布渠道、版本来源、构建脚本与 GitHub Actions 流水线。仓库维护预览渠道 **`0.1.0-preview.7`** 体验版与生产渠道 **`0.1.0`** 小范围生产版；发布状态、实际资产与校验值最终以 [GitHub Releases](https://github.com/sorbte/vein/releases) 和 Actions 运行结果为准；仓库内的脚本与工作流只描述发布方式，不表示某次构建已经成功或某个资产已经上传。

## 1. 渠道与版本源

| 渠道 | 唯一版本源 | 当前版本 | 版本格式 | 使用场景 |
|---|---|---|---|---|
| 预览版 `preview` | [release/preview.json](../release/preview.json) | `0.1.0-preview.7` | `主.次.修-preview.构建号`，构建号为正整数 | 公开体验版、候选构建（GitHub Pre-release） |
| 生产版 `production` | [release/production.json](../release/production.json) | `0.1.0` | 纯 `主.次.修` | 小范围生产版（GitHub 正式 Release；当前优先覆盖 Windows，Linux/macOS 为 CI 构建物，原生体验未人工验收） |

规则（由 [scripts/release-meta.mjs](../scripts/release-meta.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs) 和 [scripts/build-release.mjs](../scripts/build-release.mjs) 校验）：

- 两个渠道独立维护：修改预览版只编辑 `release/preview.json`，不会改动 `release/production.json`，反之亦然。
- 版本文件只包含 `channel` 与 `version` 字段；渠道必须与文件名一致。两者都不允许 `+build` 元数据，生产版不允许预发布后缀。
- 根目录 [Cargo.toml](../Cargo.toml)、[crates/vein-desktop/package.json](../crates/vein-desktop/package.json) 与 [tauri.conf.json](../crates/vein-desktop/src-tauri/tauri.conf.json) 中的 `0.1.0` 是开发基线。渠道构建通过 `VEIN_APP_VERSION` 与 `VEIN_RELEASE_CHANNEL` 注入实际版本/渠道；普通 `cargo build` 与 `cargo test` 报告 `development`。
- 标签构建时，标签必须为 `v<version>`，且与两个渠道版本源之一完全一致；脚本据此选择渠道。预览版标签带 `-preview.N` 后缀并发布为 Pre-release；生产版标签为纯 `v主.次.修` 并发布为 Latest。标签与版本不一致或同时无法匹配时会校验失败，不会开始构建。
- `workflow_dispatch` 可传入渠道 `preview`（默认）或 `production`，只构建并保存临时 artifacts，不创建 Release（即使手动触发的 ref 是标签，也要求事件为标签 push 才发布）；版本源文件本身不修改。

## 2. 发布流水线（预览版与生产版）

[.github/workflows/release.yml](../.github/workflows/release.yml) 在以下情况运行：

- 推送形如 `v*` 的标签：先按标签匹配渠道并校验版本，再在三个原生 runner 上构建；预览标签创建/更新 GitHub **Pre-release**，生产标签创建/更新正式 Release 并标记 Latest，上传全部资产。
- 任意分支上的 `workflow_dispatch` 手动演练：可选择 `preview` 或 `production` 渠道，只构建并保存临时 Actions artifacts，**不创建 GitHub Release**；`publish` 作业只在标签 push 时执行。

作业结构：

1. `prepare`：用 `node scripts/release-meta.mjs` 读取并校验渠道版本源（无标签的手动触发由输入选择，标签触发按匹配标签自动选择），输出渠道、版本、notes 文件、是否发布与是否预发布。标签构建还会检查该提交是否已有成功的 `ci.yml` 运行；没有则不进入构建和发布。
2. `build`：
   - `windows-latest` → Windows x64 NSIS 安装器（`.exe`）；
   - `ubuntu-22.04` → Linux x64 Debian/Ubuntu 安装包（`.deb`）；
   - `macos-latest` → Intel + Apple Silicon 通用应用镜像（`.dmg`）。
3. `publish`（仅标签）：下载构建产物，生成 `SHA256SUMS.txt`，预览渠道使用 [release/notes/preview.md](../release/notes/preview.md) 并创建/更新 Pre-release；生产渠道使用 [release/notes/production.md](../release/notes/production.md) 并创建/更新正式 Release（Latest）。

按 [scripts/build-release.mjs](../scripts/build-release.mjs) 与上述工作流，`<version>` 对应渠道版本（预览 `0.1.0-preview.7`，生产 `0.1.0`）时预期会得到以下资产（以实际 Release 页面为准）：

| 平台 | 预期资产 | 说明 |
|---|---|---|
| Windows x64 | `vein-<version>-windows-x64-setup.exe` | NSIS 安装器 |
| Linux x64 | `vein-<version>-linux-x64.deb` | Debian/Ubuntu 系安装包 |
| macOS 通用 | `vein-<version>-macos-universal.dmg` | Intel 与 Apple Silicon 通用镜像 |
| 校验文件 | `SHA256SUMS.txt` | 由 `publish` 作业对下载后的资产生成 |

发布只在原生系统上构建，不做跨平台交叉打包。流水线打包的是桌面安装器；**不会单独构建或上传 `vein` CLI**。需要 CLI 或 stdio MCP 的用户需从源码构建，见 [DEVELOPMENT.md](DEVELOPMENT.md)。

## 3. 本地构建与打包

执行前需安装 Rust、Node.js 24、pnpm 11.21.0、对应平台 Tauri 2 系统依赖和打包工具；详见 [DEVELOPMENT.md](DEVELOPMENT.md) 与 [release/README.md](../release/README.md)。

### 3.1 原生安装器（当前主机）

```sh
# 仓库根目录；在对应操作系统的原生主机上执行
node scripts/build-release.mjs              # 默认 preview
node scripts/build-release.mjs production   # 生产渠道
```

- 支持 `preview` 与 `production` 渠道，读取对应 `release/<channel>.json` 并把渠道/版本注入构建；不修改版本文件，不提交、不推送、不发布。
- 支持 Windows x64、Linux x64 与 macOS（`universal-apple-darwin`）；输出到 `target/release-artifacts/`，文件名规则为 `vein-<version>-<platform>` 加 `.exe`（带 `-setup`）、`.deb` 或 `.dmg`。
- macOS 通用构建需要 `aarch64-apple-darwin` 与 `x86_64-apple-darwin` 两个 Rust 目标（工作流中会安装）；Linux 打包使用 `dpkg`/`patchelf` 等 Tauri 所需工具。

### 3.2 Windows x64 便携 ZIP（遗留/本地打包入口）

```sh
# 仓库根目录
node scripts/package-desktop.mjs preview
node scripts/package-desktop.mjs production
```

或：

```sh
# crates/vein-desktop
pnpm package:preview
```

该脚本只支持 Windows x64，使用所选渠道的版本，生成未签名、无安装器的便携 ZIP 到 `target/package/<channel>/`（旧渠道输出不会自动删除）。包内包含 `vein-desktop.exe`、`WebView2Loader.dll`、品牌 SVG、`README.txt`、`release.json` 与 `SHA256SUMS.txt`。它不生成安装器、不签名、不自动更新，也不提交或推送 Git。

只校验版本和将生成的路径、不构建也不写文件：

```sh
node scripts/package-desktop.mjs preview --dry-run
node scripts/package-desktop.mjs production --dry-run
```

### 3.3 发布元数据校验

```sh
node scripts/release-meta.mjs
node scripts/release-meta.mjs --channel production
```

该脚本默认读取 `release/preview.json`；`--channel production`（或 `RELEASE_CHANNEL=production`）读取生产渠道。它校验渠道与版本格式，供发布工作流和本地检查使用；在 `GITHUB_REF_TYPE=tag` 环境会按 `v<version>` 自动匹配唯一渠道，并检查标签一致性。它不会修改版本文件。

## 4. 未签名、未公证与自动更新

- 预览与生产产物当前都**未进行代码签名、公证或自动更新**；生产渠道是面向小范围使用的版本，不是已签名/公证的广泛分发版本。Windows SmartScreen 与 macOS Gatekeeper 可能提示风险或阻止首次启动。
- macOS 未签名应用可在“系统设置 → 隐私与安全性”中允许打开；不同系统版本的具体入口和文案不同，这仅是一般提示，不保证在所有环境都能放行。
- 当前没有 Tauri updater 或独立的自动更新清单。用户需要手动下载新版本。
- Windows 安装器依赖 Microsoft Edge WebView2 Runtime（Windows 11 通常已内置）；Linux 安装包需要系统提供 WebKitGTK 等桌面运行环境。
- 试用或升级前请备份 vault 与配置目录；不要把它作为唯一副本，保留可回退的旧版本安装包。

## 5. 发布前检查清单

1. 三平台 CI（Rust 检查/测试、前端检查、`pnpm test:ui:all`）通过，且本次变更所需的测试真实执行。
2. 对应渠道的 `release/<channel>.json` 版本符合格式（预览 `x.y.z-preview.N`、生产 `x.y.z`），并与推送的标签 `v<version>` 完全一致；对应 `release/notes/<channel>.md` 已更新本次发布说明。
3. 在原生 runner 上完成三端构建；检查 `prepare` / `build` 全部成功，不能以本地单个平台的临时产物替代。
4. 从 GitHub Release 重新下载每个资产，核对 `SHA256SUMS.txt`；确认预览渠道 Release 是 Pre-release、生产渠道为正式 Release，且没有把未完成的 Actions artifact 当作发布结果。
5. 确认未签名/未公证/无自动更新的说明仍在发布说明中；不要在发布说明中声称已完成签名、公证或自动更新。

## 6. 相关文件

- [release/README.md](../release/README.md)：发布流程说明（与本文同步维护）
- [release/preview.json](../release/preview.json)、[release/production.json](../release/production.json)：渠道版本源
- [release/notes/preview.md](../release/notes/preview.md)：预览版 GitHub Release 正文
- [release/notes/production.md](../release/notes/production.md)：生产版 GitHub Release 正文
- [scripts/build-release.mjs](../scripts/build-release.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs)、[scripts/release-meta.mjs](../scripts/release-meta.mjs)：构建与校验脚本
- [.github/workflows/release.yml](../.github/workflows/release.yml)、[.github/workflows/ci.yml](../.github/workflows/ci.yml)：发布与持续集成工作流
- [CHANGELOG.md](../CHANGELOG.md)：面向用户的公开发布说明
