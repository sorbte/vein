//! Validated in-memory lookup from note id to its vault-relative path.
//!
//! `read_by_id` and write-side id lookups used to read and parse every
//! Markdown note on every call. For a large vault that is far more expensive
//! than the single file actually needed. This cache keeps the parsed id of
//! each file keyed by its size and mtime. Every lookup still scans vault
//! metadata (a single native directory walk on Windows), then:
//!
//! - if no registered note changed, only the requested file is read;
//! - if files were added, removed or changed, only those files are re-read
//!   and the in-memory mapping is updated incrementally;
//! - every candidate is read from disk and its parsed id re-checked before it
//!   is returned, so a stale cached mapping can never return another note;
//! - a stale candidate triggers cache invalidation and a fresh rebuild, and a
//!   persistently racing vault falls back to an uncached full scan.
//!
//! The cache is derived data, not an authority: source files remain the only
//! persisted copies. It is shared by all clones of one `NoteService`; other
//! processes simply maintain their own snapshot, validated against the disk
//! on each lookup. As with index reconciliation, a same-size edit that also
//! restores the previous mtime is indistinguishable from an unchanged file
//! until the content itself is re-read (the candidate read for a hit does
//! re-read that note).

use std::collections::{BTreeMap, HashMap};
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Arc, RwLock};

use crate::config::VaultConfig;
use crate::error::{CoreError, Result, io_context};
use crate::index::{
    PendingOutcome, load_manifest, manifest_meta_valid, manifest_stamp, pending_records,
    read_current_generation,
};
use crate::path_safety::normalize_note_rel_path;
use crate::store::{LoadedNote, enumerate_note_paths, load_note_unchecked, scan_note_files};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    size: u64,
    mtime_ns: i128,
}

#[derive(Debug, Clone)]
struct CachedNote {
    stamp: FileStamp,
    id: Option<String>,
}

#[derive(Debug, Default)]
struct IdSnapshot {
    entries: BTreeMap<String, CachedNote>,
    paths_by_id: HashMap<String, Vec<String>>,
}

impl IdSnapshot {
    fn from_entries(entries: BTreeMap<String, CachedNote>) -> Self {
        let mut paths_by_id: HashMap<String, Vec<String>> = HashMap::new();
        for (rel, note) in &entries {
            if let Some(id) = &note.id {
                paths_by_id.entry(id.clone()).or_default().push(rel.clone());
            }
        }
        Self {
            entries,
            paths_by_id,
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct IdPathCache {
    snapshot: RwLock<Option<Arc<IdSnapshot>>>,
}

impl IdPathCache {
    /// Locate a note by its stable frontmatter id. A miss is answered from the
    /// validated snapshot; a hit is always confirmed against the file on disk.
    pub(crate) fn find_by_id(
        &self,
        vault_root: &Path,
        config: &VaultConfig,
        id: &str,
    ) -> Result<LoadedNote> {
        // A candidate whose on-disk id no longer matches the snapshot means
        // another process changed the vault between metadata scan and read.
        // Invalidate and rebuild; only a vault that keeps racing through three
        // attempts falls back to the uncached scan below.
        for _attempt in 0..3 {
            let snapshot = self.refresh(vault_root, config)?;
            let paths = snapshot.paths_by_id.get(id).cloned().unwrap_or_default();
            if paths.is_empty() {
                return Err(CoreError::not_found(format!("note not found: {id}")));
            }
            let mut stale = false;
            let mut matches = Vec::with_capacity(paths.len());
            for rel in &paths {
                match load_note_unchecked(vault_root, rel) {
                    Ok(loaded) => {
                        let actual = loaded
                            .parsed
                            .note
                            .as_ref()
                            .map(|note| note.metadata.id.as_str());
                        if actual == Some(id) {
                            matches.push(loaded);
                        } else {
                            stale = true;
                            break;
                        }
                    }
                    Err(err) if err.kind() == ErrorKind::NotFound => {
                        stale = true;
                        break;
                    }
                    Err(err) => {
                        return Err(io_context("failed to read note while locating id", err));
                    }
                }
            }
            if stale {
                self.invalidate_if(&snapshot);
                continue;
            }
            return match matches.len() {
                0 => Err(CoreError::not_found(format!("note not found: {id}"))),
                1 => Ok(matches.remove(0)),
                count => Err(CoreError::ambiguous_id(id, count)),
            };
        }
        scan_by_id_uncached(vault_root, config, id)
    }

    /// Bring the snapshot in line with a metadata scan. Unchanged notes keep
    /// their cached parsed id; only new or changed files are read; removed
    /// paths disappear from the mapping.
    fn refresh(&self, vault_root: &Path, config: &VaultConfig) -> Result<Arc<IdSnapshot>> {
        let previous = self
            .snapshot
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let scanned = scan_note_files(vault_root, config)?;
        let Some(base) = previous else {
            return self.build_from_scanned(vault_root, scanned);
        };

        let mut entries = BTreeMap::new();
        let mut changed = Vec::new();
        for note in scanned {
            let unchanged = base.entries.get(&note.rel).is_some_and(|cached| {
                cached.stamp.size == note.stat.size && cached.stamp.mtime_ns == note.stat.mtime_ns
            });
            if unchanged {
                if let Some(cached) = base.entries.get(&note.rel) {
                    entries.insert(note.rel, cached.clone());
                }
            } else {
                changed.push(note);
            }
        }
        if changed.is_empty() && entries.len() == base.entries.len() {
            return Ok(base);
        }
        for note in changed {
            let loaded = match load_note_unchecked(vault_root, &note.rel) {
                Ok(loaded) => loaded,
                Err(err) if err.kind() == ErrorKind::NotFound => continue,
                Err(err) => {
                    return Err(io_context("failed to read note while locating id", err));
                }
            };
            entries.insert(
                note.rel,
                CachedNote {
                    stamp: FileStamp {
                        size: note.stat.size,
                        mtime_ns: note.stat.mtime_ns,
                    },
                    id: loaded
                        .parsed
                        .note
                        .as_ref()
                        .map(|note| note.metadata.id.clone()),
                },
            );
        }
        let snapshot = Arc::new(IdSnapshot::from_entries(entries));
        self.store(snapshot.clone());
        Ok(snapshot)
    }

    fn build_from_scanned(
        &self,
        vault_root: &Path,
        scanned: Vec<crate::store::ScannedNote>,
    ) -> Result<Arc<IdSnapshot>> {
        let mut entries = BTreeMap::new();
        for note in scanned {
            let loaded = match load_note_unchecked(vault_root, &note.rel) {
                Ok(loaded) => loaded,
                Err(err) if err.kind() == ErrorKind::NotFound => continue,
                Err(err) => {
                    return Err(io_context("failed to read note while locating id", err));
                }
            };
            entries.insert(
                note.rel,
                CachedNote {
                    stamp: FileStamp {
                        size: note.stat.size,
                        mtime_ns: note.stat.mtime_ns,
                    },
                    id: loaded
                        .parsed
                        .note
                        .as_ref()
                        .map(|note| note.metadata.id.clone()),
                },
            );
        }
        let snapshot = Arc::new(IdSnapshot::from_entries(entries));
        self.store(snapshot.clone());
        Ok(snapshot)
    }

    fn store(&self, snapshot: Arc<IdSnapshot>) {
        *self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(snapshot);
    }

    /// Drop only the snapshot this lookup used, never a newer concurrent one.
    fn invalidate_if(&self, stale: &Arc<IdSnapshot>) {
        let mut current = self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if current
            .as_ref()
            .is_some_and(|snapshot| Arc::ptr_eq(snapshot, stale))
        {
            *current = None;
        }
    }
}

/// Manifest-backed derived catalog for write-side id/idempotency lookups.
///
/// It is a read-mostly snapshot of `manifest.json` plus the overlay of
/// service writes recorded in the pending journal. The on-disk Markdown is
/// still authoritative: every candidate returned from the catalog is read and
/// re-checked before use, and any cache absence, damage, legacy manifest or
/// stale candidate falls back to the validated full scan in `IdPathCache`.
#[derive(Debug, Clone)]
pub(crate) struct CatalogEntry {
    id: Option<String>,
    request_id: Option<String>,
}

#[derive(Debug, Default, Clone)]
pub(crate) struct CatalogSnapshot {
    generation: Option<String>,
    manifest_stamp: Option<(u64, i128)>,
    manifest_complete: bool,
    entries: BTreeMap<String, CatalogEntry>,
    paths_by_id: HashMap<String, Vec<String>>,
    paths_by_request_id: HashMap<String, Vec<String>>,
}

impl CatalogSnapshot {
    fn remove_path(&mut self, path: &str) {
        let Some(entry) = self.entries.remove(path) else {
            return;
        };
        if let Some(id) = entry.id
            && let Some(paths) = self.paths_by_id.get_mut(&id)
        {
            paths.retain(|candidate| candidate != path);
            if paths.is_empty() {
                self.paths_by_id.remove(&id);
            }
        }
        if let Some(request_id) = entry.request_id
            && let Some(paths) = self.paths_by_request_id.get_mut(&request_id)
        {
            paths.retain(|candidate| candidate != path);
            if paths.is_empty() {
                self.paths_by_request_id.remove(&request_id);
            }
        }
    }

    fn insert_entry(&mut self, path: String, entry: CatalogEntry) {
        self.remove_path(&path);
        if let Some(id) = &entry.id {
            self.paths_by_id
                .entry(id.clone())
                .or_default()
                .push(path.clone());
        }
        if let Some(request_id) = &entry.request_id {
            self.paths_by_request_id
                .entry(request_id.clone())
                .or_default()
                .push(path.clone());
        }
        self.entries.insert(path, entry);
    }

    pub(crate) fn paths_for_request_id(&self, request_id: &str) -> Option<&Vec<String>> {
        self.paths_by_request_id.get(request_id)
    }

    pub(crate) fn has_id(&self, id: &str) -> bool {
        self.paths_by_id.contains_key(id)
    }

    pub(crate) fn request_ids_complete(&self) -> bool {
        self.manifest_complete
    }
}

#[derive(Debug, Default)]
pub(crate) struct ManifestCatalog {
    snapshot: RwLock<Option<Arc<CatalogSnapshot>>>,
}

impl ManifestCatalog {
    fn store(&self, snapshot: Option<Arc<CatalogSnapshot>>) {
        *self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = snapshot;
    }

    pub(crate) fn invalidate(&self) {
        self.store(None);
    }

    /// Load or reuse the derived catalog for the current cache generation.
    /// Pending change paths are read directly so a write committed by another
    /// process is visible before the indexer has consumed its journal record.
    pub(crate) fn refresh(
        &self,
        vault_root: &Path,
        cache_dir: &Path,
    ) -> Result<Option<Arc<CatalogSnapshot>>> {
        let pending = pending_records(cache_dir)?;
        let current_generation = read_current_generation(cache_dir);
        let stamp = current_generation
            .as_ref()
            .and_then(|generation| manifest_stamp(&cache_dir.join(generation)));
        let existing = self
            .snapshot
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let reusable = existing.filter(|snapshot| {
            current_generation.is_some()
                && snapshot.generation == current_generation
                && snapshot.manifest_stamp == stamp
        });
        if pending.is_empty()
            && let Some(snapshot) = reusable
        {
            return Ok(Some(snapshot));
        }

        let mut snapshot = match reusable {
            Some(snapshot) => snapshot,
            None => {
                let Some(generation) = current_generation.clone() else {
                    self.store(None);
                    return Ok(None);
                };
                let generation_dir = cache_dir.join(&generation);
                if !generation_dir.is_dir() {
                    self.store(None);
                    return Ok(None);
                }
                let complete = manifest_meta_valid(&generation_dir);
                let Some(manifest) = load_manifest(&generation_dir) else {
                    self.store(None);
                    return Ok(None);
                };
                let mut built = CatalogSnapshot {
                    generation: Some(generation),
                    manifest_stamp: stamp,
                    manifest_complete: complete,
                    ..CatalogSnapshot::default()
                };
                for (path, entry) in manifest {
                    built.insert_entry(
                        path,
                        CatalogEntry {
                            id: entry.id,
                            request_id: entry.request_id,
                        },
                    );
                }
                Arc::new(built)
            }
        };

        if !pending.is_empty() {
            let mut unique: Vec<String> = pending
                .into_iter()
                .map(|record| record.change.path)
                .collect();
            unique.sort();
            unique.dedup();
            let snapshot_mut = Arc::make_mut(&mut snapshot);
            for path in unique {
                let normalized = normalize_note_rel_path(&path).map_err(|_| {
                    CoreError::internal("pending index change contains an invalid note path")
                })?;
                if normalized != path {
                    return Err(CoreError::internal(
                        "pending index change contains a non-canonical note path",
                    ));
                }
                snapshot_mut.remove_path(&path);
                match load_note_unchecked(vault_root, &path) {
                    Ok(loaded) => {
                        let (id, request_id) = match &loaded.parsed.note {
                            Some(note) => (
                                Some(note.metadata.id.clone()),
                                note.metadata.request_id.clone(),
                            ),
                            None => (None, None),
                        };
                        snapshot_mut.insert_entry(path, CatalogEntry { id, request_id });
                    }
                    Err(err) if err.kind() == ErrorKind::NotFound => {}
                    Err(err) => {
                        return Err(io_context("failed to read pending catalog path", err));
                    }
                }
            }
        }
        self.store(Some(snapshot.clone()));
        Ok(Some(snapshot))
    }

    pub(crate) fn upsert_path(&self, path: &str, id: Option<String>, request_id: Option<String>) {
        let mut guard = self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(snapshot) = guard.as_mut() else {
            return;
        };
        Arc::make_mut(snapshot).insert_entry(path.to_string(), CatalogEntry { id, request_id });
    }

    pub(crate) fn remove_path(&self, path: &str) {
        let mut guard = self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(snapshot) = guard.as_mut() else {
            return;
        };
        Arc::make_mut(snapshot).remove_path(path);
    }

    pub(crate) fn move_path(
        &self,
        old_path: &str,
        new_path: &str,
        id: Option<String>,
        request_id: Option<String>,
    ) {
        let mut guard = self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(snapshot) = guard.as_mut() else {
            return;
        };
        let snapshot = Arc::make_mut(snapshot);
        snapshot.remove_path(old_path);
        snapshot.insert_entry(new_path.to_string(), CatalogEntry { id, request_id });
    }

    /// Fold a pending apply outcome into the in-memory catalog. A rebuilt
    /// generation has a new manifest that this snapshot was not built from,
    /// so the snapshot is dropped and reloaded on the next lookup.
    pub(crate) fn apply_outcome(&self, outcome: &PendingOutcome) {
        if outcome.rebuilt {
            self.invalidate();
            return;
        }
        let mut guard = self
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(snapshot) = guard.as_mut() else {
            return;
        };
        let snapshot = Arc::make_mut(snapshot);
        if snapshot.generation.as_deref() != Some(outcome.generation.as_str()) {
            *guard = None;
            return;
        }
        for entry in &outcome.applied {
            if entry.removed {
                snapshot.remove_path(&entry.path);
            } else {
                snapshot.insert_entry(
                    entry.path.clone(),
                    CatalogEntry {
                        id: entry.id.clone(),
                        request_id: entry.request_id.clone(),
                    },
                );
            }
        }
        if outcome.manifest_stamp.is_some() {
            snapshot.manifest_stamp = outcome.manifest_stamp;
        }
    }
}

/// The original full scan, kept for the rare case where the vault keeps
/// changing while a candidate is being verified. It also counts duplicate ids
/// and returns `AMBIGUOUS_ID` exactly like the cached path.
fn scan_by_id_uncached(vault_root: &Path, config: &VaultConfig, id: &str) -> Result<LoadedNote> {
    let paths = enumerate_note_paths(vault_root, config)?;
    let mut matches = Vec::new();
    for rel in paths {
        let loaded = match load_note_unchecked(vault_root, &rel) {
            Ok(loaded) => loaded,
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            Err(err) => return Err(io_context("failed to read note while locating id", err)),
        };
        if loaded
            .parsed
            .note
            .as_ref()
            .is_some_and(|note| note.metadata.id == id)
        {
            matches.push(loaded);
        }
    }
    match matches.len() {
        0 => Err(CoreError::not_found(format!("note not found: {id}"))),
        1 => Ok(matches.remove(0)),
        count => Err(CoreError::ambiguous_id(id, count)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Actor, CreateInput};
    use crate::service::NoteService;
    use std::fs;
    use std::sync::Arc;

    fn open_vault() -> (tempfile::TempDir, NoteService) {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        let cache = temp.path().join("cache");
        NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
        let note = NoteService::open_system(&vault, Some(cache)).unwrap();
        (temp, note)
    }

    fn cache() -> IdPathCache {
        IdPathCache::default()
    }

    fn create(note: &NoteService, title: &str, body: &str) -> (String, String) {
        let created = note
            .create(
                CreateInput {
                    title: title.to_string(),
                    body: body.to_string(),
                    ..CreateInput::default()
                },
                Actor::Ai,
            )
            .unwrap();
        (created.note.id, created.note.path)
    }

    #[test]
    fn unchanged_refresh_reuses_snapshot_and_changed_refresh_rebuilds() {
        let (_temp, note) = open_vault();
        let (first, _) = create(&note, "First", "one");
        let (second, _) = create(&note, "Second", "two");
        let cache = cache();
        let snapshot = cache.refresh(&note.vault_root, &note.config).unwrap();
        let reused = cache.refresh(&note.vault_root, &note.config).unwrap();
        assert!(Arc::ptr_eq(&snapshot, &reused));
        assert_eq!(
            snapshot.paths_by_id.get(&first).map(Vec::len),
            Some(1),
            "both managed notes must be indexed"
        );
        assert_eq!(snapshot.paths_by_id.get(&second).map(Vec::len), Some(1));

        let second_path = note.read_by_id(&second).unwrap().path;
        let full = note.vault_root.join(&second_path);
        let raw = fs::read_to_string(&full).unwrap();
        fs::write(&full, raw.replace("two", "three")).unwrap();
        let refreshed = cache.refresh(&note.vault_root, &note.config).unwrap();
        assert!(!Arc::ptr_eq(&snapshot, &refreshed));
        assert_eq!(refreshed.paths_by_id.get(&first).map(Vec::len), Some(1));
        let loaded = cache
            .find_by_id(&note.vault_root, &note.config, &first)
            .unwrap();
        assert_eq!(
            loaded
                .parsed
                .note
                .as_ref()
                .map(|note| note.metadata.id.as_str()),
            Some(first.as_str())
        );
    }

    #[test]
    fn added_duplicate_ids_are_surfaced_and_removed_duplicates_expire() {
        let (_temp, note) = open_vault();
        let (id, path) = create(&note, "Original", "body");
        let cache = cache();
        assert_eq!(
            cache
                .find_by_id(&note.vault_root, &note.config, &id)
                .unwrap()
                .rel,
            path
        );
        let source = note.vault_root.join(&path);
        let copy = note.vault_root.join("notes/copy.md");
        fs::copy(&source, &copy).unwrap();
        let ambiguous = cache
            .find_by_id(&note.vault_root, &note.config, &id)
            .unwrap_err();
        assert_eq!(ambiguous.code, crate::ErrorCode::AmbiguousId);

        fs::remove_file(&copy).unwrap();
        assert_eq!(
            cache
                .find_by_id(&note.vault_root, &note.config, &id)
                .unwrap()
                .rel,
            path
        );
    }

    #[test]
    fn external_rename_and_delete_are_reflected() {
        let (_temp, note) = open_vault();
        let (id, path) = create(&note, "Moving", "body");
        let cache = cache();
        assert_eq!(
            cache
                .find_by_id(&note.vault_root, &note.config, &id)
                .unwrap()
                .rel,
            path
        );
        let old = note.vault_root.join(&path);
        let new_rel = "notes/moved-externally.md";
        fs::rename(&old, note.vault_root.join(new_rel)).unwrap();
        assert_eq!(
            cache
                .find_by_id(&note.vault_root, &note.config, &id)
                .unwrap()
                .rel,
            new_rel
        );
        fs::remove_file(note.vault_root.join(new_rel)).unwrap();
        let missing = cache
            .find_by_id(&note.vault_root, &note.config, &id)
            .unwrap_err();
        assert_eq!(missing.code, crate::ErrorCode::NotFound);
    }

    #[test]
    fn stale_cached_candidate_is_verified_against_the_file() {
        let (_temp, note) = open_vault();
        let (id, path) = create(&note, "Stale", "body");
        let cache = cache();
        cache
            .find_by_id(&note.vault_root, &note.config, &id)
            .unwrap();
        let full = note.vault_root.join(&path);
        let raw = fs::read_to_string(&full).unwrap();
        let old_mtime = fs::metadata(&full).unwrap().modified().unwrap();
        // Same-size edit with the mtime restored: metadata alone cannot tell
        // that the cached id is stale. Verification must read the candidate,
        // discover the mismatch, invalidate, and rebuild.
        let new_id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
        assert_eq!(id.len(), new_id.len());
        fs::write(&full, raw.replace(&id, new_id)).unwrap();
        let file = fs::OpenOptions::new().write(true).open(&full).unwrap();
        file.set_times(fs::FileTimes::new().set_modified(old_mtime))
            .unwrap();
        drop(file);
        let missing = cache
            .find_by_id(&note.vault_root, &note.config, &id)
            .unwrap_err();
        assert_eq!(missing.code, crate::ErrorCode::NotFound);
        assert_eq!(
            cache
                .find_by_id(&note.vault_root, &note.config, new_id)
                .unwrap()
                .rel,
            path
        );
    }
}
