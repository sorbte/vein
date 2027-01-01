# 发布目录说明

[release/preview.json](preview.json) 是知脉（Vein）当前**唯一**的版本源。项目处于开发调试阶段，只发布 preview 渠道预览版；**不发布生产/稳定版，不存在 `production.json`**，也不允许创建正式 Release。当前预览版本以 `preview.json` 为准，发布状态、历史发布与校验值以 [GitHub Releases](https://github.com/sorbte/vein/releases) 为准。

版本递增判定、交付前判定与提交纪律统一见 [CONTRIBUTING.md §版本递增与交付](../CONTRIBUTING.md#版本递增与交付)；渠道、流水线与发布前检查见 [docs/RELEASE.md](../docs/RELEASE.md)。本目录只保留版本源、发布说明与构建入口。

## 渠道与版本规则

| 渠道 | 版本源 | 版本格式 | 发布方式 |
|---|---|---|---|
| `preview` | `release/preview.json` | `主.次.修-preview.构建号`（构建号为正整数） | 推送匹配标签 `v<version>`，由发布工作流创建/更新 GitHub **Pre-release** |

- `preview.json` 只能包含 `channel: "preview"` 与 `version` 字段，不允许 `+build` 元数据。
- 发布 Tag 为 `v<version>`，必须与 `preview.json` 完全一致；非预览标签（例如 `v0.1.0`）会被拒绝，不会构建或发布。
- 发布命名使用英文：GitHub Release 标题为 `Vein <version> · Preview`，桌面资产名为 `vein-<version>-...`，CLI 资产名为 `vein-cli-<version>-...`；便携包元数据 `product: "Vein"`、`channel: "preview"`、`channelLabel: "Preview"`。
- 不能通过重命名、改参数或手动操作把预览版重新标记为正式版/Latest；版本递增不代表发布授权。
- 每次交付本地安装更新或公开预览前必须更新 `release/preview.json` 为新版本，禁止覆盖或复用已交付版本；纯文档/测试/CI 改动不升版本但仍须提交。

## 多端预览版流水线与 CLI-only 包

[.github/workflows/release.yml](../.github/workflows/release.yml) 在匹配的 `v*` 标签推送时执行，也支持在任意分支通过 `workflow_dispatch` 手动演练。手动演练只构建并保存临时 Actions artifacts，不会创建 GitHub Release；只有标签 push 事件才会进入 `publish` 作业。

1. `prepare` 用 `node scripts/release-meta.mjs` 校验 `release/preview.json`、标签与 CI 状态，输出 tag/version/publish 元数据；只接受 preview。
2. `build`（桌面）在 Windows、Ubuntu 22.04、macOS 三个原生 runner 上构建安装器并上传 artifacts。
3. `cli-build`（独立轻量 CLI）在 Windows、Ubuntu 22.04、macOS 原生 runner 上构建 `vein-cli` 包并上传 artifacts；它不依赖桌面 `build`，不包含任何桌面二进制或运行库。
4. `publish` 下载全部桌面与 CLI 产物，生成 `SHA256SUMS.txt`，以英文标题 `Vein <version> · Preview` 创建或更新 Pre-release 并上传全部资产。

`release-meta.mjs` 只读取 `release/preview.json`，校验版本格式与标签一致性；传入 production/stable 意图会失败。

## 本机构建

### 桌面安装器

`scripts/build-release.mjs` 负责本机构建与统一命名，产物输出到 `target/release-artifacts/`（已被 Git 忽略）：

```sh
node scripts/build-release.mjs
```

- 默认且只支持 preview；读取 `release/preview.json`；不修改版本文件、不提交、不推送、不发布。
- 传 `production`/`stable` 等非 preview 参数会被拒绝。
- 输出文件名：`vein-<version>-windows-x64-setup.exe`、`vein-<version>-linux-x64.deb` 或 `vein-<version>-macos-universal.dmg`；均为英文 ASCII 命名。

### 独立轻量 CLI 包

`scripts/package-cli.mjs` 只构建当前主机的 CLI 包，不依赖 Tauri/桌面端：

```sh
node scripts/package-cli.mjs
node scripts/package-cli.mjs preview --dry-run
node scripts/package-cli.mjs preview --output-dir target/release-artifacts --checksums
node scripts/smoke-cli.mjs
```

- 读取 `release/preview.json`（不修改版本文件），构建 `vein-cli` release 二进制并注入 preview 版本，使 `vein --version` 与包版本一致。
- 默认产物在 `target/package/cli/preview/`：Windows 为 `vein-cli-<version>-windows-x64.zip`，Linux 为 `vein-cli-<version>-linux-x64.tar.gz`，macOS 为 `vein-cli-<version>-macos-universal.tar.gz`（Intel + Apple Silicon 通用二进制）；`--output-dir` 复制归档到发布输出目录，`--checksums` 额外生成 `.sha256`。
- 包内只有 `vein`/`vein.exe`、两份许可证、生成的 CLI `README.txt`、`release.json` 与包内 `SHA256SUMS.txt`，不含任何桌面文件或运行库。`scripts/smoke-cli.mjs` 解包到临时目录并检查包内文件、版本、帮助、初始化、列表、文件夹、doctor、config、setup `--print` 等冒烟路径。
- 只接受 preview；`production`/`stable` 被拒绝；不签名、不公证、不自动安装、不发布。

## Windows 桌面便携 ZIP

`scripts/package-desktop.mjs` 只支持 Windows x64、只支持 preview：

```sh
node scripts/package-desktop.mjs
node scripts/package-desktop.mjs preview --dry-run
```

- 读取 `release/preview.json`，只校验版本/可选 dry-run，不写版本文件。
- 输出 `target/package/preview/vein-desktop-<version>-windows-x64.zip` 与同目录暂存文件；包内有 `README.txt`、机器可读 `release.json`（英文标签）、`SHA256SUMS.txt`、品牌资源和可执行文件；不含 CLI。
- `production`/`stable` 参数会被明确拒绝。
- 不生成安装器，也不签名或公证；打包脚本本身不执行更新，便携包内的应用仍可通过官方 GitHub Releases 检查并下载更新安装包。

## 签名与预览边界

- 所有预览产物都**未进行代码签名或公证**；Windows SmartScreen 与 macOS Gatekeeper 可能提示风险。应用内更新从官方 GitHub Releases 下载桌面安装包并通过 `SHA256SUMS.txt` 校验 SHA-256，安装始终由用户点击“重启并安装”确认；Windows 确认后由安装器自动完成原位置卸载、安装并重新打开知脉，不会在用户未确认时安装或重启。
- 这是开发调试阶段的预览版，不代表生产发布；功能、数据格式、性能与接口都可能变化，兼容规则见 [docs/COMPATIBILITY.md](../docs/COMPATIBILITY.md)。
- 发布说明必须保留未签名/未公证、安装需用户确认、真实库未验收、三端原生体验差异等限制，不得改称正式版或生产版；同时说明独立 CLI 包不含桌面端。
- 发布前必须通过 [.github/workflows/ci.yml](../.github/workflows/ci.yml) 的三平台 Rust/前端检查、MSRV 检查、CLI 轻量包构建冒烟，以及 [.github/workflows/capabilities.yml](../.github/workflows/capabilities.yml) 的跨平台能力/安全测试；最终发布候选还须按 [docs/TESTING.md](../docs/TESTING.md) 完成 8 小时 HTTP 长稳测试，出现持续内存增长先停止修复再从头重跑。完整清单见 [docs/RELEASE.md](../docs/RELEASE.md)。
- 下载与校验只使用 [GitHub Releases](https://github.com/sorbte/vein/releases) 的 Pre-release 资产与 `SHA256SUMS.txt`。CLI-only 包不参与桌面应用内更新选择。
