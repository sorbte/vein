use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, Result, io_context};
use crate::platform;

pub const CONFIG_SCHEMA: u32 = 1;
pub const CONFIG_REL_PATH: &str = ".vein/config.toml";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ReviewPolicy {
    Fast,
    #[default]
    Normal,
    Slow,
    None,
}

impl ReviewPolicy {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "fast" => Some(Self::Fast),
            "normal" => Some(Self::Normal),
            "slow" => Some(Self::Slow),
            "none" => Some(Self::None),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[derive(Default)]
pub enum McpWriteMode {
    ReadOnly,
    CreateOnly,
    #[default]
    ReadWrite,
}

impl McpWriteMode {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "read-only" | "readonly" => Some(Self::ReadOnly),
            "create-only" | "createonly" => Some(Self::CreateOnly),
            "read-write" | "readwrite" => Some(Self::ReadWrite),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct ReviewPolicyDays {
    pub fast: i64,
    pub normal: i64,
    pub slow: i64,
}

impl Default for ReviewPolicyDays {
    fn default() -> Self {
        Self {
            fast: 90,
            normal: 180,
            slow: 365,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct StdioConfig {
    /// Disabled by default; must be explicitly enabled by a human.
    pub enabled: bool,
    pub mode: McpWriteMode,
    /// Whether permanent deletions are allowed. Only effective with
    /// `ReadWrite`; every other mode rejects `vein_delete` regardless.
    pub allow_delete: bool,
}

impl Default for StdioConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: McpWriteMode::ReadWrite,
            allow_delete: false,
        }
    }
}

impl StdioConfig {
    /// Drop a stale delete permission when the write mode does not allow it.
    /// Loaded configurations are normalized in memory so a hand-edited file
    /// cannot make the whole vault unreadable; the next save persists the
    /// normalized value.
    pub fn normalize_permissions(&mut self) {
        if self.mode != McpWriteMode::ReadWrite {
            self.allow_delete = false;
        }
    }

    /// Deletion requires both the read-write mode and the explicit opt-in.
    pub fn delete_allowed(&self) -> bool {
        self.mode == McpWriteMode::ReadWrite && self.allow_delete
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default)]
pub struct McpConfig {
    pub stdio: StdioConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct VaultConfig {
    pub schema: u32,
    pub timezone: String,
    pub default_review_policy: ReviewPolicy,
    pub ignored_paths: Vec<String>,
    pub lock_timeout_ms: u64,
    pub lease_default_ttl_seconds: u64,
    pub review_days: ReviewPolicyDays,
    pub mcp: McpConfig,
}

impl Default for VaultConfig {
    fn default() -> Self {
        Self {
            schema: CONFIG_SCHEMA,
            timezone: "UTC".into(),
            default_review_policy: ReviewPolicy::Normal,
            ignored_paths: Vec::new(),
            lock_timeout_ms: 5_000,
            lease_default_ttl_seconds: 600,
            review_days: ReviewPolicyDays::default(),
            mcp: McpConfig::default(),
        }
    }
}

impl VaultConfig {
    pub fn review_days_for(&self, policy: ReviewPolicy) -> Option<i64> {
        match policy {
            ReviewPolicy::Fast => Some(self.review_days.fast.max(0)),
            ReviewPolicy::Normal => Some(self.review_days.normal.max(0)),
            ReviewPolicy::Slow => Some(self.review_days.slow.max(0)),
            ReviewPolicy::None => None,
        }
    }

    pub fn validate(&self) -> Result<()> {
        if self.schema != CONFIG_SCHEMA {
            return Err(CoreError::invalid_input(format!(
                "unsupported vault config schema {}; expected {CONFIG_SCHEMA}",
                self.schema
            )));
        }
        jiff::tz::TimeZone::get(&self.timezone).map_err(|_| {
            CoreError::invalid_input(format!("unknown IANA timezone: {}", self.timezone))
        })?;
        if self.lock_timeout_ms == 0 || self.lock_timeout_ms > 600_000 {
            return Err(CoreError::invalid_input(
                "lock_timeout_ms must be between 1 and 600000",
            ));
        }
        if self.lease_default_ttl_seconds == 0 {
            return Err(CoreError::invalid_input(
                "lease_default_ttl_seconds must be greater than zero",
            ));
        }
        if self.mcp.stdio.allow_delete && self.mcp.stdio.mode != McpWriteMode::ReadWrite {
            return Err(CoreError::invalid_input(
                "mcp.stdio.allow_delete requires mcp.stdio.mode = \"read-write\"",
            ));
        }
        Ok(())
    }
}

pub fn config_path(vault_root: &Path) -> PathBuf {
    vault_root.join(CONFIG_REL_PATH)
}

pub fn load_config(vault_root: &Path) -> Result<VaultConfig> {
    let path = config_path(vault_root);
    let bytes = fs::read(&path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            CoreError::not_found(
                "vault is not initialized (missing .vein/config.toml); run `vein init` first",
            )
        } else {
            io_context("failed to read vault config", err)
        }
    })?;
    let text = String::from_utf8(bytes)
        .map_err(|_| CoreError::invalid_input("vault config is not valid UTF-8"))?;
    let mut config: VaultConfig = toml::from_str(&text)
        .map_err(|err| CoreError::invalid_input(format!("invalid vault config: {err}")))?;
    config.mcp.stdio.normalize_permissions();
    config.validate()?;
    Ok(config)
}

pub fn save_config(vault_root: &Path, config: &VaultConfig) -> Result<()> {
    config.validate()?;
    let text = toml::to_string_pretty(config)
        .map_err(|err| CoreError::internal(format!("failed to encode vault config: {err}")))?;
    let path = config_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| io_context("failed to create config dir", err))?;
    }
    platform::atomic_replace(&path, text.as_bytes())
        .map_err(|err| io_context("failed to write vault config", err))?;
    Ok(())
}

/// Default per-user cache root. The actual index lives under
/// `<root>/<vault-key>/<format-version>/`.
pub fn default_cache_root() -> PathBuf {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(local).join("vein").join("cache");
    }
    if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME") {
        return PathBuf::from(xdg).join("vein");
    }
    if cfg!(target_os = "macos")
        && let Some(home) = std::env::var_os("HOME")
    {
        return PathBuf::from(home)
            .join("Library")
            .join("Caches")
            .join("vein");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join(".cache").join("vein");
    }
    std::env::temp_dir().join("vein-cache")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loading_normalizes_stale_stdio_delete_permission_without_bricking_the_vault() {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        fs::create_dir_all(vault.join(".vein")).unwrap();
        let stale = r#"
schema = 1
timezone = "UTC"
default_review_policy = "normal"
ignored_paths = []
lock_timeout_ms = 5000
lease_default_ttl_seconds = 600

[mcp.stdio]
enabled = true
mode = "read-only"
allow_delete = true
"#;
        fs::write(config_path(&vault), stale).unwrap();
        let loaded = load_config(&vault).expect("stale but fail-closed config must still load");
        assert_eq!(loaded.mcp.stdio.mode, McpWriteMode::ReadOnly);
        assert!(!loaded.mcp.stdio.allow_delete);
        assert!(!loaded.mcp.stdio.delete_allowed());
        // Loading does not rewrite the user's file; the next explicit save
        // writes the normalized value.
        assert!(
            fs::read_to_string(config_path(&vault))
                .unwrap()
                .contains("allow_delete = true")
        );
        save_config(&vault, &loaded).unwrap();
        let saved = fs::read_to_string(config_path(&vault)).unwrap();
        assert!(saved.contains("allow_delete = false"), "{saved}");
        assert!(saved.contains("mode = \"read-only\""), "{saved}");
    }

    #[test]
    fn read_write_with_allow_delete_survives_load_and_save() {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        fs::create_dir_all(vault.join(".vein")).unwrap();
        let config = VaultConfig {
            mcp: McpConfig {
                stdio: StdioConfig {
                    enabled: true,
                    mode: McpWriteMode::ReadWrite,
                    allow_delete: true,
                },
            },
            ..VaultConfig::default()
        };
        save_config(&vault, &config).unwrap();
        let loaded = load_config(&vault).unwrap();
        assert!(loaded.mcp.stdio.allow_delete);
        assert!(loaded.mcp.stdio.delete_allowed());
    }
}
