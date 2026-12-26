#!/usr/bin/env node
// Validate preview-only release metadata and derive release identifiers.
// Emits GitHub Actions outputs when GITHUB_OUTPUT is set; otherwise prints JSON.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "release", "preview.json");
const data = JSON.parse(fs.readFileSync(file, "utf8"));

if (data.channel !== "preview") {
  throw new Error(`release/preview.json must declare channel "preview" (got ${data.channel})`);
}
const version = data.version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+-preview\.[1-9]\d*$/.test(version)) {
  throw new Error(`Preview version must look like x.y.z-preview.N (got ${version})`);
}
if (["production", "stable", "release"].includes(process.env.RELEASE_CHANNEL ?? "")) {
  throw new Error("Only preview releases are allowed during development; production releases are disabled");
}

const tag = `v${version}`;
const refType = process.env.GITHUB_REF_TYPE ?? "";
const refName = process.env.GITHUB_REF_NAME ?? "";
if (refType === "tag" && refName !== tag) {
  throw new Error(`Tag ${refName} does not match release/preview.json (${tag}); only preview tags are publishable`);
}
const meta = {
  channel: "preview",
  version,
  tag,
  publish: refType === "tag" && process.env.GITHUB_EVENT_NAME === "push" ? "true" : "false",
};

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(meta)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n",
  );
} else {
  console.log(JSON.stringify(meta, null, 2));
}
