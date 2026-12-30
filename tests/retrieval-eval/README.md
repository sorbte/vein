# Vein 检索评测集与基线

本目录是知脉（Vein）全文检索质量的固定、可离线复现评测集：真实论文语料 + 仓库项目文档笔记、先冻结的 30–50 题标注、真实 CLI 的逐题检索基线结果与最终 release CLI 的复测记录。基线与复测指标只是参考，不是通过门槛；脚本只有执行/输入错误才返回非零退出码，命中率低或对比基线回退不会导致失败。

基线材料只依赖 Node.js 24 标准库与已有 `vein` CLI 二进制，不新增 npm 依赖；运行时不访问网络、不修改产品源码、不写入仓库内的索引或临时 vault。

## 语料

- **25 篇真实论文**（`corpus/paper-*.md`）：23 篇 arXiv HTML 明确标注 **CC BY 4.0**，保存摘要、精选正文节选与结论，并逐篇附作者、年份、arXiv URL、许可证据 URL、采集日期与范围说明；另 2 篇因全文为非 CC-BY 许可（CC BY-NC-SA 4.0 / CC BY-NC-ND 4.0），**只保存 arXiv 摘要与元数据，不复制受限全文**（`paper-qkd-key-management.md`、`paper-kintsugi-key-recovery.md`）。
- **12 篇项目文档笔记**（`corpus/project-*.md`）：从当前仓库文档与实际错误码/源码独立改写整理，覆盖错误码与 MCP 错误对象、权限/`READ_ONLY`、`REVISION_CONFLICT`、租约、密钥库与行内加密、`.veinkey` 恢复备份、MCP stdio/HTTP/HTTPS 传输、默认搜索信任/时效过滤、索引缓存与对账、锁与幂等、删除预览令牌、vault 备份边界。没有修改任何原文档。
- 共 **37 篇受管笔记**。`corpus/manifest.json` 记录每篇的稳定目标文件名、标题、摘要、标签、来源、许可、正文 SHA-256 与用于哪些问题；导入时由脚本调用 `vein create --body-file ... --verified --verification-basis ... --path notes/<target>`，并在默认搜索过滤（active、未过期、有效 trusted）下逐篇验证可命中。完整来源/许可清单与逐篇证据见 [SOURCES.md](SOURCES.md)。

采集日期为 **2026-12-31**；论文元数据来自 `export.arxiv.org`，正文/许可证据来自 `arxiv.org/html/<id>`。

## 标注与固定规则

- `questions.csv`（UTF-8）共 **50 题**，列为 `question_id,question,expected_targets,category,language_pattern,rationale`。
- `expected_targets` 以 `|` 分隔可接受目标；**第一个为主目标**，其余为同样可接受的替代目标（仅 q40、q41、q47 有替代目标）。`Hit@1`/`Hit@3` 采用任一可接受目标；`primary_*` 统计只采用第一个主目标。`MRR` 使用最佳可接受目标的排名倒数（未命中记 0）。分母为对应统计范围内的题数。
- 类别分布：`rag_retrieval` 8、`crypto_tls_keys` 7、`auth_access` 5、`backup_recovery` 4、`cache_index_db` 8、`agent_security` 6、`project_vein` 12。
- 语言模式分布：`zh_en_mix` 20、`cross_lingual` 13、`english` 9、`error_code` 6、`zh_paraphrase` 2。问题是对真实需求的改写，不照抄标题/摘要原句；含中文同义说法、中英混写、纯英文、跨语言概念和具体错误码/权限排障。
- **标注在基线运行前已冻结**：`labels-freeze.json` 记录 `questions.csv` 的 SHA-256、冻结时间、基线提交 `b491699` 与题数/类别分布。脚本每次运行前校验 SHA-256；不一致直接作为输入错误退出。基线结果落盘后不得修改 `question`/`expected_targets`/`category`；后续运行默认使用带 UTC 时间戳的新文件名，保留已有结果。

当前冻结值：

```text
questions.csv SHA-256 = e4401ebcd829277656e877b2dea98633fdcc840ecf856fd15bd67bb41a25a470
frozen_at (UTC)       = 2026-12-30T16:26:53.991Z
baseline_commit       = b491699
```

## 基线结果（参考值，非门槛）

基线用 b491699 的 CLI 快照运行：`vein --version` 输出 `vein 0.1.0`，二进制 SHA-256 `08e4d36ff5ee07f0d1075baeccf7ca6f2d56af90bf15cdf92e0c092650ee9ee8`。结果文件：`results/baseline-summary.json`、`results/baseline-questions.csv`。运行时间与仓库 HEAD 见 summary 的 `run`、`git` 字段（基线运行时并行工作已把仓库 HEAD 推进到 `5b3021d`，但被评测的是 b491699 快照）。

| 类别 | 题数（分母） | Top1 | Hit@3 | MRR |
|---|---:|---:|---:|---:|
| rag_retrieval | 8 | 1.0000 (8/8) | 1.0000 (8/8) | 1.0000 |
| crypto_tls_keys | 7 | 0.8571 (6/7) | 1.0000 (7/7) | 0.9286 |
| auth_access | 5 | 1.0000 (5/5) | 1.0000 (5/5) | 1.0000 |
| backup_recovery | 4 | 0.7500 (3/4) | 0.7500 (3/4) | 0.7500 |
| cache_index_db | 8 | 1.0000 (8/8) | 1.0000 (8/8) | 1.0000 |
| agent_security | 6 | 0.8333 (5/6) | 1.0000 (6/6) | 0.9167 |
| project_vein | 12 | 1.0000 (12/12) | 1.0000 (12/12) | 1.0000 |
| **全部（可接受目标）** | **50** | **0.9400 (47/50)** | **0.9800 (49/50)** | **0.9600** |

只统计主目标时总体相同：Top1 47/50、Hit@3 49/50、MRR 0.9600。语言模式细分中 `cross_lingual` 最弱（13 题：Top1 10/13、Hit@3 12/13、MRR 0.8462）；其余模式均为 1.0000。

`Recall@3` 补充：单目标题上 Hit@3 与 Recall@3 等价；3 道带可接受替代目标的题（q40、q41、q47，共 53 个可接受目标实例）中，q41 只命中主目标（另一个替代目标未进 Top3），因此按题平均的 macro Recall@3 为 **0.9700**（48.5/50），按可接受目标实例加权的 micro Recall@3 为 **51/53 = 0.9623**；`project_vein` 类别 macro Recall@3 为 0.9583，其余类别均为单目标、与 Hit@3 相同。Top1、Hit@3、MRR 是主表口径，Recall@3 与主目标变体见 summary 的 `metrics`。

### 最终集成复测（参考，不是新基线或门槛）

2026-12-30T19:31:59Z–19:32:17Z（UTC，详见 summary 的 `run`）用独立审查修复后的最终集成工作树（HEAD `54df01d`，含未提交的最终改动）构建的 release CLI `vein 0.2.0-preview.12`（SHA-256 `c050ec9be0b469fe7d13fc9679d5d9c252b03436804c00a06b0d041fc8c34c8e`）在完全相同的冻结标注与 37 篇语料上复测：

- 37 篇导入与默认信任/时效可见性检查通过 37/37；全部 50 题完成，`Top1 = 47/50 = 0.94`、`Hit@3 = 49/50 = 0.98`、`MRR = 0.96`，主目标口径相同。
- 与 `b491699` 基线逐题对比：`labels_identical=true`、`improved=0`、`regressed=0`、`unchanged=50`、`missing=0`，聚合差值 Top1/Hit@3/MRR 均为 0；未修改问题、标注、语料或基线。
- 结果文件：[final-20261230-postreview-summary.json](results/final-20261230-postreview-summary.json)、[final-20261230-postreview-questions.csv](results/final-20261230-postreview-questions.csv)；实际运行记录见 [execution_results.csv](../qa/execution_results.csv) 的 `RUN-EVAL-FINAL-02` 与 [eval-final-postreview-20261230.log](../qa/evidence/eval-final-postreview-20261230.log)。复现命令：

  ```sh
  node scripts/eval-retrieval.mjs --bin target/release/vein.exe --run-name final-20261230-postreview \
    --compare-baseline tests/retrieval-eval/results/baseline-summary.json
  ```

这只是最终二进制的参考观察：`exit=0` 表示评测执行完成，命中率及与基线的差异不参与通过/失败判定。复测不改写上面的冻结基线；它证明本轮搜索/索引优化在固定词法标注下逐题排序未变化，不能推出小语料上的高命中率已解决跨语言召回（q24 仍为 Hit@3 未命中）。

### 基线失配与观察

- **q24（backup_recovery，`cross_lingual`）** 是唯一 Hit@3 未命中：中文询问“端到端加密应用丢失设备后的去中心化密钥恢复与弱口令防离线猜测”，目标 `paper-kintsugi-key-recovery.md` 只有英文摘要；Top3 全部是中文项目备份/密钥库笔记。这题说明纯中文跨语言概念查询在没有共享词面时容易漏召回；保留该结果，不修改标注。
- **q11（crypto_tls_keys，`cross_lingual`）** 目标 `paper-tlsnotary-review.md` 排第 2：Top1 是同主题 TLS 1.3/VC 论文，属于同一主题内的词汇竞争。
- **q33（agent_security，`cross_lingual`）** 目标 `paper-secalign-prompt-injection.md` 排第 2：Top1 是项目文档“默认搜索的信任与时效过滤”（中文“偏好/信任/提示注入”类词面干扰），说明跨语言查询还可能被中文项目笔记抢排名。
- 整体命中率高，部分原因是语料规模小、论文摘要/节选含与问题直接重叠的英文技术术语，且同主题的干扰笔记有限。这**不能**直接推出当前词法检索已足够；`cross_lingual` 的 Top1（0.7692）和 backup_recovery 的全漏（q24）说明当查询与目标语言/用词不一致时仍有明显缺口。是否需要语义检索或中英跨语言召回增强，应由 lead 结合更大语料和更多真实改写样本决定；本评测未改任何检索排序或产品代码。

## 运行

需要 Node.js 24+（本次使用 `v24.22.3`）。无需 `npm install`；在仓库根目录执行：

```sh
# 默认使用 target/debug/vein[.exe]；不存在时退回 cargo run -q -p vein-cli --
node scripts/eval-retrieval.mjs

# 用已有二进制跑基线（显式 --bin；路径自定）
node scripts/eval-retrieval.mjs --bin "<PATH_TO_b491699_vein[.exe]>" --run-name baseline

# 与已保存的基线对比（仅输出差异参考，不影响退出码）
node scripts/eval-retrieval.mjs --bin "<PATH_TO_VEIN>" --output-dir "<TEMP_OUTPUT_DIR>" \
  --compare-baseline tests/retrieval-eval/results/baseline-summary.json

# 查看帮助
node scripts/eval-retrieval.mjs --help
```

记录基线时实际使用的命令（本机快照路径不入库）：

```sh
node scripts/eval-retrieval.mjs --bin "<TEMP>/vein-eval-baseline/vein.exe" --run-name baseline
```

脚本行为：

1. 校验 `labels-freeze.json` 与 `questions.csv` 的 SHA-256、`manifest.json` 与语料正文哈希、目标合法性。
2. 探测二进制：`--version`；按 `search --help` / `create --help` 判断是否支持 `--json`。
   - **兼容性说明**：b491699 的 `vein search` **默认直接输出 JSON 且不接受 `--json`**（传了会报 unexpected argument），因此基线实际命令没有追加 `--json`；若二进制 help 声明支持 `--json`（后续 CLI 版本），脚本会自动追加。summary 的 `binary.search_json_flag_used` 记录实际行为。
3. 在系统临时目录创建隔离的 vault/cache/config（`init --timezone UTC`），逐篇导入 37 个受管笔记，检查 `create` 返回的默认有效信任/时效，并用默认过滤逐篇按标题检索确认可见（37/37）。这些可见性检查不计入 50 题指标。
4. 对每题真实调用 `vein --vault <tmp> --cache-dir <tmp> --config-dir <tmp> search "<question>" --limit 3 [--json]`，解析 JSON，记录 Top1/Top2/Top3 标题与路径、命中与排名、`total_matches`、省略计数、警告数、耗时。
5. 写入结果 CSV 与 summary JSON；默认清理临时 vault/cache/config（`--keep-temp` 可保留调试，`--output-dir` 可改输出目录）。
6. 成功完成（即使命中率低或对比基线回退）返回退出码 0；参数/输入/标注篡改/执行错误返回非零（当前实现为 2）。

基线运行时 `target/debug/vein.exe` 虽存在，但可能不是 b491699 快照，所以基线必须显式传 `--bin`。`--run-name baseline` 的产物固定为 `baseline-summary.json` 与 `baseline-questions.csv`；默认不带 `--run-name` 时生成 `eval-<UTC时间戳>-summary.json` / `-questions.csv`，避免覆盖历史结果。若固定 run name 已存在，脚本拒绝覆盖，除非显式 `--allow-overwrite-results`。

## 结果字段

`*-questions.csv` 列：

- 输入：`question_id, question, category, language_pattern, expected_targets, primary_target`
- 命中：`acceptable_target_count`、`hit_at_1`、`hit_at_3`（任一可接受目标是否在 Top1/Top3）、`recall_at_3`（该题可接受目标在 Top3 中的比例）、`primary_hit_at_1`、`primary_hit_at_3`（主目标）、`best_rank`、`primary_rank`（0=未在返回的前 3 命中）、`reciprocal_rank`、`primary_reciprocal_rank`、`matched_target`、`matched_is_primary`
- 前 3 明细：`top1_title`,`top1_path`,`top2_title`,`top2_path`,`top3_title`,`top3_path`
- 上下文：`results_returned`,`total_matches`,`omitted_expired`,`omitted_inactive`,`omitted_untrusted`,`warnings_count`,`latency_ms`

`*-summary.json` 包含：运行环境（Node、平台、架构、OS release、UTC 时区）、`vein --version` 输出与二进制 SHA-256、基线提交与运行时 git HEAD、标注 SHA-256/冻结时间、语料与问题计数、许可/范围分布、`metrics.overall`、`metrics.by_category`、`metrics.by_language_pattern`（均带分母、主目标/可接受目标两套计数，以及 `recall_at_3_macro`/`recall_at_3_micro`）、`setup`（导入与 37 项默认信任可见性校验）、逐题 `results`、以及可选的 `comparison_to_baseline`（汇总差异、类别差异、逐题变化与标签是否一致；仅参考、不设门槛）。

## 文件清单

```text
tests/retrieval-eval/
  README.md                      本说明
  SOURCES.md                     论文/项目笔记来源、许可证据与题目使用映射
  labels-freeze.json             标注 SHA-256、冻结时间、基线提交与分布
  questions.csv                  固定 50 题标注（UTF-8）
  corpus/manifest.json           37 篇笔记的元数据、来源、许可、正文 SHA-256
  corpus/paper-*.md              25 篇论文笔记（23 篇 CC BY 4.0 节选 + 2 篇仅摘要）
  corpus/project-*.md            12 篇 Vein 项目文档笔记
  results/baseline-summary.json  b491699 基线 summary（真实运行结果）
  results/baseline-questions.csv b491699 基线逐题结果
scripts/eval-retrieval.mjs        自包含评测脚本（Node 24 标准库）
```

## 文档同步要点（供 lead 写入顶层文档）

- 检索质量敏感能力已有固定评测集：`tests/retrieval-eval/`（25 篇真实论文 + 12 篇项目文档笔记、50 题、冻结标注 SHA-256 `e4401ebc…25a470`），基线仅参考、不是门槛。
- 基线（b491699 快照，`vein 0.1.0`，SHA-256 `08e4d36f…ee9ee8`）：Top1 47/50、Hit@3 49/50、MRR 0.9600；弱项为 `backup_recovery`（Hit@3 0.75）和跨语言 Top1（q11/q33 排第 2），q24 为纯中文查询命中英文摘要的漏召回。
- 运行入口：`node scripts/eval-retrieval.mjs [--bin <path>] [--output-dir <dir>] [--run-name <name>] [--compare-baseline <summary>]`；成功退出码不因命中率/基线差异而失败。
- 兼容注意：b491699 的 `vein search` 默认输出 JSON，不支持 `--json`；脚本按 `search --help` 自动决定是否追加 `--json`。
- 评测只读且临时建库，不提交索引/缓存；不改产品源码/排序逻辑；是否引入语义召回由后续质量评估决定。

## 风险与局限

- 只有 2 篇论文因许可仅保留摘要（且它们各自只有 1 个问题），摘要承载的信息有限；q24 的漏召回部分源于该摘要为英文且无共享中文词面。
- 25 篇论文中多数为 2024–2026 年较新预印本/会议论文；arXiv 元数据、许可声明或版本后续可能更新，本目录记录的是 2026-12-31 采集时的快照与证据。
- 项目文档笔记是基于仓库文档/源码人工整理，不是文档原文；已交叉核对，但若未来产品行为变化（错误码/权限/租约细节）需同步更新语料并重新冻结标注与基线。
- 50 题规模小、领域集中、题面与论文术语有可见词面重叠，整体高分不代表开放域检索能力；人工改写问题可能仍含出题者视角偏差。
- 脚本只在 Windows + Node 24 + b491699 快照上实际运行验证；路径/子进程处理按跨平台编写，但未在 Linux/macOS 实跑。`--json` 探测逻辑按 CLI help 文本判断，后续版本若改变输出格式或参数名需适配。
- 评测环境中的初始 `vein search` 调用会把索引对账计入每题耗时，但 `latency_ms` 仅作参考，不是性能基准；本次未评估排序改动。
