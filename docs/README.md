# 文档导航

本文档目录描述知脉（Vein）当前公开体验版的产品使用、开发方式与系统边界。建议按下面的顺序阅读：

1. [README.md](../README.md)：项目定位、功能、下载与快速开始。
2. [USER_GUIDE.md](USER_GUIDE.md)：安装、首次启动、界面工作流与体验版限制。
3. [DEVELOPMENT.md](DEVELOPMENT.md)：环境要求、开发、构建、测试、提交纪律与 CI。
4. [ARCHITECTURE.md](ARCHITECTURE.md)：组件、数据模型、索引、MCP、信任模型与安全边界。
5. 需要接入 AI 时阅读 [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md)；希望 AI 按稳定流程写入/整理文章并建立链接时，使用 [vein-knowledge skill](../skills/vein-knowledge/SKILL.md)；需要打包或发布时阅读 [RELEASE.md](RELEASE.md)。

## 用户与开发文档

| 文档 | 面向 | 内容 |
|---|---|---|
| [../README.md](../README.md) | 所有人（English） | Product overview, features, downloads and quick start（英文主版本） |
| [../README.zh.md](../README.zh.md) | 中文读者 | 产品概览、功能、下载入口与快速开始（中文版） |
| [USER_GUIDE.md](USER_GUIDE.md) | 用户 | 安装、窗口布局、书库、编辑/阅读、图谱、搜索、归档、设置、巡检、备份与已知边界 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 贡献者 | Rust / Node / pnpm / Tauri 前置条件、常用命令、测试套件、提交纪律与正文模板、三平台 CI |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 贡献者、集成者 | 组件图、vault 布局、Markdown/frontmatter、时效与信任、索引与并发、MCP 传输、桌面运行时、安全边界 |
| [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md) | AI 客户端用户、集成者 | stdio 与桌面托管 HTTP/HTTPS 的开启方式、独立写权限、令牌、TLS、客户端配置与工具语义 |
| [../skills/vein-knowledge/SKILL.md](../skills/vein-knowledge/SKILL.md) | AI 客户端用户 | 文章/笔记入库、去重、高权重元数据、核实/信任、精确 wikilink、写后检索自测的可移植 Agent Skill；安装说明见 [skills/README.md](../skills/README.md) |
| [RELEASE.md](RELEASE.md) | 维护者 | 仅 preview 的版本递增判定（何时升 x.y.z、何时只升 preview.N）、当前后续规划、英文发布命名与多端预发布流水线 |
| [mcp-client-config.example.json](mcp-client-config.example.json) | AI 客户端用户 | MCP 客户端 stdio 配置占位示例 |
| [mcp-http-client-config.example.json](mcp-http-client-config.example.json) | AI 客户端用户 | MCP 客户端 Streamable HTTP 配置占位示例（含 Bearer 占位符） |
| [mcp-https-client-config.example.json](mcp-https-client-config.example.json) | AI 客户端用户 | MCP 客户端 HTTPS 配置占位示例（含 Bearer 占位符） |

## 社区与项目治理

| 文档 | 内容 |
|---|---|
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | 贡献流程、工程约定、测试要求与许可证 |
| [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | 行为准则（Contributor Covenant 2.1）与报告渠道 |
| [../SECURITY.md](../SECURITY.md) | 支持的版本、私密漏洞报告、安全模型与已知边界 |
| [../SUPPORT.md](../SUPPORT.md) | 获取支持、问题报告清单与数据恢复提示 |
| [../CHANGELOG.md](../CHANGELOG.md) | 公开发布的版本说明与体验版限制 |

## 历史归档

## 阅读与维护约定

- 当前行为以源码、测试和本目录的当前文档为准。发现文档与实现冲突时，请按 [CONTRIBUTING.md](../CONTRIBUTING.md) 指出并修正文档或实现，不要默默沿用旧描述。
- 每份文档只描述一个主题；跨主题请使用相对链接，避免在多个文件复制整段规则。
- 不要把内部流水账、个人会话记录或过期的旧契约堆进当前文档；面向用户的变更写入 [CHANGELOG.md](../CHANGELOG.md)。
- 版本、下载资产与发布状态以 [GitHub Releases](https://github.com/sorbte/vein/releases) 和 [RELEASE.md](RELEASE.md) 为准；本目录不会预先承诺尚未实际发布的产物。
