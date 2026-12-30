use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

fn exe() -> &'static str {
    env!("CARGO_BIN_EXE_vein")
}

fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return format!("\\\\{rest}");
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    raw
}

fn canonical_display(path: &Path) -> String {
    display_path(&fs::canonicalize(path).unwrap())
}

fn absolute_display(path: &Path) -> String {
    display_path(&std::path::absolute(path).unwrap())
}

fn same_path(reported: &str, expected: &Path) -> bool {
    let Ok(reported) = std::path::absolute(Path::new(reported)) else {
        return false;
    };
    reported == std::path::absolute(expected).unwrap()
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
        let vault = temp.path().join("知识 库");
        let cache = temp.path().join("缓存 目录");
        let config = temp.path().join("配置 目录");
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
            "init failed: stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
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
            .arg(&self.config)
            .env_remove("VEIN_VAULT")
            .env_remove("VEIN_CACHE_DIR")
            .env_remove("VEIN_CONFIG_DIR");
        command
    }

    fn run(&self, args: &[&str]) -> std::process::Output {
        self.command()
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap()
    }

    fn run_ok(&self, args: &[&str]) -> std::process::Output {
        let output = self.run(args);
        assert!(
            output.status.success(),
            "vein {:?} failed ({:?}): stdout={} stderr={}",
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

    fn config_get(&self) -> Value {
        self.run_json(&["config", "get"])
    }

    fn expected_args(&self) -> Value {
        json!([
            "mcp",
            "--vault",
            canonical_display(&self.vault),
            "--cache-dir",
            absolute_display(&self.cache),
            "--config-dir",
            absolute_display(&self.config),
        ])
    }
}

fn assert_exit_code(output: &std::process::Output, code: i32) {
    assert_eq!(
        output.status.code(),
        Some(code),
        "stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn temp_str(path: &Path) -> &str {
    path.to_str().unwrap()
}

#[test]
fn setup_print_emits_generic_json_writes_nothing_and_works_non_interactively() {
    let env = Env::new();
    let vault_config_path = env.vault.join(".vein").join("config.toml");
    let vault_config_before = fs::read(&vault_config_path).unwrap();
    let target = env
        ._temp
        .path()
        .join("未创建 目录")
        .join("claude config.json");

    let output = env.run(&["setup", "--print", "--config", temp_str(&target)]);
    assert!(
        output.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
    let printed: Value = serde_json::from_slice(&output.stdout).unwrap();
    let entry = &printed["mcpServers"]["vein"];
    assert_eq!(entry["command"], canonical_display(Path::new(exe())));
    assert_eq!(entry["args"], env.expected_args());
    assert!(entry.get("type").is_none());
    let entry_keys: Vec<&str> = entry
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(entry_keys, vec!["args", "command"]);

    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("no files were written"), "{stderr}");
    assert!(stderr.contains("currently disabled"), "{stderr}");
    assert!(
        stderr.contains("delete and encrypt are not granted"),
        "{stderr}"
    );
    assert!(stderr.contains("--print never changes"), "{stderr}");

    assert!(!target.exists());
    assert!(!target.parent().unwrap().exists());
    assert_eq!(fs::read(&vault_config_path).unwrap(), vault_config_before);
    let config = env.config_get();
    assert_eq!(config["mcp"]["stdio"]["enabled"], false);
    assert_eq!(
        config["mcp"]["stdio"]["permissions"],
        json!(["create", "modify"])
    );

    // Without explicit cache/config dirs, setup must not bake in optional flags.
    let output = Command::new(exe())
        .arg("--vault")
        .arg(&env.vault)
        .args(["setup", "--print"])
        .env_remove("VEIN_VAULT")
        .env_remove("VEIN_CACHE_DIR")
        .env_remove("VEIN_CONFIG_DIR")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
    let printed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        printed["mcpServers"]["vein"]["args"],
        json!(["mcp", "--vault", canonical_display(&env.vault)])
    );

    // Claude Code and VS Code previews use their own documented entry shapes.
    let output = env.run_ok(&["setup", "--client", "claude-code", "--print"]);
    let printed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(printed["mcpServers"]["vein"]["type"], "stdio");
    assert_eq!(
        printed["mcpServers"]["vein"]["command"],
        canonical_display(Path::new(exe()))
    );

    let output = env.run_ok(&["setup", "--client", "vscode", "--print"]);
    let printed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(printed["servers"]["vein"]["type"], "stdio");
    assert!(printed.get("mcpServers").is_none());

    // The `claude` alias resolves to the Claude Desktop client.
    let output = env.run_ok(&["setup", "--client", "claude", "--print"]);
    let printed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(printed["mcpServers"]["vein"].get("type").is_none());
}

#[test]
fn setup_merges_preserves_unknown_and_is_idempotent_with_private_backup() {
    let env = Env::new();
    let config_path = env._temp.path().join("客户端 配置").join("mcp 配置.json");
    fs::create_dir_all(config_path.parent().unwrap()).unwrap();
    let original_text = "{\n  \"theme\": \"dark\",\n  \"unknown\": {\"nested\": [1, 2, 3]},\n  \"mcpServers\": {\n    \"other\": {\"command\": \"other-bin\", \"args\": [\"--flag\"], \"env\": {\"API_KEY\": \"OTHER-SECRET-DO-NOT-LEAK\"}},\n    \"vein\": {\"command\": \"old-vein\", \"args\": [\"mcp\"]}\n  }\n}\n";
    let original_bytes = original_text.as_bytes().to_vec();
    fs::write(&config_path, &original_bytes).unwrap();
    let vault_config_path = env.vault.join(".vein").join("config.toml");

    let args = [
        "setup",
        "--client",
        "claude-desktop",
        "--config",
        temp_str(&config_path),
    ];
    let output = env.run_ok(&args);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    let stdout_text = String::from_utf8_lossy(&output.stdout);
    let stderr_text = String::from_utf8_lossy(&output.stderr);
    assert!(!stdout_text.contains("OTHER-SECRET-DO-NOT-LEAK"));
    assert!(!stderr_text.contains("OTHER-SECRET-DO-NOT-LEAK"));
    assert_eq!(summary["client"], "claude-desktop");
    assert_eq!(summary["action"], "updated");
    assert!(same_path(
        summary["config_path"].as_str().unwrap(),
        &config_path
    ));
    let backup_path = PathBuf::from(summary["backup_path"].as_str().unwrap());
    assert_eq!(
        backup_path,
        PathBuf::from(format!("{}.bak", config_path.display()))
    );
    assert!(summary["stdio"]["enabled"].as_bool().unwrap());
    assert_eq!(summary["stdio"]["enabled_before"], false);
    assert_eq!(summary["stdio"]["changed"], true);
    assert_eq!(summary["stdio"]["permissions"], json!(["create", "modify"]));
    assert_eq!(summary["stdio"]["permissions_source"], "preserved");
    assert_eq!(summary["command"], canonical_display(Path::new(exe())));
    assert_eq!(summary["args"], env.expected_args());
    assert!(summary["next_steps"].as_array().unwrap().len() >= 3);

    let merged: Value = serde_json::from_slice(&fs::read(&config_path).unwrap()).unwrap();
    assert_eq!(merged["theme"], "dark");
    assert_eq!(merged["unknown"]["nested"], json!([1, 2, 3]));
    assert_eq!(merged["mcpServers"]["other"]["command"], "other-bin");
    assert_eq!(
        merged["mcpServers"]["other"]["env"]["API_KEY"],
        "OTHER-SECRET-DO-NOT-LEAK"
    );
    assert_eq!(
        merged["mcpServers"]["vein"]["command"],
        canonical_display(Path::new(exe()))
    );
    assert_eq!(merged["mcpServers"]["vein"]["args"], env.expected_args());
    assert_eq!(fs::read(&backup_path).unwrap(), original_bytes);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(
            fs::metadata(&backup_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    let config = env.config_get();
    assert_eq!(config["mcp"]["stdio"]["enabled"], true);
    assert_eq!(
        config["mcp"]["stdio"]["permissions"],
        json!(["create", "modify"])
    );
    assert_eq!(config["mcp"]["stdio"]["mode"], "read-write");
    assert_eq!(config["mcp"]["stdio"]["allow_delete"], false);

    // Re-running is byte-idempotent and does not rewrite the backup or config.
    let config_bytes = fs::read(&config_path).unwrap();
    let vault_config_bytes = fs::read(&vault_config_path).unwrap();
    let output = env.run_ok(&args);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["action"], "unchanged");
    assert!(summary["backup_path"].is_null());
    assert_eq!(summary["stdio"]["enabled"], true);
    assert_eq!(summary["stdio"]["changed"], false);
    assert_eq!(fs::read(&config_path).unwrap(), config_bytes);
    assert_eq!(fs::read(&vault_config_path).unwrap(), vault_config_bytes);

    // Explicit permissions replace stdio permissions while the config stays put.
    let read_only = [
        "setup",
        "--permissions",
        "read-only",
        "--config",
        temp_str(&config_path),
    ];
    let output = env.run_ok(&read_only);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["action"], "unchanged");
    assert_eq!(summary["stdio"]["permissions"], json!([]));
    assert_eq!(summary["stdio"]["permissions_source"], "option");
    assert_eq!(summary["stdio"]["changed"], true);
    assert_eq!(fs::read(&config_path).unwrap(), config_bytes);
    let config = env.config_get();
    assert_eq!(config["mcp"]["stdio"]["enabled"], true);
    assert_eq!(config["mcp"]["stdio"]["permissions"], json!([]));
    assert_eq!(config["mcp"]["stdio"]["mode"], "read-only");
    assert_eq!(config["mcp"]["stdio"]["allow_delete"], false);

    // Without --permissions, existing (read-only) stdio permissions are preserved.
    let output = env.run_ok(&["setup", "--config", temp_str(&config_path)]);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["stdio"]["permissions"], json!([]));
    assert_eq!(summary["stdio"]["permissions_source"], "preserved");
    assert_eq!(summary["stdio"]["changed"], false);

    // Explicit create,modify never includes delete or encrypt.
    let output = env.run_ok(&[
        "setup",
        "--permissions",
        "create,modify",
        "--config",
        temp_str(&config_path),
    ]);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["stdio"]["permissions"], json!(["create", "modify"]));
    assert_eq!(summary["stdio"]["permissions_source"], "option");
    let config = env.config_get();
    assert_eq!(
        config["mcp"]["stdio"]["permissions"],
        json!(["create", "modify"])
    );
    assert_eq!(config["mcp"]["stdio"]["mode"], "read-write");
    assert_eq!(config["mcp"]["stdio"]["allow_delete"], false);
}

#[test]
fn setup_vscode_and_claude_code_write_their_documented_shapes() {
    let env = Env::new();
    let vscode_path = env._temp.path().join("vscode-user").join("mcp.json");
    fs::create_dir_all(vscode_path.parent().unwrap()).unwrap();
    fs::write(
        &vscode_path,
        "{\"inputs\":[{\"id\":\"token\",\"type\":\"promptString\"}],\"servers\":{\"other\":{\"type\":\"stdio\",\"command\":\"other\"}},\"tasks\":{\"build\":true}}",
    )
    .unwrap();
    let output = env.run_ok(&[
        "setup",
        "--client",
        "vscode",
        "--config",
        temp_str(&vscode_path),
    ]);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["client"], "vscode");
    assert_eq!(summary["action"], "updated");
    let config: Value = serde_json::from_slice(&fs::read(&vscode_path).unwrap()).unwrap();
    assert_eq!(config["inputs"][0]["id"], "token");
    assert_eq!(config["tasks"]["build"], true);
    assert_eq!(config["servers"]["other"]["command"], "other");
    assert_eq!(config["servers"]["vein"]["type"], "stdio");
    assert_eq!(
        config["servers"]["vein"]["command"],
        canonical_display(Path::new(exe()))
    );
    assert_eq!(config["servers"]["vein"]["args"], env.expected_args());
    assert!(config.get("mcpServers").is_none());
    let output = env.run_ok(&[
        "setup",
        "--client",
        "vscode",
        "--config",
        temp_str(&vscode_path),
    ]);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["action"], "unchanged");

    let claude_code_path = env._temp.path().join("home").join(".claude.json");
    fs::create_dir_all(claude_code_path.parent().unwrap()).unwrap();
    fs::write(
        &claude_code_path,
        "{\"numStartups\":7,\"projects\":{\"/x\":{\"mcpServers\":{\"keep\":{}}}}}",
    )
    .unwrap();
    let output = env.run_ok(&[
        "setup",
        "--client",
        "claude-code",
        "--config",
        temp_str(&claude_code_path),
    ]);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["client"], "claude-code");
    let config: Value = serde_json::from_slice(&fs::read(&claude_code_path).unwrap()).unwrap();
    assert_eq!(config["numStartups"], 7);
    assert_eq!(config["projects"]["/x"]["mcpServers"]["keep"], json!({}));
    assert_eq!(config["mcpServers"]["vein"]["type"], "stdio");
    assert_eq!(
        config["mcpServers"]["vein"]["command"],
        canonical_display(Path::new(exe()))
    );
    assert_eq!(config["mcpServers"]["vein"]["args"], env.expected_args());
}

#[test]
fn setup_generated_config_launches_stdio_mcp_with_explicit_permissions() {
    let env = Env::new();
    let config_path = env._temp.path().join("mcp 配置 目录").join("mcp.json");
    let output = env.run_ok(&[
        "setup",
        "--permissions",
        "read-only",
        "--config",
        temp_str(&config_path),
    ]);
    let summary: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(summary["stdio"]["permissions"], json!([]));
    assert_eq!(summary["stdio"]["permissions_source"], "option");

    let config: Value = serde_json::from_slice(&fs::read(&config_path).unwrap()).unwrap();
    let entry = &config["mcpServers"]["vein"];
    let command = entry["command"].as_str().unwrap();
    let args: Vec<String> = entry["args"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().to_string())
        .collect();
    let mut child = Command::new(command)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let initialize = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "cli-setup-test", "version": "0.1"}
        }
    });
    writeln!(stdin, "{initialize}").unwrap();
    stdin.flush().unwrap();
    let mut line = String::new();
    stdout.read_line(&mut line).unwrap();
    let response: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(response["result"]["protocolVersion"], "2025-11-25");
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}})
    )
    .unwrap();
    let call = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {"name": "vein_create", "arguments": {"title": "Denied", "body": "denied body"}}
    });
    writeln!(stdin, "{call}").unwrap();
    stdin.flush().unwrap();
    let mut line = String::new();
    stdout.read_line(&mut line).unwrap();
    let response: Value = serde_json::from_str(&line).unwrap();
    let result = &response["result"];
    assert_eq!(result["isError"], true, "{result}");
    let error = &result["structuredContent"]["error"];
    assert_eq!(error["code"], "READ_ONLY", "{error}");
    assert_eq!(error["details"]["reason"], "permission_disabled");
    assert_eq!(error["details"]["required_permission"], "create");
    assert_eq!(error["details"]["permissions"], json!([]));
    drop(stdin);
    let status = child.wait().unwrap();
    assert!(status.success(), "vein mcp exited with {status}");
    let listed = env.run_json(&["list", "--json"]);
    assert_eq!(listed["total"], 0);
}

#[test]
fn setup_refuses_corrupt_or_mismatched_config_and_leaves_vault_unchanged() {
    let env = Env::new();
    let vault_config_path = env.vault.join(".vein").join("config.toml");
    let vault_config_before = fs::read(&vault_config_path).unwrap();
    let config_dir = env._temp.path().join("corrupt configs");
    fs::create_dir_all(&config_dir).unwrap();
    let path = config_dir.join("mcp.json");
    for text in [
        "{\"mcpServers\": {\"other\": {\"env\": {\"TOKEN\": \"SECRET-CORRUPT-VALUE\"}}},",
        "[]",
        "{\"mcpServers\": []}",
        "{\"mcpServers\": {\"other\": {}}, \"keep\": 1} trailing",
    ] {
        fs::write(&path, text).unwrap();
        let output = env.run(&["setup", "--config", temp_str(&path)]);
        assert_exit_code(&output, 2);
        assert!(output.stdout.is_empty());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains("refusing to overwrite"), "{stderr}");
        assert!(!stderr.contains("SECRET-CORRUPT-VALUE"), "{stderr}");
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
        assert!(!PathBuf::from(format!("{}.bak", path.display())).exists());
        assert_eq!(fs::read(&vault_config_path).unwrap(), vault_config_before);
        assert_eq!(fs::read_dir(&config_dir).unwrap().count(), 1);
    }
    let config = env.config_get();
    assert_eq!(config["mcp"]["stdio"]["enabled"], false);
    assert_eq!(
        config["mcp"]["stdio"]["permissions"],
        json!(["create", "modify"])
    );

    // Invalid --permissions is rejected before any file or vault config changes.
    fs::write(&path, "{\"mcpServers\":{}}").unwrap();
    let before_invalid = fs::read(&path).unwrap();
    let output = env.run(&[
        "setup",
        "--permissions",
        "root",
        "--config",
        temp_str(&path),
    ]);
    assert_exit_code(&output, 2);
    assert!(String::from_utf8_lossy(&output.stderr).contains("invalid --permissions"));
    assert_eq!(fs::read(&path).unwrap(), before_invalid);
    assert_eq!(fs::read(&vault_config_path).unwrap(), vault_config_before);
}

#[test]
fn setup_codex_write_is_refused_but_print_emits_a_toml_snippet() {
    let env = Env::new();
    let vault_config_path = env.vault.join(".vein").join("config.toml");
    let vault_config_before = fs::read(&vault_config_path).unwrap();
    let codex_path = env._temp.path().join("codex config").join("config.toml");

    let output = env.run(&[
        "setup",
        "--client",
        "codex",
        "--config",
        temp_str(&codex_path),
    ]);
    assert_exit_code(&output, 2);
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("config.toml"), "{stderr}");
    assert!(stderr.contains("--print"), "{stderr}");
    assert!(!codex_path.exists());
    assert!(!codex_path.parent().unwrap().exists());
    assert_eq!(fs::read(&vault_config_path).unwrap(), vault_config_before);

    let output = env.run_ok(&[
        "setup",
        "--client",
        "codex",
        "--print",
        "--config",
        temp_str(&codex_path),
    ]);
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(
        stdout.starts_with("# Vein local stdio MCP server"),
        "{stdout}"
    );
    assert!(stdout.contains("[mcp_servers.vein]"), "{stdout}");
    assert!(stdout.contains("mcp_servers.vein"), "{stdout}");
    assert!(stdout.contains("\"mcp\""), "{stdout}");
    assert!(stdout.contains("\"--vault\""), "{stdout}");
    assert!(!stdout.contains("mcpServers"), "{stdout}");
    if cfg!(windows) {
        assert!(
            stdout.contains("\\\\"),
            "Windows paths must be escaped inside TOML basic strings: {stdout}"
        );
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("Manual merge required"), "{stderr}");
    assert!(!codex_path.exists());
    assert!(!codex_path.parent().unwrap().exists());
    assert_eq!(fs::read(&vault_config_path).unwrap(), vault_config_before);
}

#[test]
fn cli_version_matches_package_or_injected_release_version() {
    let output = Command::new(exe()).arg("--version").output().unwrap();
    assert!(output.status.success());
    let expected = option_env!("VEIN_CLI_RELEASE_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"));
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        format!("vein {expected}"),
        "stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn help_lists_setup_list_folders_and_backup_commands() {
    let output = Command::new(exe()).arg("--help").output().unwrap();
    assert!(output.status.success());
    let help = String::from_utf8_lossy(&output.stdout);
    for needle in ["setup", "list", "folders", "secret"] {
        assert!(help.contains(needle), "missing {needle} in help: {help}");
    }
    let output = Command::new(exe())
        .args(["secret", "--help"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let help = String::from_utf8_lossy(&output.stdout);
    assert!(help.contains("export"));
    assert!(help.contains("import"));
    assert!(!help.contains("--passphrase"));
}
