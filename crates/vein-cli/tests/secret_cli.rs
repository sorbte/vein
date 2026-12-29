use std::io::{BufRead as _, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;
use vein_core::secret::{extract_secret_blocks, mask_secret_blocks};

fn exe() -> &'static str {
    env!("CARGO_BIN_EXE_vein")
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
        let mut command = Command::new(exe());
        command
            .arg("--vault")
            .arg(&self.vault)
            .arg("--cache-dir")
            .arg(&self.cache)
            .arg("--config-dir")
            .arg(&self.config);
        command
    }

    fn run(&self, args: &[&str]) -> std::process::Output {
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

    fn run_with_stdin(&self, args: &[&str], stdin_text: &str) -> std::process::Output {
        let mut child = self
            .command()
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(stdin_text.as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    }

    fn run_with_stdin_json(&self, args: &[&str], stdin_text: &str) -> Value {
        let output = self.run_with_stdin(args, stdin_text);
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

    fn call_stdio_secret_list(&self) -> (Value, bool) {
        let mut child = self
            .command()
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let request = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": "vein_secret_list", "arguments": {} }
        });
        writeln!(stdin, "{request}").unwrap();
        stdin.flush().unwrap();
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        let response: Value = serde_json::from_str(&line).unwrap();
        drop(stdin);
        let status = child.wait().unwrap();
        (response["result"].clone(), status.success())
    }
}

#[test]
fn cli_encrypts_into_inline_markdown_and_keeps_keys_out_of_vault() {
    let env = Env::new();
    let created = env.run_json(&[
        "create",
        "Secret note",
        "--body",
        "公开正文 searchable-public-word",
    ]);
    let note_id = created["id"].as_str().unwrap().to_string();
    let plaintext = "CLI-PLAINTEXT-zz9";

    let init = env.run_json(&["secret", "init"]);
    assert_eq!(init["initialized"], true);
    assert!(init["fingerprint"].as_str().unwrap().starts_with("MK-"));
    let first_fingerprint = init["fingerprint"].as_str().unwrap().to_string();

    let added = env.run_with_stdin_json(
        &[
            "secret",
            "add",
            &note_id,
            "--display",
            "部署令牌",
            "--kind",
            "token",
        ],
        &format!("{plaintext}\n"),
    );
    let secret_id = added["secret_id"].as_str().unwrap().to_string();
    assert!(secret_id.starts_with("sec_"));
    assert_eq!(added["block"]["alg"], "chacha20-poly1305");
    assert_eq!(added["label"], "部署令牌");
    assert_eq!(added["kind"], "token");
    assert!(added.as_object().unwrap().get("policy").is_none());
    let field = added["field"].as_str().unwrap().to_string();
    assert!(
        field.starts_with("[部署令牌](vein-secret:"),
        "unexpected inline field: {field}"
    );
    assert!(!added.to_string().contains(plaintext));

    let read = env.run_json(&["read", "--id", &note_id]);
    let raw = read["raw"].as_str().unwrap();
    assert!(raw.contains(&field));
    assert!(raw.contains("[部署令牌](vein-secret:"));
    assert!(!raw.contains("```vein-secret"));
    assert!(raw.contains("公开正文 searchable-public-word"));
    assert!(!raw.contains(plaintext));
    let blocks = extract_secret_blocks(raw);
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0].id, secret_id);
    let masked = mask_secret_blocks(raw);
    assert!(masked.contains("公开正文 searchable-public-word"));
    assert!(masked.contains("部署令牌"));
    assert!(!masked.contains("vein-secret:"));
    assert!(!masked.contains(&blocks[0].ciphertext));
    assert!(!masked.contains(&blocks[0].nonce));

    // Real Tantivy-backed search must not index the inline ciphertext or any
    // plaintext inside a legacy fence.
    let public_hits = env.run_json(&["search", "searchable-public-word", "--limit", "8"]);
    assert!(public_hits["total_matches"].as_u64().unwrap() >= 1);
    let secret_hits = env.run_json(&["search", plaintext, "--limit", "8"]);
    assert_eq!(secret_hits["total_matches"], 0);

    // A hit on public prose must not quote anything from a secret fence in its
    // snippet (the index projection is masked, but snippets come from raw
    // Markdown and need the same guard).
    let leak_note_body =
        "公开片段 snippetonlyword\n\n```vein-secret\nLEAKME-SNIPPET-PLAINTEXT\n```\n\n结尾公开文字";
    env.run_json(&["create", "Snippet Leak Guard", "--body", leak_note_body]);
    let snippet_hits = env.run_json(&["search", "snippetonlyword", "--limit", "8"]);
    assert!(snippet_hits["total_matches"].as_u64().unwrap() >= 1);
    assert!(
        !snippet_hits
            .to_string()
            .contains("LEAKME-SNIPPET-PLAINTEXT"),
        "snippet leaked secret fence content: {snippet_hits}"
    );
    assert!(
        !snippet_hits.to_string().contains("vein-secret"),
        "snippet exposed the secret fence marker: {snippet_hits}"
    );
    assert!(snippet_hits.to_string().contains("snippetonlyword"));

    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["keystore"]["initialized"], true);
    assert_eq!(listed["secrets"].as_array().unwrap().len(), 1);
    assert_eq!(listed["secrets"][0]["id"], secret_id);
    assert_eq!(listed["secrets"][0]["label"], "部署令牌");
    assert_eq!(listed["secrets"][0]["kind"], "token");
    assert!(
        listed["secrets"][0]
            .as_object()
            .unwrap()
            .get("policy")
            .is_none()
    );
    assert!(!listed.to_string().contains(plaintext));

    // The JSON keystore lives in the local config dir, not in the vault; the
    // vault contains only the ciphertext note and normal vault files.
    let keystore_files: Vec<_> = walk(&env.config);
    assert!(
        keystore_files
            .iter()
            .any(|path| path.extension().is_some_and(|ext| ext == "json")),
        "expected keystore JSON under the config directory"
    );
    for path in walk(&env.config) {
        let bytes = std::fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains(plaintext));
    }
    for path in walk(&env.vault) {
        if path.extension().is_some_and(|ext| ext == "json") {
            panic!("unexpected JSON file inside vault: {path:?}");
        }
    }

    // `secret show` refuses non-interactive pipes; it must not become an easy
    // plaintext read path for a tool-spawned CLI process.
    let shown = env.run(&["secret", "show", &secret_id]);
    assert!(!shown.status.success());
    assert!(
        String::from_utf8_lossy(&shown.stderr).contains("interactive terminal"),
        "unexpected stderr: {}",
        String::from_utf8_lossy(&shown.stderr)
    );
    assert!(shown.stdout.is_empty());

    // Legacy policy flags/subcommands are no longer accepted.
    let legacy_url_flag = env.run(&[
        "secret",
        "add",
        &note_id,
        "--display",
        "x",
        "--allow-url",
        "https://api.example.com",
    ]);
    assert!(!legacy_url_flag.status.success());
    let legacy_chat_flag = env.run(&[
        "secret",
        "add",
        &note_id,
        "--display",
        "x",
        "--allow-chat-plaintext",
    ]);
    assert!(!legacy_chat_flag.status.success());
    let legacy_policy = env.run(&["secret", "policy", &secret_id]);
    assert!(!legacy_policy.status.success());

    let rotated = env.run_json(&["secret", "rotate"]);
    assert_ne!(
        rotated["fingerprint"].as_str().unwrap(),
        first_fingerprint,
        "rotation must replace the master key fingerprint"
    );
    let shown_after = env.run(&["secret", "show", &secret_id]);
    assert!(!shown_after.status.success());
    let read_after = env.run_json(&["read", "--id", &note_id]);
    assert_eq!(read_after["raw"].as_str().unwrap(), raw);

    // A failed add against a missing note must not leave an orphan entry.
    // --label remains accepted as a compatibility alias for --display.
    let failed = env.run_with_stdin(
        &["secret", "add", "note_does_not_exist", "--label", "orphan"],
        "orphan-value",
    );
    assert!(!failed.status.success());
    assert!(
        String::from_utf8_lossy(&failed.stderr).contains("NOT_FOUND"),
        "unexpected stderr: {}",
        String::from_utf8_lossy(&failed.stderr)
    );
    let still = env.run_json(&["secret", "list"]);
    assert_eq!(still["secrets"].as_array().unwrap().len(), 1);

    // stdio MCP requires the independent encrypt permission; the old default
    // stdio grants (create + modify) must not imply it.
    env.run_json(&["config", "set-stdio", "--enabled", "true"]);
    let (denied, ok) = env.call_stdio_secret_list();
    assert!(ok);
    assert_eq!(denied["isError"], true, "{denied}");
    let error = &denied["structuredContent"]["error"];
    assert_eq!(error["code"], "READ_ONLY");
    assert_eq!(error["details"]["reason"], "permission_disabled");
    assert_eq!(error["details"]["required_permission"], "encrypt");
    assert_eq!(error["details"]["permissions"], json!(["create", "modify"]));
    assert!(!denied.to_string().contains(plaintext));

    let enabled = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
    ]);
    assert_eq!(
        enabled["mcp"]["stdio"]["permissions"],
        json!(["create", "modify", "encrypt"])
    );
    let (result, ok) = env.call_stdio_secret_list();
    assert!(ok);
    assert_eq!(result["isError"], false, "{result}");
    assert_eq!(result["structuredContent"]["keystore"]["initialized"], true);
    let entry = &result["structuredContent"]["secrets"][0];
    assert_eq!(entry["id"], secret_id);
    assert_eq!(entry["kind"], "token");
    assert_eq!(entry["label"], "部署令牌");
    assert!(entry.as_object().unwrap().get("policy").is_none());
    assert!(!result.to_string().contains(plaintext));
}

#[test]
fn cli_accepts_legacy_label_alias_for_display_text() {
    let env = Env::new();
    let created = env.run_json(&["create", "Alias note", "--body", "公开正文"]);
    let note_id = created["id"].as_str().unwrap().to_string();
    let plaintext = "CLI-ALIAS-PLAINTEXT-8841";
    let added = env.run_with_stdin_json(
        &["secret", "add", &note_id, "--label", "旧参数别名"],
        &format!("{plaintext}\n"),
    );
    assert_eq!(added["label"], "旧参数别名");
    let field = added["field"].as_str().unwrap();
    assert!(field.starts_with("[旧参数别名](vein-secret:"));
    let read = env.run_json(&["read", "--id", &note_id]);
    assert!(read["raw"].as_str().unwrap().contains(field));
    assert!(!read.to_string().contains(plaintext));
    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["secrets"][0]["label"], "旧参数别名");
}

#[test]
fn cli_rejects_multiline_display_without_writing_and_allows_empty_display() {
    let env = Env::new();
    let created = env.run_json(&["create", "Display guard note", "--body", "公开正文"]);
    let note_id = created["id"].as_str().unwrap().to_string();
    let plaintext = "CLI-DISPLAY-GUARD-9271";

    let failed = env.run_with_stdin(
        &["secret", "add", &note_id, "--display", "第一行\n第二行"],
        &format!("{plaintext}\n"),
    );
    assert!(!failed.status.success());
    assert!(failed.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&failed.stderr);
    assert!(
        stderr.contains("single line") || stderr.contains("display text"),
        "unexpected stderr: {stderr}"
    );
    assert!(
        !stderr.contains(plaintext),
        "stderr leaked plaintext: {stderr}"
    );

    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["keystore"]["initialized"], false);
    assert_eq!(listed["secrets"], json!([]));
    assert!(
        walk(&env.config).is_empty(),
        "invalid display text must not initialize the keystore: {:?}",
        walk(&env.config)
    );
    let read = env.run_json(&["read", "--id", &note_id]);
    let raw = read["raw"].as_str().unwrap();
    assert!(!raw.contains("vein-secret:"));
    assert!(!raw.contains(plaintext));

    let added = env.run_with_stdin_json(
        &["secret", "add", &note_id, "--display", ""],
        &format!("{plaintext}\n"),
    );
    assert_eq!(added["kind"], "generic");
    let label = added["label"].as_str().unwrap();
    assert!(!label.trim().is_empty());
    assert!(label.chars().count() <= 160);
    let field = added["field"].as_str().unwrap();
    assert!(field.starts_with("[](vein-secret:"), "{field}");
    let read = env.run_json(&["read", "--id", &note_id]);
    let raw = read["raw"].as_str().unwrap();
    assert!(raw.contains(field));
    assert!(!raw.contains(plaintext));
    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["keystore"]["initialized"], true);
    assert_eq!(listed["secrets"].as_array().unwrap().len(), 1);
    assert_eq!(listed["secrets"][0]["label"], label);
}

fn walk(root: &std::path::Path) -> Vec<PathBuf> {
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
    files
}
