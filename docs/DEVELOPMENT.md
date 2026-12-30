# 开发指南

本文说明如何从源码开发、构建与测试知脉（Vein）。用户安装与界面使用见 [USER_GUIDE.md](USER_GUIDE.md)，发布与版本规则见 [RELEASE.md](RELEASE.md)，组件与数据模型见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 前置条件

### Rust

- Rust `1.100.1` 或更新的稳定版本（见根目录 [Cargo.toml](../Cargo.toml) 的 `rust-version`）；workspace 使用 edition 2024。`1.100.1` 是实测构建边界，CI 会用它执行完整检查，其他平台同时验证当前稳定版。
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

首次启动会显示固定 680 × 520 的「选择笔记库位置」小窗口，默认候选是系统“文档”目录下的 `Vein`，只有确认后才创建/打开；选择会保存到本机配置目录。开发时推荐在启动前设置 `VEIN_VAULT`（或 `--vault`）直接打开隔离的测试库，绕过已保存位置，避免改动个人笔记：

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
```

`pnpm build` 会先执行 `tsc --noEmit`，再执行 Vite 生产构建。

### 前端纯逻辑测试

十五个 `.test.ts` 文件可以直接由 Node.js 24 的测试运行器执行（无需先启动 Vite）；当前共 110 个用例全部通过（其中 `src/lib` 12 个文件 69 个，专题覆盖新增的运行时工具栏 metrics 与旧 28px 低估回归）：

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
node --test src/lib/secretPrune.test.ts
```

前端 CI 任务会依次执行以上十五条命令（Node.js 24）。

Rust 侧 `cargo test -p vein-runtime -- --test-threads=1` 当前共 108 个用例；`.9` 实测 **108 passed / 0 failed**，包括 `patrol.rs` 的 `legacy_notifications_without_run_are_pruned_and_persisted`（旧无 `run` 通知加载时清理并原子写回，保留有效通知、去重键与最近巡检）及 `tests/patrol_flow.rs` 的 `clear_all_notifications_removes_read_and_unread_and_keeps_dedupe`（全部删除同时移除已读和未读通知并持久化，保留去重键与最近巡检，重启后旧 finding 不重复通知）。`cargo fmt --all -- --check` 通过。`.10` 仅修改样式、tokens、UI 测试断言与文档，不改 Rust 源码，因此没有重跑 Rust 测试，也不把 `.9` 结果计作 `.10` 重跑。`.11` 仅修改桌面端 TypeScript 内联清理逻辑、正式设计清理规则、UI 回归与文档，不改 Rust 源码，也未重跑 Rust。`.12` 仅修改桌面端编辑器的 IME 组合与尾部逃逸逻辑、正式设计原型、UI 回归、设计注解与项目文档，同样不改 Rust 源码，也未重跑 Rust；`.9` 的 runtime 108 与 desktop 98-1-1 结果仅是历史记录。

`cargo test -p vein-desktop -- --test-threads=1` 在 `.9` 的 Windows 本机实测为 **98 passed / 1 failed / 1 ignored**。唯一失败是既有的 `vault_location::tests::failed_copy_removes_partial_target_and_leaves_source`（`vault_location.rs:498`），失败原因为 Windows OS error 1314「客户端没有所需的特权」，属于本机环境权限限制、与本次改动无关，不计为通过；其余 Tauri 命令层、桌面后端与运行时接线测试通过。

### 前端 UI 交互测试（真实浏览器）

桌面端 UI 的关键交互由 [desktop-ui.test.mjs](../crates/vein-desktop/tests/desktop-ui.test.mjs) 使用本机无头 Chrome/Chromium 与原生 DevTools 协议验证：真实鼠标悬停、移入工具条、点击放置光标、输入文字、搜索加载与候选确认、Esc/点击关闭、移除/复制/打开及撤销/重做；同时校验编辑器/设置页按钮、输入框、分段、开关、代码块与文件夹紧凑控件的实际计算尺寸与三档 `data-size`，并打开权限多选下拉核对触发器 200px、带 hint 列表 240px、每个标签不被右侧释义截断且提示不溢出，并通过真实交互验证取消「创建」仍保留「修改」「删除」、从空集只勾选「修改」不会自动补上「创建」，以及「加密」与其余权限互不联动。测试同时覆盖加密秘密的桌面接入：七个设置分类且「加密密钥」位于「AI 与 MCP」之后、密钥卡片字段与演示模式禁用、密钥库读取失败/损坏时显示错误与重试且导入恢复保持可用（成功导入后才刷新状态）、锁图标插入 popup 的选区预填/自定义/Esc 恢复、空显示文本字段的加载/清洗/重建与可点击补回、字段前奇数反斜杠序列化防泄漏、行内字段插入/编辑/复制/保存/外层显示文本直改/移除、跨加密字段选区保护、旧 token 形似代码保持字面文本、旧围栏桌面导出占位，以及行内字段/旧围栏 HTML 导出不含密文 payload。这些 UI 用例运行在无头 Chrome 与 mock Tauri 命令上（当前 47 个用例；`.9` 的 `pnpm test:ui` 实测 **44/44 passed / 0 failed**，约 79.5 秒；`.10` 不新增用例，UI 总数与内部布局不变，在现有笔记信息、归档、通知、关于、历史巡检与 AI 访问用例中加强 24px 四边几何断言；完整真实 Chrome 回归实测 **44/44 passed / 0 failed**（约 79.1 秒），15 个前端纯逻辑 `.test.ts` 文件 **110/110 passed**；覆盖插入链接的选区/占位草稿与实时同步、已有链接内选区拒绝嵌套、再次点击工具栏取消并恢复焦点、编辑链接的实时改字与取消恢复、链接与加密字段的尾部输入边界、加密字段的红色无锁样式、光标占位与确认替换、阅读模式只读明文卡片、内部滚动关闭与指针保底重开及复制按钮，并含插入链接共享远程搜索、笔记信息下拉、stdio 配置、归档分组与删除确认、通知动作、引导页脚线与慢启动回归（慢启动用例同时断言 164–176px 形变主标志、字标与 Logo 可视顶部对齐、244px 左对齐列、双流星尾进度弧、旧的呼吸/扫光动画不再出现，以及 `prefers-reduced-motion` 切换到静态首帧和居中单尾迹），以及 About 仅事实与 GitHub 链接、操作栏在 1440/1280/1200/1101 且右栏打开时不重叠、书库 180px 窄栏四工具完整、主题点击即时且全程无 pending/busy、持久化开关与自动更新在途 spinner、权限项在途锁、密钥读取与解密 loading、写权限 200/240 宽度与省略样式，以及本轮设置文案清理回归：七个分类不再出现已删除的脚注/密钥注记/内联成功元素，MCP 成功仅 Toast 且 HTTP 令牌校验错误仍内联，巡检与索引仅 Toast 并更新卡片和 generation，诊断详情贴右可展开，AI 访问弹窗无脚注、旧通知无 `patrolRun` 且最新巡检为 0 项时只展示自身标题/摘要/时间并标明「历史通知」，以及超宽编辑器在 1440/1280/1100 下正文左右留白对称、拖动柄作为左侧留白内的浮层完整可见且不挤偏正文、切回标宽后布局不变；`.10` 的弹窗与通知中心回归验证：关于知脉去掉小字眉题后的 16px 标题、440px 重构布局、无 logo/应用图标的居中字标与版本/GitHub 信息卡，巡检详情统一头部及正文中的报告标题，通知中心只剩统一关闭按钮、三点按钮和旧菜单不存在、右侧无图标的“全部删除”/“全部已读”顺序与禁用态、标记全部已读的 mock 持久化调用与 Toast、全部删除同时移除一条已读与一条未读并显示“还没有通知”空态/无“查看全部”/按钮禁用，旧通知兜底态同步校验统一头部与自身标题、历史标记、未保存明细提示；`.10` 进一步断言笔记信息标题左/上、字段左/右、保存按钮右/下为 24px，关于知脉关闭按钮右/上及信息卡左/右/下为 24px，通知关闭按钮右/上与首条卡片左右为 24px，归档标题/关闭/底部操作与历史巡检关闭按钮为 24px，AI 访问根容器为 24px 四边，且 CSS tokens 的 `--modal-footer-inset-bottom` 与弹窗四边安全区统一为 24px；`.11` 新增一条真实 Chrome 回归，在待办中插入稳定 ID 的“未命名笔记”链接后把光标放在链接文字内末尾按 Enter，断言原待办保留完整链接和唯一稳定目标，新待办仅为空白 `<br>`、无重复锚点或裸 `id:<ULID>`，后续任务保持不变；`.11` 的 `pnpm typecheck`、`pnpm build` 均通过，`pnpm test:ui` 实测 **45/45 passed / 0 failed**（约 80.9 秒），新增用例在完整套件中通过。`.12` 新增两条真实 Chrome 回归：`Chinese IME composition at wikilink and encrypted field tails stays outside the labels` 通过 DevTools `Input.imeSetComposition` / `Input.insertText` 覆盖链接末尾、父级紧后边界、紧后文本节点 offset 0、包裹链接边界、任务与待办/列表项、加密字段标签末尾及其父级与紧后文本边界，模拟拼音预编辑、中文和全角逗号，断言标签文字与 payload 不变、组合期间光标与预编辑在标签外、零宽锚点不残留，并验证标签中间组合仍编辑标签；`delayed Chinese IME composition records one edit and undo keeps the direct input before it` 在直接输入后 80 ms 开始组合并停留 950 ms（超过 750 ms 历史分组窗口）再提交、撤销，断言撤销仅移除本次中文、不出现拼音预编辑且保留直接输入。`.12` 的 `pnpm typecheck`、`pnpm build` 均通过，`pnpm test:ui` 实测 **47/47 passed, 0 failed**（约 87.7 秒，87728.6 ms），两条新增用例在完整套件中通过；15 个前端纯逻辑 `.test.ts` 文件实测 **110/110 passed**（约 0.44 秒，436.8 ms）），其中原生保存流程通过预加载的后端 mock 验证延迟清理只在笔记持久化成功后触发；备份文件的选择与下载尚未在真实原生 WebView/DPAPI 环境手工点击验证，真实桌面壳的密钥库、主密钥轮换、备份导出/导入、加密/更新/移除与延迟清理命令由 Rust 单元与集成测试覆盖。测试直接服务构建后的 `dist/`，不启动开发服务器，也不新增 DOM 测试框架依赖：

```sh
# crates/vein-desktop（先构建，再跑 UI 测试）
pnpm build
pnpm test:ui
```

测试会从 `CHROME_PATH` 或系统常见安装路径查找 Google Chrome/Chromium；CI 的 Ubuntu runner 自带 Google Chrome。若所在环境没有浏览器，需先安装 Chrome/Chromium 或设置 `CHROME_PATH`，不存在时会明确失败而不是静默跳过。

Rust 侧的后端、命令层与运行时集成测试随各 crate 提供；为避免文件监听与锁相关用例相互干扰，CI 在所有平台以 `--test-threads=1` 串行运行 workspace 测试。

应用内更新器的单元测试全部使用本地 mock HTTP 服务器，不访问网络。若需在当前网络环境额外验证真实 GitHub 预览发布与安装包下载/校验，可设置可用的 `HTTPS_PROXY`/`HTTP_PROXY` 后运行忽略测试（会临时下载到测试临时目录，不启动安装器）：

```sh
cargo test -p vein-desktop --lib updater::tests::live_github_preview_check_and_verified_download -- --ignored --test-threads=1
```

更新状态写入用户配置目录的 `update-state.json`，已验证安装包写入同目录 `updates/`；它们与 `desktop-settings.toml`、`patrol-state.json` 一样都不在 vault 中。这些文件由应用按需创建；不要手动把未校验的文件放入 `updates/`。

### 提交纪律（完成并验证后立即提交）

不要把多个已完成但未提交的改动攒到发版时才一次性提交。每个独立、可审查的逻辑单元完成并通过相关检查后，都应立即提交；版本与发布说明、代码修复、界面调整、测试补充等分别形成可追溯提交。一个功能需要多次提交时，每次提交都应自洽，不夹带未完成或无关改动。提交是本地开发的必备步骤；`git push`、打 tag 和发布 Release 仍需当前任务明确授权。

提交前：

- 只暂存本次改动相关文件；检查 `git status --short` 与 `git diff --cached --check`。不得带入构建产物、缓存、测试临时脚本/截图、密钥或令牌、真实笔记、个人配置、本机路径或其他无关改动。
- 行为变更配测试，修 bug 先复现并补回归；真实运行与改动直接相关的测试。未运行的测试/平台要如实说明，不能写成通过或省略验证范围。
- 行为、接口、CLI/配置、MCP 工具、权限或流程变化时，同步更新对应文档、示例、CHANGELOG 与测试。纯文档改动也要核对链接、命令与实际行为，并做 diff 检查；没有运行应用测试时写明 docs-only，而不是编造结果。

**提交信息必须有标题和非空正文。** 标题简洁说明结果；正文按下面模板写明背景、改动、影响与实际验证。禁止只写 `update`、`fix`、`优化` 或只有“Prepare … preview”的标题且没有正文；发版提交也要写清本次版本、范围、升级/兼容影响与实际运行的检查，后续 CI 与发布结果记录在发布说明或后续提交中。

```text
<类型>: <简短结果标题，例如 fix / feat / docs / test / release>

Why:
- 为什么需要这次修改（背景、问题或需求）

What:
- 具体改了什么（关键文件、行为或文档）

Impact:
- 兼容性、迁移、发布影响与风险；无则写 none

Validation:
- `实际执行的命令` → 观察到的结果
- 未运行的检查及原因（例如 Docs-only; runtime tests not run）
```

提交后保持工作区干净；不要用 amend、rebase、force push 或重打标签改写已推送历史。若历史提交缺少说明，用后续提交或发布说明补充。交付本地安装更新时，还要按 [RELEASE.md §1.1](RELEASE.md#11-版本递增判定) 更新版本、构建并安装，核对 `FileVersion` / `ProductVersion` 或哈希，并在最终说明中报告旧→新版本。

### 交付前自查

- 需求已满足且没有擅自扩大范围；diff 聚焦，未破坏无关功能或覆盖他人改动。
- 相关测试与检查已真实运行，失败项已处理或如实说明；没有编造场景、数据或验证结果。
- 文档与行为一致，过期/矛盾内容已清理；审查了代码与文档（可由独立 agent 复核），阻断问题已修复，其余风险已列明。
- 暂存内容与最终 commit 正文已检查，不含本地/个人信息、密钥或临时垃圾；交付说明包含实际改动、验证命令/结果、旧→新版本（若交付安装）与剩余风险。

## 4. 构建与打包

### 开发版桌面可执行文件

在 `crates/vein-desktop` 下（需先构建前端供 Tauri 嵌入；独立构建使用官方 Tauri CLI，直接 `cargo build` 仍会连接开发服务器）：

```sh
pnpm tauri build --no-bundle
```

输出位于仓库的 `target/release/`（Windows 为 `vein-desktop.exe`，需与同目录的 `WebView2Loader.dll` 一起使用）。普通构建使用 Cargo 包版本 `0.1.0`，运行时的 `channel` 为 `development`；它不是预览发行版。更新器按语义版本比较，因此开发构建 `0.1.0` 不会把较旧的 `0.1.0-preview.N` 当作可用更新而降级；要本地体验真实预览更新，可用 `VEIN_APP_VERSION=0.1.0-preview.7 VEIN_RELEASE_CHANNEL=preview` 注入旧版本后通过官方 CLI 构建。正式预览资产由发布流水线注入当前 `VEIN_APP_VERSION` 与 `VEIN_RELEASE_CHANNEL=preview`。

### Windows x64 预览便携包

渠道打包脚本会在仓库根目录或前端目录执行，并读取 `release/preview.json` 中的版本：

```sh
# 仓库根目录
node scripts/package-desktop.mjs preview
```

```sh
# crates/vein-desktop
pnpm package:preview
```

脚本**只支持 Windows x64、只支持 preview 渠道**，生成未签名、无安装器的便携 ZIP，位于 `target/package/preview/`，不会提交或推送 Git。`production`/`stable` 参数会被拒绝（开发调试阶段不发布正式版本）；`--dry-run` 只校验版本与输出路径，不构建也不写文件。版本规则、产物结构及限制见 [RELEASE.md](RELEASE.md) 与 [release/README.md](../release/README.md)。

### 原生预览安装包

在对应平台安装好 Rust、Node.js、pnpm 与 Tauri 打包依赖后，可在仓库根目录执行：

```sh
node scripts/build-release.mjs
```

它只构建**当前主机**的 preview 预览产物，支持 Windows x64、Linux x64 与 macOS 通用镜像，输出到 `target/release-artifacts/`，不会修改版本文件，也不会发布。三平台的完整预发布由 `.github/workflows/release.yml` 完成，具体见 [RELEASE.md](RELEASE.md)。

## 5. 持续集成

[.github/workflows/ci.yml](../.github/workflows/ci.yml) 在推送到 `main`、Pull Request 与手动触发时运行：

- **Rust**（Ubuntu、Windows、macOS）：先构建将被 Tauri 编译期嵌入的前端 `dist`（`pnpm install --frozen-lockfile && pnpm build`），再运行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo test --workspace --all-targets -- --test-threads=1`。干净检出中 `crates/vein-desktop/dist` 不存在，因此这一步不能省略。
- **Frontend**（Ubuntu）：使用 Node.js 24 与 pnpm 11.21.0，运行 `pnpm typecheck`、十五条 `node --test` 纯逻辑测试与 `pnpm build`，随后在 Ubuntu 自带 Chrome 上运行 `pnpm test:ui` 的真实浏览器交互回归（覆盖链接编辑、加密字段、空标签、跨字段选区保护、旧围栏导出占位、延迟清理、密钥卡片、损坏密钥库导入恢复与四项权限）。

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
| [scripts/](../scripts/) | 发布元数据校验、原生安装包构建与 Windows 便携包打包 |
| [release/](../release/) | 渠道版本源与发布流程说明 |
| [docs/](../docs/) | 当前用户与开发文档 |

根目录没有前端工程清单；Cargo workspace 的成员与共享版本、Rust 版本、许可证在 [Cargo.toml](../Cargo.toml) 中集中声明。

## 7. 排障提示

- 在仓库根目录运行 `pnpm` 会找不到前端脚本：请先 `cd crates/vein-desktop`。
- 桌面端按应用标识符使用单实例锁（Windows/macOS 可用；Linux 依赖会话 D-Bus，总线不可用时会退化为允许多实例）。重复启动会短暂创建第二个进程来转发激活，随后立即退出，不会打开第二个窗口或留下第二个常驻实例；已有实例（包括最小化或隐藏到托盘的实例）会被唤回。调试时若已有实例在运行，需先退出已有实例才能重新启动；前端演示模式（`pnpm dev`）不受该限制。
- 原生窗口打开失败或缺少系统库时，先核对 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/) 与上面的 Linux 包列表。
- 索引缓存损坏不会修改 Markdown：在设置中“重建索引”，或运行 `vein --vault "<ABSOLUTE_VAULT_PATH>" reindex`。不要为重建索引而删除 vault 中的笔记。
- 外部编辑器与桌面端同时修改同一篇笔记时，桌面端可能提示保存冲突；请先在“从磁盘重新加载”和“还原到上次保存”之间做出选择并合并内容，不要强行覆盖。
