# 发布与版本

本文说明知脉（Vein）的发布渠道、版本来源、构建脚本与 GitHub Actions 流水线。项目当前只发布 **preview 预览渠道**，不提供生产/稳定版，也不允许创建正式 Release。版本递增判定、交付前判定与提交纪律统一见 [CONTRIBUTING.md §版本递增与交付](../CONTRIBUTING.md#版本递增与交付)。

发布状态、实际资产与校验值最终以 [GitHub Releases](https://github.com/sorbte/vein/releases) 和 Actions 运行结果为准；仓库内的脚本与工作流只描述发布方式，不表示某次构建已经成功或某个资产已经上传。

## 1. 渠道、版本源与当前状态

| 渠道 | 唯一版本源 | 版本格式 | 使用场景 |
|---|---|---|---|
| 预览版 `preview` | [release/preview.json](../release/preview.json) | `主.次.修-preview.构建号`（构建号为正整数） | 开发调试、公开预览、候选构建 |

规则（由 [scripts/release-meta.mjs](../scripts/release-meta.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs)、[scripts/package-cli.mjs](../scripts/package-cli.mjs) 与 [scripts/build-release.mjs](../scripts/build-release.mjs) 校验）：

- 只有 `release/preview.json` 一个版本源，只包含 `channel: "preview"` 与 `version` 字段；不允许 `+build` 元数据，不允许生产/稳定版本号。
- 标签必须为 `v<version>` 且与 `release/preview.json` 完全一致；不匹配的标签会使校验失败，不会开始构建或发布。
- 发布工作流只接受 preview 标签与 `workflow_dispatch`；`workflow_dispatch` 只构建并保存临时 Actions artifacts，不创建 Release。`prepare` 显式拒绝 production/stable 意图。
- 发布命名使用英文：GitHub Release 标题为 `Vein <version> · Preview`，桌面资产名为 `vein-<version>-...`，独立 CLI 资产名为 `vein-cli-<version>-...`；Release 始终标记为 **Pre-release**，不能改名或重新标记为正式版/Latest。
- 版本递增不代表发布授权：不得自动打 tag、发布 Release 或推送未经授权的提交。

**当前状态：** [release/preview.json](../release/preview.json) 指向 `0.4.0-preview.8`（在 preview.7 的 DSH 两类弹层间距基础上：取色面板移除原生格式选择器，改用自绘 HEX/RGB 下拉、RGB 三个独立数值框与蓝 / 红 / 橙 / 绿 4 行 40 色预设；弹层外框与各尺寸动作按钮统一 8px 圆角；标签页改为页内 pointer 托起、源空槽与条件落点线）。该版本对应的 tag `v0.4.0-preview.8` 指向提交 `d5fc8ac`；main CI run `53232954045` 与发布工作流 run `53234099410` 均已成功，三平台桌面安装包、三平台 CLI 包与校验清单已上传到 [GitHub Pre-release v0.4.0-preview.8](https://github.com/sorbte/vein/releases/tag/v0.4.0-preview.8)，重新下载 6 个发布资产核对的 SHA-256 与 `SHA256SUMS.txt` 全部一致（2027-01-02）。`0.1.0`、`0.2.0` 与 `0.3.0` 预览线已因首次公开发布而关闭，`0.3.1` 是未公开发布、已被 `0.4.0` 取代的修订预览线；`0.4.0` 为当前目标线，当前最新公开预览版为 0.4.0-preview.8，历史版本与标签不重编号，实际可用资产以 GitHub Releases 为准。

## 2. 预览版发布流水线

[.github/workflows/release.yml](../.github/workflows/release.yml) 在以下情况运行：

- 推送匹配 `release/preview.json` 的 `v*` 标签：先校验版本，再在原生 runner 上构建，最后创建或更新 GitHub Pre-release 并上传资产。
- 任意分支上的 `workflow_dispatch` 手动演练：只构建并保存临时 Actions artifacts，**不创建 GitHub Release**。

作业结构：

1. `prepare`：读取并校验 `release/preview.json`，核对标签与版本；只有标签 push 事件才允许发布。标签构建还会通过 GitHub API 检查该提交是否已有成功的 `ci.yml` 运行；没有则不进入构建和发布。
2. `build`（桌面安装包）：
   - `windows-latest` → Windows x64 NSIS 安装器（`.exe`）；
   - `ubuntu-22.04` → Linux x64 Debian/Ubuntu 安装包（`.deb`）；
   - `macos-latest` → Intel + Apple Silicon 通用应用镜像（`.dmg`）。
3. `cli-build`（独立轻量 CLI 包）：独立于桌面构建，不依赖 Tauri；在 Windows、Linux、macOS 原生 runner 上构建 `vein-cli` 并上传单独的 CLI artifacts。每个平台运行打包脚本与解包冒烟检查，产物只包含 CLI 可执行文件、许可证、CLI 说明与版本信息，不包含桌面二进制或桌面运行库。
4. `publish`（仅标签 push）：下载桌面与 CLI 构建产物，生成 `SHA256SUMS.txt`，使用 [release/notes/preview.md](../release/notes/preview.md) 作为 Release 正文，以英文标题 `Vein <version> · Preview` 创建或更新 Pre-release 并上传全部发布资产。

按 [scripts/build-release.mjs](../scripts/build-release.mjs)、[scripts/package-cli.mjs](../scripts/package-cli.mjs) 与上述工作流，预览版预期资产（以实际 Release 页面为准）：

| 平台 | 预期资产 | 说明 |
|---|---|---|
| Windows x64 | `vein-<version>-windows-x64-setup.exe` | NSIS 桌面安装器 |
| Linux x64 | `vein-<version>-linux-x64.deb` | Debian/Ubuntu 系桌面安装包 |
| macOS 通用 | `vein-<version>-macos-universal.dmg` | Intel 与 Apple Silicon 通用桌面镜像 |
| Windows x64（CLI） | `vein-cli-<version>-windows-x64.zip` | 轻量 CLI 包，不需要桌面端 |
| Linux x64（CLI） | `vein-cli-<version>-linux-x64.tar.gz` | 轻量 CLI 包，不需要桌面端 |
| macOS 通用（CLI） | `vein-cli-<version>-macos-universal.tar.gz` | 轻量 CLI 包，不需要桌面端 |
| 校验文件 | `SHA256SUMS.txt` | 发布资产生成的 SHA-256 清单 |

发布只在原生系统上构建，不做跨平台交叉打包。桌面安装包与 CLI-only 包是两类独立交付物：只需要命令行或 stdio MCP 的用户不需要下载桌面版。

## 3. 本地构建与打包

执行前需安装 Rust、Node.js 24、pnpm 11.21.0、对应平台 Tauri 2 系统依赖和打包工具（只打 CLI 包只需 Rust 与 Node.js）；详见 [DEVELOPMENT.md](DEVELOPMENT.md) 与 [release/README.md](../release/README.md)。

### 3.1 原生预览安装器（当前主机，桌面端）

```sh
# 仓库根目录；在对应操作系统的原生主机上执行
node scripts/build-release.mjs
```

- 只支持 preview 渠道，读取 `release/preview.json`，不修改版本文件，不提交、不推送、不发布。
- 传 `production`/`stable` 会失败；开发调试阶段不提供正式版本构建入口。
- 支持 Windows x64、Linux x64 与 macOS（`universal-apple-darwin`）；输出到 `target/release-artifacts/`。
- macOS 通用构建需要 `aarch64-apple-darwin` 与 `x86_64-apple-darwin` 两个 Rust 目标（工作流中会安装）；Linux 打包使用 `dpkg`/`patchelf` 等 Tauri 所需工具。
- Windows x64 使用 [crates/vein-desktop/src-tauri/nsis/installer.nsi](../crates/vein-desktop/src-tauri/nsis/installer.nsi) 自定义 NSIS 模板（基于 Tauri CLI 2.13.1 上游模板）；`bundle.windows.nsis` 同时配置 Vein 安装器/卸载器图标与当前用户安装模式。已安装旧版本时，安装器固定使用注册表中的原安装目录、跳过目录选择页，并在安装前静默原地卸载旧版本；卸载前会把原安装根目录文件备份到相邻的 `.vein-update-backup` 目录，更新失败或被取消时恢复文件与卸载登记。当前 Windows 包只包含根目录文件；若以后加入子目录资源，须同步扩展备份逻辑。首次安装仍显示标准向导。升级 Tauri CLI 时须重新对照上游模板同步该文件。

### 3.2 Windows x64 预览便携 ZIP（桌面端）

```sh
node scripts/package-desktop.mjs
node scripts/package-desktop.mjs preview --dry-run
```

该脚本只支持 Windows x64、只构建 preview 渠道，输出未签名、无安装器的便携 ZIP 到 `target/package/preview/`。包内包含桌面可执行文件、WebView2 Loader、品牌 SVG、`README.txt`、`release.json` 与 `SHA256SUMS.txt`；不含 CLI。`production`/`stable` 参数会被拒绝。

### 3.3 独立轻量 CLI 包

```sh
# 仓库根目录；在目标平台原生执行
node scripts/package-cli.mjs preview
node scripts/package-cli.mjs preview --dry-run
node scripts/package-cli.mjs preview --checksums --output-dir <OUTPUT_DIR>
```

- 只接受 preview，读取 `release/preview.json` 但不修改它；构建 `cargo build --release -p vein-cli --locked`，产物默认在 `target/package/cli/preview/`。
- 生成当前平台的 `vein-cli-<version>-<platform>.zip` 或 `.tar.gz`；macOS 会构建 Intel 与 Apple Silicon 并可合并为通用二进制。`--checksums` 额外生成归档的 `.sha256` 文件，`--output-dir` 可复制归档到指定目录，`--dry-run` 只校验不构建。
- 包内包含 `vein`（Windows 为 `vein.exe`）、`LICENSE-MIT`、`LICENSE-APACHE`、CLI 说明、机器可读 `release.json` 与包内 `SHA256SUMS.txt`；不包含任何桌面二进制、DLL、`.so` 或 Tauri/WebView 运行库，也不要求桌面端进程。
- 脚本可使用 [scripts/smoke-cli.mjs](../scripts/smoke-cli.mjs) 对解包后的 CLI 做冒烟检查（版本、帮助、init/create/list/folders/doctor/config/setup --print 等）；该检查不发布、不访问网络。

### 3.4 发布元数据校验

```sh
node scripts/release-meta.mjs
```

它只读取 `release/preview.json` 并校验预览版本格式与标签一致性；传入 production/stable 意图或非预览标签会失败。它不修改版本文件。

## 4. 未签名、未公证与预览版应用内更新

- 当前预览产物**未进行代码签名或公证**。Windows SmartScreen 与 macOS Gatekeeper 可能提示风险或阻止首次启动；macOS 未签名应用可在“系统设置 → 隐私与安全性”中允许打开，具体入口和文案随系统版本而异，不保证所有环境都能放行。
- 应用内更新读取官方 `sorbte/vein` GitHub Releases 的公开列表，不依赖 Tauri updater 或签名清单。发布资产必须包含当前版本的桌面平台安装包与 `SHA256SUMS.txt`，并通过 `release.yml` 以 Pre-release 发布；应用只选择非 draft 的 prerelease 版本，下载地址必须属于官方 GitHub Releases 前缀。CLI-only 包不是桌面应用内更新的目标。
- 用户可从顶栏“…”→“检查更新…”手动检查，也可在设置→“更新与关于”开启“自动更新”（默认关闭）。自动更新只自动检查和下载，下载完成后仍要用户点击“重启并安装”；安装前会重新核对安装包 SHA-256，然后退出知脉并启动操作系统安装流程。Windows 上由应用以被动模式启动新安装器（`/P /UPDATE /R`）：安装器只更新现有安装目录，自动静默卸载旧版本并在原位置安装新版本，完成后自动重新打开知脉；自动更新设置本身不会在用户未点击“重启并安装”时安装或重启，也不会静默替换可执行文件。校验只能证明包与官方发布清单一致，不能替代代码签名、公证或发布签名链。
- Windows 安装器依赖 Microsoft Edge WebView2 Runtime（Windows 11 通常已内置）；Linux 安装包需要系统提供 WebKitGTK 等桌面运行环境。CLI 包不依赖这些桌面运行环境。
- 试用前请备份 vault 与密钥恢复备份；预览版的数据格式与接口仍可能按 [COMPATIBILITY.md](COMPATIBILITY.md) 的规则变化，不应作为唯一副本。恢复备份不等于笔记备份，两者都需要妥善保存。

## 5. 发布前检查清单

1. 三平台 CI（Rust 格式/静态检查与测试、MSRV `1.100.1` 边界、前端 typecheck、纯逻辑测试与构建）和 `capabilities.yml` 跨平台能力测试通过；本次变更所需的加密、错误、迁移、性能与界面测试均真实执行并记录。
2. 版本与标签一致：`release/preview.json` 为符合规则的 preview 版本，推送标签为 `v<version>`；`release/notes/preview.md`、[CHANGELOG.md](../CHANGELOG.md) 与用户文档已更新，变更记录保持用户视角并明确破坏性变化/迁移影响。未交付构建的纯文档或测试修改不升版本。
3. 能力测试与检索评测记录已留存：范围/语料/标注/目标在执行前固定，标注不改写；预期基线只作参考、不是门槛。检索评测包含中文同义说法、中英混写与错误码；加密、账户密码登录模拟、PEM 与 Agent 泄漏检测场景通过。记录见 [TESTING.md](TESTING.md)。
4. **最终发布前的 8 小时 HTTP 稳定性测试**按 [TESTING.md](TESTING.md) 的入口执行：持续采样内存/资源与错误；如出现持续增长或泄漏，立即停止并定位修复，再从头重新运行，不能把失败后的部分时长计作通过。本轮已按用户要求在最终工作树 `e8274cf` 上完成一次完整 8 小时只读 HTTP MCP 长稳并满足验收条件（`RUN-SOAK-8H-02`，见 [TESTING.md](TESTING.md#25-长稳与-http-浸泡)）；该结果为本地 debug 测试入口、60 秒采样，正式发布前仍须在最终发布候选/产物上由发布流程确认是否复跑并写入发布记录，不能把它扩大成桌面 GUI/全产品长稳或正式发布签认。
5. 在原生 runner 上完成三端桌面构建与 CLI-only 包构建；检查 `prepare` / `build` / `cli-build` 全部成功，不能以本地单平台临时产物替代。CLI 包解包冒烟和产物清单校验通过，确认不包含桌面二进制/库且不依赖桌面端。
6. 从 GitHub Release 重新下载每个资产，核对 `SHA256SUMS.txt`，确认 Release 是 Pre-release（绝非 Latest 正式版）；没有把未完成的 Actions artifact 当作发布结果。确认桌面和 CLI 各自资产可用，应用内更新选择的是桌面安装包。
7. 确认未签名/未公证、安装始终由用户确认、预览限制仍在发布说明中；不得声称已完成代码签名、公证或未经用户确认的自动安装，不得把 CLI-only 包写成包含桌面端。Windows 安装器需核对安装器与卸载器图标为 Vein 标志，并验证已有安装时只更新原安装目录且在单次安装流程内自动卸载旧版本。版本、说明与代码改动已按 [CONTRIBUTING.md](../CONTRIBUTING.md) 分别提交，工作区干净，标签指向的提交包含完整发布内容。

## 6. 相关文件

- [release/README.md](../release/README.md)：发布目录说明（与本文同步维护）
- [release/preview.json](../release/preview.json)：唯一版本源（preview）
- [release/notes/preview.md](../release/notes/preview.md)：预览版 GitHub Release 正文
- [scripts/build-release.mjs](../scripts/build-release.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs)、[scripts/package-cli.mjs](../scripts/package-cli.mjs)、[scripts/smoke-cli.mjs](../scripts/smoke-cli.mjs)、[scripts/release-meta.mjs](../scripts/release-meta.mjs)：构建、打包与校验脚本
- [crates/vein-desktop/src-tauri/tauri.conf.json](../crates/vein-desktop/src-tauri/tauri.conf.json)、[crates/vein-desktop/src-tauri/nsis/installer.nsi](../crates/vein-desktop/src-tauri/nsis/installer.nsi)：Windows 安装器图标、当前用户安装模式与自动原地更新模板
- [.github/workflows/release.yml](../.github/workflows/release.yml)、[.github/workflows/ci.yml](../.github/workflows/ci.yml)、[.github/workflows/capabilities.yml](../.github/workflows/capabilities.yml)：发布、持续集成与跨平台能力测试工作流
- [CHANGELOG.md](../CHANGELOG.md)：面向用户的变更记录
- [TESTING.md](TESTING.md)：测试范围、能力矩阵、基线记录与最终发布前长稳测试
