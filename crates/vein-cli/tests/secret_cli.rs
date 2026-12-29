use std::io::{BufRead as _, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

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
}

#[test]
fn cli_encrypts_into_markdown_and_keeps_keys_out_of_vault() {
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
            "--label",
            "部署令牌",
            "--kind",
            "token",
            "--allow-url",
            "https://api.example.com/v1",
        ],
        &format!("{plaintext}\n"),
    );
    let secret_id = added["secret_id"].as_str().unwrap().to_string();
    assert!(secret_id.starts_with("sec_"));
    assert_eq!(added["block"]["alg"], "chacha20-poly1305");
    assert!(!added.to_string().contains(plaintext));

    let read = env.run_json(&["read", "--id", &note_id]);
    let raw = read["raw"].as_str().unwrap();
    assert!(raw.contains("```vein-secret"));
    assert!(raw.contains(&secret_id));
    assert!(raw.contains("公开正文 searchable-public-word"));
    assert!(!raw.contains(plaintext));

    // Real Tantivy-backed search must not index the ciphertext block or any
    // plaintext accidentally placed inside a `vein-secret` fence.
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
    assert_eq!(
        listed["secrets"][0]["policy"]["allow_url_prefixes"],
        json!(["https://api.example.com/v1"])
    );
    assert_eq!(
        listed["secrets"][0]["policy"]["allow_plaintext_to_chat"],
        false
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

    let policy = env.run_json(&[
        "secret",
        "policy",
        &secret_id,
        "--allow-chat-plaintext",
        "true",
        "--add-allow-url",
        "https://api.example.com/v2",
    ]);
    assert_eq!(policy["policy"]["allow_plaintext_to_chat"], true);
    assert_eq!(
        policy["policy"]["allow_url_prefixes"],
        json!(["https://api.example.com/v1", "https://api.example.com/v2"])
    );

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
    let failed = env.run_with_stdin(
        &["secret", "add", "note_does_not_exist", "--label", "orphan"],
        "orphan-value",
    );
    assert!(!failed.status.success());
    let still = env.run_json(&["secret", "list"]);
    assert_eq!(still["secrets"].as_array().unwrap().len(), 1);

    // stdio MCP without any desktop runtime can read the same keystore when
    // CLI args point it at the temp config dir, and only exposes metadata.
    env.run_json(&["config", "set-stdio", "--enabled", "true"]);
    let mut child = env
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
    let result = &response["result"];
    assert_eq!(result["isError"], false, "{result}");
    assert_eq!(result["structuredContent"]["keystore"]["initialized"], true);
    assert_eq!(result["structuredContent"]["secrets"][0]["id"], secret_id);
    assert!(!line.contains(plaintext));
    drop(stdin);
    let status = child.wait().unwrap();
    assert!(status.success());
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
