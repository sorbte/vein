# 发布与版本

本文说明知脉（Vein）的发布渠道、版本来源、构建脚本与 GitHub Actions 流水线。项目**当前仍在开发调试阶段，只发布 preview 渠道的预览版**（当前版本见 [release/preview.json](../release/preview.json)）；不提供生产/稳定版，也不允许创建正式 Release。发布状态、实际资产与校验值最终以 [GitHub Releases](https://github.com/sorbte/vein/releases) 和 Actions 运行结果为准；仓库内的脚本与工作流只描述发布方式，不表示某次构建已经成功或某个资产已经上传。

发布与资产命名使用英文：Tag 为 `v<version>`，GitHub Release 标题为 `Vein <version> · Preview`，资产文件名为 `vein-<version>-...`。GitHub Release 始终标记为 **Pre-release**。

## 1. 渠道与版本源

| 渠道 | 唯一版本源 | 当前版本 | 版本格式 | 使用场景 |
|---|---|---|---|---|
| 预览版 `preview` | [release/preview.json](../release/preview.json) | `0.1.0-preview.12`（以文件为准；是否已公开发布以 GitHub Releases 为准） | `主.次.修-preview.构建号`，构建号为非零正整数 | 开发调试、公开预览、候选构建 |

规则（由 [scripts/release-meta.mjs](../scripts/release-meta.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs) 和 [scripts/build-release.mjs](../scripts/build-release.mjs) 校验）：

- 只有 `release/preview.json` 一个版本源，只包含 `channel: "preview"` 与 `version` 字段；不允许 `+build` 元数据，不允许生产/稳定版本号。
- 标签必须为 `v<version>` 且与 `release/preview.json` 完全一致；不匹配的标签会使校验失败，不会开始构建或发布。
- 发布工作流只接受 preview 标签与 `workflow_dispatch`；`workflow_dispatch` 只构建并保存临时 artifacts，不创建 Release。`prepare` 显式拒绝 production/stable 意图。
- 当前不发布生产版、稳定版或任何正式版本；未来是否恢复另行评审并修改本文件与脚本，不能通过临时传参绕过。
- 每次向用户交付本地安装更新前也必须先递增 `release/preview.json` 的 preview 构建号，用新版本构建并安装；禁止同一版本重复覆盖。版本递增不等于发布授权，仍不得自动提交、打 tag 或发布 Release。

## 2. 预览版发布流水线

[.github/workflows/release.yml](../.github/workflows/release.yml) 在以下情况运行：

- 推送匹配 `release/preview.json` 的 `v*` 标签：先校验版本，再在三个原生 runner 上构建，最后创建或更新 GitHub **Pre-release** 并上传资产。
- 任意分支上的 `workflow_dispatch` 手动演练：只构建并保存临时 Actions artifacts，**不创建 GitHub Release**。

作业结构：

1. `prepare`：用 `node scripts/release-meta.mjs` 读取并校验 `release/preview.json`，核对标签与版本；只有标签 push 事件才允许发布。标签构建还会通过 GitHub API 检查该提交是否已有成功的 `ci.yml` 运行；没有则不进入构建和发布。
2. `build`：
   - `windows-latest` → Windows x64 NSIS 安装器（`.exe`）；
   - `ubuntu-22.04` → Linux x64 Debian/Ubuntu 安装包（`.deb`）；
   - `macos-latest` → Intel + Apple Silicon 通用应用镜像（`.dmg`）。
3. `publish`（仅标签 push）：下载构建产物，生成 `SHA256SUMS.txt`，使用 [release/notes/preview.md](../release/notes/preview.md) 作为 Release 正文，以英文标题 `Vein <version> · Preview` 创建/更新 Pre-release 并上传 `dist-release/*`。

按 [scripts/build-release.mjs](../scripts/build-release.mjs) 与上述工作流，当前预览版预期资产（以实际 Release 页面为准）：

| 平台 | 预期资产 | 说明 |
|---|---|---|
| Windows x64 | `vein-<version>-windows-x64-setup.exe` | NSIS 安装器 |
| Linux x64 | `vein-<version>-linux-x64.deb` | Debian/Ubuntu 系安装包 |
| macOS 通用 | `vein-<version>-macos-universal.dmg` | Intel 与 Apple Silicon 通用镜像 |
| 校验文件 | `SHA256SUMS.txt` | 对下载后的资产生成 SHA-256 |

发布只在原生系统上构建，不做跨平台交叉打包。流水线打包的是桌面安装器；**不会单独构建或上传 `vein` CLI**。需要 CLI 或 stdio MCP 的用户需从源码构建，见 [DEVELOPMENT.md](DEVELOPMENT.md)。

## 3. 本地构建与打包

执行前需安装 Rust、Node.js 24、pnpm 11.21.0、对应平台 Tauri 2 系统依赖和打包工具；详见 [DEVELOPMENT.md](DEVELOPMENT.md) 与 [release/README.md](../release/README.md)。

### 3.1 原生预览安装器（当前主机）

```sh
# 仓库根目录；在对应操作系统的原生主机上执行
node scripts/build-release.mjs
```

- 只支持 preview 渠道，读取 `release/preview.json`，不修改版本文件，不提交、不推送、不发布。
- 向脚本传入 `production`/`stable` 会失败；开发调试阶段不提供正式版本构建入口。
- 支持 Windows x64、Linux x64 与 macOS（`universal-apple-darwin`）；输出到 `target/release-artifacts/`，文件名规则为 `vein-<version>-<platform>` 加 `.exe`（带 `-setup`）、`.deb` 或 `.dmg`。
- macOS 通用构建需要 `aarch64-apple-darwin` 与 `x86_64-apple-darwin` 两个 Rust 目标（工作流中会安装）；Linux 打包使用 `dpkg`/`patchelf` 等 Tauri 所需工具。

### 3.2 Windows x64 预览便携 ZIP（本地打包入口）

```sh
# 仓库根目录
node scripts/package-desktop.mjs
node scripts/package-desktop.mjs preview --dry-run
```

该脚本只支持 Windows x64、只构建 preview 渠道，读取 `release/preview.json`，生成未签名、无安装器的便携 ZIP 到 `target/package/preview/`。包内包含 `vein-desktop.exe`、`WebView2Loader.dll`、品牌 SVG、`README.txt`、`release.json` 与 `SHA256SUMS.txt`；发布相关命名使用英文（`product: "Vein"`、`channel: "preview"`、`channelLabel: "Preview"`）。打包脚本本身不生成安装器、不签名、不执行更新，也不提交或推送 Git；便携包里的应用仍可检查 GitHub Releases，并需要下载对应的平台安装包后再由用户确认安装。`production`/`stable` 参数会被拒绝。

### 3.3 发布元数据校验

```sh
node scripts/release-meta.mjs
```

该脚本只读取 `release/preview.json` 并校验预览版本格式与标签一致性，供发布工作流和本地检查使用；传入 production/stable 意图或非预览标签会失败。它只输出 preview 发布元数据，不修改版本文件。

## 4. 未签名、未公证与预览版应用内更新

- 当前预览产物**未进行代码签名或公证**。Windows SmartScreen 与 macOS Gatekeeper 可能提示风险或阻止首次启动。
- macOS 未签名应用可在“系统设置 → 隐私与安全性”中允许打开；不同系统版本的具体入口和文案不同，这仅是一般提示，不保证在所有环境都能放行。
- 应用内更新读取官方 `sorbte/vein` GitHub Releases 的公开列表，不依赖 Tauri updater 或其签名清单。发布资产必须包含当前版本的平台安装包（`vein-<version>-windows-x64-setup.exe`、`vein-<version>-linux-x64.deb`、`vein-<version>-macos-universal.dmg`）及 `SHA256SUMS.txt`，并通过 `release.yml` 以 Pre-release 发布；应用只选择非 draft 的 prerelease 版本，下载地址必须属于官方 GitHub Releases 前缀。
- 用户可从顶栏“…”→“检查更新…”手动检查，也可在设置→“更新与关于”开启“自动更新”（默认关闭）。自动更新只自动检查和下载，下载完成后仍要用户点击“重启并安装”；安装前会重新核对安装包 SHA-256，然后退出知脉并启动操作系统安装流程（Windows 安装向导、macOS 镜像或 Linux 安装包），不会静默替换可执行文件。校验只能证明包与官方发布清单一致，不能替代代码签名、公证或发布签名链。
- Windows 安装器依赖 Microsoft Edge WebView2 Runtime（Windows 11 通常已内置）；Linux 安装包需要系统提供 WebKitGTK 等桌面运行环境。
- 试用前请备份 vault；预览版的数据格式与接口仍可能调整，不应作为唯一副本。开发调试阶段不提供任何生产可用性承诺。

## 5. 发布前检查清单

1. 三平台 CI（Rust 检查/测试、前端 typecheck、纯逻辑测试与构建）通过，且本次变更所需的测试真实执行。
2. `release/preview.json` 的版本符合 `x.y.z-preview.N`，并与推送的标签 `v<version>` 完全一致；`release/notes/preview.md` 已更新本次预览说明；Release 标题与资产命名使用英文。
3. 在原生 runner 上完成三端构建；检查 `prepare` / `build` 全部成功，不能以本地单个平台的临时产物替代。
4. 从 GitHub Release 重新下载每个资产，核对 `SHA256SUMS.txt`；确认 Release 是 Pre-release（绝非 Latest 正式版），且没有把未完成的 Actions artifact 当作发布结果。
5. 确认未签名/未公证、无静默自更新/重启的说明仍在发布说明中；不要声称已完成代码签名、公证或静默自动安装；核对 `SHA256SUMS.txt` 与实际平台资产可供应用内更新使用；不得把预览版改名或重新标记为正式版。

## 6. 相关文件

- [release/README.md](../release/README.md)：发布流程说明（与本文同步维护）
- [release/preview.json](../release/preview.json)：唯一版本源（preview）
- [release/notes/preview.md](../release/notes/preview.md)：预览版 GitHub Release 正文
- [scripts/build-release.mjs](../scripts/build-release.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs)、[scripts/release-meta.mjs](../scripts/release-meta.mjs)：构建与校验脚本
- [.github/workflows/release.yml](../.github/workflows/release.yml)、[.github/workflows/ci.yml](../.github/workflows/ci.yml)：发布与持续集成工作流
- [CHANGELOG.md](../CHANGELOG.md)：面向用户的公开变更说明
