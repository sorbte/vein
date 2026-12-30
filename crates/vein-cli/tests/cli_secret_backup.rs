use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::Value;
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
            .stdin(Stdio::null())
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
            .arg(&self.config)
            .env_remove("VEIN_VAULT")
            .env_remove("VEIN_CACHE_DIR")
            .env_remove("VEIN_CONFIG_DIR")
            .env_remove("VEIN_PASSPHRASE");
        command
    }

    fn run(&self, args: &[&str]) -> std::process::Output {
        self.command()
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap()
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

    fn run_stdin_json(&self, args: &[&str], stdin_text: &str) -> Value {
        let output = self.run_with_stdin(args, stdin_text);
        assert!(
            output.status.success(),
            "vein {:?} failed ({:?}): stdout={} stderr={}",
            args,
            output.status.code(),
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

fn assert_exit_code(output: &std::process::Output, code: i32) {
    assert_eq!(
        output.status.code(),
        Some(code),
        "stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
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
    files
}

fn keystore_file(config_dir: &Path) -> PathBuf {
    let found: Vec<PathBuf> = walk(config_dir)
        .into_iter()
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(found.len(), 1, "expected one keystore JSON: {found:?}");
    found.into_iter().next().unwrap()
}

fn temp_str(path: &Path) -> &str {
    path.to_str().unwrap()
}

#[test]
fn secret_export_and_import_round_trip_without_leaking_credentials() {
    let env = Env::new();
    let note = env.run_json(&["create", "Backup note", "--body", "public searchable body"]);
    let note_id = note["id"].as_str().unwrap().to_string();
    let plaintext = "BACKUP-CLI-PLAINTEXT-7391";
    let init = env.run_json(&["secret", "init"]);
    let original_fingerprint = init["fingerprint"].as_str().unwrap().to_string();
    assert!(original_fingerprint.starts_with("MK-"));
    let added = env.run_stdin_json(
        &[
            "secret",
            "add",
            &note_id,
            "--display",
            "备份令牌",
            "--kind",
            "token",
        ],
        &format!("{plaintext}\n"),
    );
    let secret_id = added["secret_id"].as_str().unwrap().to_string();
    let note_before = env.run_json(&["read", "--id", &note_id]);
    let raw_before = note_before["raw"].as_str().unwrap().to_string();
    assert!(!raw_before.contains(plaintext));
    let keystore = keystore_file(&env.config);
    let keystore_before = fs::read(&keystore).unwrap();

    let passphrase = "correct horse 电池 staple";
    let backup_dir = env._temp.path().join("备份 目录");
    let backup_path = backup_dir.join("恢复 备份.veinkey");
    let exported = env.run_stdin_json(
        &["secret", "export", temp_str(&backup_path)],
        &format!("{passphrase}\n"),
    );
    assert_eq!(exported["exported"], true);
    assert_eq!(exported["path"], temp_str(&backup_path));
    assert!(exported["bytes"].as_u64().unwrap() > 100);
    assert_eq!(exported["keystore"]["initialized"], true);
    assert_eq!(exported["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(exported["keystore"]["secrets_count"], 1);
    let export_text = exported.to_string();
    assert!(!export_text.contains(passphrase));
    assert!(!export_text.contains(plaintext));
    assert!(!export_text.contains("vein-secret-backup"));
    assert!(!export_text.contains("ciphertext"));
    assert_eq!(fs::read(&keystore).unwrap(), keystore_before);

    let backup_bytes = fs::read(&backup_path).unwrap();
    let backup_text = String::from_utf8(backup_bytes.clone()).unwrap();
    let envelope: Value = serde_json::from_str(&backup_text).unwrap();
    assert_eq!(envelope["format"], "vein-secret-backup");
    assert!(!backup_text.contains(passphrase));
    assert!(!backup_text.contains(plaintext));
    assert!(!backup_text.contains("备份令牌"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(
            fs::metadata(&backup_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    // Existing backups are not overwritten without --force.
    let output = env.run_with_stdin(
        &["secret", "export", temp_str(&backup_path)],
        &format!("{passphrase}\n"),
    );
    assert_exit_code(&output, 7);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("TARGET_EXISTS"), "{stderr}");
    assert!(stderr.contains("--force"), "{stderr}");
    assert!(!stderr.contains(passphrase));
    assert!(!stderr.contains(plaintext));
    assert_eq!(fs::read(&backup_path).unwrap(), backup_bytes);

    // --force overwrites; a 12-Unicode-character passphrase is accepted.
    let force_path = backup_dir.join("覆盖 备份.veinkey");
    let first_force = env.run_stdin_json(
        &["secret", "export", temp_str(&force_path)],
        "password-123456\n",
    );
    assert_eq!(first_force["exported"], true);
    let first_force_bytes = fs::read(&force_path).unwrap();
    let unicode_passphrase = "一二三四五六七八九十十一";
    assert_eq!(unicode_passphrase.chars().count(), 12);
    let overwritten = env.run_stdin_json(
        &["secret", "export", temp_str(&force_path), "--force"],
        &format!("{unicode_passphrase}\n"),
    );
    assert_eq!(overwritten["exported"], true);
    let second_force_bytes = fs::read(&force_path).unwrap();
    assert_ne!(first_force_bytes, second_force_bytes);
    assert!(!String::from_utf8_lossy(&second_force_bytes).contains(unicode_passphrase));

    // A short passphrase is rejected by the existing 12-Unicode-character
    // rule and must not create or truncate the target.
    let short_path = backup_dir.join("短口令.veinkey");
    let short_passphrase = "short-pass";
    let output = env.run_with_stdin(
        &["secret", "export", temp_str(&short_path)],
        &format!("{short_passphrase}\n"),
    );
    assert_exit_code(&output, 2);
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("at least 12 Unicode characters"),
        "{stderr}"
    );
    assert!(!stderr.contains(short_passphrase));
    assert!(!short_path.exists());

    // A missing stdin passphrase or an environment-value guess is never enough.
    let no_stdin_path = backup_dir.join("无口令.veinkey");
    let output = env.run(&["secret", "export", temp_str(&no_stdin_path)]);
    assert_exit_code(&output, 2);
    assert!(!no_stdin_path.exists());
    let output = env
        .command()
        .args(["secret", "export", temp_str(&no_stdin_path)])
        .env("VEIN_PASSPHRASE", passphrase)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_exit_code(&output, 2);
    assert!(!no_stdin_path.exists());
    assert!(!String::from_utf8_lossy(&output.stderr).contains(passphrase));

    // Passphrase flags do not exist at all.
    for args in [
        vec![
            "secret",
            "export",
            temp_str(&no_stdin_path),
            "--passphrase",
            passphrase,
        ],
        vec![
            "secret",
            "import",
            temp_str(&backup_path),
            "--passphrase",
            passphrase,
        ],
    ] {
        let output = env.run(&args);
        assert_exit_code(&output, 2);
        assert!(output.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&output.stderr).contains(passphrase));
    }
    assert!(!no_stdin_path.exists());

    // Exporting over a directory is rejected.
    let output = env.run_with_stdin(
        &["secret", "export", temp_str(&backup_dir), "--force"],
        &format!("{passphrase}\n"),
    );
    assert_exit_code(&output, 2);
    assert!(!String::from_utf8_lossy(&output.stderr).contains(passphrase));

    // A wrong passphrase rejects the import before replacing the keystore.
    let wrong_passphrase = "wrong-passphrase-but-long";
    let output = env.run_with_stdin(
        &["secret", "import", temp_str(&backup_path)],
        &format!("{wrong_passphrase}\n"),
    );
    assert_exit_code(&output, 2);
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("INVALID_INPUT"), "{stderr}");
    assert!(
        stderr.contains("wrong passphrase or corrupted backup"),
        "{stderr}"
    );
    assert!(!stderr.contains(passphrase));
    assert!(!stderr.contains(wrong_passphrase));
    assert!(!stderr.contains(plaintext));
    assert_eq!(fs::read(&keystore).unwrap(), keystore_before);
    let still = env.run_json(&["secret", "list"]);
    assert_eq!(still["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(still["secrets"].as_array().unwrap().len(), 1);
    assert_eq!(still["secrets"][0]["id"], secret_id);

    // Short passphrases and corrupt backup files also leave the keystore alone.
    let short_import = env.run_with_stdin(&["secret", "import", temp_str(&backup_path)], "short\n");
    assert_exit_code(&short_import, 2);
    assert!(
        String::from_utf8_lossy(&short_import.stderr).contains("at least 12 Unicode characters")
    );
    assert_eq!(fs::read(&keystore).unwrap(), keystore_before);
    let corrupt_path = backup_dir.join("损坏 备份.veinkey");
    fs::write(&corrupt_path, "not a valid recovery backup").unwrap();
    let corrupt_import = env.run_with_stdin(
        &["secret", "import", temp_str(&corrupt_path)],
        &format!("{passphrase}\n"),
    );
    assert_exit_code(&corrupt_import, 2);
    let stderr = String::from_utf8_lossy(&corrupt_import.stderr);
    assert!(
        stderr.contains("not a valid JSON backup envelope"),
        "{stderr}"
    );
    assert!(!stderr.contains(passphrase));
    assert_eq!(fs::read(&keystore).unwrap(), keystore_before);

    // Rotation changes the local master key; importing the original backup
    // restores the original keystore without touching notes.
    let rotated = env.run_json(&["secret", "rotate"]);
    let rotated_fingerprint = rotated["fingerprint"].as_str().unwrap().to_string();
    assert_ne!(rotated_fingerprint, original_fingerprint);
    let imported = env.run_stdin_json(
        &["secret", "import", temp_str(&backup_path)],
        &format!("{passphrase}\n"),
    );
    assert_eq!(imported["imported"], true);
    assert_eq!(imported["replaced"], true);
    assert_eq!(imported["notes_changed"], false);
    assert_eq!(imported["path"], temp_str(&backup_path));
    assert_eq!(imported["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(imported["keystore"]["secrets_count"], 1);
    let import_text = imported.to_string();
    assert!(!import_text.contains(passphrase));
    assert!(!import_text.contains(plaintext));
    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(listed["secrets"].as_array().unwrap().len(), 1);
    assert_eq!(listed["secrets"][0]["id"], secret_id);
    assert_eq!(
        env.run_json(&["read", "--id", &note_id])["raw"],
        raw_before.as_str()
    );

    // Import works even when the live keystore file is corrupted.
    fs::write(&keystore, "corrupted keystore content").unwrap();
    let broken = env.run(&["secret", "list"]);
    assert!(!broken.status.success());
    let restored = env.run_stdin_json(
        &["secret", "import", temp_str(&backup_path)],
        &format!("{passphrase}\n"),
    );
    assert_eq!(restored["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(restored["keystore"]["secrets_count"], 1);
    let listed = env.run_json(&["secret", "list"]);
    assert_eq!(listed["secrets"][0]["id"], secret_id);
    assert_eq!(
        env.run_json(&["read", "--id", &note_id])["raw"],
        raw_before.as_str()
    );
}

#[test]
fn secret_import_restores_into_a_fresh_config_directory() {
    let env = Env::new();
    let note = env.run_json(&["create", "Portable note", "--body", "portable body"]);
    let note_id = note["id"].as_str().unwrap().to_string();
    let plaintext = "PORTABLE-CLI-PLAINTEXT-5521";
    let init = env.run_json(&["secret", "init"]);
    let original_fingerprint = init["fingerprint"].as_str().unwrap().to_string();
    let added = env.run_stdin_json(
        &["secret", "add", &note_id, "--display", "便携令牌"],
        &format!("{plaintext}\n"),
    );
    let secret_id = added["secret_id"].as_str().unwrap().to_string();
    let passphrase = "correct horse 电池 staple";
    let backup_path = env._temp.path().join("portable.veinkey");
    env.run_stdin_json(
        &["secret", "export", temp_str(&backup_path)],
        &format!("{passphrase}\n"),
    );

    let fresh_config = env._temp.path().join("新机器 配置");
    let mut child = Command::new(exe())
        .arg("--vault")
        .arg(&env.vault)
        .arg("--cache-dir")
        .arg(&env.cache)
        .arg("--config-dir")
        .arg(&fresh_config)
        .env_remove("VEIN_VAULT")
        .env_remove("VEIN_CONFIG_DIR")
        .env_remove("VEIN_PASSPHRASE")
        .args(["secret", "import", temp_str(&backup_path)])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(format!("{passphrase}\n").as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "import into fresh config failed: stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let imported: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(imported["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(imported["keystore"]["secrets_count"], 1);
    assert!(!imported.to_string().contains(passphrase));
    assert!(!imported.to_string().contains(plaintext));

    let listed = Command::new(exe())
        .arg("--vault")
        .arg(&env.vault)
        .arg("--cache-dir")
        .arg(&env.cache)
        .arg("--config-dir")
        .arg(&fresh_config)
        .args(["secret", "list"])
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(listed.status.success());
    let listed: Value = serde_json::from_slice(&listed.stdout).unwrap();
    assert_eq!(listed["keystore"]["fingerprint"], original_fingerprint);
    assert_eq!(listed["secrets"][0]["id"], secret_id);
    assert_eq!(listed["secrets"][0]["label"], "便携令牌");
}
