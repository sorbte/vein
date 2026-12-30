#!/usr/bin/env node
// Wrapper for the opt-in HTTP MCP soak test in
// crates/vein-mcp/tests/qa_http_soak.rs.
//
// Short smoke (default 15s):
//   node scripts/soak-http.mjs --seconds 15 --out target/qa-soak/smoke.csv
//
// Final pre-release 8h run (only before a release, never in normal CI or a
// foreground developer session):
//   node scripts/soak-http.mjs --seconds 28800 --concurrency 2 \
//     --interval-ms 50 --out <artifact-or-outside-repo>/soak-8h.csv --confirm-long
//
// The test itself enforces the stop condition: sustained live-heap growth or
// growth above the configured threshold writes a STOP row to the CSV, shuts
// the workload down and exits non-zero.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  return [
    "Usage: node scripts/soak-http.mjs [options]",
    "  --seconds <n>         duration in seconds (default 15; >600 requires --confirm-long)",
    "  --concurrency <n>     concurrent request workers (default 2)",
    "  --interval-ms <n>     per-worker pause between requests (default 25)",
    "  --sample-ms <n>       CSV sampling interval (default 1000)",
    "  --out <path>          CSV output (default target/qa-soak/soak-<utc>.csv; relative to repo root)",
    "  --locked              pass --locked to cargo (requires Cargo.lock to be current)",
    "  --confirm-long        explicitly acknowledge a run longer than 10 minutes",
    "  --help                show this help",
    "",
    "Environment overrides for growth thresholds are documented at the top of",
    "crates/vein-mcp/tests/qa_http_soak.rs (VEIN_SOAK_MAX_GROWTH_BYTES,",
    "VEIN_SOAK_GROWTH_STEP_BYTES, VEIN_SOAK_GROWTH_WINDOW,",
    "VEIN_SOAK_GROWTH_MIN_BYTES, VEIN_SOAK_MAX_ERRORS, ...).",
  ].join("\n");
}

function fail(message) {
  console.error(`[soak-http] ${message}`);
  process.exit(2);
}

function parseBoundedInt(raw, name, minimum, maximum) {
  if (!/^\d+$/.test(raw)) {
    fail(`${name} must be a non-negative integer, got '${raw}'`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(`${name} must be within ${minimum}..=${maximum}, got ${raw}`);
  }
  return value;
}

const options = {
  seconds: 15,
  concurrency: 2,
  intervalMs: 25,
  sampleMs: 1000,
  out: null,
  confirmLong: false,
  locked: false,
};

const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const flag = argv[index];
  const takeValue = () => {
    if (index + 1 >= argv.length) {
      fail(`missing value for ${flag}`);
    }
    index += 1;
    return argv[index];
  };
  switch (flag) {
    case "--seconds":
      options.seconds = parseBoundedInt(takeValue(), "--seconds", 1, 7 * 24 * 3600);
      break;
    case "--concurrency":
      options.concurrency = parseBoundedInt(takeValue(), "--concurrency", 1, 64);
      break;
    case "--interval-ms":
      options.intervalMs = parseBoundedInt(takeValue(), "--interval-ms", 0, 60000);
      break;
    case "--sample-ms":
      options.sampleMs = parseBoundedInt(takeValue(), "--sample-ms", 100, 600000);
      break;
    case "--out":
      options.out = takeValue();
      break;
    case "--confirm-long":
      options.confirmLong = true;
      break;
    case "--locked":
      options.locked = true;
      break;
    case "--help":
    case "-h":
      console.log(usage());
      process.exit(0);
      break;
    default:
      fail(`unknown argument '${flag}'\n${usage()}`);
  }
}

if (options.seconds > 600 && !options.confirmLong) {
  fail(
    [
      `refusing a ${options.seconds}s run without --confirm-long.`,
      "A long soak must be run only in the final pre-release stage, outside normal CI and without blocking a foreground developer session.",
      "Stop procedure: on sustained live-heap growth stop the run, keep the CSV, locate and fix the allocation source, then restart the whole soak from the beginning.",
      "Re-run with --confirm-long only when that is the intended final-release check.",
    ].join("\n"),
  );
}

const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace(/\.\d+Z$/, "Z");
const outRelative = options.out ?? `target/qa-soak/soak-${stamp}.csv`;
const outAbsolute = isAbsolute(outRelative)
  ? outRelative
  : resolve(ROOT, outRelative);
mkdirSync(dirname(outAbsolute), { recursive: true });
const outDisplay = isAbsolute(outRelative)
  ? outRelative
  : relative(ROOT, outAbsolute).replaceAll("\\", "/");

const env = {
  ...process.env,
  VEIN_SOAK_SECONDS: String(options.seconds),
  VEIN_SOAK_CONCURRENCY: String(options.concurrency),
  VEIN_SOAK_INTERVAL_MS: String(options.intervalMs),
  VEIN_SOAK_SAMPLE_MS: String(options.sampleMs),
  VEIN_SOAK_CSV: outAbsolute,
};
const cargoArgs = ["test", "-p", "vein-mcp", "--test", "qa_http_soak"];
if (options.locked) {
  cargoArgs.push("--locked");
}
cargoArgs.push("--", "--ignored", "--nocapture");

console.log(`[soak-http] cargo ${cargoArgs.join(" ")}`);
console.log(
  `[soak-http] seconds=${options.seconds} concurrency=${options.concurrency} interval_ms=${options.intervalMs} sample_ms=${options.sampleMs} csv=${outDisplay}`,
);
if (options.seconds > 600) {
  console.log(
    "[soak-http] long run acknowledged: stop immediately on sustained growth, keep the CSV evidence, fix the cause and rerun the whole soak from zero before release.",
  );
}

const result = spawnSync(process.platform === "win32" ? "cargo.exe" : "cargo", cargoArgs, {
  cwd: ROOT,
  env,
  stdio: "inherit",
});
if (result.error) {
  console.error(`[soak-http] failed to launch cargo: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`[soak-http] soak failed (exit ${result.status}); CSV: ${outDisplay}`);
  console.error(
    "[soak-http] STOP procedure: keep the CSV, stop the workload, locate and fix the growth or error source, then rerun the entire soak from the beginning; do not resume a failed 8h run.",
  );
  process.exit(result.status ?? 1);
}
console.log(`[soak-http] soak exited 0; CSV: ${outDisplay}`);
