# Vein AI skills

这里提供可移植的 Agent Skill（`SKILL.md`），帮助外部 AI 客户端在知脉（Vein）中通过 MCP 写入、整理文章并建立链接（CLI 仅用于只读链接检查）。Skill 只包含操作说明，不包含可执行代码，也不改变 Vein 的权限/信任/删除边界。

## 当前 skill

| Skill | 路径 | 用途 |
|---|---|---|
| `vein-knowledge` | [`vein-knowledge/SKILL.md`](vein-knowledge/SKILL.md) | 文章/网页/文档入库、概念/项目知识整理、元数据与别名设计、核实/信任、出站与互惠 wikilink、写后检索自测 |

## 安装方式

把 `vein-knowledge/` 整个目录复制到客户端支持的 skills 目录（目录名保持 `vein-knowledge`，其中 `SKILL.md` 的 YAML frontmatter 包含 `name` 与 `description`）。不同客户端的 skills 位置不同（如项目级 `.claude/skills/`、用户级 `~/.claude/skills/` 或其他客户端文档指定的目录），本仓库不假定唯一的安装路径；按你使用的客户端文档放置即可。需要纯规则文件的客户端也可直接引用 `SKILL.md` 正文。

安装后，当任务涉及“把文章整理进知脉/Vein”“写入/更新知识笔记并让以后能搜到”“建立相关笔记链接”时触发该 skill。MCP 连接、鉴权与 `vein_search`/`vein_create` 等工具的启用方式见 [`docs/MCP_CLIENT_SETUP.md`](../docs/MCP_CLIENT_SETUP.md)。

## 为什么需要它

- AI 创建的笔记默认 `verified=false`、`trust=untrusted`；不完成核实/信任记录就不会出现在默认 `vein_search` 中。
- 检索按字段加权：标题 4.0、别名 3.0、标签 2.5、摘要 2.0、适用范围 1.5、正文 1.0；只把关键词埋在正文里，命中会明显变差。
- `[[...]]` 只解析到现有标题/别名/文件名；拼写不精确或指向不存在的笔记不会生成边。
- 改正文会使 AI 笔记的既有信任评审失效，补链接后需要重新记录信任。

Skill 把这些规则变成固定的“先搜 → 去重/合并 → 写高权重元数据 → 核实/信任 → 精确链接 → 搜索自测”流程。服务端的 `initialize.instructions` 仍是所有 MCP 客户端都应遵守的基础安全/行为规则；Skill 是在其上的入库与链接工作流，不会绕过任何权限或 revision 检查。

Skill 假设客户端被授予完成该工作流所需的 MCP 写权限：HTTP/HTTPS 默认只读，`create-only` 模式也不能执行后续的核实/信任/更新。遇到权限不足时它会要求 AI 停下并说明所需的最小权限，不会建议改用 CLI 写入来绕过；具体模式见 [`docs/MCP_CLIENT_SETUP.md`](../docs/MCP_CLIENT_SETUP.md)。
