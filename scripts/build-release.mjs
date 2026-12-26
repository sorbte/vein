#!/usr/bin/env node
// Build the native desktop installer for the current operating system and copy
// it to target/release-artifacts with a stable ASCII filename. The optional
// channel argument (preview by default) selects release/<channel>.json.
//
// This script is intended for the native OS runners in the release workflow.
// It can also be run locally on Windows, macOS, or Linux with the Tauri
// prerequisites installed. It never publishes or edits version files.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = path.join(root, "crates", "vein-desktop");
const targetRoot = path.join(root, "target");
const artifactsDir = path.join(targetRoot, "release-artifacts");
const channel = process.argv[2] ?? "preview";
if (!["preview", "production"].includes(channel)) {
  throw new Error(`Release channel must be preview or production (got ${channel})`);
}
const versionFile = path.join(root, "release", `${channel}.json`);
const { channel: fileChannel, version } = JSON.parse(fs.readFileSync(versionFile, "utf8"));
if (fileChannel !== channel) {
  throw new Error(`release/${channel}.json must declare channel "${channel}" (got ${fileChannel})`);
}
const versionPattern = channel === "preview" ? /^\d+\.\d+\.\d+-preview\.[1-9]\d*$/ : /^\d+\.\d+\.\d+$/;
if (!versionPattern.test(version)) {
  throw new Error(`Invalid ${channel} version: ${version}`);
}

let target = null;
let platform;
let bundle;
let extension;
if (process.platform === "win32" && process.arch === "x64") {
  platform = "windows-x64";
  bundle = "nsis";
  extension = ".exe";
} else if (process.platform === "linux" && process.arch === "x64") {
  platform = "linux-x64";
  bundle = "deb";
  extension = ".deb";
} else if (process.platform === "darwin") {
  platform = "macos-universal";
  target = "universal-apple-darwin";
  bundle = "dmg";
  extension = ".dmg";
} else {
  throw new Error(`Unsupported native release host: ${process.platform}/${process.arch}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with code ${result.status ?? "unknown"}`);
  }
}

function runPnpm(args, env) {
  if (process.platform === "win32") {
    const quote = (value) =>
      /[\s"&|<>()^]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const line = ["pnpm", ...args].map(quote).join(" ");
    run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line], { cwd: desktopDir, env });
  } else {
    run("pnpm", args, { cwd: desktopDir, env });
  }
}

function newest(directory, suffix) {
  if (!fs.existsSync(directory)) return null;
  const found = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(suffix))
    .map((entry) => {
      const full = path.join(directory, entry.name);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return found[0]?.full ?? null;
}

function validateLinuxDeb(file, expectedVersion) {
  const field = (name) => {
    const result = spawnSync("dpkg-deb", ["-f", file, name], { encoding: "utf8" });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`dpkg-deb -f ${name} failed: ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  };
  const name = field("Package");
  const packagedVersion = field("Version");
  const architecture = field("Architecture");
  if (!/^[a-z0-9][a-z0-9+.-]+$/.test(name)) {
    throw new Error(`Invalid Debian package name (must be lowercase ASCII): ${name}`);
  }
  if (packagedVersion !== expectedVersion) {
    throw new Error(`Debian package version ${packagedVersion} does not match ${expectedVersion}`);
  }
  if (architecture !== "amd64") {
    throw new Error(`Unexpected Debian architecture: ${architecture}`);
  }
  const listing = spawnSync("dpkg-deb", ["-c", file], { encoding: "utf8" });
  if (listing.error) throw listing.error;
  if (listing.status !== 0) throw new Error(`dpkg-deb -c failed: ${listing.stderr.trim()}`);
  for (const required of [
    "usr/bin/vein-desktop",
    "usr/share/applications/vein.desktop",
  ]) {
    if (!listing.stdout.includes(required)) {
      throw new Error(`Debian package is missing expected payload: ${required}`);
    }
  }
  console.log(`Verified Debian package: ${name} ${packagedVersion} (${architecture})`);
}

const startedAt = Date.now();
const overrideDir = path.join(targetRoot, "tmp", "release-build");
fs.mkdirSync(overrideDir, { recursive: true });
const overridePath = path.join(overrideDir, `tauri.${channel}.json`);
const override = { version };
if (platform === "linux-x64") {
  // The Debian package name and desktop file id must be lowercase ASCII.
  // The window title (知脉) is configured separately in tauri.conf.json.
  override.productName = "vein";
}
fs.writeFileSync(overridePath, `${JSON.stringify(override, null, 2)}\n`, "utf8");

const env = {
  ...process.env,
  VEIN_APP_VERSION: version,
  VEIN_RELEASE_CHANNEL: channel,
  NO_COLOR: "1",
};
const args = [
  "exec",
  "tauri",
  "build",
  "--ci",
  "--config",
  overridePath,
  "--bundles",
  bundle,
];
if (target) args.push("--target", target);

console.log(`Building Vein ${version} (${platform}, ${bundle})...`);
runPnpm(args, env);

const bundleRoot = path.join(targetRoot, target ?? "", "release", "bundle", bundle);
const built = newest(bundleRoot, extension);
if (!built) throw new Error(`No ${extension} bundle found under ${bundleRoot}`);
if (fs.statSync(built).mtimeMs < startedAt - 5000) {
  throw new Error(`Bundle was not refreshed by this build: ${built}`);
}
if (platform === "linux-x64") {
  validateLinuxDeb(built, version);
}

fs.rmSync(artifactsDir, { recursive: true, force: true });
fs.mkdirSync(artifactsDir, { recursive: true });
const artifact = `vein-${version}-${platform}${extension === ".exe" ? "-setup" : ""}${extension}`;
const destination = path.join(artifactsDir, artifact);
fs.copyFileSync(built, destination);
console.log(`Release artifact: ${path.relative(root, destination)}`);
