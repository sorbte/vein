# 文档导航

知脉（Vein）的文档按受众分层：首页只负责定位、截图、下载和最短上手路径；使用与集成细节放在用户文档；开发、测试与发布等内部流程放在贡献者文档。请按当前任务选择入口，不需要一开始通读全部文档。

## 用户与集成

| 文档 | 面向 | 内容 |
|---|---|---|
| [../README.md](../README.md) | 所有人（English） | 产品定位、界面截图、下载、三步上手与六条核心能力（英文主版本） |
| [../README.zh.md](../README.zh.md) | 中文读者 | 与英文首页对应的中文定位、下载、上手与功能概览 |
| [USER_GUIDE.md](USER_GUIDE.md) | 桌面用户 | 安装、首次启动、书库、编辑与阅读、图谱、搜索、归档、设置、巡检、备份与已知边界 |
| [CLI_REFERENCE.md](CLI_REFERENCE.md) | 命令行与纯 CLI 包用户 | 全局参数、初始化、笔记、文件夹、链接、密钥备份、搜索与索引、`vein setup`、`mcp` 与退出码入口 |
| [MCP_CLIENT_SETUP.md](MCP_CLIENT_SETUP.md) | AI 客户端用户、集成者 | stdio 与桌面托管 HTTP/HTTPS 的开启方式、独立权限、令牌、TLS、客户端配置与工具语义 |
| [COMPATIBILITY.md](COMPATIBILITY.md) | 用户、升级与迁移维护者 | frontmatter `schema` 格式版本、兼容读取、升级迁移与回滚规则、缓存/配置/密钥恢复备份边界 |
| [ERROR_CODES.md](ERROR_CODES.md) | 脚本、CI、AI 客户端集成者 | 稳定错误码、CLI 退出码、MCP 错误对象与恢复建议 |
| [../skills/vein-knowledge/SKILL.md](../skills/vein-knowledge/SKILL.md) | AI 客户端用户 | 检索、写入、整理、核实、互链与安全处理加密内容的可移植 Agent Skill |
| [../skills/README.md](../skills/README.md) | AI 客户端用户 | Skill 安装与使用说明 |
| [mcp-client-config.example.json](mcp-client-config.example.json) | AI 客户端用户 | MCP stdio 配置占位示例 |
| [mcp-http-client-config.example.json](mcp-http-client-config.example.json) | AI 客户端用户 | MCP Streamable HTTP 配置占位示例（含 Bearer 占位符） |
| [mcp-https-client-config.example.json](mcp-https-client-config.example.json) | AI 客户端用户 | MCP HTTPS 配置占位示例（含 Bearer 占位符） |

## 贡献者与维护

| 文档 | 面向 | 内容 |
|---|---|---|
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | 贡献者、维护者 | 报告问题、开发验证、提交纪律与消息模板、版本递增与交付判定、改动原则、许可证 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 贡献者 | Rust/Node/Tauri 前置条件、日常开发命令、测试入口、本地构建与打包、CI、排障 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 贡献者、集成者 | 组件、vault 布局、frontmatter、时效与信任、索引与并发、MCP、桌面运行时、安全边界 |
| [TESTING.md](TESTING.md) | 贡献者、发布维护者 | 测试范围、能力矩阵 CSV、真实论文检索评测、加密与 Agent 泄漏模拟、跨平台 CI、最终发布前长稳测试 |
| [DIAGNOSTICS.md](DIAGNOSTICS.md) | 开发者 | 仅开发构建可用的结构化调试日志、启用方式、事件字段、隐私边界与发布构建关闭保证 |
| [RELEASE.md](RELEASE.md) | 维护者 | 仅 preview 的渠道与版本源、当前状态、桌面与独立 CLI 包发布流水线、本地构建、发布前清单 |
| [../release/README.md](../release/README.md) | 维护者 | 发布目录、预览版本源与脚本/流水线摘要 |
| [../SECURITY.md](../SECURITY.md) | 所有人 | 支持的版本、私密漏洞报告、安全模型与已知边界 |
| [../SUPPORT.md](../SUPPORT.md) | 所有人 | 获取支持、问题报告清单与数据恢复提示 |
| [../CHANGELOG.md](../CHANGELOG.md) | 所有人 | 面向使用者的版本变更：新增、修复、破坏性变化 |
| [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | 所有人 | 行为准则与报告渠道 |
| [../tests/retrieval-eval/README.md](../tests/retrieval-eval/README.md) | 贡献者 | 固定检索评测集、50 题标注、真实论文来源与基线结果说明 |

## 阅读与维护约定

- 当前行为以源码、测试和本目录的当前文档为准。发现文档与实现冲突时，请按 [CONTRIBUTING.md](../CONTRIBUTING.md) 指出并修正文档或实现，不要默默沿用旧描述。
- 每份文档只描述一个主题；跨主题请使用相对链接，避免在多个文件复制整段规则。用户文档只写怎么用，内部流程集中到贡献者文档。
- [CHANGELOG.md](../CHANGELOG.md) 面向使用者，只按版本列出可感知的新增、修复与破坏性变化；实现细节和验证过程留在提交说明中。
- 版本、下载资产与发布状态以 [GitHub Releases](https://github.com/sorbte/vein/releases) 和 [RELEASE.md](RELEASE.md) 为准；导航中的条目必须指向实际存在且有内容的文档，不留空栏目、仅跳转页或过期入口。
- 当前目录不提供历史归档入口；公开体验版之前的内部过程记录不在公开仓库中。
