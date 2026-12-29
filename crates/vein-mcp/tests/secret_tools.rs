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
    SecretBlock, SecretKind, SecretPolicy, SecretStore, default_keystore_path,
};
use vein_mcp::McpAccess;
use vein_mcp::server::handle_message;

struct SecretEnv {
    _temp: TempDir,
    note: NoteService,
    config_dir: std::path::PathBuf,
    block: SecretBlock,
    id: String,
}

fn setup_with_secret(plaintext: &str) -> SecretEnv {
    let temp = tempfile::tempdir().unwrap();
    let vault = temp.path().join("vault");
    let cache = temp.path().join("cache");
    let config_dir = temp.path().join("config");
    NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
    let note =
        NoteService::open(&vault, Some(cache), Arc::new(SystemClock) as Arc<dyn Clock>).unwrap();
    let keystore = default_keystore_path(&config_dir, &note.vault_root);
    let mut store = SecretStore::init_or_open(&keystore, &note.vault_root).unwrap();
    let (block, summary) = store
        .add_secret(
            SecretKind::Token,
            "测试访问令牌",
            SecretPolicy::default(),
            plaintext,
        )
        .unwrap();
    SecretEnv {
        _temp: temp,
        note,
        config_dir,
        block,
        id: summary.id,
    }
}

fn access(config_dir: Option<std::path::PathBuf>) -> McpAccess {
    McpAccess::new(McpPermissions::NONE).with_config_dir(config_dir)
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

#[test]
fn list_returns_metadata_only_and_unconfigured_or_empty_keystores_are_explicit() {
    let env = setup_with_secret("list-secret-plaintext");
    let plaintext = "list-secret-plaintext";
    let called = call_tool(
        &env.note,
        access(Some(env.config_dir.clone())),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(called["isError"], false);
    let structured = &called["structuredContent"];
    assert_eq!(structured["keystore"]["initialized"], true);
    assert_eq!(structured["secrets"][0]["id"], env.id);
    assert_eq!(structured["secrets"][0]["kind"], "token");
    assert_eq!(structured["secrets"][0]["label"], "测试访问令牌");
    assert_eq!(
        structured["secrets"][0]["policy"]["allow_plaintext_to_chat"],
        false
    );
    let text = body_text(&called);
    assert!(!text.contains(plaintext));
    assert!(!text.contains(&env.block.ciphertext));
    assert!(!text.contains(&env.block.nonce));
    assert!(!called.to_string().contains(plaintext));

    let without_config = call_tool(&env.note, access(None), "vein_secret_list", json!({}));
    assert_eq!(error_code(&without_config), Some("READ_ONLY"));
    assert_eq!(
        without_config["structuredContent"]["error"]["details"]["reason"],
        "secret_keystore_not_configured"
    );

    let empty_config = env._temp.path().join("fresh-config");
    let empty = call_tool(
        &env.note,
        access(Some(empty_config)),
        "vein_secret_list",
        json!({}),
    );
    assert_eq!(empty["isError"], false);
    assert_eq!(empty["structuredContent"]["keystore"]["initialized"], false);
    assert_eq!(empty["structuredContent"]["secrets"], json!([]));
}

#[test]
fn reveal_is_denied_by_default_and_only_works_after_explicit_policy_opt_in() {
    let env = setup_with_secret("reveal-secret-plaintext");
    let plaintext = "reveal-secret-plaintext";
    let denied = call_tool(
        &env.note,
        access(Some(env.config_dir.clone())),
        "vein_secret_reveal",
        json!({ "block": &env.block }),
    );
    assert_eq!(denied["isError"], true);
    assert_eq!(error_code(&denied), Some("READ_ONLY"));
    assert_eq!(
        denied["structuredContent"]["error"]["details"]["reason"],
        "secret_plaintext_not_allowed"
    );
    assert!(!body_text(&denied).contains(plaintext));
    assert!(!denied.to_string().contains(plaintext));

    let keystore = default_keystore_path(&env.config_dir, &env.note.vault_root);
    let mut store = SecretStore::open(&keystore, &env.note.vault_root).unwrap();
    store
        .set_policy(
            &env.id,
            SecretPolicy {
                allow_plaintext_to_chat: true,
                allow_url_prefixes: vec![],
            },
        )
        .unwrap();
    let allowed = call_tool(
        &env.note,
        access(Some(env.config_dir.clone())),
        "vein_secret_reveal",
        json!({ "block": &env.block }),
    );
    assert_eq!(allowed["isError"], false);
    assert_eq!(allowed["structuredContent"]["plaintext"], plaintext);
    assert!(body_text(&allowed).contains(plaintext));
}

#[test]
fn http_use_injects_secret_only_at_the_broker_and_redacts_reflected_plaintext() {
    let env = setup_with_secret("topsecret-value-123");
    let plaintext = "topsecret-value-123";

    let denied = call_tool(
        &env.note,
        access(Some(env.config_dir.clone())),
        "vein_secret_use",
        json!({
            "block": &env.block,
            "action": "http_request",
            "url": "https://api.github.com/user"
        }),
    );
    assert_eq!(error_code(&denied), Some("READ_ONLY"));
    assert_eq!(
        denied["structuredContent"]["error"]["details"]["reason"],
        "secret_url_not_allowed"
    );
    assert!(!denied.to_string().contains(plaintext));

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

    let keystore = default_keystore_path(&env.config_dir, &env.note.vault_root);
    let mut store = SecretStore::open(&keystore, &env.note.vault_root).unwrap();
    store
        .set_policy(
            &env.id,
            SecretPolicy {
                allow_plaintext_to_chat: false,
                allow_url_prefixes: vec![format!("http://{addr}")],
            },
        )
        .unwrap();
    let allowed = call_tool(
        &env.note,
        access(Some(env.config_dir.clone())),
        "vein_secret_use",
        json!({
            "block": &env.block,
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
    let serialized = allowed.to_string();
    assert!(!serialized.contains(plaintext), "{serialized}");
    assert!(!body_text(&allowed).contains(plaintext));
}
