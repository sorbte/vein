#!/usr/bin/env node
// Build and pack the Windows x64 desktop preview.
//
//   node scripts/package-desktop.mjs
//   node scripts/package-desktop.mjs preview --dry-run
//
// Preview versions live in release/preview.json and must use
// "<major>.<minor>.<patch>-preview.<build>". The script never edits version
// files. Production/stable releases are disabled while Vein is in development.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = path.join(root, "crates", "vein-desktop");
const targetDir = path.join(root, "target");
const releaseOut = path.join(targetDir, "package");
const binaryName = "vein-desktop.exe";
const loaderName = "WebView2Loader.dll";
const CHANNELS = new Set(["preview"]);
const LABELS = { preview: "Preview" };

function usage() {
  return [
    "Usage: node scripts/package-desktop.mjs [preview] [--dry-run]",
    "",
    "  preview     Build the Windows x64 preview zip from release/preview.json (default)",
    "  --dry-run   Validate the version and print output paths without building or writing files",
    "",
    "Only preview builds are allowed during development; production releases are disabled.",
  ].join("\n");
}

function fail(message) {
  console.error(`package-desktop: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  let channel = null;
  let dryRun = false;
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
    if (arg === "production" || arg === "stable" || arg === "release") {
      fail("Production releases are disabled during development; only preview builds are supported.");
    }
    if (arg === "--channel" || arg.startsWith("--channel=")) {
      const value = arg === "--channel" ? argv[++index] : arg.slice("--channel=".length);
      if (!value) fail("--channel 需要一个值\n" + usage());
      if (channel && channel !== value) fail(`渠道参数冲突：${channel} / ${value}`);
      channel = value;
      continue;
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
  return { channel, dryRun };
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
    fail(`${path.relative(root, file)} 的 channel 应为 "${channel}"，实际为 "${raw.channel}"`);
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

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) fail(`无法启动 ${command}：${result.error.message}`);
  if (result.status !== 0) {
    fail(`${command} 退出码 ${result.status ?? "unknown"}`);
  }
}

function runPnpm(args, env) {
  if (process.platform === "win32") {
    // Node 24 rejects spawning .cmd directly without a shell. Build a fixed
    // command line from script-controlled arguments and let cmd.exe run it.
    const quote = (value) =>
      /[\s"&|<>()^]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const line = ["pnpm", ...args].map(quote).join(" ");
    run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line], {
      cwd: desktopDir,
      env,
    });
    return;
  }
  run("pnpm", args, { cwd: desktopDir, env });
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

function sourceState() {
  const commit = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: root,
    encoding: "utf8",
  });
  return {
    sourceCommit: commit.status === 0 ? commit.stdout.trim() : "unknown",
    sourceDirty: status.status === 0 ? Boolean(status.stdout.trim()) : null,
  };
}

function readme({ channel, version, builtAt, sourceCommit, sourceDirty }) {
  const label = LABELS[channel];
  return [
    `Vein Desktop · ${label}`,
    "",
    `Version: ${version}`,
    `Channel: ${channel} (${label})`,
    "Platform: Windows x64",
    `Built at: ${builtAt}`,
    `Source commit: ${sourceCommit}${sourceDirty ? " (working tree dirty)" : ""}`,
    "",
    "This is a preview build, not a production release. Production releases are disabled during development.",
    "Version source: release/" + channel + ".json (this script does not modify version files).",
    "",
    "启动",
    `- 保持 ${binaryName} 与 ${loaderName} 同目录，双击 ${binaryName}。`,
    "- 需要系统已安装 Microsoft Edge WebView2 Runtime。",
    `- 标识文件位于 brand/；SHA-256 校验值见 SHA256SUMS.txt，机器可读元数据见 release.json。`,
    "",
    "首次启动",
    "- 全新的知识库首次打开时只自动创建一篇「入门笔记」并直接打开；正文保存在本地 Markdown，可像普通笔记一样编辑与归档。",
    "- 不需要时，从笔记的「⋯」菜单归档，再到「归档」中确认永久删除；删除后不会自动重建。已使用过的知识库不会被补写入门笔记。",
    "",
    "标识使用",
    "- 客户端应用图标、窗口图标、浏览器页签图标与系统托盘：白底柔光圆角托板配彩色新标志，在深浅任务栏上都清晰。",
    "- 应用内品牌位一律使用彩色新主标志：启动屏、组件库页眉、关于菜单与标识规范页保持原色，浅色与深色界面共用同一份彩色母版。",
    "- 标识以蓝紫渐变的折叠带构成 V 形；不重绘、不改色、不拉伸，展示时保留约 1.20:1 的原始宽高比。",
    "- 旧墨黑、纸白、旧彩色与精修母版文件已移除；品牌规范与使用边界见 design/vein-editor/logo/vein/README.md。",
    "- brand/ 随包提供彩色主标志 SVG（vein-logo-color.svg）与白底圆角托板应用图标 SVG（vein-app-icon.svg）。",
    "",
  ].join("\n");
}

const { channel, dryRun } = parseArgs(process.argv.slice(2));
const { version, file: versionFile } = readRelease(channel);
const artifactName = `vein-desktop-${version}-windows-x64`;
const channelOut = path.join(releaseOut, channel);
const staging = path.join(channelOut, artifactName);
const zipPath = path.join(channelOut, `${artifactName}.zip`);
const relative = (file) => path.relative(root, file).replaceAll("\\", "/");

console.log(`渠道：${channel}（${LABELS[channel]}）`);
console.log(`版本：${version}  ← ${relative(versionFile)}`);
console.log(`产物：${relative(zipPath)}`);
if (dryRun) {
  console.log("dry-run：只校验版本，不构建、不写文件。");
  process.exit(0);
}

if (process.platform !== "win32" || process.arch !== "x64") {
  fail("当前打包脚本只支持 Windows x64（目标为 x86_64-pc-windows-msvc）。");
}

const startedAt = Date.now();
const buildTmp = path.join(targetDir, "tmp", "release-build");
fs.mkdirSync(buildTmp, { recursive: true });
const overridePath = path.join(buildTmp, `tauri.conf.${channel}.json`);
fs.writeFileSync(overridePath, `${JSON.stringify({ version }, null, 2)}\n`, "utf8");

console.log(`[1/3] 构建 ${LABELS[channel]} ${version}（Tauri release，无安装器）…`);
runPnpm(["exec", "tauri", "build", "--no-bundle", "--config", overridePath], {
  ...process.env,
  VEIN_APP_VERSION: version,
  VEIN_RELEASE_CHANNEL: channel,
});

const builtBinary = path.join(targetDir, "release", binaryName);
const builtLoader = path.join(targetDir, "release", loaderName);
for (const file of [builtBinary, builtLoader]) {
  if (!fs.existsSync(file)) fail(`构建成功但缺少产物：${relative(file)}`);
}
// The exe is linked by this build. WebView2Loader.dll is a static Tauri
// support file that Cargo only copies when missing, so it is intentionally
// not required to carry a fresh timestamp.
if (fs.statSync(builtBinary).mtimeMs < startedAt - 2000) {
  fail(`构建产物未被本次构建刷新：${relative(builtBinary)}`);
}

console.log(`[2/3] 整理便携包与渠道元数据…`);
if (!channelOut.startsWith(releaseOut + path.sep)) fail("输出目录越界");
fs.rmSync(staging, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(staging, { recursive: true });
fs.copyFileSync(builtBinary, path.join(staging, binaryName));
fs.copyFileSync(builtLoader, path.join(staging, loaderName));
const brandSource = path.join(desktopDir, "public", "brand");
fs.mkdirSync(path.join(staging, "brand"), { recursive: true });
for (const fileName of [
  "vein-logo-color.svg",
  "vein-app-icon.svg",
]) {
  const source = path.join(brandSource, fileName);
  if (!fs.existsSync(source)) fail(`缺少品牌资源：${relative(source)}`);
  fs.copyFileSync(source, path.join(staging, "brand", fileName));
}

const builtAt = new Date().toISOString();
const { sourceCommit, sourceDirty } = sourceState();
fs.writeFileSync(
  path.join(staging, "README.txt"),
  readme({ channel, version, builtAt, sourceCommit, sourceDirty }),
  "utf8",
);
fs.writeFileSync(
  path.join(staging, "release.json"),
  `${
    JSON.stringify(
      {
        schema: "vein.release/1",
        product: "Vein",
        binary: binaryName,
        channel,
        channelLabel: LABELS[channel],
        version,
        platform: "windows",
        arch: "x64",
        target: "x86_64-pc-windows-msvc",
        builtAt,
        sourceCommit,
        sourceDirty,
      },
      null,
      2,
    )
  }\n`,
  "utf8",
);

const hashTargets = walkFiles(staging)
  .filter((name) => name !== "SHA256SUMS.txt")
  .sort();
const sums = hashTargets.map((name) => `${sha256(path.join(staging, name))}  ${name}`);
fs.writeFileSync(path.join(staging, "SHA256SUMS.txt"), `${sums.join("\n")}\n`, "utf8");

console.log(`[3/3] 压缩渠道包…`);
if (process.platform === "win32") {
  run("tar.exe", ["-a", "-c", "-f", zipPath, "-C", channelOut, artifactName], { cwd: root });
} else {
  run("zip", ["-r", zipPath, artifactName], { cwd: channelOut });
}
if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size === 0) {
  fail(`压缩包生成失败：${relative(zipPath)}`);
}
console.log("");
console.log(`完成：${relative(staging)}${path.sep}`);
console.log(`压缩包：${relative(zipPath)}（${fs.statSync(zipPath).size} 字节）`);
console.log(`ZIP SHA-256：${sha256(zipPath)}`);
console.log(`EXE SHA-256：${sha256(path.join(staging, binaryName))}`);
