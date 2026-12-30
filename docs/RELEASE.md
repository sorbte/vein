# 发布与版本

本文说明知脉（Vein）的发布渠道、版本来源、构建脚本与 GitHub Actions 流水线。项目**当前仍在开发调试阶段，只发布 preview 渠道的预览版**（当前版本见 [release/preview.json](../release/preview.json)）；不提供生产/稳定版，也不允许创建正式 Release。发布状态、实际资产与校验值最终以 [GitHub Releases](https://github.com/sorbte/vein/releases) 和 Actions 运行结果为准；仓库内的脚本与工作流只描述发布方式，不表示某次构建已经成功或某个资产已经上传。

发布与资产命名使用英文：Tag 为 `v<version>`，GitHub Release 标题为 `Vein <version> · Preview`，资产文件名为 `vein-<version>-...`。GitHub Release 始终标记为 **Pre-release**。

## 1. 渠道与版本源

| 渠道 | 唯一版本源 | 当前版本 | 版本格式 | 使用场景 |
|---|---|---|---|---|
| 预览版 `preview` | [release/preview.json](../release/preview.json) | `0.2.0-preview.12`（以文件为准） | `主.次.修-preview.构建号`，构建号为非零正整数 | 开发调试、公开预览、候选构建 |

规则（由 [scripts/release-meta.mjs](../scripts/release-meta.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs) 和 [scripts/build-release.mjs](../scripts/build-release.mjs) 校验）：

- 只有 `release/preview.json` 一个版本源，只包含 `channel: "preview"` 与 `version` 字段；不允许 `+build` 元数据，不允许生产/稳定版本号。
- 标签必须为 `v<version>` 且与 `release/preview.json` 完全一致；不匹配的标签会使校验失败，不会开始构建或发布。
- 发布工作流只接受 preview 标签与 `workflow_dispatch`；`workflow_dispatch` 只构建并保存临时 artifacts，不创建 Release。`prepare` 显式拒绝 production/stable 意图。
- 当前不发布生产版、稳定版或任何正式版本；未来是否恢复另行评审并修改本文件与脚本，不能通过临时传参绕过。
- 每次向用户交付本地安装更新前也必须按 [§1.1](#11-版本递增判定) 更新 `release/preview.json` 的版本，用新版本构建并安装；禁止同一版本重复覆盖或复用。版本递增不等于发布授权：仍不得自动打 tag 或发布 Release；提交则按 [DEVELOPMENT.md](DEVELOPMENT.md) 的提交纪律完成。

### 1.1 版本递增判定

版本号 `x.y.z-preview.N` 由目标版本 `x.y.z`（主版本.次版本.修订号）与预览构建号 `N` 组成。`N` 是面向该目标版本的第 N 次预览构建，不是功能级别。每次交付（本地安装更新或公开预览）都必须使用一个此前从未交付过的版本号，禁止同版本覆盖或复用。

- `x`、`y` 或 `z` 任一变化时，`preview.N` 从 `1` 重新开始；同一目标版本下每次交付只递增 `N`。
- 一条 `x.y.z` 预览线在**首次公开发布**后关闭。关闭后，纯修复与不新增能力的改进进入下一修订号（`z+1`），新增用户可见能力进入更高的次版本号（`y+1`）；不得继续把新内容追加到已公开的同一 `x.y.z` 构建号上。目标线公开前只在本机/内部安装迭代时，可按既定范围只递增 `N`，但每次安装仍必须用新 `N`。
- 迭代中出现计划外的新用户可见能力时，不藏在 `preview.N` 里，而应开启 `y+1` 的新目标系列。
- 只修改文档、测试、CI，或只在本地试验而没有交付新的安装/公开构建，不升版本；这些改动仍必须提交。
- 新目标或新交付的版本变更、相关说明与代码改动均须按提交纪律提交并经相关验证后再交付；标签构建还须满足 §2 的 `prepare` 检查。不得重命名或复用已交付版本。当前仍只允许 preview，仍不创建正式版或 Latest。

| 改动 / 交付性质 | 版本动作 | 示例 |
|---|---|---|
| 仅 docs、测试、CI 或本地试验，没有新安装交付/公开发布 | 不升版本（仍提交） | 只更新规则文档，保持 `0.1.0-preview.12` |
| 当前目标线尚未公开，按既定范围迭代：功能收尾、缺陷修复、界面/文案/兼容修正、测试/CI、性能或内部重构 | 只升 `N` | `0.2.0-preview.1` → `0.2.0-preview.2` |
| 已公开目标线关闭后的维护：只修 bug、安全、兼容、性能、测试，或做界面/文案/视觉微调，不新增用户可见能力 | `z+1`，`N=1` | 公开 `0.1.0-preview.12` 后的修复从 `0.1.1-preview.1` 起 |
| 新增用户可见能力、公共 MCP 工具/CLI 命令/配置项或数据能力，开启新的功能系列 | `y+1`，`N=1` | `0.1.1-preview.1` → `0.2.0-preview.1` |
| 破坏已公开稳定契约（数据格式、公共接口或工具语义） | `1.0.0` 后升 `x+1`；`0.x` 阶段升 `y+1` 并写迁移/兼容说明；`N=1` | `1.0.0` → `2.0.0-preview.1`；`0.2.0` → `0.3.0-preview.1` |

**当前后续规划（自 `0.1.0-preview.12` 公开后生效）：**

- `0.1.0-preview.12` 是最新公开发布的预览版，`0.1.0` 预览线已关闭。历史版本与标签不重编号；不再使用 `0.1.0-preview.13` 或新的 `0.1.0-preview.*`。
- 新增用户可见能力、公共接口/配置或数据能力（即使同时包含缺陷修复）已按规则开启 **`0.2.0`** 预览系列：当前唯一版本源为 `0.2.0-preview.12`（在 `.2` 设计稿 UI 对齐、`.3` 插入链接结果不预选、`.4` 链接/加密字段最终交互、`.5` 视觉与交互同步、`.6` 设置反馈清理基础上，完成 `.7` 的旧巡检通知兼容修复：加载时清理缺少逐次 `run` 快照的旧通知并写回状态，前端不再把旧通知绑定到最新巡检记录，保留新通知自己的快照与错误内联/Toast 语义，并在 `.8` 修正超宽编辑器布局：左右同时预留等宽内槽、正文保持居中对称，拖动柄作为左侧留白内的浮层不参与占位且不被裁切，标宽不变），并在 `.9` 完成已确认设计的弹窗与通知清理：关于知脉与巡检详情统一为通知同款 16px 标题和右上角关闭按钮，关于重构为无 logo 的居中字标/简介/版本与 GitHub 信息卡；通知中心移除三点菜单，改为无图标的「全部删除」「全部已读」，全部删除持久化清除已读和未读通知而保留巡检去重与最近运行；正式设计补齐无快照旧通知的历史兜底视态），并在 `.10` 把全部弹窗的四边留白统一为 24px 安全区（修正笔记信息表单、关于知脉信息卡与所有弹窗头部/滚动区/底部操作组的局部补丁，设计 README 新增强制规范，内部间距与行为不变），并在 `.11` 修复待办、列表与正文中笔记链接文字内回车时拆分出空链接壳并被错误显示为内部 `id:<ULID>` 的问题（空链接壳直接丢弃、保留真实链接文字与目标；已保存的历史异常行不自动改写），并在 `.12` 修复链接或行内加密字段末尾、以及紧后边界使用中文输入法时拼音预编辑、提交后的中文与全角标点被吸入标签的问题（`compositionstart` 将组合目标移到字段后的临时零宽锚点，组合期间不改写 live DOM，`compositionend` 清理锚点并记录一次编辑；标签中间组合仍编辑标签，英文与普通输入不变，锚点不写入内容），作为本地体验构建交付，**尚未打 tag 或公开发布**；`0.2.0` 公开前可继续使用 `.12`、`.13` 等构建号，公开后关闭该目标线，后续按上表判定。
- 若后续回到已公开基线并只做缺陷修复、安全、兼容、性能、加固或界面/文案/视觉微调（不新增能力）：下一次公开交付从 **`0.1.1-preview.1`** 起；`0.1.1-preview.1` 一旦公开发布，其后的缺陷修复改为 `0.1.2-preview.1`。
- 每次实际更新本地安装版也必须使用上述新版本构建；规则文档、测试或未交付构建的修改本身不触发版本变化。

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
6. 版本、说明与代码改动已按提交纪律分别提交，提交正文包含实际验证与发布影响，工作区干净；标签指向的提交包含完整发布内容，而不是把先前未提交工作一次性塞入。

## 6. 相关文件

- [release/README.md](../release/README.md)：发布流程说明（与本文同步维护）
- [release/preview.json](../release/preview.json)：唯一版本源（preview）
- [release/notes/preview.md](../release/notes/preview.md)：预览版 GitHub Release 正文
- [scripts/build-release.mjs](../scripts/build-release.mjs)、[scripts/package-desktop.mjs](../scripts/package-desktop.mjs)、[scripts/release-meta.mjs](../scripts/release-meta.mjs)：构建与校验脚本
- [.github/workflows/release.yml](../.github/workflows/release.yml)、[.github/workflows/ci.yml](../.github/workflows/ci.yml)：发布与持续集成工作流
- [CHANGELOG.md](../CHANGELOG.md)：面向用户的公开变更说明
