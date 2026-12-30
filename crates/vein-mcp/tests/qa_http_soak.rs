//! Opt-in HTTP MCP soak entrypoint.
//!
//! This test is ignored by default. It starts the real in-process MCP HTTP
//! server on loopback with a synthetic bearer token, generates a steady mix of
//! JSON-RPC traffic at the configured concurrency, and samples latency, errors,
//! live heap (via a counting global allocator) and best-effort OS memory/thread/
//! handle metrics. Sustained live-heap growth or growth above the configured
//! threshold stops the workload, writes a `STOP:` CSV row and panics so the
//! process exits non-zero.
//!
//! Short smoke:
//!   VEIN_SOAK_SECONDS=15 cargo test -p vein-mcp --test qa_http_soak -- --ignored --nocapture
//!
//! Final pre-release 8h run (only before release, not in normal CI):
//!   VEIN_SOAK_SECONDS=28800 VEIN_SOAK_CSV=<outside-repo-or-artifact.csv> \
//!     cargo test --release -p vein-mcp --test qa_http_soak -- --ignored --nocapture
//!
//! Environment variables:
//!   VEIN_SOAK_SECONDS        duration (default 15)
//!   VEIN_SOAK_CONCURRENCY    worker threads / concurrent requests (default 2)
//!   VEIN_SOAK_INTERVAL_MS    per-worker sleep between requests (default 25)
//!   VEIN_SOAK_SAMPLE_MS      CSV sampling interval (default 1000)
//!   VEIN_SOAK_WARMUP_SECONDS warmup excluded from growth checks (default 20% of
//!                            duration, clamped to 2..=30)
//!   VEIN_SOAK_MAX_GROWTH_BYTES   absolute live-heap growth allowed (default 32 MiB)
//!   VEIN_SOAK_GROWTH_STEP_BYTES  minimum per-sample increase for a streak (default 256 KiB)
//!   VEIN_SOAK_GROWTH_WINDOW      consecutive increasing samples required (default 5)
//!   VEIN_SOAK_GROWTH_MIN_BYTES   total streak growth required (default 2 MiB)
//!   VEIN_SOAK_MAX_ERRORS         allowed failed requests before failing (default 0)
//!   VEIN_SOAK_CSV            CSV output path (default target/qa-soak/soak-<unix>.csv)

use std::alloc::{GlobalAlloc, Layout, System};
use std::fs::{self, File, OpenOptions};
use std::io::Write as _;
use std::path::PathBuf;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use chrono::{SecondsFormat, Utc};
use serde_json::{Value, json};
use vein_core::NoteService;
use vein_core::clock::{Clock, SystemClock};
use vein_core::config::McpPermissions;
use vein_core::model::{Actor, CreateInput};
use vein_mcp::http::{HttpServerConfig, HttpServerHandle};

struct CountingAllocator;

static LIVE_BYTES: AtomicUsize = AtomicUsize::new(0);
static PEAK_BYTES: AtomicUsize = AtomicUsize::new(0);
static ALLOC_TOTAL: AtomicUsize = AtomicUsize::new(0);
static FREE_TOTAL: AtomicUsize = AtomicUsize::new(0);

fn record_alloc(size: usize) {
    ALLOC_TOTAL.fetch_add(size, Ordering::Relaxed);
    let live = LIVE_BYTES
        .fetch_add(size, Ordering::Relaxed)
        .saturating_add(size);
    PEAK_BYTES.fetch_max(live, Ordering::Relaxed);
}

fn record_free(size: usize) {
    FREE_TOTAL.fetch_add(size, Ordering::Relaxed);
    LIVE_BYTES.fetch_sub(size, Ordering::Relaxed);
}

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            record_alloc(layout.size());
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        record_free(layout.size());
        unsafe { System.dealloc(ptr, layout) };
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc_zeroed(layout) };
        if !ptr.is_null() {
            record_alloc(layout.size());
        }
        ptr
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let new_ptr = unsafe { System.realloc(ptr, layout, new_size) };
        if !new_ptr.is_null() {
            if new_size >= layout.size() {
                record_alloc(new_size - layout.size());
            } else {
                record_free(layout.size() - new_size);
            }
        }
        new_ptr
    }
}

#[global_allocator]
static GLOBAL_ALLOCATOR: CountingAllocator = CountingAllocator;

struct OsMetrics {
    rss_bytes: Option<u64>,
    threads: Option<u64>,
    handles_or_fds: Option<u64>,
}

#[cfg(target_os = "linux")]
fn sample_os() -> OsMetrics {
    let status = fs::read_to_string("/proc/self/status").ok();
    let mut rss_bytes = None;
    let mut threads = None;
    if let Some(status) = status.as_deref() {
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix("VmRSS:") {
                rss_bytes = rest
                    .split_whitespace()
                    .next()
                    .and_then(|value| value.parse::<u64>().ok())
                    .map(|kb| kb * 1024);
            } else if let Some(rest) = line.strip_prefix("Threads:") {
                threads = rest.trim().parse::<u64>().ok();
            }
        }
    }
    let handles_or_fds = fs::read_dir("/proc/self/fd")
        .ok()
        .map(|entries| entries.count() as u64);
    OsMetrics {
        rss_bytes,
        threads,
        handles_or_fds,
    }
}

#[cfg(target_os = "macos")]
fn sample_os() -> OsMetrics {
    let pid = std::process::id().to_string();
    let rss_bytes = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .output()
        .ok()
        .and_then(|output| {
            String::from_utf8_lossy(&output.stdout)
                .trim()
                .parse::<u64>()
                .ok()
        })
        .map(|kb| kb * 1024);
    let threads = Command::new("ps")
        .args(["-M", "-p", &pid])
        .output()
        .ok()
        .and_then(|output| {
            let lines = String::from_utf8_lossy(&output.stdout)
                .lines()
                .filter(|line| !line.trim().is_empty())
                .count();
            lines
                .checked_sub(1)
                .map(|count| count as u64)
                .filter(|count| *count > 0)
        });
    let handles_or_fds = fs::read_dir("/dev/fd")
        .ok()
        .map(|entries| entries.count() as u64);
    OsMetrics {
        rss_bytes,
        threads,
        handles_or_fds,
    }
}

#[cfg(target_os = "windows")]
fn sample_os() -> OsMetrics {
    let script = format!(
        "$p = Get-Process -Id {}; Write-Output ('{{0}} {{1}} {{2}}' -f $p.WorkingSet64, $p.Threads.Count, $p.HandleCount)",
        std::process::id()
    );
    let output = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .ok()
        .filter(|output| output.status.success());
    let Some(text) =
        output.map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    else {
        return OsMetrics {
            rss_bytes: None,
            threads: None,
            handles_or_fds: None,
        };
    };
    let mut parts = text.split_whitespace();
    let rss_bytes = parts.next().and_then(|value| value.parse::<u64>().ok());
    let threads = parts.next().and_then(|value| value.parse::<u64>().ok());
    let handles_or_fds = parts.next().and_then(|value| value.parse::<u64>().ok());
    OsMetrics {
        rss_bytes,
        threads,
        handles_or_fds,
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn sample_os() -> OsMetrics {
    OsMetrics {
        rss_bytes: None,
        threads: None,
        handles_or_fds: None,
    }
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(default)
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

fn percentile(sorted: &[f64], pct: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let rank = ((pct / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

#[derive(Clone, Copy)]
enum WorkKind {
    Ping,
    ToolsList,
    Search,
    Read,
}

fn request_for(kind: WorkKind, seq: u64, note_id: &str) -> Value {
    match kind {
        WorkKind::Ping => json!({
            "jsonrpc": "2.0",
            "id": seq,
            "method": "ping"
        }),
        WorkKind::ToolsList => json!({
            "jsonrpc": "2.0",
            "id": seq,
            "method": "tools/list",
            "params": {}
        }),
        WorkKind::Search => json!({
            "jsonrpc": "2.0",
            "id": seq,
            "method": "tools/call",
            "params": {
                "name": "vein_search",
                "arguments": { "query": "qa-soak-anchor-9271", "limit": 4 }
            }
        }),
        WorkKind::Read => json!({
            "jsonrpc": "2.0",
            "id": seq,
            "method": "tools/call",
            "params": {
                "name": "vein_read",
                "arguments": { "id": note_id }
            }
        }),
    }
}

fn validate_response(seq: u64, body: &str, kind: WorkKind) -> Result<(), String> {
    let value: Value =
        serde_json::from_str(body).map_err(|error| format!("invalid JSON response: {error}"))?;
    if value["jsonrpc"] != "2.0" {
        return Err(format!("jsonrpc version mismatch: {value}"));
    }
    if value["id"] != json!(seq) {
        return Err(format!(
            "response id mismatch: expected {seq}, got {}",
            value["id"]
        ));
    }
    let Some(result) = value.get("result") else {
        return Err(format!("missing JSON-RPC result: {value}"));
    };
    match kind {
        WorkKind::Ping => {
            if !result.is_object() {
                return Err(format!("ping result is not an object: {result}"));
            }
        }
        WorkKind::ToolsList => {
            if result["tools"]
                .as_array()
                .is_none_or(|tools| tools.is_empty())
            {
                return Err(format!("tools/list returned no tools: {result}"));
            }
        }
        WorkKind::Search => {
            if result["isError"] == true {
                return Err(format!("vein_search tool error: {result}"));
            }
            let matches = result["structuredContent"]["total_matches"]
                .as_u64()
                .unwrap_or(0);
            if matches == 0 {
                return Err(format!("vein_search found no public soak note: {result}"));
            }
        }
        WorkKind::Read => {
            if result["isError"] == true {
                return Err(format!("vein_read tool error: {result}"));
            }
            let ok = result["structuredContent"]["raw"]
                .as_str()
                .is_some_and(|raw| raw.contains("qa-soak-anchor-9271"));
            if !ok {
                return Err(format!(
                    "vein_read did not return the public soak note: {result}"
                ));
            }
        }
    }
    Ok(())
}

struct Row<'a> {
    elapsed_s: f64,
    requests: u64,
    errors: u64,
    latency_ms_p50: f64,
    latency_ms_p95: f64,
    live_bytes: usize,
    peak_bytes: usize,
    rss_bytes: Option<u64>,
    threads: Option<u64>,
    handles_or_fds: Option<u64>,
    max_in_flight: usize,
    concurrency: u64,
    interval_ms: u64,
    note: &'a str,
}

fn option_u64(value: Option<u64>) -> String {
    value.map(|v| v.to_string()).unwrap_or_default()
}

fn write_row(file: &mut File, row: &Row<'_>, echo: bool) {
    let timestamp = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let line = format!(
        "{},{:.3},{},{},{:.3},{:.3},{},{},{},{},{},{},{},{},{}",
        timestamp,
        row.elapsed_s,
        row.requests,
        row.errors,
        row.latency_ms_p50,
        row.latency_ms_p95,
        row.live_bytes,
        row.peak_bytes,
        option_u64(row.rss_bytes),
        option_u64(row.threads),
        option_u64(row.handles_or_fds),
        row.max_in_flight,
        row.concurrency,
        row.interval_ms,
        row.note
    );
    writeln!(file, "{line}").unwrap();
    file.flush().unwrap();
    if echo {
        println!("{line}");
    }
}

#[test]
#[ignore = "opt-in soak; set VEIN_SOAK_SECONDS and run with --ignored --nocapture (never in normal test runs)"]
fn http_mcp_soak_observes_latency_errors_and_memory_growth() {
    let duration_secs = env_u64("VEIN_SOAK_SECONDS", 15).max(1);
    let concurrency = env_u64("VEIN_SOAK_CONCURRENCY", 2).clamp(1, 64);
    let interval_ms = env_u64("VEIN_SOAK_INTERVAL_MS", 25);
    let sample_ms = env_u64("VEIN_SOAK_SAMPLE_MS", 1000).max(100);
    let warmup_secs = std::env::var("VEIN_SOAK_WARMUP_SECONDS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or_else(|| (duration_secs / 5).clamp(2, 30));
    let max_growth_bytes = env_u64("VEIN_SOAK_MAX_GROWTH_BYTES", 32 * 1024 * 1024) as usize;
    let growth_step_bytes = env_u64("VEIN_SOAK_GROWTH_STEP_BYTES", 256 * 1024) as usize;
    let growth_window = env_u64("VEIN_SOAK_GROWTH_WINDOW", 5).max(2) as usize;
    let growth_min_bytes = env_u64("VEIN_SOAK_GROWTH_MIN_BYTES", 2 * 1024 * 1024) as usize;
    let max_errors = env_u64("VEIN_SOAK_MAX_ERRORS", 0);
    let token = "qa-soak-bearer-token-4d2e8f1a";

    let csv_path = match std::env::var("VEIN_SOAK_CSV") {
        Ok(path) if !path.trim().is_empty() => PathBuf::from(path),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/qa-soak")
            .join(format!("soak-{}.csv", unix_now())),
    };
    if let Some(parent) = csv_path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let mut csv = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&csv_path)
        .unwrap_or_else(|error| panic!("failed to open soak CSV {csv_path:?}: {error}"));
    writeln!(
        csv,
        "timestamp,elapsed_s,requests,errors,latency_ms_p50,latency_ms_p95,live_bytes,peak_bytes,rss_bytes,threads,handles_or_fds,max_in_flight,concurrency,interval_ms,note"
    )
    .unwrap();
    csv.flush().unwrap();
    let csv_name = csv_path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "soak.csv".to_string());
    println!("soak_csv_file: {csv_name}");

    let temp = tempfile::tempdir().unwrap();
    let vault = temp.path().join("vault");
    let cache = temp.path().join("cache");
    NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
    let note =
        NoteService::open(&vault, Some(cache), Arc::new(SystemClock) as Arc<dyn Clock>).unwrap();
    let created = note
        .create(
            CreateInput {
                title: "QA soak public note".into(),
                body: "公开正文 qa-soak-anchor-9271".into(),
                ..Default::default()
            },
            Actor::Human,
        )
        .unwrap();
    let note_id = created.note.id;
    let server = HttpServerHandle::start(
        note.clone(),
        HttpServerConfig {
            bind_addr: "127.0.0.1".to_string(),
            port: 0,
            permissions: McpPermissions::NONE,
            bearer_token: token.to_string(),
            tls: None,
            config_dir: None,
        },
    )
    .unwrap();
    let addr = server.local_addr();
    let url = format!("http://{addr}/mcp");
    assert!(server.is_running());
    println!(
        "soak_config: seconds={duration_secs} concurrency={concurrency} interval_ms={interval_ms} sample_ms={sample_ms} warmup_s={warmup_secs} max_growth_bytes={max_growth_bytes} growth_step_bytes={growth_step_bytes} growth_window={growth_window} growth_min_bytes={growth_min_bytes} max_errors={max_errors} server=loopback"
    );

    let stop = Arc::new(AtomicBool::new(false));
    let requests_done = Arc::new(AtomicU64::new(0));
    let errors = Arc::new(AtomicU64::new(0));
    let in_flight = Arc::new(AtomicUsize::new(0));
    let max_in_flight = Arc::new(AtomicUsize::new(0));
    let window_latencies = Arc::new(Mutex::new(Vec::<f64>::new()));
    let last_error = Arc::new(Mutex::new(None::<String>));

    let mut workers = Vec::new();
    for worker_index in 0..concurrency {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(10)))
            .build()
            .new_agent();
        let url = url.clone();
        let note_id = note_id.clone();
        let stop = Arc::clone(&stop);
        let requests_done = Arc::clone(&requests_done);
        let errors = Arc::clone(&errors);
        let in_flight = Arc::clone(&in_flight);
        let max_in_flight = Arc::clone(&max_in_flight);
        let window_latencies = Arc::clone(&window_latencies);
        let last_error = Arc::clone(&last_error);
        workers.push(thread::spawn(move || {
            let mut seq = worker_index;
            while !stop.load(Ordering::Relaxed) {
                let kind = match seq % 4 {
                    0 => WorkKind::Ping,
                    1 => WorkKind::ToolsList,
                    2 => WorkKind::Search,
                    _ => WorkKind::Read,
                };
                let body = request_for(kind, seq, &note_id).to_string();
                let now_in_flight = in_flight.fetch_add(1, Ordering::Relaxed) + 1;
                max_in_flight.fetch_max(now_in_flight, Ordering::Relaxed);
                let started = Instant::now();
                let outcome: Result<(u16, Result<String, String>), String> = agent
                    .post(&url)
                    .header("Authorization", &format!("Bearer {token}"))
                    .header("Content-Type", "application/json")
                    .send(&body)
                    .map(|mut response| {
                        let status = response.status().as_u16();
                        let text = response
                            .body_mut()
                            .read_to_string()
                            .map_err(|error| format!("read body: {error}"));
                        (status, text)
                    })
                    .map_err(|error| format!("HTTP transport error: {error}"));
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                in_flight.fetch_sub(1, Ordering::Relaxed);
                requests_done.fetch_add(1, Ordering::Relaxed);
                window_latencies.lock().unwrap().push(elapsed_ms);
                let failure = match outcome {
                    Ok((200, Ok(body))) => validate_response(seq, &body, kind).err(),
                    Ok((status, Ok(body))) => Some(format!(
                        "unexpected HTTP status {status}: {}",
                        &body[..body.len().min(200)]
                    )),
                    Ok((status, Err(error))) => Some(format!("HTTP {status} body error: {error}")),
                    Err(error) => Some(error),
                };
                if let Some(failure) = failure {
                    errors.fetch_add(1, Ordering::Relaxed);
                    *last_error.lock().unwrap() = Some(failure);
                }
                seq = seq.saturating_add(concurrency);
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                if interval_ms > 0 {
                    thread::sleep(Duration::from_millis(interval_ms));
                }
            }
        }));
    }

    let start = Instant::now();
    let deadline = start + Duration::from_secs(duration_secs);
    let sample_interval = Duration::from_millis(sample_ms);
    let os_interval = Duration::from_millis((sample_ms * 5).max(5000));
    let warmup = Duration::from_secs(warmup_secs);
    let mut next_tick = start;
    let mut cached_os = OsMetrics {
        rss_bytes: None,
        threads: None,
        handles_or_fds: None,
    };
    let mut last_os_at: Option<Instant> = None;
    let mut baseline_live: Option<usize> = None;
    let mut last_live: Option<usize> = None;
    let mut growth_streak = 0usize;
    let mut growth_streak_start = 0usize;
    let mut stop_reason: Option<String> = None;

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let wake_at = next_tick.min(deadline);
        if wake_at > now {
            thread::sleep(wake_at - now);
        }
        if Instant::now() >= deadline {
            break;
        }
        if last_os_at.is_none_or(|at| at.elapsed() >= os_interval) {
            cached_os = sample_os();
            last_os_at = Some(Instant::now());
        }
        let elapsed = start.elapsed().as_secs_f64();
        let mut latencies = {
            let mut guard = window_latencies.lock().unwrap();
            std::mem::take(&mut *guard)
        };
        latencies.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let p50 = percentile(&latencies, 50.0);
        let p95 = percentile(&latencies, 95.0);
        let live = LIVE_BYTES.load(Ordering::Relaxed);
        let peak = PEAK_BYTES.load(Ordering::Relaxed);
        let requests = requests_done.load(Ordering::Relaxed);
        let errors_now = errors.load(Ordering::Relaxed);
        let max_in_flight_now = max_in_flight.load(Ordering::Relaxed);

        let note = if elapsed < warmup.as_secs_f64() {
            "warmup"
        } else {
            "sample"
        };
        if elapsed >= warmup.as_secs_f64() {
            if baseline_live.is_none() {
                baseline_live = Some(live);
            }
            if let Some(base_live) = baseline_live {
                let growth = live.saturating_sub(base_live);
                if growth > max_growth_bytes {
                    stop_reason = Some(format!(
                        "live_heap_growth_{growth}_bytes_exceeds_{max_growth_bytes}"
                    ));
                }
            }
            if let Some(previous) = last_live {
                if live > previous && live - previous >= growth_step_bytes {
                    growth_streak += 1;
                    if growth_streak == 1 {
                        growth_streak_start = previous;
                    }
                } else {
                    growth_streak = 0;
                    growth_streak_start = 0;
                }
                if growth_streak >= growth_window {
                    let growth = live.saturating_sub(growth_streak_start);
                    if growth >= growth_min_bytes {
                        stop_reason = Some(format!(
                            "sustained_live_growth_{growth_streak}_samples_{growth}_bytes"
                        ));
                    }
                }
            }
            last_live = Some(live);
        } else {
            last_live = Some(live);
        }
        let row_note = if let Some(reason) = stop_reason.as_deref() {
            format!("STOP:{reason}")
        } else {
            note.to_string()
        };
        write_row(
            &mut csv,
            &Row {
                elapsed_s: elapsed,
                requests,
                errors: errors_now,
                latency_ms_p50: p50,
                latency_ms_p95: p95,
                live_bytes: live,
                peak_bytes: peak,
                rss_bytes: cached_os.rss_bytes,
                threads: cached_os.threads,
                handles_or_fds: cached_os.handles_or_fds,
                max_in_flight: max_in_flight_now,
                concurrency,
                interval_ms,
                note: &row_note,
            },
            true,
        );
        if stop_reason.is_some() {
            stop.store(true, Ordering::SeqCst);
            break;
        }
        next_tick += sample_interval;
        if next_tick < Instant::now() {
            next_tick = Instant::now() + sample_interval;
        }
    }

    stop.store(true, Ordering::SeqCst);
    for worker in workers {
        worker.join().unwrap();
    }
    server.shutdown();

    let mut latencies = {
        let mut guard = window_latencies.lock().unwrap();
        std::mem::take(&mut *guard)
    };
    latencies.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let final_requests = requests_done.load(Ordering::Relaxed);
    let final_errors = errors.load(Ordering::Relaxed);
    let final_live = LIVE_BYTES.load(Ordering::Relaxed);
    let final_peak = PEAK_BYTES.load(Ordering::Relaxed);
    let elapsed = start.elapsed().as_secs_f64();
    write_row(
        &mut csv,
        &Row {
            elapsed_s: elapsed,
            requests: final_requests,
            errors: final_errors,
            latency_ms_p50: percentile(&latencies, 50.0),
            latency_ms_p95: percentile(&latencies, 95.0),
            live_bytes: final_live,
            peak_bytes: final_peak,
            rss_bytes: cached_os.rss_bytes,
            threads: cached_os.threads,
            handles_or_fds: cached_os.handles_or_fds,
            max_in_flight: max_in_flight.load(Ordering::Relaxed),
            concurrency,
            interval_ms,
            note: if stop_reason.is_some() {
                "stopped"
            } else {
                "complete"
            },
        },
        true,
    );

    let baseline = baseline_live.unwrap_or(final_live);
    let final_growth = final_live.saturating_sub(baseline);
    println!(
        "SOAK_RESULT elapsed_s={elapsed:.3} requests={final_requests} errors={final_errors} concurrency={concurrency} interval_ms={interval_ms} max_in_flight={} live_bytes={final_live} peak_bytes={final_peak} baseline_live_bytes={baseline} final_growth_bytes={final_growth} rss_bytes={} threads={} handles_or_fds={} csv={csv_name}",
        max_in_flight.load(Ordering::Relaxed),
        option_u64(cached_os.rss_bytes),
        option_u64(cached_os.threads),
        option_u64(cached_os.handles_or_fds),
    );
    if let Some(reason) = stop_reason.as_deref() {
        println!("SOAK_STOP reason={reason}");
    }

    if let Some(reason) = stop_reason {
        panic!(
            "soak stopped early: {reason}; inspect {csv_name}, locate the allocation source, fix it and rerun the whole soak from the beginning"
        );
    }
    if final_errors > max_errors {
        let detail = last_error.lock().unwrap().clone().unwrap_or_default();
        panic!(
            "soak observed {final_errors} request errors (allowed {max_errors}); last error: {detail}; inspect {csv_name}"
        );
    }
}
