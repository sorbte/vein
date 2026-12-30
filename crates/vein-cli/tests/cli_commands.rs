use std::fs;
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

fn ids(report: &Value) -> Vec<String> {
    report["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn list_filters_archived_scope_limits_and_output_formats() {
    let env = Env::new();
    let alpha = env.run_json(&[
        "create",
        "Alpha Guide",
        "--body",
        "alpha body",
        "--kind",
        "project",
        "--folder",
        "项目",
        "--tags",
        "rust,cli",
    ]);
    let alpha_id = alpha["id"].as_str().unwrap().to_string();
    let beta = env.run_json(&[
        "create",
        "Beta Notes",
        "--body",
        "beta body",
        "--kind",
        "knowledge",
        "--tags",
        "docs",
    ]);
    let beta_id = beta["id"].as_str().unwrap().to_string();
    assert_eq!(beta["folder"], "草稿");
    let gamma = env.run_json(&[
        "create",
        "Gamma Log",
        "--body",
        "gamma body",
        "--kind",
        "log",
        "--folder",
        "工作方式",
        "--tags",
        "rust",
        "--origin",
        "ai",
    ]);
    let gamma_id = gamma["id"].as_str().unwrap().to_string();
    let archived = env.run_json(&["create", "Archived Old", "--body", "archived body"]);
    let archived_id = archived["id"].as_str().unwrap().to_string();
    env.run_json(&[
        "update",
        &archived_id,
        "--expected-revision",
        archived["revision"].as_str().unwrap(),
        "--status",
        "archived",
    ]);
    let deprecated = env.run_json(&["create", "Deprecated Old", "--body", "deprecated body"]);
    let deprecated_id = deprecated["id"].as_str().unwrap().to_string();
    env.run_json(&[
        "update",
        &deprecated_id,
        "--expected-revision",
        deprecated["revision"].as_str().unwrap(),
        "--status",
        "deprecated",
    ]);

    // Default scope: every non-archived note, including untrusted and
    // deprecated ones, with explicit status/freshness/trust fields.
    let report = env.run_json(&["list", "--json"]);
    assert_eq!(report["total"], 4);
    assert_eq!(report["returned"], 4);
    assert_eq!(report["truncated"], false);
    assert_eq!(report["limit"], 50);
    assert_eq!(report["warnings"], json!([]));
    let mut listed_ids = ids(&report);
    listed_ids.sort();
    let mut expected = vec![
        alpha_id.clone(),
        beta_id.clone(),
        gamma_id.clone(),
        deprecated_id.clone(),
    ];
    expected.sort();
    assert_eq!(listed_ids, expected);
    let alpha_item = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == alpha_id.as_str())
        .unwrap();
    assert_eq!(alpha_item["title"], "Alpha Guide");
    assert_eq!(alpha_item["folder"], "项目");
    assert_eq!(alpha_item["kind"], "project");
    assert_eq!(alpha_item["status"], "active");
    assert_eq!(alpha_item["tags"], json!(["rust", "cli"]));
    assert!(alpha_item["path"].as_str().unwrap().ends_with(".md"));
    assert!(alpha_item["revision"].as_str().is_some());
    assert!(alpha_item["updated_at"].as_str().is_some());
    assert!(alpha_item["created_at"].as_str().is_some());
    assert_eq!(alpha_item["freshness"], "unverified");
    assert_eq!(alpha_item["trust"], "trusted");
    assert_eq!(alpha_item["unmanaged"], false);
    let beta_item = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == beta_id.as_str())
        .unwrap();
    assert_eq!(beta_item["folder"], "草稿");
    assert_eq!(beta_item["kind"], "knowledge");
    assert_eq!(beta_item["tags"], json!(["docs"]));
    let gamma_item = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == gamma_id.as_str())
        .unwrap();
    assert_eq!(gamma_item["trust"], "untrusted");
    assert_eq!(gamma_item["folder"], "工作方式");
    let deprecated_item = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == deprecated_id.as_str())
        .unwrap();
    assert_eq!(deprecated_item["status"], "deprecated");
    assert_eq!(deprecated_item["freshness"], "inactive");
    assert_eq!(deprecated_item["inactive_reason"], "deprecated");

    // Human table is the default and contains the same key fields.
    let table = String::from_utf8(env.run_ok(&["list"]).stdout).unwrap();
    assert!(
        table.starts_with("UPDATED\tSTATUS\tFOLDER\tKIND\tTAGS\tID\tTITLE\tPATH\n"),
        "{table}"
    );
    for needle in [
        "Alpha Guide",
        "Beta Notes",
        "Gamma Log",
        "Deprecated Old",
        "项目",
        "草稿",
        "工作方式",
        "rust,cli",
        alpha_id.as_str(),
    ] {
        assert!(
            table.contains(needle),
            "missing {needle} in table:\n{table}"
        );
    }
    assert!(
        table.contains("4 of 4 matched note(s) shown (limit 50)."),
        "{table}"
    );
    assert!(!table.contains("Archived Old"), "{table}");

    // Folder, kind, tag and status filters combine; tags are ANDed.
    let by_folder = env.run_json(&["list", "--folder", "项目", "--json"]);
    assert_eq!(by_folder["total"], 1);
    assert_eq!(ids(&by_folder), vec![alpha_id.clone()]);
    let by_default_folder = env.run_json(&["list", "--folder", "草稿", "--json"]);
    assert_eq!(by_default_folder["total"], 2);
    assert!(ids(&by_default_folder).contains(&beta_id));
    assert!(!ids(&by_default_folder).contains(&archived_id));
    assert_eq!(
        env.run_json(&["list", "--folder", "不存在", "--json"])["total"],
        0
    );
    let by_kind = env.run_json(&["list", "--kind", "project", "--json"]);
    assert_eq!(ids(&by_kind), vec![alpha_id.clone()]);
    let by_kind_log = env.run_json(&["list", "--kind", "log", "--json"]);
    assert_eq!(ids(&by_kind_log), vec![gamma_id.clone()]);
    let by_tag = env.run_json(&["list", "--tag", "rust", "--json"]);
    let mut by_tag_ids = ids(&by_tag);
    by_tag_ids.sort();
    let mut expected_tag = vec![alpha_id.clone(), gamma_id.clone()];
    expected_tag.sort();
    assert_eq!(by_tag_ids, expected_tag);
    let by_two_tags = env.run_json(&["list", "--tag", "rust,cli", "--json"]);
    assert_eq!(ids(&by_two_tags), vec![alpha_id.clone()]);
    let by_repeated_tags = env.run_json(&["list", "--tag", "rust", "--tag", "cli", "--json"]);
    assert_eq!(ids(&by_repeated_tags), vec![alpha_id.clone()]);
    assert_eq!(
        env.run_json(&["list", "--tag", "rust,docs", "--json"])["total"],
        0
    );
    let by_status = env.run_json(&["list", "--status", "deprecated", "--json"]);
    assert_eq!(ids(&by_status), vec![deprecated_id.clone()]);
    assert_eq!(
        env.run_json(&["list", "--status", "archived", "--json"])["total"],
        1
    );
    let archived_only = env.run_json(&["list", "--archived", "--status", "archived", "--json"]);
    assert_eq!(ids(&archived_only), vec![archived_id.clone()]);
    let with_archived = env.run_json(&["list", "--archived", "--json"]);
    assert_eq!(with_archived["total"], 5);
    assert!(ids(&with_archived).contains(&archived_id));
    let archived_active = env.run_json(&["list", "--archived", "--status", "active", "--json"]);
    assert_eq!(archived_active["total"], 3);

    let combined = env.run_json(&[
        "list",
        "--folder",
        "工作方式",
        "--kind",
        "log",
        "--tag",
        "rust",
        "--status",
        "active",
        "--archived",
        "--limit",
        "5",
        "--json",
    ]);
    assert_eq!(ids(&combined), vec![gamma_id.clone()]);

    // Limits: default cap, explicit cap with totals, and 0 meaning unlimited.
    let limited = env.run_json(&["list", "--limit", "1", "--json"]);
    assert_eq!(limited["total"], 4);
    assert_eq!(limited["returned"], 1);
    assert_eq!(limited["truncated"], true);
    assert_eq!(limited["limit"], 1);
    assert_eq!(limited["items"].as_array().unwrap().len(), 1);
    let unlimited = env.run_json(&["list", "--limit", "0", "--json"]);
    assert_eq!(unlimited["returned"], 4);
    assert_eq!(unlimited["truncated"], false);
    assert!(unlimited["limit"].is_null());
    let limited_table = String::from_utf8(env.run_ok(&["list", "--limit", "1"]).stdout).unwrap();
    assert!(
        limited_table.contains("1 of 4 matched note(s) shown (limit 1). Use --limit 0"),
        "{limited_table}"
    );

    let by_title = env.run_json(&["list", "--sort", "title", "--json"]);
    let titles: Vec<&str> = by_title["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["title"].as_str().unwrap())
        .collect();
    assert_eq!(
        titles,
        vec!["Alpha Guide", "Beta Notes", "Deprecated Old", "Gamma Log"]
    );

    // Invalid values are user errors (exit 2).
    for args in [
        vec!["list", "--kind", "nope", "--json"],
        vec!["list", "--status", "nope", "--json"],
        vec!["list", "--sort", "nope", "--json"],
        vec!["list", "--folder", "a/b", "--json"],
        vec!["list", "--folder", "", "--json"],
    ] {
        let output = env.run(&args);
        assert_exit_code(&output, 2);
        assert!(output.stdout.is_empty(), "unexpected stdout for {args:?}");
    }
}

#[test]
fn folders_list_create_delete_limits_and_error_codes() {
    let env = Env::new();
    let listed = env.run_json(&["folders"]);
    assert_eq!(listed["default_folder"], "草稿");
    let names: Vec<&str> = listed["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|folder| folder["name"].as_str().unwrap())
        .collect();
    for built_in in ["原则", "工作方式", "项目", "草稿"] {
        assert!(names.contains(&built_in), "missing {built_in}: {names:?}");
    }
    assert!(
        listed["folders"]
            .as_array()
            .unwrap()
            .iter()
            .all(|folder| folder["built_in"] == true)
    );
    let explicit_list = env.run_json(&["folders", "list"]);
    assert_eq!(explicit_list, listed);

    let created = env.run_json(&["folders", "create", "新分组 空格"]);
    assert_eq!(created["name"], "新分组 空格");
    assert_eq!(created["built_in"], false);
    assert_eq!(created["note_count"], 0);
    let folders_file = env.vault.join(".vein").join("folders.toml");
    assert!(folders_file.exists());
    let persisted = fs::read_to_string(&folders_file).unwrap();
    assert!(persisted.contains("新分组 空格"), "{persisted}");

    let listed = env.run_json(&["folders", "list"]);
    let custom = listed["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["name"] == "新分组 空格")
        .unwrap();
    assert_eq!(custom["built_in"], false);
    assert_eq!(custom["note_count"], 0);

    // Duplicate and built-in names are TARGET_EXISTS (exit 7).
    assert_exit_code(&env.run(&["folders", "create", "新分组 空格"]), 7);
    assert_exit_code(&env.run(&["folders", "create", "项目"]), 7);
    // Invalid names are INVALID_INPUT (exit 2).
    assert_exit_code(&env.run(&["folders", "create", "a/b"]), 2);
    assert_exit_code(&env.run(&["folders", "create", ""]), 2);
    let too_long = "长".repeat(61);
    assert_exit_code(&env.run(&["folders", "create", &too_long]), 2);

    // Empty custom folder deletion removes the persisted record entirely.
    let empty = env.run_json(&["folders", "create", "空分组"]);
    assert_eq!(empty["name"], "空分组");
    let deleted = env.run_json(&["folders", "delete", "空分组"]);
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["name"], "空分组");
    assert_eq!(deleted["still_present"], false);
    assert!(deleted["note_count"].is_null());
    assert!(deleted.get("warning").is_none());
    let listed = env.run_json(&["folders", "list"]);
    assert!(
        !listed["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|folder| folder["name"] == "空分组")
    );
    assert_exit_code(&env.run(&["folders", "delete", "空分组"]), 3);

    // A folder still assigned to notes stays listed after its persisted record
    // is removed; deleting it does not modify the note itself.
    let note = env.run_json(&[
        "create",
        "Folder note",
        "--body",
        "folder body",
        "--folder",
        "新分组 空格",
    ]);
    let note_id = note["id"].as_str().unwrap().to_string();
    assert_eq!(note["folder"], "新分组 空格");
    let listed = env.run_json(&["folders", "list"]);
    let in_use = listed["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["name"] == "新分组 空格")
        .unwrap();
    assert_eq!(in_use["note_count"], 1);
    let deleted = env.run_json(&["folders", "delete", "新分组 空格"]);
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["still_present"], true);
    assert_eq!(deleted["note_count"], 1);
    assert!(
        deleted["warning"]
            .as_str()
            .unwrap()
            .contains("still listed")
    );
    let listed = env.run_json(&["folders", "list"]);
    let still = listed["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["name"] == "新分组 空格")
        .unwrap();
    assert_eq!(still["note_count"], 1);
    let read = env.run_json(&["read", "--id", &note_id]);
    assert_eq!(read["folder"], "新分组 空格");
    assert_eq!(read["metadata"]["folder"], "新分组 空格");
    // The persisted record is gone, so a repeat delete is NOT_FOUND (exit 3).
    assert_exit_code(&env.run(&["folders", "delete", "新分组 空格"]), 3);

    // Built-in folders cannot be deleted (INVALID_INPUT, exit 2); unknown
    // custom names and empty names are handled without touching anything.
    assert_exit_code(&env.run(&["folders", "delete", "草稿"]), 2);
    assert_exit_code(&env.run(&["folders", "delete", "没有这个分组"]), 3);
    assert_exit_code(&env.run(&["folders", "delete", ""]), 2);
}

#[test]
fn index_refresh_and_search_refresh_reconcile_external_edits() {
    let env = Env::new();
    let created = env.run_json(&[
        "create",
        "Refresh note",
        "--body",
        "refreshprobealphaone",
        "--verified",
        "--verification-basis",
        "初始实测",
    ]);
    let id = created["id"].as_str().unwrap().to_string();
    let note_path = env.vault.join(created["path"].as_str().unwrap());
    let found = env.run_json(&["search", "refreshprobealphaone"]);
    assert!(found["total_matches"].as_u64().unwrap() >= 1, "{found}");
    assert_eq!(found["results"][0]["id"], id);

    // Search reads the committed index; a direct Markdown edit is not
    // discovered until an explicit refresh runs.
    let original_text = fs::read_to_string(&note_path).unwrap();
    fs::write(
        &note_path,
        original_text.replace("refreshprobealphaone", "refreshprobebetaone"),
    )
    .unwrap();
    let before_refresh = env.run_json(&["search", "refreshprobebetaone"]);
    assert_eq!(before_refresh["total_matches"], 0, "{before_refresh}");
    let refreshed = env.run_json(&["search", "refreshprobebetaone", "--refresh"]);
    assert_eq!(refreshed["total_matches"], 1, "{refreshed}");
    assert_eq!(refreshed["results"][0]["id"], id);
    assert_eq!(refreshed["results"][0]["trust"]["effective"], "trusted");

    // `vein index refresh` is the standalone refresh entry point.
    fs::write(
        &note_path,
        fs::read_to_string(&note_path)
            .unwrap()
            .replace("refreshprobebetaone", "refreshprobegammaone"),
    )
    .unwrap();
    let before_index_refresh = env.run_json(&["search", "refreshprobegammaone"]);
    assert_eq!(
        before_index_refresh["total_matches"], 0,
        "{before_index_refresh}"
    );
    let outcome = env.run_json(&["index", "refresh"]);
    assert_eq!(outcome["changed"], true, "{outcome}");
    assert_eq!(outcome["rebuilt"], false, "{outcome}");
    assert_eq!(outcome["strict_hash"], false, "{outcome}");
    assert!(outcome["read_files"].as_u64().unwrap() >= 1, "{outcome}");
    assert!(outcome["upserts"].as_u64().unwrap() >= 1, "{outcome}");
    assert_eq!(outcome["deletes"], 0, "{outcome}");
    assert!(outcome["generation"].as_str().is_some(), "{outcome}");
    assert!(outcome.get("skipped_reads").is_some(), "{outcome}");
    let after_index_refresh = env.run_json(&["search", "refreshprobegammaone"]);
    assert_eq!(
        after_index_refresh["total_matches"], 1,
        "{after_index_refresh}"
    );
    assert_eq!(after_index_refresh["results"][0]["id"], id);
    assert_eq!(
        after_index_refresh["results"][0]["trust"]["effective"],
        "trusted"
    );

    let noop = env.run_json(&["index", "refresh"]);
    assert_eq!(noop["changed"], false, "{noop}");
    assert_eq!(noop["read_files"], 0, "{noop}");
    assert_eq!(noop["upserts"], 0, "{noop}");
    assert_eq!(noop["deletes"], 0, "{noop}");

    let search_help = String::from_utf8(env.run_ok(&["search", "--help"]).stdout).unwrap();
    assert!(search_help.contains("--refresh"), "{search_help}");
    let index_help = String::from_utf8(env.run_ok(&["index", "--help"]).stdout).unwrap();
    assert!(index_help.contains("refresh"), "{index_help}");
}
