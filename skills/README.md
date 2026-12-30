# Vein AI skills

这里提供可移植的 Agent Skill（`SKILL.md`），帮助外部 AI 客户端在知脉（Vein）中通过 MCP 只读检索、列出书库元数据、查看反向链接，并安全地写入、整理、移动、归档或按确认流程删除文章与笔记。Skill 只包含操作说明，不包含可执行代码，也不改变 Vein 的权限、信任、删除或加密边界。

## 当前 skill

| Skill | 路径 | 用途 |
|---|---|---|
| `vein-knowledge` | [`vein-knowledge/SKILL.md`](vein-knowledge/SKILL.md) | 只读检索/列表/反链与写前查重、文章/网页/文档入库、概念/项目知识整理、元数据与别名设计、核实/信任、出站与互惠 wikilink、反链复查、移动与归档、永久删除确认流程、加密秘密的安全写入/使用/返回明文边界、写后检索自测 |

## 安装方式

**方式一：MCP 提示词 `/skill`（无需安装文件）**。服务端在 `initialize` 中声明 `prompts` 能力，提供 `skill` 提示词；客户端支持 MCP prompts 时通常显示为 `/skill` 或 `/mcp__vein__skill`。调用后服务端返回与下方 `SKILL.md` 一致的正文（另加“本次任务”），并可附带具体任务文本。提示词由服务端随连接提供，不写入 vault，也不受 MCP 写权限限制（只读端点也能获取，但工具本身仍按端点权限执行）。

**方式二：安装可移植 skill 文件**。把 `vein-knowledge/` 整个目录复制到客户端支持的 skills 目录（目录名保持 `vein-knowledge`，其中 `SKILL.md` 的 YAML frontmatter 包含 `name` 与 `description`）。不同客户端的 skills 位置不同（如项目级 `.claude/skills/`、用户级 `~/.claude/skills/` 或其他客户端文档指定的目录），本仓库不假定唯一的安装路径；按你使用的客户端文档放置即可。需要纯规则文件的客户端也可直接引用 `SKILL.md` 正文。

安装后，当任务涉及“搜索/列出/反链知脉笔记”“把文章整理进知脉/Vein”“写入/更新/移动/归档知识笔记并让以后能搜到”“建立相关笔记链接”“把密码/API key/PEM 私钥等作为加密内容保存”时触发该 skill。MCP 连接、鉴权、`vein_search`/`vein_list`/`vein_backlinks`/`vein_create` 等工具的启用方式与独立权限见 [`docs/MCP_CLIENT_SETUP.md`](../docs/MCP_CLIENT_SETUP.md)；CLI 接入/初始化参数以该文档、用户指南和 `vein --help` 为准，skills 不猜测未文档化的 CLI setup 参数。

## 为什么需要它

- **只读也要选对工具**：`vein_search` 用于按相关度检索（默认只含有效 trusted、未过期、非 inactive 的笔记并报告省略数量）；`vein_list` 用于元数据浏览、folder/kind/status/freshness/tags 过滤与分页（不返回正文、raw、snippet 或密文）；`vein_read` 用于全文/revision/租约；`vein_folders` 用于选择文件夹；`vein_backlinks` 用于查看入站链接与块级反链（上下文已做秘密遮罩并截断）。写前先用它们查重和确认链接目标。
- AI 创建的笔记默认 `verified=false`、`trust=untrusted`；不完成核实/信任记录就不会出现在默认 `vein_search` / `vein_list` 中。
- 检索按字段加权：标题 4.0、别名 3.0、标签 2.5、摘要 2.0、适用范围 1.5、正文 1.0；只把关键词埋在正文里，命中会明显变差。`vein_list` 的 `query` 不返回匹配片段且默认按更新时间排序；找相关度最高的命中与摘要片段仍用 `vein_search`。
- `[[...]]` 只解析到现有标题/别名/文件名；拼写不精确或指向不存在的笔记不会生成边。MCP 当前没有图谱/doctor 工具；Skill 要求在写入后调用 `vein_backlinks` 复查，并只把现有 CLI `vein graph`/`vein doctor`/`vein backlinks` 或桌面图谱作为可选的只读验证，如实报告未验证的部分。
- 改正文会使 AI 笔记的既有信任评审失效，补链接后需要重新记录信任；核实（`vein_verify`）本身不改变信任。元数据变化不使评审失效，但实质更换 `sources` 依据时仍须重新评审。
- 服务端规范：`title` 只在 frontmatter，正文不得重复写一级标题（`# 标题`）且从 `##` 开始；`vein_create`/`vein_update` 会以 `INVALID_INPUT` 拒绝违规正文。笔记的 `folder` 是书库展示分组（不是磁盘目录），创建前用 `vein_folders` 选择已有文件夹或新建，无法判断才放「草稿」。
- 移动（`vein_move`）保留稳定 id，入站链接更新与移动不是同一事务，失败必须如实报告；不再需要时优先用 `deprecated`/`archived`/`superseded_by` 而不是删除。永久删除没有回收站，必须先 `vein_delete_preview` 展示确认卡、等待用户下一条明确确认，再带短期 `preview_token` 与 `idempotency_key` 调用 `vein_delete`。
- 加密秘密（password/API key/token/PEM 私钥等）只通过 `vein_secret_encrypt` 生成行内密文字段并原样写入正文，或用 `vein_secret_update` 重新加密；永远不要把明文或密文 payload 放进标题/摘要/无关笔记/错误输出，不要索要主密钥。`vein_secret_list` 只返回元数据；`vein_secret_use` 不返回明文但要经过 URL/Header 安全限制且无每秘密白名单；`vein_secret_reveal` 仅在用户当前对话明确要求查看/允许返回该明文时调用，返回后不可撤回。
- 写工具成功时返回统一回执 `structuredContent.receipt`（含中文一行 `summary`、`changed`、`warnings` 等），Skill 要求优先引用 `receipt.summary` 并补充未完成项与 `warnings`；工具错误带稳定 `code`、`hint`、`retryable` 与（能判断时）`field`，按提示修正而不是绕过权限或修订检查。

Skill 把这些规则变成固定的“只读检索/列表查重 → 提炼 → 判断新建/更新/替代/归档 → 写高权重元数据 → 核实/信任 → 精确链接与反链复查 → 搜索自测”流程，并覆盖移动、状态归档、删除预览确认、加密秘密安全边界。服务端的 `initialize.instructions` 仍是所有 MCP 客户端都应遵守的基础安全/行为规则；Skill 是在其上的完整工作流，不会绕过任何权限或 revision 检查。

只读检索、列表与反链不需要写权限（`vein_search`、`vein_read`、`vein_folders`、`vein_list`、`vein_backlinks` 始终只读可用）。写流程假设客户端按最小需要被授予对应权限：HTTP/HTTPS 默认只读；stdio 默认关闭、启用后默认只授予「创建」「修改」；「创建」「修改」「删除」「加密」四项互相独立，仅开启「创建」时可以新建，但不能执行后续的核实、信任或更新。全部加密秘密工具还需要独立的「加密」权限（`vein_secret_update` 同时需要「修改」）；永久删除由独立的「删除」权限控制，默认关闭，桌面端在写权限多选中单独勾选「删除」即可，无需开启其他权限。遇到权限不足（`READ_ONLY`）时 Skill 要求 AI 停下并说明所需的最小权限，不会建议改用 CLI 写入或直接改文件来绕过；具体权限、预览令牌、回执/错误契约与工具 schema 见 [`docs/MCP_CLIENT_SETUP.md`](../docs/MCP_CLIENT_SETUP.md)。
