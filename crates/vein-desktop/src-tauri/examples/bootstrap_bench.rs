//! Reproducible bootstrap benchmark over synthetic, real Markdown note files.
//!
//! Measures the real `DesktopBackend` (no WebView/GUI): launch/open time,
//! `bootstrap()` time + serialized JSON size, the `folders()` startup call,
//! the first single-note read, and process heap/RSS peaks. The vault is built
//! from valid managed Markdown files on disk, not an in-memory mock.
//!
//! Run with:
//!   cargo run --release -p vein-desktop --example bootstrap_bench -- 1000 10000

use std::alloc::{GlobalAlloc, Layout, System};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use vein_desktop::desktop_backend::DesktopBackend;

struct TrackingAllocator;

static CURRENT: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

fn record_alloc(delta: usize) {
    let current = CURRENT.fetch_add(delta, Ordering::Relaxed) + delta;
    let mut peak = PEAK.load(Ordering::Relaxed);
    while current > peak {
        match PEAK.compare_exchange_weak(peak, current, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => break,
            Err(observed) => peak = observed,
        }
    }
}

unsafe impl GlobalAlloc for TrackingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            record_alloc(layout.size());
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) };
        CURRENT.fetch_sub(layout.size(), Ordering::Relaxed);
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
                CURRENT.fetch_sub(layout.size() - new_size, Ordering::Relaxed);
            }
        }
        new_ptr
    }
}

#[global_allocator]
static ALLOCATOR: TrackingAllocator = TrackingAllocator;

fn heap_peak() -> usize {
    PEAK.load(Ordering::Relaxed)
}

fn heap_current() -> usize {
    CURRENT.load(Ordering::Relaxed)
}

#[cfg(windows)]
fn rss_peak_bytes() -> u64 {
    use std::mem::size_of;
    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut core::ffi::c_void;
        fn K32GetProcessMemoryInfo(
            process: *mut core::ffi::c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }
    let mut counters = ProcessMemoryCounters {
        cb: size_of::<ProcessMemoryCounters>() as u32,
        page_fault_count: 0,
        peak_working_set_size: 0,
        working_set_size: 0,
        quota_peak_paged_pool_usage: 0,
        quota_paged_pool_usage: 0,
        quota_peak_non_paged_pool_usage: 0,
        quota_non_paged_pool_usage: 0,
        pagefile_usage: 0,
        peak_pagefile_usage: 0,
    };
    let ok = unsafe {
        K32GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut counters,
            size_of::<ProcessMemoryCounters>() as u32,
        )
    };
    if ok != 0 {
        counters.peak_working_set_size as u64
    } else {
        0
    }
}

#[cfg(not(windows))]
fn rss_peak_bytes() -> u64 {
    0
}

/// Canonical Crockford-base32 ULID for a small index (leading digit stays `0`).
fn ulid_for(index: u128) -> String {
    const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut value = index;
    let mut out = [b'0'; 26];
    for slot in out.iter_mut().rev() {
        *slot = ALPHABET[(value & 31) as usize];
        value >>= 5;
    }
    String::from_utf8(out.to_vec()).expect("alphabet is ASCII")
}

const PARAGRAPH: &str = "知脉把每一篇笔记保存为本地 Markdown 文件，正文是唯一真源，索引、链接与图谱都从磁盘重新长出来。这篇合成笔记只用于可复现的桌面端启动基准，内容为公开的普通中文说明文字，不包含任何个人数据、密钥或真实用户记录。为了让正文体量与真实笔记接近，每个段落都会重复完整的句子，并穿插列表、链接与代码块，以便测量真实的文件读取、frontmatter 解析与 JSON 序列化开销。";

fn note_body(index: usize) -> String {
    let next = (index + 1) % 1000 + 1;
    let mut body = String::with_capacity(4200);
    body.push_str("## 概述\n\n");
    for _ in 0..3 {
        body.push_str(PARAGRAPH);
        body.push_str("\n\n");
    }
    body.push_str("## 要点\n\n");
    body.push_str("- 第一项：Markdown 文件是唯一真源，索引可以重建。\n");
    body.push_str("- 第二项：信任与复核由 frontmatter 字段和正文摘要共同约束。\n");
    body.push_str(&format!(
        "- 第三项：链接到 [[合成笔记 {next:04}]]，用于保持真实笔记之间的连接形态。\n\n"
    ));
    body.push_str("## 详细说明\n\n");
    for _ in 0..4 {
        body.push_str(PARAGRAPH);
        body.push_str("\n\n");
    }
    body.push_str("```text\n");
    body.push_str("vein note read --id <ULID>\n");
    body.push_str("```\n\n");
    body.push_str("最后一段保留普通中文句子，作为正文长度与序列化测试的稳定尾部。\n");
    body
}

fn write_note(path: &Path, index: usize) -> usize {
    let id = ulid_for(index as u128 + 1);
    let day = (index % 28) + 1;
    let body = note_body(index);
    let frontmatter = format!(
        "---\nschema: 1\nid: {id}\ntitle: 合成笔记 {:04}\nsummary: 启动基准使用的合成笔记 {:04}，用于测量真实 Markdown 文件的元数据优先加载。\nkind: knowledge\nstatus: active\nfolder: 基准\ntags:\n  - 基准\naliases: []\napplies_to:\n  - 桌面启动基准\nsources: []\ncreated_at: 2026-01-01T00:00:{day:02}Z\nupdated_at: 2026-01-01T00:00:{day:02}Z\nverified_by: human\nverified_at: 2026-01-01\nverification_basis: 合成基准数据\nreview_after: 2027-01-01\ntrust: trusted\norigin: human\n---\n",
        index + 1,
        index + 1,
    );
    let text = format!("{frontmatter}{body}");
    fs::write(path, &text).expect("write synthetic Markdown note");
    text.len()
}

fn create_vault(root: &Path, count: usize) -> (PathBuf, usize) {
    let vault = root.join("vault");
    let cache = root.join("cache");
    let config = root.join("config");
    let notes = vault.join("notes");
    for group in 0..10 {
        fs::create_dir_all(notes.join(format!("group-{group:02}"))).expect("create notes dir");
    }
    fs::create_dir_all(&cache).expect("create cache dir");
    fs::create_dir_all(&config).expect("create config dir");
    let mut total_bytes = 0usize;
    for index in 0..count {
        let group = index % 10;
        let name = format!("note-{index:05}.md");
        let path = notes.join(format!("group-{group:02}")).join(name);
        total_bytes += write_note(&path, index);
    }
    (vault, total_bytes)
}

fn kb(bytes: usize) -> f64 {
    bytes as f64 / 1024.0
}

fn mb(bytes: usize) -> f64 {
    bytes as f64 / (1024.0 * 1024.0)
}

fn run_one(count: usize) {
    let root = tempfile::tempdir().expect("temp benchmark root");
    let (vault, body_bytes) = create_vault(root.path(), count);
    let cache = root.path().join("cache");
    let config = root.path().join("config");

    let start = Instant::now();
    let mut backend =
        DesktopBackend::open(&vault, Some(cache), config).expect("open benchmark backend");
    let open_ms = start.elapsed().as_secs_f64() * 1000.0;
    let heap_after_open = heap_peak();
    let rss_after_open = rss_peak_bytes();

    let start = Instant::now();
    let boot = backend.bootstrap(false).expect("bootstrap benchmark vault");
    let bootstrap_ms = start.elapsed().as_secs_f64() * 1000.0;
    let bootstrap_payload =
        serde_json::to_vec(&boot).expect("serialize bootstrap workspace snapshot");
    let heap_after_bootstrap = heap_peak();
    let rss_after_bootstrap = rss_peak_bytes();

    let start = Instant::now();
    let folders = backend.folders().expect("list folders");
    let folders_ms = start.elapsed().as_secs_f64() * 1000.0;
    let folders_payload = serde_json::to_vec(&folders).expect("serialize folder listing");
    let heap_after_folders = heap_peak();
    let rss_after_folders = rss_peak_bytes();

    let first_id = boot
        .workspace
        .notes
        .first()
        .map(|note| note.id.clone())
        .unwrap_or_default();
    let first_path = boot
        .workspace
        .notes
        .first()
        .map(|note| note.path.clone())
        .unwrap_or_default();
    let start = Instant::now();
    let first = backend
        .read_note_at(&first_id, Some(&first_path))
        .expect("read first note on demand");
    let first_read_ms = start.elapsed().as_secs_f64() * 1000.0;
    let heap_after_first_read = heap_peak();
    let rss_after_first_read = rss_peak_bytes();

    let start = Instant::now();
    let workspace_only = backend.workspace_load(false).expect("workspace load only");
    let workspace_load_ms = start.elapsed().as_secs_f64() * 1000.0;
    let workspace_only_payload =
        serde_json::to_vec(&workspace_only).expect("serialize workspace snapshot only");
    let heap_after_workspace_only = heap_peak();
    let start = Instant::now();
    let runtime_only = backend.runtime_snapshot();
    let runtime_snapshot_ms = start.elapsed().as_secs_f64() * 1000.0;
    let runtime_only_payload =
        serde_json::to_vec(&runtime_only).expect("serialize runtime snapshot");
    let heap_after_runtime = heap_peak();
    let rss_after_runtime = rss_peak_bytes();
    let start = Instant::now();
    let by_id = backend.read_note(&first_id).expect("read first note by id");
    let first_read_by_id_ms = start.elapsed().as_secs_f64() * 1000.0;
    let heap_after_id_read = heap_peak();

    println!("== vein-desktop bootstrap benchmark ==");
    println!("notes: {count}");
    println!(
        "synthetic_markdown_bytes: {} ({:.1} MiB, avg {:.1} KiB/file)",
        body_bytes,
        mb(body_bytes),
        body_bytes as f64 / count as f64 / 1024.0
    );
    println!("open_ms: {open_ms:.1}");
    println!("bootstrap_ms: {bootstrap_ms:.1}");
    println!(
        "bootstrap_json_bytes: {} ({:.1} KiB)",
        bootstrap_payload.len(),
        kb(bootstrap_payload.len())
    );
    println!("folders_ms: {folders_ms:.1}");
    println!(
        "folders_json_bytes: {} ({:.1} KiB)",
        folders_payload.len(),
        kb(folders_payload.len())
    );
    println!(
        "startup_after_open_ms: {:.1}",
        open_ms + bootstrap_ms + folders_ms
    );
    println!(
        "startup_bootstrap_folders_ms: {:.1}",
        bootstrap_ms + folders_ms
    );
    println!("workspace_load_only_ms: {workspace_load_ms:.1}");
    println!(
        "workspace_load_only_json_bytes: {} ({:.1} KiB)",
        workspace_only_payload.len(),
        kb(workspace_only_payload.len())
    );
    println!("runtime_snapshot_only_ms: {runtime_snapshot_ms:.1}");
    println!(
        "runtime_snapshot_only_json_bytes: {} ({:.1} KiB)",
        runtime_only_payload.len(),
        kb(runtime_only_payload.len())
    );
    println!(
        "first_note_read_ms: {first_read_ms:.1} (path_hint, content_loaded={}, markdown_chars={})",
        first.content_loaded,
        first.markdown.chars().count()
    );
    println!(
        "heap_peak_after_first_read_bytes: {heap_after_first_read} ({:.1} MiB)",
        mb(heap_after_first_read)
    );
    println!("rss_peak_after_first_read_bytes: {rss_after_first_read}");
    println!(
        "heap_peak_after_workspace_only_bytes: {heap_after_workspace_only} ({:.1} MiB)",
        mb(heap_after_workspace_only)
    );
    println!(
        "heap_peak_after_full_runtime_snapshot_bytes: {heap_after_runtime} ({:.1} MiB)",
        mb(heap_after_runtime)
    );
    println!("rss_peak_after_full_runtime_snapshot_bytes: {rss_after_runtime}");
    println!(
        "heap_peak_after_id_read_bytes: {heap_after_id_read} ({:.1} MiB)",
        mb(heap_after_id_read)
    );
    println!(
        "first_note_read_by_id_ms: {first_read_by_id_ms:.1} (core id lookup, content_loaded={}, markdown_chars={})",
        by_id.content_loaded,
        by_id.markdown.chars().count()
    );
    println!("heap_current_before_open_bytes: {}", heap_current());
    println!(
        "heap_peak_after_open_bytes: {heap_after_open} ({:.1} MiB)",
        mb(heap_after_open)
    );
    println!(
        "heap_peak_after_bootstrap_bytes: {heap_after_bootstrap} ({:.1} MiB)",
        mb(heap_after_bootstrap)
    );
    println!(
        "heap_peak_after_folders_bytes: {heap_after_folders} ({:.1} MiB)",
        mb(heap_after_folders)
    );
    println!("rss_peak_after_open_bytes: {}", rss_after_open);
    println!("rss_peak_after_bootstrap_bytes: {}", rss_after_bootstrap);
    println!("rss_peak_after_folders_bytes: {}", rss_after_folders);
}

fn main() {
    let mut sizes: Vec<usize> = std::env::args()
        .skip(1)
        .filter_map(|arg| arg.parse::<usize>().ok())
        .collect();
    if sizes.is_empty() {
        sizes = vec![1000, 10000];
    }
    for (index, size) in sizes.into_iter().enumerate() {
        if index > 0 {
            println!();
        }
        run_one(size);
    }
}
