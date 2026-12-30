//! Filesystem helpers for CLI-owned user files (client configs, recovery backups).
//!
//! Writes go through a sibling temporary file that is flushed and then moved
//! into place, so an interrupted write never truncates an existing file. On
//! Windows the replacement retries the core durable replace path before
//! falling back to Rust's rename, matching how the vault itself is written.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use vein_core::platform;

/// Render an absolute path for user-facing output without Windows' `\\?\` prefix.
pub fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return format!("\\\\{rest}");
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    raw.into_owned()
}

/// Resolve a possibly relative path against the current directory without
/// requiring the file or its parent to exist yet.
pub fn absolute(path: &Path) -> io::Result<PathBuf> {
    std::path::absolute(path)
}

fn temp_sibling(target: &Path, tag: &str, attempt: u32) -> PathBuf {
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    parent.join(format!(
        ".vein-cli-{tag}-{}-{stamp}-{attempt}.tmp",
        std::process::id()
    ))
}

fn create_temp(
    target: &Path,
    tag: &str,
    bytes: &[u8],
    unix_mode: Option<u32>,
) -> io::Result<PathBuf> {
    #[cfg(not(unix))]
    let _ = unix_mode;
    if let Some(parent) = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    for attempt in 0..64u32 {
        let temp = temp_sibling(target, tag, attempt);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = unix_mode {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(mode);
        }
        match options.open(&temp) {
            Ok(mut file) => {
                let written = file.write_all(bytes).and_then(|()| file.sync_all());
                drop(file);
                if let Err(err) = written {
                    let _ = fs::remove_file(&temp);
                    return Err(err);
                }
                return Ok(temp);
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not allocate a temporary sibling file",
    ))
}

#[cfg(windows)]
fn replace_on_windows(target: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut last_error = None;
    for attempt in 0..4u32 {
        match platform::atomic_replace(target, bytes) {
            Ok(()) => return Ok(()),
            Err(err) if err.kind() == io::ErrorKind::PermissionDenied && attempt < 3 => {
                last_error = Some(err);
                std::thread::sleep(std::time::Duration::from_millis(25 << attempt));
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_error.unwrap_or_else(|| io::Error::other("failed to replace the target file")))
}

/// Atomically create or replace `target` with `bytes`.
///
/// `unix_mode` controls the permission bits of the temporary file on Unix so
/// the target never exists with looser permissions than intended. On Windows
/// the file inherits the destination directory's ACL and the core replacement
/// helper handles sharing violations with bounded retries.
pub fn write_file_atomic(target: &Path, bytes: &[u8], unix_mode: u32) -> io::Result<()> {
    #[cfg(windows)]
    {
        let _ = unix_mode;
        replace_on_windows(target, bytes)
    }
    #[cfg(not(windows))]
    {
        let temp = create_temp(target, "replace", bytes, Some(unix_mode))?;
        if let Err(err) = fs::rename(&temp, target) {
            let _ = fs::remove_file(&temp);
            return Err(err);
        }
        if let Some(parent) = target.parent() {
            platform::sync_dir_best_effort(parent);
        }
        Ok(())
    }
}

/// Atomically create `target` with `bytes`, failing with `AlreadyExists`
/// instead of replacing an existing file (including a dangling symlink).
pub fn write_file_no_replace(target: &Path, bytes: &[u8], unix_mode: u32) -> io::Result<()> {
    let temp = create_temp(target, "new", bytes, Some(unix_mode))?;
    if let Err(err) = platform::atomic_move_no_replace(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(err);
    }
    Ok(())
}

/// Write an encrypted recovery backup. Existing files are only replaced when
/// `force` is true; new files are private on Unix (`0600`).
pub fn write_backup_file(target: &Path, bytes: &[u8], force: bool) -> io::Result<()> {
    if force {
        write_file_atomic(target, bytes, 0o600)
    } else {
        write_file_no_replace(target, bytes, 0o600)
    }
}
