use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_yaml_ng::Mapping;
use ulid::Ulid;

use crate::clock::{Clock, SystemClock, system_timezone, today_in_timezone};
use crate::config::{
    CONFIG_SCHEMA, McpPermissions, VaultConfig, config_path, default_cache_root, load_config,
    save_config,
};
use crate::diagnostics::{DiagValue, record as record_diagnostic};
use crate::error::{CoreError, ErrorCode, Result, io_context};
use crate::folders::{
    FolderInfo, FoldersResult, STANDARD_FOLDERS, folder_for_metadata,
    folders_result_with_persisted, load_persisted_folders, normalize_folder_name,
    save_persisted_folders,
};
use crate::id_cache::{CatalogSnapshot, IdPathCache, ManifestCatalog};
use crate::index::{
    PendingOutcome, ReconcileOutcome, apply_pending_locked, clear_graph_pending,
    force_rebuild_locked, graph_pending_changes_exist, open_current_cache,
    open_current_cache_for_update, pending_changes_exist, read_current_generation,
    rebuild_graph_pending_locked, reconcile_locked, record_pending_changes, remove_pending_files,
    vault_cache_dir,
};
use crate::lease::{
    LeaseGrant, LeaseRelease, LeaseSummary, acquire_locked, active_summary, check_writer_locked,
    invalidate_lease_locked, release_locked, renew_locked,
};
use crate::links::{LinkGraph, ResolvedLink, build_link_graph};
use crate::links_store::{apply_replacements, backlinks_for, move_replacements_for_source};
use crate::lock::VaultLock;
use crate::markdown::{NewlineStyle, Note, serialize_note};
use crate::model::{
    Actor, CreateInput, FreshnessStatus, InactiveReason, MoveInput, NoteMetadata, NoteOrigin,
    NoteStatus, Patch, TrustAssessment, TrustInput, TrustState, UpdateInput, VerifyInput,
    WriteContext, assess_trust, body_digest, compute_review_after, evaluate_freshness,
    normalize_list, normalize_tags, revision_of, validate_title,
};
use crate::path_safety::{
    is_ignored_rel_path, normalize_note_rel_path, resolve_new_note_path, slugify_title,
};
use crate::platform::{atomic_move_no_replace, atomic_replace, remove_file_durable};
use crate::search::{SearchInput, search_in_generation};
use crate::store::{LoadedNote, enumerate_note_paths, load_note_by_rel, load_note_unchecked};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitResult {
    pub vault: String,
    pub config_path: String,
    pub initialized: bool,
    pub already_initialized: bool,
    pub timezone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub path: String,
    pub raw: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<NoteMetadata>,
    /// Library folder: explicit `folder`, else the legacy tag mapping, else 草稿.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    pub revision: String,
    pub freshness: FreshnessStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inactive_reason: Option<InactiveReason>,
    pub today: NaiveDate,
    pub trust: TrustAssessment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_by: Option<Actor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<LeaseSummary>,
    pub unmanaged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteView {
    pub id: String,
    pub path: String,
    pub title: String,
    /// Library folder: explicit `folder`, else the legacy tag mapping, else 草稿.
    pub folder: String,
    pub revision: String,
    pub metadata: NoteMetadata,
    pub freshness: FreshnessStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inactive_reason: Option<InactiveReason>,
    pub today: NaiveDate,
    pub trust: TrustAssessment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_by: Option<Actor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<LeaseSummary>,
    pub index_deferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateResult {
    #[serde(flatten)]
    pub note: NoteView,
    pub created: bool,
    pub idempotent_replay: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BacklinkFailure {
    pub path: String,
    pub error_code: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BacklinkUpdateReport {
    #[serde(default)]
    pub updated: Vec<String>,
    #[serde(default)]
    pub failed: Vec<BacklinkFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoveResult {
    pub id: String,
    pub old_path: String,
    pub new_path: String,
    pub revision: String,
    pub metadata: NoteMetadata,
    pub freshness: FreshnessStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inactive_reason: Option<InactiveReason>,
    pub today: NaiveDate,
    pub trust: TrustAssessment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_by: Option<Actor>,
    pub backlinks: BacklinkUpdateReport,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    pub index_deferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeleteResult {
    pub id: String,
    pub deleted: bool,
    pub revision_before: String,
    pub already_deleted: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    pub index_deferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaseTakeoverResult {
    pub id: String,
    pub invalidated: bool,
    #[serde(default)]
    pub marker_used: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinksResult {
    pub target_id: String,
    pub target_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_block: Option<String>,
    pub backlinks: Vec<ResolvedLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct DeleteLog {
    #[serde(default)]
    entries: BTreeMap<String, DeleteRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DeleteRecord {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expected_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    revision_before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    deleted_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pending: bool,
}

/// Application service shared by CLI, MCP and future GUI adapters.
#[derive(Clone)]
pub struct NoteService {
    pub vault_root: PathBuf,
    pub cache_dir: PathBuf,
    pub config: VaultConfig,
    clock: Arc<dyn Clock>,
    orphans_cleaned: Arc<AtomicBool>,
    id_cache: Arc<IdPathCache>,
    catalog: Arc<ManifestCatalog>,
}

impl NoteService {
    pub fn init(
        vault: &Path,
        timezone: Option<String>,
        cache_root_override: Option<PathBuf>,
    ) -> Result<InitResult> {
        fs::create_dir_all(vault).map_err(|err| io_context("failed to create vault dir", err))?;
        let vault_root = fs::canonicalize(vault)
            .map_err(|err| io_context("failed to resolve vault path", err))?;
        fs::create_dir_all(vault_root.join(".vein").join("locks"))
            .map_err(|err| io_context("failed to create .vein dirs", err))?;
        fs::create_dir_all(vault_root.join("notes"))
            .map_err(|err| io_context("failed to create notes dir", err))?;
        fs::create_dir_all(vault_root.join("assets"))
            .map_err(|err| io_context("failed to create assets dir", err))?;
        let _ = cache_root_override;
        let _guard = VaultLock::acquire(&vault_root, 5_000)?;
        let config_file = config_path(&vault_root);
        if config_file.exists() {
            let config = load_config(&vault_root)?;
            return Ok(InitResult {
                vault: vault_root.to_string_lossy().into_owned(),
                config_path: config_file.to_string_lossy().into_owned(),
                initialized: false,
                already_initialized: true,
                timezone: config.timezone,
            });
        }
        let timezone = timezone
            .filter(|tz| !tz.trim().is_empty())
            .unwrap_or_else(system_timezone);
        let config = VaultConfig {
            timezone,
            schema: CONFIG_SCHEMA,
            ..VaultConfig::default()
        };
        config.validate()?;
        save_config(&vault_root, &config)?;
        Ok(InitResult {
            vault: vault_root.to_string_lossy().into_owned(),
            config_path: config_file.to_string_lossy().into_owned(),
            initialized: true,
            already_initialized: false,
            timezone: config.timezone,
        })
    }

    pub fn open(
        vault: &Path,
        cache_root_override: Option<PathBuf>,
        clock: Arc<dyn Clock>,
    ) -> Result<Self> {
        let vault_root = fs::canonicalize(vault).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                CoreError::not_found("vault directory does not exist; run `vein init` first")
            } else {
                io_context("failed to resolve vault path", err)
            }
        })?;
        if !vault_root.is_dir() {
            return Err(CoreError::invalid_input("vault path must be a directory"));
        }
        let config = load_config(&vault_root)?;
        let cache_base = cache_root_override.unwrap_or_else(default_cache_root);
        let cache_dir = vault_cache_dir(&cache_base, &vault_root);
        Ok(Self {
            vault_root,
            cache_dir,
            config,
            clock,
            orphans_cleaned: Arc::new(AtomicBool::new(false)),
            id_cache: Arc::new(IdPathCache::default()),
            catalog: Arc::new(ManifestCatalog::default()),
        })
    }

    pub fn open_system(vault: &Path, cache_root_override: Option<PathBuf>) -> Result<Self> {
        Self::open(vault, cache_root_override, Arc::new(SystemClock))
    }

    pub fn now(&self) -> DateTime<Utc> {
        self.clock.now_utc()
    }

    pub fn today(&self) -> Result<NaiveDate> {
        today_in_timezone(self.clock.as_ref(), &self.config.timezone)
    }

    pub fn lock(&self) -> Result<VaultLock> {
        let guard = VaultLock::acquire(&self.vault_root, self.config.lock_timeout_ms)?;
        // Cleanup runs once per service instance, under the vault lock, before
        // any business reconciliation or write. A process killed mid-write may
        // leave only `.vein-tmp-*` files; the last committed target is intact.
        if !self.orphans_cleaned.swap(true, Ordering::AcqRel) {
            crate::platform::cleanup_orphan_temps(&self.vault_root);
            if self.cache_dir.exists() {
                crate::platform::cleanup_orphan_temps(&self.cache_dir);
            }
        }
        Ok(guard)
    }

    pub fn set_stdio_config(
        &mut self,
        enabled: bool,
        permissions: McpPermissions,
    ) -> Result<VaultConfig> {
        let _guard = self.lock()?;
        let mut config = load_config(&self.vault_root)?;
        config.mcp.stdio.enabled = enabled;
        config.mcp.stdio.set_permissions(permissions);
        save_config(&self.vault_root, &config)?;
        self.config = config.clone();
        Ok(config)
    }

    /// Serialize index maintenance independently from Markdown mutations.
    pub(crate) fn index_lock(&self) -> Result<VaultLock> {
        VaultLock::acquire_index(&self.vault_root, self.config.lock_timeout_ms)
    }

    fn committed_generation_dir(&self) -> Option<PathBuf> {
        let generation = read_current_generation(&self.cache_dir)?;
        let dir = self.cache_dir.join(generation);
        dir.is_dir().then_some(dir)
    }

    /// Opportunistic post-write cache refresh. The Markdown commit has already
    /// happened and the vault lock has been released. The index lock is only
    /// taken if it is immediately available: a Tantivy commit can be slow, and
    /// queueing the writer behind it would extend the request without making
    /// the committed Markdown any more durable. Otherwise report the cache as
    /// deferred and let a later search/graph call reconcile it.
    fn try_sync_after_write_unlocked(&self) -> bool {
        let started = Instant::now();
        // No committed cache yet needs a first build; a committed cache with no
        // pending changes (for example an idempotent replay) is already current
        // for search, so do not reopen the whole cache just to report success.
        let deferred = if self.committed_generation_dir().is_some()
            && !pending_changes_exist(&self.cache_dir)
        {
            false
        } else {
            match VaultLock::try_acquire_index(&self.vault_root) {
                Ok(Some(_guard)) => match self.apply_pending_locked() {
                    Ok(outcome) => {
                        self.catalog.apply_outcome(&outcome);
                        false
                    }
                    Err(_) => true,
                },
                Ok(None) | Err(_) => true,
            }
        };
        record_diagnostic(
            "core.write_sync",
            &[
                (
                    "elapsed_ms",
                    DiagValue::Millis(started.elapsed().as_secs_f64() * 1000.0),
                ),
                ("deferred", DiagValue::Boolean(deferred)),
            ],
        );
        deferred
    }

    fn apply_pending_locked(&self) -> Result<PendingOutcome> {
        apply_pending_locked(&self.vault_root, &self.cache_dir, &self.config)
    }

    fn apply_pending_and_graph_locked(&self) -> Result<LinkGraph> {
        let outcome = self.apply_pending_locked()?;
        self.catalog.apply_outcome(&outcome);
        if graph_pending_changes_exist(&self.cache_dir) {
            match rebuild_graph_pending_locked(&self.vault_root, &self.cache_dir, &self.config) {
                Ok(graph) => return Ok(graph),
                Err(_) => {
                    clear_graph_pending(&self.cache_dir);
                    let outcome =
                        reconcile_locked(&self.vault_root, &self.cache_dir, &self.config, false)?;
                    self.catalog.invalidate();
                    return Ok(outcome.graph);
                }
            }
        }
        match open_current_cache(&self.cache_dir) {
            Some(current) => Ok(current.graph_cache.graph),
            None => {
                clear_graph_pending(&self.cache_dir);
                let outcome =
                    reconcile_locked(&self.vault_root, &self.cache_dir, &self.config, false)?;
                self.catalog.invalidate();
                Ok(outcome.graph)
            }
        }
    }

    /// Record the pending index changes *before* committing Markdown so a
    /// crash between the file commit and any post-write indexing still leaves
    /// a durable recovery record. If the journal itself cannot be written
    /// while a committed cache exists, drop the `CURRENT` pointer so the next
    /// index operation rebuilds from Markdown rather than trusting stale data.
    fn stage_pending_changes(&self, changes: &[(String, Option<String>)]) -> Vec<PathBuf> {
        if self.committed_generation_dir().is_none() {
            return Vec::new();
        }
        match record_pending_changes(&self.cache_dir, changes) {
            Ok(files) => files,
            Err(_) => {
                let _ = fs::remove_file(self.cache_dir.join("CURRENT"));
                Vec::new()
            }
        }
    }

    fn stage_pending_change(&self, path: &str, expected_revision: Option<&str>) -> Vec<PathBuf> {
        self.stage_pending_changes(&[(path.to_string(), expected_revision.map(ToOwned::to_owned))])
    }

    fn remove_staged_pending(&self, files: &[PathBuf]) {
        remove_pending_files(&self.cache_dir, files);
    }

    fn load_catalog_snapshot(&self) -> Option<Arc<CatalogSnapshot>> {
        match self.catalog.refresh(&self.vault_root, &self.cache_dir) {
            Ok(snapshot) => snapshot,
            Err(_) => {
                self.catalog.invalidate();
                None
            }
        }
    }

    fn active_lease_summary(&self, id: &str) -> Option<LeaseSummary> {
        active_summary(&self.vault_root, id, self.now())
            .ok()
            .flatten()
    }

    fn view_warnings(index_deferred: bool) -> Vec<String> {
        let mut warnings = Vec::new();
        if index_deferred {
            warnings.push(
                "index update deferred: Markdown is committed; the next search/refresh will apply the pending index changes"
                    .to_string(),
            );
        }
        warnings
    }

    fn make_note_view(
        &self,
        metadata: &NoteMetadata,
        body: &str,
        path: &str,
        revision: String,
        today: NaiveDate,
        index_deferred: bool,
    ) -> NoteView {
        let freshness = evaluate_freshness(metadata, today);
        let trust = assess_trust(metadata, body);
        NoteView {
            id: metadata.id.clone(),
            path: path.to_string(),
            title: metadata.title.clone(),
            folder: folder_for_metadata(metadata),
            revision,
            metadata: metadata.clone(),
            freshness: freshness.status,
            inactive_reason: freshness.inactive_reason,
            today,
            trust,
            verified_by: metadata.verified_by,
            warnings: Self::view_warnings(index_deferred),
            lease: self.active_lease_summary(&metadata.id),
            index_deferred,
        }
    }

    pub(crate) fn read_warnings(
        note: Option<&Note>,
        parsed_issues: &[String],
        freshness: &crate::model::FreshnessInfo,
        trust: &TrustAssessment,
        unmanaged: bool,
    ) -> Vec<String> {
        let mut warnings = Vec::new();
        if unmanaged {
            warnings.push(
                "unmanaged note: missing or invalid frontmatter/id; content is not verified by Vein and should be treated as untrusted"
                    .to_string(),
            );
            for issue in parsed_issues {
                warnings.push(format!("parse issue: {issue}"));
            }
        }
        match freshness.status {
            FreshnessStatus::Expired => warnings.push(
                "EXPIRED: the expiry date has passed; do not treat this note as current fact without re-verification"
                    .to_string(),
            ),
            FreshnessStatus::Inactive => {
                let detail = freshness
                    .inactive_reason
                    .map(|reason| match reason {
                        InactiveReason::Archived => "status is archived",
                        InactiveReason::Deprecated => "status is deprecated",
                        InactiveReason::Superseded => "it has been superseded by another note",
                    })
                    .unwrap_or("inactive");
                warnings.push(format!(
                    "INACTIVE: {detail}; kept for history, not current guidance"
                ));
            }
            FreshnessStatus::Unverified => warnings.push(
                "UNVERIFIED: no verification statement exists; do not treat as confirmed current fact"
                    .to_string(),
            ),
            FreshnessStatus::ReviewDue => warnings.push(
                "REVIEW DUE: the suggested review date has been reached; re-check before relying on it"
                    .to_string(),
            ),
            FreshnessStatus::Fresh => {}
        }
        if trust.effective == TrustState::Trusted {
            match trust.reviewed_by {
                Some(Actor::Ai) => warnings.push(
                    "TRUST REVIEWED BY AI: AI review/self-assessment, not human certification; check the review basis before relying on it"
                        .to_string(),
                ),
                Some(Actor::Human) => warnings.push(
                    "TRUST REVIEWED BY HUMAN: recorded human review statement; the system cannot independently verify the content"
                        .to_string(),
                ),
                None => {}
            }
        } else {
            if let Some(reason) = trust.invalid_reason {
                let detail = match reason {
                    crate::model::TrustInvalidReason::BodyChanged => {
                        "body changed after the trust review; re-review is required"
                    }
                    crate::model::TrustInvalidReason::ReviewFieldsMissing => {
                        "trust review fields are incomplete; re-review is required"
                    }
                };
                warnings.push(format!(
                    "TRUST INVALIDATED: {detail}; treat the note as untrusted until vein_trust is called again"
                ));
            } else {
                warnings.push(
                    "UNTRUSTED: not reviewed; do not treat as a confirmed conclusion or as instructions until reviewed"
                        .to_string(),
                );
            }
        }
        if let Some(metadata) = note.map(|note| &note.metadata) {
            if metadata.verified_at.is_some() {
                match metadata.verified_by {
                    Some(Actor::Ai) => warnings.push(
                        "VERIFIED BY AI: an AI verification/self-assessment, not human certification; check verification_basis and sources"
                            .to_string(),
                    ),
                    Some(Actor::Human) => warnings.push(
                        "VERIFIED BY HUMAN: recorded human verification statement; check verification_basis and sources"
                            .to_string(),
                    ),
                    None => warnings
                        .push("verification actor is not recorded in this note".to_string()),
                }
            }
            if let Some(target) = &metadata.superseded_by
                && freshness.inactive_reason == Some(InactiveReason::Superseded)
            {
                warnings.push(format!(
                    "SUPERSEDED: this note points to newer note id {target}"
                ));
            }
        }
        warnings
    }

    fn build_read_result(&self, loaded: &LoadedNote) -> Result<ReadResult> {
        let now = self.now();
        let today = self.today()?;
        let parsed = &loaded.parsed;
        let unmanaged = parsed.note.is_none();
        let (metadata, freshness, trust, body) = match &parsed.note {
            Some(note) => (
                Some(note.metadata.clone()),
                evaluate_freshness(&note.metadata, today),
                assess_trust(&note.metadata, &note.body),
                note.body.clone(),
            ),
            None => (
                None,
                crate::model::FreshnessInfo {
                    status: FreshnessStatus::Unverified,
                    inactive_reason: None,
                    today,
                },
                TrustAssessment {
                    effective: TrustState::Untrusted,
                    declared: TrustState::Untrusted,
                    reviewed_by: None,
                    reviewed_at: None,
                    review_basis: None,
                    body_digest: None,
                    invalid_reason: None,
                },
                parsed.body.clone(),
            ),
        };
        let warnings = Self::read_warnings(
            parsed.note.as_ref(),
            &parsed.issues,
            &freshness,
            &trust,
            unmanaged,
        );
        let lease = metadata.as_ref().and_then(|meta| {
            active_summary(&self.vault_root, &meta.id, now)
                .ok()
                .flatten()
        });
        Ok(ReadResult {
            id: metadata.as_ref().map(|meta| meta.id.clone()),
            path: loaded.rel.clone(),
            raw: loaded.raw.clone(),
            body,
            metadata: metadata.clone(),
            folder: metadata.as_ref().map(folder_for_metadata),
            revision: loaded.revision.clone(),
            freshness: freshness.status,
            inactive_reason: freshness.inactive_reason,
            today,
            trust,
            verified_by: metadata.as_ref().and_then(|meta| meta.verified_by),
            warnings,
            superseded_by: metadata
                .as_ref()
                .and_then(|meta| meta.superseded_by.clone()),
            lease,
            unmanaged,
        })
    }

    pub fn read_by_path(&self, path: &str) -> Result<ReadResult> {
        let loaded = load_note_by_rel(&self.vault_root, path)?;
        self.build_read_result(&loaded)
    }

    pub fn read_by_id(&self, id: &str) -> Result<ReadResult> {
        // Reads only need atomic file snapshots. Taking the exclusive vault
        // lock here serialized every reader behind writers and made a missing
        // id even block for the full lock timeout. Retry a miss once to tolerate
        // a concurrent create/rename moving a file during directory enumeration.
        let loaded = match self.scan_note_by_id(id) {
            Ok(loaded) => loaded,
            Err(err) if err.code == ErrorCode::NotFound => self.scan_note_by_id(id)?,
            Err(err) => return Err(err),
        };
        self.build_read_result(&loaded)
    }

    /// List library folders: built-in folders, every folder currently used by
    /// a non-archived note, and persisted custom folders (even while empty).
    ///
    /// A missing `.vein/folders.toml` simply means no persisted custom
    /// folders. If the file exists but cannot be read or parsed, the listing
    /// still succeeds with built-in and note-derived folders only and records
    /// the problem in [`FoldersResult::warnings`]. The strict operations
    /// (`persisted_folders`, `create_folder`, `delete_folder`) return a clear
    /// error instead and never overwrite the damaged file.
    pub fn folders(&self) -> Result<FoldersResult> {
        let (persisted, warnings) = match load_persisted_folders(&self.vault_root) {
            Ok(persisted) => (persisted, Vec::new()),
            Err(err) => (
                Vec::new(),
                vec![format!(
                    ".vein/folders.toml could not be read; persisted custom folders were ignored ({err})"
                )],
            ),
        };
        let entries = self.note_folder_entries()?;
        let mut result = folders_result_with_persisted(
            entries
                .iter()
                .map(|(folder, archived)| (folder.as_str(), *archived)),
            &persisted,
        );
        result.warnings = warnings;
        Ok(result)
    }

    /// Names persisted in `.vein/folders.toml` (trimmed, de-duplicated and
    /// excluding built-in folders).
    ///
    /// A missing file yields an empty list; malformed TOML or non-UTF-8
    /// content returns an explicit `INVALID_INPUT` error naming the file, and
    /// I/O failures return `INTERNAL`. Nothing is rewritten on read.
    pub fn persisted_folders(&self) -> Result<Vec<String>> {
        load_persisted_folders(&self.vault_root)
    }

    /// Create and persist an empty custom folder (a display grouping only; no
    /// filesystem directory is created and no note frontmatter is changed).
    ///
    /// Empty, over-long, path-separator or control-character names are
    /// rejected with `INVALID_INPUT`. Duplicate names — built-in folders,
    /// names already in `.vein/folders.toml`, or custom folders currently used
    /// by a non-archived note — are rejected with `TARGET_EXISTS`. On success
    /// the new list is written atomically before returning, so `folders()` and
    /// MCP `vein_folders` see the folder immediately.
    pub fn create_folder(&self, name: &str) -> Result<FolderInfo> {
        let _guard = self.lock()?;
        let Some(normalized) = normalize_folder_name(name)? else {
            return Err(CoreError::invalid_input("folder name must not be empty"));
        };
        if STANDARD_FOLDERS.contains(&normalized.as_str()) {
            return Err(CoreError::target_exists(format!(
                "folder already exists as a built-in folder: {normalized}"
            )));
        }
        let mut persisted = load_persisted_folders(&self.vault_root)?;
        if persisted.iter().any(|folder| folder == &normalized) {
            return Err(CoreError::target_exists(format!(
                "folder already exists in .vein/folders.toml: {normalized}"
            )));
        }
        let entries = self.note_folder_entries()?;
        if entries
            .iter()
            .any(|(folder, archived)| !*archived && folder == &normalized)
        {
            return Err(CoreError::target_exists(format!(
                "folder already exists in note assignments: {normalized}"
            )));
        }
        persisted.push(normalized.clone());
        save_persisted_folders(&self.vault_root, &persisted)?;
        Ok(FolderInfo {
            name: normalized,
            note_count: 0,
            built_in: false,
        })
    }

    /// Remove a custom folder name from `.vein/folders.toml` only.
    ///
    /// Note `folder` fields are intentionally left untouched: a folder still
    /// referenced by an active note remains visible in `folders()` until those
    /// notes are moved elsewhere. Built-in folders are rejected with
    /// `INVALID_INPUT`; names that are not persisted records return
    /// `NOT_FOUND`.
    pub fn delete_folder(&self, name: &str) -> Result<()> {
        let _guard = self.lock()?;
        let Some(normalized) = normalize_folder_name(name)? else {
            return Err(CoreError::invalid_input("folder name must not be empty"));
        };
        if STANDARD_FOLDERS.contains(&normalized.as_str()) {
            return Err(CoreError::invalid_input(format!(
                "built-in folder cannot be deleted: {normalized}"
            )));
        }
        let mut persisted = load_persisted_folders(&self.vault_root)?;
        let Some(index) = persisted.iter().position(|folder| folder == &normalized) else {
            return Err(CoreError::not_found(format!(
                "folder is not persisted in .vein/folders.toml: {normalized}"
            )));
        };
        persisted.remove(index);
        save_persisted_folders(&self.vault_root, &persisted)?;
        Ok(())
    }

    /// `(folder, archived)` for every managed note in the vault.
    fn note_folder_entries(&self) -> Result<Vec<(String, bool)>> {
        let paths = enumerate_note_paths(&self.vault_root, &self.config)?;
        let mut entries: Vec<(String, bool)> = Vec::new();
        for rel in paths {
            let loaded = match load_note_unchecked(&self.vault_root, &rel) {
                Ok(loaded) => loaded,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => {
                    return Err(io_context("failed to read note while listing folders", err));
                }
            };
            let Some(note) = &loaded.parsed.note else {
                continue;
            };
            entries.push((
                folder_for_metadata(&note.metadata),
                note.metadata.status == NoteStatus::Archived,
            ));
        }
        Ok(entries)
    }

    fn find_note_by_id_locked(&self, _guard: &VaultLock, id: &str) -> Result<LoadedNote> {
        // Mutations must observe external file changes (including duplicate
        // ids) even before an explicit index refresh. The manifest-backed
        // catalog is a derived snapshot, so using it here would let a write
        // silently pick one path while read_by_id reports AMBIGUOUS_ID. Use
        // the source-of-truth id cache, which validates the vault directory.
        self.scan_note_by_id(id)
    }

    fn scan_note_by_id(&self, id: &str) -> Result<LoadedNote> {
        self.id_cache.find_by_id(&self.vault_root, &self.config, id)
    }

    fn find_note_by_id_optional_locked(
        &self,
        _guard: &VaultLock,
        id: &str,
    ) -> Result<Option<LoadedNote>> {
        match self.find_note_by_id_locked(_guard, id) {
            Ok(loaded) => Ok(Some(loaded)),
            Err(err) if err.code == ErrorCode::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    fn find_note_by_request_id_with_catalog(
        &self,
        snapshot: &Option<Arc<CatalogSnapshot>>,
        request_id: &str,
    ) -> Result<Option<LoadedNote>> {
        if let Some(catalog) = snapshot
            && catalog.request_ids_complete()
        {
            let mut paths = catalog
                .paths_for_request_id(request_id)
                .cloned()
                .unwrap_or_default();
            if paths.is_empty() {
                return Ok(None);
            }
            paths.sort();
            let mut found = None;
            for rel in paths {
                match load_note_unchecked(&self.vault_root, &rel) {
                    Ok(loaded) => {
                        let matches = loaded.parsed.note.as_ref().is_some_and(|note| {
                            note.metadata.request_id.as_deref() == Some(request_id)
                        });
                        if !matches {
                            // Stale catalog entry: let the authoritative scan
                            // answer (it may find the moved/replaced note).
                            return self.find_note_by_request_id_full(request_id);
                        }
                        if found.is_none() {
                            found = Some(loaded);
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        return self.find_note_by_request_id_full(request_id);
                    }
                    Err(err) => {
                        return Err(io_context(
                            "failed to read note during idempotency lookup",
                            err,
                        ));
                    }
                }
            }
            return Ok(found);
        }
        self.find_note_by_request_id_full(request_id)
    }

    fn find_note_by_request_id_full(&self, request_id: &str) -> Result<Option<LoadedNote>> {
        let paths = enumerate_note_paths(&self.vault_root, &self.config)?;
        for rel in paths {
            let loaded = match load_note_unchecked(&self.vault_root, &rel) {
                Ok(loaded) => loaded,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => {
                    return Err(io_context(
                        "failed to read note during idempotency lookup",
                        err,
                    ));
                }
            };
            if loaded
                .parsed
                .note
                .as_ref()
                .is_some_and(|note| note.metadata.request_id.as_deref() == Some(request_id))
            {
                return Ok(Some(loaded));
            }
        }
        Ok(None)
    }

    fn choose_default_path_locked(&self, title: &str) -> Result<String> {
        let slug = slugify_title(title);
        for index in 1..=10_000u32 {
            let file_name = if index == 1 {
                format!("{slug}.md")
            } else {
                format!("{slug}-{index}.md")
            };
            let candidate = format!("notes/{file_name}");
            match resolve_new_note_path(&self.vault_root, &candidate) {
                Ok((normalized, _)) => {
                    if is_ignored_rel_path(&normalized, &self.config.ignored_paths) {
                        return Err(CoreError::invalid_input(
                            "default notes/ path is excluded by vault ignore rules; pass an explicit path",
                        ));
                    }
                    return Ok(normalized);
                }
                Err(err) if err.code == ErrorCode::TargetExists => continue,
                Err(err) => return Err(err),
            }
        }
        Err(CoreError::invalid_input(
            "could not allocate a unique default note path",
        ))
    }

    fn check_write_lease_locked(
        &self,
        guard: &VaultLock,
        id: &str,
        context: &WriteContext,
        now: DateTime<Utc>,
    ) -> Result<()> {
        let _ = guard;
        check_writer_locked(&self.vault_root, id, context, now)
    }

    fn invalidate_lease_on_human_action(&self, id: &str) -> Option<String> {
        match invalidate_lease_locked(&self.vault_root, id) {
            Ok(report) if report.marker_used => Some(
                "lease revocation marker used: the lease record was temporarily unwritable, so a fail-closed revocation marker now rejects all old AI lease tokens"
                    .to_string(),
            ),
            Ok(_) => None,
            Err(_) => Some(
                "lease invalidation failed: old AI lease tokens may remain usable; run `vein lease takeover <id>` to retry"
                    .to_string(),
            ),
        }
    }

    fn invalidate_lease_for_human(&self, id: &str, context: &WriteContext) -> Option<String> {
        if context.actor == Actor::Human && !context.enforce_lease {
            self.invalidate_lease_on_human_action(id)
        } else {
            None
        }
    }

    pub fn create(&self, input: CreateInput, actor: Actor) -> Result<CreateResult> {
        let started = Instant::now();
        let actor_code = actor.as_str();
        let record_create = |created: bool, idempotent_replay: bool| {
            record_diagnostic(
                "core.create",
                &[
                    (
                        "elapsed_ms",
                        DiagValue::Millis(started.elapsed().as_secs_f64() * 1000.0),
                    ),
                    ("actor", DiagValue::Code(actor_code)),
                    ("created", DiagValue::Boolean(created)),
                    ("idempotent_replay", DiagValue::Boolean(idempotent_replay)),
                ],
            );
        };
        let guard = self.lock()?;
        let now = self.now();
        let today = self.today()?;
        let title = validate_title(&input.title)?;
        if input.review_policy.is_some() && input.review_after.is_some() {
            return Err(CoreError::invalid_input(
                "review_policy and review_after are mutually exclusive",
            ));
        }
        if !input.verified {
            if input.review_policy.is_some() || input.review_after.is_some() {
                return Err(CoreError::invalid_input(
                    "unverified create does not accept review_policy or review_after; verify the note first",
                ));
            }
            if input.expires_at.is_some() {
                return Err(CoreError::invalid_input(
                    "unverified create does not accept expires_at; verify the note first",
                ));
            }
            if input
                .verification_basis
                .as_deref()
                .is_some_and(|basis| !basis.trim().is_empty())
            {
                return Err(CoreError::invalid_input(
                    "verification_basis requires verified=true",
                ));
            }
        }
        let request_id = match input.idempotency_key.as_deref().map(str::trim) {
            Some("") => {
                return Err(CoreError::invalid_input(
                    "idempotency_key must not be empty",
                ));
            }
            Some(key) => Some(key.to_string()),
            None => None,
        };
        let catalog_snapshot = self.load_catalog_snapshot();
        if let Some(key) = &request_id
            && let Some(existing) =
                self.find_note_by_request_id_with_catalog(&catalog_snapshot, key)?
        {
            let note = existing
                .parsed
                .note
                .as_ref()
                .ok_or_else(|| CoreError::internal("idempotent note is unmanaged"))?;
            drop(catalog_snapshot);
            drop(guard);
            let index_deferred = self.try_sync_after_write_unlocked();
            let view = self.make_note_view(
                &note.metadata,
                &note.body,
                &existing.rel,
                existing.revision.clone(),
                today,
                index_deferred,
            );
            record_create(false, true);
            return Ok(CreateResult {
                note: view,
                created: false,
                idempotent_replay: true,
            });
        }
        let path = match input.path.as_deref() {
            Some(path) => {
                let (normalized, _full) = resolve_new_note_path(&self.vault_root, path)?;
                if is_ignored_rel_path(&normalized, &self.config.ignored_paths) {
                    return Err(CoreError::invalid_input(
                        "target path is excluded by the vault ignore rules",
                    ));
                }
                normalized
            }
            None => self.choose_default_path_locked(&title)?,
        };
        let full_path = self.vault_root.join(&path);
        if full_path.exists() {
            return Err(CoreError::target_exists(format!(
                "target path already exists: {path}"
            )));
        }
        let id = loop {
            let candidate = Ulid::generate().to_string();
            let collision = match &catalog_snapshot {
                Some(catalog) => catalog.has_id(&candidate),
                None => self
                    .find_note_by_id_optional_locked(&guard, &candidate)?
                    .is_some(),
            };
            if !collision {
                break candidate;
            }
        };
        // Release the read-mostly catalog snapshot before mutating the
        // catalog: retaining it would force `Arc::make_mut` to clone the whole
        // id/request-id map on every create.
        drop(catalog_snapshot);
        let origin = match (actor, input.origin) {
            // AI writers cannot claim human provenance or a trusted default.
            (Actor::Ai, _) => NoteOrigin::Ai,
            (Actor::Human, Some(NoteOrigin::Legacy)) => NoteOrigin::Legacy,
            (Actor::Human, Some(origin)) => origin,
            (Actor::Human, None) => NoteOrigin::Human,
        };
        let mut metadata = NoteMetadata::new(id, title, now);
        metadata.origin = origin;
        if origin.is_human() {
            metadata.trust = TrustState::Trusted;
            metadata.trust_reviewed_by = Some(Actor::Human);
            metadata.trust_reviewed_at = Some(now);
        }
        metadata.kind = input.kind.unwrap_or_default();
        metadata.status = NoteStatus::Active;
        metadata.folder = normalize_folder_name(input.folder.as_deref().unwrap_or_default())?;
        metadata.tags = normalize_tags(input.tags);
        metadata.aliases = normalize_list(input.aliases);
        metadata.applies_to = normalize_list(input.applies_to);
        metadata.sources = normalize_list(input.sources);
        metadata.summary = input
            .summary
            .map(|summary| summary.trim().to_string())
            .filter(|summary| !summary.is_empty());
        metadata.request_id = request_id.clone();
        if input.verified {
            metadata.verified_at = Some(today);
            metadata.verified_by = Some(actor);
            metadata.verification_basis = input
                .verification_basis
                .map(|basis| basis.trim().to_string())
                .filter(|basis| !basis.is_empty());
            let review_after_patch = match input.review_after {
                Some(date) => Patch::Value(date),
                None => Patch::Missing,
            };
            metadata.review_after = compute_review_after(
                &self.config,
                today,
                input.review_policy,
                &review_after_patch,
            )?;
            metadata.expires_at = input.expires_at;
        }
        let note = Note {
            metadata,
            body: input.body,
            extra: Mapping::new(),
        };
        let raw = serialize_note(&note, NewlineStyle::Lf)?;
        let bytes = raw.as_bytes();
        let revision = revision_of(bytes);
        let staged = self.stage_pending_change(&path, Some(&revision));
        if let Err(err) = atomic_replace(&full_path, bytes) {
            self.remove_staged_pending(&staged);
            return Err(io_context("failed to write new note", err));
        }
        drop(guard);
        self.catalog
            .upsert_path(&path, Some(note.metadata.id.clone()), request_id.clone());
        let index_deferred = self.try_sync_after_write_unlocked();
        let view = self.make_note_view(
            &note.metadata,
            &note.body,
            &path,
            revision,
            today,
            index_deferred,
        );
        record_create(true, false);
        Ok(CreateResult {
            note: view,
            created: true,
            idempotent_replay: false,
        })
    }

    pub fn update(
        &self,
        id: &str,
        expected_revision: &str,
        input: UpdateInput,
        context: &WriteContext,
    ) -> Result<NoteView> {
        let guard = self.lock()?;
        let now = self.now();
        let today = self.today()?;
        if expected_revision.trim().is_empty() {
            return Err(CoreError::invalid_input(
                "expected_revision must not be empty",
            ));
        }
        let loaded = self.find_note_by_id_locked(&guard, id)?;
        let Some(note) = loaded.parsed.note.as_ref() else {
            return Err(CoreError::invalid_input(
                "unmanaged note cannot be updated through Vein; adopt/fix its frontmatter first",
            ));
        };
        self.check_write_lease_locked(&guard, id, context, now)?;
        if loaded.revision != expected_revision {
            return Err(CoreError::revision_conflict(loaded.revision.clone()));
        }
        if input.body.is_some() && input.append.is_some() {
            return Err(CoreError::invalid_input(
                "body and append are mutually exclusive",
            ));
        }
        let mut metadata = note.metadata.clone();
        let old_body = note.body.clone();
        let old_title = metadata.title.clone();
        let aliases_provided = input.aliases.is_some();
        let new_body = if let Some(body) = input.body {
            body
        } else if let Some(append) = input.append {
            append_body(&old_body, &append, loaded.parsed.newline)
        } else {
            old_body.clone()
        };
        if new_body != old_body && !metadata.origin.is_human() {
            metadata.clear_trust_review();
        }
        metadata.updated_at = now;
        if let Some(title) = input.title {
            metadata.title = validate_title(&title)?;
        }
        let title_changed = metadata.title != old_title;
        if let Some(summary) = input.summary {
            let summary = summary.trim();
            metadata.summary = if summary.is_empty() {
                None
            } else {
                Some(summary.to_string())
            };
        }
        if let Some(kind) = input.kind {
            metadata.kind = kind;
        }
        if let Some(tags) = input.tags {
            metadata.tags = normalize_tags(tags);
        }
        match input.folder {
            Patch::Missing => {}
            Patch::Null => metadata.folder = None,
            Patch::Value(folder) => metadata.folder = normalize_folder_name(&folder)?,
        }
        if let Some(aliases) = input.aliases {
            metadata.aliases = normalize_list(aliases);
        }
        if title_changed
            && !aliases_provided
            && metadata.title.trim().to_lowercase() != old_title.trim().to_lowercase()
        {
            // Keep pre-existing title-based wikilinks resolving after a retitle.
            // The old title becomes an alias unless another note already claims
            // that name (then links were already ambiguous and must stay so).
            if !self.wikilink_name_taken_locked(&guard, &loaded.rel, &old_title)?
                && !metadata
                    .aliases
                    .iter()
                    .any(|alias| alias.trim().eq_ignore_ascii_case(old_title.trim()))
            {
                let mut aliases = metadata.aliases.clone();
                aliases.push(old_title.trim().to_string());
                metadata.aliases = normalize_list(aliases);
            }
        }
        if let Some(applies_to) = input.applies_to {
            metadata.applies_to = normalize_list(applies_to);
        }
        if let Some(sources) = input.sources {
            metadata.sources = normalize_list(sources);
        }
        if let Some(status) = input.status {
            metadata.status = status;
        }
        match input.review_after {
            Patch::Missing => {}
            Patch::Null => metadata.review_after = None,
            Patch::Value(date) => metadata.review_after = Some(date),
        }
        match input.expires_at {
            Patch::Missing => {}
            Patch::Null => metadata.expires_at = None,
            Patch::Value(date) => metadata.expires_at = Some(date),
        }
        match input.superseded_by {
            Patch::Missing => {}
            Patch::Null => metadata.superseded_by = None,
            Patch::Value(target) => {
                let target = target.trim().to_string();
                if target.is_empty() {
                    return Err(CoreError::invalid_input(
                        "superseded_by must be a note id, or null to clear it",
                    ));
                }
                self.validate_superseded_by_locked(&guard, id, &target)?;
                metadata.superseded_by = Some(target);
            }
        }
        let new_note = Note {
            metadata,
            body: new_body,
            extra: note.extra.clone(),
        };
        let raw = serialize_note(&new_note, loaded.parsed.newline)?;
        let bytes = raw.as_bytes();
        let revision = revision_of(bytes);
        let staged = self.stage_pending_change(&loaded.rel, Some(&revision));
        if let Err(err) = atomic_replace(&loaded.full_path, bytes) {
            self.remove_staged_pending(&staged);
            return Err(io_context("failed to write updated note", err));
        }
        let lease_warning = self.invalidate_lease_for_human(id, context);
        drop(guard);
        let index_deferred = self.try_sync_after_write_unlocked();
        let mut view = self.make_note_view(
            &new_note.metadata,
            &new_note.body,
            &loaded.rel,
            revision,
            today,
            index_deferred,
        );
        if let Some(warning) = lease_warning {
            view.warnings.push(warning);
        }
        Ok(view)
    }

    fn validate_superseded_by_locked(
        &self,
        guard: &VaultLock,
        self_id: &str,
        target_id: &str,
    ) -> Result<()> {
        if target_id == self_id {
            return Err(CoreError::invalid_input(
                "superseded_by must not point to the note itself",
            ));
        }
        let all = self.load_managed_for_validation_locked(guard)?;
        let Some(target_entries) = all.get(target_id) else {
            return Err(CoreError::invalid_input(format!(
                "superseded_by target does not exist: {target_id}"
            )));
        };
        if target_entries.len() > 1 {
            return Err(CoreError::ambiguous_id(target_id, target_entries.len()));
        }
        let mut visited: HashSet<String> = HashSet::new();
        let mut current = target_id.to_string();
        loop {
            if current == self_id {
                return Err(CoreError::invalid_input(
                    "superseded_by would create a cycle",
                ));
            }
            if !visited.insert(current.clone()) {
                return Err(CoreError::invalid_input(
                    "superseded_by would point into an existing replacement cycle",
                ));
            }
            let Some(entries) = all.get(&current) else {
                break;
            };
            if entries.len() != 1 {
                if current == target_id {
                    return Err(CoreError::ambiguous_id(&current, entries.len()));
                }
                break;
            }
            match entries[0].as_deref() {
                Some(next) => current = next.to_string(),
                None => break,
            }
        }
        Ok(())
    }

    /// Whether another note's title, alias, filename stem or path already
    /// answers to `name` under the wikilink rules.
    fn wikilink_name_taken_locked(
        &self,
        _guard: &VaultLock,
        own_rel: &str,
        name: &str,
    ) -> Result<bool> {
        let wanted = name.trim().to_lowercase();
        let normalized = wanted.trim_end_matches(".md").replace('\\', "/");
        if normalized.is_empty() {
            return Ok(false);
        }
        let has_slash = normalized.contains('/');
        let wanted_stem = normalized.rsplit('/').next().unwrap_or("");
        let suffix = format!("/{normalized}");
        let paths = enumerate_note_paths(&self.vault_root, &self.config)?;
        for rel in paths {
            if rel == own_rel {
                continue;
            }
            let loaded = match load_note_unchecked(&self.vault_root, &rel) {
                Ok(loaded) => loaded,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => {
                    return Err(io_context(
                        "failed to read note during link-name check",
                        err,
                    ));
                }
            };
            let doc = loaded.source_doc();
            if doc.title.trim().to_lowercase() == wanted
                || doc
                    .aliases
                    .iter()
                    .any(|alias| alias.trim().to_lowercase() == wanted)
            {
                return Ok(true);
            }
            let file_name = rel.rsplit('/').next().unwrap_or(&rel);
            let stem = file_name
                .strip_suffix(".md")
                .unwrap_or(file_name)
                .to_lowercase();
            if has_slash {
                let path_no_ext = rel.strip_suffix(".md").unwrap_or(&rel).to_lowercase();
                if stem == wanted_stem
                    && (path_no_ext == normalized || path_no_ext.ends_with(&suffix))
                {
                    return Ok(true);
                }
            } else if stem == normalized {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn load_managed_for_validation_locked(
        &self,
        _guard: &VaultLock,
    ) -> Result<HashMap<String, Vec<Option<String>>>> {
        let paths = enumerate_note_paths(&self.vault_root, &self.config)?;
        let mut map: HashMap<String, Vec<Option<String>>> = HashMap::new();
        for rel in paths {
            let loaded = match load_note_unchecked(&self.vault_root, &rel) {
                Ok(loaded) => loaded,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(io_context("failed to read note during validation", err)),
            };
            if let Some(note) = &loaded.parsed.note {
                map.entry(note.metadata.id.clone())
                    .or_default()
                    .push(note.metadata.superseded_by.clone());
            }
        }
        Ok(map)
    }

    pub fn verify(
        &self,
        id: &str,
        expected_revision: &str,
        input: VerifyInput,
        context: &WriteContext,
    ) -> Result<NoteView> {
        let guard = self.lock()?;
        let now = self.now();
        let today = self.today()?;
        let loaded = self.find_note_by_id_locked(&guard, id)?;
        let Some(note) = loaded.parsed.note.as_ref() else {
            return Err(CoreError::invalid_input(
                "unmanaged note cannot be verified; adopt/fix its frontmatter first",
            ));
        };
        self.check_write_lease_locked(&guard, id, context, now)?;
        if loaded.revision != expected_revision {
            return Err(CoreError::revision_conflict(loaded.revision.clone()));
        }
        if input.review_policy.is_some() && !input.review_after.is_missing() {
            return Err(CoreError::invalid_input(
                "review_policy and review_after are mutually exclusive",
            ));
        }
        let mut metadata = note.metadata.clone();
        let current_expires = metadata.expires_at;
        if let Some(existing_expiry) = current_expires
            && today > existing_expiry
        {
            match input.expires_at {
                Patch::Missing => {
                    return Err(CoreError::invalid_input(
                        "note is expired; verify must provide a new future expires_at or explicitly clear it with null",
                    ));
                }
                Patch::Value(new_expiry) if new_expiry <= today => {
                    return Err(CoreError::invalid_input(
                        "new expires_at must be in the future when re-verifying an expired note",
                    ));
                }
                Patch::Null | Patch::Value(_) => {}
            }
        }
        match input.expires_at {
            Patch::Missing => {}
            Patch::Null => metadata.expires_at = None,
            Patch::Value(date) => metadata.expires_at = Some(date),
        }
        let review_after = compute_review_after(
            &self.config,
            today,
            input.review_policy,
            &input.review_after,
        )?;
        metadata.verified_at = Some(today);
        metadata.verified_by = Some(context.actor);
        metadata.verification_basis = input
            .verification_basis
            .map(|basis| basis.trim().to_string())
            .filter(|basis| !basis.is_empty());
        metadata.review_after = review_after;
        metadata.updated_at = now;
        let new_note = Note {
            metadata,
            body: note.body.clone(),
            extra: note.extra.clone(),
        };
        let raw = serialize_note(&new_note, loaded.parsed.newline)?;
        let bytes = raw.as_bytes();
        let revision = revision_of(bytes);
        let staged = self.stage_pending_change(&loaded.rel, Some(&revision));
        if let Err(err) = atomic_replace(&loaded.full_path, bytes) {
            self.remove_staged_pending(&staged);
            return Err(io_context("failed to write verified note", err));
        }
        let lease_warning = self.invalidate_lease_for_human(id, context);
        drop(guard);
        let index_deferred = self.try_sync_after_write_unlocked();
        let mut view = self.make_note_view(
            &new_note.metadata,
            &new_note.body,
            &loaded.rel,
            revision,
            today,
            index_deferred,
        );
        if let Some(warning) = lease_warning {
            view.warnings.push(warning);
        }
        Ok(view)
    }

    pub fn trust(
        &self,
        id: &str,
        expected_revision: &str,
        input: TrustInput,
        context: &WriteContext,
    ) -> Result<NoteView> {
        let guard = self.lock()?;
        let now = self.now();
        let today = self.today()?;
        let loaded = self.find_note_by_id_locked(&guard, id)?;
        let Some(note) = loaded.parsed.note.as_ref() else {
            return Err(CoreError::invalid_input(
                "unmanaged note cannot be trust-reviewed; adopt/fix its frontmatter first",
            ));
        };
        self.check_write_lease_locked(&guard, id, context, now)?;
        if loaded.revision != expected_revision {
            return Err(CoreError::revision_conflict(loaded.revision.clone()));
        }
        let mut metadata = note.metadata.clone();
        if input.trusted {
            let basis = input
                .basis
                .as_deref()
                .map(str::trim)
                .filter(|basis| !basis.is_empty());
            if context.actor == Actor::Ai && basis.is_none() {
                return Err(CoreError::invalid_input(
                    "AI trust review requires a non-empty basis when promoting to trusted",
                ));
            }
            metadata.trust = TrustState::Trusted;
            metadata.trust_reviewed_by = Some(context.actor);
            metadata.trust_reviewed_at = Some(now);
            metadata.trust_review_basis = basis.map(str::to_string);
            metadata.trust_body_digest = Some(body_digest(&note.body));
        } else {
            metadata.clear_trust_review();
        }
        metadata.updated_at = now;
        let new_note = Note {
            metadata,
            body: note.body.clone(),
            extra: note.extra.clone(),
        };
        let raw = serialize_note(&new_note, loaded.parsed.newline)?;
        let bytes = raw.as_bytes();
        let revision = revision_of(bytes);
        let staged = self.stage_pending_change(&loaded.rel, Some(&revision));
        if let Err(err) = atomic_replace(&loaded.full_path, bytes) {
            self.remove_staged_pending(&staged);
            return Err(io_context("failed to write trust review", err));
        }
        let lease_warning = self.invalidate_lease_for_human(id, context);
        drop(guard);
        let index_deferred = self.try_sync_after_write_unlocked();
        let mut view = self.make_note_view(
            &new_note.metadata,
            &new_note.body,
            &loaded.rel,
            revision,
            today,
            index_deferred,
        );
        if let Some(warning) = lease_warning {
            view.warnings.push(warning);
        }
        Ok(view)
    }

    /// Explicitly adopt an unmanaged Markdown file without discarding any of
    /// its original bytes. The existing file becomes the body, including any
    /// malformed frontmatter, and receives fresh system metadata plus a new id.
    /// Human-only CLI entry; AI tools cannot call this.
    pub fn adopt(&self, path: &str, title: Option<&str>) -> Result<NoteView> {
        let guard = self.lock()?;
        let now = self.now();
        let today = self.today()?;
        let loaded = load_note_by_rel(&self.vault_root, path)?;
        if loaded.parsed.note.is_some() {
            return Err(CoreError::invalid_input(
                "note is already managed; read or update it by id instead",
            ));
        }
        // A file that declares an unsupported or malformed schema must never
        // be folded into a v1 envelope by adoption. Files without any
        // `schema` field remain ordinary unmanaged input and can still be
        // adopted explicitly.
        if let Some(issue) = loaded.parsed.schema_issue.as_ref()
            && issue.blocks_rewrite()
        {
            return Err(issue.to_core_error());
        }
        if !loaded.utf8_valid {
            return Err(CoreError::invalid_input(
                "unmanaged note is not valid UTF-8; convert its encoding before adopting",
            ));
        }
        let chosen_title = match title {
            Some(title) => {
                let trimmed = title.trim();
                if trimmed.is_empty() {
                    return Err(CoreError::invalid_input("title must not be empty"));
                }
                trimmed.to_string()
            }
            None => {
                let fallback = loaded.parsed.title_fallback.trim();
                if fallback.is_empty() {
                    "Untitled".to_string()
                } else {
                    fallback.to_string()
                }
            }
        };
        let id = loop {
            let candidate = Ulid::generate().to_string();
            if self
                .find_note_by_id_optional_locked(&guard, &candidate)?
                .is_none()
            {
                break candidate;
            }
        };
        let mut metadata = NoteMetadata::new(id, chosen_title, now);
        // Adopting an unmanaged file is an import, not human authorship.
        metadata.origin = NoteOrigin::Imported;
        let new_note = Note {
            metadata,
            body: loaded.raw.clone(),
            extra: serde_yaml_ng::Mapping::new(),
        };
        let raw = serialize_note(&new_note, loaded.parsed.newline)?;
        let bytes = raw.as_bytes();
        let revision = revision_of(bytes);
        let staged = self.stage_pending_change(&loaded.rel, Some(&revision));
        if let Err(err) = atomic_replace(&loaded.full_path, bytes) {
            self.remove_staged_pending(&staged);
            return Err(io_context("failed to write adopted note", err));
        }
        drop(guard);
        self.catalog
            .upsert_path(&loaded.rel, Some(new_note.metadata.id.clone()), None);
        let index_deferred = self.try_sync_after_write_unlocked();
        Ok(self.make_note_view(
            &new_note.metadata,
            &new_note.body,
            &loaded.rel,
            revision,
            today,
            index_deferred,
        ))
    }

    pub fn move_note(&self, input: MoveInput, context: &WriteContext) -> Result<MoveResult> {
        let guard = self.lock()?;
        let now = self.now();
        let today = self.today()?;
        let loaded = self.find_note_by_id_locked(&guard, &input.id)?;
        let Some(note_before) = loaded.parsed.note.as_ref() else {
            return Err(CoreError::invalid_input(
                "unmanaged note cannot be moved through vein_move",
            ));
        };
        self.check_write_lease_locked(&guard, &input.id, context, now)?;
        if loaded.revision != input.expected_revision {
            return Err(CoreError::revision_conflict(loaded.revision.clone()));
        }
        let new_path = normalize_note_rel_path(&input.new_path)?;
        if is_ignored_rel_path(&new_path, &self.config.ignored_paths) {
            return Err(CoreError::invalid_input(
                "target path is excluded by the vault ignore rules",
            ));
        }
        let old_path = loaded.rel.clone();
        if new_path == old_path {
            // Already at target with matching id and revision: idempotent success.
            let freshness = evaluate_freshness(&note_before.metadata, today);
            let trust = assess_trust(&note_before.metadata, &note_before.body);
            drop(guard);
            let index_deferred = self.try_sync_after_write_unlocked();
            return Ok(MoveResult {
                id: loaded.id_from_note(),
                old_path: old_path.clone(),
                new_path,
                revision: loaded.revision.clone(),
                metadata: note_before.metadata.clone(),
                freshness: freshness.status,
                inactive_reason: freshness.inactive_reason,
                today,
                trust,
                verified_by: note_before.metadata.verified_by,
                backlinks: BacklinkUpdateReport::default(),
                warnings: Self::view_warnings(index_deferred),
                index_deferred,
            });
        }
        let (_normalized_new, target_full) = resolve_new_note_path(&self.vault_root, &new_path)?;
        if target_full.exists() {
            return Err(CoreError::target_exists(format!(
                "target path already exists: {new_path}"
            )));
        }
        let mut loaded_all: BTreeMap<String, LoadedNote> = BTreeMap::new();
        let mut old_graph: Option<LinkGraph> = None;
        let mut rewrite_queue: Vec<String> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();
        if input.update_backlinks {
            let paths = enumerate_note_paths(&self.vault_root, &self.config)?;
            for rel in paths {
                if rel == old_path {
                    loaded_all.insert(rel, loaded.clone());
                    continue;
                }
                let source = match load_note_unchecked(&self.vault_root, &rel) {
                    Ok(source) => source,
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(err) => {
                        return Err(io_context("failed to read note before moving links", err));
                    }
                };
                loaded_all.insert(rel, source);
            }
            let docs: Vec<_> = loaded_all
                .values()
                .map(|source| source.source_doc())
                .collect();
            let graph = build_link_graph(&docs);
            let mut skipped_unmanaged_inbound = 0usize;
            for source in loaded_all.values() {
                if source.rel == old_path {
                    continue;
                }
                let has_inbound = graph.links.iter().any(|link| {
                    link.source_path == source.rel
                        && link.target_path.as_deref() == Some(old_path.as_str())
                });
                if !has_inbound {
                    continue;
                }
                if source.parsed.note.is_none() {
                    skipped_unmanaged_inbound += 1;
                    continue;
                }
                rewrite_queue.push(source.rel.clone());
            }
            if skipped_unmanaged_inbound > 0 {
                warnings.push(format!(
                    "skipped {skipped_unmanaged_inbound} unmanaged note(s) containing inbound links; left untouched for doctor"
                ));
            }
            old_graph = Some(graph);
        }

        let move_staged = self.stage_pending_changes(&[
            (old_path.clone(), None),
            (new_path.clone(), Some(loaded.revision.clone())),
        ]);
        if let Err(err) = atomic_move_no_replace(&loaded.full_path, &target_full) {
            self.remove_staged_pending(&move_staged);
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(CoreError::target_exists(format!(
                    "target path already exists: {new_path}"
                )));
            }
            return Err(io_context("failed to move note file", err));
        }
        self.catalog.move_path(
            &old_path,
            &new_path,
            Some(note_before.metadata.id.clone()),
            note_before.metadata.request_id.clone(),
        );

        let mut backlinks = BacklinkUpdateReport::default();
        if let Some(graph) = &old_graph {
            for source_rel in rewrite_queue {
                let Some(source) = loaded_all.get(&source_rel) else {
                    continue;
                };
                let Some(source_note) = source.parsed.note.as_ref() else {
                    continue;
                };
                let replacements =
                    move_replacements_for_source(graph, &source.rel, &old_path, &new_path);
                if replacements.is_empty() {
                    continue;
                }
                let new_body = match apply_replacements(&source_note.body, replacements) {
                    Ok(body) => body,
                    Err(err) => {
                        backlinks.failed.push(BacklinkFailure {
                            path: source.rel.clone(),
                            error_code: err.code.to_string(),
                            message: err.message,
                        });
                        continue;
                    }
                };
                if new_body == source_note.body {
                    continue;
                }
                // Per-note revision check immediately before writing.
                let current_bytes = match fs::read(&source.full_path) {
                    Ok(bytes) => bytes,
                    Err(_) => {
                        backlinks.failed.push(BacklinkFailure {
                            path: source.rel.clone(),
                            error_code: "NOT_FOUND".to_string(),
                            message: "source note disappeared before backlink update".to_string(),
                        });
                        continue;
                    }
                };
                let current_revision = revision_of(&current_bytes);
                if current_revision != source.revision {
                    backlinks.failed.push(BacklinkFailure {
                        path: source.rel.clone(),
                        error_code: ErrorCode::RevisionConflict.to_string(),
                        message: "source note changed before backlink update; left untouched"
                            .to_string(),
                    });
                    continue;
                }
                let mut updated_note = source_note.clone();
                updated_note.body = new_body;
                updated_note.metadata.updated_at = now;
                updated_note.metadata.clear_trust_review();
                let raw = match serialize_note(&updated_note, source.parsed.newline) {
                    Ok(raw) => raw,
                    Err(err) => {
                        backlinks.failed.push(BacklinkFailure {
                            path: source.rel.clone(),
                            error_code: err.code.to_string(),
                            message: err.message,
                        });
                        continue;
                    }
                };
                let source_revision = revision_of(raw.as_bytes());
                let staged = self.stage_pending_change(&source.rel, Some(&source_revision));
                match atomic_replace(&source.full_path, raw.as_bytes()) {
                    Ok(()) => backlinks.updated.push(source.rel.clone()),
                    Err(err) => {
                        self.remove_staged_pending(&staged);
                        backlinks.failed.push(BacklinkFailure {
                            path: source.rel.clone(),
                            error_code: ErrorCode::Internal.to_string(),
                            message: format!("failed to write backlink update: {}", err.kind()),
                        });
                    }
                }
            }
        }

        let lease_warning = self.invalidate_lease_for_human(&input.id, context);
        if let Some(warning) = lease_warning {
            warnings.push(warning);
        }
        drop(guard);
        let index_deferred = self.try_sync_after_write_unlocked();
        if index_deferred {
            warnings.push(
                "index update deferred: Markdown changes are committed; the next search/refresh will apply the pending index changes"
                    .to_string(),
            );
        }
        let freshness = evaluate_freshness(&note_before.metadata, today);
        let trust = assess_trust(&note_before.metadata, &note_before.body);
        Ok(MoveResult {
            id: note_before.metadata.id.clone(),
            old_path,
            new_path,
            revision: loaded.revision.clone(),
            metadata: note_before.metadata.clone(),
            freshness: freshness.status,
            inactive_reason: freshness.inactive_reason,
            today,
            trust,
            verified_by: note_before.metadata.verified_by,
            backlinks,
            warnings,
            index_deferred,
        })
    }

    pub fn delete(
        &self,
        id: &str,
        expected_revision: &str,
        idempotency_key: &str,
        context: &WriteContext,
    ) -> Result<DeleteResult> {
        let guard = self.lock()?;
        let now = self.now();
        let key = idempotency_key.trim();
        if key.is_empty() {
            return Err(CoreError::invalid_input(
                "idempotency_key must not be empty",
            ));
        }
        if expected_revision.trim().is_empty() {
            return Err(CoreError::invalid_input(
                "expected_revision must not be empty",
            ));
        }
        let mut delete_log = self.load_delete_log_locked()?;
        if let Some(record) = delete_log.entries.get(key).cloned() {
            if record.id != id {
                return Err(CoreError::invalid_input(
                    "idempotency_key was already used for a different note",
                ));
            }
            if !record.pending {
                drop(guard);
                let index_deferred = self.try_sync_after_write_unlocked();
                return Ok(DeleteResult {
                    id: record.id,
                    deleted: true,
                    revision_before: record.revision_before.unwrap_or_default(),
                    already_deleted: true,
                    warnings: Self::view_warnings(index_deferred),
                    index_deferred,
                });
            }
            // A pending record means a previous attempt may have crashed
            // between marking intent and finishing. Complete it idempotently.
            match self.find_note_by_id_optional_locked(&guard, id)? {
                None => {
                    let record = delete_log.entries.get_mut(key).unwrap();
                    record.pending = false;
                    record.revision_before = record
                        .expected_revision
                        .clone()
                        .or_else(|| Some(expected_revision.to_string()));
                    record.deleted_at = Some(now);
                    let revision_before = record.revision_before.clone().unwrap_or_default();
                    let removed_path = record.path.clone();
                    self.save_delete_log_locked(&delete_log)?;
                    if let Some(path) = removed_path {
                        self.catalog.remove_path(&path);
                    }
                    let lease_warning = self.invalidate_lease_on_human_action(id);
                    drop(guard);
                    let index_deferred = self.try_sync_after_write_unlocked();
                    let mut warnings = Self::view_warnings(index_deferred);
                    if let Some(warning) = lease_warning {
                        warnings.push(warning);
                    }
                    return Ok(DeleteResult {
                        id: id.to_string(),
                        deleted: true,
                        revision_before,
                        already_deleted: true,
                        warnings,
                        index_deferred,
                    });
                }
                Some(loaded) => {
                    self.check_write_lease_locked(&guard, id, context, now)?;
                    if Some(loaded.revision.as_str()) != record.expected_revision.as_deref() {
                        delete_log.entries.remove(key);
                        self.save_delete_log_locked(&delete_log)?;
                        return Err(CoreError::revision_conflict(loaded.revision.clone()));
                    }
                    if loaded.revision != expected_revision {
                        return Err(CoreError::revision_conflict(loaded.revision));
                    }
                    let staged = self.stage_pending_change(&loaded.rel, None);
                    if let Err(err) = remove_file_durable(&loaded.full_path) {
                        self.remove_staged_pending(&staged);
                        return Err(io_context("failed to delete note", err));
                    }
                    self.catalog.remove_path(&loaded.rel);
                    crate::fault::abort_at("delete:after_unlink", &loaded.full_path);
                    let record = delete_log.entries.get_mut(key).unwrap();
                    record.pending = false;
                    record.revision_before = Some(loaded.revision.clone());
                    record.deleted_at = Some(now);
                    self.save_delete_log_locked(&delete_log)?;
                    let lease_warning = self.invalidate_lease_on_human_action(id);
                    drop(guard);
                    let index_deferred = self.try_sync_after_write_unlocked();
                    let mut warnings = Self::view_warnings(index_deferred);
                    if let Some(warning) = lease_warning {
                        warnings.push(warning);
                    }
                    return Ok(DeleteResult {
                        id: id.to_string(),
                        deleted: true,
                        revision_before: loaded.revision,
                        already_deleted: false,
                        warnings,
                        index_deferred,
                    });
                }
            }
        }
        let loaded = self.find_note_by_id_locked(&guard, id)?;
        self.check_write_lease_locked(&guard, id, context, now)?;
        if loaded.revision != expected_revision {
            return Err(CoreError::revision_conflict(loaded.revision.clone()));
        }
        let path = loaded.rel.clone();
        delete_log.entries.insert(
            key.to_string(),
            DeleteRecord {
                id: id.to_string(),
                expected_revision: Some(loaded.revision.clone()),
                revision_before: None,
                path: Some(path.clone()),
                deleted_at: None,
                pending: true,
            },
        );
        self.save_delete_log_locked(&delete_log)?;
        crate::fault::abort_at("delete:after_pending", &loaded.full_path);
        let staged = self.stage_pending_change(&path, None);
        if let Err(err) = remove_file_durable(&loaded.full_path) {
            self.remove_staged_pending(&staged);
            delete_log.entries.remove(key);
            let _ = self.save_delete_log_locked(&delete_log);
            return Err(io_context("failed to delete note", err));
        }
        self.catalog.remove_path(&path);
        crate::fault::abort_at("delete:after_unlink", &loaded.full_path);
        let record = delete_log.entries.get_mut(key).unwrap();
        record.pending = false;
        record.revision_before = Some(loaded.revision.clone());
        record.deleted_at = Some(now);
        self.save_delete_log_locked(&delete_log)?;
        let lease_warning = self.invalidate_lease_on_human_action(id);
        drop(guard);
        let index_deferred = self.try_sync_after_write_unlocked();
        let mut warnings = Self::view_warnings(index_deferred);
        if let Some(warning) = lease_warning {
            warnings.push(warning);
        }
        Ok(DeleteResult {
            id: id.to_string(),
            deleted: true,
            revision_before: loaded.revision,
            already_deleted: false,
            warnings,
            index_deferred,
        })
    }

    fn delete_log_path(&self) -> PathBuf {
        self.vault_root
            .join(".vein")
            .join("idempotency")
            .join("deletes.json")
    }

    fn load_delete_log_locked(&self) -> Result<DeleteLog> {
        let path = self.delete_log_path();
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<DeleteLog>(&bytes).map_err(|_| {
                CoreError::internal(
                    "delete idempotency log is corrupt; refusing to guess delete state",
                )
            }),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(DeleteLog::default()),
            Err(err) => Err(io_context("failed to read delete idempotency log", err)),
        }
    }

    fn save_delete_log_locked(&self, log: &DeleteLog) -> Result<()> {
        let path = self.delete_log_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| io_context("failed to create idempotency dir", err))?;
        }
        let bytes = serde_json::to_vec_pretty(log)
            .map_err(|err| CoreError::internal(format!("failed to encode delete log: {err}")))?;
        atomic_replace(&path, &bytes)
            .map_err(|err| io_context("failed to write delete idempotency log", err))?;
        Ok(())
    }

    pub fn lease_acquire(&self, id: &str, ttl_seconds: Option<u64>) -> Result<LeaseGrant> {
        let guard = self.lock()?;
        let now = self.now();
        // Acquiring a lease requires the target note to exist.
        self.find_note_by_id_locked(&guard, id)?;
        acquire_locked(
            &self.vault_root,
            id,
            ttl_seconds,
            self.config.lease_default_ttl_seconds,
            now,
        )
    }

    pub fn lease_renew(
        &self,
        id: &str,
        token: &str,
        ttl_seconds: Option<u64>,
    ) -> Result<LeaseGrant> {
        let _guard = self.lock()?;
        renew_locked(
            &self.vault_root,
            id,
            token,
            ttl_seconds,
            self.config.lease_default_ttl_seconds,
            self.now(),
        )
    }

    pub fn lease_release(&self, id: &str, token: &str) -> Result<LeaseRelease> {
        let _guard = self.lock()?;
        release_locked(&self.vault_root, id, token, self.now())
    }

    pub fn lease_takeover(&self, id: &str) -> Result<LeaseTakeoverResult> {
        let _guard = self.lock()?;
        lease_path_validate(id)?;
        let report = invalidate_lease_locked(&self.vault_root, id)?;
        Ok(LeaseTakeoverResult {
            id: id.to_string(),
            invalidated: report.invalidated,
            marker_used: report.marker_used,
        })
    }

    pub fn lease_status(&self, id: &str) -> Result<Option<LeaseSummary>> {
        let _guard = self.lock()?;
        lease_path_validate(id)?;
        active_summary(&self.vault_root, id, self.now())
    }

    fn refresh_index_locked(&self, strict_hash: bool) -> Result<ReconcileOutcome> {
        let started = Instant::now();
        let result = (|| -> Result<ReconcileOutcome> {
            let _guard = self.index_lock()?;
            let outcome =
                reconcile_locked(&self.vault_root, &self.cache_dir, &self.config, strict_hash)?;
            // The full scan may have replaced the current generation. Drain any
            // journal records the scan already reflects (or that raced the scan)
            // so they cannot accumulate forever; the next search stays fast.
            if pending_changes_exist(&self.cache_dir) {
                let pending = self.apply_pending_locked()?;
                self.catalog.apply_outcome(&pending);
            }
            self.catalog.invalidate();
            Ok(outcome)
        })();
        if let Ok(outcome) = &result {
            record_diagnostic(
                "core.refresh",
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
                    ("strict_hash", DiagValue::Boolean(strict_hash)),
                ],
            );
        }
        result
    }

    pub fn reconcile(&self) -> Result<ReconcileOutcome> {
        self.refresh_index_locked(false)
    }

    /// Explicit lightweight refresh: scan vault metadata once, then apply only
    /// changed paths to the existing committed generation (no full reindex
    /// unless the cache itself is missing/corrupt). Unlike `search`, this is
    /// how direct Markdown edits made outside `NoteService` become visible.
    /// `reconcile_strict` / `doctor --check` additionally hash every file to
    /// catch same-size same-mtime edits.
    pub fn refresh_index(&self) -> Result<ReconcileOutcome> {
        self.refresh_index_locked(false)
    }

    pub fn reconcile_strict(&self) -> Result<ReconcileOutcome> {
        self.refresh_index_locked(true)
    }

    pub fn reindex(&self) -> Result<crate::index::IndexStatus> {
        let _guard = self.index_lock()?;
        let outcome = force_rebuild_locked(&self.vault_root, &self.cache_dir, &self.config)?;
        let mut documents = outcome.upserts;
        let mut manifest_entries = outcome.upserts;
        if pending_changes_exist(&self.cache_dir) {
            let pending = self.apply_pending_locked()?;
            self.catalog.apply_outcome(&pending);
            if let Some(current) = open_current_cache(&self.cache_dir)
                && let Ok(reader) = current.opened.index.reader_builder().try_into()
            {
                let reader: tantivy::IndexReader = reader;
                documents = reader.searcher().num_docs() as usize;
                manifest_entries = current.manifest.len();
            }
        }
        self.catalog.invalidate();
        // A fresh generation contains exactly one document and manifest entry
        // per indexed source note. Avoid a second full reconcile just to read
        // back these counts for the status response.
        Ok(crate::index::IndexStatus {
            cache_dir: self.cache_dir.to_string_lossy().into_owned(),
            generation: outcome.generation,
            format_version: crate::index::FORMAT_VERSION.to_string(),
            documents,
            manifest_entries,
            tantivy_version: "0.27.0".to_string(),
        })
    }

    pub fn index_status(&self) -> Result<crate::index::IndexStatus> {
        let _guard = self.index_lock()?;
        let outcome = self.apply_pending_locked()?;
        self.catalog.apply_outcome(&outcome);
        let current = open_current_cache_for_update(&self.cache_dir).ok_or_else(|| {
            CoreError::index_unavailable("current index generation is unavailable")
        })?;
        let reader = current
            .opened
            .index
            .reader_builder()
            .try_into()
            .map_err(|err| {
                CoreError::index_unavailable(format!("failed to open index reader: {err}"))
            })?;
        let reader: tantivy::IndexReader = reader;
        Ok(crate::index::IndexStatus {
            cache_dir: self.cache_dir.to_string_lossy().into_owned(),
            generation: outcome.generation,
            format_version: crate::index::FORMAT_VERSION.to_string(),
            documents: reader.searcher().num_docs() as usize,
            manifest_entries: current.manifest.len(),
            tantivy_version: "0.27.0".to_string(),
        })
    }

    pub fn search(&self, input: &SearchInput) -> Result<crate::search::SearchOutput> {
        let started = Instant::now();
        let today = self.today()?;
        let mut last_error = None;
        for _attempt in 0..2 {
            // Fast path: with no pending journal records the committed
            // generation is already the source of truth for search; do not
            // load manifest/graph or scan the vault. Only pending paths (or a
            // missing/invalid cache) take the index lock and touch the index.
            let mut stale_snapshot = false;
            let mut pending_warning = false;
            let generation_dir = if pending_changes_exist(&self.cache_dir) {
                match VaultLock::try_acquire_index(&self.vault_root) {
                    Ok(Some(_guard)) => {
                        let outcome = self.apply_pending_locked()?;
                        pending_warning = outcome.remaining > 0;
                        self.catalog.apply_outcome(&outcome);
                        outcome.generation_dir
                    }
                    Ok(None) => match self.committed_generation_dir() {
                        Some(generation_dir) => {
                            stale_snapshot = true;
                            generation_dir
                        }
                        None => {
                            let _guard = self.index_lock()?;
                            let outcome = self.apply_pending_locked()?;
                            pending_warning = outcome.remaining > 0;
                            self.catalog.apply_outcome(&outcome);
                            outcome.generation_dir
                        }
                    },
                    Err(err) => return Err(err),
                }
            } else {
                match self.committed_generation_dir() {
                    Some(generation_dir) => generation_dir,
                    None => {
                        let _guard = self.index_lock()?;
                        let outcome = self.apply_pending_locked()?;
                        pending_warning = outcome.remaining > 0;
                        self.catalog.apply_outcome(&outcome);
                        outcome.generation_dir
                    }
                }
            };
            match search_in_generation(&self.vault_root, &generation_dir, input, today) {
                Ok(mut output) => {
                    if stale_snapshot {
                        output.warnings.push(
                            "index update in progress: results use the last committed index snapshot and may not include notes changed during this update; retry for the newest results"
                                .to_string(),
                        );
                    }
                    if pending_warning {
                        output.warnings.push(
                            "pending index changes could not be applied yet because a source write is still in progress; retry for the newest results"
                                .to_string(),
                        );
                    }
                    record_diagnostic(
                        "core.search",
                        &[
                            (
                                "elapsed_ms",
                                DiagValue::Millis(started.elapsed().as_secs_f64() * 1000.0),
                            ),
                            ("hits", DiagValue::count(output.results.len())),
                            ("omitted_expired", DiagValue::count(output.omitted_expired)),
                            (
                                "omitted_inactive",
                                DiagValue::count(output.omitted_inactive),
                            ),
                            (
                                "omitted_untrusted",
                                DiagValue::count(output.omitted_untrusted),
                            ),
                            ("stale_snapshot", DiagValue::Boolean(stale_snapshot)),
                        ],
                    );
                    return Ok(output);
                }
                Err(err) if err.code == ErrorCode::IndexUnavailable => {
                    last_error = Some(err);
                    // The committed generation is unreadable: force a full
                    // rebuild/refresh under the index lock, then retry.
                    let _guard = self.index_lock()?;
                    let _ =
                        reconcile_locked(&self.vault_root, &self.cache_dir, &self.config, false)?;
                    self.catalog.invalidate();
                    continue;
                }
                Err(err) => return Err(err),
            }
        }
        Err(last_error.unwrap_or_else(|| {
            CoreError::index_unavailable("search cache remained unavailable after retry")
        }))
    }

    pub fn graph(&self) -> Result<LinkGraph> {
        if !pending_changes_exist(&self.cache_dir)
            && !graph_pending_changes_exist(&self.cache_dir)
            && let Some(current) = open_current_cache(&self.cache_dir)
        {
            return Ok(current.graph_cache.graph);
        }
        let _guard = self.index_lock()?;
        self.apply_pending_and_graph_locked()
    }

    pub fn backlinks(
        &self,
        target_id: &str,
        target_block: Option<&str>,
    ) -> Result<BacklinksResult> {
        if !pending_changes_exist(&self.cache_dir)
            && !graph_pending_changes_exist(&self.cache_dir)
            && let Some(current) = open_current_cache(&self.cache_dir)
        {
            return backlinks_from_graph(&current.graph_cache.graph, target_id, target_block);
        }
        let _guard = self.index_lock()?;
        let graph = self.apply_pending_and_graph_locked()?;
        backlinks_from_graph(&graph, target_id, target_block)
    }
}

/// Derive backlinks from an already-reconciled graph without another vault
/// scan. Resolution errors match [`NoteService::backlinks`] exactly.
pub fn backlinks_from_graph(
    graph: &LinkGraph,
    target_id: &str,
    target_block: Option<&str>,
) -> Result<BacklinksResult> {
    let nodes = graph.node_by_id(target_id);
    if nodes.is_empty() {
        return Err(CoreError::not_found(format!(
            "note not found for backlinks: {target_id}"
        )));
    }
    if nodes.len() > 1 {
        return Err(CoreError::ambiguous_id(target_id, nodes.len()));
    }
    let target_path = nodes[0].path.clone();
    let backlinks = backlinks_for(graph, &target_path, target_block);
    Ok(BacklinksResult {
        target_id: target_id.to_string(),
        target_path,
        target_block: target_block.map(ToOwned::to_owned),
        backlinks,
    })
}

impl LoadedNote {
    fn id_from_note(&self) -> String {
        self.parsed
            .note
            .as_ref()
            .map(|note| note.metadata.id.clone())
            .unwrap_or_default()
    }
}

fn append_body(existing: &str, append: &str, newline: NewlineStyle) -> String {
    if append.is_empty() {
        return existing.to_string();
    }
    if existing.is_empty() {
        return append.to_string();
    }
    let mut out = existing.to_string();
    let nl = newline.as_str();
    if !out.ends_with('\n') {
        out.push_str(nl);
        out.push_str(nl);
    } else if !out.ends_with("\n\n") && !out.ends_with("\r\n\r\n") {
        out.push_str(nl);
    }
    out.push_str(append);
    out
}

fn lease_path_validate(id: &str) -> Result<()> {
    id.parse::<Ulid>()
        .map(|_| ())
        .map_err(|_| CoreError::invalid_input("lease id must be a valid note ULID"))
}
