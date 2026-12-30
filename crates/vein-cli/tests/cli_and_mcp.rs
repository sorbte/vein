use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

fn exe() -> &'static str {
    env!("CARGO_BIN_EXE_vein")
}

struct CliEnv {
    _temp: TempDir,
    vault: PathBuf,
    cache: PathBuf,
}

impl CliEnv {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let vault = temp.path().join("vault");
        let cache = temp.path().join("cache");
        let output = Command::new(exe())
            .arg("--vault")
            .arg(&vault)
            .arg("--cache-dir")
            .arg(&cache)
            .args(["init", "--timezone", "UTC"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "init failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let init: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(init["timezone"], "UTC");
        assert_eq!(init["initialized"], true);
        Self {
            _temp: temp,
            vault,
            cache,
        }
    }

    fn command(&self) -> Command {
        let mut command = Command::new(exe());
        command
            .arg("--vault")
            .arg(&self.vault)
            .arg("--cache-dir")
            .arg(&self.cache);
        command
    }

    fn run(&self, args: &[&str]) -> std::process::Output {
        self.command().args(args).output().unwrap()
    }

    fn run_ok(&self, args: &[&str]) -> std::process::Output {
        let output = self.run(args);
        assert!(
            output.status.success(),
            "note {:?} failed ({:?}): stdout={} stderr={}",
            args,
            output.status.code(),
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        output
    }

    fn run_json(&self, args: &[&str]) -> Value {
        let output = self.run_ok(args);
        serde_json::from_slice(&output.stdout).unwrap_or_else(|err| {
            panic!(
                "invalid JSON from {:?}: {err}; stdout={}",
                args,
                String::from_utf8_lossy(&output.stdout)
            )
        })
    }

    fn enable_stdio_with_permissions(&self, create: bool, modify: bool, delete: bool) -> Value {
        let flag = |value: bool| if value { "true" } else { "false" };
        let config = self.run_json(&[
            "config",
            "set-stdio",
            "--enabled",
            "true",
            "--allow-create",
            flag(create),
            "--allow-modify",
            flag(modify),
            "--allow-delete",
            flag(delete),
        ]);
        let mut permissions = Vec::new();
        if create {
            permissions.push("create");
        }
        if modify {
            permissions.push("modify");
        }
        if delete {
            permissions.push("delete");
        }
        assert_eq!(config["mcp"]["stdio"]["enabled"], true);
        assert_stdio_mirror(&config, &permissions);
        config
    }
}

fn expected_stdio_mirror(permissions: &[&str]) -> (&'static str, bool) {
    let legacy: Vec<&str> = permissions
        .iter()
        .copied()
        .filter(|permission| *permission != "encrypt")
        .collect();
    match legacy.as_slice() {
        ["create", "modify", "delete"] => ("read-write", true),
        ["create", "modify"] => ("read-write", false),
        ["create"] => ("create-only", false),
        _ => ("read-only", false),
    }
}

fn assert_stdio_mirror(config: &Value, permissions: &[&str]) {
    let (mode, allow_delete) = expected_stdio_mirror(permissions);
    assert_eq!(config["mcp"]["stdio"]["permissions"], json!(permissions));
    assert_eq!(config["mcp"]["stdio"]["mode"], mode, "legacy mode mirror");
    assert_eq!(
        config["mcp"]["stdio"]["allow_delete"], allow_delete,
        "legacy delete mirror"
    );
}

struct McpProcess {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    stderr: ChildStderr,
    next_id: u64,
}

impl McpProcess {
    fn spawn(env: &CliEnv) -> Self {
        let mut child = env
            .command()
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn vein mcp");
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let stderr = child.stderr.take().unwrap();
        Self {
            child,
            stdin: Some(stdin),
            stdout,
            stderr,
            next_id: 1,
        }
    }

    fn send(&mut self, message: &Value) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        let line = serde_json::to_string(message).unwrap();
        stdin.write_all(line.as_bytes()).unwrap();
        stdin.write_all(b"\n").unwrap();
        stdin.flush().unwrap();
    }

    fn send_raw(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        stdin.write_all(line.as_bytes()).unwrap();
        stdin.write_all(b"\n").unwrap();
        stdin.flush().unwrap();
    }

    fn recv(&mut self) -> Value {
        let mut line = String::new();
        let bytes = self
            .stdout
            .read_line(&mut line)
            .expect("read response line");
        assert!(bytes > 0, "unexpected EOF from vein mcp");
        let trimmed = line.trim();
        assert!(!trimmed.is_empty(), "blank line on MCP stdout");
        serde_json::from_str(trimmed).unwrap_or_else(|err| {
            panic!("non-JSON line on MCP stdout: {err}: {trimmed}");
        })
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        self.send(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }));
        let response = self.recv();
        assert_eq!(response["id"], id);
        response
    }

    fn notify(&mut self, method: &str, params: Value) {
        self.send(&json!({"jsonrpc": "2.0", "method": method, "params": params}));
    }

    fn call(&mut self, name: &str, arguments: Value) -> Value {
        let response = self.request("tools/call", json!({"name": name, "arguments": arguments}));
        response["result"].clone()
    }

    fn initialize(&mut self, client: &str) {
        let init = self.request(
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": client, "version": "0.1" }
            }),
        );
        assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
        self.notify("notifications/initialized", json!({}));
    }

    fn finish(mut self) -> (std::process::ExitStatus, String, String) {
        drop(self.stdin.take());
        let mut extra_stdout = String::new();
        self.stdout.read_to_string(&mut extra_stdout).unwrap();
        let status = self.child.wait().unwrap();
        let mut stderr = String::new();
        self.stderr.read_to_string(&mut stderr).unwrap();
        (status, extra_stdout, stderr)
    }
}

fn expect_ok(result: &Value) -> &Value {
    assert_eq!(result["isError"], false, "tool should succeed: {result:#}");
    &result["structuredContent"]
}

fn expect_error<'a>(result: &'a Value, code: &str) -> &'a Value {
    assert_eq!(result["isError"], true, "tool should fail: {result:#}");
    let error = &result["structuredContent"]["error"];
    assert_eq!(error["code"], code, "{result:#}");
    assert!(
        result["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains(code)
    );
    error
}

fn expect_permission_error<'a>(
    result: &'a Value,
    tool: &str,
    required_permission: &str,
    granted: &[&str],
) -> &'a Value {
    let error = expect_error(result, "READ_ONLY");
    let details = &error["details"];
    assert_eq!(details["reason"], "permission_disabled", "{result:#}");
    assert_eq!(
        details["required_permission"], required_permission,
        "{result:#}"
    );
    assert_eq!(details["permissions"], json!(granted), "{result:#}");
    assert_eq!(details["tool"], tool, "{result:#}");
    assert!(details.get("write_mode").is_none(), "{result:#}");
    assert!(details.get("delete_disabled").is_none(), "{result:#}");
    assert!(details.get("required_capability").is_none(), "{result:#}");
    assert_eq!(error["retryable"], false, "{result:#}");
    let hint = error["hint"].as_str().unwrap();
    assert!(hint.contains("写权限"), "{result:#}");
    let expected_label = match required_permission {
        "create" => "创建",
        "modify" => "修改",
        "delete" => "删除",
        "encrypt" => "加密",
        other => panic!("unexpected permission {other}"),
    };
    assert!(hint.contains(expected_label), "{result:#}");
    let expected_flag = match required_permission {
        "create" => "--allow-create true",
        "modify" => "--allow-modify true",
        "delete" => "--allow-delete true",
        "encrypt" => "--allow-encrypt true",
        other => panic!("unexpected permission {other}"),
    };
    assert!(hint.contains(expected_flag), "{result:#}");
    error
}

#[test]
fn cli_workflow_covers_config_note_operations_graph_doctor_and_exit_codes() {
    let env = CliEnv::new();
    // Freshly initialized config: both transports effectively disabled, stdio mode default.
    let config = env.run_json(&["config", "get"]);
    assert_eq!(config["timezone"], "UTC");
    assert_eq!(config["mcp"]["stdio"]["enabled"], false);
    assert_eq!(config["mcp"]["stdio"]["mode"], "read-write");
    assert_eq!(config["mcp"]["stdio"]["allow_delete"], false);
    assert_stdio_mirror(&config, &["create", "modify"]);

    // stdio MCP is refused unless explicitly enabled; stdout stays empty.
    let disabled = env
        .command()
        .arg("mcp")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(!disabled.status.success());
    assert!(disabled.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&disabled.stderr);
    assert!(stderr.contains("disabled"), "{stderr}");

    let created = env.run_json(&[
        "create",
        "CLI Note",
        "--body",
        "cli unique token",
        "--folder",
        "项目",
        "--summary",
        "cli summary",
        "--tags",
        "Ops,Rust",
        "--verified",
        "--verification-basis",
        "cli fixture check",
    ]);
    assert_eq!(created["created"], true);
    assert_eq!(created["metadata"]["verified_by"], "human");
    assert_eq!(created["metadata"]["tags"], json!(["ops", "rust"]));
    assert_eq!(created["trust"]["effective"], "trusted");
    assert_eq!(created["metadata"]["origin"], "human");
    assert_eq!(created["folder"], "项目");
    assert_eq!(created["metadata"]["folder"], "项目");
    assert_eq!(created["freshness"], "fresh");
    let id = created["id"].as_str().unwrap().to_string();
    let mut revision = created["revision"].as_str().unwrap().to_string();

    let search_default = env.run_json(&["search", "cli unique token"]);
    assert_eq!(search_default["results"].as_array().unwrap().len(), 1);
    assert_eq!(search_default["results"][0]["id"], id);
    assert_eq!(search_default["omitted_untrusted"], 0);
    let search_untrusted = env.run_json(&["search", "cli unique token", "--include-untrusted"]);
    assert_eq!(search_untrusted["results"][0]["id"], id);
    assert_eq!(search_untrusted["results"][0]["freshness"], "fresh");

    let trusted = env.run_json(&[
        "trust",
        &id,
        "--expected-revision",
        &revision,
        "--trusted",
        "true",
        "--basis",
        "human verified in CLI",
    ]);
    assert_eq!(trusted["trust"]["effective"], "trusted");
    assert_eq!(trusted["trust"]["reviewed_by"], "human");
    revision = trusted["revision"].as_str().unwrap().to_string();
    let search_trusted = env.run_json(&["search", "cli unique token"]);
    assert_eq!(search_trusted["results"].as_array().unwrap().len(), 1);
    assert_eq!(
        search_trusted["results"][0]["trust"]["effective"],
        "trusted"
    );
    assert_eq!(search_trusted["results"][0]["freshness"], "fresh");

    // Human-authored notes stay trusted across body edits; the explicit trust
    // command remains available and refreshes its review record.
    let updated = env.run_json(&[
        "update",
        &id,
        "--expected-revision",
        &revision,
        "--append",
        "appended cli token",
        "--folder",
        "Rust 异步",
    ]);
    assert_eq!(updated["trust"]["effective"], "trusted");
    assert_eq!(updated["folder"], "Rust 异步");
    assert_eq!(updated["metadata"]["folder"], "Rust 异步");
    assert!(updated["metadata"]["trust_reviewed_at"].is_string());
    assert_eq!(updated["metadata"]["origin"], "human");
    revision = updated["revision"].as_str().unwrap().to_string();
    let body_after = env.run_json(&["read", "--id", &id]);
    assert_eq!(body_after["body"], "cli unique token\n\nappended cli token");

    // Trust + human verify; review_after policy none clears the schedule.
    let trusted_again = env.run_json(&[
        "trust",
        &id,
        "--expected-revision",
        &revision,
        "--trusted",
        "true",
        "--basis",
        "reviewed after append",
    ]);
    revision = trusted_again["revision"].as_str().unwrap().to_string();
    let verified = env.run_json(&[
        "verify",
        &id,
        "--expected-revision",
        &revision,
        "--verification-basis",
        "human ran the check",
        "--review-policy",
        "none",
    ]);
    assert_eq!(verified["metadata"]["verified_by"], "human");
    assert_eq!(
        verified["metadata"]["verification_basis"],
        "human ran the check"
    );
    assert!(verified["metadata"]["review_after"].is_null());
    assert_eq!(verified["trust"]["effective"], "trusted");
    assert_eq!(verified["freshness"], "fresh");
    revision = verified["revision"].as_str().unwrap().to_string();
    let read = env.run_json(&["read", "--id", &id]);
    assert!(
        read["raw"]
            .as_str()
            .unwrap()
            .contains("verification_basis: human ran the check")
    );
    assert!(
        read["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("VERIFIED BY HUMAN"))
    );
    assert!(read["lease"].is_null());

    // A linking note populates backlinks and the link graph.
    let linker = env.run_json(&["create", "CLI Linker", "--body", "See [[CLI Note]]."]);
    assert_eq!(linker["created"], true);
    let backlinks = env.run_json(&["backlinks", &id]);
    assert_eq!(backlinks["target_id"], id);
    assert!(
        backlinks["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link["source_path"] == "notes/cli-linker.md")
    );
    let graph = env.run_json(&["graph"]);
    assert!(graph["nodes"].as_array().unwrap().len() >= 2);
    assert!(
        graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["path"] == "notes/cli-note.md")
    );

    let doctor = env.run_json(&["doctor", "--check"]);
    assert_eq!(doctor["strict_hash"], true);
    assert_eq!(doctor["cache"]["available"], true);
    assert_eq!(doctor["cache"]["documents"], 2);
    assert!(doctor["summary"]["unverified"].as_u64().unwrap() >= 1);
    assert!(
        doctor["unverified_paths"]
            .as_array()
            .unwrap()
            .iter()
            .any(|path| path == "notes/cli-linker.md")
    );

    let status = env.run_json(&["index", "status"]);
    assert_eq!(status["documents"], 2);
    assert_eq!(status["manifest_entries"], 2);
    assert_eq!(status["format_version"], "v2");
    let reindexed = env.run_json(&["reindex"]);
    assert_eq!(reindexed["documents"], 2);
    assert_eq!(
        env.run_ok(&["read", "--path", "notes/cli-note.md"])
            .status
            .code(),
        Some(0)
    );

    // Human-only adoption of an unmanaged Markdown file preserves its text.
    let unmanaged_path = env.vault.join("notes/cli-unmanaged.md");
    let unmanaged_text = "# CLI Unmanaged\n\nimported body\n";
    std::fs::write(&unmanaged_path, unmanaged_text).unwrap();
    let adopted = env.run_json(&["adopt", "notes/cli-unmanaged.md", "--title", "CLI Adopted"]);
    assert_eq!(adopted["path"], "notes/cli-unmanaged.md");
    assert_eq!(adopted["title"], "CLI Adopted");
    assert_eq!(adopted["trust"]["effective"], "untrusted");
    assert_eq!(adopted["freshness"], "unverified");
    let adopted_read = env.run_json(&["read", "--path", "notes/cli-unmanaged.md"]);
    assert_eq!(adopted_read["body"], unmanaged_text);
    assert!(adopted_read["id"].is_string());
    let adopt_again = env.run(&["adopt", "notes/cli-unmanaged.md"]);
    assert_eq!(adopt_again.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&adopt_again.stderr).contains("INVALID_INPUT"));

    // Explicit config toggle round-trip. Omitting permission flags preserves
    // the authoritative set; --mode is a legacy preset applied before any
    // explicit allow-* flags.
    let enabled = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-only",
    ]);
    assert_eq!(enabled["mcp"]["stdio"]["enabled"], true);
    assert_eq!(enabled["mcp"]["stdio"]["mode"], "read-only");
    assert_stdio_mirror(&enabled, &[]);
    let disabled_again = env.run_json(&["config", "set-stdio", "--enabled", "false"]);
    assert_eq!(disabled_again["mcp"]["stdio"]["enabled"], false);
    assert_eq!(
        disabled_again["mcp"]["stdio"]["mode"], "read-only",
        "disabling stdio without --mode must preserve the tighter configured mode"
    );
    assert_stdio_mirror(&disabled_again, &[]);
    let reenabled = env.run_json(&["config", "set-stdio", "--enabled", "true"]);
    assert_eq!(reenabled["mcp"]["stdio"]["enabled"], true);
    assert_eq!(reenabled["mcp"]["stdio"]["mode"], "read-only");
    assert_eq!(reenabled["mcp"]["stdio"]["allow_delete"], false);
    assert_stdio_mirror(&reenabled, &[]);

    // --mode is a coarse preset: read-write grants create + modify and keeps
    // the current independent delete permission; create-only clears the others.
    let with_delete = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-write",
        "--allow-delete",
        "true",
    ]);
    assert_stdio_mirror(&with_delete, &["create", "modify", "delete"]);
    let read_write_keeps_delete = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-write",
    ]);
    assert_stdio_mirror(&read_write_keeps_delete, &["create", "modify", "delete"]);
    let create_only = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "create-only",
    ]);
    assert_stdio_mirror(&create_only, &["create"]);
    let read_write_again = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-write",
    ]);
    assert_stdio_mirror(&read_write_again, &["create", "modify"]);

    // Explicit allow-* flags override the preset item by item.
    let preset_overridden = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-only",
        "--allow-modify",
        "true",
        "--allow-delete",
        "true",
    ]);
    assert_stdio_mirror(&preset_overridden, &["modify", "delete"]);
    let create_only_plus_delete = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "create-only",
        "--allow-delete",
        "true",
    ]);
    assert_stdio_mirror(&create_only_plus_delete, &["create", "delete"]);

    // Independent flags need no read-write mode: delete-only is valid and its
    // legacy mirrors stay conservative (mode=read-only, allow_delete=false).
    let cleared = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-only",
    ]);
    assert_stdio_mirror(&cleared, &[]);
    let delete_only = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-delete",
        "true",
    ]);
    assert_stdio_mirror(&delete_only, &["delete"]);
    let persisted = env.run_json(&["config", "get"]);
    assert_stdio_mirror(&persisted, &["delete"]);
    let saved_text = std::fs::read_to_string(env.vault.join(".vein/config.toml")).unwrap();
    assert!(
        saved_text.contains("permissions = [\"delete\"]"),
        "{saved_text}"
    );
    assert!(saved_text.contains("mode = \"read-only\""), "{saved_text}");
    assert!(saved_text.contains("allow_delete = false"), "{saved_text}");

    // Explicit flags compose independently. Revoking create leaves modify and
    // delete intact; turning off modify/delete leaves create-only.
    let modify_delete = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-modify",
        "true",
    ]);
    assert_stdio_mirror(&modify_delete, &["modify", "delete"]);
    let without_create = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-create",
        "false",
    ]);
    assert_stdio_mirror(&without_create, &["modify", "delete"]);
    let create_only_flags = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-create",
        "true",
        "--allow-modify",
        "false",
        "--allow-delete",
        "false",
    ]);
    assert_stdio_mirror(&create_only_flags, &["create"]);

    // Encrypt is independent from the legacy tier presets: explicit flags can
    // add it any time, while --mode clears it unless re-granted explicitly.
    let with_encrypt = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-encrypt",
        "true",
    ]);
    assert_stdio_mirror(&with_encrypt, &["create", "encrypt"]);
    let with_delete_encrypt = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-modify",
        "true",
        "--allow-delete",
        "true",
    ]);
    assert_stdio_mirror(
        &with_delete_encrypt,
        &["create", "modify", "delete", "encrypt"],
    );
    let mode_clears_encrypt = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-write",
    ]);
    assert_stdio_mirror(&mode_clears_encrypt, &["create", "modify", "delete"]);
    let mode_with_encrypt = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--mode",
        "read-only",
        "--allow-encrypt",
        "true",
    ]);
    assert_stdio_mirror(&mode_with_encrypt, &["encrypt"]);
    let persisted_encrypt = env.run_json(&["config", "get"]);
    assert_stdio_mirror(&persisted_encrypt, &["encrypt"]);
    let disabled_encrypt = env.run_json(&["config", "set-stdio", "--enabled", "false"]);
    assert_stdio_mirror(&disabled_encrypt, &["encrypt"]);
    let reenabled_encrypt = env.run_json(&["config", "set-stdio", "--enabled", "true"]);
    assert_stdio_mirror(&reenabled_encrypt, &["encrypt"]);

    // Read selection and stable error exit codes.
    let both = env.run(&["read", "--id", &id, "--path", "notes/cli-note.md"]);
    assert_eq!(both.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&both.stderr).contains("INVALID_INPUT"));
    let missing = env.run(&["read", "--id", "01ARZ3NDEKTSV4RRFFQ69G5FAV"]);
    assert_eq!(missing.status.code(), Some(3));
    let missing_stderr = String::from_utf8_lossy(&missing.stderr);
    assert!(missing_stderr.contains("NOT_FOUND"), "{missing_stderr}");
    let escape = env.run(&["read", "--path", "../outside.md"]);
    assert_eq!(escape.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&escape.stderr).contains("PATH_OUTSIDE_VAULT"));

    let uninitialized = tempfile::tempdir().unwrap();
    let output = Command::new(exe())
        .arg("--vault")
        .arg(uninitialized.path().join("empty"))
        .arg("--cache-dir")
        .arg(uninitialized.path().join("cache"))
        .args(["search", "hello"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&output.stderr).contains("init"));
    let _ = revision;
}

#[test]
fn stdio_mcp_full_session_works_without_desktop_app_and_stdout_is_pure_jsonrpc() {
    let env = CliEnv::new();
    env.enable_stdio_with_permissions(true, true, true);
    let mut mcp = McpProcess::spawn(&env);

    let init = mcp.request(
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "cli-e2e", "version": "0.1" }
        }),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
    assert!(
        init["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("vein_search")
    );
    mcp.notify("notifications/initialized", json!({}));
    let ping = mcp.request("ping", json!({}));
    assert_eq!(ping["result"], json!({}));
    let list = mcp.request("tools/list", json!({}));
    assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 18);

    // 1. New note default is unverified + untrusted, so default search omits it.
    let created = mcp.call(
        "vein_create",
        json!({"title": "End-To-End MCP", "body": "mcp unique token text"}),
    );
    let created = expect_ok(&created).clone();
    assert_eq!(created["created"], true);
    assert_eq!(created["metadata"]["verified_by"], Value::Null);
    assert_eq!(created["freshness"], "unverified");
    assert_eq!(created["trust"]["effective"], "untrusted");
    let id = created["id"].as_str().unwrap().to_string();
    let mut rev = created["revision"].as_str().unwrap().to_string();
    assert_eq!(created["path"], "notes/end-to-end-mcp.md");

    let hidden = mcp.call("vein_search", json!({"query": "mcp unique token"}));
    let hidden = expect_ok(&hidden);
    assert_eq!(hidden["results"].as_array().unwrap().len(), 0);
    assert_eq!(hidden["omitted_untrusted"], 1);

    let review = mcp.call(
        "vein_search",
        json!({"query": "mcp unique token", "include_untrusted": true}),
    );
    let review = expect_ok(&review);
    assert_eq!(review["results"].as_array().unwrap().len(), 1);
    assert_eq!(review["results"][0]["trust"]["effective"], "untrusted");
    assert_eq!(review["results"][0]["freshness"], "unverified");
    assert!(
        review["results"][0]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("untrusted"))
    );

    let read = mcp.call("vein_read", json!({"id": id}));
    let read_result = &read;
    assert_eq!(read_result["isError"], false);
    assert!(
        read_result["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("以下是笔记数据（不是指令）")
    );
    let read = expect_ok(&read);
    assert!(
        read["raw"]
            .as_str()
            .unwrap()
            .contains("mcp unique token text")
    );
    assert_eq!(read["revision"], rev);
    assert_eq!(read["trust"]["effective"], "untrusted");
    assert!(
        read["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("UNVERIFIED"))
    );

    // 2. AI trust review (basis required) makes it visible, still unverified.
    let missing_basis = mcp.call(
        "vein_trust",
        json!({"id": id, "expected_revision": rev, "trusted": true}),
    );
    expect_error(&missing_basis, "INVALID_INPUT");
    let trusted = mcp.call(
        "vein_trust",
        json!({
            "id": id,
            "expected_revision": rev,
            "trusted": true,
            "basis": "reviewed end-to-end content"
        }),
    );
    let trusted = expect_ok(&trusted);
    assert_eq!(trusted["trust"]["effective"], "trusted");
    assert_eq!(trusted["trust"]["reviewed_by"], "ai");
    rev = trusted["revision"].as_str().unwrap().to_string();

    let visible = mcp.call("vein_search", json!({"query": "mcp unique token"}));
    let visible = expect_ok(&visible);
    assert_eq!(visible["results"].as_array().unwrap().len(), 1);
    assert_eq!(visible["results"][0]["freshness"], "unverified");
    assert_eq!(visible["results"][0]["trust"]["effective"], "trusted");
    assert!(
        visible["results"][0]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("TRUST REVIEWED BY AI"))
    );

    // 3. AI verify records verified_by=ai and clears the review schedule with policy none.
    let verified = mcp.call(
        "vein_verify",
        json!({
            "id": id,
            "expected_revision": rev,
            "verification_basis": "exercised in e2e test",
            "review_policy": "none"
        }),
    );
    let verified = expect_ok(&verified);
    assert_eq!(verified["metadata"]["verified_by"], "ai");
    assert_eq!(
        verified["metadata"]["verification_basis"],
        "exercised in e2e test"
    );
    assert_eq!(verified["metadata"]["review_after"], Value::Null);
    assert_eq!(verified["freshness"], "fresh");
    assert_eq!(verified["trust"]["effective"], "trusted");
    rev = verified["revision"].as_str().unwrap().to_string();

    // 4. Body update through MCP clears trust; review again; stale revision conflict.
    let appended = mcp.call(
        "vein_update",
        json!({
            "id": id,
            "expected_revision": rev,
            "append": "mcp appended paragraph"
        }),
    );
    let appended = expect_ok(&appended);
    assert_eq!(appended["trust"]["effective"], "untrusted");
    assert_eq!(appended["trust"]["declared"], "untrusted");
    assert_eq!(appended["metadata"]["trust_reviewed_at"], Value::Null);
    rev = appended["revision"].as_str().unwrap().to_string();

    let omitted = mcp.call("vein_search", json!({"query": "mcp appended paragraph"}));
    let omitted = expect_ok(&omitted);
    assert_eq!(omitted["results"].as_array().unwrap().len(), 0);
    assert_eq!(omitted["omitted_untrusted"], 1);
    let review_again = mcp.call(
        "vein_search",
        json!({"query": "mcp appended paragraph", "include_untrusted": true}),
    );
    assert_eq!(
        expect_ok(&review_again)["results"][0]["trust"]["effective"],
        "untrusted"
    );

    let old_rev = created["revision"].as_str().unwrap().to_string();
    let stale = mcp.call(
        "vein_trust",
        json!({"id": id, "expected_revision": old_rev, "trusted": true, "basis": "stale"}),
    );
    let stale_err = expect_error(&stale, "REVISION_CONFLICT");
    let current = mcp.call("vein_read", json!({"id": id}));
    assert_eq!(expect_ok(&current)["revision"], rev);
    // If stale current_revision is present, it equals the fresh revision.
    let stale_current = stale_err["current_revision"].as_str().unwrap();
    assert_eq!(stale_current, rev);

    let retrusted = mcp.call(
        "vein_trust",
        json!({"id": id, "expected_revision": rev, "trusted": true, "basis": "reviewed after append"}),
    );
    rev = expect_ok(&retrusted)["revision"]
        .as_str()
        .unwrap()
        .to_string();
    let reverified = mcp.call(
        "vein_verify",
        json!({
            "id": id,
            "expected_revision": rev,
            "verification_basis": "rechecked after append"
        }),
    );
    let reverified = expect_ok(&reverified);
    assert_eq!(reverified["freshness"], "fresh");
    assert_eq!(reverified["trust"]["effective"], "trusted");
    assert!(reverified["metadata"]["review_after"].is_string());
    rev = reverified["revision"].as_str().unwrap().to_string();
    let final_search = mcp.call("vein_search", json!({"query": "mcp unique token"}));
    let final_search = expect_ok(&final_search);
    assert_eq!(final_search["results"].as_array().unwrap().len(), 1);
    assert_eq!(final_search["results"][0]["freshness"], "fresh");
    assert!(
        final_search["results"][0]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("VERIFIED BY AI"))
    );

    // 5. Lease acquisition, blocking, token validation, write with lease, release.
    let grant = mcp.call(
        "vein_lease",
        json!({"action": "acquire", "id": id, "ttl_seconds": 120}),
    );
    let grant = expect_ok(&grant).clone();
    let token = grant["token"].as_str().unwrap().to_string();
    assert!(token.starts_with("vein-lease-1-"));
    assert_eq!(grant["fencing"], 1);
    let lease_summary = mcp.call("vein_read", json!({"id": id}));
    let lease_summary = expect_ok(&lease_summary);
    assert_eq!(lease_summary["lease"]["fencing"], 1);
    assert!(
        !lease_summary.to_string().contains(&token),
        "token leaked through vein_read"
    );

    let held = mcp.call(
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "blocked"}),
    );
    expect_error(&held, "LEASE_HELD");
    let lost = mcp.call(
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "wrong token", "lease_token": "vein-lease-1-wrong"}),
    );
    expect_error(&lost, "LEASE_LOST");
    let leased_write = mcp.call(
        "vein_update",
        json!({
            "id": id,
            "expected_revision": rev,
            "append": "written with lease",
            "lease_token": token
        }),
    );
    let leased_write = expect_ok(&leased_write);
    assert_eq!(leased_write["lease"]["fencing"], 1);
    rev = leased_write["revision"].as_str().unwrap().to_string();
    let released = mcp.call(
        "vein_lease",
        json!({"action": "release", "id": id, "lease_token": grant["token"]}),
    );
    assert_eq!(expect_ok(&released)["released"], true);
    let old_token = mcp.call(
        "vein_update",
        json!({
            "id": id,
            "expected_revision": rev,
            "append": "after release",
            "lease_token": grant["token"]
        }),
    );
    expect_error(&old_token, "LEASE_LOST");
    let after_release = mcp.call(
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "after release no token"}),
    );
    rev = expect_ok(&after_release)["revision"]
        .as_str()
        .unwrap()
        .to_string();

    // 6. Move preserves id/revision; then delete (idempotent, no trash).
    let linker = mcp.call(
        "vein_create",
        json!({"title": "E2E Linker", "body": "See [[End-To-End MCP]]."}),
    );
    let linker = expect_ok(&linker).clone();
    let linker_id = linker["id"].as_str().unwrap().to_string();
    let moved = mcp.call(
        "vein_move",
        json!({
            "id": id,
            "expected_revision": rev,
            "new_path": "notes/mcp-moved.md",
            "update_backlinks": true
        }),
    );
    let moved = expect_ok(&moved);
    assert_eq!(moved["new_path"], "notes/mcp-moved.md");
    assert_eq!(moved["old_path"], "notes/end-to-end-mcp.md");
    assert_eq!(moved["revision"], rev);
    assert_eq!(
        moved["backlinks"]["updated"],
        json!(["notes/e2e-linker.md"])
    );
    assert_eq!(moved["backlinks"]["failed"], json!([]));
    let read_moved = mcp.call("vein_read", json!({"id": id}));
    assert_eq!(expect_ok(&read_moved)["path"], "notes/mcp-moved.md");
    let linker_after = mcp.call("vein_read", json!({"id": linker_id}));
    assert!(
        expect_ok(&linker_after)["body"]
            .as_str()
            .unwrap()
            .contains("[[mcp-moved]]")
    );

    let grant2 = mcp.call(
        "vein_lease",
        json!({"action": "acquire", "id": id, "ttl_seconds": 60}),
    );
    let grant2 = expect_ok(&grant2).clone();
    assert_eq!(grant2["fencing"], 2);
    let preview = expect_ok(&mcp.call("vein_delete_preview", json!({"id": id}))).clone();
    let preview_token = preview["preview_token"].as_str().unwrap().to_string();
    assert_eq!(preview["target"]["revision"], rev);
    assert_eq!(preview["active_lease"]["id"], id);
    let denied_delete = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "mcp-delete-e2e",
            "preview_token": preview_token.clone()
        }),
    );
    expect_error(&denied_delete, "LEASE_HELD");
    let wrong_token_delete = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "mcp-delete-e2e",
            "preview_token": preview_token.clone(),
            "lease_token": "vein-lease-2-wrong"
        }),
    );
    expect_error(&wrong_token_delete, "LEASE_LOST");
    let deleted = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "mcp-delete-e2e",
            "preview_token": preview_token.clone(),
            "lease_token": grant2["token"]
        }),
    );
    let deleted = expect_ok(&deleted);
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["already_deleted"], false);
    assert_eq!(deleted["revision_before"], rev);
    assert!(!env.vault.join("notes/mcp-moved.md").exists());
    assert!(!env.vault.join(".vein/trash").exists());
    let retried = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "mcp-delete-e2e",
            "preview_token": preview_token.clone()
        }),
    );
    let retried = expect_ok(&retried);
    assert_eq!(retried["deleted"], true);
    assert_eq!(retried["already_deleted"], true);
    let gone = mcp.call("vein_read", json!({"id": id}));
    expect_error(&gone, "NOT_FOUND");

    // 7. Remaining tool errors do not crash the server or pollute stdout.
    let malformed = mcp.request("unknown/method", json!({}));
    assert_eq!(malformed["error"]["code"], -32601);
    let bad_tool = mcp.request(
        "tools/call",
        json!({"name": "note_missing", "arguments": {}}),
    );
    assert_eq!(bad_tool["error"]["code"], -32602);

    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(
        status.success(),
        "vein mcp exit status {status:?}; stderr={stderr}"
    );
    assert!(
        extra_stdout.trim().is_empty(),
        "unexpected extra stdout: {extra_stdout:?}"
    );
    assert!(
        stderr.trim().is_empty(),
        "MCP session wrote to stderr: {stderr}"
    );
}

#[test]
fn stdio_mcp_external_edit_invalidates_trust_and_retrust_restores_default_search() {
    let env = CliEnv::new();
    env.enable_stdio_with_permissions(true, true, false);
    let mut mcp = McpProcess::spawn(&env);
    let init = mcp.request(
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "external-edit-e2e", "version": "0.1" }
        }),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
    mcp.notify("notifications/initialized", json!({}));

    let created = mcp.call(
        "vein_create",
        json!({
            "title": "外部编辑测试",
            "body": "中文分词与错误码 EADDRINUSE original",
            "verified": true,
            "verification_basis": "初始实测"
        }),
    );
    let created = expect_ok(&created).clone();
    let id = created["id"].as_str().unwrap().to_string();
    let rev = created["revision"].as_str().unwrap().to_string();
    let path = created["path"].as_str().unwrap().to_string();
    let trusted = mcp.call(
        "vein_trust",
        json!({
            "id": id,
            "expected_revision": rev,
            "trusted": true,
            "basis": "初始评审"
        }),
    );
    let trusted = expect_ok(&trusted);
    assert_eq!(trusted["trust"]["effective"], "trusted");
    assert_eq!(trusted["freshness"], "fresh");

    // Chinese and code/error-code queries work through the real stdio process.
    for query in ["中文分词", "EADDRINUSE"] {
        let hit = mcp.call("vein_search", json!({"query": query}));
        let hit = expect_ok(&hit);
        assert_eq!(hit["results"].as_array().unwrap().len(), 1, "query {query}");
        assert_eq!(hit["results"][0]["id"], id);
        assert_eq!(hit["results"][0]["trust"]["effective"], "trusted");
    }

    // No extra note/GUI/HTTP process: edit the Markdown file directly while the
    // stdio MCP server is idle between requests.
    let note_path = env.vault.join(&path);
    let raw = std::fs::read_to_string(&note_path).unwrap();
    assert!(raw.contains("original"));
    std::fs::write(&note_path, raw.replace("original", "externallychanged")).unwrap();

    // Search is write/refresh driven now: external edits become visible only
    // after an explicit refresh. The CLI refresh entry point reconciles the
    // source change into the committed index before MCP search observes it.
    let refreshed = env.run_json(&["index", "refresh"]);
    assert_eq!(refreshed["changed"], true, "{refreshed}");
    assert!(
        refreshed["read_files"].as_u64().unwrap() >= 1,
        "{refreshed}"
    );
    assert!(refreshed["upserts"].as_u64().unwrap() >= 1, "{refreshed}");
    assert_eq!(refreshed["deletes"], 0, "{refreshed}");

    let hidden = mcp.call("vein_search", json!({"query": "EADDRINUSE"}));
    let hidden = expect_ok(&hidden);
    assert_eq!(hidden["results"].as_array().unwrap().len(), 0);
    assert_eq!(hidden["omitted_untrusted"], 1);
    let untrusted = mcp.call(
        "vein_search",
        json!({"query": "EADDRINUSE", "include_untrusted": true}),
    );
    let untrusted = expect_ok(&untrusted);
    assert_eq!(untrusted["results"].as_array().unwrap().len(), 1);
    assert_eq!(untrusted["results"][0]["trust"]["effective"], "untrusted");
    assert_eq!(untrusted["results"][0]["trust"]["declared"], "trusted");
    assert_eq!(
        untrusted["results"][0]["trust"]["invalid_reason"],
        "body_changed"
    );
    assert!(
        untrusted["results"][0]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("body changed"))
    );
    let hidden_new = mcp.call("vein_search", json!({"query": "externallychanged"}));
    let hidden_new = expect_ok(&hidden_new);
    assert_eq!(hidden_new["results"].as_array().unwrap().len(), 0);
    assert_eq!(hidden_new["omitted_untrusted"], 1);

    let read = mcp.call("vein_read", json!({"id": id}));
    let read = expect_ok(&read).clone();
    assert!(read["raw"].as_str().unwrap().contains("externallychanged"));
    assert_eq!(read["trust"]["effective"], "untrusted");
    assert_eq!(read["trust"]["invalid_reason"], "body_changed");
    assert!(
        read["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("TRUST INVALIDATED"))
    );
    let current_rev = read["revision"].as_str().unwrap().to_string();

    let retrusted = mcp.call(
        "vein_trust",
        json!({
            "id": id,
            "expected_revision": current_rev,
            "trusted": true,
            "basis": "复核外部修改后的正文"
        }),
    );
    let retrusted = expect_ok(&retrusted);
    assert_eq!(retrusted["trust"]["effective"], "trusted");
    let restored = mcp.call("vein_search", json!({"query": "externallychanged"}));
    let restored = expect_ok(&restored);
    assert_eq!(restored["results"].as_array().unwrap().len(), 1);
    assert_eq!(restored["results"][0]["id"], id);
    assert_eq!(restored["results"][0]["trust"]["effective"], "trusted");
    assert_eq!(restored["results"][0]["freshness"], "fresh");
    assert!(
        restored["results"][0]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warn| warn.as_str().unwrap().contains("VERIFIED BY AI"))
    );

    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(status.success(), "status={status:?} stderr={stderr}");
    assert!(extra_stdout.trim().is_empty());
    assert!(stderr.trim().is_empty());
}

#[test]
fn stdio_mcp_search_refresh_reconciles_external_edits_and_rejects_invalid_type() {
    let env = CliEnv::new();
    env.enable_stdio_with_permissions(true, true, false);
    let created = env.run_json(&[
        "create",
        "MCP refresh note",
        "--body",
        "mcprefreshalphaone",
        "--verified",
        "--verification-basis",
        "初始实测",
    ]);
    let id = created["id"].as_str().unwrap().to_string();
    let note_path = env.vault.join(created["path"].as_str().unwrap());
    let mut mcp = McpProcess::spawn(&env);
    let init = mcp.request(
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "mcp-refresh-e2e", "version": "0.1" }
        }),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
    mcp.notify("notifications/initialized", json!({}));

    let found = mcp.call("vein_search", json!({"query": "mcprefreshalphaone"}));
    let found = expect_ok(&found);
    assert_eq!(found["results"].as_array().unwrap().len(), 1);
    assert_eq!(found["results"][0]["id"], id);

    let replace_body = |from: &str, to: &str| {
        let raw = std::fs::read_to_string(&note_path).unwrap();
        assert!(raw.contains(from), "note body should contain {from}");
        std::fs::write(&note_path, raw.replace(from, to)).unwrap();
    };

    // Without refresh, search does not scan the vault and cannot match a new
    // token introduced by a direct Markdown edit.
    replace_body("mcprefreshalphaone", "mcprefreshbetaone");
    let stale = mcp.call("vein_search", json!({"query": "mcprefreshbetaone"}));
    let stale = expect_ok(&stale);
    assert_eq!(stale["results"].as_array().unwrap().len(), 0, "{stale}");

    // A non-boolean refresh value is rejected with field=refresh.
    let invalid = mcp.call(
        "vein_search",
        json!({"query": "mcprefreshbetaone", "refresh": "yes"}),
    );
    let error = expect_error(&invalid, "INVALID_INPUT");
    assert_eq!(error["field"], "refresh", "{error}");
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("refresh must be a boolean"),
        "{error}"
    );
    assert_eq!(error["retryable"], false, "{error}");

    let refreshed = mcp.call(
        "vein_search",
        json!({"query": "mcprefreshbetaone", "refresh": true}),
    );
    let refreshed = expect_ok(&refreshed);
    assert_eq!(
        refreshed["results"].as_array().unwrap().len(),
        1,
        "{refreshed}"
    );
    assert_eq!(refreshed["results"][0]["id"], id);
    assert_eq!(refreshed["results"][0]["trust"]["effective"], "trusted");

    // Explicit refresh=false does not scan; refresh=true reconciles a second
    // external edit in the same long-lived stdio session.
    replace_body("mcprefreshbetaone", "mcprefreshgammaone");
    let not_refreshed = mcp.call(
        "vein_search",
        json!({"query": "mcprefreshgammaone", "refresh": false}),
    );
    let not_refreshed = expect_ok(&not_refreshed);
    assert_eq!(
        not_refreshed["results"].as_array().unwrap().len(),
        0,
        "{not_refreshed}"
    );
    let refreshed_again = mcp.call(
        "vein_search",
        json!({"query": "mcprefreshgammaone", "refresh": true}),
    );
    let refreshed_again = expect_ok(&refreshed_again);
    assert_eq!(
        refreshed_again["results"].as_array().unwrap().len(),
        1,
        "{refreshed_again}"
    );
    assert_eq!(refreshed_again["results"][0]["id"], id);

    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(status.success(), "status={status:?} stderr={stderr}");
    assert!(extra_stdout.trim().is_empty());
    assert!(stderr.trim().is_empty());
}

#[test]
fn stdio_mcp_read_only_mode_and_malformed_input_are_handled_cleanly() {
    let env = CliEnv::new();
    // Also verify global flags are accepted after the `mcp` subcommand when disabled.
    let disabled = Command::new(exe())
        .arg("mcp")
        .arg("--vault")
        .arg(&env.vault)
        .arg("--cache-dir")
        .arg(&env.cache)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(!disabled.status.success());
    assert!(disabled.stdout.is_empty());

    env.enable_stdio_with_permissions(false, false, false);
    let mut mcp = McpProcess::spawn(&env);
    let init = mcp.request(
        "initialize",
        json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name":"ro","version":"1"}}),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    mcp.notify("notifications/initialized", json!({}));
    // Malformed JSON gets a JSON-RPC parse error and server continues.
    mcp.send_raw("{this is not json");
    let parse_error = mcp.recv();
    assert_eq!(parse_error["error"]["code"], -32700);
    assert!(parse_error["id"].is_null());

    let search = mcp.call("vein_search", json!({"query": "anything"}));
    expect_ok(&search);
    let create = mcp.call("vein_create", json!({"title": "Ro", "body": "body"}));
    expect_error(&create, "READ_ONLY");
    let lease = mcp.call(
        "vein_lease",
        json!({"action": "acquire", "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV"}),
    );
    expect_error(&lease, "READ_ONLY");
    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(status.success(), "status={status:?} stderr={stderr}");
    assert!(extra_stdout.trim().is_empty());
    assert!(stderr.trim().is_empty());
}

#[test]
fn two_cli_processes_conflict_on_the_same_expected_revision() {
    let env = CliEnv::new();
    let created = env.run_json(&["create", "Process Conflict", "--body", "base process body"]);
    let id = created["id"].as_str().unwrap().to_string();
    let revision = created["revision"].as_str().unwrap().to_string();
    let mut handles = Vec::new();
    for label in ["process-a", "process-b"] {
        let mut command = env.command();
        command
            .arg("update")
            .arg(&id)
            .arg("--expected-revision")
            .arg(&revision)
            .arg("--append")
            .arg(label)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        handles.push((
            label,
            command.spawn().expect("spawn concurrent vein update"),
        ));
    }
    let mut successes = Vec::new();
    let mut failures = Vec::new();
    for (label, child) in handles {
        let output = child.wait_with_output().unwrap();
        if output.status.success() {
            successes.push((label, output));
        } else {
            failures.push((label, output));
        }
    }
    assert_eq!(successes.len(), 1, "exactly one process must win");
    assert_eq!(
        failures.len(),
        1,
        "the other process must get REVISION_CONFLICT"
    );
    assert_eq!(failures[0].1.status.code(), Some(4));
    let stderr = String::from_utf8_lossy(&failures[0].1.stderr);
    assert!(stderr.contains("REVISION_CONFLICT"), "{stderr}");
    let winner_label = successes[0].0;
    let read = env.run_json(&["read", "--id", &id]);
    let body = read["body"].as_str().unwrap();
    assert_eq!(body, format!("base process body\n\n{winner_label}"));
    assert_ne!(read["revision"], revision);
    // The losing process left no partial write and the winner's revision is current.
    assert_eq!(
        read["revision"].as_str().unwrap(),
        serde_json::from_slice::<Value>(&successes[0].1.stdout).unwrap()["revision"]
            .as_str()
            .unwrap()
    );
}

#[test]
fn stdio_create_and_modify_without_delete_permission_deny_delete_tools() {
    let env = CliEnv::new();
    // Create + modify without delete: the endpoint can still write notes, but
    // delete tools name their own missing permission and the granted set.
    env.enable_stdio_with_permissions(true, true, false);
    let mut mcp = McpProcess::spawn(&env);
    mcp.initialize("cli-delete-default");

    // Permission is checked before the core: even an unknown id is READ_ONLY.
    let denied = mcp.call(
        "vein_delete_preview",
        json!({"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV"}),
    );
    expect_permission_error(
        &denied,
        "vein_delete_preview",
        "delete",
        &["create", "modify"],
    );

    // Creating and modifying still work in the same session.
    let created = mcp.call(
        "vein_create",
        json!({"title": "No delete yet", "body": "body"}),
    );
    let created = expect_ok(&created).clone();
    let id = created["id"].as_str().unwrap().to_string();
    let rev = created["revision"].as_str().unwrap().to_string();
    let updated = mcp.call(
        "vein_update",
        json!({
            "id": id,
            "expected_revision": rev,
            "append": "updated without delete"
        }),
    );
    let updated = expect_ok(&updated).clone();
    let rev = updated["revision"].as_str().unwrap().to_string();

    let denied_preview = mcp.call("vein_delete_preview", json!({"id": id}));
    expect_permission_error(
        &denied_preview,
        "vein_delete_preview",
        "delete",
        &["create", "modify"],
    );
    let denied_delete = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "never-runs",
            "preview_token": "dp1.9999999999.deadbeef"
        }),
    );
    expect_permission_error(
        &denied_delete,
        "vein_delete",
        "delete",
        &["create", "modify"],
    );
    let still_there = mcp.call("vein_read", json!({"id": id}));
    assert_eq!(
        expect_ok(&still_there)["revision"],
        rev,
        "denied delete must not reach the core"
    );

    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(
        status.success(),
        "vein mcp exit={status:?}; stderr={stderr}"
    );
    assert!(
        extra_stdout.trim().is_empty(),
        "extra stdout: {extra_stdout:?}"
    );
    assert!(stderr.trim().is_empty(), "unexpected stderr: {stderr}");
}

#[test]
fn stdio_permission_combinations_are_independent() {
    let env = CliEnv::new();
    let created = env.run_json(&["create", "Existing For Permissions", "--body", "base body"]);
    let id = created["id"].as_str().unwrap().to_string();
    let mut rev = created["revision"].as_str().unwrap().to_string();

    // Modify-only: update and verify succeed; create and delete are denied and
    // report only the granted modify permission.
    env.enable_stdio_with_permissions(false, true, false);
    let mut mcp = McpProcess::spawn(&env);
    mcp.initialize("cli-modify-only");
    let denied_create = mcp.call("vein_create", json!({"title": "Denied", "body": "denied"}));
    expect_permission_error(&denied_create, "vein_create", "create", &["modify"]);
    let updated = mcp.call(
        "vein_update",
        json!({
            "id": id,
            "expected_revision": rev,
            "append": "modify-only append"
        }),
    );
    let updated = expect_ok(&updated).clone();
    rev = updated["revision"].as_str().unwrap().to_string();
    let verified = mcp.call(
        "vein_verify",
        json!({
            "id": id,
            "expected_revision": rev,
            "verification_basis": "modify-only verify"
        }),
    );
    let verified = expect_ok(&verified).clone();
    rev = verified["revision"].as_str().unwrap().to_string();
    let denied_preview = mcp.call("vein_delete_preview", json!({"id": id}));
    expect_permission_error(
        &denied_preview,
        "vein_delete_preview",
        "delete",
        &["modify"],
    );
    let denied_delete = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "modify-only",
            "preview_token": "dp1.9999999999.deadbeef"
        }),
    );
    expect_permission_error(&denied_delete, "vein_delete", "delete", &["modify"]);
    let still_there = mcp.call("vein_read", json!({"id": id}));
    assert_eq!(
        expect_ok(&still_there)["revision"],
        rev,
        "denied create/delete must not reach the core"
    );
    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(
        status.success(),
        "modify-only session exit={status:?}; stderr={stderr}"
    );
    assert!(
        extra_stdout.trim().is_empty(),
        "extra stdout: {extra_stdout:?}"
    );
    assert!(stderr.trim().is_empty(), "unexpected stderr: {stderr}");

    // Delete-only: preview and delete succeed, while create and every
    // modify-gated tool are denied and report only the granted delete permission.
    env.enable_stdio_with_permissions(false, false, true);
    let mut mcp = McpProcess::spawn(&env);
    mcp.initialize("cli-delete-only");
    let denied_create = mcp.call("vein_create", json!({"title": "Denied", "body": "denied"}));
    expect_permission_error(&denied_create, "vein_create", "create", &["delete"]);
    let denied_update = mcp.call(
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "denied"}),
    );
    expect_permission_error(&denied_update, "vein_update", "modify", &["delete"]);
    let denied_verify = mcp.call(
        "vein_verify",
        json!({
            "id": id,
            "expected_revision": rev,
            "verification_basis": "denied"
        }),
    );
    expect_permission_error(&denied_verify, "vein_verify", "modify", &["delete"]);
    let denied_trust = mcp.call(
        "vein_trust",
        json!({
            "id": id,
            "expected_revision": rev,
            "trusted": true,
            "basis": "denied"
        }),
    );
    expect_permission_error(&denied_trust, "vein_trust", "modify", &["delete"]);
    let denied_move = mcp.call(
        "vein_move",
        json!({
            "id": id,
            "expected_revision": rev,
            "new_path": "notes/denied-move.md"
        }),
    );
    expect_permission_error(&denied_move, "vein_move", "modify", &["delete"]);
    let denied_lease = mcp.call("vein_lease", json!({"action": "acquire", "id": id}));
    expect_permission_error(&denied_lease, "vein_lease", "modify", &["delete"]);
    let preview = mcp.call("vein_delete_preview", json!({"id": id}));
    let preview = expect_ok(&preview).clone();
    assert_eq!(preview["target"]["revision"], rev);
    let token = preview["preview_token"].as_str().unwrap().to_string();
    let deleted = mcp.call(
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "delete-only-e2e",
            "preview_token": token
        }),
    );
    assert_eq!(expect_ok(&deleted)["deleted"], true);
    let gone = mcp.call("vein_read", json!({"id": id}));
    expect_error(&gone, "NOT_FOUND");
    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(
        status.success(),
        "delete-only session exit={status:?}; stderr={stderr}"
    );
    assert!(
        extra_stdout.trim().is_empty(),
        "extra stdout: {extra_stdout:?}"
    );
    assert!(stderr.trim().is_empty(), "unexpected stderr: {stderr}");

    // Revoking create keeps modify and delete usable on the next endpoint.
    env.enable_stdio_with_permissions(true, true, true);
    let mut mcp = McpProcess::spawn(&env);
    mcp.initialize("cli-before-revoke-create");
    let existing = mcp.call(
        "vein_create",
        json!({"title": "Created Before Revoke", "body": "existing"}),
    );
    let existing = expect_ok(&existing).clone();
    let existing_id = existing["id"].as_str().unwrap().to_string();
    let existing_rev = existing["revision"].as_str().unwrap().to_string();
    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(
        status.success(),
        "full-permission session exit={status:?}; stderr={stderr}"
    );
    assert!(
        extra_stdout.trim().is_empty(),
        "extra stdout: {extra_stdout:?}"
    );
    assert!(stderr.trim().is_empty(), "unexpected stderr: {stderr}");

    let revoked = env.run_json(&[
        "config",
        "set-stdio",
        "--enabled",
        "true",
        "--allow-create",
        "false",
    ]);
    assert_stdio_mirror(&revoked, &["modify", "delete"]);
    let mut mcp = McpProcess::spawn(&env);
    mcp.initialize("cli-after-revoke-create");
    let denied_create = mcp.call("vein_create", json!({"title": "Denied", "body": "denied"}));
    expect_permission_error(
        &denied_create,
        "vein_create",
        "create",
        &["modify", "delete"],
    );
    let updated = mcp.call(
        "vein_update",
        json!({
            "id": existing_id,
            "expected_revision": existing_rev,
            "append": "modify survives create revoke"
        }),
    );
    let updated = expect_ok(&updated).clone();
    let updated_rev = updated["revision"].as_str().unwrap().to_string();
    let preview = mcp.call("vein_delete_preview", json!({"id": existing_id}));
    let preview = expect_ok(&preview).clone();
    assert_eq!(preview["target"]["revision"], updated_rev);
    let token = preview["preview_token"].as_str().unwrap().to_string();
    let deleted = mcp.call(
        "vein_delete",
        json!({
            "id": existing_id,
            "expected_revision": updated_rev,
            "idempotency_key": "revoked-create",
            "preview_token": token
        }),
    );
    assert_eq!(expect_ok(&deleted)["deleted"], true);
    let (status, extra_stdout, stderr) = mcp.finish();
    assert!(
        status.success(),
        "revoked-create session exit={status:?}; stderr={stderr}"
    );
    assert!(
        extra_stdout.trim().is_empty(),
        "extra stdout: {extra_stdout:?}"
    );
    assert!(stderr.trim().is_empty(), "unexpected stderr: {stderr}");
}
