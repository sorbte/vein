use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use super::block::{SecretBlock, extract_secret_blocks, is_forbidden_display_char};
use super::crypto::{
    KEY_LEN, NONCE_LEN, block_aad, decode_blob, decode_nonce, encode_blob, key_fingerprint, open,
    protect_for_path, random_array, random_key, random_nonce, seal, unprotect_key, wrap_aad,
};
use super::{SECRET_ALG, SecretKind, SecretPolicy, validate_secret_id};
use crate::error::{CoreError, Result, io_context};
use crate::lock::VaultLock;
use crate::platform;
use crate::service::NoteService;
use crate::store::{enumerate_note_paths, load_note_by_rel};

const KEYSTORE_VERSION: u32 = 1;
const LOCK_TIMEOUT_MS: u64 = 5_000;
const BACKUP_FORMAT: &str = "vein-secret-backup";
const BACKUP_VERSION: u32 = 1;
const BACKUP_KDF: &str = "pbkdf2-hmac-sha256";
const BACKUP_KDF_ITERATIONS: u32 = 600_000;
const BACKUP_SALT_LEN: usize = 16;
const MIN_BACKUP_PASSPHRASE_CHARS: usize = 12;
const MAX_SECRET_DISPLAY_CHARS: usize = 160;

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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BackupEnvelope {
    format: String,
    version: u32,
    kdf: String,
    iterations: u32,
    salt: String,
    nonce: String,
    ciphertext: String,
}

/// Plaintext payload encrypted inside a recovery backup. It contains the
/// master key plus each secret's wrapped data key and metadata, never any note
/// body. On import the master key is re-protected for the current keystore
/// path and the wrapped data keys are verified against it.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct BackupPayload {
    keystore_version: u32,
    fingerprint: String,
    created_at: String,
    #[serde(default)]
    rotated_at: Option<String>,
    master_key: String,
    #[serde(default)]
    secrets: BTreeMap<String, StoredSecret>,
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
    /// Legacy compatibility metadata only. It remains covered by the keystore
    /// integrity hash for old files, but is never enforced as a policy.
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
    /// catches low-effort tampering such as flipping a legacy policy flag in
    /// the JSON file without going through the program.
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

/// Inline display text is visible Markdown, not a secret value. Derive a safe
/// non-empty keystore label even when the caller supplies an empty or
/// whitespace-only display string.
fn label_from_display(display: &str) -> String {
    let mut cleaned = String::with_capacity(display.len());
    let mut pending_space = false;
    for ch in display.chars() {
        if ch.is_whitespace() {
            pending_space = !cleaned.is_empty();
            continue;
        }
        if ch.is_control() {
            continue;
        }
        if pending_space {
            cleaned.push(' ');
            pending_space = false;
        }
        cleaned.push(ch);
    }
    let truncated: String = cleaned.trim().chars().take(160).collect();
    let label = truncated.trim_end();
    if label.is_empty() {
        "加密秘密".to_string()
    } else {
        label.to_string()
    }
}

/// Validate the visible outer display text of an inline secret field.
///
/// Empty text is allowed (metadata falls back to a safe non-empty label), but
/// the field must stay on one line: CR/LF, other control characters and
/// Unicode line separators are rejected. The 160-character limit matches the
/// keystore label limit so the field remains usable everywhere.
pub fn validate_secret_display_text(display: &str) -> Result<()> {
    if display.chars().any(is_forbidden_display_char) {
        return Err(CoreError::invalid_input(
            "secret display text must be a single line without line breaks or control characters",
        )
        .with_details(serde_json::json!({ "field": "display_text" })));
    }
    if display.chars().count() > MAX_SECRET_DISPLAY_CHARS {
        return Err(CoreError::invalid_input(format!(
            "secret display text must be at most {MAX_SECRET_DISPLAY_CHARS} characters"
        ))
        .with_details(serde_json::json!({ "field": "display_text" })));
    }
    Ok(())
}

fn validate_secret_value(plaintext: &str) -> Result<()> {
    if plaintext.is_empty() {
        return Err(CoreError::invalid_input("secret value must not be empty"));
    }
    if plaintext.len() > 1024 * 1024 {
        return Err(CoreError::invalid_input("secret value is limited to 1 MiB"));
    }
    Ok(())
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

/// Atomically prune unreferenced secret entries from the existing keystore.
///
/// Requested ids are trimmed, empty values removed, and duplicates collapsed
/// while preserving first-seen order. An empty request is a no-op that takes
/// no lock and touches neither notes nor keystore.
///
/// For non-empty input this acquires the vault write lock
/// (`VaultLock::acquire(..., 5_000)`) and holds it while:
/// 1. enumerating and reading every persisted Markdown note;
/// 2. collecting referenced ids from inline fields and legacy `vein-secret`
///    fences with [`extract_secret_blocks`] (inline code spans are ignored);
/// 3. unlocking the existing keystore; and
/// 4. removing only requested ids that are not referenced by any note and
///    atomically saving the keystore at most once.
///
/// Any enumeration, note read or keystore validation error returns before any
/// write, leaving the keystore untouched. A missing keystore is never created.
/// The returned vector contains every requested id that is no longer referenced
/// by any note (including ids already absent from the keystore, or all
/// unreferenced requested ids when no keystore exists). Requested ids that are
/// still referenced are neither deleted nor returned.
pub fn prune_unreferenced_secrets(
    note: &NoteService,
    config_dir: &Path,
    ids: &[String],
) -> Result<Vec<String>> {
    prune_unreferenced_secrets_with_hook(note, config_dir, ids, || {})
}

/// Shared implementation with a test-only synchronization point that runs
/// while the vault lock is still held, after all notes were scanned and before
/// the keystore is opened or modified. Production callers pass a no-op closure.
fn prune_unreferenced_secrets_with_hook<F: FnOnce()>(
    note: &NoteService,
    config_dir: &Path,
    ids: &[String],
    after_scan_before_delete: F,
) -> Result<Vec<String>> {
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();
    for raw in ids {
        let id = raw.trim().to_string();
        if id.is_empty() {
            continue;
        }
        if seen.insert(id.clone()) {
            normalized.push(id);
        }
    }
    if normalized.is_empty() {
        return Ok(Vec::new());
    }

    let _guard = VaultLock::acquire(&note.vault_root, 5_000)?;
    let paths = enumerate_note_paths(&note.vault_root, &note.config)?;
    let mut referenced = HashSet::new();
    for rel in &paths {
        let loaded = load_note_by_rel(&note.vault_root, rel)?;
        for block in extract_secret_blocks(&loaded.parsed.body) {
            referenced.insert(block.id);
        }
    }
    after_scan_before_delete();
    let orphaned_requested: Vec<String> = normalized
        .into_iter()
        .filter(|id| !referenced.contains(id))
        .collect();
    let keystore_path = default_keystore_path(config_dir, &note.vault_root);
    if !keystore_path.exists() {
        return Ok(orphaned_requested);
    }

    let LoadedKeyStore { mut file, master } = load_unlocked(&keystore_path)?;
    let orphaned: HashSet<&str> = orphaned_requested.iter().map(String::as_str).collect();
    let before = file.secrets.len();
    file.secrets.retain(|id, _| !orphaned.contains(id.as_str()));
    if file.secrets.len() != before {
        save_file(&keystore_path, &mut file, &master)?;
    }
    Ok(orphaned_requested)
}

fn check_backup_passphrase(passphrase: &str) -> Result<()> {
    if passphrase.chars().count() < MIN_BACKUP_PASSPHRASE_CHARS {
        return Err(CoreError::invalid_input(format!(
            "backup passphrase must be at least {MIN_BACKUP_PASSPHRASE_CHARS} Unicode characters"
        )));
    }
    Ok(())
}

fn backup_aad(version: u32) -> Vec<u8> {
    format!("{BACKUP_FORMAT}:v{version}").into_bytes()
}

fn derive_backup_key(
    passphrase: &str,
    salt: &[u8],
    iterations: u32,
) -> Result<Zeroizing<[u8; KEY_LEN]>> {
    let iterations = NonZeroU32::new(iterations)
        .ok_or_else(|| CoreError::invalid_input("secret backup KDF iterations must be positive"))?;
    let mut key = [0u8; KEY_LEN];
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA256,
        iterations,
        salt,
        passphrase.as_bytes(),
        &mut key,
    );
    Ok(Zeroizing::new(key))
}

fn decode_exact_base64(encoded: &str, len: usize, label: &str) -> Result<Vec<u8>> {
    let bytes = BASE64
        .decode(encoded.trim())
        .map_err(|_| CoreError::invalid_input(format!("{label} is not valid base64")))?;
    if bytes.len() != len {
        return Err(CoreError::invalid_input(format!(
            "{label} has an invalid length"
        )));
    }
    Ok(bytes)
}

fn validate_backup_timestamp(text: &str, field: &str) -> Result<()> {
    if chrono::DateTime::parse_from_rfc3339(text.trim()).is_err() {
        return Err(CoreError::invalid_input(format!(
            "secret backup metadata `{field}` is not a valid RFC3339 timestamp"
        )));
    }
    Ok(())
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
        self.add_secret_record(kind, label, policy, plaintext)
    }

    /// Encrypt a value for an inline Markdown secret field with `Generic` kind.
    /// The display text only seeds a safe non-empty metadata label; empty text
    /// is allowed, while line breaks/control characters and overlong text are
    /// rejected before any keystore mutation.
    pub fn add_inline_secret(
        &mut self,
        display: &str,
        plaintext: &str,
    ) -> Result<(SecretBlock, SecretSummary)> {
        self.add_inline_secret_with_kind(SecretKind::Generic, display, plaintext)
    }

    /// Same as [`Self::add_inline_secret`] while preserving an explicit kind for
    /// CLI presentation. Display validation is identical for every kind.
    pub fn add_inline_secret_with_kind(
        &mut self,
        kind: SecretKind,
        display: &str,
        plaintext: &str,
    ) -> Result<(SecretBlock, SecretSummary)> {
        validate_secret_display_text(display)?;
        let label = label_from_display(display);
        self.add_secret_record(kind, label, SecretPolicy::default(), plaintext)
    }

    fn add_secret_record(
        &mut self,
        kind: SecretKind,
        label: String,
        policy: SecretPolicy,
        plaintext: &str,
    ) -> Result<(SecretBlock, SecretSummary)> {
        validate_secret_value(plaintext)?;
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

    /// Re-encrypt an existing secret with its existing data key and a fresh
    /// nonce. The block id/version/algorithm remain unchanged and the keystore
    /// is updated atomically under the vault lock.
    pub fn update_secret(&mut self, id: &str, plaintext: &str) -> Result<SecretBlock> {
        let id = id.trim().to_string();
        validate_secret_id(&id)?;
        validate_secret_value(plaintext)?;
        self.mutate(move |file, master| {
            let wrapped_key = file
                .secrets
                .get(&id)
                .map(|secret| secret.wrapped_key.clone())
                .ok_or_else(|| {
                    CoreError::not_found(format!("secret `{id}` is not in this keystore"))
                })?;
            let dek = open_dek(master, &id, &wrapped_key)?;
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
            let secret = file.secrets.get_mut(&id).ok_or_else(|| {
                CoreError::internal("secret disappeared while updating the keystore")
            })?;
            secret.updated_at = now();
            Ok(block)
        })
    }

    /// Decrypt a Markdown secret block using the program-side keystore. The
    /// returned plaintext is wrapped in `Zeroizing<String>`; callers must not
    /// put it in Markdown, logs, or MCP output unless the user explicitly asks
    /// to return it to the current conversation (`vein_secret_reveal`).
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

    /// Export an encrypted recovery backup JSON string. The backup contains
    /// the master key, each secret's wrapped data key and metadata, and never
    /// any note body. It is encrypted with a key derived from `passphrase`
    /// using PBKDF2-HMAC-SHA256 and ChaCha20-Poly1305; the AEAD AAD binds the
    /// backup format and version.
    pub fn export_backup(&self, passphrase: &str) -> Result<String> {
        check_backup_passphrase(passphrase)?;
        let salt = random_array::<BACKUP_SALT_LEN>()?;
        let nonce = random_nonce()?;
        let mut payload = BackupPayload {
            keystore_version: self.file.version,
            fingerprint: self.file.fingerprint.clone(),
            created_at: self.file.created_at.clone(),
            rotated_at: self.file.rotated_at.clone(),
            master_key: BASE64.encode(self.master.as_slice()),
            secrets: self.file.secrets.clone(),
        };
        let payload_bytes = Zeroizing::new(
            serde_json::to_vec(&payload)
                .map_err(|_| CoreError::internal("failed to serialize secret backup payload"))?,
        );
        payload.master_key.zeroize();
        let key = derive_backup_key(passphrase, &salt, BACKUP_KDF_ITERATIONS)?;
        let ciphertext = seal(&key, &nonce, &backup_aad(BACKUP_VERSION), &payload_bytes)?;
        let envelope = BackupEnvelope {
            format: BACKUP_FORMAT.to_string(),
            version: BACKUP_VERSION,
            kdf: BACKUP_KDF.to_string(),
            iterations: BACKUP_KDF_ITERATIONS,
            salt: BASE64.encode(salt),
            nonce: BASE64.encode(nonce),
            ciphertext: BASE64.encode(ciphertext),
        };
        serde_json::to_string_pretty(&envelope)
            .map_err(|_| CoreError::internal("failed to serialize secret backup envelope"))
    }

    /// Decrypt a recovery backup, validate its envelope, master key
    /// fingerprint, wrapped data keys and metadata, then atomically replace
    /// the keystore at `keystore_path`. The master key is re-protected with
    /// the current path's system credential; notes are never touched.
    pub fn import_backup(
        keystore_path: &Path,
        vault_root: &Path,
        backup: &str,
        passphrase: &str,
    ) -> Result<KeyStoreStatus> {
        check_backup_passphrase(passphrase)?;
        let envelope: BackupEnvelope = serde_json::from_str(backup.trim()).map_err(|_| {
            CoreError::invalid_input("secret backup is not a valid JSON backup envelope")
        })?;
        if envelope.format != BACKUP_FORMAT {
            return Err(CoreError::invalid_input("unsupported secret backup format"));
        }
        if envelope.version != BACKUP_VERSION {
            return Err(CoreError::invalid_input(format!(
                "unsupported secret backup version {}",
                envelope.version
            )));
        }
        if envelope.kdf != BACKUP_KDF {
            return Err(CoreError::invalid_input("unsupported secret backup KDF"));
        }
        if envelope.iterations != BACKUP_KDF_ITERATIONS {
            return Err(CoreError::invalid_input(format!(
                "unsupported secret backup KDF iterations {}",
                envelope.iterations
            )));
        }
        let salt = decode_exact_base64(&envelope.salt, BACKUP_SALT_LEN, "backup salt")?;
        let nonce_bytes = decode_exact_base64(&envelope.nonce, NONCE_LEN, "backup nonce")?;
        let nonce: [u8; NONCE_LEN] = nonce_bytes
            .as_slice()
            .try_into()
            .map_err(|_| CoreError::invalid_input("backup nonce has an invalid length"))?;
        let ciphertext = BASE64
            .decode(envelope.ciphertext.trim())
            .map_err(|_| CoreError::invalid_input("backup ciphertext is not valid base64"))?;
        if ciphertext.len() <= 16 {
            return Err(CoreError::invalid_input(
                "backup ciphertext is too short to contain an authentication tag",
            ));
        }
        let key = derive_backup_key(passphrase, &salt, envelope.iterations)?;
        let plaintext = Zeroizing::new(
            open(&key, &nonce, &backup_aad(envelope.version), &ciphertext).map_err(|_| {
                CoreError::invalid_input(
                    "failed to decrypt secret backup: wrong passphrase or corrupted backup",
                )
            })?,
        );
        let mut payload: BackupPayload = serde_json::from_slice(&plaintext)
            .map_err(|_| CoreError::invalid_input("decrypted secret backup is not valid JSON"))?;
        if payload.keystore_version != KEYSTORE_VERSION {
            return Err(CoreError::invalid_input(format!(
                "unsupported secret keystore version {} in backup",
                payload.keystore_version
            )));
        }
        validate_backup_timestamp(&payload.created_at, "created_at")?;
        if let Some(rotated_at) = payload.rotated_at.as_deref() {
            validate_backup_timestamp(rotated_at, "rotated_at")?;
        }
        let master_b64 = Zeroizing::new(std::mem::take(&mut payload.master_key));
        let master_bytes = Zeroizing::new(
            BASE64
                .decode(master_b64.trim())
                .map_err(|_| CoreError::invalid_input("backup master key is not valid base64"))?,
        );
        let master: Zeroizing<[u8; KEY_LEN]> =
            Zeroizing::new(master_bytes.as_slice().try_into().map_err(|_| {
                CoreError::invalid_input("backup master key has an invalid length")
            })?);
        if key_fingerprint(&master) != payload.fingerprint {
            return Err(CoreError::invalid_input(
                "secret backup master key fingerprint does not match its metadata",
            ));
        }
        let raw_secrets = std::mem::take(&mut payload.secrets);
        let mut secrets = BTreeMap::new();
        for (id, mut record) in raw_secrets {
            validate_secret_id(&id)?;
            record.label = validate_label(&record.label)?;
            validate_backup_timestamp(&record.created_at, "secret.created_at")?;
            validate_backup_timestamp(&record.updated_at, "secret.updated_at")?;
            record.policy = record.policy.normalized().map_err(|_| {
                CoreError::invalid_input(format!(
                    "secret backup entry `{id}` has invalid legacy policy metadata"
                ))
            })?;
            open_dek(&master, &id, &record.wrapped_key).map_err(|_| {
                CoreError::invalid_input(format!(
                    "secret backup entry `{id}` has an unreadable wrapped data key"
                ))
            })?;
            secrets.insert(id, record);
        }
        if let Some(parent) = keystore_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| io_context("failed to create secret keystore directory", err))?;
        }
        let _guard = VaultLock::acquire(vault_root, LOCK_TIMEOUT_MS)?;
        let (scheme, blob) = protect_for_path(&master, keystore_path)?;
        let mut file = KeyStoreFile {
            version: KEYSTORE_VERSION,
            fingerprint: payload.fingerprint,
            key: ProtectedKey { scheme, blob },
            created_at: payload.created_at,
            rotated_at: payload.rotated_at,
            secrets,
            integrity: String::new(),
        };
        save_file(keystore_path, &mut file, &master)?;
        Ok(status_from_file(&file))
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

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    use super::{SecretStore, prune_unreferenced_secrets_with_hook};
    use crate::clock::{Clock, SystemClock};
    use crate::error::ErrorCode;
    use crate::lock::VaultLock;
    use crate::model::{Actor, CreateInput, UpdateInput, WriteContext};
    use crate::secret::render_inline_secret;
    use crate::service::NoteService;

    #[test]
    fn prune_holds_vault_lock_across_scan_and_delete_blocking_new_references() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        let cache = root.path().join("cache");
        let config_dir = root.path().join("config");
        NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
        let note = NoteService::open(&vault, Some(cache), Arc::new(SystemClock) as Arc<dyn Clock>)
            .unwrap();
        let keystore_path = super::default_keystore_path(&config_dir, &note.vault_root);
        let mut store = SecretStore::init_or_open(&keystore_path, &note.vault_root).unwrap();
        let (keep_block, keep) = store.add_inline_secret("保留引用", "keep-secret").unwrap();
        let (orphan_block, orphan) = store
            .add_inline_secret("孤儿引用", "orphan-secret")
            .unwrap();
        drop(store);

        let keep_field = render_inline_secret("保留引用", &keep_block);
        let orphan_field = render_inline_secret("孤儿引用", &orphan_block);
        note.create(
            CreateInput {
                title: "Keep note".into(),
                body: format!("正文 {keep_field}"),
                ..CreateInput::default()
            },
            Actor::Human,
        )
        .unwrap();
        let late = note
            .create(
                CreateInput {
                    title: "Late reference note".into(),
                    body: "初始正文".into(),
                    ..CreateInput::default()
                },
                Actor::Human,
            )
            .unwrap()
            .note;
        let late_id = late.id.clone();
        let late_revision = late.revision.clone();

        let ids = vec![keep.id.clone(), orphan.id.clone()];
        let (scan_tx, scan_rx) = mpsc::channel::<()>();
        let (continue_tx, continue_rx) = mpsc::channel::<()>();
        let note_for_prune = note.clone();
        let config_for_prune = config_dir.clone();
        let ids_for_prune = ids.clone();
        let prune_thread = thread::spawn(move || {
            prune_unreferenced_secrets_with_hook(
                &note_for_prune,
                &config_for_prune,
                &ids_for_prune,
                || {
                    scan_tx.send(()).unwrap();
                    continue_rx.recv().unwrap();
                },
            )
        });

        // The hook fires after the full note scan while the vault lock is held.
        scan_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let busy = match VaultLock::acquire(&note.vault_root, 20) {
            Ok(_) => panic!("vault lock must remain held by prune"),
            Err(error) => error,
        };
        assert_eq!(busy.code, ErrorCode::Busy);

        let (writer_started_tx, writer_started_rx) = mpsc::channel::<()>();
        let (writer_done_tx, writer_done_rx) =
            mpsc::channel::<crate::error::Result<crate::service::NoteView>>();
        let note_for_writer = note.clone();
        let late_id_for_writer = late_id.clone();
        let late_revision_for_writer = late_revision.clone();
        let orphan_field_for_writer = orphan_field.clone();
        let writer = thread::spawn(move || {
            writer_started_tx.send(()).unwrap();
            let result = note_for_writer.update(
                &late_id_for_writer,
                &late_revision_for_writer,
                UpdateInput {
                    append: Some(format!(" {orphan_field_for_writer}")),
                    ..UpdateInput::default()
                },
                &WriteContext::human(),
            );
            writer_done_tx.send(result).unwrap();
        });
        writer_started_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        assert!(
            writer_done_rx
                .recv_timeout(Duration::from_millis(150))
                .is_err(),
            "a note writer must remain blocked while prune holds the vault lock"
        );

        continue_tx.send(()).unwrap();
        let pruned = prune_thread.join().unwrap().unwrap();
        assert_eq!(pruned, vec![orphan.id.clone()]);
        let written = writer_done_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        assert_eq!(written.id, late_id);
        writer.join().unwrap();

        // The late writer only got the lock after prune committed. Its note now
        // references an id whose key entry prune just removed, so the caller has
        // to recreate the secret instead of racing an insert into the scan gap.
        let reopened = SecretStore::open(&keystore_path, &note.vault_root).unwrap();
        assert!(reopened.secret(&keep.id).is_some());
        assert!(reopened.secret(&orphan.id).is_none());
        assert_eq!(
            &*reopened.decrypt_block(&keep_block).unwrap(),
            "keep-secret"
        );
        let late_note = note.read_by_id(&late_id).unwrap();
        assert!(late_note.body.contains(&orphan_field));
    }
}
