## stdio 传输

stdio 默认关闭。启用后默认授予「创建」「修改」权限，不授予「删除」或「加密」。stdio 关闭时执行 `vein mcp` 会以非零状态退出并在 stderr 报错，stdout 不输出协议响应。启用后由 AI 客户端按会话启动，进程随 stdin EOF 退出，不需要桌面应用或后台服务。

MCP 消息是按行分隔的 JSON-RPC 2.0：**stdout 只承载协议响应，诊断信息写入 stderr**，因此日志不能混入 stdout。当前 stdio 与 HTTP/HTTPS 共享 16 个 `vein_*` 工具，支持协议版本 `2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25`（优先回报 `2025-11-25`）。`initialize` 除 `instructions` 外声明 `prompts` 能力，`prompts/list` 列出 `skill`，`prompts/get` 返回 `/skill` 指令说明与构建时嵌入的 `skills/vein-knowledge/SKILL.md` 正文，不写数据也不检查写权限。

## HTTP / HTTPS 传输

HTTP 与 HTTPS 是两个独立端点，由桌面应用托管，默认均关闭；各自开启后默认不授予任何权限（只读）。没有独立的 `vein mcp --http` 前台命令。HTTP 默认监听 `127.0.0.1:8790`，HTTPS 默认 `127.0.0.1:8843`，路径均为 `/mcp`。每个端点有自己的 Bearer 令牌、权限、监听地址与端口；**一个端点的令牌不能访问另一个端点**（返回 `401`），轮换令牌后旧令牌立即失效。

HTTP 请求要求 `POST /mcp`、`Content-Type: application/json`、`Accept: application/json` 与 `Authorization: Bearer <TOKEN>`。当前传输是无状态 Streamable HTTP 子集：不签发 `Mcp-Session-Id`，不提供 GET SSE 服务器推送，不支持 DELETE 会话终止（GET/DELETE 返回 `405` 与 `Allow: POST`）；通知或无 id 的消息返回 `202` 空体，需要响应的请求成功时返回 `200 application/json`；请求体上限 2 MiB，缺少或错误的 Bearer 令牌返回 `401` 与 `WWW-Authenticate: Bearer`，令牌比较使用常量时间实现。

## 网络与 TLS 边界

明文 HTTP 只允许绑定回环地址（`127.0.0.0/8`、`localhost`、`::1` 及回环 IPv4 映射地址）；非回环访问必须使用 HTTPS，不存在「允许非回环明文 HTTP」或「受信代理确认」开关。HTTPS 可绑定任意可绑定地址，但必须携带有效 TLS 公钥/私钥；首次启用且未配置证书时会自动生成自签名证书（SAN 为 `localhost`、`127.0.0.1`、`::1`）。HTTP 与 HTTPS 同时启用时不能使用相同的监听地址与端口。令牌与 TLS 材料保存在本机桌面配置目录的 `desktop-settings.toml`（不在 vault 中），是明文文件，不要同步、提交或截图分享。

## 来源

依据仓库 `docs/MCP_CLIENT_SETUP.md`、`docs/ARCHITECTURE.md`、`docs/USER_GUIDE.md`（基线提交 `b491699`）整理。
