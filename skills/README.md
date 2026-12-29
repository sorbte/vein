# Vein AI skills

这里提供可移植的 Agent Skill（`SKILL.md`），帮助外部 AI 客户端在知脉（Vein）中通过 MCP 写入、整理文章并建立链接（CLI 仅用于只读链接检查）。Skill 只包含操作说明，不包含可执行代码，也不改变 Vein 的权限/信任/删除边界。

## 当前 skill

| Skill | 路径 | 用途 |
|---|---|---|
| `vein-knowledge` | [`vein-knowledge/SKILL.md`](vein-knowledge/SKILL.md) | 文章/网页/文档入库、概念/项目知识整理、元数据与别名设计、核实/信任、出站与互惠 wikilink、写后检索自测 |

## 安装方式

**方式一：MCP 提示词 `/skill`（无需安装文件）**。服务端在 `initialize` 中声明 `prompts` 能力，提供 `skill` 提示词；客户端支持 MCP prompts 时通常显示为 `/skill` 或 `/mcp__vein__skill`。调用后服务端返回与下方 `SKILL.md` 一致的正文（另加“本次任务”），并可附带具体任务文本。提示词由服务端随连接提供，不写入 vault，也不受 MCP 写权限限制。

**方式二：安装可移植 skill 文件**。把 `vein-knowledge/` 整个目录复制到客户端支持的 skills 目录（目录名保持 `vein-knowledge`，其中 `SKILL.md` 的 YAML frontmatter 包含 `name` 与 `description`）。不同客户端的 skills 位置不同（如项目级 `.claude/skills/`、用户级 `~/.claude/skills/` 或其他客户端文档指定的目录），本仓库不假定唯一的安装路径；按你使用的客户端文档放置即可。需要纯规则文件的客户端也可直接引用 `SKILL.md` 正文。

安装后，当任务涉及“把文章整理进知脉/Vein”“写入/更新知识笔记并让以后能搜到”“建立相关笔记链接”时触发该 skill。MCP 连接、鉴权与 `vein_search`/`vein_create` 等工具的启用方式见 [`docs/MCP_CLIENT_SETUP.md`](../docs/MCP_CLIENT_SETUP.md)。

## 为什么需要它

- AI 创建的笔记默认 `verified=false`、`trust=untrusted`；不完成核实/信任记录就不会出现在默认 `vein_search` 中。
- 检索按字段加权：标题 4.0、别名 3.0、标签 2.5、摘要 2.0、适用范围 1.5、正文 1.0；只把关键词埋在正文里，命中会明显变差。
- `[[...]]` 只解析到现有标题/别名/文件名；拼写不精确或指向不存在的笔记不会生成边。
- 改正文会使 AI 笔记的既有信任评审失效，补链接后需要重新记录信任。
- 服务端规范：`title` 只在 frontmatter，正文不得重复写一级标题（`# 标题`）且从 `##` 开始；`vein_create`/`vein_update` 会以 `INVALID_INPUT` 拒绝违规正文。笔记的 `folder` 是书库展示分组（不是磁盘目录），创建前用 `vein_folders` 选择已有文件夹或新建，无法判断才放「草稿」。
- 写工具成功时返回统一回执 `structuredContent.receipt`（含中文一行 `summary`、`changed`、`warnings` 等），Skill 要求优先引用 `receipt.summary` 并补充未完成项与 `warnings`；工具错误带 `hint`、`retryable` 与（能判断时）`field`，按提示修正而不是绕过权限或修订检查。

Skill 把这些规则变成固定的“先搜 → 去重/合并 → 写高权重元数据 → 核实/信任 → 精确链接 → 搜索自测”流程。服务端的 `initialize.instructions` 仍是所有 MCP 客户端都应遵守的基础安全/行为规则；Skill 是在其上的入库与链接工作流，不会绕过任何权限或 revision 检查。

Skill 假设客户端被授予完成该工作流所需的 MCP 写权限：HTTP/HTTPS 默认只读；「创建」「修改」「删除」「加密」是互相独立的权限，仅开启「创建」时可以新建，但不能执行后续的核实、信任或更新。全部加密秘密工具还需要独立的「加密」权限（`vein_secret_update` 同时需要「修改」）；不涉及加密内容的工作流不需要开启它。永久删除由独立的「删除」权限控制，默认关闭，桌面端在写权限多选中单独勾选「删除」即可，无需开启其他权限；Skill 的删除流程（仅当用户明确要求时）要求先调用只读的 `vein_delete_preview`、向用户展示固定确认卡并等待下一条明确确认，再带 `preview_token` 调用 `vein_delete`，并明确说明该令牌只校验预览与版本、不代表人工同意。遇到权限不足时它会要求 AI 停下并说明所需的最小权限，不会建议改用 CLI 写入或直接改文件来绕过；具体权限、预览令牌与回执/错误契约见 [`docs/MCP_CLIENT_SETUP.md`](../docs/MCP_CLIENT_SETUP.md)。
