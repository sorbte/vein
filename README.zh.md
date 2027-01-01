<p align="center">
  <img src="crates/vein-desktop/public/brand/vein-logo-color.svg" width="88" alt="知脉 Vein 标志">
</p>

# 知脉（Vein）

[中文](README.zh.md) | [English](README.md)

**本地优先的 Markdown 个人知识库，为人的阅读与 AI 协作而设计。**

![知脉桌面工作区前端预览（演示数据）](docs/assets/desktop-workspace.png)

*知脉桌面工作区前端预览（浏览器中渲染，演示数据；非原生桌面截图）。*

## 下载

预览流水线会构建桌面安装包，以及 Windows、Linux、macOS 的轻量纯 CLI 包（不需要桌面端）。请到 [GitHub Releases](https://github.com/sorbte/vein/releases) 查看当前实际可用资产与校验值。预览构建未签名，升级前请备份笔记库。

## 三步上手

1. **安装并打开。** 安装桌面端并选择一个空文件夹或已有笔记库；只使用命令行或接入 AI 的场景，可解压纯 CLI 包后运行 `vein init`。
2. **写笔记、连成网。** 新建笔记，用 `[[...]]` 建立链接，用 `Ctrl/⌘ + K` 搜索笔记库。
3. **接入 AI 客户端。** 桌面端在设置中启用本地 MCP。独立 CLI 包或源码构建的 `vein` 可运行 `vein setup`（默认配置 Claude Desktop；可用 `--client cursor`、`claude-code` 或 `vscode`，其他客户端用 `--print` 获取配置），再重启 AI 客户端。只读接入可加 `--permissions read-only`。桌面安装包不包含 `vein` 命令行工具。

## 功能

- **Markdown 是唯一真源。** 笔记是带 YAML frontmatter 的普通 Markdown 文件；索引只是可删除、可重建的缓存。
- **桌面工作区。** 块编辑与阅读、标签页、书库文件夹、归档、双主题、阅读样式与中文/English 界面语言集中在一个本地应用中。
- **连接式检索。** 支持过滤的中英文全文搜索、双向链接、反向链接、大纲与三维图谱。
- **核实与时效。** 独立记录核实与信任，并在读取时计算笔记的时效状态。
- **加密秘密。** 把密码和密钥留在明文笔记之外，由本机密钥库管理并支持恢复备份。
- **为 AI 与脚本而备。** CLI 与 MCP 支持 stdio 和本机 HTTP/HTTPS，附带可移植的知识整理 skill，各端点权限彼此独立。

## 文档

[文档地图](docs/README.md) · [用户指南](docs/USER_GUIDE.md) · [CLI 参考](docs/CLI_REFERENCE.md) · [MCP 客户端接入](docs/MCP_CLIENT_SETUP.md) · [数据兼容承诺](docs/COMPATIBILITY.md) · [错误码](docs/ERROR_CODES.md)

欢迎参与贡献，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。项目以 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双许可证发布。

Copyright © 2026 Vein contributors
