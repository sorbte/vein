## 索引缓存布局

索引是派生缓存，可重建。当前索引格式为 `v2`，缓存根目录通常由 `--cache-dir` / `VEIN_CACHE_DIR` 覆盖（默认是用户缓存目录）；路径按 vault 规范路径的 BLAKE3 前 32 位十六进制分目录：

```text
<cache-root>/<blake3(canonical-vault-path) 前 32 位 hex>/v2/
  CURRENT                 # 原子替换的文本指针，指向当前 generation
  gen-<ULID>/
    tantivy/              # Tantivy 全文索引
    manifest.json         # path → {id, size, mtime_ns, revision}
    graph.json            # 解析后的链接/块/标题与链接图缓存
```

缓存不存在、版本不符或损坏时会在新 generation 构建，再原子切换 `CURRENT`，旧 generation 待清理。缓存路径随 vault 规范路径变化；移动 vault 后最多重新构建一次索引，不丢笔记。

## 索引锁与对账

每次 `search`、`doctor`、`graph`/反向链接或写入后尝试同步时，会把磁盘与 manifest 对比：`size`/`mtime_ns` 未变走快速跳过；变化则重新读取并比较内容哈希；新增/删除/变更路径在同一个 Tantivy 提交中 delete-term 后 add，再原子写 manifest。`doctor --check`（CLI `--check`）强制对每个 Markdown 计算哈希，用于不信任 mtime 的场景。

索引维护由 `<vault>/.vein/locks/index.lock` 串行化，不占用 vault 写锁（`doctor` 做一致扫描时固定 vault 锁，仅缓存对账阶段短暂取 `index.lock`）。搜索优先在 `index.lock` 空闲时完成对账再查询；若锁正被另一个搜索或维护操作占用，不排队等待：直接查询最近一次已提交的 generation，并在 `warnings` 中说明结果可能暂未包含本次更新期间的并发变更，稍后重试即可对账追平。候选来源仍会逐一重读校验。

## 写入与索引刷新

Markdown 提交成功并释放 vault 锁后，只在 `index.lock` 立即可用时尝试刷新索引，不排队等待 Tantivy 提交。拿不到锁或对账失败都不撤销 Markdown，写入结果带 `index_deferred` 警告，由后续 search/doctor/graph/backlinks 对账修复。

## 出现 INDEX_UNAVAILABLE 或缓存损坏

`INDEX_UNAVAILABLE` 表示派生索引缺失、损坏或被占用且无法完成重建（CLI 退出码 `8`，MCP 标记 `retryable: true`）。先重试；仍失败可运行 `vein reindex` 强制重建派生索引缓存，或运行 `vein doctor --check` 检查健康。重建只改派生缓存，不改写 Markdown；索引缓存也无需备份，删除后可从 Markdown 重建。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/ERROR_CODES.md`、`docs/USER_GUIDE.md`（基线提交 `b491699`）整理。
