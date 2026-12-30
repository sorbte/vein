## 升级前备份什么

升级前请复制整个 vault 中的 Markdown 文件、附件与 `.vein/config.toml`。这三类是恢复笔记库所需的主要数据；`assets/` 等附件也随 vault 保留。

以下运行时状态不需要备份，也不应与其他设备同步：

- `.vein/locks/`（跨进程 vault 与索引锁）；
- `.vein/leases/`（任务租约与撤销标记）；
- `.vein/idempotency/`（幂等记录）。

索引缓存无需备份：它可以从 Markdown 重建，删除后最多重新构建一次。缓存默认在用户缓存目录，不在 vault 中；可用 `--cache-dir` / `VEIN_CACHE_DIR` 覆盖。

## 桌面配置与密钥库

独立保存的桌面配置目录包含本机设置、HTTP/HTTPS Bearer 令牌与 TLS 私钥，若备份请妥善保护，不要同步、提交或截图分享；它们不在 vault 中。加密秘密的密钥库同样不在 vault 中，位于用户配置目录的 `secrets/secrets-<vault 路径哈希>.json`。**只备份笔记不能恢复加密秘密**；如需跨机/重装/移动 vault 后解密，需使用桌面端「设置 → 加密密钥」导出的 `.veinkey` 恢复备份并记住恢复口令；恢复口令丢失或没有备份将无法恢复。移动 vault 路径前应先导出备份，因为派生密钥库路径随 vault 规范路径变化。

## 删除与恢复边界

Vein 没有内置版本历史或回收站（当前范围明确不含这两项）。误删笔记只能检查外部备份、版本控制或云盘旧版本；归档不是删除，可在归档管理中取消归档。普通 vault 是本地明文，应用不提供端到端加密；磁盘加密、系统账户隔离和备份加密由用户负责。应用内更新只下载与校验，不自动安装或重启。

## 来源

依据仓库 `docs/USER_GUIDE.md`、`docs/ARCHITECTURE.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/RELEASE.md`（基线提交 `b491699`）整理。
