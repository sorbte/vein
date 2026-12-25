## 改动摘要

<!-- 说明解决了什么问题、为何采用当前方案。关联 issue 请使用 “Closes #...” 。 -->

## 验证

<!-- 列出实际运行过的命令与结果；不要只写“已测试”。 -->

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace --all-targets -- --test-threads=1`
- [ ] `cd crates/vein-desktop && pnpm typecheck && pnpm build && pnpm test:icons`
- [ ] 涉及桌面 UI 时运行 `pnpm test:ui:all`
- [ ] 行为或配置变化已同步文档与测试

## 风险与边界

<!-- 说明未验证的平台、已知限制或需要 reviewer 关注的点。 -->

## 检查清单

- [ ] 改动范围聚焦，未包含无关重构、生成物或本地环境信息
- [ ] 未提交令牌、私钥、真实笔记内容或个人路径
- [ ] 新增依赖、数据格式或公开接口变化已说明
