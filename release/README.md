# 发布说明

Vein 使用独立的预览渠道版本源。当前公开体验版为 **`0.1.0-preview.7`**，由 [`preview.json`](preview.json) 唯一维护；[`production.json`](production.json) 只保留稳定版基线，尚未用于公开发布。

## 版本规则

| 渠道 | 唯一版本源 | 版本格式 | 发布方式 |
|---|---|---|---|
| `preview` 预览版 | `release/preview.json` | `主.次.修-preview.构建号`，构建号为正整数 | 推送版本标签 `v<version>`（如 `v0.1.0-preview.7`）触发 GitHub Pre-release |
| `production` 稳定版 | `release/production.json` | 纯 `主.次.修` | 当前仅保留版本基线；发布前需单独评审并补充稳定版流水线 |

`Cargo.toml`、`package.json` 与 `tauri.conf.json` 中的 `0.1.0` 是开发基线。发布构建通过 `VEIN_APP_VERSION` 与 `VEIN_RELEASE_CHANNEL` 注入实际版本与渠道，普通 `cargo build` / `cargo test` 仍报告 `development`。

`node scripts/release-meta.mjs` 会校验 `release/preview.json` 的渠道与 SemVer 格式；在标签构建中还会校验标签与版本完全一致，不一致时直接失败。

## 多端体验版流水线

`.github/workflows/release.yml` 在 `v*` 标签推送时执行，也支持在任意分支通过 `workflow_dispatch` 手动演练。手动演练只构建并保存临时 Actions artifacts，不会创建 GitHub Release；只有标签引用才会进入 `publish` 作业。

1. `prepare` 校验版本与标签。
2. `build` 在原生 runner 上并行构建：
   - `windows-latest`：x64 NSIS 安装器（`.exe`）。
   - `ubuntu-22.04`：x64 Debian/Ubuntu 安装包（`.deb`）。
   - `macos-latest`：Intel + Apple Silicon 通用应用镜像（`.dmg`）。
3. `publish` 下载全部产物，生成 `SHA256SUMS.txt`，创建或更新 GitHub Pre-release 并上传。

`scripts/build-release.mjs` 负责本机构建与统一命名，产物输出到 `target/release-artifacts/`（已被忽略）：

```text
vein-<version>-windows-x64-setup.exe
vein-<version>-linux-x64.deb
vein-<version>-macos-universal.dmg
```

该脚本设置 `VEIN_APP_VERSION` / `VEIN_RELEASE_CHANNEL=preview`，用 `release/preview.json` 覆盖 Tauri 构建版本，不修改任何版本文件。GitHub Release 正文来自 [`release/notes/preview.md`](notes/preview.md)。

### 本地演练

在对应系统安装好 Rust、Node.js 24、pnpm 11.21.0、Tauri 2 系统依赖以及对应打包工具后：

```sh
cd crates/vein-desktop
pnpm install --frozen-lockfile
cd ../..
node scripts/build-release.mjs
```

Windows 上仍可使用遗留的便携 zip 命令（不生成安装器）：

```powershell
node scripts/package-desktop.mjs preview
```

输出位于 `target/package/preview/`，包内包含 `README.txt`、`release.json`、`SHA256SUMS.txt`、品牌 SVG 与可执行文件。

## 签名与预览版边界

- 当前预览产物**未进行代码签名、公证或自动更新**；Windows SmartScreen 与 macOS Gatekeeper 可能提示风险，相关内容写入发布说明。
- 安装包只包含对应平台与架构的产物；macOS 通用镜像同时支持 Intel 与 Apple Silicon，不意味着移动端或浏览器版本。
- 发布前必须通过 `.github/workflows/ci.yml` 的三平台 Rust 检查、前端检查与三平台真实浏览器回归，并由标签流水线完成三端原生构建。
- 发布后从 GitHub Release 重新下载资产并核对 `SHA256SUMS.txt`，不要把本地产物或未完成构建的临时 artifact 当作发布结果。
