use std::io::{Read as _, Write};
use std::net::TcpListener;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tempfile::TempDir;
use vein_core::NoteService;
use vein_core::clock::{Clock, SystemClock};
use vein_core::config::McpPermissions;
use vein_core::secret::{
    SecretBlock, SecretStore, default_keystore_path, encode_inline_secret_payload,
    extract_secret_blocks, render_inline_secret,
};
use vein_mcp::McpAccess;
use vein_mcp::server::handle_message;

const ENCRYPT: McpPermissions = McpPermissions::new(false, false, false).with_encrypt(true);
const MODIFY_ENCRYPT: McpPermissions = McpPermissions::new(false, true, false).with_encrypt(true);
const WRITER_ENCRYPT: McpPermissions = McpPermissions::new(true, true, false).with_encrypt(true);
const WRITE_ALL: McpPermissions = McpPermissions::new(true, true, true);

struct BaseEnv {
    _temp: TempDir,
    note: NoteService,
    config_dir: std::path::PathBuf,
}

impl BaseEnv {
    fn access(&self, permissions: McpPermissions) -> McpAccess {
        McpAccess::new(permissions).with_config_dir(Some(self.config_dir.clone()))
    }
}

struct SecretEnv {
    base: BaseEnv,
    block: SecretBlock,
    display: String,
    id: String,
    field: String,
}

impl SecretEnv {
    fn access(&self, permissions: McpPermissions) -> McpAccess {
        self.base.access(permissions)
    }
}

fn setup_base() -> BaseEnv {
    let temp = tempfile::tempdir().unwrap();
    let vault = temp.path().join("vault");
    let cache = temp.path().join("cache");
    let config_dir = temp.path().join("config");
    NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
    let note =
        NoteService::open(&vault, Some(cache), Arc::new(SystemClock) as Arc<dyn Clock>).unwrap();
    BaseEnv {
        _temp: temp,
        note,
        config_dir,
    }
}

fn setup_with_secret(plaintext: &str) -> SecretEnv {
    let base = setup_base();
    let keystore = default_keystore_path(&base.config_dir, &base.note.vault_root);
    let mut store = SecretStore::init_or_open(&keystore, &base.note.vault_root).unwrap();
    let display = "测试访问令牌".to_string();
    let (block, summary) = store.add_inline_secret(&display, plaintext).unwrap();
    let field = render_inline_secret(&display, &block);
    SecretEnv {
        base,
        block,
        display,
        id: summary.id,
        field,
    }
}

fn ensure_keystore(base: &BaseEnv) {
    let keystore = default_keystore_path(&base.config_dir, &base.note.vault_root);
    SecretStore::init_or_open(&keystore, &base.note.vault_root).unwrap();
}

fn call_tool(note: &NoteService, access: McpAccess, name: &str, arguments: Value) -> Value {
    let line = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": name, "arguments": arguments }
    });
    handle_message(note, access, &line.to_string()).unwrap()["result"].clone()
}

fn error_code(result: &Value) -> Option<&str> {
    result["structuredContent"]["error"]["code"].as_str()
}

fn body_text(result: &Value) -> String {
    result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn assert_no_secret(result: &Value, plaintext: &str) {
    assert!(
        !result.to_string().contains(plaintext),
        "response leaked plaintext: {result}"
    );
    assert!(!body_text(result).contains(plaintext));
}

fn assert_permission_denied(
    result: &Value,
    tool: &str,
    required_permission: &str,
    granted: &[&str],
) {
    assert_eq!(result["isError"], true, "{tool}: {result}");
    let error = &result["structuredContent"]["error"];
    assert_eq!(error["code"], "READ_ONLY", "{tool}: {error}");
    assert_eq!(error["retryable"], false, "{tool}: {error}");
    let details = &error["details"];
    assert_eq!(details["reason"], "permission_disabled", "{tool}: {error}");
    assert_eq!(
        details["required_permission"], required_permission,
        "{tool}: {error}"
    );
    assert_eq!(details["permissions"], json!(granted), "{tool}: {error}");
    assert_eq!(details["tool"], tool, "{tool}: {error}");
    let hint = error["hint"].as_str().unwrap();
    assert!(hint.contains("写权限"), "{tool}: {hint}");
    if required_permission == "encrypt" {
        assert!(hint.contains("加密"), "{tool}: {hint}");
        assert!(hint.contains("--allow-encrypt true"), "{tool}: {hint}");
    }
}

#[test]
fn all_secret_tools_require_encrypt_and_update_also_requires_modify() {
    let env = setup_with_secret("perm-secret-LEAK-base-000");
    let base = &env.base;
    let calls = [
        ("vein_secret_list", json!({})),
        (
            "vein_secret_encrypt",
            json!({"display_text": "显示", "plaintext": "LEAK-PERM-ENCRYPT-111"}),
        ),
        (
            "vein_secret_update",
            json!({
                "id": "note_placeholder",
                "expected_revision": "rev",
                "secret_id": env.id,
                "plaintext": "LEAK-PERM-UPDATE-222"
            }),
        ),
        (
            "vein_secret_use",
            json!({
                "block": env.block,
                "action": "http_request",
                "url": "https://example.com/resource"
            }),
        ),
        ("vein_secret_reveal", json!({"block": env.field})),
    ];
    for (tool, args) in calls {
        let result = call_tool(&base.note, base.access(WRITE_ALL), tool, args);
        assert_permission_denied(&result, tool, "encrypt", &["create", "modify", "delete"]);
        assert_no_secret(&result, "perm-secret-LEAK-base-000");
        assert_no_secret(&result, "LEAK-PERM-ENCRYPT-111");
        assert_no_secret(&result, "LEAK-PERM-UPDATE-222");
    }

    // With encrypt but without modify, only the note-updating tool is denied.
    let update_without_modify = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_update",
        json!({
            "id": "note_placeholder",
            "expected_revision": "rev",
            "secret_id": env.id,
            "plaintext": "LEAK-PERM-UPDATE-333"
        }),
    );
    assert_permission_denied(
        &update_without_modify,
        "vein_secret_update",
        "modify",
        &["encrypt"],
    );
    assert_no_secret(&update_without_modify, "LEAK-PERM-UPDATE-333");
    assert_no_secret(&update_without_modify, "perm-secret-LEAK-base-000");
}

#[test]
fn list_returns_metadata_only_and_unconfigured_or_empty_keystores_are_explicit() {
    let env = setup_with_secret("list-secret-plaintext-9271");
    let base = &env.base;
    let plaintext = "list-secret-plaintext-9271";

    let no_encrypt = call_tool(
        &base.note,
        base.access(McpPermissions::NONE),
        "vein_secret_list",
        json!({}),
    );
    assert_permission_denied(&no_encrypt, "vein_secret_list", "encrypt", &[]);

    let called = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(called["isError"], false);
    let structured = &called["structuredContent"];
    assert_eq!(structured["keystore"]["initialized"], true);
    let entry = &structured["secrets"][0];
    assert_eq!(entry["id"], env.id);
    assert_eq!(entry["kind"], "generic");
    assert_eq!(entry["label"], env.display);
    assert!(entry.as_object().unwrap().get("policy").is_none());
    assert!(entry["created_at"].is_string());
    assert!(entry["updated_at"].is_string());
    assert_no_secret(&called, plaintext);
    assert!(!called.to_string().contains(&env.block.ciphertext));
    assert!(!called.to_string().contains(&env.block.nonce));

    let without_config = call_tool(
        &base.note,
        McpAccess::new(ENCRYPT),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(error_code(&without_config), Some("READ_ONLY"));
    assert_eq!(
        without_config["structuredContent"]["error"]["details"]["reason"],
        "secret_keystore_not_configured"
    );

    let empty_config = base._temp.path().join("fresh-config");
    let empty = call_tool(
        &base.note,
        McpAccess::new(ENCRYPT).with_config_dir(Some(empty_config)),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(empty["isError"], false);
    assert_eq!(empty["structuredContent"]["keystore"]["initialized"], false);
    assert_eq!(empty["structuredContent"]["secrets"], json!([]));
    assert!(body_text(&empty).contains("自动初始化"));
}

#[test]
fn reveal_accepts_all_block_reference_forms_without_policy_gate() {
    let plaintext = "reveal-secret-plaintext-9271";
    let env = setup_with_secret(plaintext);
    let payload = encode_inline_secret_payload(&env.block).unwrap();
    let token = format!("vein-secret:{payload}");
    let forms = [json!(env.block), json!(env.field), json!(token)];
    for block_arg in forms {
        let allowed = call_tool(
            &env.base.note,
            env.access(ENCRYPT),
            "vein_secret_reveal",
            json!({ "block": block_arg }),
        );
        assert_eq!(allowed["isError"], false, "{allowed}");
        assert_eq!(allowed["structuredContent"]["plaintext"], plaintext);
        assert!(
            allowed["structuredContent"]["warning"]
                .as_str()
                .unwrap()
                .contains("无法撤回")
        );
    }

    let invalid = call_tool(
        &env.base.note,
        env.access(ENCRYPT),
        "vein_secret_reveal",
        json!({ "block": "vein-secret:***not-valid" }),
    );
    assert_eq!(invalid["isError"], true);
    assert_eq!(error_code(&invalid), Some("INVALID_INPUT"));
    assert_eq!(invalid["structuredContent"]["error"]["field"], "block");
    assert_no_secret(&invalid, plaintext);
}

#[test]
fn http_use_without_whitelist_rejects_illegal_urls_and_redacts_reflected_plaintext() {
    let plaintext = "topsecret-value-123";
    let env = setup_with_secret(plaintext);

    for (url, label) in [
        ("http://example.com/local", "non-loopback http"),
        ("https://api.github.com/user?limit=1", "query"),
        ("https://api.github.com/user#frag", "fragment"),
        ("https://user:pass@api.github.com/user", "userinfo"),
        (
            "https://api.github.com/user/%2e%2e/admin",
            "encoded traversal",
        ),
    ] {
        let denied = call_tool(
            &env.base.note,
            env.access(ENCRYPT),
            "vein_secret_use",
            json!({
                "block": &env.block,
                "action": "http_request",
                "url": url
            }),
        );
        assert_eq!(denied["isError"], true, "{label}: {denied}");
        assert_eq!(error_code(&denied), Some("INVALID_INPUT"), "{label}");
        assert_eq!(
            denied["structuredContent"]["error"]["field"], "url",
            "{label}"
        );
        assert_no_secret(&denied, plaintext);
    }

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let observed = Arc::new(std::sync::Mutex::new(String::new()));
    let observed_in_server = Arc::clone(&observed);
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    // On Windows an accepted socket can inherit the listener's
                    // non-blocking mode; switch it to blocking so the request
                    // read wait is deterministic instead of racing the client.
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut request = Vec::new();
                    let mut buffer = [0u8; 1024];
                    loop {
                        match stream.read(&mut buffer) {
                            Ok(0) => break,
                            Ok(read) => {
                                request.extend_from_slice(&buffer[..read]);
                                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    let request = String::from_utf8_lossy(&request).to_string();
                    *observed_in_server.lock().unwrap() = request.clone();
                    let body = format!("{{\"echo\":\"{plaintext}\",\"ok\":true}}");
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes());
                    let _ = stream.flush();
                    return;
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                Err(_) => return,
            }
        }
    });

    // No per-secret whitelist exists anymore: a loopback http URL works even
    // though the secret's legacy allow_url_prefixes list is empty.
    let allowed = call_tool(
        &env.base.note,
        env.access(ENCRYPT),
        "vein_secret_use",
        json!({
            "block": &env.field,
            "action": "http_request",
            "method": "GET",
            "url": format!("http://{addr}/echo")
        }),
    );
    server.join().unwrap();
    let request = observed.lock().unwrap().clone();
    assert!(request.starts_with("GET /echo HTTP/1.1\r\n"));
    assert!(
        request.to_ascii_lowercase().contains(&format!(
            "authorization: bearer {}",
            plaintext.to_ascii_lowercase()
        )),
        "broker did not inject the expected Authorization header: {request}"
    );

    assert_eq!(allowed["isError"], false, "{allowed}");
    let structured = &allowed["structuredContent"];
    assert_eq!(structured["status"], 200);
    assert_eq!(structured["secret_returned"], false);
    assert_eq!(structured["redacted"], true);
    assert_eq!(structured["body"], "{\"echo\":\"[REDACTED]\",\"ok\":true}");
    assert_no_secret(&allowed, plaintext);
}

#[test]
fn encrypt_owner_write_read_list_and_secret_update_workflow() {
    let env = setup_base();
    let base = &env;
    // Creating/encrypting a secret in the desktop app or local CLI initializes
    // the keystore before MCP encrypt/update tools can use it.
    ensure_keystore(base);
    let plaintext1 = "AI-SECRET-one-9271";
    let plaintext2 = "AI-SECRET-two-9271";

    let encrypted = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_secret_encrypt",
        json!({ "display_text": "显示文本", "plaintext": plaintext1 }),
    );
    assert_eq!(encrypted["isError"], false, "{encrypted}");
    assert_no_secret(&encrypted, plaintext1);
    let structured = &encrypted["structuredContent"];
    let secret_id = structured["secret_id"].as_str().unwrap().to_string();
    let field = structured["field"].as_str().unwrap().to_string();
    assert!(secret_id.starts_with("sec_"));
    assert!(field.starts_with("[显示文本](vein-secret:"), "{field}");
    assert_eq!(structured["block"]["id"], secret_id);
    assert_eq!(structured["note_written"], false);
    assert_eq!(structured["secret_returned"], false);
    assert_eq!(structured["kind"], "generic");
    assert_eq!(structured["label"], "显示文本");

    let listed = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(listed["isError"], false, "{listed}");
    let secrets = listed["structuredContent"]["secrets"].as_array().unwrap();
    let entry = secrets
        .iter()
        .find(|entry| entry["id"] == secret_id)
        .expect("encrypted secret must be listed");
    assert!(entry.as_object().unwrap().get("policy").is_none());
    assert_eq!(entry["kind"], "generic");
    assert_eq!(entry["label"], "显示文本");
    assert_no_secret(&listed, plaintext1);

    // The owner puts the returned field verbatim into a normal note write.
    let created = call_tool(
        &base.note,
        base.access(WRITER_ENCRYPT),
        "vein_create",
        json!({
            "title": "Owner Secret Note",
            "body": format!("公开正文 searchable-public-word\n\n{field}")
        }),
    );
    assert_eq!(created["isError"], false, "{created}");
    let note_id = created["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let created_rev = created["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();
    let read = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    let raw = read["structuredContent"]["raw"].as_str().unwrap();
    assert!(raw.contains(&field));
    assert!(raw.contains("searchable-public-word"));
    assert!(!raw.contains(plaintext1));
    let blocks = extract_secret_blocks(raw);
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0].id, secret_id);

    let updated = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &created_rev,
            "secret_id": &secret_id,
            "plaintext": plaintext2
        }),
    );
    assert_eq!(updated["isError"], false, "{updated}");
    assert_no_secret(&updated, plaintext1);
    assert_no_secret(&updated, plaintext2);
    let updated_structured = &updated["structuredContent"];
    let updated_field = updated_structured["field"].as_str().unwrap().to_string();
    let updated_rev = updated_structured["revision"].as_str().unwrap().to_string();
    assert_ne!(updated_rev, created_rev);
    assert_ne!(updated_field, field);
    assert!(
        updated_field.starts_with("[显示文本](vein-secret:"),
        "{updated_field}"
    );
    assert_eq!(updated_structured["secret_id"], secret_id);
    assert_eq!(updated_structured["secret_returned"], false);

    let read_updated = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    let raw_updated = read_updated["structuredContent"]["raw"].as_str().unwrap();
    assert!(raw_updated.contains(&updated_field));
    assert!(!raw_updated.contains(&field));
    assert!(raw_updated.contains("显示文本"));
    assert!(!raw_updated.contains(plaintext1));
    assert!(!raw_updated.contains(plaintext2));
    assert_eq!(
        read_updated["structuredContent"]["revision"],
        updated_rev.as_str()
    );

    let revealed = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_secret_reveal",
        json!({ "block": &updated_field }),
    );
    assert_eq!(revealed["isError"], false, "{revealed}");
    assert_eq!(revealed["structuredContent"]["plaintext"], plaintext2);

    // Stale revisions fail with stable REVISION_CONFLICT semantics and never
    // leak the submitted plaintext or modify the note.
    let stale = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &created_rev,
            "secret_id": &secret_id,
            "plaintext": "LEAK-CONFLICT-9271"
        }),
    );
    assert_eq!(stale["isError"], true, "{stale}");
    let stale_error = &stale["structuredContent"]["error"];
    assert_eq!(stale_error["code"], "REVISION_CONFLICT");
    assert_eq!(stale_error["retryable"], true);
    assert_eq!(stale_error["current_revision"], updated_rev.as_str());
    assert_no_secret(&stale, "LEAK-CONFLICT-9271");
    assert_no_secret(&stale, plaintext1);
    assert_no_secret(&stale, plaintext2);
    let read_after_stale = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    assert_eq!(
        read_after_stale["structuredContent"]["raw"]
            .as_str()
            .unwrap(),
        raw_updated
    );
    assert_eq!(
        read_after_stale["structuredContent"]["revision"],
        updated_rev.as_str()
    );

    // Errors must not echo plaintext or alter the note.
    let empty_encrypt = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_secret_encrypt",
        json!({ "display_text": "空值", "plaintext": "" }),
    );
    assert_eq!(empty_encrypt["isError"], true);
    assert_eq!(error_code(&empty_encrypt), Some("INVALID_INPUT"));
    assert_no_secret(&empty_encrypt, plaintext1);
    assert_no_secret(&empty_encrypt, plaintext2);

    let missing_secret = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &updated_rev,
            "secret_id": "sec_missing01",
            "plaintext": "LEAK-MISSING-9271"
        }),
    );
    assert_eq!(missing_secret["isError"], true);
    assert_eq!(error_code(&missing_secret), Some("NOT_FOUND"));
    assert_no_secret(&missing_secret, "LEAK-MISSING-9271");
    let read_after_errors = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    assert_eq!(
        read_after_errors["structuredContent"]["raw"]
            .as_str()
            .unwrap(),
        raw_updated
    );
}

#[test]
fn secret_update_requires_exactly_one_matching_field_and_does_not_leak_plaintext() {
    let env = setup_base();
    let base = &env;
    ensure_keystore(base);
    let encrypted = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_secret_encrypt",
        json!({ "display_text": "重复测试", "plaintext": "SECRET-DUP-base" }),
    );
    assert_eq!(encrypted["isError"], false, "{encrypted}");
    let secret_id = encrypted["structuredContent"]["secret_id"]
        .as_str()
        .unwrap()
        .to_string();
    let field = encrypted["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    let body = format!("前文\n\n{field}\n\n中间\n\n{field}");
    let created = call_tool(
        &base.note,
        base.access(WRITER_ENCRYPT),
        "vein_create",
        json!({ "title": "Duplicate Field Note", "body": body }),
    );
    assert_eq!(created["isError"], false, "{created}");
    let note_id = created["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let revision = created["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();

    let duplicate = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &revision,
            "secret_id": &secret_id,
            "plaintext": "LEAK-DUPLICATE-9271"
        }),
    );
    assert_eq!(duplicate["isError"], true, "{duplicate}");
    assert_eq!(error_code(&duplicate), Some("INVALID_INPUT"));
    assert_eq!(
        duplicate["structuredContent"]["error"]["details"]["occurrences"],
        2
    );
    assert_no_secret(&duplicate, "LEAK-DUPLICATE-9271");
    let read = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    assert_eq!(read["structuredContent"]["revision"], revision.as_str());
    assert_eq!(read["structuredContent"]["body"].as_str().unwrap(), body);

    let empty = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &revision,
            "secret_id": &secret_id,
            "plaintext": ""
        }),
    );
    assert_eq!(empty["isError"], true);
    assert_eq!(error_code(&empty), Some("INVALID_INPUT"));
    assert_no_secret(&empty, "SECRET-DUP-base");
    let read_after = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    assert_eq!(
        read_after["structuredContent"]["body"].as_str().unwrap(),
        body
    );
}

#[test]
fn encrypt_rejects_multiline_display_without_writing_and_allows_empty_display() {
    let env = setup_with_secret("existing-secret-LEAK-000");
    let base = &env.base;
    let keystore = default_keystore_path(&base.config_dir, &base.note.vault_root);
    let before_bytes = std::fs::read(&keystore).unwrap();
    let before_list = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_list",
        json!({}),
    );
    let before_count = before_list["structuredContent"]["secrets"]
        .as_array()
        .unwrap()
        .len();

    for display in [
        "第一行\n第二行".to_string(),
        "第一行\r\n第二行".to_string(),
        "制表\t符".to_string(),
        "控制\u{0007}符".to_string(),
        "显".repeat(161),
    ] {
        let leak = "LEAK-MULTILINE-DISPLAY-9271";
        let result = call_tool(
            &base.note,
            env.access(ENCRYPT),
            "vein_secret_encrypt",
            json!({ "display_text": display, "plaintext": leak }),
        );
        assert_eq!(result["isError"], true, "{result}");
        assert_eq!(error_code(&result), Some("INVALID_INPUT"), "{result}");
        assert_eq!(
            result["structuredContent"]["error"]["field"], "display_text",
            "{result}"
        );
        assert_eq!(
            result["structuredContent"]["error"]["details"]["field"], "display_text",
            "{result}"
        );
        assert!(!result.to_string().contains("vein-secret:"), "{result}");
        assert_no_secret(&result, leak);
        assert_eq!(std::fs::read(&keystore).unwrap(), before_bytes);
    }
    let after_list = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(
        after_list["structuredContent"]["secrets"]
            .as_array()
            .unwrap()
            .len(),
        before_count
    );

    let plaintext1 = "EMPTY-DISPLAY-SECRET-9271";
    let encrypted = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_encrypt",
        json!({ "display_text": "", "plaintext": plaintext1 }),
    );
    assert_eq!(encrypted["isError"], false, "{encrypted}");
    assert_no_secret(&encrypted, plaintext1);
    let field = encrypted["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    let secret_id = encrypted["structuredContent"]["secret_id"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(field.starts_with("[](vein-secret:"), "{field}");
    assert!(
        !encrypted["structuredContent"]["label"]
            .as_str()
            .unwrap()
            .trim()
            .is_empty()
    );
    let created = call_tool(
        &base.note,
        base.access(WRITER_ENCRYPT),
        "vein_create",
        json!({
            "title": "Empty Display Secret Note",
            "body": format!("公开正文\n\n{field}")
        }),
    );
    assert_eq!(created["isError"], false, "{created}");
    let note_id = created["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let revision = created["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();

    let plaintext2 = "EMPTY-DISPLAY-NEW-9271";
    let updated = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &revision,
            "secret_id": &secret_id,
            "plaintext": plaintext2
        }),
    );
    assert_eq!(updated["isError"], false, "{updated}");
    assert_no_secret(&updated, plaintext1);
    assert_no_secret(&updated, plaintext2);
    let updated_field = updated["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        updated_field.starts_with("[](vein-secret:"),
        "{updated_field}"
    );
    assert_ne!(updated_field, field);

    let read = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    let raw = read["structuredContent"]["raw"].as_str().unwrap();
    assert!(raw.contains(&updated_field));
    assert!(raw.contains("[](vein-secret:"));
    assert!(!raw.contains(&field));
    assert!(!raw.contains(plaintext1));
    assert!(!raw.contains(plaintext2));

    let revealed = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_reveal",
        json!({ "block": &updated_field }),
    );
    assert_eq!(revealed["isError"], false, "{revealed}");
    assert_eq!(revealed["structuredContent"]["plaintext"], plaintext2);
}

#[test]
fn secret_update_ignores_inline_code_example_with_same_id() {
    let env = setup_base();
    let base = &env;
    ensure_keystore(base);
    let plaintext1 = "REAL-SECRET-CODE-9271";
    let plaintext2 = "REAL-SECRET-CODE-NEW-9271";
    let encrypted = call_tool(
        &base.note,
        base.access(ENCRYPT),
        "vein_secret_encrypt",
        json!({ "display_text": "真实", "plaintext": plaintext1 }),
    );
    assert_eq!(encrypted["isError"], false, "{encrypted}");
    let secret_id = encrypted["structuredContent"]["secret_id"]
        .as_str()
        .unwrap()
        .to_string();
    let field = encrypted["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    let block: SecretBlock =
        serde_json::from_value(encrypted["structuredContent"]["block"].clone()).unwrap();
    let example = render_inline_secret("示例", &block);
    let body = format!("真实字段 {field} 与代码 `{example}` 结束");
    let created = call_tool(
        &base.note,
        base.access(WRITER_ENCRYPT),
        "vein_create",
        json!({ "title": "Code Example Secret Note", "body": body }),
    );
    assert_eq!(created["isError"], false, "{created}");
    let note_id = created["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let revision = created["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();

    let updated = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": &note_id,
            "expected_revision": &revision,
            "secret_id": &secret_id,
            "plaintext": plaintext2
        }),
    );
    assert_eq!(updated["isError"], false, "{updated}");
    assert_no_secret(&updated, plaintext1);
    assert_no_secret(&updated, plaintext2);
    let updated_field = updated["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(updated_field.starts_with("[真实](vein-secret:"));
    assert_ne!(updated_field, field);

    let read = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_read",
        json!({ "id": &note_id }),
    );
    let raw = read["structuredContent"]["raw"].as_str().unwrap();
    assert!(raw.contains(&updated_field));
    assert!(raw.contains(&format!("`{example}`")), "{raw}");
    assert!(!raw.contains(&field));
    let revealed = call_tool(
        &base.note,
        env.access(ENCRYPT),
        "vein_secret_reveal",
        json!({ "block": &updated_field }),
    );
    assert_eq!(revealed["isError"], false, "{revealed}");
    assert_eq!(revealed["structuredContent"]["plaintext"], plaintext2);
}

#[test]
fn list_and_backlinks_mask_secret_fields_and_never_return_plaintext_or_ciphertext() {
    let env = setup_with_secret("BACKLINK-LEAK-PLAINTEXT-9271");
    let base = &env.base;
    let plaintext = "BACKLINK-LEAK-PLAINTEXT-9271";
    let payload = env
        .field
        .split_once("vein-secret:")
        .expect("inline field carries a secret payload")
        .1
        .trim_end_matches(')')
        .to_string();
    assert!(!payload.is_empty());

    let target = call_tool(
        &base.note,
        base.access(WRITE_ALL),
        "vein_create",
        json!({
            "title": "Secret Backlink Target",
            "body": "## 目标\n\n目标段落内容 ^blk1\n"
        }),
    );
    assert_eq!(target["isError"], false, "{target}");
    let target_id = target["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Put the link before the field: core link contexts are truncated to 240
    // characters before masking, so this keeps the link in the bounded context
    // while the field's ciphertext is partially cut off and must still be
    // masked (the display text precedes the payload and remains visible).
    let source_body = format!(
        "关联 [[Secret Backlink Target]] 敏感行 {}\n\n另见 [[Secret Backlink Target#^blk1]]\n\nBODY-LEAK-TOKEN-9271",
        env.field
    );
    let source = call_tool(
        &base.note,
        base.access(WRITE_ALL),
        "vein_create",
        json!({
            "title": "Secret Backlink Source",
            "summary": format!("摘要 {}", env.field),
            "body": source_body
        }),
    );
    assert_eq!(source["isError"], false, "{source}");
    let source_id = source["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Metadata listing must not return the note body, the encrypted payload, or
    // the plaintext; inline fields that appear in metadata are masked the same
    // way as search snippets.
    let listed = call_tool(
        &base.note,
        McpAccess::read_only(),
        "vein_list",
        json!({ "include_untrusted": true }),
    );
    assert_eq!(listed["isError"], false, "{listed}");
    let listed_json = listed.to_string();
    assert!(
        !listed_json.contains(plaintext),
        "list leaked plaintext: {listed}"
    );
    assert!(
        !listed_json.contains("vein-secret:"),
        "list leaked ciphertext reference: {listed}"
    );
    assert!(
        !listed_json.contains(&payload),
        "list leaked secret payload: {listed}"
    );
    assert!(
        !listed_json.contains("BODY-LEAK-TOKEN-9271"),
        "list leaked body: {listed}"
    );
    let source_item = listed["structuredContent"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == source_id)
        .expect("source note is listed");
    let summary = source_item["summary"].as_str().unwrap();
    assert!(
        summary.contains("测试访问令牌"),
        "display text should remain: {summary}"
    );
    assert!(!summary.contains(&payload));

    // Backlink context comes from a raw source line that also holds the inline
    // secret field. It must be masked with the search/export masking rule
    // before the backlink is returned in structured or text form.
    let linked = call_tool(
        &base.note,
        McpAccess::read_only(),
        "vein_backlinks",
        json!({ "id": &target_id }),
    );
    assert_eq!(linked["isError"], false, "{linked}");
    assert_eq!(linked["structuredContent"]["total"], 2);
    let linked_json = linked.to_string();
    assert!(
        !linked_json.contains(plaintext),
        "backlinks leaked plaintext: {linked}"
    );
    assert!(
        !linked_json.contains("vein-secret:"),
        "backlinks leaked ciphertext reference: {linked}"
    );
    assert!(
        !linked_json.contains(&payload),
        "backlinks leaked payload: {linked}"
    );
    assert!(
        !linked_json.contains("BODY-LEAK-TOKEN-9271"),
        "backlinks leaked body: {linked}"
    );
    let source_link = linked["structuredContent"]["backlinks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|link| link["source_id"] == source_id && link["kind"] == "wikilink")
        .expect("wikilink backlink from the secret-bearing source line");
    let context = source_link["context"].as_str().unwrap();
    assert!(
        context.contains("测试访问令牌"),
        "masked display text expected: {context}"
    );
    assert!(
        context.contains("Secret Backlink Target"),
        "link context expected: {context}; response: {linked}"
    );
    assert!(!context.contains(&payload));
    let payload_prefix: String = payload.chars().take(16).collect();
    assert!(
        !linked_json.contains(&payload_prefix),
        "backlinks leaked truncated ciphertext prefix: {linked}"
    );

    let block_linked = call_tool(
        &base.note,
        McpAccess::read_only(),
        "vein_backlinks",
        json!({ "id": &target_id, "block": "blk1" }),
    );
    assert_eq!(block_linked["isError"], false, "{block_linked}");
    assert_eq!(block_linked["structuredContent"]["total"], 1);
    assert!(
        !block_linked.to_string().contains(plaintext),
        "block backlinks leaked plaintext"
    );
    assert!(
        !block_linked.to_string().contains(&payload),
        "block backlinks leaked payload"
    );
    let payload_prefix: String = payload.chars().take(16).collect();

    // A secret-bearing value accidentally passed in the wrong argument must
    // not be echoed back by argument-validation or not-found errors.
    for (tool, arguments) in [
        ("vein_list", json!({ "limit": env.field })),
        ("vein_backlinks", json!({ "id": env.field })),
    ] {
        let rejected = call_tool(&base.note, McpAccess::read_only(), tool, arguments);
        assert_eq!(rejected["isError"], true, "{tool}: {rejected}");
        let rejected_json = rejected.to_string();
        assert!(
            !rejected_json.contains(plaintext),
            "{tool} error leaked plaintext: {rejected}"
        );
        assert!(
            !rejected_json.contains("vein-secret:"),
            "{tool} error leaked ciphertext reference: {rejected}"
        );
        assert!(
            !rejected_json.contains(&payload_prefix),
            "{tool} error leaked ciphertext prefix: {rejected}"
        );
    }
}
