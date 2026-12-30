//! `vein secret export|import`: encrypted `.veinkey` recovery backups.
//!
//! Passphrases are only read from stdin (one line when not a terminal) or
//! from a hidden interactive terminal prompt. They are never accepted as
//! command-line arguments or environment values, and are never printed.

use std::fs;
use std::io::{BufRead as _, IsTerminal as _, Write};
use std::path::Path;

use serde_json::{Value, json};
use vein_core::secret::SecretStore;
use vein_core::{CoreError, NoteService};

use crate::fsutil::{absolute, display_path, write_backup_file};

fn strip_line_ending(mut line: String) -> String {
    if line.ends_with('\n') {
        line.pop();
        if line.ends_with('\r') {
            line.pop();
        }
    }
    line
}

fn read_piped_passphrase(what: &str) -> Result<String, CoreError> {
    let mut line = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|err| {
            CoreError::invalid_input(format!(
                "failed to read the {what} from stdin as UTF-8: {}",
                err.kind()
            ))
        })?;
    if line.is_empty() {
        return Err(CoreError::invalid_input(format!(
            "{what} is required on stdin (one line) or from a hidden interactive terminal prompt"
        )));
    }
    Ok(strip_line_ending(line))
}

fn read_terminal_passphrase(prompt: &str) -> Result<String, CoreError> {
    {
        let mut stderr = std::io::stderr().lock();
        stderr
            .write_all(prompt.as_bytes())
            .and_then(|()| stderr.flush())
            .map_err(|_| CoreError::internal("failed to write the passphrase prompt"))?;
    }
    let line = read_hidden_line().map_err(|err| {
        CoreError::internal(format!(
            "failed to read the passphrase from the terminal: {}",
            err.kind()
        ))
    })?;
    {
        let mut stderr = std::io::stderr().lock();
        let _ = writeln!(stderr);
    }
    Ok(strip_line_ending(line))
}

fn read_export_passphrase() -> Result<String, CoreError> {
    if std::io::stdin().is_terminal() {
        let first = read_terminal_passphrase(
            "Recovery passphrase (at least 12 Unicode characters, input hidden): ",
        )?;
        let second = read_terminal_passphrase("Repeat recovery passphrase: ")?;
        if first != second {
            return Err(CoreError::invalid_input(
                "recovery passphrases did not match; no backup file was written",
            ));
        }
        Ok(first)
    } else {
        read_piped_passphrase("recovery passphrase")
    }
}

fn read_import_passphrase() -> Result<String, CoreError> {
    if std::io::stdin().is_terminal() {
        read_terminal_passphrase("Recovery passphrase (input hidden): ")
    } else {
        read_piped_passphrase("recovery passphrase")
    }
}

/// Read one line with terminal echo disabled on a best-effort basis.
#[cfg(windows)]
fn read_hidden_line() -> std::io::Result<String> {
    use std::ffi::c_void;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetStdHandle(n_std_handle: u32) -> *mut c_void;
        fn GetConsoleMode(h_console_handle: *mut c_void, lp_mode: *mut u32) -> i32;
        fn SetConsoleMode(h_console_handle: *mut c_void, dw_mode: u32) -> i32;
    }

    struct EchoGuard {
        handle: *mut c_void,
        original_mode: u32,
    }

    impl Drop for EchoGuard {
        fn drop(&mut self) {
            // Restore the original console mode before returning, including
            // when reading the line fails.
            unsafe {
                SetConsoleMode(self.handle, self.original_mode);
            }
        }
    }

    const STD_INPUT_HANDLE: u32 = 0xFFFF_FFF6; // -10 as u32
    const ENABLE_ECHO_INPUT: u32 = 0x0004;

    let handle = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
    let mut mode = 0u32;
    let guard = if handle.is_null() || unsafe { GetConsoleMode(handle, &mut mode) } == 0 {
        None
    } else {
        let hidden_mode = mode & !ENABLE_ECHO_INPUT;
        if hidden_mode == mode || unsafe { SetConsoleMode(handle, hidden_mode) } == 0 {
            None
        } else {
            Some(EchoGuard {
                handle,
                original_mode: mode,
            })
        }
    };
    let mut line = String::new();
    let result = std::io::stdin().read_line(&mut line);
    drop(guard);
    result.map(|_| line)
}

#[cfg(unix)]
fn read_hidden_line() -> std::io::Result<String> {
    use std::process::{Command, Stdio};

    struct Restore {
        saved: Option<String>,
    }

    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(saved) = self.saved.take() {
                let _ = Command::new("stty")
                    .arg(saved)
                    .stdin(Stdio::inherit())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
    }

    let saved = Command::new("stty")
        .arg("-g")
        .stdin(Stdio::inherit())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty());
    let mut restore = Restore { saved: None };
    if let Some(saved) = saved {
        let disabled = Command::new("stty")
            .arg("-echo")
            .stdin(Stdio::inherit())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if disabled {
            restore.saved = Some(saved);
        }
    }
    let mut line = String::new();
    let result = std::io::stdin().read_line(&mut line);
    drop(restore);
    result.map(|_| line)
}

#[cfg(not(any(unix, windows)))]
fn read_hidden_line() -> std::io::Result<String> {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    Ok(line)
}

/// Export an encrypted recovery backup without ever printing the passphrase
/// or the backup envelope.
pub fn run_export(
    note: &NoteService,
    keystore_path: &Path,
    output: &Path,
    force: bool,
) -> Result<Value, CoreError> {
    let target = absolute(output).map_err(|err| {
        CoreError::internal(format!(
            "failed to resolve the recovery backup output path: {}",
            err.kind()
        ))
    })?;
    let display = display_path(&target);
    match fs::symlink_metadata(&target) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                return Err(CoreError::invalid_input(format!(
                    "refusing to write a recovery backup through symbolic link `{display}`; choose a regular file path"
                )));
            }
            if metadata.is_dir() {
                return Err(CoreError::invalid_input(format!(
                    "recovery backup output path `{display}` is a directory; choose a file path"
                )));
            }
            if !force {
                return Err(CoreError::target_exists(format!(
                    "recovery backup already exists at `{display}`; pass --force to overwrite it"
                )));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(CoreError::internal(format!(
                "failed to inspect recovery backup output path `{display}`: {}",
                err.kind()
            )));
        }
    }

    let store = SecretStore::open(keystore_path, &note.vault_root)?;
    let passphrase = read_export_passphrase()?;
    let backup = store.export_backup(&passphrase)?;
    drop(passphrase);
    let bytes = backup.as_bytes();
    write_backup_file(&target, bytes, force).map_err(|err| match err.kind() {
        std::io::ErrorKind::AlreadyExists => CoreError::target_exists(format!(
            "recovery backup already exists at `{display}`; pass --force to overwrite it"
        )),
        std::io::ErrorKind::PermissionDenied => CoreError::internal(format!(
            "failed to write recovery backup `{display}`: permission denied; choose a writable destination outside shared directories"
        )),
        other => CoreError::internal(format!(
            "failed to write recovery backup `{display}`: {other}"
        )),
    })?;
    let status = store.status();
    Ok(json!({
        "exported": true,
        "path": display,
        "bytes": bytes.len(),
        "keystore": status,
        "security": "The recovery backup contains the encrypted master key and wrapped data keys, not note bodies. Keep the .veinkey file and its passphrase safe; losing the passphrase makes recovery impossible. On Unix the file is created with 0600 permissions.",
    }))
}

/// Validate and import a `.veinkey` backup, replacing this vault's local
/// keystore only after the full core validation succeeds.
pub fn run_import(
    note: &NoteService,
    keystore_path: &Path,
    input: &Path,
) -> Result<Value, CoreError> {
    let source = absolute(input).map_err(|err| {
        CoreError::internal(format!(
            "failed to resolve the recovery backup input path: {}",
            err.kind()
        ))
    })?;
    let display = display_path(&source);
    let metadata = fs::metadata(&source).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            CoreError::invalid_input(format!("recovery backup file does not exist: `{display}`"))
        } else {
            CoreError::internal(format!(
                "failed to inspect recovery backup file `{display}`: {}",
                err.kind()
            ))
        }
    })?;
    if !metadata.is_file() {
        return Err(CoreError::invalid_input(format!(
            "recovery backup path `{display}` is not a regular file"
        )));
    }
    let bytes = fs::read(&source).map_err(|err| {
        CoreError::internal(format!(
            "failed to read recovery backup file `{display}`: {}",
            err.kind()
        ))
    })?;
    let backup = String::from_utf8(bytes).map_err(|_| {
        CoreError::invalid_input(format!(
            "recovery backup file `{display}` is not valid UTF-8; no keystore changes were made"
        ))
    })?;
    let passphrase = read_import_passphrase()?;
    let status = SecretStore::import_backup(keystore_path, &note.vault_root, &backup, &passphrase)?;
    drop(passphrase);
    Ok(json!({
        "imported": true,
        "path": display,
        "replaced": true,
        "notes_changed": false,
        "keystore": status,
        "security": "The local keystore for this vault was replaced only after the backup, passphrase, master-key fingerprint and wrapped data keys were validated. Note files were not modified; secret entries that existed only in the previous keystore are no longer present.",
    }))
}
