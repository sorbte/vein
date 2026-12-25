# 参与贡献

感谢你愿意参与知脉（Vein）。本文说明如何报告问题、提交改动以及需要遵守的工程约定。项目当前处于公开体验版阶段，接口、数据格式和界面都可能继续调整；请在改动前先阅读相关文档。

## 开始之前

- 较大的功能、数据格式、MCP 接口或架构改动，请先在 [GitHub Issues](https://github.com/sorbte/vein/issues) 描述动机与方案，确认方向后再投入实现。
- 安全漏洞不要通过公开 Issue 或 Pull Request 报告，请按 [SECURITY.md](SECURITY.md) 私下提交。
- 参与项目即表示你同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 使用 AI 编程助手时，请同时阅读仓库中的 [AGENTS.md](AGENTS.md)，并对生成的代码、测试与文档自行核实。

## 开发环境与验证

完整的工具链版本、Tauri 系统依赖和故障排查见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。仓库根目录没有前端 `package.json`，前端命令需要在 `crates/vein-desktop` 下执行。

```sh
# Rust（仓库根目录）
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets -- --test-threads=1

# 前端（crates/vein-desktop）
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test:icons
pnpm test:ui:all
```

`pnpm test:ui:all` 会启动 Vite 并依次运行真实浏览器的 UI 回归套件，需要本机可用的 Chrome、Chromium 或 Edge；也可用 `VEIN_BROWSER` 指向浏览器可执行文件。这些套件验证的是浏览器中的前端页面，不等同于打包后的原生窗口验收。提交前请至少运行与改动直接相关的测试；在说明中如实列出运行过的命令、平台和结果，未运行的测试不要写成已通过。

## 改动原则

- **Markdown 是唯一真源。** 索引、链接图谱、反向链接和巡检结果都是可重建的派生数据；不要新增一个不可重建的知识库副本。
- **不静默覆盖。** 写入必须遵守 vault 锁、`expected_revision` 和原子替换；保留未知的 frontmatter 字段与原有换行风格。删除是永久删除，没有回收站。
- **MCP 默认关闭，HTTP/HTTPS 默认只读。** 不要放宽这些默认值（stdio 启用后的默认读写模式不得扩展到 HTTP/HTTPS），不要在日志、错误或仓库中暴露访问令牌、TLS 私钥或用户笔记内容。
- **信任与时效不是安全沙箱。** 它们用于记录核实、来源与评审结果，不是防提示注入的硬边界；安全相关改动请同时更新 [SECURITY.md](SECURITY.md) 和 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
- **界面与数据语义一致。** 修改块编辑、阅读、图谱、设置或运行时行为时，补充对应的自动化测试，并同步更新用户文档。
- **改动保持聚焦。** 不做无关重构或格式化，不提交构建产物、缓存、个人配置、真实笔记或含本机路径/用户名的截图。
- **文档同步。** 功能、命令、配置项或限制变化时，更新受影响文档与 [CHANGELOG.md](CHANGELOG.md)。不要把内部流水账、个人会话记录或过期的旧契约重新加入当前文档树。

## 提交 Pull Request

1. 从一个清晰、聚焦的分支提交改动。
2. 在描述中说明改了什么、为什么需要、关联的 Issue、测试过的平台与命令及结果。
3. 涉及界面的改动请附上可复查的截图；涉及数据或接口的变化请说明兼容性和迁移影响。
4. 保持测试真实、可复现；修复缺陷时尽量先添加能复现问题的回归测试。
5. 草稿 PR 可以尽早获得反馈，但请先确保本地构建与相关测试通过再请求合并。

## 许可证与贡献授权

本项目以 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双许可证发布，SPDX 标识为 `MIT OR Apache-2.0`，版权署名为 **Vein contributors**。除非你在提交中明确声明其他条款，否则你的贡献将按相同的双许可证授权；当前不要求单独签署 CLA。

提交贡献前，请确认你有权按上述许可证提交相关内容，并保留第三方代码或许可证所需的署名与声明。

## 文档与支持

- 文档总入口：[docs/README.md](docs/README.md)
- 使用说明：[docs/USER_GUIDE.md](docs/USER_GUIDE.md)
- 获取支持：[SUPPORT.md](SUPPORT.md)
- 安全报告：[SECURITY.md](SECURITY.md)
