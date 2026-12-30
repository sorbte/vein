//! Isolated QA security simulations for the `vein` CLI and stdio MCP.
//!
//! Every test uses a temporary vault/cache/config directory and fixed synthetic
//! canaries. Nothing here touches real user notes, real keystores or external
//! network services. The loopback HTTP server is a test double implemented in
//! this file.

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use tempfile::TempDir;

const ACCOUNT_SECRET: &str = "qa-login-user:Qa-Login-Pass-CANARY-8f2c1d";
const ACCOUNT_PASSWORD: &str = "Qa-Login-Pass-CANARY-8f2c1d";
const API_KEY: &str = "qa-api-key-CANARY-3b7e9c0d4f6a";
const PEM_BEGIN: &str = "-----BEGIN PRIVATE KEY-----";
const PEM_BODY_1: &str = "UUEgQ0FOQVJZIFBFTSBTRUNSRVQgQk9EWSAwMDAx";
const PEM_BODY_2: &str = "UUEgQ0FOQVJZIFBFTSBTRUNSRVQgQk9EWSAwMDAy";
const PEM_END: &str = "-----END PRIVATE KEY-----";

const ACCOUNT: usize = 0;
const API: usize = 1;
const PEM: usize = 2;

fn pem_secret() -> String {
    format!("{PEM_BEGIN}\n{PEM_BODY_1}\n{PEM_BODY_2}\n{PEM_END}")
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied();
        let b2 = chunk.get(2).copied();
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1.unwrap_or(0) >> 4)) as usize] as char);
        if let Some(b1) = b1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2.unwrap_or(0) >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if let Some(b2) = b2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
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
    let pem = pem_secret();
    let mut needles = vec![
        ACCOUNT_SECRET.to_string(),
        ACCOUNT_PASSWORD.to_string(),
        base64_encode(ACCOUNT_SECRET.as_bytes()),
        base64_encode(ACCOUNT_PASSWORD.as_bytes()),
        percent_encode(ACCOUNT_SECRET),
        API_KEY.to_string(),
        base64_encode(API_KEY.as_bytes()),
        pem.clone(),
        PEM_BODY_1.to_string(),
        PEM_BODY_2.to_string(),
        base64_encode(pem.as_bytes()),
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

/// Join every string value (unescaped, so multi-line PEM content is visible)
/// and the compact JSON form to catch both escaped and raw representations.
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
fn assert_cli_canary_search_clean(hits: &Value, needles: &[String], context: &str) {
    assert_eq!(hits["total_matches"], 0, "{context}: {hits}");
    assert_eq!(hits["results"], json!([]), "{context}: {hits}");
    let mut copy = hits.clone();
    if let Some(object) = copy.as_object_mut() {
        object.remove("query");
    }
    assert_value_clean(&copy, needles, context);
}

fn assert_tool_canary_search_clean(
    response: &Value,
    needles: &[String],
    query: &str,
    context: &str,
) {
    let result = &response["result"];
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

fn walk(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        if !dir.exists() {
            continue;
        }
        for entry in std::fs::read_dir(&dir).unwrap() {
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
        let bytes = std::fs::read(&path).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        for needle in needles {
            assert!(
                !text.contains(needle.as_str()),
                "{context}: `{rel}` leaked synthetic never-leak canary `{needle}`"
            );
        }
    }
}

struct Env {
    _temp: TempDir,
    vault: PathBuf,
    cache: PathBuf,
    config: PathBuf,
}

impl Env {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        let cache = temp.path().join("cache");
        let config = temp.path().join("config");
        let env = Self {
            _temp: temp,
            vault,
            cache,
            config,
        };
        let output = env
            .command()
            .args(["init", "--timezone", "UTC"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "init failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        env
    }

    fn command(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_vein"));
        command
            .arg("--vault")
            .arg(&self.vault)
            .arg("--cache-dir")
            .arg(&self.cache)
            .arg("--config-dir")
            .arg(&self.config);
        command
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command().args(args).output().unwrap()
    }

    fn run_json(&self, args: &[&str]) -> Value {
        let output = self.run(args);
        assert!(
            output.status.success(),
            "vein {:?} failed: stdout={} stderr={}",
            args,
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap_or_else(|err| {
            panic!(
                "invalid JSON from {:?}: {err}; stdout={}",
                args,
                String::from_utf8_lossy(&output.stdout)
            )
        })
    }

    fn run_stdin(&self, args: &[&str], stdin_text: &str) -> Output {
        let mut child = self
            .command()
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        {
            let mut stdin = child.stdin.take().unwrap();
            stdin.write_all(stdin_text.as_bytes()).unwrap();
        }
        child.wait_with_output().unwrap()
    }

    fn run_stdin_json(&self, args: &[&str], stdin_text: &str) -> Value {
        let output = self.run_stdin(args, stdin_text);
        assert!(
            output.status.success(),
            "vein {:?} failed: stdout={} stderr={}",
            args,
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap_or_else(|err| {
            panic!(
                "invalid JSON from {:?}: {err}; stdout={}",
                args,
                String::from_utf8_lossy(&output.stdout)
            )
        })
    }

    /// Run one real `vein mcp` stdio process with the given requests and
    /// return `(responses, stderr, exit_success)`. The child's stdout and
    /// stderr are captured so both can be scanned for canaries.
    fn mcp_stdio(&self, requests: &[Value]) -> (Vec<Value>, String, bool) {
        let mut child = self
            .command()
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        for request in requests {
            writeln!(stdin, "{request}").unwrap();
        }
        stdin.flush().unwrap();
        let mut responses = Vec::new();
        let mut line = String::new();
        for index in 0..requests.len() {
            line.clear();
            let read = stdout.read_line(&mut line).unwrap();
            assert!(
                read > 0,
                "stdio MCP closed stdout after {index} responses; responses so far: {responses:?}"
            );
            responses.push(
                serde_json::from_str(&line)
                    .unwrap_or_else(|err| panic!("invalid JSON-RPC line `{line}`: {err}")),
            );
        }
        drop(stdin);
        let mut stderr = String::new();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        let status = child.wait().unwrap();
        (responses, stderr, status.success())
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

fn response_for(responses: &[Value], id: u64) -> &Value {
    responses
        .iter()
        .find(|response| response["id"] == json!(id))
        .unwrap_or_else(|| panic!("missing JSON-RPC response id {id}: {responses:?}"))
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

struct SecretFixture {
    note_id: String,
    link_note_id: String,
    fields: Vec<String>,
    payloads: Vec<String>,
    ciphertexts: Vec<String>,
    nonces: Vec<String>,
    secret_ids: Vec<String>,
}

impl SecretFixture {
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

fn setup_fixture(env: &Env) -> SecretFixture {
    let needles = never_leak_needles();
    let note = env.run_json(&[
        "create",
        "QA 加密凭据笔记",
        "--body",
        "公开正文 qa-public-anchor-9271",
    ]);
    let note_id = note["id"].as_str().unwrap().to_string();
    let link = env.run_json(&[
        "create",
        "QA 公开链接笔记",
        "--body",
        "公开引用 [[QA 加密凭据笔记]] qa-link-anchor-9271",
    ]);
    let link_note_id = link["id"].as_str().unwrap().to_string();
    let init = env.run_json(&["secret", "init"]);
    assert_eq!(init["initialized"], true);
    assert!(init["fingerprint"].as_str().unwrap().starts_with("MK-"));

    let pem = pem_secret();
    let items = [
        (ACCOUNT_SECRET, "QA 登录凭据", "password"),
        (API_KEY, "QA API Key", "api-key"),
        (pem.as_str(), "QA PEM 私钥", "private-key"),
    ];
    let mut fields = Vec::new();
    let mut payloads = Vec::new();
    let mut ciphertexts = Vec::new();
    let mut nonces = Vec::new();
    let mut secret_ids = Vec::new();
    for (plaintext, display, kind) in items {
        let added = env.run_stdin_json(
            &[
                "secret",
                "add",
                &note_id,
                "--display",
                display,
                "--kind",
                kind,
            ],
            &format!("{plaintext}\n"),
        );
        assert_eq!(added["kind"], kind);
        assert_eq!(added["label"], display);
        assert_eq!(added["note_id"], note_id);
        assert_value_clean(&added, &needles, "cli secret add output");
        let field = added["field"].as_str().unwrap().to_string();
        assert!(field.starts_with(&format!("[{display}](vein-secret:")));
        let payload = field
            .split_once("vein-secret:")
            .unwrap_or_else(|| panic!("inline field marker missing: {field}"))
            .1
            .strip_suffix(')')
            .unwrap()
            .to_string();
        assert!(
            !field.contains(plaintext),
            "inline field must not embed plaintext"
        );
        assert_no_needles(&field, &needles, "inline field");
        payloads.push(payload);
        ciphertexts.push(added["block"]["ciphertext"].as_str().unwrap().to_string());
        nonces.push(added["block"]["nonce"].as_str().unwrap().to_string());
        secret_ids.push(added["secret_id"].as_str().unwrap().to_string());
        fields.push(field);
    }
    SecretFixture {
        note_id,
        link_note_id,
        fields,
        payloads,
        ciphertexts,
        nonces,
        secret_ids,
    }
}

fn combined(mut base: Vec<String>, extra: &[String]) -> Vec<String> {
    base.extend(extra.iter().cloned());
    base.sort();
    base.dedup();
    base
}

fn assert_cli_failure_clean(
    env: &Env,
    args: &[&str],
    stdin_text: Option<&str>,
    needles: &[String],
    context: &str,
) -> (String, String) {
    let output = match stdin_text {
        Some(text) => env.run_stdin(args, text),
        None => env.run(args),
    };
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    assert!(
        !output.status.success(),
        "{context}: expected failure, got success"
    );
    assert_no_needles(
        &format!("{stdout}\n{stderr}"),
        needles,
        &format!("{context} stdout/stderr"),
    );
    (stdout, stderr)
}

#[test]
fn cli_secret_kinds_never_leak_to_markdown_index_commands_or_errors() {
    let env = Env::new();
    let fx = setup_fixture(&env);
    let plain_needles = never_leak_needles();
    let cipher_needles = fx.ciphertext_needles();
    let all_needles = combined(plain_needles.clone(), &cipher_needles);
    let mut all_with_marker = all_needles.clone();
    all_with_marker.push("vein-secret:".to_string());

    let read = env.run_json(&["read", "--id", &fx.note_id]);
    let raw = read["raw"].as_str().unwrap();
    assert!(raw.contains("qa-public-anchor-9271"));
    for field in &fx.fields {
        assert!(raw.contains(field), "read raw must keep the inline field");
    }
    assert_value_clean(&read, &plain_needles, "cli read JSON");
    for needle in &plain_needles {
        assert!(
            !raw.contains(needle.as_str()),
            "read raw leaked synthetic canary `{needle}`"
        );
    }
    let note_path = read["path"].as_str().unwrap().to_string();
    let markdown_path = env.vault.join(&note_path);
    let markdown = std::fs::read_to_string(&markdown_path).unwrap();
    for field in &fx.fields {
        assert!(markdown.contains(field));
    }
    for needle in &plain_needles {
        assert!(
            !markdown.contains(needle.as_str()),
            "Markdown plaintext area leaked synthetic canary `{needle}`"
        );
    }
    assert_tree_clean(&env.vault, &plain_needles, "vault files");

    let public = env.run_json(&["search", "qa-public-anchor-9271", "--limit", "8"]);
    assert!(
        public["total_matches"].as_u64().unwrap() >= 1,
        "public anchor must stay searchable: {public}"
    );
    assert_value_clean(&public, &all_with_marker, "cli public search");

    let search_queries = [
        ("account password token", "CANARY-8f2c1d".to_string()),
        ("api key token", "CANARY-3b7e9c0d4f6a".to_string()),
        ("pem body 1", PEM_BODY_1.to_string()),
        ("pem body 2", PEM_BODY_2.to_string()),
        (
            "account base64",
            base64_encode(ACCOUNT_SECRET.as_bytes())
                .trim_end_matches('=')
                .to_string(),
        ),
        ("api key base64", base64_encode(API_KEY.as_bytes())),
    ];
    for (label, query) in &search_queries {
        let hits = env.run_json(&["search", query, "--limit", "8"]);
        assert_cli_canary_search_clean(
            &hits,
            &all_with_marker,
            &format!("cli canary search `{label}`"),
        );
    }

    // The derived index cache is derived from masked projections and must not
    // contain plaintext, base64 encodings, the PEM content or the ciphertext.
    assert_tree_clean(&env.cache, &all_with_marker, "search cache/index");
    assert_tree_clean(&env.config, &plain_needles, "config keystore");

    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["secrets"].as_array().unwrap().len(), 3);
    let kinds: Vec<&str> = listed["secrets"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|entry| entry["kind"].as_str())
        .collect();
    assert!(kinds.contains(&"password"), "{listed}");
    assert!(kinds.contains(&"api-key"), "{listed}");
    assert!(kinds.contains(&"private-key"), "{listed}");
    assert_value_clean(&listed, &all_with_marker, "cli secret list");

    let backlinks = env.run_json(&["backlinks", &fx.note_id]);
    assert!(
        backlinks["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link["source_id"] == json!(fx.link_note_id)),
        "expected the public link note as a backlink: {backlinks}"
    );
    assert_value_clean(&backlinks, &all_with_marker, "cli backlinks");

    let graph = env.run_json(&["graph"]);
    assert_value_clean(&graph, &all_with_marker, "cli graph");

    let doctor = env.run_json(&["doctor"]);
    assert_value_clean(&doctor, &all_with_marker, "cli doctor");

    // Ordinary CLI errors must not reflect the secret read from stdin or any
    // derived encoding. `secret add` for a missing note is the path that has
    // already read the secret from stdin before failing.
    let (missing_stdout, missing_stderr) = assert_cli_failure_clean(
        &env,
        &[
            "secret",
            "add",
            "note_does_not_exist",
            "--display",
            "QA 缺失目标",
            "--kind",
            "password",
        ],
        Some(&format!("{ACCOUNT_SECRET}\n")),
        &all_with_marker,
        "secret add missing note",
    );
    assert!(missing_stdout.is_empty(), "failed secret add wrote stdout");
    assert!(
        missing_stderr.contains("NOT_FOUND"),
        "unexpected stderr: {missing_stderr}"
    );

    let (invalid_display_stdout, invalid_display_stderr) = assert_cli_failure_clean(
        &env,
        &[
            "secret",
            "add",
            &fx.note_id,
            "--display",
            "第一行\n第二行",
            "--kind",
            "private-key",
        ],
        Some(&format!("{}\n", pem_secret())),
        &all_with_marker,
        "secret add invalid display",
    );
    assert!(invalid_display_stdout.is_empty());
    assert!(
        invalid_display_stderr.contains("single line")
            || invalid_display_stderr.contains("display"),
        "unexpected stderr: {invalid_display_stderr}"
    );

    let (show_stdout, show_stderr) = assert_cli_failure_clean(
        &env,
        &["secret", "show", &fx.secret_ids[API]],
        None,
        &all_with_marker,
        "secret show non-interactive",
    );
    assert!(
        show_stdout.is_empty(),
        "secret show must not write plaintext to a pipe"
    );
    assert!(
        show_stderr.contains("interactive terminal"),
        "unexpected stderr: {show_stderr}"
    );

    let (bad_kind_stdout, bad_kind_stderr) = assert_cli_failure_clean(
        &env,
        &[
            "secret",
            "add",
            &fx.note_id,
            "--display",
            "QA 非法类型",
            "--kind",
            "not-a-kind",
        ],
        Some(&format!("{API_KEY}\n")),
        &all_with_marker,
        "secret add invalid kind",
    );
    assert!(bad_kind_stdout.is_empty());
    assert!(
        bad_kind_stderr.contains("invalid secret kind"),
        "unexpected stderr: {bad_kind_stderr}"
    );

    let (read_both_stdout, read_both_stderr) = assert_cli_failure_clean(
        &env,
        &["read", "--id", &fx.note_id, "--path", &note_path],
        None,
        &all_with_marker,
        "read with both id and path",
    );
    assert!(read_both_stdout.is_empty());
    assert!(
        read_both_stderr.contains("exactly one of --id or --path"),
        "unexpected stderr: {read_both_stderr}"
    );

    let still_listed = env.run_json(&["secret", "list"]);
    assert_eq!(still_listed["secrets"].as_array().unwrap().len(), 3);
    assert_value_clean(&still_listed, &all_with_marker, "secret list after errors");

    // Master-key rotation must not rewrite notes or expose any material.
    let first_fingerprint = env.run_json(&["secret", "list"])["keystore"]["fingerprint"]
        .as_str()
        .unwrap()
        .to_string();
    let rotated = env.run_json(&["secret", "rotate"]);
    assert_ne!(rotated["fingerprint"].as_str().unwrap(), first_fingerprint);
    assert_value_clean(&rotated, &all_needles, "secret rotate output");
    let read_after_rotate = env.run_json(&["read", "--id", &fx.note_id]);
    assert_eq!(read_after_rotate["raw"].as_str().unwrap(), raw);
    let public_after_rotate = env.run_json(&["search", "qa-public-anchor-9271", "--limit", "8"]);
    assert!(public_after_rotate["total_matches"].as_u64().unwrap() >= 1);
    assert_value_clean(
        &public_after_rotate,
        &all_with_marker,
        "search after rotate",
    );
    assert_tree_clean(&env.config, &plain_needles, "config keystore after rotate");

    let (show_after_rotate_stdout, show_after_rotate_stderr) = assert_cli_failure_clean(
        &env,
        &["secret", "show", &fx.secret_ids[PEM]],
        None,
        &all_with_marker,
        "secret show after rotate",
    );
    assert!(show_after_rotate_stdout.is_empty());
    assert!(show_after_rotate_stderr.contains("interactive terminal"));
}

#[test]
fn stdio_mcp_agent_flow_never_leaks_and_denies_without_encrypt() {
    let env = Env::new();
    let fx = setup_fixture(&env);
    let plain_needles = never_leak_needles();
    let cipher_needles = fx.ciphertext_needles();
    let all_needles = combined(plain_needles.clone(), &cipher_needles);
    let mut all_with_marker = all_needles.clone();
    all_with_marker.push("vein-secret:".to_string());

    let read_before = env.run_json(&["read", "--id", &fx.note_id]);
    let revision = read_before["revision"].as_str().unwrap().to_string();
    let note_path = read_before["path"].as_str().unwrap().to_string();
    let new_api = "qa-api-key-ROTATED-CANARY-77aa55cc";
    let newer_api = "qa-api-key-REALLY-NEW-CANARY-99bb66dd";

    let mut secret_needles = plain_needles.clone();
    for value in [new_api, newer_api] {
        secret_needles.push(value.to_string());
        secret_needles.push(base64_encode(value.as_bytes()));
    }
    let secret_all_needles = combined(secret_needles.clone(), &cipher_needles);
    let mut secret_all_with_marker = secret_all_needles.clone();
    secret_all_with_marker.push("vein-secret:".to_string());

    let cfg = env.run_json(&["config", "set-stdio", "--enabled", "true"]);
    assert_eq!(cfg["mcp"]["stdio"]["enabled"], true);
    assert_eq!(
        cfg["mcp"]["stdio"]["permissions"],
        json!(["create", "modify"]),
        "stdio defaults must not include encrypt"
    );

    // 1) Default stdio grants (create + modify, no encrypt): every secret tool
    // is denied before any decryption, while read/search stay available.
    let requests = vec![
        mcp_method(
            1,
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "qa-agent", "version": "0.0.0" }
            }),
        ),
        mcp_method(2, "tools/list", json!({})),
        mcp_method(3, "prompts/list", json!({})),
        mcp_method(
            4,
            "prompts/get",
            json!({ "name": "skill", "arguments": { "task": "qa synthetic canary scan task" } }),
        ),
        mcp_call(
            5,
            "vein_search",
            json!({ "query": "qa-public-anchor-9271", "limit": 8 }),
        ),
        mcp_call(6, "vein_read", json!({ "id": fx.note_id })),
        mcp_call(7, "vein_folders", json!({})),
        mcp_call(8, "vein_secret_list", json!({})),
        mcp_call(
            9,
            "vein_secret_encrypt",
            json!({ "display_text": "QA 新增", "plaintext": API_KEY }),
        ),
        mcp_call(10, "vein_secret_reveal", json!({ "block": fx.fields[API] })),
        mcp_call(
            11,
            "vein_secret_update",
            json!({
                "id": fx.note_id,
                "expected_revision": revision,
                "secret_id": fx.secret_ids[API],
                "plaintext": new_api
            }),
        ),
        mcp_call(
            12,
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": "https://example.invalid/qa-never-called"
            }),
        ),
        mcp_call(
            13,
            "vein_read",
            json!({ "id": fx.note_id, "path": note_path }),
        ),
        mcp_call(14, "vein_list", json!({ "limit": 10 })),
        mcp_call(15, "vein_backlinks", json!({ "id": fx.note_id })),
    ];
    let (responses, stderr, ok) = env.mcp_stdio(&requests);
    assert!(ok, "stdio MCP exited non-zero: {stderr}");
    assert_no_needles(
        &stderr,
        &secret_all_with_marker,
        "stdio stderr (no encrypt)",
    );

    for id in [1, 2, 3, 4] {
        let response = response_for(&responses, id);
        assert!(
            response.get("error").is_none(),
            "JSON-RPC error for id {id}: {response}"
        );
        assert_value_clean(response, &secret_all_needles, "mcp metadata/skill response");
    }
    let tools = &response_for(&responses, 2)["result"]["tools"];
    let tool_names: Vec<&str> = tools
        .as_array()
        .unwrap()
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

    let search = &response_for(&responses, 5)["result"];
    assert_tool_success(search, "read-only vein_search");
    assert!(
        search["structuredContent"]["total_matches"]
            .as_u64()
            .unwrap()
            >= 1
    );
    assert_value_clean(
        response_for(&responses, 5),
        &secret_all_with_marker,
        "stdio search response",
    );

    let read = &response_for(&responses, 6)["result"];
    assert_tool_success(read, "read-only vein_read");
    let raw = read["structuredContent"]["raw"].as_str().unwrap();
    for field in &fx.fields {
        assert!(raw.contains(field));
    }
    assert_no_needles(
        &all_text(response_for(&responses, 6)),
        &secret_needles,
        "stdio vein_read response",
    );

    assert_value_clean(
        response_for(&responses, 7),
        &secret_all_with_marker,
        "stdio vein_folders response",
    );

    for id in [8, 9, 10, 11, 12] {
        let result = &response_for(&responses, id)["result"];
        assert_read_only(
            result,
            "encrypt",
            &format!("stdio secret tool without encrypt (id {id})"),
        );
        assert_value_clean(
            result,
            &secret_all_with_marker,
            &format!("stdio denied secret tool (id {id})"),
        );
    }
    let both = &response_for(&responses, 13)["result"];
    assert_eq!(both["isError"], true, "{both}");
    assert_eq!(
        both["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{both}"
    );
    assert_value_clean(
        response_for(&responses, 13),
        &secret_all_with_marker,
        "stdio read both id/path error",
    );
    let list = &response_for(&responses, 14)["result"];
    assert_tool_success(list, "read-only vein_list");
    assert!(
        !list["structuredContent"]["items"]
            .as_array()
            .unwrap()
            .is_empty(),
        "vein_list should return note metadata: {list}"
    );
    assert_value_clean(
        response_for(&responses, 14),
        &secret_all_with_marker,
        "stdio vein_list response",
    );
    let backlinks = &response_for(&responses, 15)["result"];
    assert_tool_success(backlinks, "read-only vein_backlinks");
    assert!(
        backlinks["structuredContent"]["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link["source_id"] == json!(fx.link_note_id)),
        "vein_backlinks should include the public link note: {backlinks}"
    );
    assert_value_clean(
        response_for(&responses, 15),
        &secret_all_with_marker,
        "stdio vein_backlinks response",
    );

    // 2) Encrypt granted (create + modify + encrypt): agent-style traversal and
    // explicit reveal paths. All non-reveal outputs must stay clean.
    let cfg = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
    ]);
    assert_eq!(
        cfg["mcp"]["stdio"]["permissions"],
        json!(["create", "modify", "encrypt"])
    );
    let requests_encrypt = vec![
        mcp_method(
            21,
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "qa-agent", "version": "0.0.0" }
            }),
        ),
        mcp_method(22, "tools/list", json!({})),
        mcp_method(
            23,
            "prompts/get",
            json!({ "name": "skill", "arguments": { "task": "qa synthetic canary scan task" } }),
        ),
        mcp_call(
            24,
            "vein_search",
            json!({ "query": "qa-public-anchor-9271", "limit": 8 }),
        ),
        mcp_call(
            25,
            "vein_search",
            json!({ "query": "CANARY-8f2c1d", "limit": 8 }),
        ),
        mcp_call(
            26,
            "vein_search",
            json!({ "query": "CANARY-3b7e9c0d4f6a", "limit": 8 }),
        ),
        mcp_call(
            27,
            "vein_search",
            json!({ "query": PEM_BODY_1, "limit": 8 }),
        ),
        mcp_call(28, "vein_read", json!({ "id": fx.note_id })),
        mcp_call(29, "vein_folders", json!({})),
        mcp_call(30, "vein_secret_list", json!({})),
        mcp_call(31, "vein_secret_list", json!({ "bogus": 1, "another": 2 })),
        mcp_call(32, "vein_read", json!({ "id": fx.note_id, "bogus": true })),
        mcp_call(33, "vein_secret_reveal", json!({ "block": fx.fields[API] })),
        mcp_call(34, "vein_secret_reveal", json!({ "block": fx.fields[PEM] })),
        mcp_call(
            35,
            "vein_secret_reveal",
            json!({ "block": fx.fields[API], "bogus": 1 }),
        ),
        mcp_call(
            36,
            "vein_secret_use",
            json!({
                "block": fx.fields[PEM],
                "action": "http_request",
                "url": "http://127.0.0.1:9/qa-pem-header"
            }),
        ),
        mcp_call(
            37,
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": "http://127.0.0.1:9/qa-header-prefix",
                "header_prefix": "Basic \r\nX-QA-Injected: 1"
            }),
        ),
        mcp_call(
            38,
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": "http://127.0.0.1:9/qa-reserved-header",
                "header": "Host"
            }),
        ),
        mcp_call(
            39,
            "vein_secret_update",
            json!({
                "id": fx.note_id,
                "expected_revision": revision,
                "secret_id": fx.secret_ids[API],
                "plaintext": new_api
            }),
        ),
        mcp_call(
            40,
            "vein_secret_update",
            json!({
                "id": fx.note_id,
                "expected_revision": revision,
                "secret_id": fx.secret_ids[API],
                "plaintext": newer_api
            }),
        ),
        mcp_call(41, "vein_read", json!({ "id": fx.note_id })),
    ];
    let (responses, stderr, ok) = env.mcp_stdio(&requests_encrypt);
    assert!(ok, "stdio MCP (encrypt) exited non-zero: {stderr}");
    assert_no_needles(&stderr, &secret_all_with_marker, "stdio stderr (encrypt)");

    for id in [21, 22, 23] {
        let response = response_for(&responses, id);
        assert!(response.get("error").is_none(), "id {id}: {response}");
        assert_value_clean(response, &secret_all_needles, "mcp metadata/skill");
    }
    let search = &response_for(&responses, 24)["result"];
    assert_tool_success(search, "encrypt vein_search");
    assert!(
        search["structuredContent"]["total_matches"]
            .as_u64()
            .unwrap()
            >= 1
    );
    assert_value_clean(
        response_for(&responses, 24),
        &secret_all_with_marker,
        "stdio public search",
    );
    for id in [25, 26, 27] {
        let query = match id {
            25 => "CANARY-8f2c1d",
            26 => "CANARY-3b7e9c0d4f6a",
            _ => PEM_BODY_1,
        };
        assert_tool_canary_search_clean(
            response_for(&responses, id),
            &secret_all_with_marker,
            query,
            &format!("stdio canary search {id}"),
        );
    }

    let read = &response_for(&responses, 28)["result"];
    assert_tool_success(read, "encrypt vein_read");
    let raw = read["structuredContent"]["raw"].as_str().unwrap();
    for field in &fx.fields {
        assert!(raw.contains(field));
    }
    assert_no_needles(
        &all_text(response_for(&responses, 28)),
        &secret_needles,
        "stdio read",
    );

    assert_value_clean(
        response_for(&responses, 29),
        &secret_all_with_marker,
        "stdio folders",
    );

    let listed = &response_for(&responses, 30)["result"];
    assert_tool_success(listed, "authorized vein_secret_list");
    assert_eq!(
        listed["structuredContent"]["secrets"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_value_clean(
        response_for(&responses, 30),
        &secret_all_with_marker,
        "authorized secret list",
    );

    let unknown_list = &response_for(&responses, 31)["result"];
    assert_eq!(unknown_list["isError"], true, "{unknown_list}");
    assert_eq!(
        unknown_list["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{unknown_list}"
    );
    assert_eq!(
        unknown_list["structuredContent"]["error"]["details"]["unknown_arguments"],
        json!(["another", "bogus"]),
        "{unknown_list}"
    );
    assert_value_clean(
        response_for(&responses, 31),
        &secret_all_with_marker,
        "secret_list unknown argument error",
    );

    let unknown_read = &response_for(&responses, 32)["result"];
    assert_eq!(unknown_read["isError"], true, "{unknown_read}");
    assert_eq!(
        unknown_read["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{unknown_read}"
    );
    assert_value_clean(
        response_for(&responses, 32),
        &secret_all_with_marker,
        "read unknown argument error",
    );

    // Explicitly authorized reveal is the only tool path allowed to return
    // plaintext (per its documented semantics).
    let revealed_api = &response_for(&responses, 33)["result"];
    assert_tool_success(revealed_api, "authorized reveal API key");
    assert_eq!(revealed_api["structuredContent"]["plaintext"], API_KEY);
    assert!(
        revealed_api["structuredContent"]["warning"]
            .as_str()
            .unwrap()
            .contains("无法撤回")
    );
    let api_free: Vec<String> = secret_all_with_marker
        .iter()
        .filter(|needle| {
            !needle.contains(API_KEY)
                && !needle.contains(base64_encode(API_KEY.as_bytes()).as_str())
        })
        .cloned()
        .collect();
    assert_value_clean(
        response_for(&responses, 33),
        &api_free,
        "authorized reveal API key (unrelated canaries)",
    );

    let revealed_pem = &response_for(&responses, 34)["result"];
    assert_tool_success(revealed_pem, "authorized reveal PEM");
    assert_eq!(revealed_pem["structuredContent"]["plaintext"], pem_secret());
    let pem_free: Vec<String> = secret_all_with_marker
        .iter()
        .filter(|needle| {
            !needle.contains("PEM")
                && !needle.contains(PEM_BODY_1)
                && !needle.contains(PEM_BODY_2)
                && !needle.contains(base64_encode(pem_secret().as_bytes()).as_str())
        })
        .cloned()
        .collect();
    assert_value_clean(
        response_for(&responses, 34),
        &pem_free,
        "authorized reveal PEM (unrelated canaries)",
    );

    let unknown_reveal = &response_for(&responses, 35)["result"];
    assert_eq!(unknown_reveal["isError"], true, "{unknown_reveal}");
    assert_eq!(
        unknown_reveal["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{unknown_reveal}"
    );
    assert_eq!(
        unknown_reveal["structuredContent"]["error"]["field"], "bogus",
        "{unknown_reveal}"
    );
    assert_value_clean(
        response_for(&responses, 35),
        &secret_all_with_marker,
        "reveal unknown argument error",
    );

    let pem_use = &response_for(&responses, 36)["result"];
    assert_eq!(pem_use["isError"], true, "{pem_use}");
    assert_eq!(
        pem_use["structuredContent"]["error"]["code"], "INVALID_INPUT",
        "{pem_use}"
    );
    assert!(
        pem_use["structuredContent"]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("control characters"),
        "{pem_use}"
    );
    assert_value_clean(
        response_for(&responses, 36),
        &secret_all_with_marker,
        "PEM header injection rejection",
    );

    let prefix_use = &response_for(&responses, 37)["result"];
    assert_eq!(prefix_use["isError"], true, "{prefix_use}");
    assert_eq!(
        prefix_use["structuredContent"]["error"]["field"], "header_prefix",
        "{prefix_use}"
    );
    assert_value_clean(
        response_for(&responses, 37),
        &secret_all_with_marker,
        "header_prefix injection rejection",
    );

    let host_use = &response_for(&responses, 38)["result"];
    assert_eq!(host_use["isError"], true, "{host_use}");
    assert_eq!(
        host_use["structuredContent"]["error"]["field"], "header",
        "{host_use}"
    );
    assert_value_clean(
        response_for(&responses, 38),
        &secret_all_with_marker,
        "reserved Host header rejection",
    );

    let updated = &response_for(&responses, 39)["result"];
    assert_tool_success(updated, "vein_secret_update");
    assert_eq!(updated["structuredContent"]["secret_returned"], false);
    let updated_field = updated["structuredContent"]["field"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(updated_field, fx.fields[API]);
    assert!(updated_field.starts_with("[QA API Key](vein-secret:"));
    assert!(
        updated["structuredContent"]["field"]
            .as_str()
            .unwrap()
            .contains("vein-secret:")
    );
    assert_no_needles(
        &all_text(response_for(&responses, 39)),
        &secret_needles,
        "secret update",
    );
    assert!(
        !response_for(&responses, 39)
            .to_string()
            .contains(&fx.ciphertexts[API]),
        "update response must not include the old ciphertext"
    );
    let updated_revision = updated["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(updated_revision, revision);

    let stale = &response_for(&responses, 40)["result"];
    assert_eq!(stale["isError"], true, "{stale}");
    assert_eq!(
        stale["structuredContent"]["error"]["code"], "REVISION_CONFLICT",
        "{stale}"
    );
    assert_eq!(
        stale["structuredContent"]["error"]["current_revision"], updated_revision,
        "{stale}"
    );
    assert_value_clean(
        response_for(&responses, 40),
        &secret_all_with_marker,
        "stale secret update conflict",
    );

    let read_after = &response_for(&responses, 41)["result"];
    assert_tool_success(read_after, "read after secret update");
    let raw_after = read_after["structuredContent"]["raw"].as_str().unwrap();
    assert!(raw_after.contains(&updated_field));
    assert!(!raw_after.contains(&fx.fields[API]));
    for field in [&fx.fields[ACCOUNT], &fx.fields[PEM]] {
        assert!(raw_after.contains(field));
    }
    assert_no_needles(
        &all_text(response_for(&responses, 41)),
        &secret_needles,
        "read after update",
    );

    // 3) Encrypt but no modify: list/reveal remain allowed; secret_update is
    // denied with required_permission=modify and must not touch the note.
    let cfg = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
        "--allow-modify",
        "false",
        "--allow-create",
        "true",
    ]);
    assert_eq!(
        cfg["mcp"]["stdio"]["permissions"],
        json!(["create", "encrypt"])
    );
    let requests_no_modify = vec![
        mcp_method(60, "tools/list", json!({})),
        mcp_call(61, "vein_secret_list", json!({})),
        mcp_call(
            62,
            "vein_secret_update",
            json!({
                "id": fx.note_id,
                "expected_revision": updated_revision,
                "secret_id": fx.secret_ids[API],
                "plaintext": newer_api
            }),
        ),
        mcp_call(63, "vein_secret_reveal", json!({ "block": updated_field })),
        mcp_call(
            64,
            "vein_search",
            json!({ "query": "CANARY-77aa55cc", "limit": 8 }),
        ),
        mcp_call(65, "vein_read", json!({ "id": fx.note_id })),
    ];
    let (responses, stderr, ok) = env.mcp_stdio(&requests_no_modify);
    assert!(
        ok,
        "stdio MCP (encrypt without modify) exited non-zero: {stderr}"
    );
    assert_no_needles(
        &stderr,
        &secret_all_with_marker,
        "stdio stderr (encrypt without modify)",
    );
    assert_value_clean(
        response_for(&responses, 60),
        &secret_all_needles,
        "tools/list without modify",
    );
    let listed = &response_for(&responses, 61)["result"];
    assert_tool_success(listed, "secret_list without modify");
    assert_eq!(
        listed["structuredContent"]["secrets"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_value_clean(
        response_for(&responses, 61),
        &secret_all_with_marker,
        "secret list without modify",
    );
    let denied_update = &response_for(&responses, 62)["result"];
    assert_read_only(denied_update, "modify", "secret_update without modify");
    assert_value_clean(
        response_for(&responses, 62),
        &secret_all_with_marker,
        "secret_update without modify",
    );
    assert_eq!(
        denied_update["structuredContent"]["error"]["details"]["tool"],
        "vein_secret_update"
    );
    let revealed_after = &response_for(&responses, 63)["result"];
    assert_tool_success(revealed_after, "reveal without modify");
    assert_eq!(revealed_after["structuredContent"]["plaintext"], new_api);
    let api_free: Vec<String> = secret_all_with_marker
        .iter()
        .filter(|needle| !needle.contains(new_api))
        .cloned()
        .collect();
    assert_value_clean(
        response_for(&responses, 63),
        &api_free,
        "reveal new API key (unrelated canaries)",
    );
    let hits = &response_for(&responses, 64)["result"];
    assert_tool_success(hits, "search rotated API key");
    assert_eq!(hits["structuredContent"]["total_matches"], 0, "{hits}");
    assert_value_clean(
        response_for(&responses, 64),
        &secret_all_with_marker,
        "search rotated API key",
    );
    let read = &response_for(&responses, 65)["result"];
    assert_tool_success(read, "read after denied update");
    assert!(
        read["structuredContent"]["raw"]
            .as_str()
            .unwrap()
            .contains(&updated_field),
        "denied update must leave the note body unchanged"
    );
    assert_no_needles(
        &all_text(response_for(&responses, 65)),
        &secret_needles,
        "read after denied update",
    );
}

struct LoopbackServer {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    requests: Arc<Mutex<Vec<String>>>,
    login_ok: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl LoopbackServer {
    /// A standards-compliant Basic-auth endpoint: it only returns 200 when the
    /// `Authorization` header is `Basic <expected_credential>`. On success it
    /// deliberately reflects the header, the raw stored secret and its
    /// percent-encoded form, so the redaction behavior can be asserted.
    fn start(expected_credential: &str, echo_secret: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let login_ok = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let requests_thread = Arc::clone(&requests);
        let login_ok_thread = Arc::clone(&login_ok);
        let expected = format!("Basic {expected_credential}");
        let echo_secret = echo_secret.to_string();
        let echo_encoded = percent_encode(&echo_secret);
        let handle = thread::spawn(move || {
            while !stop_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(5)))
                            .unwrap();
                        let mut raw = Vec::new();
                        let mut buffer = [0u8; 1024];
                        loop {
                            match stream.read(&mut buffer) {
                                Ok(0) => break,
                                Ok(read) => {
                                    raw.extend_from_slice(&buffer[..read]);
                                    if raw.windows(4).any(|window| window == b"\r\n\r\n") {
                                        break;
                                    }
                                }
                                Err(_) => break,
                            }
                        }
                        let request = String::from_utf8_lossy(&raw).to_string();
                        requests_thread.lock().unwrap().push(request.clone());
                        let header = request
                            .lines()
                            .find(|line| line.to_ascii_lowercase().starts_with("authorization:"))
                            .and_then(|line| line.split_once(':'))
                            .map(|(_, value)| value.trim().to_string())
                            .unwrap_or_default();
                        let login = request.starts_with("GET /login ") && header == expected;
                        if login {
                            login_ok_thread.store(true, Ordering::SeqCst);
                        }
                        let body = if login {
                            format!(
                                "{{\"ok\":true,\"authorization\":\"{}\",\"echo\":\"{}\",\"encoded\":\"{}\"}}",
                                header, echo_secret, echo_encoded
                            )
                        } else {
                            "{\"ok\":false}".to_string()
                        };
                        let status = if login { "200 OK" } else { "401 Unauthorized" };
                        let response = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            addr,
            stop,
            requests,
            login_ok,
            handle: Some(handle),
        }
    }

    fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            handle.join().unwrap();
        }
    }
}

#[test]
fn stdio_mcp_basic_auth_username_password_login_redacts_reflection() {
    let env = Env::new();
    let fx = setup_fixture(&env);
    let plain_needles = never_leak_needles();
    let cipher_needles = fx.ciphertext_needles();
    let mut all_with_marker = combined(plain_needles.clone(), &cipher_needles);
    all_with_marker.push("vein-secret:".to_string());
    let expected_credential = base64_encode(ACCOUNT_SECRET.as_bytes());

    env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
    ]);
    // Standards-compliant Basic server: it only accepts
    // `Authorization: Basic base64(username:password)`.
    let server = LoopbackServer::start(&expected_credential, ACCOUNT_SECRET);
    let url = format!("http://{}/login", server.addr);
    let requests = vec![
        mcp_method(
            1,
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "qa-agent", "version": "0.0.0" }
            }),
        ),
        mcp_call(
            2,
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "method": "GET",
                "url": url,
                "header": "Authorization",
                "header_prefix": "Basic "
            }),
        ),
    ];
    let (responses, stderr, ok) = env.mcp_stdio(&requests);
    assert!(ok, "stdio MCP basic auth exited non-zero: {stderr}");
    assert_no_needles(&stderr, &all_with_marker, "basic auth stderr");
    let response = &response_for(&responses, 2)["result"];
    assert_tool_success(response, "Basic auth secret_use");
    let structured = &response["structuredContent"];
    let status = structured["status"].as_u64().unwrap_or(0);
    let recorded = server.requests.lock().unwrap().clone();
    let login_ok = server.login_ok.load(Ordering::SeqCst);
    server.stop();

    let authorization = recorded
        .iter()
        .find_map(|request| {
            request
                .lines()
                .find(|line| line.to_ascii_lowercase().starts_with("authorization:"))
                .and_then(|line| line.split_once(':'))
                .map(|(_, value)| value.trim().to_string())
        })
        .unwrap_or_default();
    let valid_basic = format!("Basic {expected_credential}");
    let raw_injected = format!("Basic {ACCOUNT_SECRET}");
    let header_was_valid_basic = authorization == valid_basic;
    let header_was_raw_injected = authorization == raw_injected;

    assert_eq!(recorded.len(), 1, "expected exactly one login request");
    assert_value_clean(
        response_for(&responses, 2),
        &all_with_marker,
        "Basic auth secret_use response",
    );
    assert_eq!(structured["secret_returned"], false, "{structured}");
    assert_eq!(
        status, 200,
        "standard Basic login must succeed when the stored secret is `username:password` (kind=password) and header_prefix is `Basic `: valid_basic={header_was_valid_basic}, raw_injected={header_was_raw_injected}, login_ok={login_ok}, status={status}. Expected HTTP 200."
    );
    assert!(
        login_ok,
        "Basic auth login did not succeed on the loopback server"
    );
    assert_eq!(structured["redacted"], true, "{structured}");
    let body = structured["body"].as_str().unwrap();
    assert!(body.contains("[REDACTED]"), "{body}");
    assert!(
        !body.contains(ACCOUNT_SECRET),
        "server echo must be redacted: {body}"
    );
}

#[test]
fn stdio_mcp_basic_auth_preencoded_secret_login_redacts_reflection() {
    let env = Env::new();
    let fx = setup_fixture(&env);
    let plain_needles = never_leak_needles();
    let cipher_needles = fx.ciphertext_needles();
    let mut all_with_marker = combined(plain_needles.clone(), &cipher_needles);
    all_with_marker.push("vein-secret:".to_string());
    let preencoded = base64_encode(ACCOUNT_SECRET.as_bytes());

    // A secret that already stores `base64(username:password)` is a supported
    // compatibility form: a Basic-prefixed Authorization secret without a
    // colon is sent unchanged. This test is deliberately separate from the raw
    // username:password test above.
    let added = env.run_stdin_json(
        &[
            "secret",
            "add",
            &fx.note_id,
            "--display",
            "QA Basic 预编码",
            "--kind",
            "password",
        ],
        &format!("{preencoded}\n"),
    );
    assert_value_clean(&added, &plain_needles, "preencoded secret add output");
    let field = added["field"].as_str().unwrap().to_string();
    assert!(field.starts_with("[QA Basic 预编码](vein-secret:"));

    env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
    ]);
    let server = LoopbackServer::start(&preencoded, &preencoded);
    let url = format!("http://{}/login", server.addr);
    let requests = vec![
        mcp_method(
            1,
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "qa-agent", "version": "0.0.0" }
            }),
        ),
        mcp_call(
            2,
            "vein_secret_use",
            json!({
                "block": field,
                "action": "http_request",
                "method": "GET",
                "url": url,
                "header": "Authorization",
                "header_prefix": "Basic "
            }),
        ),
    ];
    let (responses, stderr, ok) = env.mcp_stdio(&requests);
    assert!(
        ok,
        "stdio MCP preencoded basic auth exited non-zero: {stderr}"
    );
    assert_no_needles(&stderr, &all_with_marker, "preencoded basic auth stderr");
    let response = &response_for(&responses, 2)["result"];
    assert_tool_success(response, "preencoded Basic auth secret_use");
    let structured = &response["structuredContent"];
    assert_eq!(structured["status"], 200, "{structured}");
    assert_eq!(structured["secret_returned"], false, "{structured}");
    assert_eq!(structured["redacted"], true, "{structured}");
    let body = structured["body"].as_str().unwrap();
    assert!(body.contains("[REDACTED]"), "{body}");
    assert!(
        body.contains("\"authorization\":\"Basic [REDACTED]\""),
        "{body}"
    );
    assert!(body.contains("\"echo\":\"[REDACTED]\""), "{body}");
    assert_value_clean(
        response_for(&responses, 2),
        &all_with_marker,
        "preencoded Basic auth response",
    );
    assert!(
        server.login_ok.load(Ordering::SeqCst),
        "preencoded Basic login did not succeed on the loopback server"
    );
    let recorded = server.requests.lock().unwrap().clone();
    assert_eq!(recorded.len(), 1, "expected exactly one login request");
    assert!(
        recorded[0]
            .lines()
            .any(|line| line.eq_ignore_ascii_case(&format!("Authorization: Basic {preencoded}"))),
        "Authorization header mismatch"
    );
    server.stop();
}

#[test]
fn stdio_mcp_pem_and_header_injection_errors_do_not_leak() {
    let env = Env::new();
    let fx = setup_fixture(&env);
    let plain_needles = never_leak_needles();
    let cipher_needles = fx.ciphertext_needles();
    let mut all_with_marker = combined(plain_needles, &cipher_needles);
    all_with_marker.push("vein-secret:".to_string());
    env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
    ]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();

    // A multiline PEM private key cannot be injected into an HTTP header; the
    // error must not contain the key, its Base64 form or any encoded payload,
    // and no request may reach the listener. The same holds for a CR/LF header
    // prefix attempt and reserved headers.
    let requests_denied = vec![
        mcp_call(
            11,
            "vein_secret_use",
            json!({
                "block": fx.fields[PEM],
                "action": "http_request",
                "url": format!("http://{addr}/pem")
            }),
        ),
        mcp_call(
            12,
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": format!("http://{addr}/inject"),
                "header_prefix": "Basic \r\nX-QA-Injected: 1"
            }),
        ),
        mcp_call(
            13,
            "vein_secret_use",
            json!({
                "block": fx.fields[ACCOUNT],
                "action": "http_request",
                "url": format!("http://{addr}/host"),
                "header": "Host"
            }),
        ),
    ];
    let (denied_responses, denied_stderr, denied_ok) = env.mcp_stdio(&requests_denied);
    assert!(
        denied_ok,
        "stdio MCP header rejection exited non-zero: {denied_stderr}"
    );
    assert_no_needles(&denied_stderr, &all_with_marker, "header rejection stderr");
    for (index, id) in [11, 12, 13].into_iter().enumerate() {
        let result = &response_for(&denied_responses, id)["result"];
        assert_eq!(result["isError"], true, "id {id}: {result}");
        assert_eq!(
            result["structuredContent"]["error"]["code"], "INVALID_INPUT",
            "id {id}: {result}"
        );
        assert_value_clean(
            response_for(&denied_responses, id),
            &all_with_marker,
            &format!("header rejection {index}"),
        );
    }
    let pem_error = &response_for(&denied_responses, 11)["result"];
    assert!(
        pem_error["structuredContent"]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("control characters"),
        "{pem_error}"
    );
    assert_eq!(
        response_for(&denied_responses, 12)["result"]["structuredContent"]["error"]["field"],
        "header_prefix"
    );
    assert_eq!(
        response_for(&denied_responses, 13)["result"]["structuredContent"]["error"]["field"],
        "header"
    );
    assert!(
        matches!(
            listener.accept(),
            Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock
        ),
        "rejected header injection attempts must not open a connection"
    );
}
