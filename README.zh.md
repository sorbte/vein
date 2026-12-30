<p align="center">
  <img src="crates/vein-desktop/public/brand/vein-logo-color.svg" width="88" alt="知脉 Vein 标志">
</p>

# 知脉（Vein）

[中文](README.zh.md) | [English](README.md)

[![CI](https://github.com/sorbte/vein/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sorbte/vein/actions/workflows/ci.yml)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#许可证)

**本地优先的 Markdown 个人知识库，为人的阅读与 AI 协作而设计。**

知脉把笔记保存在本机的普通 Markdown 文件里：YAML frontmatter 记录标题、标签、核实、时效与信任信息，正文可用任何文本编辑器打开。桌面端提供块编辑与阅读、书库与标签页、大纲、反向链接和三维图谱；`vein` CLI 与 MCP 服务让 AI 客户端按需检索、写入、核实和评审同一份知识。全文索引是可丢弃、可重建的缓存，不会成为第二份知识库。

## 当前状态

- 当前公开预览版为 **`0.1.0-preview.12`**；当前本地体验构建为 **`0.2.0-preview.12`**（尚未公开发布到 GitHub Releases）。项目仍在开发调试阶段，**只发布 preview 渠道预览版，不提供生产版/正式版**；预览版的功能、数据格式和接口仍可能调整，升级前请备份 vault。
- **本地体验预览构建。** 当前源码树在 `0.2.0-preview.1` 加密秘密桌面改动、`0.2.0-preview.2` 界面对齐、`0.2.0-preview.3` 插入链接候选默认选择修复与 `0.2.0-preview.4` 的链接/加密字段交互同步基础上，加入 `0.2.0-preview.5` 的视觉与交互同步：彩色新品牌标识与白底圆角应用图标、设置弹窗与编辑器间距、启动页专用的标志呼吸与扫光动画、去掉 logo 的「关于知脉」、按真实宽度测量的编辑器操作栏与窄书库标题让位；主题切换立即生效，不再有人为延迟的 loading；只为真实异步的开关、写权限复选项、密钥读取与加密内容解密显示控件内加载；写权限下拉触发框统一为 200px、超出摘要以省略号收尾，带提示的展开列表独立使用至少 240px。`0.2.0-preview.6` 进一步统一设置反馈：成功结果只通过顶部 Toast 显示，校验与应用失败仍就地说明；删除 AI 与 MCP、巡检、密钥、图谱、外观、更新等页面的常驻摘要与重复小字，以及 AI 访问弹窗脚注；诊断详情仍按需展开，写权限宽度、异步控件 loading 与链接/加密保护行为保持不变。`0.2.0-preview.7` 修复旧版巡检通知缺少逐次快照时与最新巡检记录错配的问题：加载状态时清理这些旧通知，前端也不再借用最新巡检的时间、计数、摘要或发现列表。`0.2.0-preview.8` 修正超宽编辑器的布局：正文保持居中，左右留白相等；块拖动柄作为左侧留白内的浮动控件，不再贴住纸面左缘或在较窄窗口中被裁切，也不参与正文占位；标宽模式保持原有阅读宽度。`0.2.0-preview.9` 统一关于知脉与巡检详情的弹窗头部并与通知共用标题及右上角关闭按钮；关于知脉改为无 logo 的居中字标、简介与双栏版本/GitHub 信息卡；通知中心去掉三点菜单，改为无图标的「全部删除」与「全部已读」，全部删除会同时清除已读和未读通知并立即持久化，保留巡检去重与最近巡检记录，清空后显示“还没有通知”空态；本轮同时在正式设计稿中补齐历史通知兜底态。`0.2.0-preview.10` 统一全部弹窗、设置内二级弹窗与确认框的四边 24px 安全区：修正「笔记信息」表单顶部与底部留白、对齐「关于知脉」信息卡左右与底部 24px，清除旧的 16/18/20/22px 头部、滚动区与底部操作区补丁；内部间距、文案、配色、控件、交互与数据不变。设计目录 README 已将弹窗四边留白列为强制规范。`0.2.0-preview.11` 修复在待办、列表或正文的笔记链接文字内直接回车时，新项出现蓝色裸 `id:` 或重复空链接的问题：拆分产生的空链接节点被丢弃，不再把内部 `data-link` 当作可见文字；原项保留完整“未命名笔记”链接，新项空白，真实有文字的链接与普通文本不变；已保存的历史异常行不自动改写。`0.2.0-preview.11` 交付时版本源曾为 `0.2.0-preview.11`，用于当时的本地体验安装；当时尚未打 tag、推送或公开发布到 GitHub Releases。`0.2.0-preview.12` 修复在笔记链接或行内加密字段末尾、以及紧后边界使用中文输入法时，拼音预编辑与提交后的中文、全角标点被吸入标签文字的问题：新文字落在标签外的普通文本中，标签文字与加密 payload 不变；在标签中间组合仍编辑标签本身，英文与普通输入不变。临时零宽光标锚点只在组合期间用于定位，组合结束立即清除且不写入保存内容。唯一版本源 `release/preview.json` 已升为 `0.2.0-preview.12`；该构建尚未打 tag、推送或公开发布到 GitHub Releases，最新公开预览版仍为 `0.1.0-preview.12`，其产物不包含这些改动。当前工作树还包含已确认的启动页重构源码（`logo-loading.svg` 液滴形变动画、164–176px 主标志、与 V 形顶部齐平的字标、弧形流星尾进度与“减少动态效果”降级）；该改动尚未打包进已交付的 `0.2.0-preview.12` 本地安装，因此版本源保持不变，待下一次预览构建再按规则递增。
- 预览产物**未进行代码签名或公证**。Windows SmartScreen 或 macOS Gatekeeper 可能拦截首次启动；macOS 上可在“系统设置 → 隐私与安全性”中允许打开，具体提示随系统版本而异，不保证所有环境都能放行。应用可手动或自动（默认关闭）检查官方 GitHub Releases，在后台下载对应平台安装包并按 `SHA256SUMS.txt` 校验 SHA-256；安装或重启始终需要你确认，不会静默执行。
- 当前版本不包含遥测或云同步，应用不会主动上传笔记。

### 下载

请从 [GitHub Releases](https://github.com/sorbte/vein/releases) 获取预览版（GitHub Pre-release，英文标题 `Vein <version> · Preview`）。`0.1.0-preview.12` 的预期构建产物名称如下，**实际可用资产以 Releases 页面为准**；发布页同时提供 `SHA256SUMS.txt`，下载后请核对。

| 平台 | 预期文件 | 说明 |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.12-windows-x64-setup.exe` | NSIS 安装器；运行需要 WebView2 Runtime（Windows 11 通常已内置） |
| Linux x64 | `vein-0.1.0-preview.12-linux-x64.deb` | Debian/Ubuntu 系安装包；需要系统提供 WebKitGTK 运行环境 |
| macOS（Intel 与 Apple Silicon） | `vein-0.1.0-preview.12-macos-universal.dmg` | 通用应用镜像；未签名、未公证 |

这是开发调试阶段的预览版，不是生产/正式版本：请先备份已有知识库，不要把它当作唯一副本。未签名应用的启动提示不代表文件已被验证，请只使用官方发布页的产物并核对校验值。

## 功能概览

### 编写与组织

- 以 Markdown + YAML frontmatter 为唯一真源；未知 frontmatter 字段、原有换行风格和正文在读取时保留，索引缓存可以整体删除并重建。
- 加密秘密内容：编辑器行内字段写作 `[显示文本](vein-secret:<payload>)`，外层显示文本是可直接编辑的普通文字，密文 payload 只在链接目标中。显示文本须为单行，可为空（空标签仍保留可点击的占位字段与密文 payload；行内字段本身不显示锁标记），最多 160 个 Unicode 字符，不允许 CR/LF、其他控制字符或 U+2028/U+2029。工具栏锁图标仅在正文中有光标或选区时可用；只有光标时点击会立即在光标处创建真实的「加密文本」占位，弹窗的显示文本实时改写该占位；选中文字时预填显示文本并在确认后替换选区，确认前不额外插入占位。插入 popup 锚定在选区或光标下方；点击「取消」或按 Esc 会移除占位并恢复光标；点击弹窗外也会移除占位，但不抢回焦点。行内字段用红色文字、无锁标和无下划线显示（悬停浅红反馈）；在字段显示文字末尾或字段紧后输入普通文字会留在字段外。使用中文输入法时，拼音预编辑与提交后的中文、全角标点同样落在字段末尾或紧后边界的字段外，不并入标签，加密 payload 不变；在标签中间组合仍编辑标签。编辑态悬停只显示编辑/移除两个纯图标，编辑 popup 显示并复制实际内容、保存后外层文本不变；阅读模式悬停则显示 260px 只读明文卡片（浅灰圆角内容区、右上角复制图标、复制成功后显示勾选与“已复制”），鼠标移入保持、移出收起，切回编辑模式立即收起；移除会立即把字段恢复为普通显示文本并把该 secret id 记为清理候选；只有在当前笔记成功保存且没有其它未保存笔记时，App 才调用 `secret_prune` 扫描全库已落盘笔记（行内字段与旧围栏），仅删除不再被引用的密钥库条目。保存失败/冲突或未保存退出时保留条目；读取笔记或密钥库失败/损坏时整体清理失败但不删除、不影响已成功的保存，并保留待清理 id 以便后续保存再试；一次 `secret_prune` 成功返回后，本次请求的全部 id 从内存清理队列退休（仍被其他笔记引用的条目保留在密钥库，之后再次从编辑器移除该 id 时会重新入队）；核心清理在同一个 vault 锁内完成全库扫描与一次批量删除/原子写回；清理队列仅存于当前会话内存，退出或未完成清理可能留下未引用条目，但不会误删仍被引用的密钥。条目已不存在或密钥库不存在也按清理成功返回且不会创建密钥库。撤销/重做历史中对该 id 的引用会被降级，移除不可撤销。旧 `vein-secret` 围栏块继续兼容读取，并在索引、搜索片段与 runtime HTML 导出中遮罩；桌面编辑器内仍按普通代码块显示，但桌面“导出为独立 HTML”会用不含密文与围栏文本的占位提示替换它。搜索索引、搜索片段与独立 HTML 导出都不含行内字段的密文 payload，只保留显示文本，也不含旧围栏密文；桌面 HTML 导出还会对文档标题、标题块、表格单元格、普通代码块与行内代码中的同形 token 或裸 payload 做统一遮罩或占位。行内代码里的同形文本只是示例/字面文本，不作为字段，不参与更新或引用判断（Markdown 后端与桌面编辑器一致忽略单/多反引号与跨行 code span，未闭合按字面）；不要把实际加密字段放进行内代码。
- 设置新增「加密密钥」分类（位于「AI 与 MCP」之后，锁图标，共七类设置）：打开时自动确保当前 vault 的密钥库初始化，并显示真实主密钥卡片（自动生成、`MK-…` 指纹、保护方式、创建/轮换时间、真实秘密数量、已启用）。可确认更换主密钥（只重新包裹现有数据密钥，不改写笔记），也可导出/导入由恢复口令加密的 `.veinkey` 恢复备份。界面不输入自定义密钥、不展示真实密钥、不提供复制密钥按钮。密钥库状态读取失败或密钥库损坏时，页面仍显示错误、重试与不可用卡片，导入恢复保持可用（更换主密钥与导出恢复备份禁用，直到重新读取成功）；只有导入恢复成功后才会刷新状态。
- Tauri 2 + React 19 + TypeScript 桌面端：结构化块编辑与阅读模式，支持标题、列表、待办、引用、提示块、代码块、表格与分割线；支持工具栏、斜杠命令和 `[[` 链接补全。
- 多标签页「笔记库」：可按文件夹分组，支持新建文件夹、拖拽笔记换分组与撤销、空自定义文件夹持久化；归档管理、笔记信息（类型、状态、标签、复核日期、失效日期、适用范围、来源与替代笔记）、重命名/移动、信任状态与 Markdown 复制、单篇 HTML 导出。每个标签页记住自己的编辑/阅读模式、侧栏状态与正文滚动位置。
- 双主题（纸白 / 墨台）与全局/单篇阅读样式（页宽、字号、段间距、中英文间距）；左侧书库和右侧脉络/附加功能栏可调整宽度或隐藏；滚动区域使用悬浮滚动条，不占用内容宽度。

### 连接与检索

- 双向链接、块引用、嵌入与未解析引用；大纲、由当前笔记正文实时派生的反向链接面板和三维自由链式图谱支持搜索、缩放、筛选与节点上限设置。点击反向链接可定位到来源正文中的对应段落，按住 `Ctrl/⌘` 点击在新标签页打开；指向 `#标题` 的链接也会滚动到目标标题。
- `vein` CLI 与 MCP 的全文检索使用 Tantivy，支持中英文混合查询和代码/错误码，可按标签、类型以及时效/信任状态过滤；搜索结果会报告因过期、非活跃或未信任而被省略的数量。
- 桌面端 `Ctrl/⌘ + K` 快速搜索当前已载入的笔记（标题、标签与正文）；完整索引检索请使用 `vein search` 或 MCP 的 `vein_search`。

### 时效、信任与 AI 协作

- 每篇笔记有独立的核实与信任记录：`verified_at`、核实者类型与依据、建议复核日期、失效日期、替代笔记。非人工来源（导入、扫描、AI、legacy）的笔记在正文变化后会使信任评审失效；人工创建的笔记按来源默认可信，普通编辑不会自动降级。
- 读取时按 vault 时区计算 `fresh`、`review_due`、`unverified`、`expired`、`inactive` 等派生状态，不写回 Markdown。默认检索只返回活跃、未过期且有效可信的笔记。
- MCP 支持 stdio 与由桌面应用托管的本机 HTTP/HTTPS，**默认都关闭**。stdio 与各 HTTP/HTTPS 端点的读取与检索始终可用；桌面设置中的写权限下拉独立管理「创建」「修改」「删除」「加密」四项：全不选为只读（stdio 启用后默认勾选「创建、修改」，HTTP 与 HTTPS 启用后默认只读，均不包含「加密」），勾选或取消任一项都只影响该项，不会自动补上前置权限或清空其他权限。各端点以 `permissions = [...]` 保存权威权限（规范顺序为创建、修改、删除、加密）；旧 `mode` / `write_mode`（`read-only` / `create-only` / `read-write` 档位）、`write_enabled` 与 `allow_delete` 字段仅用于迁移旧配置和写保守兼容镜像，旧预设与旧配置从不隐式授予「加密」，需要在设置或配置中显式开启。**永久删除默认不包含**且由独立的「删除」权限控制。「创建」只控制 `vein_create`；「修改」控制更新、核实、信任、移动与租约；「删除」控制删除预览与删除；「加密」控制全部秘密工具（`vein_secret_list`、`vein_secret_use`、`vein_secret_reveal`、`vein_secret_encrypt`、`vein_secret_update`），其中 `vein_secret_update` 同时还需要「修改」。缺少所需权限时返回 `READ_ONLY`，`details.reason = "permission_disabled"` 并带 `required_permission`。HTTP 与 HTTPS 是两个独立的本地服务：各自有开关、Bearer 访问令牌、独立权限多选、监听地址与端口及可复制的客户端配置（HTTPS 另有独立 TLS 证书，开启时会自动生成自签名证书）；HTTP 仅允许本机回环监听，HTTPS 可在配置 TLS 后监听非回环地址。共 16 个工具：`vein_search`、`vein_read`、`vein_folders`、`vein_create`、`vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_delete_preview`、`vein_delete`、`vein_lease`、`vein_secret_list`、`vein_secret_use`、`vein_secret_reveal`、`vein_secret_encrypt`、`vein_secret_update`。密钥由程序侧密钥库托管；Markdown 的行内字段只在链接目标保存密文、显示文本可见。`vein_secret_list` 只返回密钥库状态与秘密元数据。`vein_secret_use` 在服务端解密并注入 HTTP Header，向 https（或回环 http）URL 发起请求；不再有每秘密策略或 URL 白名单，拒绝 userinfo/query/fragment 与编码路径穿越且不跟随重定向，只返回遮蔽后的有限响应。`vein_secret_encrypt` 加密并登记新秘密，返回 `field`/`block` 等密文引用，不写笔记，也不返回密钥或明文；`vein_secret_update` 按 `secret_id` 重新加密笔记中的字段、保留外层显示文本；它先更新密钥库中的秘密元数据（`updated_at`），再按 `expected_revision`/租约写回笔记，两步不是同一事务：冲突或笔记写入失败时不返回成功且不改写笔记，但 `updated_at` 可能已更新；DEK 不变，旧笔记密文仍可解。每秘密 AI 使用策略、URL 白名单与 CLI 相关参数已移除（旧策略字段仅留作密钥库完整性兼容，不再执行，也不出现在摘要中）。`vein_secret_reveal` 不再有程序侧策略门禁，只有用户在当前对话中明确要求查看或允许返回该明文时才可调用；返回后明文会进入对话与模型上下文且无法撤回，这依赖客户端/模型遵守工具与协议指令，不是服务端密码学门禁。`vein_delete` 必须携带只读预览工具 `vein_delete_preview` 签发的 `preview_token`（绑定笔记 id 与 revision，10 分钟内有效）；AI 必须先向用户展示预览并等待明确确认再删除，令牌本身不代表人工同意。写工具（包括 `vein_secret_update`）成功时返回 `receipt`（`summary`、`target`、`changed`、`warnings` 等），工具错误带 `hint`、`retryable`，能判断时带 `field`。服务端还提供 MCP 提示词 `skill`（常见入口 `/skill`），并声明笔记命名规范：`title` 只写入 frontmatter、正文不得重复写一级标题且从 `##` 开始、可用 `folder` 归入 `vein_folders` 列出的文件夹或新建文件夹。
- 写入带 `expected_revision` 乐观并发、vault 锁、原子替换与幂等键；长任务可用租约，人工接管会使旧 AI 令牌失效。信任与时效是质量/来源流程，**不是防提示注入的安全边界**。

### 本地运行

- 只读后台巡检（待复核/过期/信任失效、断链/索引健康）、应用内通知中心、系统通知、系统托盘驻留与开机自启；可手动立即运行巡检。
- 顶栏“…”应用菜单提供检查更新与重构后的无 logo“关于知脉”；通知中心提供“全部已读”与“全部删除”，全部删除同时作用于已读和未读通知且不清除巡检去重记录；巡检通知的“查看评审笔记”打开通知中心上方的二级巡检详情，本次发现统一提供“笔记筛选”；预览版更新已下载并通过 SHA-256 校验后仍由用户确认安装或重启。
- 设置、巡检状态与更新状态保存在本机用户配置目录；HTTP/HTTPS 的令牌与 TLS 材料只保存在桌面配置中，不写入 vault。
- 定时巡检不会修改笔记、不会自动核实或信任，也不会调用 AI。默认关闭窗口即退出并停止 HTTP 与巡检等后台服务；只有开启“关闭窗口时驻留系统托盘”且托盘可用时，关窗才隐藏并继续保持后台服务。显式退出始终会停止全部后台服务。

## 工作方式

```text
人 ───────────── 桌面端（Tauri 2 + React 19）──┐
AI 客户端 ────── MCP stdio（vein 进程）────────┤
AI 客户端 ────── HTTP/HTTPS MCP（桌面托管）────┼── vein-core（NoteService）──► Markdown vault（唯一真源）
脚本 / 终端 ──── vein CLI ────────────────────┘                              └──► 可重建缓存（Tantivy 索引、清单、链接图）
```

CLI、MCP 与桌面端调用同一套 `vein-core` 服务，读取和写入同一份 Markdown；索引只是派生缓存。MCP 不会让 AI“自动记得”——需要在客户端配置连接，并把“处理技术任务前先检索知脉”写进客户端规则或提示中。

## 快速开始

### 从源码运行桌面端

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

### 首次启动

首次启动不会自动创建或打开笔记库，而是显示固定 680 × 520 的「选择笔记库位置」小窗口（标题栏只有最小化与关闭）。默认候选是系统“文档”目录下的 `Vein`，可以改选其他空文件夹或已有笔记库；只有点击「创建并打开笔记库」才会写入文件。选择会保存到本机配置目录的 `vault-location.json`，之后启动直接打开；可在 **设置 → 数据与索引 → 笔记库位置** 更改。目标为空时复制并切换（原库保留），目标为已有笔记库时直接切换；失败会回滚并继续使用原位置。`--vault <DIR>` 或 `VEIN_VAULT` 可临时绕过已保存的选择，直接尝试打开指定目录。全新的 vault 会创建 `.vein/config.toml`、`notes/`、`assets/`，并写入一篇可编辑、可归档的“入门笔记”；已初始化过的空库不会再补写。CLI 使用前需要先初始化：

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" init
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

## 文档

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

## 参与贡献

欢迎报告问题、改进文档和提交代码。开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；安全问题请遵循 [SECURITY.md](SECURITY.md) 私下报告，不要创建公开 Issue。

## 许可证

本项目以 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双许可证发布，SPDX 标识为 `MIT OR Apache-2.0`。

Copyright © 2026 Vein contributors
