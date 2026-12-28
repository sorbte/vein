//! Vault location selection for the first-run window and the settings page.
//!
//! The chosen location is stored in the per-user desktop config directory
//! (`vault-location.json`), never inside the vault. A saved location is only
//! opened directly when it is still an existing vein library; missing or
//! unusable remembered paths return to the recovery view instead of silently
//! creating an empty vault. New vaults are only created after an explicit
//! confirmation, and an existing non-empty non-vault folder is always refused.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const VAULT_LOCATION_FILE: &str = "vault-location.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VaultProbeKind {
    New,
    Existing,
    NonEmpty,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultProbe {
    pub path: String,
    pub kind: VaultProbeKind,
    pub note_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OnboardingMode {
    Choose,
    Recovery,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingContext {
    pub mode: OnboardingMode,
    pub path: String,
    pub probe: VaultProbe,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
struct StoredVaultLocation {
    vault: String,
}

/// User-facing path without Windows' `\\?\` verbatim prefix.
pub fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}");
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    raw.into_owned()
}

/// Validate a path explicitly supplied by the frontend or the native picker.
/// The picker always returns an absolute path; the default candidate is also
/// absolute. Reject relative input instead of resolving it against the
/// process' current directory, which may differ between dev and packaged runs.
pub fn absolute_input(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请选择笔记库位置".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("笔记库位置必须是绝对路径".to_string());
    }
    Ok(path)
}

fn unavailable(path: &Path, message: impl Into<String>) -> VaultProbe {
    VaultProbe {
        path: display_path(path),
        kind: VaultProbeKind::Unavailable,
        note_count: 0,
        message: Some(message.into()),
    }
}

fn count_markdown_notes(notes_dir: &Path) -> usize {
    let mut count = 0;
    let mut stack = vec![notes_dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                stack.push(entry.path());
            } else if file_type.is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            {
                count += 1;
            }
        }
    }
    count
}

/// Classify a candidate folder for the onboarding and settings flows.
pub fn probe_vault(path: &Path) -> VaultProbe {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return VaultProbe {
                path: display_path(path),
                kind: VaultProbeKind::New,
                note_count: 0,
                message: None,
            };
        }
        Err(err) => {
            return unavailable(path, format!("无法访问该位置：{err}"));
        }
    };
    if !metadata.is_dir() {
        return unavailable(path, "所选位置不是文件夹。");
    }
    if path.join(".vein").join("config.toml").is_file() {
        return VaultProbe {
            path: display_path(path),
            kind: VaultProbeKind::Existing,
            note_count: count_markdown_notes(&path.join("notes")),
            message: None,
        };
    }
    match fs::read_dir(path) {
        Ok(mut entries) => {
            if entries.next().is_none() {
                VaultProbe {
                    path: display_path(path),
                    kind: VaultProbeKind::New,
                    note_count: 0,
                    message: None,
                }
            } else {
                VaultProbe {
                    path: display_path(path),
                    kind: VaultProbeKind::NonEmpty,
                    note_count: 0,
                    message: Some("此文件夹不是空的，也不是知脉笔记库。".to_string()),
                }
            }
        }
        Err(err) => unavailable(path, format!("无法读取该位置：{err}")),
    }
}

pub fn load_saved_vault(config_dir: &Path) -> Option<PathBuf> {
    let path = config_dir.join(VAULT_LOCATION_FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return None,
        Err(err) => {
            eprintln!("vein-desktop: 无法读取上次的笔记库位置记录：{err}");
            return None;
        }
    };
    match serde_json::from_str::<StoredVaultLocation>(&text) {
        Ok(stored) if !stored.vault.trim().is_empty() => Some(PathBuf::from(stored.vault.trim())),
        Ok(_) => None,
        Err(err) => {
            eprintln!("vein-desktop: 上次的笔记库位置记录无法解析：{err}");
            None
        }
    }
}

pub fn save_saved_vault(config_dir: &Path, vault: &Path) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|err| format!("无法创建本机配置目录：{err}"))?;
    let stored = StoredVaultLocation {
        vault: display_path(vault),
    };
    let mut bytes =
        serde_json::to_vec_pretty(&stored).map_err(|err| format!("无法编码笔记库位置：{err}"))?;
    bytes.push(b'\n');
    vein_core::platform::atomic_replace(&config_dir.join(VAULT_LOCATION_FILE), &bytes)
        .map_err(|err| format!("无法保存笔记库位置：{err}"))
}

/// Compare candidate paths without relying on display form. Canonicalize when
/// possible (case-correct on Windows); for not-yet-created targets compare the
/// nearest existing ancestor plus the remaining lexical components.
fn comparable_path(path: &Path) -> Result<PathBuf, String> {
    if let Ok(canonical) = fs::canonicalize(path) {
        return Ok(canonical);
    }
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = path;
    loop {
        if let Ok(mut base) = fs::canonicalize(cursor) {
            for part in missing.iter().rev() {
                base.push(part);
            }
            return Ok(base);
        }
        match (cursor.file_name(), cursor.parent()) {
            (Some(name), Some(parent)) => {
                missing.push(name.to_os_string());
                cursor = parent;
            }
            _ => {
                return Err("无法解析所选路径".to_string());
            }
        }
    }
}

pub fn same_path(left: &Path, right: &Path) -> bool {
    match (comparable_path(left), comparable_path(right)) {
        (Ok(left), Ok(right)) => {
            if cfg!(windows) {
                left.to_string_lossy()
                    .eq_ignore_ascii_case(&right.to_string_lossy())
            } else {
                left == right
            }
        }
        _ => left == right,
    }
}

fn is_inside(child: &Path, parent: &Path) -> bool {
    match (comparable_path(child), comparable_path(parent)) {
        (Ok(child), Ok(parent)) => {
            if cfg!(windows) {
                let child = child.to_string_lossy().to_lowercase();
                let parent = parent.to_string_lossy().to_lowercase();
                child.starts_with(&format!("{parent}\\"))
                    || child.starts_with(&format!("{parent}/"))
            } else {
                child.starts_with(parent)
            }
        }
        _ => false,
    }
}

fn is_skipped_vault_entry(relative: &Path) -> bool {
    let parts: Vec<String> = relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    if let Some(first) = parts.first()
        && (first == ".vein" || first == ".note")
        && let Some(second) = parts.get(1)
        && matches!(second.as_str(), "locks" | "leases" | "index")
    {
        return true;
    }
    parts
        .last()
        .is_some_and(|name| name.starts_with(".vein-tmp-") || name.starts_with(".note-tmp-"))
}

fn copy_tree_into(source: &Path, target: &Path, relative: &Path) -> Result<(), String> {
    let current = source.join(relative);
    for entry in
        fs::read_dir(&current).map_err(|err| format!("无法读取 {}：{err}", current.display()))?
    {
        let entry = entry.map_err(|err| format!("无法读取 {}：{err}", current.display()))?;
        let rel = relative.join(entry.file_name());
        if is_skipped_vault_entry(&rel) {
            continue;
        }
        let source_path = entry.path();
        let target_path = target.join(&rel);
        let file_type = entry
            .file_type()
            .map_err(|err| format!("无法读取 {} 的类型：{err}", source_path.display()))?;
        if file_type.is_symlink() {
            return Err(format!(
                "笔记库包含符号链接，无法安全复制：{}",
                source_path.display()
            ));
        }
        if file_type.is_dir() {
            fs::create_dir_all(&target_path)
                .map_err(|err| format!("无法创建目录 {}：{err}", target_path.display()))?;
            copy_tree_into(source, target, &rel)?;
        } else if file_type.is_file() {
            if let Some(parent) = target_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|err| format!("无法创建目录 {}：{err}", parent.display()))?;
            }
            fs::copy(&source_path, &target_path).map_err(|err| {
                format!(
                    "无法复制文件 {} → {}：{err}",
                    source_path.display(),
                    target_path.display()
                )
            })?;
        }
    }
    Ok(())
}

pub fn cleanup_failed_copy(target: &Path, target_existed: bool) -> Result<(), String> {
    if target.exists() {
        fs::remove_dir_all(target)
            .map_err(|err| format!("无法清理未完成的目标目录 {}：{err}", target.display()))?;
        if target_existed {
            fs::create_dir_all(target)
                .map_err(|err| format!("无法恢复空的目标目录 {}：{err}", target.display()))?;
        }
    }
    Ok(())
}

/// Copy the vault to a new or empty target. Only called after the caller has
/// validated that target is New and after the active backend was stopped, so
/// the copied notes and attachments are consistent. Ephemeral lock, lease and
/// index directories are skipped; everything else (notes, assets, `.vein`
/// configuration and its idempotency log, legacy `.note` state) is copied.
pub fn copy_vault_tree(source: &Path, target: &Path) -> Result<(), String> {
    let probe = probe_vault(target);
    if probe.kind != VaultProbeKind::New {
        return Err("目标位置必须是空文件夹或尚不存在".to_string());
    }
    if same_path(source, target) {
        return Err("新位置不能与当前笔记库位置相同".to_string());
    }
    if is_inside(target, source) {
        return Err("新位置不能放在当前笔记库内部".to_string());
    }
    if !source.join(".vein").join("config.toml").is_file() {
        return Err("当前笔记库缺少 .vein/config.toml，无法复制".to_string());
    }
    let target_existed = target.exists();
    if let Err(err) = fs::create_dir_all(target) {
        return Err(format!("无法创建目标目录 {}：{err}", target.display()));
    }
    if let Err(err) = copy_tree_into(source, target, Path::new("")) {
        return match cleanup_failed_copy(target, target_existed) {
            Ok(()) => Err(err),
            Err(cleanup) => Err(format!("{err}；另外，{cleanup}")),
        };
    }
    if !target.join(".vein").join("config.toml").is_file() {
        let cleanup = cleanup_failed_copy(target, target_existed);
        return Err(match cleanup {
            Ok(()) => "复制完成但目标位置缺少 .vein/config.toml，已回滚".to_string(),
            Err(cleanup) => format!("复制完成但目标位置缺少 .vein/config.toml；另外，{cleanup}"),
        });
    }
    Ok(())
}

/// Human-readable refusal for a probe result that cannot be opened/created.
pub fn refusal_message(probe: &VaultProbe) -> String {
    match probe.kind {
        VaultProbeKind::NonEmpty => {
            "请选择空文件夹，或选择已有知脉笔记库所在的文件夹。".to_string()
        }
        VaultProbeKind::Unavailable => probe
            .message
            .clone()
            .unwrap_or_else(|| "无法访问该位置。".to_string()),
        VaultProbeKind::New | VaultProbeKind::Existing => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        tempfile::Builder::new()
            .prefix(label)
            .tempdir()
            .unwrap()
            .keep()
    }

    fn make_vault(root: &Path, content: &str) {
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::create_dir_all(root.join(".vein").join("locks")).unwrap();
        fs::write(root.join(".vein").join("config.toml"), "schema = 4\n").unwrap();
        fs::write(root.join("notes").join("one.md"), content).unwrap();
    }

    #[test]
    fn probes_new_empty_existing_and_non_empty() {
        let base = temp_dir("vein-location-probe-");
        let fresh = base.join("missing");
        assert_eq!(probe_vault(&fresh).kind, VaultProbeKind::New);
        fs::create_dir_all(&fresh).unwrap();
        assert_eq!(probe_vault(&fresh).kind, VaultProbeKind::New);

        let existing = base.join("existing");
        make_vault(&existing, "# one\n");
        let probe = probe_vault(&existing);
        assert_eq!(probe.kind, VaultProbeKind::Existing);
        assert_eq!(probe.note_count, 1);

        let other = base.join("other");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("unrelated.txt"), "keep me").unwrap();
        assert_eq!(probe_vault(&other).kind, VaultProbeKind::NonEmpty);
        assert!(!refusal_message(&probe_vault(&other)).is_empty());
    }

    #[test]
    fn saved_location_roundtrips_and_display_path_has_no_verbatim_prefix() {
        let base = temp_dir("vein-location-record-");
        let vault = base.join("Documents").join("Vein");
        assert_eq!(load_saved_vault(&base), None);
        save_saved_vault(&base, &vault).unwrap();
        let loaded = load_saved_vault(&base).unwrap();
        assert_eq!(loaded, vault);
        assert!(!display_path(&vault).starts_with(r"\\?\"));
    }

    #[test]
    fn copy_tree_copies_notes_attachments_config_and_skips_locks() {
        let base = temp_dir("vein-location-copy-");
        let source = base.join("source");
        let target = base.join("target");
        make_vault(&source, "# copied\n");
        fs::write(source.join("assets").join("photo.png"), [1u8, 2, 3]).unwrap();
        fs::write(
            source.join(".vein").join("locks").join("vault.lock"),
            "lock",
        )
        .unwrap();
        fs::create_dir_all(source.join(".vein").join("leases")).unwrap();
        fs::write(source.join(".vein").join("leases").join("a.lease"), "lease").unwrap();
        fs::write(
            source.join(".vein").join("desktop-welcome.done"),
            "welcome\n",
        )
        .unwrap();
        copy_vault_tree(&source, &target).unwrap();
        assert!(target.join("notes").join("one.md").is_file());
        assert!(target.join("assets").join("photo.png").is_file());
        assert!(target.join(".vein").join("config.toml").is_file());
        assert!(target.join(".vein").join("desktop-welcome.done").is_file());
        assert!(!target.join(".vein").join("locks").exists());
        assert!(!target.join(".vein").join("leases").exists());
        assert!(source.join("notes").join("one.md").is_file());
    }

    #[test]
    fn copy_tree_refuses_non_empty_and_nested_targets() {
        let base = temp_dir("vein-location-refuse-");
        let source = base.join("source");
        make_vault(&source, "# one\n");
        let non_empty = base.join("other");
        fs::create_dir_all(&non_empty).unwrap();
        fs::write(non_empty.join("keep.txt"), "x").unwrap();
        assert!(copy_vault_tree(&source, &non_empty).is_err());
        assert!(non_empty.join("keep.txt").is_file());
        assert!(copy_vault_tree(&source, &source.join("nested")).is_err());
        assert!(!source.join("nested").exists());
    }

    #[test]
    fn failed_copy_removes_partial_target_and_leaves_source() {
        let base = temp_dir("vein-location-failed-copy-");
        let source = base.join("source");
        make_vault(&source, "# one\n");
        #[cfg(windows)]
        let link = source.join("linked.txt");
        #[cfg(not(windows))]
        let link = source.join("linked.txt");
        #[cfg(unix)]
        std::os::unix::fs::symlink(source.join("notes").join("one.md"), &link).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(source.join("notes").join("one.md"), &link).unwrap();
        let target = base.join("target");
        assert!(copy_vault_tree(&source, &target).is_err());
        assert!(!target.exists());
        assert!(source.join("notes").join("one.md").is_file());
    }

    #[test]
    fn absolute_input_rejects_relative_and_empty() {
        assert!(absolute_input("").is_err());
        assert!(absolute_input("relative/path").is_err());
        assert!(absolute_input(&display_path(&temp_dir("vein-location-input-"))).is_ok());
    }
}
