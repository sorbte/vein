use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::block::SecretBlock;
use super::crypto::{
    KEY_LEN, NONCE_LEN, block_aad, decode_blob, decode_nonce, encode_blob, key_fingerprint, open,
    protect_for_path, random_key, random_nonce, seal, unprotect_key, wrap_aad,
};
use super::{SECRET_ALG, SecretKind, SecretPolicy, validate_secret_id};
use crate::error::{CoreError, Result, io_context};
use crate::lock::VaultLock;
use crate::platform;

const KEYSTORE_VERSION: u32 = 1;
const LOCK_TIMEOUT_MS: u64 = 5_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct KeyStoreStatus {
    pub initialized: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secrets_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecretSummary {
    pub id: String,
    pub kind: SecretKind,
    pub label: String,
    pub created_at: String,
    pub updated_at: String,
    pub policy: SecretPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ProtectedKey {
    scheme: String,
    blob: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredSecret {
    kind: SecretKind,
    label: String,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    policy: SecretPolicy,
    wrapped_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KeyStoreFile {
    version: u32,
    fingerprint: String,
    key: ProtectedKey,
    created_at: String,
    #[serde(default)]
    rotated_at: Option<String>,
    #[serde(default)]
    secrets: BTreeMap<String, StoredSecret>,
    /// Keyed BLAKE3 over the rest of the file, keyed by the master key. It
    /// catches low-effort tampering such as flipping an allow_plaintext flag
    /// in the JSON file without going through the program.
    #[serde(default)]
    integrity: String,
}

struct LoadedKeyStore {
    file: KeyStoreFile,
    master: Zeroizing<[u8; KEY_LEN]>,
}

/// A loaded keystore for one vault. The unwrapped master key lives only in
/// process memory; the JSON file stores it protected by the platform credential
/// and stores each secret's data key wrapped by the master key.
pub struct SecretStore {
    keystore_path: PathBuf,
    vault_root: PathBuf,
    file: KeyStoreFile,
    master: Zeroizing<[u8; KEY_LEN]>,
}

impl std::fmt::Debug for SecretStore {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SecretStore")
            .field("keystore_path", &self.keystore_path)
            .field("vault_root", &self.vault_root)
            .field("fingerprint", &self.file.fingerprint)
            .field("secrets", &self.file.secrets.len())
            .finish_non_exhaustive()
    }
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn status_from_file(file: &KeyStoreFile) -> KeyStoreStatus {
    KeyStoreStatus {
        initialized: true,
        fingerprint: Some(file.fingerprint.clone()),
        protection: Some(file.key.scheme.clone()),
        secrets_count: Some(file.secrets.len()),
        created_at: Some(file.created_at.clone()),
        rotated_at: file.rotated_at.clone(),
    }
}

/// Per-vault JSON keystore path in the user's Vein config directory (never in
/// the vault or in Markdown). A vault moved to another path gets a different
/// keystore path; recovery requires restoring the keystore as well.
pub fn default_keystore_path(config_dir: &Path, vault_root: &Path) -> PathBuf {
    let canonical = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    let digest = blake3::hash(canonical.to_string_lossy().as_bytes());
    config_dir
        .join("secrets")
        .join(format!("secrets-{}.json", &digest.to_hex()[..32]))
}

fn read_file(path: &Path) -> Result<KeyStoreFile> {
    let text = fs::read_to_string(path)
        .map_err(|err| io_context("failed to read secret keystore", err))?;
    let file: KeyStoreFile = serde_json::from_str(&text)
        .map_err(|_| CoreError::internal("secret keystore is corrupted or not valid JSON"))?;
    if file.version != KEYSTORE_VERSION {
        return Err(CoreError::internal(format!(
            "unsupported secret keystore version {}",
            file.version
        )));
    }
    Ok(file)
}

fn compute_integrity(file: &KeyStoreFile, master: &[u8; KEY_LEN]) -> Result<String> {
    let mut unsigned = file.clone();
    unsigned.integrity.clear();
    let bytes = serde_json::to_vec(&unsigned)
        .map_err(|_| CoreError::internal("failed to serialize secret keystore for integrity"))?;
    let mut hasher = blake3::Hasher::new_keyed(master);
    hasher.update(b"vein.secrets.keystore.integrity.v1\0");
    hasher.update(&bytes);
    Ok(hasher.finalize().to_hex().to_string())
}

fn save_file(path: &Path, file: &mut KeyStoreFile, master: &[u8; KEY_LEN]) -> Result<()> {
    file.integrity = compute_integrity(file, master)?;
    let bytes = serde_json::to_vec_pretty(file)
        .map_err(|_| CoreError::internal("failed to serialize secret keystore"))?;
    platform::atomic_replace(path, &bytes)
        .map_err(|err| io_context("failed to write secret keystore", err))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn load_unlocked(path: &Path) -> Result<LoadedKeyStore> {
    let file = read_file(path)?;
    let master = unprotect_key(&file.key.scheme, &file.key.blob, path, &file.fingerprint)?;
    let expected_integrity = compute_integrity(&file, &master)?;
    if file.integrity != expected_integrity {
        return Err(CoreError::internal(
            "secret keystore integrity check failed; the file was modified outside Vein or is corrupted",
        ));
    }
    Ok(LoadedKeyStore { file, master })
}

fn seal_dek(master: &[u8; KEY_LEN], id: &str, dek: &[u8; KEY_LEN]) -> Result<String> {
    let nonce = random_nonce()?;
    let ciphertext = seal(master, &nonce, &wrap_aad(1, id), dek)?;
    Ok(encode_blob(&nonce, &ciphertext))
}

fn open_dek(master: &[u8; KEY_LEN], id: &str, wrapped: &str) -> Result<Zeroizing<[u8; KEY_LEN]>> {
    let (nonce, ciphertext) = decode_blob(wrapped)?;
    let nonce: [u8; NONCE_LEN] = nonce
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::internal("wrapped data key nonce has an invalid length"))?;
    let plaintext = Zeroizing::new(open(master, &nonce, &wrap_aad(1, id), &ciphertext)?);
    let dek: [u8; KEY_LEN] = plaintext
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::internal("wrapped data key has an invalid length"))?;
    Ok(Zeroizing::new(dek))
}

fn summary(id: &str, secret: &StoredSecret) -> SecretSummary {
    SecretSummary {
        id: id.to_string(),
        kind: secret.kind,
        label: secret.label.clone(),
        created_at: secret.created_at.clone(),
        updated_at: secret.updated_at.clone(),
        policy: secret.policy.clone(),
    }
}

fn validate_label(label: &str) -> Result<String> {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        return Err(CoreError::invalid_input("secret label must not be empty"));
    }
    if trimmed.chars().count() > 160 {
        return Err(CoreError::invalid_input(
            "secret label must be at most 160 characters",
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(CoreError::invalid_input(
            "secret label must not contain control characters",
        ));
    }
    Ok(trimmed.to_string())
}

fn new_secret_id() -> String {
    format!("sec_{}", ulid::Ulid::generate().to_string().to_lowercase())
}

/// Report keystore status without unlocking the master key.
pub fn inspect_keystore_status(keystore_path: &Path) -> Result<KeyStoreStatus> {
    if !keystore_path.exists() {
        return Ok(KeyStoreStatus {
            initialized: false,
            fingerprint: None,
            protection: None,
            secrets_count: None,
            created_at: None,
            rotated_at: None,
        });
    }
    let file = read_file(keystore_path)?;
    Ok(status_from_file(&file))
}

impl SecretStore {
    /// Open an existing keystore and unlock its master key.
    pub fn open(keystore_path: &Path, vault_root: &Path) -> Result<Self> {
        let loaded = load_unlocked(keystore_path)?;
        Ok(Self {
            keystore_path: keystore_path.to_path_buf(),
            vault_root: vault_root.to_path_buf(),
            file: loaded.file,
            master: loaded.master,
        })
    }

    /// Open an existing keystore, or create one with a freshly generated
    /// random master key on first use.
    pub fn init_or_open(keystore_path: &Path, vault_root: &Path) -> Result<Self> {
        if keystore_path.exists() {
            return Self::open(keystore_path, vault_root);
        }
        if let Some(parent) = keystore_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| io_context("failed to create secret keystore directory", err))?;
        }
        let _guard = VaultLock::acquire(vault_root, LOCK_TIMEOUT_MS)?;
        if keystore_path.exists() {
            let loaded = load_unlocked(keystore_path)?;
            return Ok(Self {
                keystore_path: keystore_path.to_path_buf(),
                vault_root: vault_root.to_path_buf(),
                file: loaded.file,
                master: loaded.master,
            });
        }
        let master = random_key()?;
        let fingerprint = key_fingerprint(&master);
        let (scheme, blob) = protect_for_path(&master, keystore_path)?;
        let created_at = now();
        let mut file = KeyStoreFile {
            version: KEYSTORE_VERSION,
            fingerprint,
            key: ProtectedKey { scheme, blob },
            created_at,
            rotated_at: None,
            secrets: BTreeMap::new(),
            integrity: String::new(),
        };
        save_file(keystore_path, &mut file, &master)?;
        Ok(Self {
            keystore_path: keystore_path.to_path_buf(),
            vault_root: vault_root.to_path_buf(),
            file,
            master,
        })
    }

    pub fn keystore_path(&self) -> &Path {
        &self.keystore_path
    }

    pub fn status(&self) -> KeyStoreStatus {
        status_from_file(&self.file)
    }

    pub fn list_secrets(&self) -> Vec<SecretSummary> {
        self.file
            .secrets
            .iter()
            .map(|(id, secret)| summary(id, secret))
            .collect()
    }

    pub fn secret(&self, id: &str) -> Option<SecretSummary> {
        self.file.secrets.get(id).map(|secret| summary(id, secret))
    }

    /// Encrypt a plaintext value into a Markdown secret block, wrap a fresh
    /// random data key in the keystore, and atomically persist the keystore.
    pub fn add_secret(
        &mut self,
        kind: SecretKind,
        label: &str,
        policy: SecretPolicy,
        plaintext: &str,
    ) -> Result<(SecretBlock, SecretSummary)> {
        let label = validate_label(label)?;
        if plaintext.is_empty() {
            return Err(CoreError::invalid_input("secret value must not be empty"));
        }
        if plaintext.len() > 1024 * 1024 {
            return Err(CoreError::invalid_input("secret value is limited to 1 MiB"));
        }
        let policy = policy.normalized()?;
        let id = new_secret_id();
        validate_secret_id(&id)?;
        self.mutate(move |file, master| {
            let dek = random_key()?;
            let wrapped_key = seal_dek(master, &id, &dek)?;
            let nonce = random_nonce()?;
            let aad = block_aad(1, &id, SECRET_ALG);
            let ciphertext = seal(&dek, &nonce, &aad, plaintext.as_bytes())?;
            let block = SecretBlock {
                v: 1,
                id: id.clone(),
                alg: SECRET_ALG.to_string(),
                nonce: BASE64.encode(nonce),
                ciphertext: BASE64.encode(ciphertext),
            };
            let created_at = now();
            let record = StoredSecret {
                kind,
                label: label.clone(),
                created_at: created_at.clone(),
                updated_at: created_at,
                policy: policy.clone(),
                wrapped_key,
            };
            let result = (block, summary(&id, &record));
            file.secrets.insert(id, record);
            Ok(result)
        })
    }

    /// Decrypt a Markdown secret block using the program-side keystore. The
    /// returned plaintext is wrapped in `Zeroizing<String>`; callers must not
    /// put it in Markdown, logs, or MCP output unless their own policy allows
    /// plaintext disclosure.
    pub fn decrypt_block(&self, block: &SecretBlock) -> Result<Zeroizing<String>> {
        block.validate_header()?;
        let secret = self.file.secrets.get(&block.id).ok_or_else(|| {
            CoreError::not_found(format!(
                "secret `{}` is not registered in this vault's keystore",
                block.id
            ))
        })?;
        let dek = open_dek(&self.master, &block.id, &secret.wrapped_key)?;
        let nonce = decode_nonce(&block.nonce)?;
        let ciphertext = BASE64
            .decode(block.ciphertext.trim())
            .map_err(|_| CoreError::invalid_input("secret ciphertext is not valid base64"))?;
        if ciphertext.len() <= 16 {
            return Err(CoreError::invalid_input(
                "secret ciphertext is too short to contain an authentication tag",
            ));
        }
        let aad = block_aad(block.v, &block.id, &block.alg);
        let plaintext = open(&dek, &nonce, &aad, &ciphertext)?;
        let text = String::from_utf8(plaintext)
            .map_err(|_| CoreError::invalid_input("secret plaintext is not valid UTF-8"))?;
        Ok(Zeroizing::new(text))
    }

    pub fn set_policy(&mut self, id: &str, policy: SecretPolicy) -> Result<SecretSummary> {
        let policy = policy.normalized()?;
        let id = id.trim().to_string();
        self.mutate(move |file, _master| {
            let secret = file.secrets.get_mut(&id).ok_or_else(|| {
                CoreError::not_found(format!("secret `{id}` is not in this keystore"))
            })?;
            secret.policy = policy.clone();
            secret.updated_at = now();
            Ok(summary(&id, secret))
        })
    }

    /// Remove a just-created secret entry. Used to roll back a failed CLI
    /// insertion so an orphan key entry is not left behind.
    pub fn discard_secret(&mut self, id: &str) -> Result<()> {
        let id = id.trim().to_string();
        self.mutate(move |file, _master| {
            file.secrets.remove(&id);
            Ok(())
        })
    }

    /// Replace the master key while keeping every ciphertext block unchanged:
    /// each data key is unwrapped with the old master and rewrapped with the
    /// new random master. The keystore file is replaced atomically.
    pub fn rotate_master_key(&mut self) -> Result<KeyStoreStatus> {
        let _guard = VaultLock::acquire(&self.vault_root, LOCK_TIMEOUT_MS)?;
        let loaded = load_unlocked(&self.keystore_path)?;
        let old_master = loaded.master;
        let new_master = random_key()?;
        let mut file = loaded.file;
        let mut rewrapped = BTreeMap::new();
        for (id, record) in &file.secrets {
            let dek = open_dek(&old_master, id, &record.wrapped_key)?;
            let wrapped_key = seal_dek(&new_master, id, &dek)?;
            let mut record = record.clone();
            record.wrapped_key = wrapped_key;
            record.updated_at = now();
            rewrapped.insert(id.clone(), record);
        }
        let (scheme, blob) = protect_for_path(&new_master, &self.keystore_path)?;
        file.key = ProtectedKey { scheme, blob };
        file.fingerprint = key_fingerprint(&new_master);
        file.rotated_at = Some(now());
        file.secrets = rewrapped;
        save_file(&self.keystore_path, &mut file, &new_master)?;
        let status = status_from_file(&file);
        self.file = file;
        self.master = new_master;
        Ok(status)
    }

    fn mutate<R>(
        &mut self,
        change: impl FnOnce(&mut KeyStoreFile, &[u8; KEY_LEN]) -> Result<R>,
    ) -> Result<R> {
        let _guard = VaultLock::acquire(&self.vault_root, LOCK_TIMEOUT_MS)?;
        let loaded = load_unlocked(&self.keystore_path)?;
        let mut file = loaded.file;
        let master = loaded.master;
        let result = change(&mut file, &master)?;
        save_file(&self.keystore_path, &mut file, &master)?;
        self.file = file;
        self.master = master;
        Ok(result)
    }
}
