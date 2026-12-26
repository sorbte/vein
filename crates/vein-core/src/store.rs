use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use walkdir::WalkDir;

use crate::config::VaultConfig;
use crate::error::{CoreError, Result, io_context};
use crate::links::{SourceDoc, build_source_doc};
use crate::markdown::{ParsedDocument, parse_document};
use crate::model::revision_of;
use crate::path_safety::{is_ignored_rel_path, rel_path_from, resolve_existing_note_path};
use crate::platform::{FileStat, stat_file};

#[derive(Debug, Clone)]
pub struct LoadedNote {
    pub rel: String,
    pub full_path: PathBuf,
    pub bytes: Vec<u8>,
    pub raw: String,
    pub utf8_valid: bool,
    pub revision: String,
    pub parsed: ParsedDocument,
}

/// One eligible Markdown note found during a vault scan, together with the
/// metadata snapshot used for manifest reconciliation.
#[derive(Debug, Clone)]
pub(crate) struct ScannedNote {
    pub rel: String,
    pub stat: FileStat,
}

impl LoadedNote {
    pub fn source_doc(&self) -> SourceDoc {
        build_source_doc_from_parsed(&self.rel, &self.parsed)
    }
}

pub fn build_source_doc_from_parsed(rel: &str, parsed: &ParsedDocument) -> SourceDoc {
    match &parsed.note {
        Some(note) => build_source_doc(
            rel,
            Some(note.metadata.id.clone()),
            &note.metadata.title,
            &note.metadata.aliases,
            &note.body,
            false,
        ),
        None => build_source_doc(rel, None, &parsed.title_fallback, &[], &parsed.body, true),
    }
}

pub fn decode_raw(bytes: &[u8]) -> (String, bool) {
    match String::from_utf8(bytes.to_vec()) {
        Ok(text) => (text, true),
        Err(err) => (String::from_utf8_lossy(err.as_bytes()).into_owned(), false),
    }
}

pub fn parse_bytes(rel: &str, bytes: &[u8]) -> (String, bool, ParsedDocument) {
    let (raw, utf8_valid) = decode_raw(bytes);
    let stem = rel
        .rsplit('/')
        .next()
        .unwrap_or(rel)
        .strip_suffix(".md")
        .or_else(|| rel.rsplit('/').next())
        .unwrap_or(rel);
    let mut parsed = parse_document(&raw, stem, bytes);
    if !utf8_valid {
        parsed.note = None;
        parsed.body = raw.clone();
        parsed.body_start = 0;
        parsed.issues.insert(0, "file is not valid UTF-8".into());
    }
    (raw, utf8_valid, parsed)
}

pub fn load_note_by_rel(vault_root: &Path, rel: &str) -> Result<LoadedNote> {
    let (normalized, full_path) = resolve_existing_note_path(vault_root, rel)?;
    let bytes = fs::read(&full_path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            CoreError::not_found(format!("note not found: {normalized}"))
        } else {
            io_context("failed to read note", err)
        }
    })?;
    let revision = revision_of(&bytes);
    let (raw, utf8_valid, parsed) = parse_bytes(&normalized, &bytes);
    Ok(LoadedNote {
        rel: normalized,
        full_path,
        bytes,
        raw,
        utf8_valid,
        revision,
        parsed,
    })
}

/// Read a vault note directly for an already-resolved path. Used during
/// reconcile under the vault lock, so path validation has already happened.
pub fn load_note_unchecked(vault_root: &Path, rel: &str) -> std::io::Result<LoadedNote> {
    let full_path = vault_root.join(rel);
    let bytes = fs::read(&full_path)?;
    let revision = revision_of(&bytes);
    let (raw, utf8_valid, parsed) = parse_bytes(rel, &bytes);
    Ok(LoadedNote {
        rel: rel.to_string(),
        full_path,
        bytes,
        raw,
        utf8_valid,
        revision,
        parsed,
    })
}

/// Enumerate eligible Markdown notes in deterministic vault-relative order.
pub fn enumerate_note_paths(vault_root: &Path, config: &VaultConfig) -> Result<Vec<String>> {
    let canonical_root = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    // Resolve each directory once instead of canonicalizing every note file.
    // Regular files in a verified directory cannot leave the vault through a
    // symlink (those entries are skipped above), while junctions/reparse-point
    // directories still resolve outside the root and are rejected.
    let mut safe_directories: HashMap<PathBuf, bool> = HashMap::new();
    let walker = WalkDir::new(vault_root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !(entry.file_type().is_dir() && name.starts_with('.'))
        });
    let mut paths = Vec::new();
    for entry in walker {
        let entry =
            entry.map_err(|err| CoreError::internal(format!("failed to scan vault: {err}")))?;
        if entry.depth() == 0 {
            continue;
        }
        let file_type = entry.file_type();
        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }
        let path = entry.path();
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !file_name.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        let Some(rel) = rel_path_from(vault_root, path) else {
            continue;
        };
        if is_ignored_rel_path(&rel, &config.ignored_paths) {
            continue;
        }
        let parent = path.parent().unwrap_or(vault_root);
        let safe = *safe_directories
            .entry(parent.to_path_buf())
            .or_insert_with(|| {
                fs::canonicalize(parent)
                    .map(|canonical| canonical.starts_with(&canonical_root))
                    .unwrap_or(false)
            });
        if !safe {
            continue;
        }
        paths.push(rel);
    }
    paths.sort();
    paths.dedup();
    Ok(paths)
}

/// Scan eligible Markdown notes with their filesystem metadata in one pass
/// where the platform supports it. Reconciliation uses this instead of
/// enumerating paths and then issuing a separate `stat` for every note.
pub(crate) fn scan_note_files(vault_root: &Path, config: &VaultConfig) -> Result<Vec<ScannedNote>> {
    #[cfg(windows)]
    {
        windows_scan::scan(vault_root, config)
    }
    #[cfg(not(windows))]
    {
        let mut scanned = Vec::new();
        for rel in enumerate_note_paths(vault_root, config)? {
            match stat_file(&vault_root.join(&rel)) {
                Ok(Some(stat)) => scanned.push(ScannedNote { rel, stat }),
                Ok(None) => {}
                Err(err) => return Err(io_context("failed to stat note", err)),
            }
        }
        Ok(scanned)
    }
}

#[cfg(windows)]
mod windows_scan {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    use windows_sys::Win32::Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FindClose, FindFirstFileW,
        FindNextFileW, WIN32_FIND_DATAW,
    };

    use super::*;

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn last_error_code() -> Option<i32> {
        std::io::Error::last_os_error().raw_os_error()
    }

    /// Convert a Windows FILETIME (100 ns ticks since 1601-01-01 UTC) to
    /// nanoseconds since the Unix epoch, matching `std::fs::Metadata`.
    fn filetime_to_unix_ns(low: u32, high: u32) -> i128 {
        const UNIX_EPOCH_FILETIME_TICKS: i128 = 116_444_736_000_000_000;
        let ticks = ((u64::from(high) << 32) | u64::from(low)) as i128;
        ((ticks - UNIX_EPOCH_FILETIME_TICKS) * 100).max(0)
    }

    fn name_from_raw(raw: &[u16; 260]) -> Option<String> {
        let len = raw.iter().position(|unit| *unit == 0).unwrap_or(raw.len());
        if len == 0 {
            return None;
        }
        OsString::from_wide(&raw[..len]).into_string().ok()
    }

    /// Discover reparse-point directories only when they are real directories
    /// that still resolve inside the vault. Symlinks and junctions leaving the
    /// root are skipped, matching the portable scan's confinement rules.
    fn reparse_directory_allowed(path: &Path, canonical_root: &Path) -> bool {
        match fs::symlink_metadata(path) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => false,
            Ok(_) => fs::canonicalize(path)
                .map(|canonical| canonical.starts_with(canonical_root))
                .unwrap_or(false),
            Err(_) => false,
        }
    }

    fn scan_directory(
        directory: &Path,
        rel_prefix: &str,
        canonical_root: &Path,
        config: &VaultConfig,
        notes: &mut Vec<ScannedNote>,
        subdirs: &mut Vec<(PathBuf, String)>,
    ) -> Result<()> {
        let pattern = wide(&directory.join("*"));
        let mut data: WIN32_FIND_DATAW = unsafe { std::mem::zeroed() };
        let handle: HANDLE = unsafe { FindFirstFileW(pattern.as_ptr(), &mut data) };
        if handle == INVALID_HANDLE_VALUE {
            let code = last_error_code();
            if code == Some(ERROR_FILE_NOT_FOUND as i32) || code == Some(ERROR_NO_MORE_FILES as i32)
            {
                return Ok(());
            }
            return Err(io_context(
                "failed to scan vault",
                std::io::Error::last_os_error(),
            ));
        }
        let result = (|| -> Result<()> {
            loop {
                if let Some(name) = name_from_raw(&data.cFileName)
                    && name != "."
                    && name != ".."
                {
                    let attributes = data.dwFileAttributes;
                    let is_directory = attributes & FILE_ATTRIBUTE_DIRECTORY != 0;
                    let is_reparse = attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
                    let path = directory.join(&name);
                    let rel = if rel_prefix.is_empty() {
                        name.clone()
                    } else {
                        format!("{rel_prefix}/{name}")
                    };
                    if is_directory {
                        if !name.starts_with('.')
                            && (!is_reparse || reparse_directory_allowed(&path, canonical_root))
                        {
                            subdirs.push((path, rel));
                        }
                    } else if name.to_ascii_lowercase().ends_with(".md")
                        && !is_ignored_rel_path(&rel, &config.ignored_paths)
                    {
                        // Reparse-point files include cloud placeholders
                        // (which remain valid notes) and symlinks (which are
                        // skipped), so let the portable path check resolve
                        // only those rare entries.
                        let stat = if is_reparse {
                            match fs::symlink_metadata(&path) {
                                Ok(meta) if meta.file_type().is_symlink() => None,
                                _ => stat_file(&path)
                                    .map_err(|err| io_context("failed to stat note", err))?,
                            }
                        } else {
                            Some(FileStat {
                                size: (u64::from(data.nFileSizeHigh) << 32)
                                    | u64::from(data.nFileSizeLow),
                                mtime_ns: filetime_to_unix_ns(
                                    data.ftLastWriteTime.dwLowDateTime,
                                    data.ftLastWriteTime.dwHighDateTime,
                                ),
                            })
                        };
                        if let Some(stat) = stat {
                            notes.push(ScannedNote { rel, stat });
                        }
                    }
                }
                if unsafe { FindNextFileW(handle, &mut data) } == 0 {
                    let error = std::io::Error::last_os_error();
                    if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                        break;
                    }
                    return Err(io_context("failed to scan vault", error));
                }
            }
            Ok(())
        })();
        unsafe { FindClose(handle) };
        result
    }

    pub(super) fn scan(vault_root: &Path, config: &VaultConfig) -> Result<Vec<ScannedNote>> {
        let canonical_root = fs::canonicalize(vault_root)
            .map_err(|err| io_context("failed to resolve vault root", err))?;
        let mut notes = Vec::new();
        let mut pending: Vec<(PathBuf, String)> = vec![(canonical_root.clone(), String::new())];
        while let Some((directory, rel_prefix)) = pending.pop() {
            scan_directory(
                &directory,
                &rel_prefix,
                &canonical_root,
                config,
                &mut notes,
                &mut pending,
            )?;
        }
        notes.sort_by(|left, right| left.rel.cmp(&right.rel));
        notes.dedup_by(|left, right| left.rel == right.rel);
        Ok(notes)
    }
}

pub fn canonical_vault_root(vault_root: &Path) -> Result<PathBuf> {
    let canonical = fs::canonicalize(vault_root)
        .map_err(|err| io_context("failed to resolve vault root", err))?;
    if !canonical.is_dir() {
        return Err(CoreError::invalid_input("vault path must be a directory"));
    }
    Ok(canonical)
}
