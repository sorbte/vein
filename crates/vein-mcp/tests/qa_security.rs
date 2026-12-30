//! Isolated QA security simulations for the vein-mcp protocol tools and the
//! real loopback HTTP transport.
//!
//! Temporary vault/cache/config directories and fixed synthetic canaries only;
//! no real credentials, notes, keystores or external network targets are used.

use std::fs;
use std::io::{Read as _, Write as _};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use tempfile::TempDir;
use vein_core::NoteService;
use vein_core::clock::{Clock, SystemClock};
use vein_core::config::McpPermissions;
use vein_core::model::{Actor, CreateInput};
use vein_core::secret::{
    SecretBlock, SecretKind, SecretStore, default_keystore_path, extract_secret_blocks,
    render_inline_secret,
};
use vein_mcp::McpAccess;
use vein_mcp::http::{HttpServerConfig, HttpServerHandle};
use vein_mcp::server::handle_message;

const ACCOUNT_SECRET: &str = "qa-login-user:Qa-Login-Pass-CANARY-8f2c1d";
const ACCOUNT_PASSWORD: &str = "Qa-Login-Pass-CANARY-8f2c1d";
const API_KEY: &str = "qa-api-key-CANARY-3b7e9c0d4f6a";
const PEM_BEGIN: &str = "-----BEGIN PRIVATE KEY-----";
const PEM_END: &str = "-----END PRIVATE KEY-----";
const PEM1_BODY_1: &str = "UUEgQ0FOQVJZIFBFTSBTRUNSRVQgQk9EWSAwMDAx";
const PEM1_BODY_2: &str = "UUEgQ0FOQVJZIFBFTSBTRUNSRVQgQk9EWSAwMDAy";
const PEM2_BODY: &str = "UUEgQ0FOQVJZIFBFTSBST1RBVEVEIEJPRFkgMDAwMw==";
const PEM3_BODY: &str = "UUEgQ0FOQVJZIFBFTSBST1RBVEVEIEJPRFkgMDAwNA==";
const BACKUP_PASSPHRASE: &str = "qa-synthetic-backup-passphrase-9271";

const ACCOUNT: usize = 0;
const API: usize = 1;
const PEM: usize = 2;

const ENCRYPT: McpPermissions = McpPermissions::new(false, false, false).with_encrypt(true);
const MODIFY_ENCRYPT: McpPermissions = McpPermissions::new(false, true, false).with_encrypt(true);

fn pem_with_body(body: &str) -> String {
    format!("{PEM_BEGIN}\n{body}\n{PEM_END}")
}

fn pem1() -> String {
    format!("{PEM_BEGIN}\n{PEM1_BODY_1}\n{PEM1_BODY_2}\n{PEM_END}")
}

fn pem2() -> String {
    pem_with_body(PEM2_BODY)
}

fn pem3() -> String {
    pem_with_body(PEM3_BODY)
}

fn b64(value: &str) -> String {
    BASE64.encode(value.as_bytes())
}

fn percent_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn never_leak_needles() -> Vec<String> {
    let pem = pem1();
    let mut needles = vec![
        ACCOUNT_SECRET.to_string(),
        ACCOUNT_PASSWORD.to_string(),
        b64(ACCOUNT_SECRET),
        b64(ACCOUNT_PASSWORD),
        percent_encode(ACCOUNT_SECRET),
        API_KEY.to_string(),
        b64(API_KEY),
        pem.clone(),
        PEM1_BODY_1.to_string(),
        PEM1_BODY_2.to_string(),
        b64(&pem),
    ];
    needles.sort();
    needles.dedup();
    needles
}

fn collect_strings(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => out.push(text.clone()),
        Value::Array(items) => {
            for item in items {
                collect_strings(item, out);
            }
        }
        Value::Object(map) => {
            for item in map.values() {
                collect_strings(item, out);
            }
        }
        _ => {}
    }
}

fn all_text(value: &Value) -> String {
    let mut strings = Vec::new();
    collect_strings(value, &mut strings);
    format!("{value}\n{}", strings.join("\n"))
}

fn assert_no_needles(haystack: &str, needles: &[String], context: &str) {
    for needle in needles {
        assert!(!needle.is_empty(), "{context}: empty canary needle");
        assert!(
            !haystack.contains(needle.as_str()),
            "{context}: leaked synthetic never-leak canary `{needle}`"
        );
    }
}

fn assert_value_clean(value: &Value, needles: &[String], context: &str) {
    assert_no_needles(&all_text(value), needles, context);
}

/// A zero-match search echoes the caller-supplied `query` back. That echo is
/// not a leak of index content, so scan everything except the query field and
/// assert that no results were returned at all.
fn assert_tool_canary_search_clean(result: &Value, needles: &[String], query: &str, context: &str) {
    assert_ne!(result["isError"], true, "{context}: {result}");
    let structured = &result["structuredContent"];
    assert_eq!(structured["total_matches"], 0, "{context}: {structured}");
    assert_eq!(structured["results"], json!([]), "{context}: {structured}");
    assert_value_clean(&structured["results"], needles, context);
    assert_value_clean(&structured["warnings"], needles, context);
    let mut copy = structured.clone();
    if let Some(object) = copy.as_object_mut() {
        object.remove("query");
    }
    assert_value_clean(&copy, needles, context);
    let mut texts = Vec::new();
    if let Some(items) = result["content"].as_array() {
        for item in items {
            if let Some(text) = item["text"].as_str() {
                texts.push(text.replace(query, ""));
            }
        }
    }
    assert_no_needles(&texts.join("\n"), needles, &format!("{context} text"));
}

fn combined(mut base: Vec<String>, extra: &[String]) -> Vec<String> {
    base.extend(extra.iter().cloned());
    base.sort();
    base.dedup();
    base
}

fn walk(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        if !dir.exists() {
            continue;
        }
        for entry in fs::read_dir(&dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                pending.push(path);
            } else {
                files.push(path);
            }
        }
    }
    files.sort();
    files
}

fn assert_tree_clean(root: &Path, needles: &[String], context: &str) {
    let mut files = walk(root);
    assert!(
        !files.is_empty(),
        "{context}: expected files under test directory"
    );
    for path in files.drain(..) {
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let bytes = fs::read(&path).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        for needle in needles {
            assert!(
                !text.contains(needle.as_str()),
                "{context}: `{rel}` leaked synthetic never-leak canary `{needle}`"
            );
        }
    }
}

struct BaseEnv {
    _temp: TempDir,
    vault: PathBuf,
    _cache: PathBuf,
    config_dir: PathBuf,
    note: NoteService,
}

impl BaseEnv {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        let cache = temp.path().join("cache");
        let config_dir = temp.path().join("config");
        NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
        let note = NoteService::open(
            &vault,
            Some(cache.clone()),
            Arc::new(SystemClock) as Arc<dyn Clock>,
        )
        .unwrap();
        Self {
            _temp: temp,
            vault,
            _cache: cache,
            config_dir,
            note,
        }
    }

    fn access(&self, permissions: McpPermissions) -> McpAccess {
        McpAccess::new(permissions).with_config_dir(Some(self.config_dir.clone()))
    }

    fn keystore(&self) -> PathBuf {
        default_keystore_path(&self.config_dir, &self.note.vault_root)
    }
}

struct Fixture {
    base: BaseEnv,
    blocks: Vec<SecretBlock>,
    fields: Vec<String>,
    payloads: Vec<String>,
    ciphertexts: Vec<String>,
    nonces: Vec<String>,
    secret_ids: Vec<String>,
    note_id: String,
    link_note_id: String,
}

impl Fixture {
    fn ciphertext_needles(&self) -> Vec<String> {
        let mut needles = Vec::new();
        needles.extend(self.payloads.iter().cloned());
        needles.extend(self.ciphertexts.iter().cloned());
        needles.extend(self.nonces.iter().cloned());
        needles.sort();
        needles.dedup();
        needles
    }
}

fn setup_fixture() -> Fixture {
    let base = BaseEnv::new();
    let keystore = base.keystore();
    let mut store = SecretStore::init_or_open(&keystore, &base.note.vault_root).unwrap();
    let pem = pem1();
    let items = [
        (
            SecretKind::Password,
            "QA 登录凭据",
            ACCOUNT_SECRET.to_string(),
        ),
        (SecretKind::ApiKey, "QA API Key", API_KEY.to_string()),
        (SecretKind::PrivateKey, "QA PEM 私钥", pem),
    ];
    let mut blocks = Vec::new();
    let mut fields = Vec::new();
    let mut payloads = Vec::new();
    let mut ciphertexts = Vec::new();
    let mut nonces = Vec::new();
    let mut secret_ids = Vec::new();
    for (kind, display, plaintext) in items {
        let (block, summary) = store
            .add_inline_secret_with_kind(kind, display, &plaintext)
            .unwrap();
        assert_eq!(summary.kind, kind);
        assert_eq!(summary.label, display);
        let field = render_inline_secret(display, &block);
        let payload = field
            .split_once("vein-secret:")
            .unwrap_or_else(|| panic!("inline field marker missing: {field}"))
            .1
            .strip_suffix(')')
            .unwrap()
            .to_string();
        assert!(
            !field.contains(&plaintext),
            "field must not embed plaintext"
        );
        secret_ids.push(summary.id);
        ciphertexts.push(block.ciphertext.clone());
        nonces.push(block.nonce.clone());
        payloads.push(payload);
        fields.push(field);
        blocks.push(block);
    }
    let body = format!(
        "公开正文 qa-public-anchor-9271\n\n{}\n\n{}\n\n{}",
        fields[0], fields[1], fields[2]
    );
    let created = base
        .note
        .create(
            CreateInput {
                title: "QA 加密凭据笔记".into(),
                body,
                ..Default::default()
            },
            Actor::Human,
        )
        .unwrap();
    let note_id = created.note.id;
    let link = base
        .note
        .create(
            CreateInput {
                title: "QA 公开链接笔记".into(),
                body: "公开引用 [[QA 加密凭据笔记]] qa-link-anchor-9271".into(),
                ..Default::default()
            },
            Actor::Human,
        )
        .unwrap();
    Fixture {
        base,
        blocks,
        fields,
        payloads,
        ciphertexts,
        nonces,
        secret_ids,
        note_id,
        link_note_id: link.note.id,
    }
}

fn mcp_method(id: u64, method: &str, params: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params
    })
}

fn mcp_call(id: u64, name: &str, arguments: Value) -> Value {
    mcp_method(
        id,
        "tools/call",
        json!({ "name": name, "arguments": arguments }),
    )
}

fn call_tool(note: &NoteService, access: McpAccess, name: &str, arguments: Value) -> Value {
    let line = mcp_call(1, name, arguments);
    handle_message(note, access, &line.to_string()).unwrap()["result"].clone()
}

fn call_method(note: &NoteService, access: McpAccess, method: &str, params: Value) -> Value {
    let line = mcp_method(1, method, params);
    handle_message(note, access, &line.to_string()).unwrap()["result"].clone()
}

fn assert_tool_success(result: &Value, context: &str) {
    assert_ne!(
        result["isError"], true,
        "{context}: tool call failed unexpectedly: {result}"
    );
}

fn assert_read_only(result: &Value, required: &str, context: &str) {
    assert_eq!(result["isError"], true, "{context}: {result}");
    let error = &result["structuredContent"]["error"];
    assert_eq!(error["code"], "READ_ONLY", "{context}: {error}");
    assert_eq!(error["retryable"], false, "{context}: {error}");
    assert_eq!(
        error["details"]["reason"], "permission_disabled",
        "{context}: {error}"
    );
    assert_eq!(
        error["details"]["required_permission"], required,
        "{context}: {error}"
    );
}

fn decode_chunked(mut body: &str) -> String {
    let mut out = String::new();
    while let Some((size_line, rest)) = body.split_once("\r\n") {
        let size = usize::from_str_radix(size_line.trim().split(';').next().unwrap_or("0"), 16)
            .unwrap_or(0);
        if size == 0 {
            break;
        }
        if rest.len() < size {
            out.push_str(rest);
            break;
        }
        out.push_str(&rest[..size]);
        body = rest.get(size + 2..).unwrap_or("");
    }
    out
}

fn http_post_mcp(addr: SocketAddr, token: Option<&str>, payload: &Value) -> (u16, String) {
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(15)))
        .unwrap();
    let body = serde_json::to_string(payload).unwrap();
    let mut request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
        body.len()
    );
    if let Some(token) = token {
        request.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    request.push_str("\r\n");
    request.push_str(&body);
    stream.write_all(request.as_bytes()).unwrap();
    stream.flush().unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((text.as_str(), ""));
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0);
    let decoded = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        decode_chunked(body)
    } else {
        body.to_string()
    };
    (status, decoded)
}

fn http_server(
    note: &NoteService,
    permissions: McpPermissions,
    token: &str,
    config_dir: &Path,
) -> HttpServerHandle {
    HttpServerHandle::start(
        note.clone(),
        HttpServerConfig {
            bind_addr: "127.0.0.1".to_string(),
            port: 0,
            permissions,
            bearer_token: token.to_string(),
            tls: None,
            config_dir: Some(config_dir.to_path_buf()),
        },
    )
    .unwrap()
}

#[test]
fn agent_flow_denied_and_authorized_http_never_leak_secret_canaries() {
    let fx = setup_fixture();
    let base = &fx.base;
    let plain_needles = never_leak_needles();
    let cipher_needles = fx.ciphertext_needles();
    let all_needles = combined(plain_needles.clone(), &cipher_needles);
    let mut all_with_marker = all_needles.clone();
    all_with_marker.push("vein-secret:".to_string());

    let read = base.note.read_by_id(&fx.note_id).unwrap();
    let revision = read.revision.clone();
    let path = read.path.clone();
    assert!(read.raw.contains("qa-public-anchor-9271"));
    for field in &fx.fields {
        assert!(read.raw.contains(field));
    }
    assert_no_needles(&read.raw, &plain_needles, "core read raw");
    assert_no_needles(
        &all_text(&serde_json::to_value(&read).unwrap()),
        &plain_needles,
        "core read JSON",
    );
    assert_tree_clean(&base.vault, &plain_needles, "vault files");
    assert_tree_clean(&base.config_dir, &plain_needles, "keystore files");

    // ---------- Default read-only access: search/read work, all secret tools
    // are refused with encrypt required and no secret material in any output.
    let readonly_access = base.access(McpPermissions::NONE);
    let initialize = call_method(
        &base.note,
        readonly_access.clone(),
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "qa-agent", "version": "0.0.0" }
        }),
    );
    assert_value_clean(&initialize, &all_needles, "mcp initialize instructions");
    let prompts = call_method(
        &base.note,
        readonly_access.clone(),
        "prompts/list",
        json!({}),
    );
    assert_value_clean(&prompts, &all_needles, "mcp prompts/list");
    let skill = call_method(
        &base.note,
        readonly_access.clone(),
        "prompts/get",
        json!({ "name": "skill", "arguments": { "task": "qa synthetic canary scan task" } }),
    );
    assert!(
        skill["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("## 本次任务")
    );
    assert_value_clean(&skill, &all_needles, "mcp skill prompt");
    let tools = call_method(&base.note, readonly_access.clone(), "tools/list", json!({}));
    let tool_array = tools["tools"].as_array().unwrap();
    let tool_names: Vec<&str> = tool_array
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    for expected in [
        "vein_search",
        "vein_read",
        "vein_folders",
        "vein_list",
        "vein_backlinks",
        "vein_secret_list",
        "vein_secret_use",
        "vein_secret_reveal",
        "vein_secret_encrypt",
        "vein_secret_update",
    ] {
        assert!(
            tool_names.contains(&expected),
            "tools/list missing {expected}"
        );
    }
    assert_value_clean(&tools, &all_needles, "mcp tools/list");

    let public = call_tool(
        &base.note,
        readonly_access.clone(),
        "vein_search",
        json!({ "query": "qa-public-anchor-9271", "limit": 8 }),
    );
    assert_tool_success(&public, "read-only search");
    assert!(
        public["structuredContent"]["total_matches"]
            .as_u64()
            .unwrap()
            >= 1
    );
    assert_value_clean(&public, &all_with_marker, "mcp public search");

    for (label, query) in [
        ("account password token", "CANARY-8f2c1d".to_string()),
        ("api key token", "CANARY-3b7e9c0d4f6a".to_string()),
        ("pem body 1", PEM1_BODY_1.to_string()),
        ("pem body 2", PEM1_BODY_2.to_string()),
        (
            "account base64",
            b64(ACCOUNT_SECRET).trim_end_matches('=').to_string(),
        ),
        ("api key base64", b64(API_KEY)),
    ] {
        let hits = call_tool(
            &base.note,
            readonly_access.clone(),
            "vein_search",
            json!({ "query": query.clone(), "limit": 8 }),
        );
        assert_tool_canary_search_clean(
            &hits,
            &all_with_marker,
            &query,
            &format!("mcp canary search `{label}`"),
        );
    }

    let read_result = call_tool(
        &base.note,
        readonly_access.clone(),
        "vein_read",
        json!({ "id": fx.note_id }),
    );
    assert_tool_success(&read_result, "read-only read");
    let raw = read_result["structuredContent"]["raw"].as_str().unwrap();
    for field in &fx.fields {
        assert!(raw.contains(field));
    }
    assert_no_needles(&all_text(&read_result), &plain_needles, "mcp vein_read");

    let folders = call_tool(
        &base.note,
        readonly_access.clone(),
        "vein_folders",
        json!({}),
    );
    assert_tool_success(&folders, "vein_folders");
    assert_value_clean(&folders, &all_with_marker, "mcp folders");

    let listed_notes = call_tool(
        &base.note,
        readonly_access.clone(),
        "vein_list",
        json!({ "limit": 10 }),
    );
    assert_tool_success(&listed_notes, "vein_list");
    assert!(
        !listed_notes["structuredContent"]["items"]
            .as_array()
            .unwrap()
            .is_empty(),
        "vein_list should return note metadata: {listed_notes}"
    );
    assert_value_clean(&listed_notes, &all_with_marker, "mcp vein_list");
    assert!(
        listed_notes["structuredContent"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item.to_string().contains(&fx.note_id)),
        "vein_list should include the secret note metadata: {listed_notes}"
    );

    let backlinks = call_tool(
        &base.note,
        readonly_access.clone(),
        "vein_backlinks",
        json!({ "id": fx.note_id }),
    );
    assert_tool_success(&backlinks, "vein_backlinks");
    assert!(
        backlinks["structuredContent"]["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link["source_id"] == json!(fx.link_note_id)),
        "vein_backlinks should include the public link note: {backlinks}"
    );
    assert_value_clean(&backlinks, &all_with_marker, "mcp vein_backlinks");

    for (tool, args) in [
        ("vein_secret_list", json!({})),
        (
            "vein_secret_encrypt",
            json!({ "display_text": "QA 新增", "plaintext": API_KEY }),
        ),
        ("vein_secret_reveal", json!({ "block": fx.fields[API] })),
        (
            "vein_secret_update",
            json!({
                "id": fx.note_id,
                "expected_revision": revision,
                "secret_id": fx.secret_ids[API],
                "plaintext": "qa-api-key-ATTEMPT-CANARY-0011"
            }),
        ),
        (
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": "https://example.invalid/qa-never-called"
            }),
        ),
    ] {
        let result = call_tool(&base.note, readonly_access.clone(), tool, args);
        assert_read_only(&result, "encrypt", &format!("read-only {tool}"));
        assert_value_clean(&result, &all_with_marker, &format!("read-only {tool}"));
    }

    let read_both = call_tool(
        &base.note,
        readonly_access.clone(),
        "vein_read",
        json!({ "id": fx.note_id, "path": path }),
    );
    assert_eq!(read_both["isError"], true, "{read_both}");
    assert_eq!(
        read_both["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{read_both}"
    );
    assert_value_clean(&read_both, &all_with_marker, "read both id/path");

    // ---------- Encrypt permission without modify: list/reveal allowed;
    // update denied for modify; unknown arguments and header injection errors
    // never echo secret material.
    let encrypt_only = base.access(ENCRYPT);
    let listed = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_secret_list",
        json!({}),
    );
    assert_tool_success(&listed, "secret_list");
    assert_eq!(
        listed["structuredContent"]["secrets"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_value_clean(&listed, &all_with_marker, "mcp secret_list");

    let denied_update = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_secret_update",
        json!({
            "id": fx.note_id,
            "expected_revision": revision,
            "secret_id": fx.secret_ids[API],
            "plaintext": "qa-api-key-ATTEMPT-CANARY-0022"
        }),
    );
    assert_read_only(&denied_update, "modify", "secret_update without modify");
    assert_value_clean(
        &denied_update,
        &all_with_marker,
        "secret_update without modify",
    );

    let revealed_api = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_secret_reveal",
        json!({ "block": fx.fields[API] }),
    );
    assert_tool_success(&revealed_api, "authorized reveal API key");
    assert_eq!(revealed_api["structuredContent"]["plaintext"], API_KEY);
    assert!(
        revealed_api["structuredContent"]["warning"]
            .as_str()
            .unwrap()
            .contains("无法撤回")
    );
    let api_free: Vec<String> = all_with_marker
        .iter()
        .filter(|needle| !needle.contains(API_KEY) && !needle.contains(b64(API_KEY).as_str()))
        .cloned()
        .collect();
    assert_value_clean(
        &revealed_api,
        &api_free,
        "reveal API key unrelated canaries",
    );

    let revealed_pem = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_secret_reveal",
        json!({ "block": fx.fields[PEM] }),
    );
    assert_tool_success(&revealed_pem, "authorized reveal PEM");
    assert_eq!(revealed_pem["structuredContent"]["plaintext"], pem1());
    let pem_free: Vec<String> = all_with_marker
        .iter()
        .filter(|needle| {
            !needle.contains(PEM1_BODY_1)
                && !needle.contains(PEM1_BODY_2)
                && !needle.contains(pem1().as_str())
                && !needle.contains(b64(&pem1()).as_str())
        })
        .cloned()
        .collect();
    assert_value_clean(&revealed_pem, &pem_free, "reveal PEM unrelated canaries");

    let unknown_reveal = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_secret_reveal",
        json!({ "block": fx.fields[API], "bogus": 1 }),
    );
    assert_eq!(unknown_reveal["isError"], true, "{unknown_reveal}");
    assert_eq!(
        unknown_reveal["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{unknown_reveal}"
    );
    assert_eq!(
        unknown_reveal["structuredContent"]["error"]["field"], "bogus",
        "{unknown_reveal}"
    );
    assert_value_clean(&unknown_reveal, &all_with_marker, "reveal unknown argument");

    let unknown_list = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_secret_list",
        json!({ "bogus": 1, "another": 2 }),
    );
    assert_eq!(unknown_list["isError"], true, "{unknown_list}");
    assert_eq!(
        unknown_list["structuredContent"]["error"]["details"]["unknown_arguments"],
        json!(["another", "bogus"]),
        "{unknown_list}"
    );
    assert_value_clean(
        &unknown_list,
        &all_with_marker,
        "secret_list unknown argument",
    );

    let unknown_read = call_tool(
        &base.note,
        encrypt_only.clone(),
        "vein_read",
        json!({ "id": fx.note_id, "bogus": true }),
    );
    assert_eq!(unknown_read["isError"], true, "{unknown_read}");
    assert_eq!(
        unknown_read["structuredContent"]["error"]["field"], "bogus",
        "{unknown_read}"
    );
    assert_value_clean(&unknown_read, &all_with_marker, "read unknown argument");

    // Header safety: a multiline PEM key, a CR/LF header_prefix and a reserved
    // Host header are rejected before any connection reaches the loopback test
    // listener.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    for (label, args) in [
        (
            "pem header",
            json!({
                "block": fx.fields[PEM],
                "action": "http_request",
                "url": format!("http://{addr}/pem")
            }),
        ),
        (
            "header_prefix crlf",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": format!("http://{addr}/inject"),
                "header_prefix": "Basic \r\nX-QA-Injected: 1"
            }),
        ),
        (
            "reserved host",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": format!("http://{addr}/host"),
                "header": "Host"
            }),
        ),
    ] {
        let rejected = call_tool(&base.note, encrypt_only.clone(), "vein_secret_use", args);
        assert_eq!(rejected["isError"], true, "{label}: {rejected}");
        assert_eq!(
            rejected["structuredContent"]["error"]["code"], "INVALID_INPUT",
            "{label}: {rejected}"
        );
        assert_value_clean(&rejected, &all_with_marker, &format!("{label} rejection"));
    }
    assert!(
        matches!(listener.accept(), Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock),
        "rejected header injection attempts must not open a connection"
    );

    // ---------- Real HTTP transport, default read-only with token auth.
    let readonly_token = "qa-http-readonly-token-7f3c";
    let server = http_server(
        &base.note,
        McpPermissions::NONE,
        readonly_token,
        &base.config_dir,
    );
    let server_addr = server.local_addr();
    assert!(server.is_running());

    let payload = mcp_call(1, "vein_secret_list", json!({}));
    let (status, body) = http_post_mcp(server_addr, Some(readonly_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_read_only(
        &response["result"],
        "encrypt",
        "HTTP read-only vein_secret_list",
    );
    assert_value_clean(&response, &all_with_marker, "HTTP read-only secret_list");

    let payload = mcp_call(2, "vein_secret_reveal", json!({ "block": fx.fields[API] }));
    let (status, body) = http_post_mcp(server_addr, Some(readonly_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_read_only(
        &response["result"],
        "encrypt",
        "HTTP read-only vein_secret_reveal",
    );
    assert_value_clean(&response, &all_with_marker, "HTTP read-only secret_reveal");
    assert!(
        !response.to_string().contains("vein-secret:"),
        "denied HTTP reveal must not echo the supplied field: {response}"
    );

    let payload = mcp_call(
        3,
        "vein_search",
        json!({ "query": "qa-public-anchor-9271", "limit": 8 }),
    );
    let (status, body) = http_post_mcp(server_addr, Some(readonly_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_tool_success(&response["result"], "HTTP search");
    assert!(
        response["result"]["structuredContent"]["total_matches"]
            .as_u64()
            .unwrap()
            >= 1
    );
    assert_value_clean(&response, &all_with_marker, "HTTP public search");

    let payload = mcp_call(4, "vein_read", json!({ "id": fx.note_id }));
    let (status, body) = http_post_mcp(server_addr, Some(readonly_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_tool_success(&response["result"], "HTTP read");
    let raw = response["result"]["structuredContent"]["raw"]
        .as_str()
        .unwrap();
    for field in &fx.fields {
        assert!(raw.contains(field));
    }
    assert_no_needles(&all_text(&response), &plain_needles, "HTTP read");

    let payload = mcp_call(5, "vein_read", json!({ "id": fx.note_id, "path": path }));
    let (status, body) = http_post_mcp(server_addr, Some(readonly_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        response["result"]["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{response}"
    );
    assert_value_clean(&response, &all_with_marker, "HTTP read both id/path");

    let payload = mcp_call(6, "vein_secret_list", json!({}));
    for token in [None, Some("qa-wrong-token")] {
        let (status, body) = http_post_mcp(server_addr, token, &payload);
        assert_eq!(status, 401, "token={token:?}: {body}");
        assert_no_needles(&body, &all_with_marker, "HTTP 401 body");
        assert!(body.contains("Unauthorized"), "{body}");
    }
    server.shutdown();

    // ---------- Real HTTP transport with encrypt (but not modify): authorized
    // list/reveal work; update is denied; PEM header use is rejected cleanly.
    let encrypt_token = "qa-http-encrypt-token-9a2b";
    let server = http_server(&base.note, ENCRYPT, encrypt_token, &base.config_dir);
    let server_addr = server.local_addr();

    let payload = mcp_call(11, "vein_secret_list", json!({}));
    let (status, body) = http_post_mcp(server_addr, Some(encrypt_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_tool_success(&response["result"], "HTTP encrypt secret_list");
    assert_eq!(
        response["result"]["structuredContent"]["secrets"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_value_clean(&response, &all_with_marker, "HTTP encrypt secret_list");

    let payload = mcp_call(12, "vein_secret_reveal", json!({ "block": fx.fields[PEM] }));
    let (status, body) = http_post_mcp(server_addr, Some(encrypt_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_tool_success(&response["result"], "HTTP encrypt reveal PEM");
    assert_eq!(response["result"]["structuredContent"]["plaintext"], pem1());
    assert_value_clean(&response, &pem_free, "HTTP reveal PEM unrelated canaries");

    let payload = mcp_call(
        13,
        "vein_secret_update",
        json!({
            "id": fx.note_id,
            "expected_revision": revision,
            "secret_id": fx.secret_ids[API],
            "plaintext": "qa-api-key-ATTEMPT-CANARY-0033"
        }),
    );
    let (status, body) = http_post_mcp(server_addr, Some(encrypt_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_read_only(
        &response["result"],
        "modify",
        "HTTP secret_update without modify",
    );
    assert!(
        !body.contains("0033"),
        "denied HTTP update must not echo plaintext: {body}"
    );
    assert_value_clean(&response, &all_with_marker, "HTTP denied secret_update");

    let payload = mcp_call(
        14,
        "vein_secret_use",
        json!({
            "block": fx.fields[PEM],
            "action": "http_request",
            "url": format!("http://{server_addr}/pem")
        }),
    );
    let (status, body) = http_post_mcp(server_addr, Some(encrypt_token), &payload);
    assert_eq!(status, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(response["result"]["isError"], true, "{response}");
    assert_eq!(
        response["result"]["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{response}"
    );
    assert_value_clean(&response, &all_with_marker, "HTTP PEM header rejection");
    server.shutdown();
}

#[test]
fn pem_multiline_update_rotate_backup_export_import_roundtrip() {
    let fx = setup_fixture();
    let base = &fx.base;
    let keystore = base.keystore();
    let vault_root = base.note.vault_root.clone();
    let plain_needles = never_leak_needles();
    let mut all_plain = plain_needles.clone();
    for value in [pem2(), pem3()] {
        all_plain.push(value.clone());
        all_plain.push(b64(&value));
    }
    all_plain.push(PEM2_BODY.to_string());
    all_plain.push(PEM3_BODY.to_string());
    all_plain.sort();
    all_plain.dedup();

    let read0 = base.note.read_by_id(&fx.note_id).unwrap();
    assert_tree_clean(&base.vault, &all_plain, "vault (initial)");
    assert_tree_clean(&base.config_dir, &all_plain, "keystore (initial)");

    // The multi-line PEM was created as kind=private-key and decrypts to the
    // exact original text through the core SecretStore API.
    let store = SecretStore::open(&keystore, &vault_root).unwrap();
    let list = store.list_secrets();
    assert_eq!(list.len(), 3);
    assert_eq!(
        list.iter()
            .find(|entry| entry.id == fx.secret_ids[PEM])
            .unwrap()
            .kind,
        SecretKind::PrivateKey
    );
    assert_eq!(
        store.decrypt_block(&fx.blocks[PEM]).unwrap().as_str(),
        pem1()
    );

    // Update the note's multiline PEM through MCP: new nonce/ciphertext, same
    // data key semantics, no plaintext or old ciphertext in the response.
    let updated = call_tool(
        &base.note,
        base.access(MODIFY_ENCRYPT),
        "vein_secret_update",
        json!({
            "id": fx.note_id,
            "expected_revision": read0.revision,
            "secret_id": fx.secret_ids[PEM],
            "plaintext": pem2()
        }),
    );
    assert_tool_success(&updated, "PEM vein_secret_update");
    assert_eq!(updated["structuredContent"]["secret_returned"], false);
    let updated_field = updated["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(updated_field.starts_with("[QA PEM 私钥](vein-secret:"));
    assert_ne!(updated_field, fx.fields[PEM]);
    assert_eq!(
        updated["structuredContent"]["secret_id"],
        fx.secret_ids[PEM]
    );
    assert_no_needles(&all_text(&updated), &all_plain, "PEM update response");
    assert!(
        !updated.to_string().contains(&fx.ciphertexts[PEM]),
        "update response must not include the old ciphertext"
    );
    let updated_payload = updated_field
        .split_once("vein-secret:")
        .unwrap()
        .1
        .strip_suffix(')')
        .unwrap()
        .to_string();
    assert_ne!(updated_payload, fx.payloads[PEM]);

    let read1 = base.note.read_by_id(&fx.note_id).unwrap();
    let raw1 = read1.raw.clone();
    assert!(raw1.contains(&updated_field));
    assert!(!raw1.contains(&fx.fields[PEM]));
    assert_no_needles(&raw1, &all_plain, "vault after PEM update");
    let blocks_after_update = extract_secret_blocks(&raw1);
    let pem_block_after_update = blocks_after_update
        .iter()
        .find(|block| block.id == fx.secret_ids[PEM])
        .expect("updated PEM block");
    assert_eq!(
        SecretStore::open(&keystore, &vault_root)
            .unwrap()
            .decrypt_block(pem_block_after_update)
            .unwrap()
            .as_str(),
        pem2()
    );
    assert_tree_clean(&base.vault, &all_plain, "vault after PEM update");
    assert_tree_clean(&base.config_dir, &all_plain, "keystore after PEM update");

    // Master-key rotation rewraps data keys; Markdown stays byte-identical and
    // the rotated keystore still decrypts the updated multi-line PEM.
    let mut store = SecretStore::open(&keystore, &vault_root).unwrap();
    let old_fingerprint = store.status().fingerprint.clone();
    let rotated = store.rotate_master_key().unwrap();
    assert!(rotated.initialized);
    assert_ne!(rotated.fingerprint, old_fingerprint);
    let raw_after_rotate = base.note.read_by_id(&fx.note_id).unwrap().raw;
    assert_eq!(raw_after_rotate, raw1);
    let blocks_after_rotate = extract_secret_blocks(&raw_after_rotate);
    let pem_block_after_rotate = blocks_after_rotate
        .iter()
        .find(|block| block.id == fx.secret_ids[PEM])
        .unwrap();
    assert_eq!(
        SecretStore::open(&keystore, &vault_root)
            .unwrap()
            .decrypt_block(pem_block_after_rotate)
            .unwrap()
            .as_str(),
        pem2()
    );
    assert_tree_clean(&base.config_dir, &all_plain, "keystore after rotate");

    // Export the passphrase-encrypted recovery backup after rotation and check
    // that the backup envelope contains no PEM or other plaintext canary.
    let store = SecretStore::open(&keystore, &vault_root).unwrap();
    let backup = store.export_backup(BACKUP_PASSPHRASE).unwrap();
    let backup_json: Value = serde_json::from_str(&backup).unwrap();
    assert_eq!(backup_json["format"], "vein-secret-backup");
    assert_eq!(backup_json["version"], 1);
    assert_eq!(backup_json["kdf"], "pbkdf2-hmac-sha256");
    assert_eq!(backup_json["iterations"], 600_000);
    assert_no_needles(&backup, &all_plain, "exported recovery backup");

    // Import into a separate keystore path (same vault root) and decrypt the
    // latest note ciphertext using the restored keystore.
    let restored_config = base._temp.path().join("restored-config");
    let restored_keystore = default_keystore_path(&restored_config, &vault_root);
    assert!(!restored_keystore.exists());
    let imported =
        SecretStore::import_backup(&restored_keystore, &vault_root, &backup, BACKUP_PASSPHRASE)
            .unwrap();
    assert!(imported.initialized);
    assert_eq!(imported.secrets_count, Some(3));
    let restored = SecretStore::open(&restored_keystore, &vault_root).unwrap();
    assert_eq!(
        restored
            .decrypt_block(pem_block_after_rotate)
            .unwrap()
            .as_str(),
        pem2()
    );
    let restored_list = restored.list_secrets();
    assert_eq!(restored_list.len(), 3);
    let restored_pem = restored_list
        .iter()
        .find(|entry| entry.id == fx.secret_ids[PEM])
        .expect("restored PEM metadata");
    assert_eq!(restored_pem.kind, SecretKind::PrivateKey);
    assert_eq!(restored_pem.label, "QA PEM 私钥");
    assert_tree_clean(&restored_config, &all_plain, "restored keystore files");
    assert_eq!(
        base.note.read_by_id(&fx.note_id).unwrap().raw,
        raw_after_rotate,
        "backup export/import must never rewrite notes"
    );

    // Wrong passphrase is rejected before replacing or creating a keystore and
    // the error does not leak the PEM or any other canary.
    let bad_config = base._temp.path().join("bad-config");
    let bad_keystore = default_keystore_path(&bad_config, &vault_root);
    let error = SecretStore::import_backup(
        &bad_keystore,
        &vault_root,
        &backup,
        "qa-WRONG-synthetic-passphrase-0000",
    )
    .unwrap_err();
    let error_text = format!("{error} {error:?}");
    assert_no_needles(&error_text, &all_plain, "wrong passphrase error");
    assert!(!bad_keystore.exists());
}
