//! `vein setup`: generate or safely merge a local stdio MCP client config and
//! enable stdio for the selected vault without touching existing credentials.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use clap::ValueEnum;
use directories::BaseDirs;
use serde_json::{Map, Value, json};

use vein_core::config::{McpPermission, McpPermissions};
use vein_core::{CoreError, NoteService};

use crate::fsutil::{absolute, display_path, write_file_atomic};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum SetupClient {
    #[value(name = "claude-desktop", alias = "claude")]
    ClaudeDesktop,
    #[value(name = "cursor")]
    Cursor,
    #[value(name = "claude-code", alias = "claude_code")]
    ClaudeCode,
    #[value(name = "vscode", alias = "vs-code")]
    VsCode,
    #[value(name = "codex")]
    Codex,
}

impl SetupClient {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeDesktop => "claude-desktop",
            Self::Cursor => "cursor",
            Self::ClaudeCode => "claude-code",
            Self::VsCode => "vscode",
            Self::Codex => "codex",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::ClaudeDesktop => "Claude Desktop",
            Self::Cursor => "Cursor",
            Self::ClaudeCode => "Claude Code",
            Self::VsCode => "VS Code",
            Self::Codex => "Codex",
        }
    }

    pub const fn is_vscode(self) -> bool {
        matches!(self, Self::VsCode)
    }

    pub const fn is_codex(self) -> bool {
        matches!(self, Self::Codex)
    }

    const fn includes_stdio_type(self) -> bool {
        matches!(self, Self::ClaudeCode | Self::VsCode)
    }
}

pub struct SetupOptions<'a> {
    pub client: SetupClient,
    pub print: bool,
    pub config: Option<&'a Path>,
    pub permissions: Option<&'a str>,
    pub vault: &'a Path,
    pub cache_override: Option<PathBuf>,
    pub explicit_cache_dir: Option<&'a Path>,
    pub explicit_config_dir: Option<&'a Path>,
}

/// Parse `--permissions`: `read-only`, or a comma-separated subset of
/// `create`, `modify`, `delete`, `encrypt`. `delete`/`encrypt` can only be
/// granted by naming them explicitly.
pub fn parse_permissions(raw: &str) -> Result<McpPermissions, CoreError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::invalid_input(
            "--permissions must not be empty; use read-only or a comma-separated subset of create,modify,delete,encrypt",
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(lower.as_str(), "read-only" | "readonly" | "read" | "none") {
        return Ok(McpPermissions::NONE);
    }
    let mut permissions = McpPermissions::NONE;
    for token in lower.split(',') {
        let token = token.trim();
        let permission = match token {
            "create" => McpPermission::Create,
            "modify" => McpPermission::Modify,
            "delete" => McpPermission::Delete,
            "encrypt" => McpPermission::Encrypt,
            "" => {
                return Err(CoreError::invalid_input(
                    "--permissions contains an empty entry; use read-only or a comma-separated subset of create,modify,delete,encrypt",
                ));
            }
            other => {
                return Err(CoreError::invalid_input(format!(
                    "invalid --permissions value `{other}`; expected read-only or a comma-separated subset of create, modify, delete, encrypt"
                )));
            }
        };
        permissions.set(permission, true);
    }
    Ok(permissions)
}

fn permissions_names(permissions: McpPermissions) -> Vec<&'static str> {
    permissions
        .to_vec()
        .into_iter()
        .map(McpPermission::as_str)
        .collect()
}

fn names_or_none(names: &[&str]) -> String {
    if names.is_empty() {
        "none (read-only)".to_string()
    } else {
        names.join(", ")
    }
}

fn default_config_path_for(client: SetupClient, home_dir: &Path, config_dir: &Path) -> PathBuf {
    match client {
        SetupClient::ClaudeDesktop => config_dir.join("Claude").join("claude_desktop_config.json"),
        SetupClient::Cursor => home_dir.join(".cursor").join("mcp.json"),
        SetupClient::ClaudeCode => home_dir.join(".claude.json"),
        SetupClient::VsCode => config_dir.join("Code").join("User").join("mcp.json"),
        SetupClient::Codex => home_dir.join(".codex").join("config.toml"),
    }
}

fn default_config_path(client: SetupClient) -> Result<PathBuf, CoreError> {
    let dirs = BaseDirs::new().ok_or_else(|| {
        CoreError::internal("could not resolve the current user's home and config directories")
    })?;
    Ok(default_config_path_for(
        client,
        dirs.home_dir(),
        dirs.config_dir(),
    ))
}

fn config_key(client: SetupClient) -> &'static str {
    if client.is_vscode() {
        "servers"
    } else {
        "mcpServers"
    }
}

fn build_entry(client: SetupClient, executable: &str, args: &[String]) -> Value {
    let mut entry = Map::new();
    if client.includes_stdio_type() {
        entry.insert("type".to_string(), Value::String("stdio".to_string()));
    }
    entry.insert("command".to_string(), Value::String(executable.to_string()));
    entry.insert(
        "args".to_string(),
        Value::Array(args.iter().cloned().map(Value::String).collect::<Vec<_>>()),
    );
    Value::Object(entry)
}

fn build_args(vault: &Path, cache_dir: Option<&Path>, config_dir: Option<&Path>) -> Vec<String> {
    let mut args = vec![
        "mcp".to_string(),
        "--vault".to_string(),
        display_path(vault),
    ];
    if let Some(dir) = cache_dir {
        args.push("--cache-dir".to_string());
        args.push(display_path(dir));
    }
    if let Some(dir) = config_dir {
        args.push("--config-dir".to_string());
        args.push(display_path(dir));
    }
    args
}

fn render_json(value: &Value) -> Result<Vec<u8>, CoreError> {
    let mut text = serde_json::to_string_pretty(value)
        .map_err(|_| CoreError::internal("failed to encode the client configuration as JSON"))?;
    text.push('\n');
    Ok(text.into_bytes())
}

fn render_generic_json(client: SetupClient, entry: &Value) -> Result<Vec<u8>, CoreError> {
    let root = Map::from_iter([(
        config_key(client).to_string(),
        Value::Object(Map::from_iter([("vein".to_string(), entry.clone())])),
    )]);
    render_json(&Value::Object(root))
}

fn toml_string(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other if other.is_control() => out.push_str(&format!("\\u{:04X}", other as u32)),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn render_codex_toml(entry: &Value) -> String {
    let command = entry
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let args = entry
        .get("args")
        .and_then(Value::as_array)
        .map(|args| args.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        .unwrap_or_default();
    let rendered_args = args
        .iter()
        .map(|arg| toml_string(arg))
        .collect::<Vec<_>>()
        .join(", ");
    [
        "# Vein local stdio MCP server (generated by `vein setup --client codex --print`).".to_string(),
        "# Merge this table into your Codex config.toml manually; Vein never rewrites TOML comments or unknown settings."
            .to_string(),
        "[mcp_servers.vein]".to_string(),
        format!("command = {}", toml_string(command)),
        format!("args = [{rendered_args}]"),
        String::new(),
    ]
    .join("\n")
}

struct ExistingConfig {
    value: Value,
    bytes: Vec<u8>,
    mode: Option<u32>,
}

fn read_existing_config(path: &Path) -> Result<Option<ExistingConfig>, CoreError> {
    let display = display_path(path);
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(CoreError::internal(format!(
                "failed to inspect client config `{display}`: {}",
                err.kind()
            )));
        }
    };
    if metadata.file_type().is_symlink() {
        return Err(CoreError::invalid_input(format!(
            "client config `{display}` is a symbolic link; refusing to replace it. Update the link target explicitly or use --print."
        )));
    }
    if !metadata.is_file() {
        return Err(CoreError::invalid_input(format!(
            "client config path `{display}` is not a regular file; refusing to write it"
        )));
    }
    let bytes = fs::read(path).map_err(|err| {
        CoreError::internal(format!(
            "failed to read client config `{display}`: {}",
            err.kind()
        ))
    })?;
    let text = String::from_utf8(bytes.clone()).map_err(|_| {
        CoreError::invalid_input(format!(
            "client config `{display}` is not valid UTF-8; refusing to overwrite it. Fix or remove the file, or use --print."
        ))
    })?;
    let value: Value = serde_json::from_str(&text).map_err(|err| {
        CoreError::invalid_input(format!(
            "client config `{display}` is not valid JSON (line {}, column {}); refusing to overwrite it. Fix or remove the file, or use --print.",
            err.line(),
            err.column()
        ))
    })?;
    if !value.is_object() {
        return Err(CoreError::invalid_input(format!(
            "client config `{display}` must be a JSON object at the top level; refusing to overwrite it. Fix or remove the file, or use --print."
        )));
    }
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt as _;
        Some(metadata.permissions().mode() & 0o777)
    };
    #[cfg(not(unix))]
    let mode = None;
    Ok(Some(ExistingConfig { value, bytes, mode }))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MergeAction {
    Create,
    Update,
    Unchanged,
}

impl MergeAction {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Create => "created",
            Self::Update => "updated",
            Self::Unchanged => "unchanged",
        }
    }
}

#[derive(Debug)]
struct PreparedWrite {
    action: MergeAction,
    mode: u32,
    backup: Option<(PathBuf, Vec<u8>)>,
    content: Option<Vec<u8>>,
}

fn prepare_json_write(
    client: SetupClient,
    path: &Path,
    entry: &Value,
) -> Result<PreparedWrite, CoreError> {
    let display = display_path(path);
    let key = config_key(client);
    let existing = read_existing_config(path)?;
    let (action, merged, backup, mode) = match existing {
        None => {
            let root = Map::from_iter([(
                key.to_string(),
                Value::Object(Map::from_iter([("vein".to_string(), entry.clone())])),
            )]);
            (MergeAction::Create, Value::Object(root), None, 0o600)
        }
        Some(ExistingConfig {
            value: original,
            bytes: original_bytes,
            mode: original_mode,
        }) => {
            let Some(root) = original.as_object() else {
                return Err(CoreError::internal(
                    "validated client config was not a JSON object",
                ));
            };
            let mut updated = root.clone();
            match updated.get_mut(key) {
                Some(Value::Object(servers)) => {
                    servers.insert("vein".to_string(), entry.clone());
                }
                Some(_) => {
                    return Err(CoreError::invalid_input(format!(
                        "client config `{display}` has a non-object `{key}` field; refusing to overwrite it. Fix the file or use --print."
                    )));
                }
                None => {
                    updated.insert(key.to_string(), Value::Object(Map::new()));
                    match updated.get_mut(key) {
                        Some(Value::Object(servers)) => {
                            servers.insert("vein".to_string(), entry.clone());
                        }
                        _ => {
                            return Err(CoreError::internal(
                                "failed to insert the client config server table",
                            ));
                        }
                    }
                }
            }
            let merged = Value::Object(updated);
            if merged == original {
                (
                    MergeAction::Unchanged,
                    merged,
                    None,
                    original_mode.unwrap_or(0o600),
                )
            } else {
                let mut backup_name = path.as_os_str().to_os_string();
                backup_name.push(".bak");
                (
                    MergeAction::Update,
                    merged,
                    Some((PathBuf::from(backup_name), original_bytes)),
                    original_mode.unwrap_or(0o600),
                )
            }
        }
    };
    let content = if action == MergeAction::Unchanged {
        None
    } else {
        Some(render_json(&merged)?)
    };
    Ok(PreparedWrite {
        action,
        mode,
        backup,
        content,
    })
}

fn write_client_config(prepared: &PreparedWrite, target_path: &Path) -> Result<(), CoreError> {
    let display = display_path(target_path);
    if let Some((backup_path, original)) = &prepared.backup {
        write_file_atomic(backup_path, original, 0o600).map_err(|err| {
            CoreError::internal(format!(
                "failed to write client config backup `{}`: {}; the original config was not changed",
                display_path(backup_path),
                err.kind()
            ))
        })?;
    }
    if let Some(content) = &prepared.content {
        write_file_atomic(target_path, content, prepared.mode).map_err(|err| {
            let backup_hint = prepared
                .backup
                .as_ref()
                .map(|(path, _)| {
                    format!(
                        "; a backup of the previous content is at `{}`",
                        display_path(path)
                    )
                })
                .unwrap_or_default();
            match err.kind() {
                std::io::ErrorKind::PermissionDenied => CoreError::internal(format!(
                    "failed to replace client config `{display}`: the file may be open in another program or the directory may not be writable; the original file was left unchanged where possible{backup_hint}"
                )),
                other => CoreError::internal(format!(
                    "failed to write client config `{display}`: {other}; the original file was left unchanged where possible{backup_hint}"
                )),
            }
        })?;
    }
    Ok(())
}

struct SetupStdioView<'a> {
    current_enabled: bool,
    permissions_before: &'a [&'a str],
    permissions_after: &'a [&'a str],
    permissions_source: &'a str,
}

fn write_print_guidance(
    options: &SetupOptions<'_>,
    target_path: &Path,
    command: &str,
    vault_display: &str,
    stdio: &SetupStdioView<'_>,
) -> Result<(), CoreError> {
    let current_enabled = stdio.current_enabled;
    let permissions_before = stdio.permissions_before;
    let permissions_after = stdio.permissions_after;
    let permissions_source = stdio.permissions_source;
    let target_display = display_path(target_path);
    let mut guidance = String::new();
    guidance.push_str(&format!(
        "vein setup preview for {} (no files were written).\n",
        options.client.as_str()
    ));
    if options.client.is_codex() {
        guidance.push_str(&format!(
            "Codex config TOML: {target_display}\nManual merge required: Vein never rewrites config.toml, so comments and unknown settings stay untouched.\n"
        ));
    } else {
        guidance.push_str(&format!("Target config path: {target_display}\n"));
    }
    guidance.push_str(&format!("Executable: {command}\n"));
    guidance.push_str(&format!("Vault: {vault_display}\n"));
    guidance.push_str(&format!(
        "Stdio MCP is currently {}; current permissions: {}.\n",
        if current_enabled {
            "enabled"
        } else {
            "disabled"
        },
        names_or_none(permissions_before)
    ));
    if permissions_source == "option" {
        guidance.push_str(&format!(
            "When applied with --permissions, stdio permissions would become: {} (only the explicitly named permissions).\n",
            names_or_none(permissions_after)
        ));
    } else {
        guidance.push_str(&format!(
            "When applied, existing stdio permissions would be preserved: {}.\n",
            names_or_none(permissions_after)
        ));
    }
    if !current_enabled {
        guidance.push_str(&format!(
            "Next step: stdio MCP is disabled for this vault, so the printed configuration is not usable yet. Run `vein --vault \"{vault_display}\" setup --client {}` (without --print) to write the config and enable stdio, or enable it with `vein --vault \"{vault_display}\" config set-stdio --enabled true`. --print never changes the vault or client config.\n",
            options.client.as_str()
        ));
    } else {
        guidance.push_str(
            "Next step: paste the configuration above into the target file (or rerun without --print to merge it safely) and restart or reload the client.\n",
        );
    }
    if !permissions_after.contains(&"delete") && !permissions_after.contains(&"encrypt") {
        guidance.push_str(
            "Security: delete and encrypt are not granted implicitly; choose `--permissions read-only` or `--permissions create,modify` explicitly when applying. No tokens or passwords are written or printed.\n",
        );
    } else {
        guidance.push_str(
            "Security: delete and/or encrypt are included only because --permissions explicitly named them; omit them to keep the safer default. No tokens or passwords are written or printed.\n",
        );
    }
    let mut stderr = std::io::stderr().lock();
    stderr
        .write_all(guidance.as_bytes())
        .map_err(|_| CoreError::internal("failed to write setup guidance"))?;
    Ok(())
}

pub fn run_setup(options: SetupOptions<'_>) -> Result<Option<Value>, CoreError> {
    let requested_permissions = options.permissions.map(parse_permissions).transpose()?;
    if !options.print && options.client.is_codex() {
        return Err(CoreError::invalid_input(
            "`--client codex` uses ~/.codex/config.toml, which cannot be merged without risking comments and unknown settings; no files were changed. Use `vein setup --client codex --print` to print a TOML snippet and merge it manually, or `--print` for generic JSON.",
        ));
    }

    let mut note = NoteService::open_system(options.vault, options.cache_override.clone())?;
    let executable = std::env::current_exe().map_err(|err| {
        CoreError::internal(format!(
            "could not resolve the current executable path: {}",
            err.kind()
        ))
    })?;
    let executable = fs::canonicalize(&executable).unwrap_or(executable);
    let command = display_path(&executable);

    let cache_dir = match options.explicit_cache_dir {
        Some(path) => Some(absolute(path).map_err(|err| {
            CoreError::internal(format!(
                "failed to resolve the explicit --cache-dir: {}",
                err.kind()
            ))
        })?),
        None => None,
    };
    let config_dir = match options.explicit_config_dir {
        Some(path) => Some(absolute(path).map_err(|err| {
            CoreError::internal(format!(
                "failed to resolve the explicit --config-dir: {}",
                err.kind()
            ))
        })?),
        None => None,
    };
    let args = build_args(
        &note.vault_root,
        cache_dir.as_deref(),
        config_dir.as_deref(),
    );
    let entry = build_entry(options.client, &command, &args);
    let target_path = match options.config {
        Some(path) => absolute(path).map_err(|err| {
            CoreError::internal(format!(
                "failed to resolve the --config path: {}",
                err.kind()
            ))
        })?,
        None => default_config_path(options.client)?,
    };
    let vault_display = display_path(&note.vault_root);
    let current_enabled = note.config.mcp.stdio.enabled;
    let current_permissions = note.config.mcp.stdio.effective_permissions();
    let (desired_permissions, permissions_source) = match requested_permissions {
        Some(permissions) => (permissions, "option"),
        None => (current_permissions, "preserved"),
    };
    let permissions_before = permissions_names(current_permissions);
    let permissions_after = permissions_names(desired_permissions);

    if options.print {
        let rendered = if options.client.is_codex() {
            render_codex_toml(&entry).into_bytes()
        } else {
            render_generic_json(options.client, &entry)?
        };
        let mut stdout = std::io::stdout().lock();
        stdout
            .write_all(&rendered)
            .and_then(|()| stdout.flush())
            .map_err(|_| CoreError::internal("failed to write the generated configuration"))?;
        drop(stdout);
        write_print_guidance(
            &options,
            &target_path,
            &command,
            &vault_display,
            &SetupStdioView {
                current_enabled,
                permissions_before: &permissions_before,
                permissions_after: &permissions_after,
                permissions_source,
            },
        )?;
        return Ok(None);
    }

    let prepared = prepare_json_write(options.client, &target_path, &entry)?;
    let target_display = display_path(&target_path);
    let backup_display = prepared.backup.as_ref().map(|(path, _)| display_path(path));
    let stdio_needs_change = !current_enabled || desired_permissions != current_permissions;
    if stdio_needs_change {
        note.set_stdio_config(true, desired_permissions)?;
    }
    if let Err(err) = write_client_config(&prepared, &target_path) {
        if stdio_needs_change {
            let rollback = note.set_stdio_config(current_enabled, current_permissions);
            if let Err(rollback_err) = rollback {
                return Err(CoreError::internal(format!(
                    "{}; additionally, failed to restore the vault stdio configuration: {rollback_err}",
                    err.message
                )));
            }
            return Err(err);
        }
        return Err(err);
    }

    let mut next_steps = vec![format!(
        "Restart or reload {} so it launches the configured local stdio server.",
        options.client.display_name()
    )];
    if let Some(backup) = &backup_display {
        next_steps.push(format!(
            "The previous client config was backed up at `{backup}`."
        ));
    }
    if desired_permissions.delete || desired_permissions.encrypt {
        next_steps.push(
            "delete/encrypt were explicitly granted by --permissions; rerun with --permissions read-only or create,modify to remove them."
                .to_string(),
        );
    } else {
        next_steps.push(
            "delete and encrypt are not granted; use --permissions read-only or create,modify (or explicitly name permissions) to change them."
                .to_string(),
        );
    }
    next_steps.push(
        "No tokens or passwords are stored in the client config; write permissions live in the vault's .vein/config.toml."
            .to_string(),
    );

    let summary = json!({
        "client": options.client.as_str(),
        "config_path": target_display,
        "action": prepared.action.as_str(),
        "backup_path": backup_display,
        "vault": vault_display,
        "command": command,
        "args": args,
        "stdio": {
            "enabled": true,
            "enabled_before": current_enabled,
            "changed": stdio_needs_change,
            "permissions": permissions_after,
            "permissions_before": permissions_before,
            "permissions_source": permissions_source,
        },
        "security": "Local stdio MCP only; no tokens, passwords, or secrets are written to the client config or printed by this command.",
        "next_steps": next_steps,
    });
    Ok(Some(summary))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permissions_parse_read_only_and_explicit_subsets_in_canonical_order() {
        assert_eq!(
            parse_permissions("read-only").unwrap(),
            McpPermissions::NONE
        );
        assert_eq!(parse_permissions("readonly").unwrap(), McpPermissions::NONE);
        let defaults = parse_permissions("create, modify").unwrap();
        assert_eq!(
            defaults.to_vec(),
            vec![McpPermission::Create, McpPermission::Modify]
        );
        assert!(!defaults.delete && !defaults.encrypt);
        let all = parse_permissions("encrypt,delete,modify,create").unwrap();
        assert_eq!(
            all.to_vec(),
            vec![
                McpPermission::Create,
                McpPermission::Modify,
                McpPermission::Delete,
                McpPermission::Encrypt
            ]
        );
        let create_only = parse_permissions("create").unwrap();
        assert_eq!(create_only.to_vec(), vec![McpPermission::Create]);
        assert!(parse_permissions("").is_err());
        assert!(parse_permissions("create,,modify").is_err());
        assert!(parse_permissions("admin").is_err());
    }

    #[test]
    fn default_paths_match_each_client_layout() {
        let home = PathBuf::from(if cfg!(windows) {
            r"C:\Users\tester"
        } else {
            "/home/tester"
        });
        let config = PathBuf::from(if cfg!(windows) {
            r"C:\Users\tester\AppData\Roaming"
        } else {
            "/home/tester/.config"
        });
        assert_eq!(
            default_config_path_for(SetupClient::ClaudeDesktop, &home, &config),
            config.join("Claude").join("claude_desktop_config.json")
        );
        assert_eq!(
            default_config_path_for(SetupClient::Cursor, &home, &config),
            home.join(".cursor").join("mcp.json")
        );
        assert_eq!(
            default_config_path_for(SetupClient::ClaudeCode, &home, &config),
            home.join(".claude.json")
        );
        assert_eq!(
            default_config_path_for(SetupClient::VsCode, &home, &config),
            config.join("Code").join("User").join("mcp.json")
        );
        assert_eq!(
            default_config_path_for(SetupClient::Codex, &home, &config),
            home.join(".codex").join("config.toml")
        );
    }

    #[test]
    fn merge_preserves_unknown_config_and_other_servers_and_updates_idempotently() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp
            .path()
            .join("配置 目录")
            .join("claude_desktop_config.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let original = br#"{
  "theme": "dark",
  "mcpServers": {
    "other": {"command": "other-bin", "args": ["--flag"], "env": {"API_KEY": "OTHER-SECRET"}},
    "vein": {"command": "old-vein", "args": ["mcp"]}
  }
}"#;
        fs::write(&path, original).unwrap();
        let entry = build_entry(
            SetupClient::ClaudeDesktop,
            "/opt/vein/vein",
            &[
                "mcp".to_string(),
                "--vault".to_string(),
                "/tmp/vault".to_string(),
            ],
        );
        let prepared = prepare_json_write(SetupClient::ClaudeDesktop, &path, &entry).unwrap();
        assert_eq!(prepared.action, MergeAction::Update);
        let backup = prepared.backup.as_ref().unwrap();
        assert_eq!(backup.1, original);
        let content = prepared.content.as_ref().unwrap();
        write_file_atomic(&path, content, prepared.mode).unwrap();
        let merged: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(merged["theme"], "dark");
        assert_eq!(
            merged["mcpServers"]["other"]["env"]["API_KEY"],
            "OTHER-SECRET"
        );
        assert_eq!(merged["mcpServers"]["other"]["command"], "other-bin");
        assert_eq!(merged["mcpServers"]["vein"]["command"], "/opt/vein/vein");
        assert_eq!(
            merged["mcpServers"]["vein"]["args"],
            json!(["mcp", "--vault", "/tmp/vault"])
        );
        assert!(merged["mcpServers"]["vein"].get("env").is_none());

        let again = prepare_json_write(SetupClient::ClaudeDesktop, &path, &entry).unwrap();
        assert_eq!(again.action, MergeAction::Unchanged);
        assert!(again.content.is_none());
        assert!(again.backup.is_none());
    }

    #[test]
    fn merge_creates_new_config_with_private_permissions() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("new").join("mcp.json");
        let entry = build_entry(
            SetupClient::VsCode,
            "/opt/vein/vein",
            &[
                "mcp".to_string(),
                "--vault".to_string(),
                "/tmp/vault".to_string(),
            ],
        );
        let prepared = prepare_json_write(SetupClient::VsCode, &path, &entry).unwrap();
        assert_eq!(prepared.action, MergeAction::Create);
        assert!(prepared.backup.is_none());
        assert_eq!(prepared.mode, 0o600);
        let merged: Value = serde_json::from_slice(prepared.content.as_deref().unwrap()).unwrap();
        assert_eq!(merged["servers"]["vein"]["type"], "stdio");
        assert_eq!(merged["servers"]["vein"]["command"], "/opt/vein/vein");
        assert!(merged.get("mcpServers").is_none());
    }

    #[test]
    fn merge_refuses_invalid_or_mismatched_shapes_without_touching_the_file() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("mcp.json");
        let entry = build_entry(
            SetupClient::ClaudeDesktop,
            "/opt/vein/vein",
            &["mcp".to_string()],
        );
        for text in [
            "{\"mcpServers\": {",
            "[]",
            "{\"mcpServers\": []}",
            "{\"mcpServers\": {\"other\": {}}, \"keep\": 1} trailing",
        ] {
            fs::write(&path, text).unwrap();
            let err = prepare_json_write(SetupClient::ClaudeDesktop, &path, &entry).unwrap_err();
            assert_eq!(err.code, vein_core::ErrorCode::InvalidInput, "{text}");
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
            assert!(!path.with_extension("json.bak").exists());
            assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
        }
        // A config without the container table is fine and gets one created.
        fs::write(&path, "{\"theme\":\"dark\"}").unwrap();
        let prepared = prepare_json_write(SetupClient::ClaudeDesktop, &path, &entry).unwrap();
        assert_eq!(prepared.action, MergeAction::Update);
        let merged: Value = serde_json::from_slice(prepared.content.as_deref().unwrap()).unwrap();
        assert_eq!(merged["theme"], "dark");
        assert_eq!(merged["mcpServers"]["vein"]["command"], "/opt/vein/vein");
        // A non-object existing `vein` entry is replaced like any managed entry.
        fs::write(
            &path,
            "{\"mcpServers\":{\"vein\":\"legacy-string\",\"keep\":{\"x\":1}}}",
        )
        .unwrap();
        let prepared = prepare_json_write(SetupClient::ClaudeDesktop, &path, &entry).unwrap();
        assert_eq!(prepared.action, MergeAction::Update);
        let merged: Value = serde_json::from_slice(prepared.content.as_deref().unwrap()).unwrap();
        assert_eq!(merged["mcpServers"]["vein"]["command"], "/opt/vein/vein");
        assert_eq!(merged["mcpServers"]["keep"]["x"], 1);
    }

    #[test]
    fn codex_toml_snippet_escapes_windows_paths() {
        let entry = build_entry(
            SetupClient::Codex,
            r"C:\Program Files\Vein\vein.exe",
            &[
                "mcp".to_string(),
                "--vault".to_string(),
                r"D:\知识 库\vault".to_string(),
            ],
        );
        let rendered = render_codex_toml(&entry);
        assert!(rendered.contains("[mcp_servers.vein]"));
        assert!(
            rendered.contains(r#"command = "C:\\Program Files\\Vein\\vein.exe""#),
            "{rendered}"
        );
        assert!(rendered.contains("D:\\\\知识 库\\\\vault"), "{rendered}");
        assert!(!rendered.contains("type ="));
    }
}
