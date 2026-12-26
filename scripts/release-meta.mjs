#!/usr/bin/env node
// Validate channel metadata and derive release identifiers. Preview is the
// default for local/manual use; a pushed v* tag selects whichever channel's
// version exactly matches the tag. Emits GitHub Actions outputs when
// GITHUB_OUTPUT is set; otherwise prints JSON.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const channels = ["preview", "production"];
const versionPatterns = {
  preview: /^\d+\.\d+\.\d+-preview\.[1-9]\d*$/,
  production: /^\d+\.\d+\.\d+$/,
};

function readChannel(channel) {
  const file = path.join(root, "release", `${channel}.json`);
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (data.channel !== channel) {
    throw new Error(`release/${channel}.json must declare channel "${channel}" (got ${data.channel})`);
  }
  if (typeof data.version !== "string" || !versionPatterns[channel].test(data.version)) {
    const expected = channel === "preview" ? "x.y.z-preview.N" : "x.y.z";
    throw new Error(`${channel} version must look like ${expected} (got ${data.version})`);
  }
  return data;
}

let requested = "";
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--channel") {
    if (!args[index + 1]) throw new Error("--channel requires preview or production");
    requested = args[index + 1];
    index += 1;
  } else {
    throw new Error(`Unknown argument: ${args[index]}`);
  }
}
if (!requested) requested = process.env.RELEASE_CHANNEL ?? "";
if (requested && !channels.includes(requested)) {
  throw new Error(`Release channel must be preview or production (got ${requested})`);
}

const refType = process.env.GITHUB_REF_TYPE ?? "";
const refName = process.env.GITHUB_REF_NAME ?? "";
let channel = requested || "preview";
if (refType === "tag") {
  const matching = channels.filter((candidate) => {
    try {
      return `v${readChannel(candidate).version}` === refName;
    } catch {
      return false;
    }
  });
  if (matching.length !== 1) {
    throw new Error(`Tag ${refName} does not match release/preview.json or release/production.json`);
  }
  if (requested && requested !== matching[0]) {
    throw new Error(`Tag ${refName} belongs to channel ${matching[0]}, not ${requested}`);
  }
  channel = matching[0];
}

const { version } = readChannel(channel);
const tag = `v${version}`;
const notes = `release/notes/${channel}.md`;
if (!fs.existsSync(path.join(root, notes))) throw new Error(`Missing release notes: ${notes}`);
if (refType === "tag" && refName !== tag) {
  throw new Error(`Tag ${refName} does not match release/${channel}.json (${tag})`);
}
const meta = {
  channel,
  version,
  tag,
  notes,
  // A tag push publishes; a manual dispatch, even against a tag ref, only builds.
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
