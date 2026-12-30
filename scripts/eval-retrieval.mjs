#!/usr/bin/env node
// Self-contained retrieval evaluation runner for Vein.
// Uses only Node.js 24 standard library plus the existing `vein` CLI binary.
// No npm dependencies, no product-source imports, no baseline/target thresholds.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const EVAL_DIR = path.join(REPO_ROOT, 'tests', 'retrieval-eval');
const CORPUS_DIR = path.join(EVAL_DIR, 'corpus');
const MANIFEST_PATH = path.join(CORPUS_DIR, 'manifest.json');
const LABELS_PATH = path.join(EVAL_DIR, 'questions.csv');
const FREEZE_PATH = path.join(EVAL_DIR, 'labels-freeze.json');
const DEFAULT_OUTPUT_DIR = path.join(EVAL_DIR, 'results');

function parseArgs(argv) {
  const opts = {
    bin: null,
    outputDir: DEFAULT_OUTPUT_DIR,
    runName: null,
    compareBaseline: null,
    keepTemp: false,
    allowOverwriteResults: false,
    timeoutMs: 120000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--bin') opts.bin = next();
    else if (a === '--output-dir') opts.outputDir = next();
    else if (a === '--run-name') opts.runName = next();
    else if (a === '--compare-baseline') opts.compareBaseline = next();
    else if (a === '--keep-temp') opts.keepTemp = true;
    else if (a === '--allow-overwrite-results') opts.allowOverwriteResults = true;
    else if (a === '--timeout-ms') {
      const value = Number(next());
      if (!Number.isFinite(value) || value <= 0) throw new Error('--timeout-ms must be a positive number');
      opts.timeoutMs = Math.floor(value);
    } else if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${a} (use --help)`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Usage: node scripts/eval-retrieval.mjs [options]

Runs the frozen Vein retrieval evaluation in a temporary vault. Results are
reference metrics only; the exit code is non-zero only for execution or input
errors, never because hit rates are low or regress.

Options:
  --bin <path>                 Vein CLI binary to evaluate. Default: target/debug/vein[.exe]
                               in this repository, or "cargo run -q -p vein-cli --" if absent.
  --output-dir <dir>           Output directory (default: tests/retrieval-eval/results).
  --run-name <name>            Fixed output prefix. Default: eval-<UTC timestamp>.
  --compare-baseline <summary.json>
                               Print/record differences against a previous summary JSON.
                               Reference only; differences never change the exit code.
  --allow-overwrite-results    Permit overwriting existing result files.
  --keep-temp                  Keep the temporary vault/cache/config for inspection.
  --timeout-ms <ms>            Per-CLI-call timeout (default: 120000).
  -h, --help                   Show this help.`);
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function basenamePosix(p) {
  if (!p) return '';
  return String(p).replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
}

function csvEscape(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function writeCsv(file, header, rows) {
  const lines = [header.map(csvEscape).join(',')];
  for (const row of rows) lines.push(header.map(h => csvEscape(row[h])).join(','));
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some(v => v !== '')) rows.push(row); }
  return rows;
}

function readLabelsCsv(file) {
  const parsed = parseCsv(fs.readFileSync(file, 'utf8'));
  if (parsed.length < 2) throw new Error(`labels file is empty: ${file}`);
  const header = parsed[0].map(h => h.trim());
  const required = ['question_id', 'question', 'expected_targets', 'category', 'language_pattern', 'rationale'];
  for (const col of required) {
    if (!header.includes(col)) throw new Error(`labels CSV missing required column: ${col}`);
  }
  return parsed.slice(1).map((cells, idx) => {
    if (cells.length !== header.length) {
      throw new Error(`labels CSV row ${idx + 2} has ${cells.length} fields, expected ${header.length}`);
    }
    const row = {};
    header.forEach((h, i) => { row[h] = cells[i]; });
    for (const col of required) {
      if (!String(row[col] || '').trim()) throw new Error(`labels CSV row ${idx + 2} has empty ${col}`);
    }
    row.expected_targets_list = row.expected_targets.split('|').map(s => s.trim()).filter(Boolean);
    if (!row.expected_targets_list.length) throw new Error(`labels CSV row ${idx + 2}: no expected targets`);
    return row;
  });
}

function parseRunner(argv) {
  const opts = parseArgs(argv);
  if (opts.bin) {
    const resolved = path.resolve(opts.bin);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`--bin path is not an existing file: ${opts.bin}`);
    }
    return {
      opts,
      runner: {
        kind: 'bin',
        file: resolved,
        prefixArgs: [],
        display: path.basename(resolved),
        sha256: sha256File(resolved),
        relativeLabel: null,
      },
    };
  }
  const candidates = [path.join(REPO_ROOT, 'target', 'debug', process.platform === 'win32' ? 'vein.exe' : 'vein')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return {
        opts,
        runner: {
          kind: 'bin',
          file: candidate,
          prefixArgs: [],
          display: 'target/debug/' + path.basename(candidate),
          sha256: sha256File(candidate),
          relativeLabel: 'target/debug/' + path.basename(candidate),
        },
      };
    }
  }
  return {
    opts,
    runner: {
      kind: 'cargo',
      file: process.platform === 'win32' ? 'cargo.exe' : 'cargo',
      prefixArgs: ['run', '-q', '-p', 'vein-cli', '--'],
      display: 'cargo run -q -p vein-cli --',
      sha256: null,
      relativeLabel: null,
    },
  };
}

function runCli(runner, args, timeoutMs, label) {
  const result = spawnSync(runner.file, [...runner.prefixArgs, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`${label} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim().split(/\r?\n/).slice(0, 8).join('\n');
    const stdout = (result.stdout || '').trim().split(/\r?\n/).slice(0, 8).join('\n');
    throw new Error(`${label} exited with status ${result.status}${result.signal ? ` (signal ${result.signal})` : ''}` +
      `${stderr ? `\nstderr: ${stderr}` : ''}${stdout ? `\nstdout: ${stdout}` : ''}`);
  }
  return { stdout: result.stdout || '', stderr: result.stderr || '' };
}

function parseJsonOutput(text, label) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`${label} produced empty stdout`);
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    const preview = trimmed.split(/\r?\n/).slice(0, 6).join('\n');
    throw new Error(`${label} stdout is not valid JSON: ${error.message}\npreview:\n${preview}`);
  }
}

function helpMentionsFlag(runner, command, flag, timeoutMs) {
  const out = runCli(runner, [command, '--help'], timeoutMs, `vein ${command} --help`);
  return new RegExp(`(?:^|\\s)${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$|<|,)`, 'm').test(out.stdout);
}

function gitHead() {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  const head = (r.stdout || '').trim();
  return { full: head, short: head.slice(0, 7) };
}

function summarizeRows(rows) {
  const n = rows.length;
  const top1Hits = rows.filter(r => r.hit_at_1).length;
  const hit3Hits = rows.filter(r => r.hit_at_3).length;
  const acceptableTotal = rows.reduce((a, r) => a + (r.acceptable_target_count || 1), 0);
  const recall3Sum = rows.reduce((a, r) => a + (typeof r.recall_at_3 === 'number' ? r.recall_at_3 : (r.hit_at_3 ? 1 : 0)), 0);
  const recall3Retrieved = rows.reduce((a, r) => a + (typeof r.recall_at_3 === 'number' ? r.recall_at_3 : (r.hit_at_3 ? 1 : 0)) * (r.acceptable_target_count || 1), 0);
  const primaryTop1Hits = rows.filter(r => r.primary_hit_at_1).length;
  const primaryHit3Hits = rows.filter(r => r.primary_hit_at_3).length;
  const rrSum = rows.reduce((a, r) => a + r.reciprocal_rank, 0);
  const primaryRrSum = rows.reduce((a, r) => a + r.primary_reciprocal_rank, 0);
  return {
    denominator: n,
    top1_hits: top1Hits,
    top1_rate: n ? round6(top1Hits / n) : null,
    hit_at_3_hits: hit3Hits,
    hit_at_3_rate: n ? round6(hit3Hits / n) : null,
    acceptable_targets_total: acceptableTotal,
    recall_at_3_micro: acceptableTotal ? round6(recall3Retrieved / acceptableTotal) : null,
    recall_at_3_macro: n ? round6(recall3Sum / n) : null,
    mrr_sum: n ? round6(rrSum) : 0,
    mrr: n ? round6(rrSum / n) : null,
    primary_top1_hits: primaryTop1Hits,
    primary_top1_rate: n ? round6(primaryTop1Hits / n) : null,
    primary_hit_at_3_hits: primaryHit3Hits,
    primary_hit_at_3_rate: n ? round6(primaryHit3Hits / n) : null,
    primary_mrr: n ? round6(primaryRrSum / n) : null,
  };
}

function stripLocalPath(p) {
  if (!p) return '';
  return path.basename(p);
}

function computeComparison(current, baselinePath) {
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  if (!baseline || typeof baseline !== 'object') throw new Error('baseline summary is not a JSON object');
  const baseResults = Array.isArray(baseline.results) ? baseline.results : [];
  const baseMap = new Map(baseResults.map(r => [r.question_id, r]));
  const curMap = new Map(current.results.map(r => [r.question_id, r]));
  const changes = [];
  const ids = [...new Set([...baseMap.keys(), ...curMap.keys()])].sort();
  let improved = 0, regressed = 0, unchanged = 0, missing = 0;
  for (const id of ids) {
    const b = baseMap.get(id), c = curMap.get(id);
    if (!b || !c) {
      missing++;
      changes.push({ question_id: id, status: !b ? 'missing_in_baseline' : 'missing_in_current' });
      continue;
    }
    const changed = b.hit_at_3 !== c.hit_at_3 || b.hit_at_1 !== c.hit_at_1 ||
      b.best_rank !== c.best_rank || b.reciprocal_rank !== c.reciprocal_rank ||
      b.matched_target !== c.matched_target;
    if (!changed) { unchanged++; continue; }
    const diff = Math.sign(c.reciprocal_rank - b.reciprocal_rank) || (Number(c.hit_at_3) - Number(b.hit_at_3));
    if (diff > 0) improved++; else if (diff < 0) regressed++;
    changes.push({
      question_id: id,
      status: diff > 0 ? 'improved' : diff < 0 ? 'regressed' : 'changed',
      baseline: { hit_at_1: b.hit_at_1, hit_at_3: b.hit_at_3, best_rank: b.best_rank, reciprocal_rank: b.reciprocal_rank, matched_target: b.matched_target },
      current: { hit_at_1: c.hit_at_1, hit_at_3: c.hit_at_3, best_rank: c.best_rank, reciprocal_rank: c.reciprocal_rank, matched_target: c.matched_target },
    });
  }
  const categories = [...new Set([...Object.keys(current.metrics.by_category || {}), ...Object.keys(baseline.metrics?.by_category || {})])].sort();
  const byCategoryDelta = {};
  for (const cat of categories) {
    const b = baseline.metrics?.by_category?.[cat];
    const c = current.metrics.by_category?.[cat];
    byCategoryDelta[cat] = {
      baseline: b ? { denominator: b.denominator, top1_rate: b.top1_rate, hit_at_3_rate: b.hit_at_3_rate, mrr: b.mrr } : null,
      current: c ? { denominator: c.denominator, top1_rate: c.top1_rate, hit_at_3_rate: c.hit_at_3_rate, mrr: c.mrr } : null,
      delta: b && c ? {
        top1_rate: round6(c.top1_rate - b.top1_rate),
        hit_at_3_rate: round6(c.hit_at_3_rate - b.hit_at_3_rate),
        mrr: round6(c.mrr - b.mrr),
      } : null,
    };
  }
  const bo = baseline.metrics?.overall, co = current.metrics.overall;
  return {
    note: 'Reference only. Differences are informational and never change the exit code or form a pass threshold.',
    baseline_summary_file: stripLocalPath(baselinePath),
    baseline_labels_sha256: baseline.labels?.sha256 || null,
    current_labels_sha256: current.labels.sha256,
    labels_identical: Boolean(baseline.labels?.sha256 && baseline.labels.sha256 === current.labels.sha256),
    baseline_binary: baseline.binary || null,
    current_binary: current.binary,
    aggregate_delta: bo && co ? {
      top1_rate: round6(co.top1_rate - bo.top1_rate),
      hit_at_3_rate: round6(co.hit_at_3_rate - bo.hit_at_3_rate),
      mrr: round6(co.mrr - bo.mrr),
    } : null,
    improved_questions: improved,
    regressed_questions: regressed,
    unchanged_questions: unchanged,
    missing_questions: missing,
    by_category: byCategoryDelta,
    question_changes: changes,
  };
}

function printMetrics(summary) {
  console.log('\nRetrieval metrics (acceptable targets; primary variants also recorded in summary):');
  const fmt = v => v === null || v === undefined ? 'n/a' : Number(v).toFixed(4);
  console.log('category'.padEnd(22), 'n'.padStart(4), 'Top1'.padStart(8), 'Hit@3'.padStart(8), 'MRR'.padStart(8));
  for (const [cat, m] of Object.entries(summary.metrics.by_category)) {
    console.log(cat.padEnd(22), String(m.denominator).padStart(4), fmt(m.top1_rate).padStart(8), fmt(m.hit_at_3_rate).padStart(8), fmt(m.mrr).padStart(8));
  }
  const o = summary.metrics.overall;
  console.log('OVERALL'.padEnd(22), String(o.denominator).padStart(4), fmt(o.top1_rate).padStart(8), fmt(o.hit_at_3_rate).padStart(8), fmt(o.mrr).padStart(8));
  console.log(`Counts: Top1 ${o.top1_hits}/${o.denominator}, Hit@3 ${o.hit_at_3_hits}/${o.denominator}, MRR ${fmt(o.mrr)} (sum ${o.mrr_sum}/${o.denominator}); primary target only: Top1 ${o.primary_top1_hits}/${o.denominator}, Hit@3 ${o.primary_hit_at_3_hits}/${o.denominator}, MRR ${fmt(o.primary_mrr)}.`);
}

function main() {
  const { opts, runner } = parseRunner(process.argv.slice(2));
  const startedAt = new Date();
  const startedIso = startedAt.toISOString();
  const stamp = startedIso.replace(/[-:]/g).replace(/\.\d+Z$/, 'Z').replace('T', 'T');
  const runName = opts.runName || `eval-${stamp}`;
  if (!/^[A-Za-z0-9._-]+$/.test(runName)) {
    throw new Error('--run-name may only contain letters, digits, dot, underscore and hyphen');
  }
  const outputDir = path.resolve(opts.outputDir);
  const summaryPath = path.join(outputDir, `${runName}-summary.json`);
  const resultsCsvPath = path.join(outputDir, `${runName}-questions.csv`);
  if ((fs.existsSync(summaryPath) || fs.existsSync(resultsCsvPath)) && !opts.allowOverwriteResults) {
    throw new Error(`result files already exist for run name "${runName}" (${path.basename(summaryPath)} / ${path.basename(resultsCsvPath)}); use a new --run-name or --allow-overwrite-results`);
  }

  // -------- Input validation and frozen-label integrity --------
  if (!fs.existsSync(MANIFEST_PATH)) throw new Error(`missing corpus manifest: ${MANIFEST_PATH}`);
  if (!fs.existsSync(LABELS_PATH)) throw new Error(`missing labels CSV: ${LABELS_PATH}`);
  if (!fs.existsSync(FREEZE_PATH)) throw new Error(`missing frozen-label metadata: ${FREEZE_PATH}`);
  const freeze = JSON.parse(fs.readFileSync(FREEZE_PATH, 'utf8'));
  const labelsSha = sha256File(LABELS_PATH);
  if (!freeze.labels_sha256) throw new Error('labels-freeze.json missing labels_sha256');
  if (labelsSha !== freeze.labels_sha256) {
    throw new Error(`frozen labels changed: questions.csv sha256 is ${labelsSha}, expected ${freeze.labels_sha256} from labels-freeze.json`);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  if (!Array.isArray(manifest.notes) || !manifest.notes.length) throw new Error('manifest has no notes');
  const knownTargets = new Set();
  for (const note of manifest.notes) {
    if (!note.target || knownTargets.has(note.target)) throw new Error(`invalid or duplicate manifest target: ${note.target}`);
    knownTargets.add(note.target);
    const bodyPath = path.join(CORPUS_DIR, note.target);
    if (!fs.existsSync(bodyPath)) throw new Error(`manifest note body missing: ${note.target}`);
    if (note.body_sha256) {
      const actual = sha256File(bodyPath);
      if (actual !== note.body_sha256) throw new Error(`corpus note body changed for ${note.target}: sha256 ${actual} != manifest ${note.body_sha256}`);
    }
  }
  const labels = readLabelsCsv(LABELS_PATH);
  const seenIds = new Set();
  for (const q of labels) {
    if (seenIds.has(q.question_id)) throw new Error(`duplicate question_id: ${q.question_id}`);
    seenIds.add(q.question_id);
    for (const t of q.expected_targets_list) {
      if (!knownTargets.has(t)) throw new Error(`${q.question_id}: expected target not in corpus manifest: ${t}`);
    }
  }
  if (opts.compareBaseline && !fs.existsSync(path.resolve(opts.compareBaseline))) {
    throw new Error(`--compare-baseline summary not found: ${opts.compareBaseline}`);
  }

  // -------- Binary metadata and CLI capability probing --------
  const timeoutMs = opts.timeoutMs;
  let versionOutput;
  try {
    versionOutput = runCli(runner, ['--version'], timeoutMs, 'vein --version').stdout.trim();
  } catch (error) {
    throw new Error(`could not run Vein binary (${runner.display}): ${error.message}`);
  }
  const searchJsonFlag = helpMentionsFlag(runner, 'search', '--json', timeoutMs);
  const createJsonFlag = helpMentionsFlag(runner, 'create', '--json', timeoutMs);
  const git = gitHead();
  let binarySha = runner.sha256;
  if (runner.kind === 'cargo') {
    const built = path.join(REPO_ROOT, 'target', 'debug', process.platform === 'win32' ? 'vein.exe' : 'vein');
    if (fs.existsSync(built) && fs.statSync(built).isFile()) binarySha = sha256File(built);
  }
  const binaryMeta = {
    source: runner.kind === 'bin' ? (runner.relativeLabel ? 'repository-default' : 'explicit --bin') : 'cargo-run-fallback',
    label: runner.kind === 'cargo' ? runner.display : (runner.relativeLabel || runner.display),
    sha256: binarySha,
    version_output: versionOutput,
    search_json_flag_supported: searchJsonFlag,
    search_json_flag_used: searchJsonFlag,
    create_json_flag_supported: createJsonFlag,
    create_json_flag_used: createJsonFlag,
    note: 'The b491699 baseline prints JSON for search by default and rejects --json; this runner adds --json only when the binary help advertises it.',
  };
  console.log(`Vein binary: ${binaryMeta.label}`);
  console.log(`Version: ${versionOutput}; sha256: ${binarySha || 'n/a'}`);
  console.log(`search --json flag: supported=${searchJsonFlag}; create --json flag: supported=${createJsonFlag}`);
  console.log(`Labels: ${labels.length} questions, sha256 ${labelsSha} (frozen ${freeze.frozen_at})`);

  // -------- Temporary vault setup and corpus import --------
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vein-retrieval-eval-'));
  const vaultDir = path.join(tempRoot, 'vault');
  const cacheDir = path.join(tempRoot, 'cache');
  const configDir = path.join(tempRoot, 'config');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const globalArgs = ['--vault', vaultDir, '--cache-dir', cacheDir, '--config-dir', configDir];
  const created = new Map();
  const setup = {
    temporary_vault: true,
    init_timezone: 'UTC',
    notes_imported: 0,
    visibility_checks_checked: 0,
    visibility_checks_passed: 0,
    import_method: 'vein create --body-file --path --verified --verification-basis',
    trust_default_verified: true,
    freshness_verified: true,
    import_errors: [],
  };
  let tempCleaned = false;
  try {
    runCli(runner, [...globalArgs, 'init', '--timezone', 'UTC'], timeoutMs, 'vein init');

    for (const note of manifest.notes) {
      const bodyPath = path.join(CORPUS_DIR, note.target);
      const args = [
        ...globalArgs, 'create', note.title,
        '--body-file', bodyPath,
        '--path', `notes/${note.target}`,
        '--summary', note.summary || '',
        '--kind', note.kind || 'knowledge',
        '--folder', note.folder || '检索评测',
        '--tags', (note.tags || []).join(','),
        '--verified',
        '--verification-basis', 'Retrieval evaluation corpus import; see tests/retrieval-eval/SOURCES.md',
      ];
      for (const src of (note.sources || [])) args.push('--source', src);
      if (createJsonFlag) args.push('--json');
      const out = runCli(runner, args, timeoutMs, `vein create (${note.target})`);
      const createdNote = parseJsonOutput(out.stdout, `vein create (${note.target})`);
      const effectiveTrust = createdNote.trust?.effective ?? createdNote.trust?.declared ?? createdNote.trust;
      const freshness = createdNote.freshness;
      if (effectiveTrust !== 'trusted') {
        throw new Error(`imported note ${note.target} is not effectively trusted under defaults (trust=${JSON.stringify(effectiveTrust)}); default search setup would filter it`);
      }
      if (freshness === 'inactive' || freshness === 'expired') {
        throw new Error(`imported note ${note.target} has non-visible freshness under defaults (freshness=${freshness})`);
      }
      if (!createdNote.id) throw new Error(`created note ${note.target} returned no stable id`);
      created.set(note.target, { id: createdNote.id, path: createdNote.path, title: createdNote.title, freshness, trust: effectiveTrust });
      setup.notes_imported++;
    }
    console.log(`Imported ${setup.notes_imported} notes into temporary vault; verifying default-trust search visibility...`);

    // Verify every imported note is findable by default search (active/unexpired/trusted).
    for (const note of manifest.notes) {
      const args = [...globalArgs, 'search', note.title, '--limit', '5'];
      if (searchJsonFlag) args.push('--json');
      const out = runCli(runner, args, timeoutMs, `visibility search (${note.target})`);
      const parsed = parseJsonOutput(out.stdout, `visibility search (${note.target})`);
      if (!Array.isArray(parsed.results)) throw new Error(`visibility search (${note.target}) returned no results array`);
      setup.visibility_checks_checked++;
      const info = created.get(note.target);
      const found = parsed.results.some(r => r.id === info.id || basenamePosix(r.path) === note.target);
      if (!found) {
        setup.import_errors.push(note.target);
        throw new Error(`imported note ${note.target} was not visible in default search (trusted/active/unexpired) when queried by its title`);
      }
      setup.visibility_checks_passed++;
    }
    console.log(`Visibility checks passed: ${setup.visibility_checks_passed}/${setup.visibility_checks_checked}`);

    // Optional unambiguous warm search to ensure index is ready; the first visibility check already reconciles.
    // -------- Run each frozen question with --limit 3 --------
    const results = [];
    for (const q of labels) {
      const args = [...globalArgs, 'search', q.question, '--limit', '3'];
      if (searchJsonFlag) args.push('--json');
      const t0 = process.hrtime.bigint();
      const out = runCli(runner, args, timeoutMs, `search ${q.question_id}`);
      const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
      const parsed = parseJsonOutput(out.stdout, `search ${q.question_id}`);
      if (!Array.isArray(parsed.results)) throw new Error(`search ${q.question_id} returned no results array`);
      const top = parsed.results.slice(0, 3);
      const topPaths = top.map(r => r.path || '');
      const topBases = topPaths.map(basenamePosix);
      const acceptable = q.expected_targets_list;
      const primary = acceptable[0];
      const bestIndex = topBases.findIndex(b => acceptable.includes(b));
      const primaryIndex = topBases.findIndex(b => b === primary);
      const bestRank = bestIndex >= 0 ? bestIndex + 1 : 0;
      const primaryRank = primaryIndex >= 0 ? primaryIndex + 1 : 0;
      const acceptableTargetCount = acceptable.length;
      const acceptableInTop3 = acceptable.filter(t => topBases.includes(t)).length;
      const warnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
      const row = {
        question_id: q.question_id,
        question: q.question,
        category: q.category,
        language_pattern: q.language_pattern,
        expected_targets: q.expected_targets,
        primary_target: primary,
        acceptable_target_count: acceptableTargetCount,
        hit_at_1: bestRank === 1,
        hit_at_3: bestRank >= 1 && bestRank <= 3,
        recall_at_3: round6(acceptableInTop3 / acceptableTargetCount),
        primary_hit_at_1: primaryRank === 1,
        primary_hit_at_3: primaryRank >= 1 && primaryRank <= 3,
        best_rank: bestRank,
        primary_rank: primaryRank,
        reciprocal_rank: bestRank ? round6(1 / bestRank) : 0,
        primary_reciprocal_rank: primaryRank ? round6(1 / primaryRank) : 0,
        matched_target: bestRank ? topBases[bestRank - 1] : '',
        matched_is_primary: bestRank ? topBases[bestRank - 1] === primary : false,
        top1_title: top[0]?.title || '',
        top1_path: topPaths[0] || '',
        top2_title: top[1]?.title || '',
        top2_path: topPaths[1] || '',
        top3_title: top[2]?.title || '',
        top3_path: topPaths[2] || '',
        results_returned: parsed.results.length,
        total_matches: parsed.total_matches ?? null,
        omitted_expired: parsed.omitted_expired ?? null,
        omitted_inactive: parsed.omitted_inactive ?? null,
        omitted_untrusted: parsed.omitted_untrusted ?? null,
        warnings_count: warnings.length,
        latency_ms: Math.round(elapsedMs),
      };
      results.push(row);
    }

    // -------- Aggregate metrics --------
    const categories = [...new Set(labels.map(q => q.category))];
    const patterns = [...new Set(labels.map(q => q.language_pattern))];
    const byCategory = {};
    for (const cat of categories) byCategory[cat] = summarizeRows(results.filter(r => r.category === cat));
    const byPattern = {};
    for (const pat of patterns) byPattern[pat] = summarizeRows(results.filter(r => r.language_pattern === pat));
    const overall = summarizeRows(results);

    const paperNotes = manifest.notes.filter(n => n.source_kind === 'paper');
    const projectNotes = manifest.notes.filter(n => n.source_kind === 'project_docs');
    const licenseCounts = {};
    for (const n of paperNotes) {
      const lic = n.paper?.license || 'UNKNOWN';
      licenseCounts[lic] = (licenseCounts[lic] || 0) + 1;
    }
    const finishedAt = new Date();
    const summary = {
      schema: 1,
      run: {
        name: runName,
        started_at_utc: startedIso,
        finished_at_utc: finishedAt.toISOString(),
        finished_at_local_date: finishedAt.getFullYear() + '-' + String(finishedAt.getMonth() + 1).padStart(2, '0') + '-' + String(finishedAt.getDate()).padStart(2, '0'),
        duration_ms: Math.round(finishedAt.getTime() - startedAt.getTime()),
      },
      labels: {
        file: 'questions.csv',
        sha256: labelsSha,
        frozen_at: freeze.frozen_at,
        freeze_file: 'labels-freeze.json',
        baseline_commit: freeze.baseline_commit,
        expected_targets_rule: freeze.expected_targets_rule,
      },
      git: {
        baseline_commit: 'b491699',
        repo_head_at_run: git,
        note: git && git.full !== 'b491699' ? 'HEAD at run time differs from the baseline commit (parallel work); the baseline binary snapshot was built from b491699.' : 'HEAD matched baseline snapshot commit at run time.',
      },
      binary: binaryMeta,
      environment: {
        node_version: process.version,
        platform: process.platform,
        arch: process.arch,
        os_release: os.release(),
        timezone_for_vault: 'UTC',
      },
      dataset: {
        corpus_notes: manifest.notes.length,
        paper_notes: paperNotes.length,
        project_doc_notes: projectNotes.length,
        paper_license_counts: licenseCounts,
        paper_content_scopes: {
          full_excerpts_cc_by: paperNotes.filter(n => n.paper?.license === 'CC BY 4.0' && n.paper?.content_scope !== 'abstract-and-metadata-only').length,
          abstract_only_non_cc_by: paperNotes.filter(n => n.paper?.content_scope === 'abstract-and-metadata-only').length,
        },
        questions: labels.length,
        categories: byCategory,
        language_patterns: byPattern,
      },
      metrics: {
        target_rule: 'Acceptable targets are separated by |. Hit@k uses any acceptable target; primary variants use only the first listed target. MRR uses reciprocal of the best acceptable rank (0 for a miss). Denominators are shown per row.',
        overall,
        by_category: byCategory,
        by_language_pattern: byPattern,
      },
      setup: {
        ...setup,
        temporary_vault_cleaned: false,
        visibility_check_note: 'Each imported note was searched by its own title with default trust/freshness filters and --limit 5, not counted in the 50-question metrics.',
      },
      results,
      output_files: {
        summary: path.basename(summaryPath),
        questions: path.basename(resultsCsvPath),
      },
    };

    if (opts.compareBaseline) {
      const baselinePath = path.resolve(opts.compareBaseline);
      summary.comparison_to_baseline = computeComparison(summary, baselinePath);
    }

    // -------- Write outputs --------
    fs.mkdirSync(outputDir, { recursive: true });
    const resultsCsvHeader = [
      'question_id', 'question', 'category', 'language_pattern', 'expected_targets', 'primary_target',
      'acceptable_target_count', 'hit_at_1', 'hit_at_3', 'recall_at_3', 'primary_hit_at_1', 'primary_hit_at_3',
      'best_rank', 'primary_rank', 'reciprocal_rank', 'primary_reciprocal_rank',
      'matched_target', 'matched_is_primary',
      'top1_title', 'top1_path', 'top2_title', 'top2_path', 'top3_title', 'top3_path',
      'results_returned', 'total_matches', 'omitted_expired', 'omitted_inactive', 'omitted_untrusted',
      'warnings_count', 'latency_ms',
    ];
    const csvRows = results.map(r => {
      const o = { ...r };
      for (const key of ['hit_at_1', 'hit_at_3', 'primary_hit_at_1', 'primary_hit_at_3', 'matched_is_primary']) {
        o[key] = r[key] ? 'true' : 'false';
      }
      return o;
    });
    writeCsv(resultsCsvPath, resultsCsvHeader, csvRows);

    if (!opts.keepTemp) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      tempCleaned = true;
      summary.setup.temporary_vault_cleaned = true;
    } else {
      summary.setup.temporary_vault_location_for_this_run_only = tempRoot;
      console.log(`Temporary vault kept at: ${tempRoot}`);
    }
    fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');

    console.log(`\nWrote ${resultsCsvPath}`);
    console.log(`Wrote ${summaryPath}`);
    printMetrics(summary);
    if (summary.comparison_to_baseline) {
      const cmp = summary.comparison_to_baseline;
      console.log(`\nBaseline comparison (reference only, no threshold): labels identical=${cmp.labels_identical}; improved=${cmp.improved_questions}, regressed=${cmp.regressed_questions}, unchanged=${cmp.unchanged_questions}, missing=${cmp.missing_questions}.`);
      if (cmp.aggregate_delta) {
        console.log(`Aggregate delta: Top1 ${cmp.aggregate_delta.top1_rate >= 0 ? '+' : ''}${cmp.aggregate_delta.top1_rate}, Hit@3 ${cmp.aggregate_delta.hit_at_3_rate >= 0 ? '+' : ''}${cmp.aggregate_delta.hit_at_3_rate}, MRR ${cmp.aggregate_delta.mrr >= 0 ? '+' : ''}${cmp.aggregate_delta.mrr}.`);
      }
      console.log('Comparison details: see comparison_to_baseline in the summary JSON.');
    }
    console.log(`\nExit code is 0: evaluation completed; metrics are reference values, not pass/fail gates.`);
  } finally {
    if (!opts.keepTemp && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
    void tempCleaned;
  }
}

try {
  main();
} catch (error) {
  console.error(`eval-retrieval failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
