//! Small presentation helpers shared by the desktop client and read models.

use crate::error::CoreError;

/// Format a core error for display without hiding its stable code or message.
pub fn format_core_error(err: &CoreError) -> String {
    match &err.current_revision {
        Some(revision) => format!(
            "{}: {}（服务端当前 revision：{revision}）",
            err.code, err.message
        ),
        None => format!("{}: {}", err.code, err.message),
    }
}

/// Derive a readable title from a vault-relative Markdown path.
pub fn fallback_title_from_path(path: &str) -> String {
    let file = path.rsplit('/').next().unwrap_or(path);
    let stem = file.strip_suffix(".md").unwrap_or(file);
    if stem.trim().is_empty() {
        path.to_string()
    } else {
        stem.to_string()
    }
}
