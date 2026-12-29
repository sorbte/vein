use std::fs;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use tempfile::tempdir;
use vein_core::ErrorCode;
use vein_core::NoteService;
use vein_core::clock::{Clock, SystemClock};
use vein_core::lock::VaultLock;
use vein_core::model::{Actor, CreateInput};
use vein_core::secret::{
    SECRET_ALG, SecretBlock, SecretKind, SecretPolicy, SecretStore, append_secret_block,
    default_keystore_path, extract_secret_blocks, inspect_keystore_status, mask_secret_blocks,
    prune_unreferenced_secrets, render_inline_secret, replace_secret_block_in_body,
    validate_secret_request_url,
};

fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let root = tempdir().unwrap();
    let vault = root.path().join("vault");
    let config_dir = root.path().join("config");
    fs::create_dir_all(&vault).unwrap();
    let keystore = default_keystore_path(&config_dir, &vault);
    (root, vault, keystore)
}

fn setup_prune_vault() -> (
    tempfile::TempDir,
    NoteService,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    let root = tempdir().unwrap();
    let vault = root.path().join("vault");
    let cache = root.path().join("cache");
    let config_dir = root.path().join("config");
    NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
    let note =
        NoteService::open(&vault, Some(cache), Arc::new(SystemClock) as Arc<dyn Clock>).unwrap();
    let keystore = default_keystore_path(&config_dir, &note.vault_root);
    (root, note, config_dir, keystore)
}

fn create_note(note: &NoteService, title: &str, body: &str) -> String {
    note.create(
        CreateInput {
            title: title.into(),
            body: body.into(),
            ..CreateInput::default()
        },
        Actor::Human,
    )
    .unwrap()
    .note
    .id
}

#[test]
fn keystore_is_generated_outside_vault_and_roundtrips_ciphertext_only() {
    let (root, vault, keystore) = setup();
    assert!(!inspect_keystore_status(&keystore).unwrap().initialized);
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let status = store.status();
    assert!(status.initialized);
    assert!(status.fingerprint.as_deref().unwrap().starts_with("MK-"));
    assert_eq!(status.secrets_count, Some(0));
    assert!(keystore.starts_with(root.path().join("config")));
    assert!(!keystore.starts_with(&vault));

    let plaintext = "correct horse battery staple";
    let (block, summary) = store
        .add_secret(
            SecretKind::Password,
            "Gmail 主密码",
            SecretPolicy::default(),
            plaintext,
        )
        .unwrap();
    assert_eq!(summary.kind, SecretKind::Password);
    assert_eq!(summary.label, "Gmail 主密码");
    assert!(
        serde_json::to_value(&summary)
            .unwrap()
            .get("policy")
            .is_none()
    );
    let rendered = append_secret_block("普通正文", &block);
    assert!(rendered.contains("```vein-secret"));
    assert!(!rendered.contains(plaintext));
    let json = serde_json::to_string(&block).unwrap();
    assert!(!json.contains(plaintext));
    assert_eq!(extract_secret_blocks(&rendered), vec![block.clone()]);
    assert_eq!(&*store.decrypt_block(&block).unwrap(), plaintext);

    let keystore_text = fs::read_to_string(&keystore).unwrap();
    assert!(!keystore_text.contains(plaintext));
    assert_eq!(store.list_secrets().len(), 1);
    assert_eq!(store.list_secrets()[0].label, "Gmail 主密码");

    let reopened = SecretStore::open(&keystore, &vault).unwrap();
    assert_eq!(&*reopened.decrypt_block(&block).unwrap(), plaintext);
    assert_eq!(reopened.status().fingerprint, status.fingerprint);

    let second = SecretStore::init_or_open(&keystore, &vault).unwrap();
    assert_eq!(second.status().fingerprint, status.fingerprint);
}

#[test]
fn inline_secret_roundtrips_escaped_display_and_empty_display_stores_safely() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let display = "主密码 \\ 备份]说明";
    let (block, summary) = store
        .add_inline_secret(display, "inline-secret-value")
        .unwrap();
    assert_eq!(summary.kind, SecretKind::Generic);
    assert!(!summary.label.is_empty());
    assert!(summary.label.contains("主密码"));
    assert!(
        serde_json::to_value(&summary)
            .unwrap()
            .get("policy")
            .is_none()
    );
    let field = render_inline_secret(display, &block);
    assert!(field.starts_with("[主密码 \\\\ 备份\\]说明](vein-secret:"));
    assert!(!field.contains("inline-secret-value"));
    let body = format!("公开正文\n\n{field}\n");
    assert_eq!(extract_secret_blocks(&body), vec![block.clone()]);
    let masked = mask_secret_blocks(&body);
    assert!(masked.contains("公开正文"));
    assert!(masked.contains(display));
    assert!(!masked.contains("vein-secret"));
    assert!(!masked.contains(&block.ciphertext));
    assert!(!masked.contains(&block.nonce));
    assert_eq!(
        &*store.decrypt_block(&block).unwrap(),
        "inline-secret-value"
    );

    let (empty_block, empty_summary) = store.add_inline_secret("", "empty-display-value").unwrap();
    assert_eq!(empty_summary.kind, SecretKind::Generic);
    assert!(!empty_summary.label.trim().is_empty());
    assert!(empty_summary.label.chars().count() <= 160);
    assert!(!empty_summary.label.chars().any(char::is_control));
    let empty_field = render_inline_secret("", &empty_block);
    assert!(empty_field.starts_with("[](vein-secret:"));
    assert_eq!(
        &*store.decrypt_block(&empty_block).unwrap(),
        "empty-display-value"
    );

    let before_keystore = fs::read(&keystore).unwrap();
    let before_count = store.list_secrets().len();
    for invalid_display in [
        "第一行\n第二行".to_string(),
        "第一行\r\n第二行".to_string(),
        "制表\t符".to_string(),
        "控制\u{0007}符".to_string(),
        "分隔\u{2028}符".to_string(),
        "显".repeat(161),
    ] {
        let error = store
            .add_inline_secret(&invalid_display, "should-not-be-stored")
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);
        assert_eq!(
            error
                .details
                .as_ref()
                .and_then(|details| details.get("field"))
                .and_then(Value::as_str),
            Some("display_text")
        );
    }
    assert_eq!(
        fs::read(&keystore).unwrap(),
        before_keystore,
        "invalid display text must not mutate the keystore"
    );
    assert_eq!(store.list_secrets().len(), before_count);

    let max_display = "显".repeat(160);
    let (max_block, max_summary) = store
        .add_inline_secret(&max_display, "max-display-value")
        .unwrap();
    assert_eq!(max_summary.label.chars().count(), 160);
    assert_eq!(
        &*store.decrypt_block(&max_block).unwrap(),
        "max-display-value"
    );

    let (kind_block, kind_summary) = store
        .add_inline_secret_with_kind(SecretKind::Token, "", "kind-empty-display")
        .unwrap();
    assert_eq!(kind_summary.kind, SecretKind::Token);
    assert!(!kind_summary.label.trim().is_empty());
    assert_eq!(
        &*store.decrypt_block(&kind_block).unwrap(),
        "kind-empty-display"
    );

    let reopened = SecretStore::open(&keystore, &vault).unwrap();
    assert_eq!(
        &*reopened.decrypt_block(&block).unwrap(),
        "inline-secret-value"
    );
}

#[test]
fn tampered_ciphertext_or_keystore_fails_to_decrypt_or_open() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (mut block, _) = store
        .add_inline_secret("测试密钥", "sk-test-value")
        .unwrap();
    let mut bytes = BASE64.decode(block.ciphertext.trim()).unwrap();
    bytes[0] ^= 0x01;
    block.ciphertext = BASE64.encode(bytes);
    assert!(store.decrypt_block(&block).is_err());

    let mut text = fs::read_to_string(&keystore).unwrap();
    text = text.replace("\"fingerprint\": \"MK-", "\"fingerprint\": \"XX-");
    fs::write(&keystore, text).unwrap();
    assert!(SecretStore::open(&keystore, &vault).is_err());
}

#[test]
fn editing_a_policy_flag_in_the_keystore_json_is_still_detected() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    store
        .add_secret(
            SecretKind::Token,
            "legacy policy tamper check",
            SecretPolicy::default(),
            "value",
        )
        .unwrap();
    let text = fs::read_to_string(&keystore).unwrap();
    let tampered = text.replace(
        "\"allow_plaintext_to_chat\": false",
        "\"allow_plaintext_to_chat\": true",
    );
    assert_ne!(tampered, text);
    fs::write(&keystore, tampered).unwrap();
    let error = SecretStore::open(&keystore, &vault).unwrap_err();
    assert!(
        error.to_string().contains("integrity check failed"),
        "unexpected error: {error}"
    );
}

#[test]
fn request_url_validation_has_no_whitelist_but_keeps_scheme_and_structure_guards() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (_block, summary) = store.add_inline_secret("部署令牌", "token-value").unwrap();
    assert!(
        serde_json::to_value(&summary)
            .unwrap()
            .get("policy")
            .is_none()
    );

    for url in [
        "https://api.github.com/repos",
        "https://api.github.com/repos/owner/name",
        "http://127.0.0.1:8080/local/path",
        "http://localhost:3000/x",
        "http://[::1]:8080/x",
    ] {
        assert!(
            validate_secret_request_url(url).is_ok(),
            "should accept {url}"
        );
    }
    for url in [
        "http://api.github.com/repos",
        "http://example.com/local",
        "https://user:pass@api.github.com/repos",
        "https://api.github.com/repos?limit=1",
        "https://api.github.com/repos#fragment",
        "https://api.github.com/repos/%2e%2e/orgs/x",
        "https://api.github.com/repos%2Fowner%2Fname",
        "https://api.github.com/repos/a%252fb",
        "ftp://example.com/x",
        "not a url",
    ] {
        assert!(
            validate_secret_request_url(url).is_err(),
            "should reject {url}"
        );
    }
}

#[test]
fn update_secret_reencrypts_with_new_nonce_and_existing_data_key() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let display = "数据库密码";
    let (old_block, summary) = store.add_inline_secret(display, "old-secret").unwrap();
    let before: Value = serde_json::from_str(&fs::read_to_string(&keystore).unwrap()).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let new_block = store.update_secret(&summary.id, "new-secret").unwrap();
    let after: Value = serde_json::from_str(&fs::read_to_string(&keystore).unwrap()).unwrap();

    assert_eq!(new_block.id, old_block.id);
    assert_eq!(new_block.v, old_block.v);
    assert_eq!(new_block.alg, old_block.alg);
    assert_ne!(new_block.nonce, old_block.nonce);
    assert_ne!(new_block.ciphertext, old_block.ciphertext);
    assert_eq!(&*store.decrypt_block(&new_block).unwrap(), "new-secret");
    assert_eq!(
        before["secrets"][&summary.id]["wrapped_key"], after["secrets"][&summary.id]["wrapped_key"],
        "update_secret must reuse the existing data key"
    );
    assert_eq!(
        before["secrets"][&summary.id]["created_at"],
        after["secrets"][&summary.id]["created_at"]
    );
    assert_ne!(
        before["secrets"][&summary.id]["updated_at"],
        after["secrets"][&summary.id]["updated_at"]
    );
    let listed = &store.list_secrets()[0];
    assert_eq!(listed.id, summary.id);
    assert_eq!(listed.label, summary.label);

    let old_field = render_inline_secret(display, &old_block);
    let body = format!("前文 {old_field} 后文");
    let replaced = replace_secret_block_in_body(&body, &summary.id, &new_block).unwrap();
    assert!(replaced.inline);
    assert_eq!(replaced.field, render_inline_secret(display, &new_block));
    assert!(!replaced.body.contains(&old_block.ciphertext));
    assert!(replaced.body.contains("vein-secret:"));
    assert_eq!(
        extract_secret_blocks(&replaced.body),
        vec![new_block.clone()]
    );

    let empty = store.update_secret(&summary.id, "").unwrap_err();
    assert_eq!(empty.code, ErrorCode::InvalidInput);
    let oversized = "x".repeat(1024 * 1024 + 1);
    let too_large = store.update_secret(&summary.id, &oversized).unwrap_err();
    assert_eq!(too_large.code, ErrorCode::InvalidInput);
    let missing = store.update_secret("sec_missing", "value").unwrap_err();
    assert_eq!(missing.code, ErrorCode::NotFound);

    let reopened = SecretStore::open(&keystore, &vault).unwrap();
    assert_eq!(&*reopened.decrypt_block(&new_block).unwrap(), "new-secret");
}

#[test]
fn rotating_master_key_rewraps_data_keys_without_rewriting_markdown() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (block, summary) = store
        .add_secret(
            SecretKind::Password,
            "数据库密码",
            SecretPolicy {
                allow_plaintext_to_chat: true,
                allow_url_prefixes: vec![],
            },
            "rotate-me",
        )
        .unwrap();
    let before_fingerprint = store.status().fingerprint.unwrap();
    let before_markdown = append_secret_block("notes", &block);
    let status = store.rotate_master_key().unwrap();
    assert_ne!(
        status.fingerprint.as_deref(),
        Some(before_fingerprint.as_str())
    );
    assert_eq!(status.secrets_count, Some(1));
    assert_eq!(append_secret_block("notes", &block), before_markdown);
    assert_eq!(&*store.decrypt_block(&block).unwrap(), "rotate-me");
    let listed = &store.list_secrets()[0];
    assert_eq!(listed.id, summary.id);
    let reopened = SecretStore::open(&keystore, &vault).unwrap();
    assert_eq!(&*reopened.decrypt_block(&block).unwrap(), "rotate-me");
    assert_eq!(reopened.status().fingerprint, status.fingerprint);
}

#[test]
fn search_index_projection_excludes_inline_and_legacy_secret_ciphertext() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (inline_block, _) = store
        .add_inline_secret("可见标签", "PLAINTEXT-inline-token")
        .unwrap();
    let (fence_block, _) = store
        .add_secret(
            SecretKind::Generic,
            "隐藏内容",
            SecretPolicy::default(),
            "PLAINTEXT-fence-token",
        )
        .unwrap();
    let body = format!(
        "普通正文 searchable-word\n\n{}\n\n{}",
        render_inline_secret("可见标签", &inline_block),
        append_secret_block("", &fence_block)
    );
    let masked = mask_secret_blocks(&body);
    assert!(masked.contains("searchable-word"));
    assert!(masked.contains("可见标签"));
    assert!(!masked.contains("PLAINTEXT-inline-token"));
    assert!(!masked.contains("PLAINTEXT-fence-token"));
    assert!(!masked.contains(&inline_block.ciphertext));
    assert!(!masked.contains(&fence_block.ciphertext));
    assert!(!masked.contains("vein-secret"));

    let (text, code) = vein_core::index::extract_text_and_code(&body);
    assert!(text.contains("searchable-word"));
    assert!(text.contains("可见标签"));
    for projection in [&text, &code] {
        assert!(!projection.contains("PLAINTEXT-inline-token"));
        assert!(!projection.contains("PLAINTEXT-fence-token"));
        assert!(!projection.contains(&inline_block.ciphertext));
        assert!(!projection.contains(&fence_block.ciphertext));
        assert!(!projection.contains("vein-secret"));
    }
}

#[test]
fn backup_export_import_roundtrip_and_rejections_leave_old_keystore_unchanged() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (block, summary) = store
        .add_inline_secret("恢复测试", "backup-secret-value")
        .unwrap();
    let fingerprint = store.status().fingerprint.unwrap();
    let passphrase = "correct horse battery staple";
    let backup = store.export_backup(passphrase).unwrap();
    let envelope: Value = serde_json::from_str(&backup).unwrap();
    assert_eq!(envelope["format"], "vein-secret-backup");
    assert_eq!(envelope["version"], 1);
    assert_eq!(envelope["kdf"], "pbkdf2-hmac-sha256");
    assert_eq!(envelope["iterations"], 600_000);
    for field in ["salt", "nonce", "ciphertext"] {
        assert!(
            envelope[field]
                .as_str()
                .is_some_and(|value| !value.is_empty()),
            "missing {field}"
        );
    }
    for field in ["master_key", "secrets", "fingerprint", "wrapped_key"] {
        assert!(
            envelope.get(field).is_none(),
            "envelope must not expose plaintext backup payload field {field}"
        );
    }
    assert!(!backup.contains("backup-secret-value"));

    let before_bytes = fs::read(&keystore).unwrap();
    let short = SecretStore::import_backup(&keystore, &vault, &backup, "short").unwrap_err();
    assert_eq!(short.code, ErrorCode::InvalidInput);
    assert_eq!(fs::read(&keystore).unwrap(), before_bytes);

    let invalid_json =
        SecretStore::import_backup(&keystore, &vault, "not json", passphrase).unwrap_err();
    assert_eq!(invalid_json.code, ErrorCode::InvalidInput);
    assert_eq!(fs::read(&keystore).unwrap(), before_bytes);

    for (key, value) in [
        ("format", json!("other")),
        ("version", json!(2)),
        ("iterations", json!(1)),
        ("kdf", json!("scrypt")),
        ("salt", json!("AAAA")),
        ("nonce", json!("AAAA")),
    ] {
        let mut tampered = envelope.clone();
        tampered[key] = value;
        let error = SecretStore::import_backup(
            &keystore,
            &vault,
            &serde_json::to_string(&tampered).unwrap(),
            passphrase,
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput, "{key}");
        assert_eq!(fs::read(&keystore).unwrap(), before_bytes, "{key}");
    }

    let mut tampered = envelope.clone();
    let mut ciphertext = BASE64
        .decode(tampered["ciphertext"].as_str().unwrap())
        .unwrap();
    ciphertext[0] ^= 0x01;
    tampered["ciphertext"] = json!(BASE64.encode(ciphertext));
    let tampered_text = serde_json::to_string(&tampered).unwrap();
    for pass in ["wrong-passphrase-but-long", passphrase] {
        let error =
            SecretStore::import_backup(&keystore, &vault, &tampered_text, pass).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);
        assert_eq!(fs::read(&keystore).unwrap(), before_bytes);
    }

    let wrong = SecretStore::import_backup(&keystore, &vault, &backup, "wrong-passphrase-but-long")
        .unwrap_err();
    assert_eq!(wrong.code, ErrorCode::InvalidInput);
    assert_eq!(fs::read(&keystore).unwrap(), before_bytes);

    // Replace an existing, different keystore with the backup.
    fs::remove_file(&keystore).unwrap();
    let mut other = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (other_block, other_summary) = other
        .add_inline_secret("另一把钥匙", "other-secret")
        .unwrap();
    assert_ne!(
        other.status().fingerprint.as_deref(),
        Some(fingerprint.as_str())
    );
    let status = SecretStore::import_backup(&keystore, &vault, &backup, passphrase).unwrap();
    assert!(status.initialized);
    assert_eq!(status.fingerprint.as_deref(), Some(fingerprint.as_str()));
    assert_eq!(status.secrets_count, Some(1));
    let restored = SecretStore::open(&keystore, &vault).unwrap();
    assert_eq!(
        &*restored.decrypt_block(&block).unwrap(),
        "backup-secret-value"
    );
    assert_eq!(restored.list_secrets()[0].id, summary.id);
    assert!(
        !restored
            .list_secrets()
            .iter()
            .any(|item| item.id == other_summary.id)
    );
    assert_eq!(
        restored.decrypt_block(&other_block).unwrap_err().code,
        ErrorCode::NotFound
    );
}

#[test]
fn backup_passphrase_requires_twelve_unicode_characters() {
    let (_root, vault, keystore) = setup();
    let store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let too_short = "12345678901";
    assert_eq!(too_short.chars().count(), 11);
    let error = store.export_backup(too_short).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidInput);
    let error = SecretStore::import_backup(&keystore, &vault, "{}", too_short).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidInput);
    let twelve_unicode = "密码密码密码密码密码密码";
    assert_eq!(twelve_unicode.chars().count(), 12);
    let backup = store.export_backup(twelve_unicode).unwrap();
    assert!(backup.contains("vein-secret-backup"));
}

#[test]
fn prune_empty_ids_is_noop_without_lock_or_keystore() {
    let (_root, note, config_dir, keystore) = setup_prune_vault();
    let guard = VaultLock::acquire(&note.vault_root, 5_000).unwrap();
    let empty: Vec<String> = Vec::new();
    assert!(
        prune_unreferenced_secrets(&note, &config_dir, &empty)
            .unwrap()
            .is_empty()
    );
    let blanks = vec![String::new(), "   ".to_string()];
    assert!(
        prune_unreferenced_secrets(&note, &config_dir, &blanks)
            .unwrap()
            .is_empty()
    );
    assert!(!keystore.exists());
    assert!(!config_dir.join("secrets").exists());
    drop(guard);
}

#[test]
fn prune_without_keystore_returns_only_unreferenced_ids_and_never_creates_one() {
    let (_root, note, config_dir, keystore) = setup_prune_vault();
    let referenced_id = "sec_referenced_without_keystore";
    let block = SecretBlock {
        v: 1,
        id: referenced_id.to_string(),
        alg: SECRET_ALG.to_string(),
        nonce: "bm9uY2U=".to_string(),
        ciphertext: "Y2lwaGVydGV4dA==".to_string(),
    };
    let field = render_inline_secret("仅笔记引用", &block);
    create_note(&note, "无钥库引用笔记", &format!("正文 {field}"));
    let ids = vec![
        "sec_missing_a".to_string(),
        referenced_id.to_string(),
        "  sec_missing_a  ".to_string(),
        String::new(),
    ];
    let pruned = prune_unreferenced_secrets(&note, &config_dir, &ids).unwrap();
    assert_eq!(pruned, vec!["sec_missing_a".to_string()]);
    assert!(!keystore.exists());
    assert!(!config_dir.join("secrets").exists());
}

#[test]
fn prune_removes_only_unreferenced_requested_ids_across_inline_and_legacy_fences() {
    let (_root, note, config_dir, keystore) = setup_prune_vault();
    let mut store = SecretStore::init_or_open(&keystore, &note.vault_root).unwrap();
    let (keep_inline_block, keep_inline) = store
        .add_inline_secret("行内保留", "keep-inline-value")
        .unwrap();
    let (keep_fence_block, keep_fence) = store
        .add_secret(
            SecretKind::Password,
            "围栏保留",
            SecretPolicy::default(),
            "keep-fence-value",
        )
        .unwrap();
    let (orphan_inline_block, orphan_inline) = store
        .add_inline_secret("待删行内", "orphan-inline-value")
        .unwrap();
    let (orphan_fence_block, orphan_fence) = store
        .add_secret(
            SecretKind::ApiKey,
            "待删围栏",
            SecretPolicy::default(),
            "orphan-fence-value",
        )
        .unwrap();
    let (unrequested_block, unrequested) = store
        .add_inline_secret("未请求", "unrequested-value")
        .unwrap();
    drop(store);

    let keep_inline_field = render_inline_secret("行内保留", &keep_inline_block);
    let keep_fence_body = append_secret_block("", &keep_fence_block);
    let orphan_inline_field = render_inline_secret("待删行内", &orphan_inline_block);
    create_note(
        &note,
        "引用保留笔记",
        &format!(
            "真实引用 {keep_inline_field}\n\n{keep_fence_body}\n\n代码示例 `{orphan_inline_field}`"
        ),
    );

    let ids = vec![
        keep_inline.id.clone(),
        format!("  {}  ", keep_fence.id),
        format!(" {} ", orphan_inline.id),
        orphan_fence.id.clone(),
        orphan_inline.id.clone(),
        "sec_missing_prune".to_string(),
        String::new(),
        "   ".to_string(),
    ];
    let pruned = prune_unreferenced_secrets(&note, &config_dir, &ids).unwrap();
    assert_eq!(
        pruned,
        vec![
            orphan_inline.id.clone(),
            orphan_fence.id.clone(),
            "sec_missing_prune".to_string()
        ]
    );

    let reopened = SecretStore::open(&keystore, &note.vault_root).unwrap();
    let listed_ids: Vec<String> = reopened
        .list_secrets()
        .into_iter()
        .map(|secret| secret.id)
        .collect();
    assert!(listed_ids.contains(&keep_inline.id));
    assert!(listed_ids.contains(&keep_fence.id));
    assert!(listed_ids.contains(&unrequested.id));
    assert!(!listed_ids.contains(&orphan_inline.id));
    assert!(!listed_ids.contains(&orphan_fence.id));
    assert_eq!(
        &*reopened.decrypt_block(&keep_inline_block).unwrap(),
        "keep-inline-value"
    );
    assert_eq!(
        &*reopened.decrypt_block(&keep_fence_block).unwrap(),
        "keep-fence-value"
    );
    assert_eq!(
        &*reopened.decrypt_block(&unrequested_block).unwrap(),
        "unrequested-value"
    );
    assert_eq!(
        reopened
            .decrypt_block(&orphan_inline_block)
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );
    assert_eq!(
        reopened
            .decrypt_block(&orphan_fence_block)
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );

    let after_bytes = fs::read(&keystore).unwrap();
    let again = prune_unreferenced_secrets(
        &note,
        &config_dir,
        &[
            orphan_inline.id.clone(),
            orphan_fence.id.clone(),
            "  sec_missing_prune  ".to_string(),
        ],
    )
    .unwrap();
    assert_eq!(
        again,
        vec![
            orphan_inline.id.clone(),
            orphan_fence.id.clone(),
            "sec_missing_prune".to_string()
        ]
    );
    assert_eq!(
        fs::read(&keystore).unwrap(),
        after_bytes,
        "already absent requested ids must not rewrite the keystore"
    );
    let keep_only = prune_unreferenced_secrets(
        &note,
        &config_dir,
        &[keep_inline.id.clone(), keep_fence.id.clone()],
    )
    .unwrap();
    assert!(keep_only.is_empty());
    assert_eq!(fs::read(&keystore).unwrap(), after_bytes);
}

#[test]
fn prune_rejects_corrupt_keystore_without_modifying_files() {
    let (_root, note, config_dir, keystore) = setup_prune_vault();
    let mut store = SecretStore::init_or_open(&keystore, &note.vault_root).unwrap();
    let (keep_block, _keep) = store.add_inline_secret("保留", "keep-value").unwrap();
    let (_orphan_block, orphan) = store.add_inline_secret("孤儿", "orphan-value").unwrap();
    drop(store);
    let keep_field = render_inline_secret("保留", &keep_block);
    create_note(&note, "损坏钥库引用笔记", &format!("正文 {keep_field}"));

    let original = fs::read_to_string(&keystore).unwrap();
    let tampered_integrity = original.replace("\"integrity\": \"", "\"integrity\": \"00");
    assert_ne!(tampered_integrity, original);
    let tampered_fingerprint = original.replace("\"fingerprint\": \"MK-", "\"fingerprint\": \"XX-");
    assert_ne!(tampered_fingerprint, original);
    for (label, content) in [
        ("invalid json", "not json".to_string()),
        ("tampered integrity", tampered_integrity),
        ("tampered fingerprint", tampered_fingerprint),
    ] {
        fs::write(&keystore, content).unwrap();
        let before = fs::read(&keystore).unwrap();
        let error =
            prune_unreferenced_secrets(&note, &config_dir, std::slice::from_ref(&orphan.id))
                .unwrap_err();
        assert_eq!(error.code, ErrorCode::Internal, "{label}: {error}");
        assert_eq!(fs::read(&keystore).unwrap(), before, "{label}");
    }
}
