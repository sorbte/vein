# 知脉 Vein `0.1.0-preview.7` · 体验版

这是知脉（Vein）的首个公开体验版：一个本地优先、Markdown 为真源、面向个人与 AI 协作的知识库桌面应用。

## 本次体验版包含

- **本地知识库**：普通 Markdown 文件与 frontmatter 为唯一真源，索引缓存可重建；新建、编辑、归档、移动、删除与逐条笔记版本冲突保护。
- **桌面工作区**：Tauri 2 + React 桌面端，块式编辑与阅读模式、知识库与标签、双向链接、自由链式三维图谱、全文搜索、双主题与阅读样式。
- **AI 连接**：桌面端内置 MCP 托管（本机 HTTP 与 HTTPS，带令牌、只读/读写开关），并可通过源码构建的 `vein` CLI 使用 stdio MCP（带只读/仅创建/读写权限）；两类入口默认关闭，笔记保留来源、核实与信任状态。
- **本地运行能力**：后台巡检、桌面通知、系统托盘、开机自启、静态 HTML 导出与本机设置持久化。

完整变更见仓库 `CHANGELOG.md`，使用说明见 `docs/USER_GUIDE.md`。

## 下载

| 平台 | 文件 | 说明 |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.7-windows-x64-setup.exe` | NSIS 安装器；需要 WebView2 Runtime（Windows 11 通常已内置） |
| Linux x64 | `vein-0.1.0-preview.7-linux-x64.deb` | 在 Ubuntu 22.04 环境构建的 Debian 系安装包；需要桌面 WebKitGTK 运行环境，其他发行版请先核对依赖 |
| macOS（Intel 与 Apple Silicon） | `vein-0.1.0-preview.7-macos-universal.dmg` | 通用应用镜像；未签名、未公证 |

所有文件均由 GitHub Actions 在对应原生系统上构建，并附 `SHA256SUMS.txt` 供下载后校验。

## 重要说明

- **体验版不等于生产版**：功能、数据格式与接口仍可能调整；请先备份已有知识库，不要把它当作唯一副本。
- **未签名、未公证、无自动更新**：Windows SmartScreen 或 macOS Gatekeeper 可能拦截首次启动。macOS 上可在“系统设置 → 隐私与安全性”中允许打开，或使用 Finder 右键“打开”；不同系统版本的提示可能不同。Linux 安装包在 Ubuntu 22.04 环境构建，未逐一验证其他发行版。
- **MCP 默认关闭**：桌面托管的 HTTP 与 HTTPS 均默认关闭；单独启用 HTTP 时仅允许本机监听且默认只读，HTTPS 自动生成的自签证书只覆盖 `localhost`、`127.0.0.1`、`::1`，远程访问应替换为可信证书。stdio 默认关闭，**启用后默认读写**，可在设置中改为只读或仅创建。详情见 `docs/MCP_CLIENT_SETUP.md` 与 `SECURITY.md`。
- **不收集遥测**：应用不上传笔记；联网仅来自你主动使用的功能或外部链接。

## 从源码体验

桌面安装包不随附 `vein` CLI 可执行文件；需要 stdio MCP 或命令行管理时，请按 `docs/DEVELOPMENT.md` 从源码构建 `vein`（`cargo build --release -p vein-cli`）。构建步骤、测试命令与跨平台要求见 `docs/DEVELOPMENT.md`。遇到问题请通过 GitHub Issues 反馈，并附上系统、版本与复现步骤；安全问题请按 `SECURITY.md` 私下报告。
