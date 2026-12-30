use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use tantivy::collector::{Count, TopDocs};
use tantivy::query::{BooleanQuery, Occur, Query, RangeQuery};
use tantivy::schema::{
    Field, IndexRecordOption, Schema, TantivyDocument, TextFieldIndexing, TextOptions, Value as _,
};
use tantivy::tokenizer::{LowerCaser, RegexTokenizer, TextAnalyzer, TokenStream};
use tantivy::{Index, IndexWriter, Term};
use tantivy_jieba::JiebaTokenizer;
use ulid::Ulid;

use crate::config::VaultConfig;
use crate::diagnostics::{DiagValue, record as record_diagnostic};
use crate::error::{CoreError, Result, io_context};
use crate::fault;
use crate::links::{LinkGraph, SourceDoc, build_link_graph_refs};
use crate::markdown::ParsedDocument;
use crate::model::{NoteStatus, TrustState, assess_trust};
use crate::path_safety::{is_ignored_rel_path, normalize_note_rel_path};
use crate::platform::{atomic_replace, stat_file};
use crate::store::{build_source_doc_from_parsed, load_note_unchecked, scan_note_files};

pub const FORMAT_VERSION: &str = "v2";
pub const MANIFEST_SCHEMA: u32 = 2;
pub const PENDING_VERSION: u32 = 1;
pub const PENDING_DIR: &str = "pending";
pub const GRAPH_PENDING_DIR: &str = "graph-pending";
pub const MANIFEST_META_FILE: &str = "manifest.meta";
pub const JIEBA_TOKENIZER: &str = "vein_jieba";
pub const CODE_TOKENIZER: &str = "vein_code";
pub const EPOCH_ORDINAL: i64 = 719_163; // NaiveDate::from_ymd(1970,1,1).num_days_from_ce()

#[derive(Clone, Debug)]
pub struct IndexFields {
    pub schema: Schema,
    pub path: Field,
    pub id: Field,
    pub title: Field,
    pub aliases: Field,
    pub summary: Field,
    pub body: Field,
    pub code: Field,
    pub tags: Field,
    pub tags_text: Field,
    pub applies_to: Field,
    pub kind: Field,
    pub status: Field,
    pub active_state: Field,
    pub trust_effective: Field,
    pub verified_at_day: Field,
    pub review_after_day: Field,
    pub expires_at_day: Field,
    pub request_id: Field,
}

impl IndexFields {
    pub fn new() -> Self {
        let mut builder = Schema::builder();
        let natural_indexing = TextFieldIndexing::default()
            .set_tokenizer(JIEBA_TOKENIZER)
            .set_index_option(IndexRecordOption::WithFreqsAndPositions);
        let natural = TextOptions::default().set_indexing_options(natural_indexing);
        let code_indexing = TextFieldIndexing::default()
            .set_tokenizer(CODE_TOKENIZER)
            .set_index_option(IndexRecordOption::WithFreqsAndPositions);
        let code = TextOptions::default().set_indexing_options(code_indexing);
        let raw = TextOptions::default().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer("raw")
                .set_index_option(IndexRecordOption::Basic),
        );
        let stored_raw = TextOptions::default().set_stored().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer("raw")
                .set_index_option(IndexRecordOption::Basic),
        );
        let path = builder.add_text_field("path", stored_raw.clone());
        let id = builder.add_text_field("id", stored_raw);
        let title = builder.add_text_field("title", natural.clone());
        let aliases = builder.add_text_field("aliases", natural.clone());
        let summary = builder.add_text_field("summary", natural.clone());
        let body = builder.add_text_field("body", natural.clone());
        let code = builder.add_text_field("code", code);
        let tags = builder.add_text_field("tags", raw.clone());
        let tags_text = builder.add_text_field("tags_text", natural.clone());
        let applies_to = builder.add_text_field("applies_to", natural.clone());
        let kind = builder.add_text_field("kind", raw.clone());
        let status = builder.add_text_field("status", raw.clone());
        let active_state = builder.add_text_field("active_state", raw.clone());
        let trust_effective = builder.add_text_field("trust_effective", raw.clone());
        let request_id = builder.add_text_field("request_id", raw);
        let verified_at_day = builder.add_i64_field("verified_at_day", tantivy::schema::INDEXED);
        let review_after_day = builder.add_i64_field("review_after_day", tantivy::schema::INDEXED);
        let expires_at_day = builder.add_i64_field("expires_at_day", tantivy::schema::INDEXED);
        Self {
            schema: builder.build(),
            path,
            id,
            title,
            aliases,
            summary,
            body,
            code,
            tags,
            tags_text,
            applies_to,
            kind,
            status,
            active_state,
            trust_effective,
            verified_at_day,
            review_after_day,
            expires_at_day,
            request_id,
        }
    }
}

impl Default for IndexFields {
    fn default() -> Self {
        Self::new()
    }
}

fn register_tokenizers(index: &Index) -> Result<()> {
    let jieba = TextAnalyzer::builder(JiebaTokenizer::new())
        .filter(LowerCaser)
        .build();
    index.tokenizers().register(JIEBA_TOKENIZER, jieba);
    let code_tokenizer = RegexTokenizer::new(r"[A-Za-z0-9_.:/-]+")
        .map_err(|err| CoreError::internal(format!("failed to build code tokenizer: {err}")))?;
    let code = TextAnalyzer::builder(code_tokenizer)
        .filter(LowerCaser)
        .build();
    index.tokenizers().register(CODE_TOKENIZER, code);
    Ok(())
}

pub fn create_index(index_dir: &Path) -> Result<(Index, IndexFields)> {
    fs::create_dir_all(index_dir).map_err(|err| io_context("failed to create index dir", err))?;
    let fields = IndexFields::new();
    let index = Index::create_in_dir(index_dir, fields.schema.clone())
        .map_err(|err| CoreError::index_unavailable(format!("failed to create index: {err}")))?;
    register_tokenizers(&index)?;
    Ok((index, fields))
}

pub fn open_index(index_dir: &Path) -> Result<(Index, IndexFields)> {
    let fields = IndexFields::new();
    let index = Index::open_in_dir(index_dir)
        .map_err(|err| CoreError::index_unavailable(format!("failed to open index: {err}")))?;
    if index.schema() != fields.schema {
        return Err(CoreError::index_unavailable(
            "index schema does not match this note version",
        ));
    }
    register_tokenizers(&index)?;
    Ok((index, fields))
}

pub fn vault_cache_dir(cache_base: &Path, vault_root: &Path) -> PathBuf {
    let canonical = vault_root.to_string_lossy();
    let key = blake3::hash(canonical.as_bytes()).to_hex();
    cache_base.join(&key[..32]).join(FORMAT_VERSION)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestEntry {
    pub id: Option<String>,
    pub size: u64,
    pub mtime_ns: i64,
    pub revision: String,
    /// Internal create idempotency marker. Older caches do not have this
    /// field; `manifest.meta` records whether every entry was written by a
    /// reader that knows about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    /// Digest of the graph `SourceDoc` projection for this path. Lets the
    /// write fast path avoid marking the graph for metadata-only updates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_digest: Option<String>,
}

pub type Manifest = BTreeMap<String, ManifestEntry>;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ManifestMeta {
    schema: u32,
}

/// One durable pending index change. It is recorded *before* the Markdown
/// commit and carries the exact revision the commit will produce (or `None`
/// for a deletion / moved-away path). Later index runs only consume a record
/// once the file on disk matches that expectation, which makes concurrent
/// writers and indexers safe without holding the vault lock on the read path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingChange {
    #[serde(default = "default_pending_version")]
    pub version: u32,
    pub path: String,
    #[serde(default)]
    pub expected_revision: Option<String>,
}

fn default_pending_version() -> u32 {
    PENDING_VERSION
}

#[derive(Debug, Clone)]
pub(crate) struct PendingRecord {
    pub file_name: String,
    pub change: PendingChange,
}

#[derive(Debug, Clone, Default)]
struct PendingList {
    records: Vec<PendingRecord>,
    corrupt_files: Vec<String>,
}

/// Catalog update produced by an incremental pending apply.
#[derive(Debug, Clone)]
pub struct AppliedCatalogEntry {
    pub path: String,
    pub id: Option<String>,
    pub request_id: Option<String>,
    pub removed: bool,
}

#[derive(Debug, Clone)]
pub struct PendingOutcome {
    pub generation: String,
    pub generation_dir: PathBuf,
    pub changed: bool,
    pub upserts: usize,
    pub deletes: usize,
    pub read_files: usize,
    pub applied: Vec<AppliedCatalogEntry>,
    pub remaining: usize,
    pub rebuilt: bool,
    pub manifest_stamp: Option<(u64, i128)>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GraphCache {
    #[serde(default)]
    pub sources: BTreeMap<String, SourceDoc>,
    #[serde(default)]
    pub graph: LinkGraph,
}

/// Borrowed graph-cache view for writing `graph.json` without cloning every
/// source document and graph edge just to serialize them.
#[derive(Serialize)]
struct GraphCacheRef<'a> {
    sources: &'a BTreeMap<String, SourceDoc>,
    graph: &'a LinkGraph,
}

#[derive(Debug, Clone, Default)]
pub struct IndexDocData {
    pub path: String,
    pub id: Option<String>,
    pub title: String,
    pub aliases: Vec<String>,
    pub summary: Option<String>,
    pub tags: Vec<String>,
    pub applies_to: Vec<String>,
    pub kind: String,
    pub status: String,
    pub active_state: String,
    pub trust_effective: String,
    pub verified_at_day: Option<i64>,
    pub review_after_day: Option<i64>,
    pub expires_at_day: Option<i64>,
    pub request_id: Option<String>,
    pub body_text: String,
    pub code_text: String,
}

pub fn date_to_day(date: NaiveDate) -> i64 {
    date.num_days_from_ce() as i64 - EPOCH_ORDINAL
}

pub fn build_index_doc_data(rel: &str, parsed: &ParsedDocument) -> IndexDocData {
    match &parsed.note {
        Some(note) => {
            let meta = &note.metadata;
            let (body_text, code_text) = extract_text_and_code(&note.body);
            let inactive = meta.status != NoteStatus::Active || meta.superseded_by.is_some();
            let trust_effective = assess_trust(meta, &note.body).effective;
            IndexDocData {
                path: rel.to_string(),
                id: Some(meta.id.clone()),
                title: meta.title.clone(),
                aliases: meta.aliases.clone(),
                summary: meta.summary.clone(),
                tags: meta.tags.clone(),
                applies_to: meta.applies_to.clone(),
                kind: meta.kind.as_str().to_string(),
                status: meta.status.as_str().to_string(),
                active_state: if inactive { "inactive" } else { "active" }.to_string(),
                trust_effective: trust_effective.as_str().to_string(),
                verified_at_day: meta.verified_at.map(date_to_day),
                review_after_day: meta.review_after.map(date_to_day),
                expires_at_day: meta.expires_at.map(date_to_day),
                request_id: meta.request_id.clone(),
                body_text,
                code_text,
            }
        }
        None => {
            let (body_text, code_text) = extract_text_and_code(&parsed.body);
            IndexDocData {
                path: rel.to_string(),
                id: None,
                title: parsed.title_fallback.clone(),
                aliases: Vec::new(),
                summary: None,
                tags: Vec::new(),
                applies_to: Vec::new(),
                kind: "knowledge".to_string(),
                status: "active".to_string(),
                active_state: "active".to_string(),
                trust_effective: TrustState::Untrusted.as_str().to_string(),
                verified_at_day: None,
                review_after_day: None,
                expires_at_day: None,
                request_id: None,
                body_text,
                code_text,
            }
        }
    }
}

/// Split natural-language text from code examples. Fenced blocks and inline
/// code go to the code field; code-like tokens in prose are added to `code`
/// so error codes/identifiers stay searchable.
pub fn extract_text_and_code(body: &str) -> (String, String) {
    // Encrypted secret blocks are opaque content. Never index their payload
    // (ciphertext or anything accidentally pasted inside a `vein-secret`
    // fence); masking preserves line structure for the remaining parser.
    let masked_body = crate::secret::mask_secret_blocks(body);
    let mut text_lines: Vec<String> = Vec::new();
    let mut code_parts: Vec<String> = Vec::new();
    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;
    for line in masked_body.split('\n') {
        let line = line.trim_end_matches('\r');
        let trimmed = line.trim_start();
        let first = trimmed.chars().next();
        if !in_fence {
            if let Some(ch) = first
                && (ch == '`' || ch == '~')
            {
                let run = trimmed.chars().take_while(|c| *c == ch).count();
                if run >= 3 {
                    in_fence = true;
                    fence_char = ch;
                    fence_len = run;
                    continue;
                }
            }
        } else {
            let run = trimmed.chars().take_while(|c| *c == fence_char).count();
            if run >= fence_len {
                in_fence = false;
                continue;
            }
            code_parts.push(line.to_string());
            continue;
        }
        let (text, inline_code) = split_inline_code(line);
        code_parts.extend(inline_code);
        text_lines.push(text);
    }
    let text = text_lines.join("\n");
    let mut code_tokens = extract_code_like_tokens(&text);
    code_parts.append(&mut code_tokens);
    (text, code_parts.join("\n"))
}

fn split_inline_code(line: &str) -> (String, Vec<String>) {
    let mut text = String::new();
    let mut code = Vec::new();
    let bytes = line.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'`' {
            let next = line[i..]
                .find('`')
                .map(|pos| i + pos)
                .unwrap_or(bytes.len());
            text.push_str(&line[i..next]);
            i = next;
            continue;
        }
        let run = bytes[i..].iter().take_while(|b| **b == b'`').count();
        let mut cursor = i + run;
        let mut found = None;
        while cursor < bytes.len() {
            if bytes[cursor] == b'`' {
                let close = bytes[cursor..].iter().take_while(|b| **b == b'`').count();
                if close == run {
                    found = Some((cursor, cursor + close));
                    break;
                }
                cursor += close;
            } else {
                cursor += 1;
            }
        }
        if let Some((end, after)) = found {
            code.push(line[i + run..end].trim().to_string());
            text.push(' ');
            i = after;
        } else {
            text.push_str(&line[i..i + run]);
            i += run;
        }
    }
    (text, code)
}

fn extract_code_like_tokens(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let is_token_char =
        |ch: char| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '/' | '-' | '+');
    let flush = |token: &mut String, out: &mut Vec<String>| {
        if token.len() < 2 {
            token.clear();
            return;
        }
        let has_special = token
            .chars()
            .any(|c| matches!(c, '_' | '.' | ':' | '/' | '-' | '+'));
        let has_digit = token.chars().any(|c| c.is_ascii_digit());
        let all_upper = token.chars().filter(|c| c.is_ascii_alphabetic()).count() >= 3
            && token
                .chars()
                .filter(|c| c.is_ascii_alphabetic())
                .all(|c| c.is_ascii_uppercase());
        if has_special || has_digit || all_upper {
            out.push(token.clone());
        }
        token.clear();
    };
    for ch in text.chars() {
        if is_token_char(ch) {
            current.push(ch);
        } else {
            flush(&mut current, &mut tokens);
        }
    }
    flush(&mut current, &mut tokens);
    tokens
}

fn make_document(fields: &IndexFields, data: &IndexDocData) -> TantivyDocument {
    let mut doc = TantivyDocument::new();
    doc.add_text(fields.path, &data.path);
    if let Some(id) = &data.id {
        doc.add_text(fields.id, id);
    }
    doc.add_text(fields.title, &data.title);
    for alias in &data.aliases {
        doc.add_text(fields.aliases, alias);
    }
    if let Some(summary) = &data.summary {
        doc.add_text(fields.summary, summary);
    }
    for tag in &data.tags {
        doc.add_text(fields.tags, tag);
    }
    doc.add_text(fields.tags_text, data.tags.join(" "));
    for applies_to in &data.applies_to {
        doc.add_text(fields.applies_to, applies_to);
    }
    doc.add_text(fields.body, &data.body_text);
    doc.add_text(fields.code, &data.code_text);
    doc.add_text(fields.kind, &data.kind);
    doc.add_text(fields.status, &data.status);
    doc.add_text(fields.active_state, &data.active_state);
    doc.add_text(fields.trust_effective, &data.trust_effective);
    if let Some(day) = data.verified_at_day {
        doc.add_i64(fields.verified_at_day, day);
    }
    if let Some(day) = data.review_after_day {
        doc.add_i64(fields.review_after_day, day);
    }
    if let Some(day) = data.expires_at_day {
        doc.add_i64(fields.expires_at_day, day);
    }
    if let Some(request_id) = &data.request_id {
        doc.add_text(fields.request_id, request_id);
    }
    doc
}

#[derive(Debug, Clone)]
pub struct OpenedIndex {
    pub index: Index,
    pub fields: IndexFields,
}

pub struct CurrentCache {
    pub generation: String,
    pub generation_dir: PathBuf,
    pub manifest: Manifest,
    pub graph_cache: GraphCache,
    pub opened: OpenedIndex,
}

struct OpenIndexCache {
    generation: String,
    generation_dir: PathBuf,
    manifest: Manifest,
    opened: OpenedIndex,
}

fn valid_generation_name(name: &str) -> bool {
    name.starts_with("gen-")
        && name.len() > 4
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
}

pub fn read_current_generation(cache_dir: &Path) -> Option<String> {
    let text = fs::read_to_string(cache_dir.join("CURRENT")).ok()?;
    let name = text.trim().to_string();
    if valid_generation_name(&name) {
        Some(name)
    } else {
        None
    }
}

pub fn load_manifest(generation_dir: &Path) -> Option<Manifest> {
    let bytes = fs::read(generation_dir.join("manifest.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn manifest_meta_valid(generation_dir: &Path) -> bool {
    let Ok(bytes) = fs::read(generation_dir.join(MANIFEST_META_FILE)) else {
        return false;
    };
    serde_json::from_slice::<ManifestMeta>(&bytes).is_ok_and(|meta| meta.schema == MANIFEST_SCHEMA)
}

fn write_manifest_meta(generation_dir: &Path) -> Result<()> {
    let bytes = serde_json::to_vec(&ManifestMeta {
        schema: MANIFEST_SCHEMA,
    })
    .map_err(|err| CoreError::internal(format!("failed to encode manifest metadata: {err}")))?;
    atomic_replace(&generation_dir.join(MANIFEST_META_FILE), &bytes)
        .map_err(|err| io_context("failed to write manifest metadata", err))
}

pub fn load_graph_cache(generation_dir: &Path) -> Option<GraphCache> {
    let bytes = fs::read(generation_dir.join("graph.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn pending_changes_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join(PENDING_DIR)
}

pub fn graph_pending_changes_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join(GRAPH_PENDING_DIR)
}

/// Cheap manifest fingerprint used by the in-process derived catalog to notice
/// another process's committed index/metadata rewrite without re-reading the
/// whole manifest on every create. New note entries change the file size;
/// atomic replacement updates mtime as well.
pub(crate) fn manifest_stamp(generation_dir: &Path) -> Option<(u64, i128)> {
    stat_file(&generation_dir.join("manifest.json"))
        .ok()
        .flatten()
        .map(|stat| (stat.size, stat.mtime_ns))
}

/// Parse every pending change record. Temp files are ignored; malformed JSON
/// records are reported separately so a caller can fall back to a full refresh
/// and drop the damaged journal entries after that scan.
fn read_pending_list_in(cache_dir: &Path, dir_name: &str) -> Result<PendingList> {
    let dir = cache_dir.join(dir_name);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(PendingList::default());
        }
        Err(err) => return Err(io_context("failed to read pending index changes", err)),
    };
    let mut list = PendingList::default();
    for entry in entries {
        let entry = entry.map_err(|err| io_context("failed to read pending index changes", err))?;
        let Some(file_name) = entry.file_name().to_str().map(ToOwned::to_owned) else {
            continue;
        };
        if file_name.starts_with('.') || !file_name.ends_with(".json") {
            continue;
        }
        let bytes = match fs::read(entry.path()) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(io_context("failed to read pending index change", err)),
        };
        match serde_json::from_slice::<PendingChange>(&bytes) {
            Ok(change) if change.version == PENDING_VERSION && !change.path.is_empty() => {
                list.records.push(PendingRecord { file_name, change });
            }
            _ => list.corrupt_files.push(file_name),
        }
    }
    list.records
        .sort_by(|left, right| left.file_name.cmp(&right.file_name));
    list.corrupt_files.sort();
    Ok(list)
}

fn read_pending_list(cache_dir: &Path) -> Result<PendingList> {
    read_pending_list_in(cache_dir, PENDING_DIR)
}

fn read_graph_pending_list(cache_dir: &Path) -> Result<PendingList> {
    read_pending_list_in(cache_dir, GRAPH_PENDING_DIR)
}

pub(crate) fn pending_records(cache_dir: &Path) -> Result<Vec<PendingRecord>> {
    let mut list = read_pending_list(cache_dir)?;
    if !list.corrupt_files.is_empty() {
        return Err(CoreError::internal(format!(
            "{} pending index change record(s) are corrupt",
            list.corrupt_files.len()
        )));
    }
    Ok(std::mem::take(&mut list.records))
}

pub fn graph_pending_changes_exist(cache_dir: &Path) -> bool {
    match read_graph_pending_list(cache_dir) {
        Ok(list) => !list.records.is_empty() || !list.corrupt_files.is_empty(),
        Err(_) => true,
    }
}

/// Cheap check used by the search/graph fast path. Any unreadable pending
/// state is treated as "pending" so the caller takes the index lock and
/// falls back to a full scan/rebuild when needed.
pub fn pending_changes_exist(cache_dir: &Path) -> bool {
    match read_pending_list(cache_dir) {
        Ok(list) => !list.records.is_empty() || !list.corrupt_files.is_empty(),
        Err(_) => true,
    }
}

/// Persist pending changes *before* the corresponding Markdown mutation. A
/// failure leaves the caller responsible for invalidating `CURRENT` so the
/// next index operation rebuilds from Markdown instead of trusting a stale
/// committed generation.
pub(crate) fn record_pending_changes(
    cache_dir: &Path,
    changes: &[(String, Option<String>)],
) -> Result<Vec<PathBuf>> {
    if changes.is_empty() {
        return Ok(Vec::new());
    }
    let dir = pending_changes_dir(cache_dir);
    fs::create_dir_all(&dir).map_err(|err| io_context("failed to create pending dir", err))?;
    let mut written = Vec::with_capacity(changes.len());
    for (path, expected_revision) in changes {
        let change = PendingChange {
            version: PENDING_VERSION,
            path: path.clone(),
            expected_revision: expected_revision.clone(),
        };
        let bytes = serde_json::to_vec(&change).map_err(|err| {
            CoreError::internal(format!("failed to encode pending change: {err}"))
        })?;
        let target = dir.join(format!("{}.json", Ulid::generate()));
        atomic_replace(&target, &bytes)
            .map_err(|err| io_context("failed to write pending change", err))?;
        written.push(target);
    }
    Ok(written)
}

/// Mark paths whose graph source projection must be refreshed before the next
/// `graph`/`backlinks` result. This is separate from the index journal so the
/// write fast path can commit Tantivy + manifest without loading/rebuilding the
/// whole graph on every note; the graph entry point drains these records.
fn record_graph_pending_changes(cache_dir: &Path, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let dir = graph_pending_changes_dir(cache_dir);
    fs::create_dir_all(&dir)
        .map_err(|err| io_context("failed to create graph pending dir", err))?;
    let mut unique: Vec<&String> = paths.iter().collect();
    unique.sort();
    unique.dedup();
    for path in unique {
        let change = PendingChange {
            version: PENDING_VERSION,
            path: path.clone(),
            expected_revision: None,
        };
        let bytes = serde_json::to_vec(&change).map_err(|err| {
            CoreError::internal(format!("failed to encode graph pending change: {err}"))
        })?;
        let target = dir.join(format!("{}.json", Ulid::generate()));
        atomic_replace(&target, &bytes)
            .map_err(|err| io_context("failed to write graph pending change", err))?;
    }
    Ok(())
}

fn remove_pending_file_names_in(cache_dir: &Path, dir_name: &str, files: &[String]) {
    let dir = cache_dir.join(dir_name);
    for file in files {
        let _ = fs::remove_file(dir.join(file));
    }
}

pub(crate) fn clear_graph_pending(cache_dir: &Path) {
    let dir = graph_pending_changes_dir(cache_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(ToOwned::to_owned) else {
            continue;
        };
        if name.ends_with(".json") && !name.starts_with('.') {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Refresh graph/backlinks from the paths recorded by index updates. Caller
/// must hold the index lock. The graph cache itself is loaded here, but the
/// write fast path does not load or rebuild it on every create/update.
pub(crate) fn rebuild_graph_pending_locked(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
) -> Result<LinkGraph> {
    let mut list = read_graph_pending_list(cache_dir)
        .map_err(|_| CoreError::index_unavailable("graph refresh journal is unreadable"))?;
    let valid = normalize_pending_records(config, &mut list);
    if !list.corrupt_files.is_empty() {
        return Err(CoreError::index_unavailable(
            "graph refresh journal contains corrupt records",
        ));
    }
    if valid.is_empty() {
        return open_current_cache(cache_dir)
            .map(|current| current.graph_cache.graph)
            .ok_or_else(|| {
                CoreError::index_unavailable("current index generation is unavailable")
            });
    }
    let current = open_current_cache_for_update(cache_dir)
        .ok_or_else(|| CoreError::index_unavailable("current index generation is unavailable"))?;
    let CurrentCache {
        generation: _,
        generation_dir,
        manifest: _,
        mut graph_cache,
        opened: _,
    } = current;
    let mut paths: Vec<String> = valid
        .iter()
        .map(|record| record.change.path.clone())
        .collect();
    let files: Vec<String> = valid
        .iter()
        .map(|record| record.file_name.clone())
        .collect();
    paths.sort();
    paths.dedup();
    let mut dirty = false;
    for path in paths {
        match load_note_unchecked(vault_root, &path) {
            Ok(loaded) => {
                let source = build_source_doc_from_parsed(&loaded.rel, &loaded.parsed);
                if graph_cache.sources.get(&path) != Some(&source) {
                    graph_cache.sources.insert(path, source);
                    dirty = true;
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                if graph_cache.sources.remove(&path).is_some() {
                    dirty = true;
                }
            }
            Err(err) => {
                return Err(io_context(
                    "failed to read note during pending graph refresh",
                    err,
                ));
            }
        }
    }
    if dirty {
        graph_cache.graph = build_link_graph_refs(graph_cache.sources.values());
        let graph_bytes = serde_json::to_vec_pretty(&graph_cache)
            .map_err(|err| CoreError::internal(format!("failed to encode graph cache: {err}")))?;
        fault::abort_at("graph:before_write", &generation_dir);
        atomic_replace(&generation_dir.join("graph.json"), &graph_bytes)
            .map_err(|err| io_context("failed to write graph cache", err))?;
    }
    fault::abort_at("graph:before_pending_cleanup", &generation_dir);
    remove_pending_file_names_in(cache_dir, GRAPH_PENDING_DIR, &files);
    Ok(graph_cache.graph)
}

pub(crate) fn remove_pending_files(_cache_dir: &Path, files: &[PathBuf]) {
    for file in files {
        let _ = fs::remove_file(file);
    }
}

fn remove_pending_file_names(cache_dir: &Path, files: &[String]) {
    remove_pending_file_names_in(cache_dir, PENDING_DIR, files);
}

pub fn open_generation(generation_dir: &Path) -> Result<OpenedIndex> {
    let (index, fields) = open_index(&generation_dir.join("tantivy"))?;
    Ok(OpenedIndex { index, fields })
}

pub fn open_current_cache(cache_dir: &Path) -> Option<CurrentCache> {
    open_current_cache_with(cache_dir, true)
}

/// Open the committed generation without requiring manifest/graph path-set
/// equality. Pending index processing updates manifest before the graph is
/// refreshed, so internal update paths must not treat that intentional skew
/// as corruption and trigger a full rebuild.
pub(crate) fn open_current_cache_for_update(cache_dir: &Path) -> Option<CurrentCache> {
    open_current_cache_with(cache_dir, false)
}

fn open_current_cache_with(cache_dir: &Path, require_paths_match: bool) -> Option<CurrentCache> {
    let generation = read_current_generation(cache_dir)?;
    let generation_dir = cache_dir.join(&generation);
    if !generation_dir.is_dir() {
        return None;
    }
    // Generations written before the request-id/manifest metadata upgrade are
    // rebuilt once from Markdown (the cache is derived data).
    if !manifest_meta_valid(&generation_dir) {
        return None;
    }
    let manifest = load_manifest(&generation_dir)?;
    let graph_cache = load_graph_cache(&generation_dir)?;
    if require_paths_match {
        let manifest_paths: BTreeSet<&String> = manifest.keys().collect();
        let source_paths: BTreeSet<&String> = graph_cache.sources.keys().collect();
        let graph_paths: BTreeSet<String> = graph_cache
            .graph
            .nodes
            .iter()
            .map(|n| n.path.clone())
            .collect();
        let graph_manifest_paths: BTreeSet<&String> = graph_paths.iter().collect();
        if manifest_paths != source_paths || manifest_paths != graph_manifest_paths {
            return None;
        }
    }
    let opened = open_generation(&generation_dir).ok()?;
    Some(CurrentCache {
        generation,
        generation_dir,
        manifest,
        graph_cache,
        opened,
    })
}

/// Lightweight open used only by incremental index updates: no graph cache
/// deserialization, because the graph is refreshed asynchronously through
/// `graph-pending` records.
fn open_index_cache_for_update(cache_dir: &Path) -> Option<OpenIndexCache> {
    let generation = read_current_generation(cache_dir)?;
    let generation_dir = cache_dir.join(&generation);
    if !generation_dir.is_dir() || !manifest_meta_valid(&generation_dir) {
        return None;
    }
    let manifest = load_manifest(&generation_dir)?;
    let opened = open_generation(&generation_dir).ok()?;
    Some(OpenIndexCache {
        generation,
        generation_dir,
        manifest,
        opened,
    })
}

#[derive(Debug, Clone)]
pub struct ReconcileOutcome {
    pub generation: String,
    pub generation_dir: PathBuf,
    pub graph: LinkGraph,
    pub changed: bool,
    pub upserts: usize,
    pub deletes: usize,
    pub skipped_reads: usize,
    pub read_files: usize,
    pub rebuilt: bool,
    pub strict_hash: bool,
}

fn stat_to_entry(
    stat: crate::platform::FileStat,
    id: Option<String>,
    revision: String,
    request_id: Option<String>,
    source_digest: Option<String>,
) -> ManifestEntry {
    ManifestEntry {
        id,
        size: stat.size,
        mtime_ns: i64::try_from(stat.mtime_ns).unwrap_or(if stat.mtime_ns < 0 {
            i64::MIN
        } else {
            i64::MAX
        }),
        revision,
        request_id,
        source_digest,
    }
}

fn source_digest(source: &SourceDoc) -> String {
    let bytes = serde_json::to_vec(source).unwrap_or_default();
    format!("blake3:{}", blake3::hash(&bytes).to_hex())
}

/// Reconcile disk Markdown with the cache manifest and Tantivy index.
/// Caller must hold the index serialization lock (`VaultLock::acquire_index`).
/// Markdown writes may proceed concurrently; each note is replaced atomically
/// and any missed intermediate state is picked up by the next reconciliation.
pub fn reconcile_locked(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
    strict_hash: bool,
) -> Result<ReconcileOutcome> {
    let started = Instant::now();
    let result = reconcile_locked_inner(vault_root, cache_dir, config, strict_hash);
    if let Ok(outcome) = &result {
        record_diagnostic(
            "core.reconcile",
            &[
                (
                    "elapsed_ms",
                    DiagValue::Millis(started.elapsed().as_secs_f64() * 1000.0),
                ),
                ("changed", DiagValue::Boolean(outcome.changed)),
                ("rebuilt", DiagValue::Boolean(outcome.rebuilt)),
                ("read_files", DiagValue::count(outcome.read_files)),
                ("skipped_reads", DiagValue::count(outcome.skipped_reads)),
                ("upserts", DiagValue::count(outcome.upserts)),
                ("deletes", DiagValue::count(outcome.deletes)),
                ("strict_hash", DiagValue::Boolean(outcome.strict_hash)),
            ],
        );
    }
    result
}

fn reconcile_locked_inner(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
    strict_hash: bool,
) -> Result<ReconcileOutcome> {
    let graph_pending = read_graph_pending_list(cache_dir);
    let (graph_pending_paths, graph_journal_corrupt): (BTreeSet<String>, bool) = match graph_pending
    {
        Ok(list) => (
            list.records
                .iter()
                .map(|record| record.change.path.clone())
                .collect(),
            !list.corrupt_files.is_empty(),
        ),
        Err(_) => (BTreeSet::new(), true),
    };
    if !graph_journal_corrupt {
        let current = if graph_pending_paths.is_empty() {
            open_current_cache(cache_dir)
        } else {
            open_current_cache_for_update(cache_dir)
        };
        if let Some(current) = current {
            match reconcile_current(
                vault_root,
                cache_dir,
                config,
                current,
                strict_hash,
                &graph_pending_paths,
            ) {
                Ok(outcome) => {
                    clear_graph_pending(cache_dir);
                    cleanup_old_generations(cache_dir, &outcome.generation);
                    return Ok(outcome);
                }
                Err(_) => {
                    // A corrupt/unreadable generation is discarded by rebuilding
                    // into a new generation; the old pointer stays intact until
                    // the new generation is complete.
                }
            }
        }
    }
    let outcome =
        rebuild_generation_locked(vault_root, cache_dir, config, strict_hash).map_err(|err| {
            let _ = err;
            CoreError::index_unavailable(
                "search cache could not be opened or rebuilt; source notes are unchanged",
            )
        })?;
    clear_graph_pending(cache_dir);
    cleanup_old_generations(cache_dir, &outcome.generation);
    Ok(outcome)
}

fn reconcile_current(
    vault_root: &Path,
    _cache_dir: &Path,
    config: &VaultConfig,
    current: CurrentCache,
    strict_hash: bool,
    graph_pending_paths: &BTreeSet<String>,
) -> Result<ReconcileOutcome> {
    let CurrentCache {
        generation,
        generation_dir,
        mut manifest,
        mut graph_cache,
        opened,
    } = current;
    let scanned = scan_note_files(vault_root, config)?;
    let mut present: BTreeSet<String> = BTreeSet::new();
    let mut upserts: Vec<IndexDocData> = Vec::new();
    let mut deletes: Vec<String> = Vec::new();
    let mut skipped_reads = 0usize;
    let mut read_files = 0usize;
    let mut manifest_changed = false;
    let mut index_changed = false;
    let mut graph_dirty = false;

    for note in scanned {
        let rel = note.rel;
        let stat = note.stat;
        if let Some(existing) = manifest.get(&rel)
            && !strict_hash
            && existing.size == stat.size
            && i128::from(existing.mtime_ns) == stat.mtime_ns
            && !graph_pending_paths.contains(&rel)
        {
            present.insert(rel);
            skipped_reads += 1;
            continue;
        }
        read_files += 1;
        let loaded = match load_note_unchecked(vault_root, &rel) {
            Ok(loaded) => loaded,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(io_context("failed to read note during reconcile", err)),
        };
        present.insert(rel.clone());
        let id = loaded
            .parsed
            .note
            .as_ref()
            .map(|note| note.metadata.id.clone());
        let request_id = loaded
            .parsed
            .note
            .as_ref()
            .and_then(|note| note.metadata.request_id.clone());
        let existing_revision = manifest.get(&rel).map(|entry| entry.revision.as_str());
        if existing_revision == Some(loaded.revision.as_str()) {
            let source = build_source_doc_from_parsed(&loaded.rel, &loaded.parsed);
            let digest = source_digest(&source);
            let new_entry = stat_to_entry(
                stat,
                id.clone(),
                loaded.revision.clone(),
                request_id,
                Some(digest),
            );
            if manifest.get(&rel) != Some(&new_entry) {
                manifest.insert(rel.clone(), new_entry);
                manifest_changed = true;
            }
            if graph_cache.sources.get(&rel) != Some(&source) {
                graph_cache.sources.insert(rel.clone(), source);
                graph_dirty = true;
            }
            continue;
        }
        let source = build_source_doc_from_parsed(&loaded.rel, &loaded.parsed);
        let digest = source_digest(&source);
        manifest.insert(
            rel.clone(),
            stat_to_entry(stat, id, loaded.revision.clone(), request_id, Some(digest)),
        );
        if graph_cache.sources.get(&rel) != Some(&source) {
            graph_cache.sources.insert(rel.clone(), source);
            graph_dirty = true;
        }
        upserts.push(build_index_doc_data(&rel, &loaded.parsed));
        manifest_changed = true;
        index_changed = true;
    }

    let removed_paths: Vec<String> = manifest
        .keys()
        .filter(|path| !present.contains(*path))
        .cloned()
        .collect();
    for path in removed_paths {
        if manifest.remove(&path).is_some() {
            manifest_changed = true;
        }
        if graph_cache.sources.remove(&path).is_some() {
            index_changed = true;
            graph_dirty = true;
        }
        deletes.push(path);
    }
    // The graph cache intentionally lags manifest updates processed by the
    // pending journal until `graph`/`backlinks` drains it. A full reconcile
    // brings it back in line; drop any stale source entries the manifest no
    // longer describes.
    let stale_graph_paths: Vec<String> = graph_cache
        .sources
        .keys()
        .filter(|path| !manifest.contains_key(*path))
        .cloned()
        .collect();
    for path in stale_graph_paths {
        graph_cache.sources.remove(&path);
        graph_dirty = true;
    }

    if !manifest_changed && !index_changed && !graph_dirty {
        return Ok(ReconcileOutcome {
            generation,
            generation_dir,
            graph: graph_cache.graph,
            changed: false,
            upserts: 0,
            deletes: 0,
            skipped_reads,
            read_files,
            rebuilt: false,
            strict_hash,
        });
    }

    if index_changed {
        let writer = opened
            .index
            .writer::<TantivyDocument>(15_000_000)
            .map_err(|err| {
                CoreError::index_unavailable(format!("failed to open index writer: {err}"))
            })?;
        let fields = &opened.fields;
        apply_index_changes(writer, fields, &upserts, &deletes, true)?;
        fault::abort_at("index:after_commit_before_manifest", &generation_dir);
    }
    // Commit order: Tantivy commit first (inside apply_index_changes), then
    // graph.json (only when a graph input changed) and manifest.json via
    // atomic replace.
    if graph_dirty {
        graph_cache.graph = build_link_graph_refs(graph_cache.sources.values());
        let graph_bytes = serde_json::to_vec_pretty(&graph_cache)
            .map_err(|err| CoreError::internal(format!("failed to encode graph cache: {err}")))?;
        atomic_replace(&generation_dir.join("graph.json"), &graph_bytes)
            .map_err(|err| io_context("failed to write graph cache", err))?;
    }
    if manifest_changed {
        fault::abort_at("index:before_manifest_write", &generation_dir);
        let manifest_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|err| CoreError::internal(format!("failed to encode manifest: {err}")))?;
        atomic_replace(&generation_dir.join("manifest.json"), &manifest_bytes)
            .map_err(|err| io_context("failed to write manifest", err))?;
    }

    Ok(ReconcileOutcome {
        generation,
        generation_dir,
        graph: graph_cache.graph,
        changed: true,
        upserts: upserts.len(),
        deletes: deletes.len(),
        skipped_reads,
        read_files,
        rebuilt: false,
        strict_hash,
    })
}

fn pending_outcome_from_reconcile(outcome: ReconcileOutcome) -> PendingOutcome {
    let stamp = manifest_stamp(&outcome.generation_dir);
    PendingOutcome {
        generation: outcome.generation.clone(),
        generation_dir: outcome.generation_dir,
        changed: outcome.changed,
        upserts: outcome.upserts,
        deletes: outcome.deletes,
        read_files: outcome.read_files,
        applied: Vec::new(),
        remaining: 0,
        rebuilt: outcome.rebuilt,
        manifest_stamp: stamp,
    }
}

fn normalize_pending_records(config: &VaultConfig, list: &mut PendingList) -> Vec<PendingRecord> {
    let records = std::mem::take(&mut list.records);
    let mut valid = Vec::with_capacity(records.len());
    for record in records {
        let normalized = normalize_note_rel_path(&record.change.path);
        match normalized {
            Ok(path)
                if path == record.change.path
                    && !is_ignored_rel_path(&path, &config.ignored_paths) =>
            {
                valid.push(record);
            }
            _ => list.corrupt_files.push(record.file_name),
        }
    }
    valid
}

/// Apply only the paths recorded in the durable pending journal. The caller
/// must hold the index lock. Records are consumed only after the file on disk
/// matches their expected revision (or absence) and the manifest/graph/index
/// update has been committed, so a crash at any boundary simply replays the
/// remaining records against current Markdown.
pub(crate) fn apply_pending_locked(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
) -> Result<PendingOutcome> {
    let started = Instant::now();
    let result = apply_pending_locked_inner(vault_root, cache_dir, config);
    if let Ok(outcome) = &result {
        record_diagnostic(
            "core.pending",
            &[
                (
                    "elapsed_ms",
                    DiagValue::Millis(started.elapsed().as_secs_f64() * 1000.0),
                ),
                ("changed", DiagValue::Boolean(outcome.changed)),
                ("applied", DiagValue::count(outcome.applied.len())),
                ("remaining", DiagValue::count(outcome.remaining)),
                ("read_files", DiagValue::count(outcome.read_files)),
                ("rebuilt", DiagValue::Boolean(outcome.rebuilt)),
            ],
        );
    }
    result
}

fn apply_pending_locked_inner(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
) -> Result<PendingOutcome> {
    let list_result = read_pending_list(cache_dir);
    let mut list = match list_result {
        Ok(list) => list,
        Err(_) => {
            // The journal itself is unreadable. Fall back to a full source
            // scan so the caller still answers from Markdown truth.
            let outcome =
                rebuild_generation_locked(vault_root, cache_dir, config, false).map_err(|_| {
                    CoreError::index_unavailable(
                        "search cache could not be opened or rebuilt; source notes are unchanged",
                    )
                })?;
            return Ok(pending_outcome_from_reconcile(outcome));
        }
    };
    let valid = normalize_pending_records(config, &mut list);
    let current = open_index_cache_for_update(cache_dir);
    if let Some(current) = current
        && list.corrupt_files.is_empty()
    {
        if valid.is_empty() {
            let stamp = manifest_stamp(&current.generation_dir);
            return Ok(PendingOutcome {
                generation: current.generation,
                generation_dir: current.generation_dir,
                changed: false,
                upserts: 0,
                deletes: 0,
                read_files: 0,
                applied: Vec::new(),
                remaining: 0,
                rebuilt: false,
                manifest_stamp: stamp,
            });
        }
        return process_pending_records_locked(vault_root, cache_dir, current, valid);
    }

    // Missing/corrupt cache generation or a damaged journal record: rebuild
    // the derived cache from Markdown, then replay any still-valid records so
    // writes that raced the rebuild are never dropped.
    let rebuild =
        rebuild_generation_locked(vault_root, cache_dir, config, false).map_err(|_| {
            CoreError::index_unavailable(
                "search cache could not be opened or rebuilt; source notes are unchanged",
            )
        })?;
    let mut outcome = pending_outcome_from_reconcile(rebuild);
    outcome.rebuilt = true;
    remove_pending_file_names(cache_dir, &list.corrupt_files);
    if let (Some(current), Ok(mut remaining_list)) = (
        open_index_cache_for_update(cache_dir),
        read_pending_list(cache_dir),
    ) {
        let valid = normalize_pending_records(config, &mut remaining_list);
        if !remaining_list.corrupt_files.is_empty() {
            remove_pending_file_names(cache_dir, &remaining_list.corrupt_files);
        }
        if !valid.is_empty() {
            let extra = process_pending_records_locked(vault_root, cache_dir, current, valid)?;
            outcome.generation = extra.generation;
            outcome.generation_dir = extra.generation_dir;
            outcome.changed = true;
            outcome.upserts += extra.upserts;
            outcome.deletes += extra.deletes;
            outcome.read_files += extra.read_files;
            outcome.applied = extra.applied;
            outcome.remaining = extra.remaining;
            outcome.manifest_stamp = extra.manifest_stamp;
        }
    }
    Ok(outcome)
}

fn process_pending_records_locked(
    vault_root: &Path,
    cache_dir: &Path,
    current: OpenIndexCache,
    records: Vec<PendingRecord>,
) -> Result<PendingOutcome> {
    let OpenIndexCache {
        generation,
        generation_dir,
        mut manifest,
        opened,
    } = current;
    let mut grouped: BTreeMap<String, Vec<(String, Option<String>)>> = BTreeMap::new();
    for record in records {
        grouped
            .entry(record.change.path.clone())
            .or_default()
            .push((record.file_name, record.change.expected_revision));
    }
    let mut upserts: Vec<IndexDocData> = Vec::new();
    let mut deletes: Vec<String> = Vec::new();
    let mut applied: Vec<AppliedCatalogEntry> = Vec::new();
    let mut files_to_remove: Vec<String> = Vec::new();
    let mut manifest_changed = false;
    let mut index_changed = false;
    let mut graph_changed_paths: Vec<String> = Vec::new();
    let mut read_files = 0usize;
    let mut remaining = 0usize;

    for (path, records) in grouped {
        let loaded = match load_note_unchecked(vault_root, &path) {
            Ok(loaded) => {
                read_files += 1;
                Some(loaded)
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => {
                return Err(io_context(
                    "failed to read note during pending index apply",
                    err,
                ));
            }
        };
        let actual = loaded.as_ref().map(|note| note.revision.as_str());
        let mut matched_files = Vec::new();
        let mut skipped = 0usize;
        for (file_name, expected_revision) in &records {
            if expected_revision.as_deref() == actual {
                matched_files.push(file_name.clone());
            } else {
                skipped += 1;
            }
        }
        if matched_files.is_empty() {
            remaining += records.len();
            continue;
        }
        remaining += skipped;

        match loaded {
            Some(loaded) => {
                let stat = match stat_file(&vault_root.join(&path)) {
                    Ok(Some(stat)) => stat,
                    Ok(None) => {
                        remaining += matched_files.len();
                        continue;
                    }
                    Err(_) => {
                        remaining += matched_files.len();
                        continue;
                    }
                };
                let id = loaded
                    .parsed
                    .note
                    .as_ref()
                    .map(|note| note.metadata.id.clone());
                let request_id = loaded
                    .parsed
                    .note
                    .as_ref()
                    .and_then(|note| note.metadata.request_id.clone());
                let existing = manifest.get(&path).cloned();
                let revision_same = existing
                    .as_ref()
                    .is_some_and(|entry| entry.revision == loaded.revision);
                let source = build_source_doc_from_parsed(&loaded.rel, &loaded.parsed);
                let digest = source_digest(&source);
                let graph_changed = existing
                    .as_ref()
                    .is_none_or(|entry| entry.source_digest.as_deref() != Some(digest.as_str()));
                if !revision_same {
                    manifest.insert(
                        path.clone(),
                        stat_to_entry(
                            stat,
                            id.clone(),
                            loaded.revision.clone(),
                            request_id.clone(),
                            Some(digest),
                        ),
                    );
                    upserts.push(build_index_doc_data(&path, &loaded.parsed));
                    manifest_changed = true;
                    index_changed = true;
                } else {
                    let new_entry = stat_to_entry(
                        stat,
                        id.clone(),
                        loaded.revision.clone(),
                        request_id.clone(),
                        Some(digest),
                    );
                    if existing.as_ref() != Some(&new_entry) {
                        manifest.insert(path.clone(), new_entry);
                        manifest_changed = true;
                    }
                }
                if graph_changed {
                    graph_changed_paths.push(path.clone());
                }
                applied.push(AppliedCatalogEntry {
                    path: path.clone(),
                    id,
                    request_id,
                    removed: false,
                });
                files_to_remove.extend(matched_files);
            }
            None => {
                let had_manifest = manifest.remove(&path).is_some();
                if had_manifest {
                    manifest_changed = true;
                    index_changed = true;
                    deletes.push(path.clone());
                }
                applied.push(AppliedCatalogEntry {
                    path: path.clone(),
                    id: None,
                    request_id: None,
                    removed: true,
                });
                graph_changed_paths.push(path.clone());
                files_to_remove.extend(matched_files);
            }
        }
    }

    if !graph_changed_paths.is_empty() {
        record_graph_pending_changes(cache_dir, &graph_changed_paths).map_err(|_| {
            CoreError::index_unavailable(
                "search cache could not record the pending graph refresh; source notes are unchanged",
            )
        })?;
    }
    if index_changed {
        let writer = opened
            .index
            .writer::<TantivyDocument>(15_000_000)
            .map_err(|err| {
                CoreError::index_unavailable(format!("failed to open index writer: {err}"))
            })?;
        apply_index_changes(writer, &opened.fields, &upserts, &deletes, true)?;
        fault::abort_at("index:after_commit_before_manifest", &generation_dir);
    }
    if manifest_changed {
        fault::abort_at("index:before_manifest_write", &generation_dir);
        let manifest_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|err| CoreError::internal(format!("failed to encode manifest: {err}")))?;
        atomic_replace(&generation_dir.join("manifest.json"), &manifest_bytes)
            .map_err(|err| io_context("failed to write manifest", err))?;
    }

    if manifest_changed || !files_to_remove.is_empty() {
        fault::abort_at("index:before_pending_cleanup", &generation_dir);
        remove_pending_file_names(cache_dir, &files_to_remove);
    }
    let changed = manifest_changed || index_changed;
    let stamp = manifest_stamp(&generation_dir);
    Ok(PendingOutcome {
        generation,
        generation_dir,
        changed,
        upserts: upserts.len(),
        deletes: deletes.len(),
        read_files,
        applied,
        remaining,
        rebuilt: false,
        manifest_stamp: stamp,
    })
}

fn apply_index_changes(
    mut writer: IndexWriter<TantivyDocument>,
    fields: &IndexFields,
    upserts: &[IndexDocData],
    deletes: &[String],
    replace_existing: bool,
) -> Result<()> {
    for data in upserts {
        if replace_existing {
            writer.delete_term(Term::from_field_text(fields.path, &data.path));
        }
        let doc = make_document(fields, data);
        writer.add_document(doc).map_err(|err| {
            CoreError::index_unavailable(format!("failed to add document: {err}"))
        })?;
    }
    for path in deletes {
        writer.delete_term(Term::from_field_text(fields.path, path));
    }
    writer
        .commit()
        .map_err(|err| CoreError::index_unavailable(format!("failed to commit index: {err}")))?;
    // Dropping the writer releases Tantivy's own single-writer lock promptly.
    drop(writer);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn write_generation_artifacts(
    generation: &str,
    generation_dir: &Path,
    cache_dir: &Path,
    manifest: &Manifest,
    sources: &BTreeMap<String, SourceDoc>,
    graph: &LinkGraph,
    docs: Vec<IndexDocData>,
) -> Result<()> {
    let (index, fields) = create_index(&generation_dir.join("tantivy"))?;
    let writer = index.writer::<TantivyDocument>(30_000_000).map_err(|err| {
        CoreError::index_unavailable(format!("failed to open index writer: {err}"))
    })?;
    // A fresh generation has no old documents, so add-only avoids a
    // redundant delete term for every note during full rebuild.
    apply_index_changes(writer, &fields, &docs, &[], false)?;
    // The index owns its committed data now; release the in-memory doc data
    // before serializing the graph cache, which is the next large allocation.
    drop(docs);
    let graph_cache = GraphCacheRef { sources, graph };
    let graph_bytes = serde_json::to_vec_pretty(&graph_cache)
        .map_err(|err| CoreError::internal(format!("failed to encode graph cache: {err}")))?;
    atomic_replace(&generation_dir.join("graph.json"), &graph_bytes)
        .map_err(|err| io_context("failed to write graph cache", err))?;
    drop(graph_bytes);
    let manifest_bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|err| CoreError::internal(format!("failed to encode manifest: {err}")))?;
    atomic_replace(&generation_dir.join("manifest.json"), &manifest_bytes)
        .map_err(|err| io_context("failed to write manifest", err))?;
    drop(manifest_bytes);
    write_manifest_meta(generation_dir)?;
    fault::abort_at("index:before_current_switch", cache_dir);
    atomic_replace(&cache_dir.join("CURRENT"), generation.as_bytes())
        .map_err(|err| io_context("failed to switch cache generation", err))?;
    fault::abort_at("index:after_current_switch", cache_dir);
    Ok(())
}

fn rebuild_generation_locked(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
    strict_hash: bool,
) -> Result<ReconcileOutcome> {
    let scanned = scan_note_files(vault_root, config)?;
    let mut manifest = Manifest::new();
    let mut sources: BTreeMap<String, SourceDoc> = BTreeMap::new();
    let mut docs: Vec<IndexDocData> = Vec::new();
    let mut read_files = 0usize;
    for note in scanned {
        let rel = &note.rel;
        let stat = note.stat;
        let loaded = match load_note_unchecked(vault_root, rel) {
            Ok(loaded) => loaded,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(io_context("failed to read note during rebuild", err)),
        };
        read_files += 1;
        let id = loaded
            .parsed
            .note
            .as_ref()
            .map(|note| note.metadata.id.clone());
        let request_id = loaded
            .parsed
            .note
            .as_ref()
            .and_then(|note| note.metadata.request_id.clone());
        let source = build_source_doc_from_parsed(&loaded.rel, &loaded.parsed);
        let digest = source_digest(&source);
        manifest.insert(
            rel.clone(),
            stat_to_entry(stat, id, loaded.revision.clone(), request_id, Some(digest)),
        );
        sources.insert(rel.clone(), source);
        docs.push(build_index_doc_data(rel, &loaded.parsed));
    }
    let graph = build_link_graph_refs(sources.values());
    if let Some(parent) = cache_dir.parent() {
        let _ = parent;
    }
    fs::create_dir_all(cache_dir).map_err(|err| io_context("failed to create cache dir", err))?;
    let generation = format!("gen-{}", Ulid::generate());
    let generation_dir = cache_dir.join(&generation);
    if generation_dir.exists() {
        let _ = fs::remove_dir_all(&generation_dir);
    }
    fs::create_dir_all(&generation_dir)
        .map_err(|err| io_context("failed to create generation dir", err))?;
    let doc_count = docs.len();
    let build_result = write_generation_artifacts(
        &generation,
        &generation_dir,
        cache_dir,
        &manifest,
        &sources,
        &graph,
        docs,
    );
    if let Err(err) = build_result {
        let _ = fs::remove_dir_all(&generation_dir);
        return Err(err);
    }
    cleanup_old_generations(cache_dir, &generation);
    Ok(ReconcileOutcome {
        generation,
        generation_dir,
        graph,
        changed: true,
        upserts: doc_count,
        deletes: 0,
        skipped_reads: 0,
        read_files,
        rebuilt: true,
        strict_hash,
    })
}

fn cleanup_old_generations(cache_dir: &Path, current: &str) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(ToOwned::to_owned) else {
            continue;
        };
        if name == current || !valid_generation_name(&name) {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexStatus {
    pub cache_dir: String,
    pub generation: String,
    pub format_version: String,
    pub documents: usize,
    pub manifest_entries: usize,
    pub tantivy_version: String,
}

pub fn index_status_locked(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
) -> Result<IndexStatus> {
    let outcome = reconcile_locked(vault_root, cache_dir, config, false)?;
    let current = open_current_cache(cache_dir)
        .ok_or_else(|| CoreError::index_unavailable("current index generation is unavailable"))?;
    let reader = current
        .opened
        .index
        .reader_builder()
        .try_into()
        .map_err(|err| {
            CoreError::index_unavailable(format!("failed to open index reader: {err}"))
        })?;
    let documents = reader.searcher().num_docs() as usize;
    Ok(IndexStatus {
        cache_dir: cache_dir.to_string_lossy().into_owned(),
        generation: outcome.generation,
        format_version: FORMAT_VERSION.to_string(),
        documents,
        manifest_entries: current.manifest.len(),
        tantivy_version: "0.27.0".to_string(),
    })
}

/// Analyze query text with the field's registered tokenizer.
pub fn analyze_query_text(index: &Index, field: Field, query: &str) -> Result<Vec<String>> {
    let mut analyzer = index
        .tokenizer_for_field(field)
        .map_err(|err| CoreError::index_unavailable(format!("tokenizer unavailable: {err}")))?;
    let mut tokens = Vec::new();
    let mut seen = HashSet::new();
    let mut stream = analyzer.token_stream(query);
    while stream.advance() {
        let text = stream.token().text.clone();
        // jieba-rs emits whitespace and punctuation as tokens in search mode.
        // Indexing keeps positions, but query terms must contain at least one
        // alphanumeric character; otherwise a space token would match almost
        // every document in an OR query.
        if text.chars().any(char::is_alphanumeric) && seen.insert(text.clone()) {
            tokens.push(text);
        }
    }
    Ok(tokens)
}

pub(crate) fn path_from_doc(doc: &TantivyDocument, fields: &IndexFields) -> Option<String> {
    let value = doc.get_first(fields.path)?;
    value.as_str().map(ToOwned::to_owned)
}

pub(crate) fn build_boolean(queries: Vec<(Occur, Box<dyn Query>)>) -> Box<dyn Query> {
    Box::new(BooleanQuery::new(queries))
}

pub(crate) fn exclude_expired_before(field: Field, today_day: i64) -> Box<dyn Query> {
    let upper = Term::from_field_i64(field, today_day);
    Box::new(RangeQuery::new(
        std::ops::Bound::Unbounded,
        std::ops::Bound::Excluded(upper),
    ))
}

pub(crate) fn top_docs_query(
    searcher: &tantivy::Searcher,
    query: &dyn Query,
) -> Result<Vec<(f32, tantivy::DocAddress)>> {
    // No query can match more live documents than num_docs. Using num_docs as
    // the collector bound is equivalent to "all matches" without letting a
    // caller-provided limit inflate the heap allocation.
    let fetch = (searcher.num_docs() as usize).max(1);
    searcher
        .search(query, &TopDocs::with_limit(fetch).order_by_score())
        .map_err(|err| CoreError::index_unavailable(format!("search failed: {err}")))
}

pub(crate) fn count_query(searcher: &tantivy::Searcher, query: &dyn Query) -> Result<usize> {
    searcher
        .search(query, &Count)
        .map_err(|err| CoreError::index_unavailable(format!("search count failed: {err}")))
}

/// Force a full rebuild into a fresh generation. Cache-only: Markdown is never
/// modified. Caller must hold the vault lock.
pub fn force_rebuild_locked(
    vault_root: &Path,
    cache_dir: &Path,
    config: &VaultConfig,
) -> Result<ReconcileOutcome> {
    rebuild_generation_locked(vault_root, cache_dir, config, true).map_err(|_| {
        CoreError::index_unavailable(
            "search cache could not be rebuilt; source notes are unchanged",
        )
    })
}
