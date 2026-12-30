## 密钥库位置与层次

Vein 的可选加密秘密由程序侧 JSON 密钥库托管，密钥库不在 vault、Markdown、索引或 MCP 客户端配置中。每个 vault 的密钥库位于本机用户配置目录：`secrets/secrets-<blake3(canonical vault path) 前 32 位 hex>.json`。`--config-dir` / `VEIN_CONFIG_DIR` 可指定配置目录；桌面端与 stdio MCP 使用同一套目录与派生规则。移动 vault 路径会改变密钥库路径，不会自动迁移。

主密钥为 32 字节随机值，由程序生成；UI 不接受用户自定义密钥、不展示真实密钥、没有复制密钥按钮。Windows 上用当前用户 DPAPI 保护（固定附加熵），其他平台用同目录 `0600` 的随机设备密钥文件保护。每个秘密有独立随机的数据密钥（DEK），由主密钥包裹；JSON 中只保存受保护的主密钥与包裹后的 DEK、元数据，并用主密钥计算的 keyed BLAKE3 完整性字段做篡改校验。密钥库变更持有 vault 锁、校验后原子替换，Unix 权限为 `0600`。

## 行内密文与 Markdown

新式字段写作 `[显示文本](vein-secret:<base64url(紧凑 SecretBlock JSON)>)`，payload 是不带填充的 base64url，解码为 `{"v":1,"id":"sec_…","alg":"chacha20-poly1305","nonce":"…","ciphertext":"…"}`。加密使用 ChaCha20-Poly1305，AAD 绑定版本、id 与算法，不能把密文挪到另一个 id。显示文本必须单行、可为空、最多 160 个 Unicode 字符，不允许 CR/LF、其他控制字符或 U+2028/U+2029。旧式 `vein-secret` 围栏块继续兼容读取、解密与遮罩，不会被自动改写为新式字段；反引号行内代码中的同形文本只是字面示例，不参与提取/更新/清理。

全文索引、搜索片段、链接/图谱派生与 HTML 导出会先遮罩加密块：行内字段替换为显示文本，旧围栏遮罩为空行；因此索引与日志看不到密文 payload，也看不到误写进围栏的明文。原文 `vein_read` 的 `raw`/`body` 保留密文引用与显示文本。

## 主密钥轮换

桌面端「更换主密钥」或 `vein secret rotate` 生成新的随机主密钥，只用它重新包裹全部现有 DEK，更新指纹与 `rotated_at`，**不改写任何笔记的密文**。当前密钥库中的旧主密钥被替换；但旧密钥库文件、此前导出的恢复备份或复制的旧密文副本，作为独立副本仍可能解出旧值。轮换后建议重新导出恢复备份并妥善处理旧备份。

## 加密秘密工具与权限

全部五个秘密工具都需要端点启用 `encrypt`；`vein_secret_update` 还同时需要 `modify`。`vein_secret_list` 只返回密钥库状态与秘密元数据（`id`、`kind`、`label`、`created_at`、`updated_at`），不含策略、密钥、密文或明文。`vein_secret_encrypt` 输入单行 `display_text` 与 `plaintext`，只加密并登记，不写笔记、不返回密钥或明文；AI 必须把返回的完整 `field` 原样放进 `vein_create`/`vein_update` 正文。`vein_secret_update` 复用现有 DEK 与新 nonce，保持外层显示文本，先更新密钥库 `updated_at` 再按 revision 与租约写回笔记，两步不是同一事务：并发冲突或写笔记失败时不返回成功且不改变笔记正文，但 `updated_at` 可能已更新。`vein_secret_use` 仅支持 `http_request`，只接受 https 或回环 http，拒绝 userinfo/query/fragment 与编码路径穿越，不跟随重定向，响应上限 64 KiB，返回已知明文遮蔽后的响应，不返回密钥或明文；它没有每秘密 URL 白名单。`vein_secret_reveal` 没有程序侧策略门禁，只有用户在当前对话明确要求查看或允许返回明文时才应调用；一旦返回，明文进入上下文且无法撤回。

CLI 本地写入通过 `vein secret add <note-id> --display <显示文本>` 从 stdin 读取秘密值；`vein secret show <id>` 要求标准输入与输出均为交互终端并再次输入秘密 id 确认。`vein secret init` 初始化/显示密钥库状态，首次加密或 `vein secret add` 也会自动初始化。

## 来源

依据仓库 `docs/ARCHITECTURE.md`、`docs/MCP_CLIENT_SETUP.md`、`docs/USER_GUIDE.md`（基线提交 `b491699`）整理。
