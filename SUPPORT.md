# 获取支持

知脉（Vein）当前是公开体验版，社区支持不提供 SLA 或生产环境保证。提问前请先查文档，并优先在 [GitHub Issues](https://github.com/sorbte/vein/issues) 中搜索是否已有相同问题。

## 先看这些文档

| 想了解 | 去哪里 |
|---|---|
| 安装、首次启动与界面使用 | [docs/USER_GUIDE.md](docs/USER_GUIDE.md) |
| 从源码开发、构建与测试 | [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) |
| 接入 AI 客户端（MCP） | [docs/MCP_CLIENT_SETUP.md](docs/MCP_CLIENT_SETUP.md) |
| 版本、安装包与发布流程 | [docs/RELEASE.md](docs/RELEASE.md) |
| 功能与体验版限制 | [README.md](README.md) 与 [CHANGELOG.md](CHANGELOG.md) |

## 报告问题

请在 [GitHub Issues](https://github.com/sorbte/vein/issues) 提交缺陷或功能请求，并尽量提供：

- 实际版本与渠道（例如 `<version>` 的 `preview` 版）、操作系统与架构、安装方式（桌面安装包、独立 CLI 包、便携包或源码构建）。
- 涉及桌面端、CLI 还是 MCP，以及相关设置是否启用（权限多选：创建、修改、删除、加密；HTTP/HTTPS、后台巡检、托盘驻留等）。
- 可重复的步骤、期望结果与实际结果、完整错误消息。
- 可复现的最小示例；请使用临时 vault 和占位符，不要上传真实笔记。
- 对界面问题附上截图；对崩溃附上脱敏日志。**请先移除笔记正文、访问令牌、TLS 私钥、密钥库、恢复备份、恢复口令、个人目录路径和其他敏感信息。**

命令行问题可以附带以下只读诊断信息（输出可能含 vault 路径与笔记标题，请先脱敏）：

```sh
vein --version
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

## 安全与行为准则

- **安全漏洞**：不要开公开 Issue，请按 [SECURITY.md](SECURITY.md) 通过 GitHub Security Advisories 私密报告。
- **行为准则问题**：请按 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 的私下渠道联系维护者。

## 数据恢复与排障提示

- 体验版可能调整数据格式与接口。升级或尝试新版本前请备份整个 vault（至少包含 Markdown 文件与 `.vein/config.toml`）；不要把它作为唯一副本。使用加密秘密内容时，还应通过“设置 → 加密密钥”导出 `.veinkey` 恢复备份并妥善保存恢复口令：只备份 vault 无法恢复密文，丢失密钥库、设备密钥或恢复口令将无法恢复；密钥库读取失败或损坏时仍可导入恢复备份覆盖；导入恢复会替换本机当前密钥库且不改写笔记。
- 删除笔记是永久操作，没有回收站或内置撤销。请先确认已归档或已备份，并注意 Git 历史、云盘旧版本或其他备份可能仍有副本。
- 搜索索引位于系统用户缓存目录，是可删除、可重建的派生数据。索引异常时，可在“设置 → 数据与索引”中重建索引；使用独立 CLI 包或从源码构建的 `vein` 时，也可在退出桌面应用后执行 `vein --vault "<ABSOLUTE_VAULT_PATH>" reindex`（桌面安装包不随附 CLI）。这些操作不会删除 Markdown 笔记。外部直接编辑 Markdown 后若搜索看不到新内容，请运行 `vein index refresh` 或 `vein search --refresh`，详见 [CLI 参考](docs/CLI_REFERENCE.md)。
- 外部编辑器直接改文件时不会遵守知脉的锁与 revision 协议。若桌面端提示保存冲突，请先重新读取磁盘内容并合并修改，不要强制覆盖。

## 支持范围

维护者会尽力在 Issue 中回复可复现的缺陷与文档问题，但响应时间不固定；不承诺生产支持、数据恢复或特定版本的长期维护。功能建议会按对本地优先、Markdown 可迁移性和安全边界的影响评估，不保证全部实现。
