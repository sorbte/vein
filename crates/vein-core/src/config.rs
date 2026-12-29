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

/// One independently grantable MCP permission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpPermission {
    Create,
    Modify,
    Delete,
    Encrypt,
}

impl McpPermission {
    pub const ALL: [Self; 4] = [Self::Create, Self::Modify, Self::Delete, Self::Encrypt];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Modify => "modify",
            Self::Delete => "delete",
            Self::Encrypt => "encrypt",
        }
    }
}

/// Independently managed MCP capabilities. No permission implies another.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct McpPermissions {
    pub create: bool,
    pub modify: bool,
    pub delete: bool,
    pub encrypt: bool,
}

impl McpPermissions {
    pub const NONE: Self = Self {
        create: false,
        modify: false,
        delete: false,
        encrypt: false,
    };

    pub const fn new(create: bool, modify: bool, delete: bool) -> Self {
        Self {
            create,
            modify,
            delete,
            encrypt: false,
        }
    }

    /// Add or remove the independent encrypted-secret capability. Kept as a
    /// builder so existing three-argument callers keep their old behavior.
    pub const fn with_encrypt(mut self, encrypt: bool) -> Self {
        self.encrypt = encrypt;
        self
    }

    pub fn from_list(list: &[McpPermission]) -> Self {
        let mut permissions = Self::NONE;
        for permission in list {
            permissions.set(*permission, true);
        }
        permissions
    }

    /// Canonical order: create, modify, delete, encrypt, with duplicates removed.
    pub fn to_vec(self) -> Vec<McpPermission> {
        let mut result = Vec::with_capacity(4);
        for permission in McpPermission::ALL {
            if self.allows(permission) {
                result.push(permission);
            }
        }
        result
    }

    pub const fn allows(self, permission: McpPermission) -> bool {
        match permission {
            McpPermission::Create => self.create,
            McpPermission::Modify => self.modify,
            McpPermission::Delete => self.delete,
            McpPermission::Encrypt => self.encrypt,
        }
    }

    pub fn set(&mut self, permission: McpPermission, allowed: bool) {
        match permission {
            McpPermission::Create => self.create = allowed,
            McpPermission::Modify => self.modify = allowed,
            McpPermission::Delete => self.delete = allowed,
            McpPermission::Encrypt => self.encrypt = allowed,
        }
    }

    /// Expand a legacy tier for existing configuration files. Legacy deletion
    /// only existed together with read-write, so delete-only and other partial
    /// combinations are representable only by the new explicit permission list.
    pub const fn from_legacy(mode: McpWriteMode, allow_delete: bool) -> Self {
        match mode {
            McpWriteMode::ReadOnly => Self::NONE,
            McpWriteMode::CreateOnly => Self::new(true, false, false),
            McpWriteMode::ReadWrite => Self::new(true, true, allow_delete),
        }
    }

    /// Conservative compatibility values for the legacy `mode` / `allow_delete`
    /// fields. Older readers never receive a permission the independent set
    /// does not grant; full legacy-compatible sets keep their historical tier.
    pub const fn legacy_mirror(self) -> (McpWriteMode, bool) {
        match (self.create, self.modify, self.delete) {
            (true, true, true) => (McpWriteMode::ReadWrite, true),
            (true, true, false) => (McpWriteMode::ReadWrite, false),
            (true, false, false) => (McpWriteMode::CreateOnly, false),
            _ => (McpWriteMode::ReadOnly, false),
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
    /// Legacy tier used only when `permissions` is absent (migration) and as a
    /// conservative compatibility mirror when writing.
    pub mode: McpWriteMode,
    /// Legacy delete opt-in, mirrored only for fully compatible permission
    /// sets. New writes keep the authoritative copy in `permissions`.
    pub allow_delete: bool,
    /// Authoritative independent create / modify / delete capabilities.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<McpPermission>>,
}

impl Default for StdioConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: McpWriteMode::ReadWrite,
            allow_delete: false,
            permissions: Some(vec![McpPermission::Create, McpPermission::Modify]),
        }
    }
}

impl StdioConfig {
    /// Resolve the authoritative independent permissions. Files written before
    /// the explicit list existed migrate from the legacy tier; a stale legacy
    /// delete opt-in outside read-write still fails closed.
    pub fn effective_permissions(&self) -> McpPermissions {
        match &self.permissions {
            Some(list) => McpPermissions::from_list(list),
            None => McpPermissions::from_legacy(self.mode, self.allow_delete),
        }
    }

    /// Store the independent set in canonical order and update the legacy
    /// compatibility mirrors.
    pub fn set_permissions(&mut self, permissions: McpPermissions) {
        self.permissions = Some(permissions.to_vec());
        let (mode, allow_delete) = permissions.legacy_mirror();
        self.mode = mode;
        self.allow_delete = allow_delete;
    }

    /// Normalize hand-edited or legacy files in memory. Loading does not
    /// rewrite the file; the next save persists the canonical permission list
    /// and normalized mirrors.
    pub fn normalize_permissions(&mut self) {
        let permissions = self.effective_permissions();
        self.set_permissions(permissions);
    }

    /// Deletion is independent of creation and modification.
    pub fn delete_allowed(&self) -> bool {
        self.effective_permissions().delete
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
    let mut normalized = config.clone();
    normalized.mcp.stdio.normalize_permissions();
    normalized.validate()?;
    let text = toml::to_string_pretty(&normalized)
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
        assert_eq!(
            loaded.mcp.stdio.effective_permissions(),
            McpPermissions::NONE
        );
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
        assert!(saved.contains("permissions = []"), "{saved}");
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
                    permissions: None,
                },
            },
            ..VaultConfig::default()
        };
        save_config(&vault, &config).unwrap();
        let loaded = load_config(&vault).unwrap();
        assert!(loaded.mcp.stdio.allow_delete);
        assert!(loaded.mcp.stdio.delete_allowed());
        assert_eq!(
            loaded.mcp.stdio.effective_permissions(),
            McpPermissions::new(true, true, true)
        );
    }

    #[test]
    fn independent_permissions_roundtrip_for_every_combination() {
        for bits in 0..16u8 {
            let mut permissions = McpPermissions::new(bits & 1 != 0, bits & 2 != 0, bits & 4 != 0);
            permissions.set(McpPermission::Encrypt, bits & 8 != 0);
            let temp = tempfile::tempdir().unwrap();
            let vault = temp.path().join("vault");
            fs::create_dir_all(vault.join(".vein")).unwrap();
            let mut config = VaultConfig::default();
            config.mcp.stdio.enabled = true;
            config.mcp.stdio.set_permissions(permissions);
            save_config(&vault, &config).unwrap();

            let saved = fs::read_to_string(config_path(&vault)).unwrap();
            let names: Vec<&str> = permissions
                .to_vec()
                .into_iter()
                .map(McpPermission::as_str)
                .collect();
            let saved_toml: toml::Value =
                toml::from_str(&saved).expect("saved config must be valid TOML");
            let saved_names: Vec<&str> = saved_toml["mcp"]["stdio"]["permissions"]
                .as_array()
                .expect("permission list must be written")
                .iter()
                .map(|value| value.as_str().expect("permission must be a string"))
                .collect();
            assert_eq!(saved_names, names, "{saved}");

            let loaded = load_config(&vault).unwrap();
            assert_eq!(loaded.mcp.stdio.effective_permissions(), permissions);
            assert_eq!(loaded.mcp.stdio.permissions, Some(permissions.to_vec()));
            let (mode, allow_delete) = permissions.legacy_mirror();
            assert_eq!(loaded.mcp.stdio.mode, mode);
            assert_eq!(loaded.mcp.stdio.allow_delete, allow_delete);
        }
    }

    #[test]
    fn legacy_stdio_modes_migrate_to_explicit_permissions_without_widening() {
        for (mode, mode_text, allow_delete, expected) in [
            (
                McpWriteMode::ReadOnly,
                "read-only",
                false,
                McpPermissions::NONE,
            ),
            (
                McpWriteMode::ReadOnly,
                "read-only",
                true,
                McpPermissions::NONE,
            ),
            (
                McpWriteMode::CreateOnly,
                "create-only",
                false,
                McpPermissions::new(true, false, false),
            ),
            (
                McpWriteMode::CreateOnly,
                "create-only",
                true,
                McpPermissions::new(true, false, false),
            ),
            (
                McpWriteMode::ReadWrite,
                "read-write",
                false,
                McpPermissions::new(true, true, false),
            ),
            (
                McpWriteMode::ReadWrite,
                "read-write",
                true,
                McpPermissions::new(true, true, true),
            ),
        ] {
            let temp = tempfile::tempdir().unwrap();
            let vault = temp.path().join("vault");
            fs::create_dir_all(vault.join(".vein")).unwrap();
            fs::write(
                config_path(&vault),
                format!(
                    "schema = 1\ntimezone = \"UTC\"\n[mcp.stdio]\nenabled = true\nmode = \"{mode_text}\"\nallow_delete = {allow_delete}\n"
                ),
            )
            .unwrap();
            let loaded = load_config(&vault).unwrap();
            assert_eq!(loaded.mcp.stdio.mode, mode, "{mode_text}/{allow_delete}");
            assert_eq!(loaded.mcp.stdio.effective_permissions(), expected);
            assert_eq!(loaded.mcp.stdio.permissions, Some(expected.to_vec()));

            save_config(&vault, &loaded).unwrap();
            let saved = fs::read_to_string(config_path(&vault)).unwrap();
            let (mirror_mode, mirror_delete) = expected.legacy_mirror();
            let saved_toml: toml::Value = toml::from_str(&saved).unwrap();
            let stdio = &saved_toml["mcp"]["stdio"];
            assert_eq!(
                stdio["mode"].as_str(),
                Some(match mirror_mode {
                    McpWriteMode::ReadOnly => "read-only",
                    McpWriteMode::CreateOnly => "create-only",
                    McpWriteMode::ReadWrite => "read-write",
                })
            );
            assert_eq!(stdio["allow_delete"].as_bool(), Some(mirror_delete));
            assert_eq!(
                load_config(&vault)
                    .unwrap()
                    .mcp
                    .stdio
                    .effective_permissions(),
                expected
            );
        }
    }

    #[test]
    fn encrypt_permission_defaults_off_for_old_configs_and_serializes_last() {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        fs::create_dir_all(vault.join(".vein")).unwrap();
        fs::write(
            config_path(&vault),
            r#"
schema = 1
timezone = "UTC"

[mcp.stdio]
enabled = true
mode = "read-write"
allow_delete = false
permissions = ["create", "modify"]
"#,
        )
        .unwrap();
        let loaded = load_config(&vault).unwrap();
        assert_eq!(
            loaded.mcp.stdio.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert!(!loaded.mcp.stdio.effective_permissions().encrypt);
        assert_eq!(
            McpPermissions::new(true, true, false)
                .with_encrypt(true)
                .to_vec(),
            vec![
                McpPermission::Create,
                McpPermission::Modify,
                McpPermission::Encrypt
            ]
        );
        assert_eq!(
            McpPermissions::new(true, true, true)
                .with_encrypt(true)
                .to_vec(),
            vec![
                McpPermission::Create,
                McpPermission::Modify,
                McpPermission::Delete,
                McpPermission::Encrypt
            ]
        );

        let mut config = VaultConfig::default();
        config.mcp.stdio.enabled = true;
        config
            .mcp
            .stdio
            .set_permissions(McpPermissions::NONE.with_encrypt(true));
        save_config(&vault, &config).unwrap();
        let saved = fs::read_to_string(config_path(&vault)).unwrap();
        assert!(
            saved.contains("permissions = [\"encrypt\"]"),
            "saved config: {saved}"
        );
        assert!(saved.contains("mode = \"read-only\""), "{saved}");
        let reloaded = load_config(&vault).unwrap();
        let permissions = reloaded.mcp.stdio.effective_permissions();
        assert!(permissions.encrypt);
        assert!(!permissions.create && !permissions.modify && !permissions.delete);
    }
}
