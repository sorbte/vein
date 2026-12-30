## 默认检索过滤

Vein 默认搜索只返回 `status: active`、未过期且有效 `trusted` 的命中。`include_expired`、`include_inactive`、`include_untrusted` 三个开关可分别放宽过滤，用于复核场景，并在结果中带警告。`vein_read` 始终可以读取这些笔记，不受默认搜索过滤限制。搜索响应以 `omitted_expired`、`omitted_inactive`、`omitted_untrusted` 报告被过滤掉的匹配数；若请求了 include 标志，对应过滤放宽。

## 时效状态在读取时计算

`today` 取 vault 配置时区的当天日期。判定优先级从高到低：

1. `inactive`：`status` 为 `archived`、`deprecated`，或 `superseded_by` 存在；
2. `expired`：`active` 且 `today > expires_at`；
3. `unverified`：没有 `verified_at`；
4. `review_due`：`today >= review_after`；
5. `fresh`：其余情况。

这些状态不写回 Markdown。普通编辑更新 `updated_at`，但不推进 `verified_at`，也不重算 `review_after`；`vein_verify` 才写入核实日期、核实者与依据，并按显式日期/策略或 vault 默认策略计算复核日期（默认 normal 180、fast 90、slow 365 天，可配置）。`review_policy` 与 `review_after` 互斥；`review_policy=none` 或 `review_after=null` 清除复核日期。若笔记已过期，核实必须同时给出未来 `expires_at` 或显式清空，否则仍被判为过期。

## 信任如何生效

- `vein_trust`（MCP 入口记为 AI）提升为 `trusted` 时必须给出非空 `basis`，记录评审时间、`trust_reviewed_by` 与当前正文的 BLAKE3 摘要；对非 `human` 来源的笔记，正文变化会清除或使评审失效，元数据变化不影响。
- 人工创建（`origin: human`）的笔记按来源默认可信，普通正文编辑不会自动降级；显式设为未信任后保持未信任。
- 导入、扫描、AI 创建与旧的无来源笔记默认未信任，需要满足评审字段与摘要校验才有效可信。AI 不能通过 `vein_create` 声明自己为 human 来源。
- `vein_verify` 与 `vein_trust` 独立：核实表示「在某日确认过」，信任表示「经过来源/质量评审」。二者都是声明或评审记录，不等于独立事实核查或安全认证，也不能阻止提示注入。

## 搜索实现要点

索引以 Tantivy 存储，使用 `tantivy-jieba` 中文分词器与独立代码分词器；`query` 文本作为分词输入，不会作为原始 Tantivy QueryParser 表达式执行。搜索先按标题/别名/标签/摘要/正文/代码词项加权并做标签、类型、时效、信任过滤，再回到源文件校验并生成结果与警告；读取正文从不依赖索引副本。索引正被其他操作更新时，本次查询使用最近一次已提交的 generation，并在 warnings 中说明结果可能暂未包含并发更新；首次构建尚无已提交 generation 时会等待对账完成。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/MCP_CLIENT_SETUP.md`（基线提交 `b491699`）整理。
