//! Lightweight note folders ("书库分组").
//!
//! A folder is a display grouping stored in a note's frontmatter as the
//! optional `folder` field; it is not a filesystem directory. Explicit folder
//! values win. Notes written before `folder` existed fall back to the legacy
//! desktop tag mapping, and only notes without either end up in [`DEFAULT_FOLDER`].
//! Folders can be created implicitly by using a new name in `folder`, and
//! explicitly created custom folders are persisted by name in
//! `<vault>/.vein/folders.toml` so an empty folder keeps existing for display.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, Result, io_context};
use crate::model::NoteMetadata;

/// Folder shown when a note has neither an explicit `folder` nor a legacy tag
/// that maps to one.
pub const DEFAULT_FOLDER: &str = "草稿";

/// Built-in folders always listed by folder discovery, in display order.
pub const STANDARD_FOLDERS: [&str; 4] = ["原则", "工作方式", "项目", "草稿"];

/// Maximum folder name length in characters (after trimming).
pub const FOLDER_NAME_MAX_CHARS: usize = 60;

/// Relative path (from the vault root) of the persisted custom-folder list.
pub const FOLDERS_REL_PATH: &str = ".vein/folders.toml";

/// One folder returned by [`folders_result`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderInfo {
    pub name: String,
    /// Non-archived notes currently grouped into this folder.
    pub note_count: usize,
    /// Built-in folders are always listed even when empty.
    pub built_in: bool,
}

/// Result of listing the vault's folders.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldersResult {
    pub default_folder: String,
    pub folders: Vec<FolderInfo>,
    /// Non-fatal problems found while assembling the listing (for example an
    /// unreadable `.vein/folders.toml` whose persisted names were skipped).
    /// Empty for a healthy vault and omitted from JSON when empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// Validate and normalize an explicit folder name.
///
/// Empty/whitespace-only input clears the explicit folder (`None`). Folder
/// names are labels, not paths, so path separators and control characters are
/// rejected; surrounding whitespace is trimmed.
pub fn normalize_folder_name(raw: &str) -> Result<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match clean_folder_name(trimmed) {
        Some(clean) => Ok(Some(clean)),
        None if trimmed.chars().count() > FOLDER_NAME_MAX_CHARS => Err(CoreError::invalid_input(
            format!("folder must be at most {FOLDER_NAME_MAX_CHARS} characters"),
        )),
        None => Err(CoreError::invalid_input(
            "folder must not contain path separators or control characters",
        )),
    }
}

/// Read-side normalizer: accepts a stored `folder` value only when it is a
/// safe, bounded, non-empty label. Invalid values from hand-edited files are
/// treated as absent (legacy tag mapping / 草稿) instead of being repeated in
/// listings or text output.
pub fn clean_folder_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > FOLDER_NAME_MAX_CHARS
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '/' | '\\'))
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// Absolute path of a vault's persisted custom-folder list.
pub fn folders_file_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".vein").join("folders.toml")
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct FoldersFile {
    #[serde(default)]
    folders: Vec<String>,
}

/// Parse the contents of `.vein/folders.toml`.
///
/// The file is a small machine-managed list (`folders = ["名字", ...]`).
/// Entries are trimmed with the same rules as note `folder` values: invalid
/// names (empty, too long, path separators, control characters) are skipped,
/// duplicates collapse to their first occurrence, and built-in folder names
/// are ignored so they can never be duplicated as custom folders. Unknown
/// top-level keys are ignored when reading; a later save rewrites the
/// canonical `folders = [...]` list.
///
/// Malformed TOML is reported as a clear `INVALID_INPUT` error naming the
/// file; callers that only need a listing may choose to degrade instead of
/// failing (see `NoteService::folders`).
pub fn parse_persisted_folders(text: &str) -> Result<Vec<String>> {
    let file: FoldersFile = toml::from_str(text).map_err(|err| {
        CoreError::invalid_input(format!(
            "invalid .vein/folders.toml: {err}; fix or remove this file"
        ))
    })?;
    Ok(sanitize_persisted_folders(file.folders))
}

fn sanitize_persisted_folders(names: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut clean = Vec::new();
    for raw in names {
        let Some(name) = clean_folder_name(&raw) else {
            continue;
        };
        if STANDARD_FOLDERS.contains(&name.as_str()) {
            continue;
        }
        if seen.insert(name.clone()) {
            clean.push(name);
        }
    }
    clean
}

/// Read persisted custom folder names from `.vein/folders.toml`.
///
/// A missing file is an empty custom list (backward compatible with vaults
/// created before folder persistence existed). Malformed TOML, non-UTF-8
/// content and I/O errors are returned as clear errors so callers can decide
/// whether to degrade (listing) or refuse to overwrite unknown data
/// (create/delete never rewrite a file they could not parse).
pub fn load_persisted_folders(vault_root: &Path) -> Result<Vec<String>> {
    let path = folders_file_path(vault_root);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(io_context("failed to read .vein/folders.toml", err)),
    };
    let text = String::from_utf8(bytes).map_err(|_| {
        CoreError::invalid_input(
            "invalid .vein/folders.toml: file is not valid UTF-8; fix or remove this file",
        )
    })?;
    parse_persisted_folders(&text)
}

/// Atomically write persisted custom folder names to `.vein/folders.toml`.
///
/// Names are validated, trimmed and de-duplicated first; built-in folders and
/// empty/invalid names are rejected instead of being written. The write uses
/// the shared temp-file + fsync + atomic-replace path, so readers always see
/// either the old or the new complete file.
pub fn save_persisted_folders(vault_root: &Path, names: &[String]) -> Result<()> {
    let mut normalized: Vec<String> = Vec::with_capacity(names.len());
    for raw in names {
        let Some(name) = normalize_folder_name(raw)? else {
            return Err(CoreError::invalid_input("folder name must not be empty"));
        };
        if STANDARD_FOLDERS.contains(&name.as_str()) {
            return Err(CoreError::invalid_input(format!(
                "built-in folder cannot be persisted as a custom folder: {name}"
            )));
        }
        if !normalized.contains(&name) {
            normalized.push(name);
        }
    }
    let text = toml::to_string(&FoldersFile {
        folders: normalized,
    })
    .map_err(|err| CoreError::internal(format!("failed to encode .vein/folders.toml: {err}")))?;
    let path = folders_file_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| io_context("failed to create .vein dir for folders.toml", err))?;
    }
    crate::platform::atomic_replace(&path, text.as_bytes())
        .map_err(|err| io_context("failed to write .vein/folders.toml", err))?;
    Ok(())
}

/// Legacy tag-to-folder mapping used by notes created before the explicit
/// `folder` field existed. Kept in sync with the desktop library's old rules.
pub fn legacy_folder_for_tags(tags: &[String]) -> Option<&'static str> {
    let has = |expected: &str| tags.iter().any(|tag| tag == expected);
    if has("入门") {
        return Some("入门");
    }
    if tags
        .iter()
        .any(|tag| matches!(tag.as_str(), "编辑器" | "全功能对照" | "全功能展示"))
    {
        return Some("全功能展示");
    }
    if has("设计原则") {
        return Some("原则");
    }
    if has("工作方式") {
        return Some("工作方式");
    }
    if has("项目") || has("记录") {
        return Some("项目");
    }
    None
}

/// The folder a note belongs to: explicit `folder` first, then the legacy tag
/// mapping, then [`DEFAULT_FOLDER`].
pub fn folder_for_metadata(metadata: &NoteMetadata) -> String {
    if let Some(folder) = metadata.folder.as_deref().and_then(clean_folder_name) {
        return folder;
    }
    legacy_folder_for_tags(&metadata.tags)
        .unwrap_or(DEFAULT_FOLDER)
        .to_string()
}

/// Build the folder listing for one vault from its notes' `(folder, status)`
/// classifications. Archived notes are left out of counts; built-in folders
/// are always present.
pub fn folders_result<'a>(entries: impl IntoIterator<Item = (&'a str, bool)>) -> FoldersResult {
    folders_result_with_persisted(entries, &[])
}

/// Build the folder listing from note `(folder, status)` classifications plus
/// persisted custom folder names.
///
/// Built-in folders come first in their canonical order. Custom folders are
/// sorted by name and include both folders used by non-archived notes and
/// persisted folders that currently have no notes (`note_count = 0`,
/// `built_in = false`). Archived notes never add a folder or raise a count,
/// but a persisted folder stays listed regardless of archived notes.
pub fn folders_result_with_persisted<'a>(
    entries: impl IntoIterator<Item = (&'a str, bool)>,
    persisted: &[String],
) -> FoldersResult {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for (folder, archived) in entries {
        if archived {
            continue;
        }
        *counts.entry(folder.to_string()).or_insert(0) += 1;
    }
    let mut folders: Vec<FolderInfo> = STANDARD_FOLDERS
        .iter()
        .map(|name| FolderInfo {
            name: (*name).to_string(),
            note_count: counts.remove(*name).unwrap_or(0),
            built_in: true,
        })
        .collect();
    for raw in persisted {
        let Some(name) = clean_folder_name(raw) else {
            continue;
        };
        if STANDARD_FOLDERS.contains(&name.as_str()) {
            continue;
        }
        counts.entry(name).or_insert(0);
    }
    folders.extend(counts.into_iter().map(|(name, note_count)| FolderInfo {
        name,
        note_count,
        built_in: false,
    }));
    FoldersResult {
        default_folder: DEFAULT_FOLDER.to_string(),
        folders,
        warnings: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::NoteMetadata;
    use chrono::Utc;

    fn metadata(tags: &[&str], folder: Option<&str>) -> NoteMetadata {
        let mut meta = NoteMetadata::new(
            "01ARZ3NDEKTSV4RRFFQ69G5FAV".to_string(),
            "Title".to_string(),
            Utc::now(),
        );
        meta.tags = tags.iter().map(|tag| tag.to_string()).collect();
        meta.folder = folder.map(str::to_string);
        meta
    }

    #[test]
    fn normalize_folder_name_trims_and_rejects_unsafe_names() {
        assert_eq!(normalize_folder_name("  ").unwrap(), None);
        assert_eq!(
            normalize_folder_name("  Rust 异步  ").unwrap().as_deref(),
            Some("Rust 异步")
        );
        assert!(normalize_folder_name("a/b").is_err());
        assert!(normalize_folder_name("a\\b").is_err());
        assert!(normalize_folder_name("line\nbreak").is_err());
        let too_long = "长".repeat(FOLDER_NAME_MAX_CHARS + 1);
        assert!(normalize_folder_name(&too_long).is_err());
    }

    #[test]
    fn explicit_folder_wins_and_legacy_tags_remain_supported() {
        assert_eq!(
            folder_for_metadata(&metadata(&["项目", "rust"], Some("Rust 异步"))),
            "Rust 异步"
        );
        assert_eq!(folder_for_metadata(&metadata(&["设计原则"], None)), "原则");
        assert_eq!(
            folder_for_metadata(&metadata(&["rust", "async"], None)),
            DEFAULT_FOLDER
        );
        assert_eq!(
            folder_for_metadata(&metadata(&[], Some("  "))),
            DEFAULT_FOLDER
        );
        assert_eq!(folder_for_metadata(&metadata(&["记录"], None)), "项目");
        // Hand-edited or legacy invalid values never leak into folder output;
        // they fall back to the legacy mapping or 草稿.
        assert_eq!(
            folder_for_metadata(&metadata(&["设计原则"], Some("bad/name"))),
            "原则"
        );
        assert_eq!(
            folder_for_metadata(&metadata(&[], Some("line\nbreak"))),
            DEFAULT_FOLDER
        );
        let too_long = "长".repeat(FOLDER_NAME_MAX_CHARS + 1);
        assert_eq!(
            folder_for_metadata(&metadata(&[], Some(&too_long))),
            DEFAULT_FOLDER
        );
        assert_eq!(
            folder_for_metadata(&metadata(&["编辑器"], None)),
            "全功能展示"
        );
    }

    #[test]
    fn folders_result_lists_standard_folders_and_non_archived_counts() {
        let result = folders_result([
            ("原则", false),
            ("原则", false),
            ("Rust 异步", false),
            ("Rust 异步", true),
            ("草稿", false),
        ]);
        assert_eq!(result.default_folder, DEFAULT_FOLDER);
        let names: Vec<&str> = result
            .folders
            .iter()
            .map(|folder| folder.name.as_str())
            .collect();
        assert_eq!(names, vec!["原则", "工作方式", "项目", "草稿", "Rust 异步"]);
        let principle = &result.folders[0];
        assert_eq!(principle.note_count, 2);
        assert!(principle.built_in);
        let custom = result
            .folders
            .iter()
            .find(|folder| folder.name == "Rust 异步")
            .unwrap();
        assert_eq!(custom.note_count, 1);
        assert!(!custom.built_in);
    }

    #[test]
    fn persisted_folders_are_parsed_sanitized_and_merged_as_empty_custom_folders() {
        let parsed = parse_persisted_folders(
            r#"folders = ["读书笔记", "读书笔记", "bad/name", "  ", "项目", " Rust 异步 "]"#,
        )
        .unwrap();
        assert_eq!(parsed, vec!["读书笔记", "Rust 异步"]);
        assert_eq!(parse_persisted_folders("").unwrap(), Vec::<String>::new());
        assert_eq!(
            parse_persisted_folders("other = 1\n").unwrap(),
            Vec::<String>::new()
        );

        let too_long = "长".repeat(FOLDER_NAME_MAX_CHARS + 1);
        let parsed_ignores_too_long =
            parse_persisted_folders(&format!(r#"folders = ["{too_long}", "保留"]"#)).unwrap();
        assert_eq!(parsed_ignores_too_long, vec!["保留"]);

        let err = parse_persisted_folders("folders = [").unwrap_err();
        assert_eq!(err.code, crate::error::ErrorCode::InvalidInput);
        assert!(
            err.message.contains(".vein/folders.toml"),
            "{}",
            err.message
        );

        let result = folders_result_with_persisted(
            [
                ("原则", false),
                ("原则", false),
                ("Rust 异步", false),
                (" archived-only", true),
                ("草稿", true),
            ],
            &parsed,
        );
        assert!(result.warnings.is_empty());
        let names: Vec<&str> = result
            .folders
            .iter()
            .map(|folder| folder.name.as_str())
            .collect();
        assert_eq!(
            names,
            vec!["原则", "工作方式", "项目", "草稿", "Rust 异步", "读书笔记"]
        );
        let principle = result
            .folders
            .iter()
            .find(|folder| folder.name == "原则")
            .unwrap();
        assert_eq!(principle.note_count, 2);
        assert!(principle.built_in);
        let used = result
            .folders
            .iter()
            .find(|folder| folder.name == "Rust 异步")
            .unwrap();
        assert_eq!(used.note_count, 1);
        assert!(!used.built_in);
        let persisted_only = result
            .folders
            .iter()
            .find(|folder| folder.name == "读书笔记")
            .unwrap();
        assert_eq!(persisted_only.note_count, 0);
        assert!(!persisted_only.built_in);
        // Built-ins in the persisted input never duplicated "项目"; archived
        // notes never created "archived-only" or counted for "草稿".
        assert_eq!(
            result
                .folders
                .iter()
                .filter(|folder| folder.name == "项目")
                .count(),
            1
        );
        assert!(result.folders.iter().all(|f| f.name != "archived-only"));
        assert_eq!(
            result
                .folders
                .iter()
                .find(|folder| folder.name == "草稿")
                .unwrap()
                .note_count,
            0
        );
    }

    #[test]
    fn folders_result_keeps_legacy_shape_when_there_are_no_warnings() {
        let result = folders_result([("Rust 异步", false)]);
        let json = serde_json::to_value(&result).unwrap();
        assert!(json.get("warnings").is_none(), "{json}");
        let mut with_warning = result.clone();
        with_warning
            .warnings
            .push("persisted folders ignored".into());
        let json = serde_json::to_value(&with_warning).unwrap();
        assert_eq!(json["warnings"][0], "persisted folders ignored");
        let decoded: FoldersResult = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, with_warning);
    }
}
