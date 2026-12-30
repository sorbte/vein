#!/usr/bin/env node
// Build and pack the lightweight Vein CLI preview package for the host OS.
//
//   node scripts/package-cli.mjs
//   node scripts/package-cli.mjs preview --dry-run
//   node scripts/package-cli.mjs --output-dir target/release-artifacts --checksums
//
// The package contains only the native `vein`/`vein.exe` binary, licenses, a
// generated README/install note, release.json and SHA256SUMS.txt. It does not
// need Tauri, the desktop application, WebView2 or a Node.js runtime. Preview
// versions come from release/preview.json and this script never edits version
// files, commits, pushes or publishes. Only preview builds are supported.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDir = path.join(root, "target");
const packageRoot = path.join(targetDir, "package", "cli", "preview");
const CHANNELS = new Set(["preview"]);
const LABELS = { preview: "Preview" };

function usage() {
  return [
    "Usage: node scripts/package-cli.mjs [preview] [--dry-run] [--output-dir <dir>] [--checksums]",
    "",
    "  preview           Build the preview CLI package from release/preview.json (default)",
    "  --dry-run         Validate the version and print output paths without building or writing files",
    "  --output-dir DIR  Copy the finished archive to DIR (and the optional checksum sidecar)",
    "  --checksums       Also write <archive>.sha256 next to the archive",
    "",
    "Only preview builds are allowed during development; production releases are disabled.",
    "The script runs `cargo build --release -p vein-cli --locked` and injects the preview",
    "version into the binary through VEIN_CLI_RELEASE_VERSION so `vein --version` matches",
    "release.json. On macOS it builds x86_64 and aarch64 binaries and combines them with lipo.",
  ].join("\n");
}

function fail(message) {
  console.error(`package-cli: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  let channel = null;
  let dryRun = false;
  let checksums = false;
  let outputDir = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--checksums") {
      checksums = true;
      continue;
    }
    if (arg === "--output-dir" || arg.startsWith("--output-dir=")) {
      const value = arg === "--output-dir" ? argv[++index] : arg.slice("--output-dir=".length);
      if (!value) fail("--output-dir 需要一个目录\n" + usage());
      if (outputDir && outputDir !== value) fail(`--output-dir 参数冲突：${outputDir} / ${value}`);
      outputDir = value;
      continue;
    }
    if (arg === "production" || arg === "stable" || arg === "release") {
      fail("Production releases are disabled during development; only preview builds are supported.");
    }
    if (CHANNELS.has(arg)) {
      if (channel && channel !== arg) fail(`渠道参数冲突：${channel} / ${arg}`);
      channel = arg;
      continue;
    }
    fail(`未知参数：${arg}\n${usage()}`);
  }
  channel ??= "preview";
  if (!CHANNELS.has(channel)) fail(`未知渠道：${channel}\n${usage()}`);
  return { channel, dryRun, checksums, outputDir };
}

function readRelease(channel) {
  const file = path.join(root, "release", `${channel}.json`);
  if (!fs.existsSync(file)) fail(`缺少渠道版本文件：${path.relative(root, file)}`);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`无法解析 ${path.relative(root, file)}：${error.message}`);
  }
  if (raw.channel !== channel) {
    fail(`${path.relative(root, file)} 的 channel 应为 "${channel}"，实际为 ${raw.channel}`);
  }
  const version = raw.version;
  if (typeof version !== "string") fail(`${path.relative(root, file)} 缺少字符串 version`);
  if (!/^\d+\.\d+\.\d+-preview\.[1-9]\d*$/.test(version)) {
    fail(`Preview version must look like x.y.z-preview.N (N is a positive integer; got ${version})`);
  }
  const objectKeys = Object.keys(raw).sort().join(",");
  if (objectKeys !== "channel,version") {
    fail(`${path.relative(root, file)} 只应包含 channel 与 version 两个字段`);
  }
  return { version, file };
}

function hostSpec() {
  if (process.platform === "win32" && process.arch === "x64") {
    return {
      platform: "windows-x64",
      osLabel: "Windows x64",
      platformKey: "windows",
      arch: "x64",
      target: "x86_64-pc-windows-msvc",
      binaryName: "vein.exe",
      archiveExt: ".zip",
      archiveKind: "zip",
      rustTargets: [],
    };
  }
  if (process.platform === "linux" && process.arch === "x64") {
    return {
      platform: "linux-x64",
      osLabel: "Linux x64",
      platformKey: "linux",
      arch: "x64",
      target: "x86_64-unknown-linux-gnu",
      binaryName: "vein",
      archiveExt: ".tar.gz",
      archiveKind: "tar.gz",
      rustTargets: [],
    };
  }
  if (process.platform === "darwin") {
    return {
      platform: "macos-universal",
      osLabel: "macOS universal (x86_64 + arm64)",
      platformKey: "macos",
      arch: "universal",
      target: "universal-apple-darwin",
      binaryName: "vein",
      archiveExt: ".tar.gz",
      archiveKind: "tar.gz",
      rustTargets: ["x86_64-apple-darwin", "aarch64-apple-darwin"],
    };
  }
  fail(`不支持的构建主机：${process.platform}/${process.arch}（支持 Windows x64、Linux x64 与 macOS）`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) fail(`无法启动 ${command}：${result.error.message}`);
  if (result.status !== 0) fail(`${command} 退出码 ${result.status ?? "unknown"}`);
}

function commandText(command, args) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
  });
}

function sourceState() {
  const commit = commandText("git", ["rev-parse", "HEAD"]);
  const status = commandText("git", ["status", "--porcelain"]);
  return {
    sourceCommit: commit.status === 0 ? commit.stdout.trim() : "unknown",
    sourceDirty: status.status === 0 ? Boolean(status.stdout.trim()) : null,
  };
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function walkFiles(directory, prefix = "") {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...walkFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) found.push(relative);
  }
  return found;
}

function checkRustTargets(spec) {
  if (spec.rustTargets.length === 0) return;
  const listed = commandText("rustup", ["target", "list", "--installed"]);
  if (listed.status !== 0) {
    fail(
      `无法确认 macOS 交叉目标；请先执行 rustup target add ${spec.rustTargets.join(" ")}（${listed.stderr.trim() || "rustup unavailable"}）`,
    );
  }
  const installed = new Set(listed.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const missing = spec.rustTargets.filter((target) => !installed.has(target));
  if (missing.length > 0) {
    fail(`缺少 macOS 构建目标：${missing.join(", ")}；请先执行 rustup target add ${missing.join(" ")}`);
  }
}

function verifyVersion(binary, version) {
  const result = commandText(binary, ["--version"]);
  if (result.status !== 0) {
    fail(`无法运行构建出的二进制以核对版本：${result.stderr?.trim() || "unknown error"}`);
  }
  const printed = result.stdout.trim();
  const expected = `vein ${version}`;
  if (printed !== expected) {
    fail(
      `构建产物版本不匹配：预期 "${expected}"，实际 "${printed}"（检查 VEIN_CLI_RELEASE_VERSION 注入与增量重建）`,
    );
  }
  console.log(`Verified binary version：${printed}`);
}

function buildBinaries(spec, version) {
  const env = {
    ...process.env,
    VEIN_CLI_RELEASE_VERSION: version,
    NO_COLOR: "1",
  };
  if (spec.rustTargets.length === 0) {
    const args = ["build", "--release", "-p", "vein-cli", "--locked"];
    console.log(`[1/4] 构建 Vein CLI ${version}（${spec.osLabel}）…`);
    run("cargo", args, { env });
    const built = path.join(targetDir, "release", spec.binaryName);
    if (!fs.existsSync(built)) fail(`构建成功但缺少产物：${path.relative(root, built)}`);
    verifyVersion(built, version);
    return built;
  }

  checkRustTargets(spec);
  console.log(`[1/4] 构建 Vein CLI ${version}（${spec.osLabel}）…`);
  const built = [];
  for (const target of spec.rustTargets) {
    run("cargo", ["build", "--release", "-p", "vein-cli", "--locked", "--target", target], { env });
    const binary = path.join(targetDir, target, "release", spec.binaryName);
    if (!fs.existsSync(binary)) fail(`构建成功但缺少产物：${path.relative(root, binary)}`);
    built.push(binary);
  }
  const buildTmp = path.join(targetDir, "tmp", "release-build");
  fs.mkdirSync(buildTmp, { recursive: true });
  const universal = path.join(buildTmp, "vein-universal");
  fs.rmSync(universal, { force: true });
  run("lipo", ["-create", ...built, "-output", universal]);
  if (!fs.existsSync(universal)) fail("lipo 未生成 universal 二进制");
  verifyVersion(universal, version);
  return universal;
}

function readme({ version, spec, builtAt, sourceCommit, sourceDirty }) {
  return [
    "Vein CLI · Preview",
    "",
    `Version: ${version}`,
    "Channel: preview (Preview)",
    `Platform: ${spec.osLabel}`,
    `Binary: ${spec.binaryName}`,
    `Built at: ${builtAt}`,
    `Source commit: ${sourceCommit}${sourceDirty ? " (working tree dirty)" : ""}`,
    "",
    "This is a lightweight preview CLI package, not a production release. Production releases are disabled during development.",
    "Version and archive naming come from release/preview.json; this package does not modify version files.",
    "The native binary needs neither the desktop app/Tauri/WebView2 nor a Node.js runtime.",
    "",
    "安装",
    `- 解压后保留 ${spec.binaryName}、LICENSE-MIT、LICENSE-APACHE、release.json 与 SHA256SUMS.txt。`,
    `- 将 ${spec.binaryName} 放到 PATH，或直接用绝对路径调用；包内校验值见 SHA256SUMS.txt。`,
    "- 预览产物未签名、未公证；macOS Gatekeeper 或 Windows SmartScreen 可能提示风险。",
    "",
    "快速开始（占位符请替换为真实路径）",
    "  vein --version",
    "  vein init --vault \"<ABSOLUTE_VAULT_PATH>\" --timezone UTC",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" doctor",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" list --json",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" folders list",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" setup --print",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" setup --client claude-desktop",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" config set-stdio --enabled true",
    "  vein --vault \"<ABSOLUTE_VAULT_PATH>\" secret export \"<ABSOLUTE_BACKUP_PATH>.veinkey\"",
    "",
    "AI 客户端接入",
    "- setup 默认写入 Claude Desktop 配置；--client 还支持 cursor、claude-code、vscode，以及只读预览的 codex。",
    "- codex 的 config.toml 不会被自动改写；使用 `vein setup --client codex --print` 生成 [mcp_servers.vein] 片段后手动合并，以保留注释与未知配置。",
    "- setup 写入当前可执行文件的绝对路径、mcp 子命令与 vault 绝对路径；显式传入 --config-dir/--cache-dir 时会一并写入 args。",
    "- setup 会启用当前 vault 的 stdio MCP 并保留既有 stdio 权限；新 vault 默认 create,modify，绝不隐式授予 delete/encrypt。",
    "- 需要只读或显式权限时使用 `--permissions read-only` / `--permissions create,modify`（或显式命名 delete/encrypt）。",
    "- --print 只把配置写到标准输出，不修改 vault 或客户端配置；合并写入会保留其他 MCP server 与未知配置，并在改动前备份为 <config>.bak。",
    "- setup 不写也不打印任何令牌或口令；stdio 服务只读取 vault 的 .vein/config.toml 与本地配置目录中的密钥库。",
    "",
    "笔记、文件夹与密钥恢复备份",
    "- `vein list [--folder NAME] [--kind KIND] [--tag TAG] [--status STATUS] [--archived] [--limit N] [--json]`：只读列出笔记，默认不含归档笔记。",
    "- `vein folders [list]`、`vein folders create NAME`、`vein folders delete NAME`：管理书库展示分组；删除只移除自定义分组记录，不修改仍归属该分组的笔记。",
    "- `vein secret export FILE [--force]` / `vein secret import FILE`：导出/导入 .veinkey 恢复备份；恢复口令只从 stdin 或隐藏终端输入读取（至少 12 个 Unicode 字符），不使用命令行参数或环境变量，也从不打印。导出默认不覆盖已有文件；Unix 上备份文件权限为 0600。",
    "- 导入先校验口令、格式与密钥包裹，再原子替换当前配置目录的密钥库，不改写笔记；口令错误或备份损坏不会破坏现有密钥库。",
    "",
    "校验与版本信息",
    "- release.json：机器可读的渠道、版本、平台、目标三元组、构建时间与源码提交。",
    "- SHA256SUMS.txt：包内文件校验值；GitHub Release 的 SHA256SUMS.txt（发布后）覆盖各平台资产。",
    "- 源码构建（不带发布注入）时 `vein --version` 显示 Cargo 包版本；正式打包构建会注入 preview 版本，因此本包的 `vein --version` 应与 release.json 的 version 一致。",
    "",
    "许可",
    "- Vein 以 MIT OR Apache-2.0 双许可发布；见 LICENSE-MIT 与 LICENSE-APACHE。",
    "",
  ].join("\n");
}

const { channel, dryRun, checksums, outputDir } = parseArgs(process.argv.slice(2));
const { version, file: versionFile } = readRelease(channel);
const spec = hostSpec();
const artifactName = `vein-cli-${version}-${spec.platform}`;
const archiveName = `${artifactName}${spec.archiveExt}`;
const staging = path.join(packageRoot, artifactName);
const archivePath = path.join(packageRoot, archiveName);
const outputDirectory = outputDir ? path.resolve(root, outputDir) : null;
const relative = (file) => path.relative(root, file).replaceAll("\\", "/");

console.log(`渠道：${channel}（${LABELS[channel]}）`);
console.log(`版本：${version}  ← ${relative(versionFile)}`);
console.log(`平台：${spec.platform}（${spec.osLabel}）`);
console.log(`产物：${relative(outputDirectory ? path.join(outputDirectory, archiveName) : archivePath)}`);
if (dryRun) {
  console.log("dry-run：只校验版本与参数，不构建、不写文件。");
  process.exit(0);
}

const started = Date.now();
const builtBinary = buildBinaries(spec, version);
console.log("[2/4] 整理 CLI 便携包与版本信息…");
if (!packageRoot.startsWith(path.join(targetDir, "package") + path.sep)) fail("输出目录越界");
fs.rmSync(staging, { recursive: true, force: true });
fs.rmSync(archivePath, { force: true });
fs.mkdirSync(staging, { recursive: true });
const stagedBinary = path.join(staging, spec.binaryName);
fs.copyFileSync(builtBinary, stagedBinary);
if (process.platform !== "win32") fs.chmodSync(stagedBinary, 0o755);
for (const license of ["LICENSE-MIT", "LICENSE-APACHE"]) {
  const source = path.join(root, license);
  if (!fs.existsSync(source)) fail(`缺少许可证文件：${license}`);
  fs.copyFileSync(source, path.join(staging, license));
}

const builtAt = new Date().toISOString();
const { sourceCommit, sourceDirty } = sourceState();
fs.writeFileSync(
  path.join(staging, "README.txt"),
  readme({ version, spec, builtAt, sourceCommit, sourceDirty }),
  "utf8",
);
fs.writeFileSync(
  path.join(staging, "release.json"),
  `${JSON.stringify(
    {
      schema: "vein.release/1",
      product: "Vein CLI",
      component: "cli",
      binary: spec.binaryName,
      channel,
      channelLabel: LABELS[channel],
      version,
      platform: spec.platformKey,
      arch: spec.arch,
      target: spec.target,
      builtAt,
      sourceCommit,
      sourceDirty,
    },
    null,
    2,
  )}\n`,
  "utf8",
);
const hashTargets = walkFiles(staging)
  .filter((name) => name !== "SHA256SUMS.txt")
  .sort();
const sums = hashTargets.map((name) => `${sha256(path.join(staging, name))}  ${name}`);
fs.writeFileSync(path.join(staging, "SHA256SUMS.txt"), `${sums.join("\n")}\n`, "utf8");

console.log("[3/4] 压缩 CLI 渠道包…");
if (spec.archiveKind === "zip") {
  run("tar.exe", ["-a", "-c", "-f", archivePath, "-C", packageRoot, artifactName]);
} else {
  run("tar", ["-czf", archivePath, "-C", packageRoot, artifactName], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}
if (!fs.existsSync(archivePath) || fs.statSync(archivePath).size === 0) {
  fail(`压缩包生成失败：${relative(archivePath)}`);
}
const archiveHash = sha256(archivePath);
const archiveSize = fs.statSync(archivePath).size;

console.log("[4/4] 输出与可选校验和…");
let deliveredArchive = archivePath;
let deliveredChecksum = null;
if (outputDirectory) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  deliveredArchive = path.join(outputDirectory, archiveName);
  fs.copyFileSync(archivePath, deliveredArchive);
  if (fs.statSync(deliveredArchive).size !== archiveSize) {
    fail(`复制到输出目录后大小不一致：${relative(deliveredArchive)}`);
  }
}
if (checksums) {
  const sidecarDir = path.dirname(deliveredArchive);
  deliveredChecksum = path.join(sidecarDir, `${archiveName}.sha256`);
  fs.writeFileSync(deliveredChecksum, `${archiveHash}  ${archiveName}\n`, "utf8");
}
console.log("");
console.log(`完成：${relative(staging)}${path.sep}`);
console.log(`归档：${relative(deliveredArchive)}（${archiveSize} 字节，${Math.max(0, Math.round((Date.now() - started) / 1000))} 秒）`);
console.log(`归档 SHA-256：${archiveHash}`);
if (deliveredChecksum) console.log(`校验和：${relative(deliveredChecksum)}`);
console.log(`二进制 SHA-256：${sha256(stagedBinary)}`);
