# 发布目录说明

[release/preview.json](preview.json) 是知脉（Vein）当前**唯一**的版本源。项目仍处于开发调试阶段，只发布 preview 渠道预览版；**不发布生产/稳定版，不存在 `production.json`**，也不允许创建正式 Release。当前预览版本以 `preview.json` 为准，历史发布与校验值以 [GitHub Releases](https://github.com/sorbte/vein/releases) 为准。

## 渠道与版本规则

| 渠道 | 版本源 | 版本格式 | 发布方式 |
|---|---|---|---|
| `preview` | `release/preview.json` | `主.次.修-preview.构建号`（构建号为正整数） | 推送匹配标签 `v<version>`，由发布工作流创建/更新 GitHub **Pre-release** |

- `preview.json` 只能包含 `channel: "preview"` 与 `version` 字段，不允许 `+build` 元数据。
- 发布 Tag 为 `v<version>`，必须与 `preview.json` 完全一致；非预览标签（例如 `v0.1.0`）会被拒绝，不会构建或发布。
- 发布命名使用英文：GitHub Release 标题为 `Vein <version> · Preview`，资产名为 `vein-<version>-...`，便携包元数据 `product: "Vein"`、`channel: "preview"`、`channelLabel: "Preview"`。
- 不能通过重命名、改参数或手动操作把预览版重新标记为正式版/Latest。
- 何时升 `x.y.z`（修订/次版本/主版本）、何时只升 `preview.N`，以及当前后续系列规划见 [docs/RELEASE.md §1.1](../docs/RELEASE.md#11-版本递增判定)。每次交付本地安装更新或公开预览前必须更新 `release/preview.json` 为新版本，禁止覆盖或复用已交付版本；纯文档/测试/CI 改动不升版本但仍须提交。

## 多端预览版流水线

[.github/workflows/release.yml](../.github/workflows/release.yml) 在匹配的 `v*` 标签推送时执行，也支持在任意分支通过 `workflow_dispatch` 手动演练。手动演练只构建并保存临时 Actions artifacts，不会创建 GitHub Release；只有标签 push 事件才会进入 `publish` 作业。

1. `prepare` 用 `node scripts/release-meta.mjs` 校验 `release/preview.json`、标签与 CI 状态，输出 tag/version/publish 元数据；只接受 preview。
2. `build` 在 Windows、Ubuntu 22.04、macOS 三个原生 runner 上构建安装器并上传 artifacts。
3. `publish` 下载全部产物，生成 `SHA256SUMS.txt`，以英文标题 `Vein <version> · Preview` 创建或更新 Pre-release 并上传。

`release-meta.mjs` 只读取 `release/preview.json`，校验版本格式与标签一致性；传入 production/stable 意图会失败。

## 本机构建

`scripts/build-release.mjs` 负责本机构建与统一命名，产物输出到 `target/release-artifacts/`（已被 Git 忽略）：

```sh
node scripts/build-release.mjs
```

- 默认且只支持 preview；读取 `release/preview.json`；不修改版本文件、不提交、不推送、不发布。
- 传 `production`/`stable` 等非 preview 参数会被拒绝。
- 输出文件名：`vein-<version>-windows-x64-setup.exe`、`vein-<version>-linux-x64.deb` 或 `vein-<version>-macos-universal.dmg`；均为英文 ASCII 命名。

## Windows 便携 ZIP

`scripts/package-desktop.mjs` 只支持 Windows x64、只支持 preview：

```sh
node scripts/package-desktop.mjs
node scripts/package-desktop.mjs preview --dry-run
```

- 读取 `release/preview.json`，只校验版本/可选 dry-run，不写版本文件。
- 输出 `target/package/preview/vein-desktop-<version>-windows-x64.zip` 与同目录暂存文件；包内有 `README.txt`、机器可读 `release.json`（英文标签）、`SHA256SUMS.txt`、品牌资源和可执行文件。
- `production`/`stable` 参数会被明确拒绝。
- 不生成安装器，也不签名或公证；打包脚本本身不执行更新，便携包内的应用仍可通过官方 GitHub Releases 检查并下载更新安装包。

## 签名与预览边界

- 所有预览产物都**未进行代码签名或公证**；Windows SmartScreen 与 macOS Gatekeeper 可能提示风险。应用内更新从官方 GitHub Releases 下载并通过 `SHA256SUMS.txt` 校验 SHA-256，但安装始终由用户确认，不静默安装或重启。
- 这是开发调试阶段的预览版，不代表生产发布；功能、数据格式、性能与接口都可能变化。
- 发布说明必须保留未签名/未公证、无静默自动安装/重启、真实库未验收、三端原生体验差异等限制，不得改称正式版或生产版。
- 发布前必须通过 `.github/workflows/ci.yml` 的三平台 Rust 检查、前端检查与三平台浏览器回归，并由标签流水线完成三端原生构建。
- 下载与校验只使用 [GitHub Releases](https://github.com/sorbte/vein/releases) 的 Pre-release 资产与 `SHA256SUMS.txt`。
