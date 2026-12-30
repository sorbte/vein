#!/usr/bin/env node
// Smoke-test a packaged lightweight CLI preview archive on the host OS.
//
//   node scripts/smoke-cli.mjs
//   node scripts/smoke-cli.mjs --archive target/release-artifacts/vein-cli-<version>-<platform>.zip
//
// The script extracts the archive into a temporary directory, verifies the
// package contains only CLI files (no desktop binary or runtime libraries),
// checks SHA256SUMS.txt/release.json, and runs `--version`, `--help`, `init`,
// `doctor`, `config`, `list`, `folders`, `secret list` and `setup` against a
// disposable vault outside the repository.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  return [
    "Usage: node scripts/smoke-cli.mjs [--archive <path>]",
    "",
    "Without --archive, the script uses the preview version from release/preview.json",
    "and the archive built for this host under target/package/cli/preview (or a",
    "single matching vein-cli-* archive in target/release-artifacts).",
  ].join("\n");
}

function fail(message) {
  console.error(`smoke-cli: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  let archive = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--archive") {
      const value = argv[++index];
      if (!value) fail("--archive 需要一个路径");
      archive = value;
      continue;
    }
    if (arg.startsWith("--archive=")) {
      archive = arg.slice("--archive=".length);
      if (!archive) fail("--archive 需要一个路径");
      continue;
    }
    fail(`未知参数：${arg}\n${usage()}`);
  }
  return { archive };
}

function hostSpec() {
  if (process.platform === "win32" && process.arch === "x64") {
    return { platform: "windows-x64", binaryName: "vein.exe", ext: ".zip" };
  }
  if (process.platform === "linux" && process.arch === "x64") {
    return { platform: "linux-x64", binaryName: "vein", ext: ".tar.gz" };
  }
  if (process.platform === "darwin") {
    return { platform: "macos-universal", binaryName: "vein", ext: ".tar.gz" };
  }
  fail(`不支持的冒烟测试主机：${process.platform}/${process.arch}`);
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// Windows temp paths can arrive through an 8.3 alias or with a different
// drive/component casing. Resolve both sides and compare case-insensitively
// there; POSIX keeps the exact path comparison.
function canonicalForCompare(file) {
  const resolved = path.resolve(file);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function samePath(left, right) {
  const a = canonicalForCompare(left);
  const b = canonicalForCompare(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function walkFiles(directory, prefix = "") {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...walkFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) found.push(relative);
    else found.push(`${relative} (non-regular entry)`);
  }
  return found;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    timeout: 120000,
    env: { ...process.env, NO_COLOR: "1", ...(options.env ?? {}) },
  });
  if (result.error) fail(`无法运行 ${command} ${args.join(" ")}：${result.error.message}`);
  if (result.status !== 0) {
    fail(
      `${command} ${args.join(" ")} 失败（退出码 ${result.status ?? "unknown"}）：\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  return result.stdout;
}

function runJson(binary, args, label) {
  const stdout = run(binary, args);
  try {
    return JSON.parse(stdout);
  } catch (error) {
    fail(`${label} 未输出有效 JSON：${error.message}\nstdout: ${stdout}`);
  }
}

const { archive: archiveArg } = parseArgs(process.argv.slice(2));
const versionFile = path.join(root, "release", "preview.json");
const release = JSON.parse(fs.readFileSync(versionFile, "utf8"));
if (release.channel !== "preview" || !/^\d+\.\d+\.\d+-preview\.[1-9]\d*$/.test(release.version ?? "")) {
  fail(`release/preview.json 不是有效的 preview 版本：${release.version}`);
}
const version = release.version;
const spec = hostSpec();
const archiveName = `vein-cli-${version}-${spec.platform}${spec.ext}`;

let archivePath;
if (archiveArg) {
  archivePath = path.resolve(process.cwd(), archiveArg);
} else {
  const packaged = path.join(root, "target", "package", "cli", "preview", archiveName);
  const delivered = path.join(root, "target", "release-artifacts", archiveName);
  if (fs.existsSync(packaged)) archivePath = packaged;
  else if (fs.existsSync(delivered)) archivePath = delivered;
  else fail(`找不到 CLI 压缩包：${path.relative(root, packaged)}（先运行 node scripts/package-cli.mjs）`);
}
if (!fs.existsSync(archivePath) || !fs.statSync(archivePath).isFile()) {
  fail(`CLI 压缩包不存在：${archivePath}`);
}
if (!archivePath.endsWith(spec.ext)) {
  fail(`压缩包扩展名与主机不匹配：${path.basename(archivePath)}（预期 ${spec.ext}）`);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "vein-cli-smoke-"));
try {
  console.log(`Smoke testing ${path.basename(archivePath)} (version ${version}, ${spec.platform})…`);
  const extractDir = path.join(workDir, "extract");
  fs.mkdirSync(extractDir, { recursive: true });
  if (spec.ext === ".zip") {
    run("tar.exe", ["-xf", archivePath, "-C", extractDir]);
  } else {
    run("tar", ["-xzf", archivePath, "-C", extractDir], { env: { COPYFILE_DISABLE: "1" } });
  }

  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isDirectory()) {
    fail(`压缩包顶层应只有单个产品目录，实际：${entries.map((entry) => entry.name).join(", ")}`);
  }
  const packageDir = path.join(extractDir, entries[0].name);
  const expectedDir = `vein-cli-${version}-${spec.platform}`;
  if (entries[0].name !== expectedDir) {
    fail(`压缩包顶层目录应为 ${expectedDir}，实际 ${entries[0].name}`);
  }

  const expectedFiles = [
    "LICENSE-APACHE",
    "LICENSE-MIT",
    "README.txt",
    "SHA256SUMS.txt",
    "release.json",
    spec.binaryName,
  ].sort();
  const entriesInPackage = fs
    .readdirSync(packageDir, { withFileTypes: true })
    .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
    .sort();
  if (JSON.stringify(entriesInPackage) !== JSON.stringify(expectedFiles)) {
    fail(`CLI 包内容不符合预期（不得包含桌面二进制或库）：${entriesInPackage.join(", ")}`);
  }
  const forbidden = /(\.dll|\.so(\.\d+)*|\.dylib|\.pdb|\.app$|\/target$|node_modules|webview2|vein-desktop|tauri)/i;
  for (const name of walkFiles(packageDir)) {
    if (forbidden.test(name)) fail(`CLI 包中发现不应出现的文件：${name}`);
  }

  const metadata = JSON.parse(fs.readFileSync(path.join(packageDir, "release.json"), "utf8"));
  if (
    metadata.schema !== "vein.release/1" ||
    metadata.product !== "Vein CLI" ||
    metadata.component !== "cli" ||
    metadata.channel !== "preview" ||
    metadata.version !== version ||
    metadata.platform !== spec.platform.split("-")[0] ||
    metadata.binary !== spec.binaryName
  ) {
    fail(`release.json 元数据不符合预期：${JSON.stringify(metadata)}`);
  }
  if (!metadata.target || !metadata.builtAt || !metadata.sourceCommit) {
    fail("release.json 缺少 target/builtAt/sourceCommit");
  }
  const readmeText = fs.readFileSync(path.join(packageDir, "README.txt"), "utf8");
  for (const needle of ["Vein CLI", version, "setup --print", "secret export", "LICENSE-MIT"]) {
    if (!readmeText.includes(needle)) fail(`README.txt 缺少 ${needle}`);
  }
  const sumsText = fs.readFileSync(path.join(packageDir, "SHA256SUMS.txt"), "utf8");
  const sumsListed = new Map();
  for (const line of sumsText.split(/\r?\n/).filter(Boolean)) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) fail(`SHA256SUMS.txt 行格式无效：${line}`);
    sumsListed.set(match[2], match[1]);
  }
  const payload = walkFiles(packageDir).filter((name) => name !== "SHA256SUMS.txt").sort();
  if (JSON.stringify([...sumsListed.keys()].sort()) !== JSON.stringify(payload)) {
    fail(`SHA256SUMS.txt 覆盖文件与包内容不一致：${[...sumsListed.keys()].join(", ")}`);
  }
  for (const name of payload) {
    if (sha256(path.join(packageDir, name)) !== sumsListed.get(name)) {
      fail(`SHA256SUMS.txt 校验失败：${name}`);
    }
  }

  const binary = path.join(packageDir, spec.binaryName);
  const versionOut = run(binary, ["--version"]).trim();
  if (versionOut !== `vein ${version}`) {
    fail(`打包后的 --version 应为 "vein ${version}"，实际 "${versionOut}"`);
  }
  const help = run(binary, ["--help"]);
  for (const needle of ["setup", "list", "folders", "secret", "mcp", "doctor", "config"]) {
    if (!help.includes(needle)) fail(`--help 缺少 ${needle}`);
  }
  const secretHelp = run(binary, ["secret", "--help"]);
  for (const needle of ["export", "import"]) {
    if (!secretHelp.includes(needle)) fail(`secret --help 缺少 ${needle}`);
  }
  const exportHelp = run(binary, ["secret", "export", "--help"]);
  for (const needle of ["--force", "--passphrase"]) {
    if (needle === "--passphrase") {
      if (exportHelp.includes(needle)) fail("secret export --help 不应提供 --passphrase 参数");
    } else if (!exportHelp.includes(needle)) {
      fail(`secret export --help 缺少 ${needle}`);
    }
  }

  const vault = path.join(workDir, "smoke vault 知识 库");
  const cache = path.join(workDir, "smoke cache 缓存");
  const config = path.join(workDir, "smoke config 配置");
  const globalArgs = ["--vault", vault, "--cache-dir", cache, "--config-dir", config];
  const init = runJson(binary, [...globalArgs, "init", "--timezone", "UTC"], "init");
  if (init.initialized !== true || init.timezone !== "UTC") fail(`init 输出异常：${JSON.stringify(init)}`);

  const initialConfig = runJson(binary, [...globalArgs, "config", "get"], "config get");
  if (initialConfig.mcp?.stdio?.enabled !== false) fail("新 vault 的 stdio 应默认关闭");
  if (
    JSON.stringify(initialConfig.mcp?.stdio?.permissions) !== JSON.stringify(["create", "modify"])
  ) {
    fail(`新 vault 的 stdio 默认权限异常：${JSON.stringify(initialConfig.mcp.stdio.permissions)}`);
  }

  const created = runJson(
    binary,
    [...globalArgs, "create", "Smoke note", "--body", "smoke body", "--folder", "冒烟分组", "--tags", "smoke"],
    "create",
  );
  if (!created.id || created.folder !== "冒烟分组") fail("create 输出缺少 id/folder");

  const listed = runJson(binary, [...globalArgs, "list", "--json"], "list --json");
  if (listed.total !== 1 || listed.items?.[0]?.id !== created.id || listed.items[0].folder !== "冒烟分组") {
    fail(`list 输出异常：${JSON.stringify(listed)}`);
  }
  const table = run(binary, [...globalArgs, "list", "--limit", "5"]);
  for (const needle of ["Smoke note", "冒烟分组", "UPDATED"]) {
    if (!table.includes(needle)) fail(`list 表格缺少 ${needle}`);
  }
  const refresh = runJson(binary, [...globalArgs, "index", "refresh"], "index refresh");
  if (typeof refresh.changed !== "boolean" || typeof refresh.upserts !== "number") {
    fail(`index refresh 输出异常：${JSON.stringify(refresh)}`);
  }

  const folder = runJson(binary, [...globalArgs, "folders", "create", "空分组 冒烟"], "folders create");
  if (folder.name !== "空分组 冒烟") fail("folders create 输出异常");
  const folders = runJson(binary, [...globalArgs, "folders", "list"], "folders list");
  for (const name of ["冒烟分组", "空分组 冒烟", "草稿"]) {
    if (!folders.folders?.some((entry) => entry.name === name)) fail(`folders list 缺少 ${name}`);
  }

  const doctor = runJson(binary, [...globalArgs, "doctor"], "doctor");
  if (typeof doctor !== "object") fail("doctor 未返回对象");

  const secretList = run(binary, [...globalArgs, "secret", "list"]);
  const secretJson = JSON.parse(secretList);
  if (secretJson.keystore?.initialized !== false) fail("临时配置目录中的密钥库不应已初始化");

  const preview = runJson(binary, [...globalArgs, "setup", "--print"], "setup --print");
  const previewEntry = preview.mcpServers?.vein;
  if (!previewEntry) fail("setup --print 缺少 mcpServers.vein");
  if (!samePath(previewEntry.command, binary)) {
    fail(
      `setup --print 的 command 应指向当前可执行文件：${previewEntry.command}（期望 ${canonicalForCompare(binary)}）`,
    );
  }
  if (previewEntry.args?.[0] !== "mcp") fail("setup --print 的 args 应以 mcp 开头");
  for (const [flag, expected] of [
    ["--vault", vault],
    ["--cache-dir", cache],
    ["--config-dir", config],
  ]) {
    const flagIndex = previewEntry.args?.indexOf(flag) ?? -1;
    const actual = flagIndex >= 0 ? previewEntry.args?.[flagIndex + 1] : undefined;
    if (!actual || !samePath(actual, expected)) {
      fail(`setup --print 的 args 缺少或无法解析 ${flag} 路径：${actual ?? "(missing)"}`);
    }
  }
  const afterPreviewConfig = runJson(binary, [...globalArgs, "config", "get"], "config get");
  if (afterPreviewConfig.mcp?.stdio?.enabled !== false) fail("setup --print 不应修改 vault 配置");

  const clientConfig = path.join(workDir, "client 配置 目录", "mcp 配置.json");
  const applied = runJson(
    binary,
    [...globalArgs, "setup", "--client", "claude-desktop", "--config", clientConfig],
    "setup --client claude-desktop",
  );
  if (applied.action !== "created" || applied.stdio?.enabled !== true) {
    fail(`setup 写入摘要异常：${JSON.stringify(applied)}`);
  }
  if (JSON.stringify(applied.stdio?.permissions) !== JSON.stringify(["create", "modify"])) {
    fail("setup 默认权限应保持 create,modify（不含 delete/encrypt）");
  }
  const written = JSON.parse(fs.readFileSync(clientConfig, "utf8"));
  if (written.mcpServers?.vein?.command !== previewEntry.command) fail("写入的客户端配置与预览不一致");
  if (JSON.stringify(written.mcpServers.vein.args) !== JSON.stringify(previewEntry.args)) {
    fail("写入的客户端 args 与预览不一致");
  }
  const afterApplyConfig = runJson(binary, [...globalArgs, "config", "get"], "config get");
  if (afterApplyConfig.mcp?.stdio?.enabled !== true) fail("setup 未启用 stdio");
  if (
    JSON.stringify(afterApplyConfig.mcp?.stdio?.permissions) !== JSON.stringify(["create", "modify"])
  ) {
    fail("setup 写入了非预期权限");
  }
  if (JSON.stringify(applied).includes("passphrase") || JSON.stringify(applied).includes("bearer_token")) {
    fail("setup 摘要不应包含凭据字段");
  }

  console.log("CLI package smoke test passed:");
  console.log(`  archive: ${path.basename(archivePath)} (${fs.statSync(archivePath).size} bytes)`);
  console.log(`  version: ${versionOut}`);
  console.log("  verified files: binary, licenses, README, release.json, SHA256SUMS.txt (no desktop binaries/libs)");
  console.log("  verified commands: --version, --help, secret --help, init, config get, create, list, index refresh, folders create/list, doctor, secret list, setup --print, setup --client claude-desktop");
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
