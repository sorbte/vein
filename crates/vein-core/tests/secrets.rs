use std::fs;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use tempfile::tempdir;
use vein_core::secret::{
    SecretKind, SecretPolicy, SecretStore, append_secret_block, default_keystore_path,
    extract_secret_blocks, inspect_keystore_status, mask_secret_blocks, validate_request_url,
};

fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let root = tempdir().unwrap();
    let vault = root.path().join("vault");
    let config_dir = root.path().join("config");
    fs::create_dir_all(&vault).unwrap();
    let keystore = default_keystore_path(&config_dir, &vault);
    (root, vault, keystore)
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
    assert!(!summary.policy.allow_plaintext_to_chat);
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
fn tampered_ciphertext_or_keystore_fails_to_decrypt_or_open() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (mut block, _) = store
        .add_secret(
            SecretKind::ApiKey,
            "测试密钥",
            SecretPolicy::default(),
            "sk-test-value",
        )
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
fn editing_a_policy_flag_in_the_keystore_json_is_detected() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    store
        .add_secret(
            SecretKind::Token,
            "policy tamper check",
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
fn policy_controls_url_prefixes_and_reveal_is_off_by_default() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (_block, summary) = store
        .add_secret(
            SecretKind::Token,
            "部署令牌",
            SecretPolicy::default(),
            "token-value",
        )
        .unwrap();
    assert!(!summary.policy.allow_plaintext_to_chat);
    assert!(summary.policy.allow_url_prefixes.is_empty());

    let prefix = "https://api.github.com/repos";
    let updated = store
        .set_policy(
            &summary.id,
            SecretPolicy {
                allow_plaintext_to_chat: false,
                allow_url_prefixes: vec![
                    prefix.to_string(),
                    "http://127.0.0.1:8080/local".to_string(),
                ],
            },
        )
        .unwrap();
    assert_eq!(updated.policy.allow_url_prefixes.len(), 2);

    let allowed = [
        "https://api.github.com/repos",
        "https://api.github.com/repos/owner/name?limit=1",
        "http://127.0.0.1:8080/local/path",
    ];
    for url in allowed {
        assert!(
            validate_request_url(url, &updated.policy.allow_url_prefixes).is_ok(),
            "{url}"
        );
    }
    let denied = [
        "https://api.github.com/repositories",
        "https://api.github.com/orgs/x",
        "http://api.github.com/repos",
        "https://user:pass@api.github.com/repos",
        "http://example.com/local",
        "https://api.github.com/repos/%2e%2e/orgs/x",
        "https://api.github.com/repos%2Fowner%2Fname",
        "https://api.github.com/repos/a%252fb",
    ];
    for url in denied {
        assert!(
            validate_request_url(url, &updated.policy.allow_url_prefixes).is_err(),
            "{url}"
        );
    }
    assert!(
        store
            .set_policy(
                &summary.id,
                SecretPolicy {
                    allow_plaintext_to_chat: false,
                    allow_url_prefixes: vec!["http://example.com".to_string()],
                },
            )
            .is_err()
    );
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
    assert!(listed.policy.allow_plaintext_to_chat);
    let reopened = SecretStore::open(&keystore, &vault).unwrap();
    assert_eq!(&*reopened.decrypt_block(&block).unwrap(), "rotate-me");
    assert_eq!(reopened.status().fingerprint, status.fingerprint);
}

#[test]
fn search_index_projection_excludes_secret_fences_entirely() {
    let (_root, vault, keystore) = setup();
    let mut store = SecretStore::init_or_open(&keystore, &vault).unwrap();
    let (block, _) = store
        .add_secret(
            SecretKind::Generic,
            "隐藏内容",
            SecretPolicy::default(),
            "PLAINTEXT-search-token",
        )
        .unwrap();
    let body = format!(
        "普通正文 searchable-word\n\n{}",
        append_secret_block("", &block)
    );
    let masked = mask_secret_blocks(&body);
    assert!(!masked.contains("PLAINTEXT-search-token"));
    assert!(!masked.contains(&block.ciphertext));
    assert!(masked.contains("searchable-word"));
    let (text, code) = vein_core::index::extract_text_and_code(&body);
    assert!(text.contains("searchable-word"));
    for projection in [&text, &code] {
        assert!(!projection.contains("PLAINTEXT-search-token"));
        assert!(!projection.contains(&block.ciphertext));
    }
}
