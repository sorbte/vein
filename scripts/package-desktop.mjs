#!/usr/bin/env node
// Build and pack one desktop release channel on Windows x64.
//
//   node scripts/package-desktop.mjs preview
//   node scripts/package-desktop.mjs production
//   node scripts/package-desktop.mjs production --dry-run
//
// Release versions live in release/preview.json and release/production.json.
// The script never edits those files: bump one channel without touching the
// other, then run the matching command. Preview builds must use
// "<major>.<minor>.<patch>-preview.<build>"; production builds must be a
// plain "<major>.<minor>.<patch>" version.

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
const CHANNELS = new Set(["preview", "production"]);
const LABELS = { preview: "预览版", production: "生产版" };
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function usage() {
  return [
    "用法: node scripts/package-desktop.mjs <preview|production> [--dry-run]",
    "",
    "  preview     使用 release/preview.json 构建 Windows x64 预览版 zip（默认）",
    "  production  使用 release/production.json 构建 Windows x64 生产版 zip",
    "  --dry-run   只校验版本并显示将生成的产物，不构建、不写文件",
    "",
    "版本号由所选渠道文件独立维护；本脚本不会修改任何渠道版本文件。",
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
  const match = SEMVER.exec(version);
  if (!match) fail(`${path.relative(root, file)} 的 version 不是合法 SemVer：${version}`);
  if (match[5]) {
    fail(`${channel} 渠道版本不允许 +build 元数据（当前：${version}）`);
  }
  const prerelease = match[4] ?? "";
  if (channel === "preview") {
    if (!/^preview\.[1-9]\d*$/.test(prerelease)) {
      fail(`预览版版本必须形如 x.y.z-preview.N（N 为正整数；当前：${version}）`);
    }
  } else if (prerelease) {
    fail(`生产版版本不能带预发布后缀（当前：${version}）`);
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
  const previewNote =
    channel === "preview"
      ? "本包是预览版，不代表生产发布；生产版使用独立版本号与独立构建入口。"
      : "本包是生产版；预览版使用独立版本号与独立构建入口。";
  return [
    `知脉 Vein 桌面端 · ${label}`,
    "",
    `版本：${version}`,
    `渠道：${channel}（${label}）`,
    "平台：Windows x64",
    `构建时间：${builtAt}`,
    `源码版本：${sourceCommit}${sourceDirty ? "（含未提交工作区改动）" : ""}`,
    "",
    previewNote,
    "渠道版本号来自 release/" + channel + ".json，构建脚本不会修改另一渠道的版本。",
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
    "- 客户端应用图标、窗口图标与系统托盘：白底柔光圆角托板配墨黑标志，在深浅任务栏上都清晰。",
    "- 应用内品牌位一律使用单色标志：启动屏、组件库页眉等在浅色界面用墨黑，深色界面用纸白反白。",
    "- 彩色定稿仅作品牌素材保留，当前不用于界面品牌位、客户端图标或系统托盘。",
    "- 墨黑标志同时用于客户端图标（白底墨黑）、浅底单色标记与单色印刷；母版仅作精修高光渐变源素材，不用于界面标识。",
    "- brand/ 随包提供彩色、墨黑、纸白三套 SVG、白底墨黑应用图标与精修母版。",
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
  "vein-logo-black.svg",
  "vein-logo-white.svg",
  "vein-logo-master.svg",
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
        product: "知脉 Vein",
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
