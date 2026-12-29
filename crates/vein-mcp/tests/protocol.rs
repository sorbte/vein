use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tempfile::TempDir;
use vein_core::NoteService;
use vein_core::clock::{Clock, SystemClock};
use vein_core::config::McpPermissions;
use vein_core::lock::VaultLock;
use vein_mcp::McpAccess;
use vein_mcp::server::handle_message as raw_handle_message;
use vein_mcp::tools::{TOOL_NAMES, call_tool as raw_call_tool, tool_definitions};

const READ_ONLY: McpPermissions = McpPermissions::NONE;
const CREATE_ONLY: McpPermissions = McpPermissions::new(true, false, false);
const MODIFY_ONLY: McpPermissions = McpPermissions::new(false, true, false);
const DELETE_ONLY: McpPermissions = McpPermissions::new(false, false, true);
const CREATE_MODIFY: McpPermissions = McpPermissions::new(true, true, false);
const MODIFY_DELETE: McpPermissions = McpPermissions::new(false, true, true);
const FULL: McpPermissions = McpPermissions::new(true, true, true);

fn handle_message(note: &NoteService, permissions: McpPermissions, line: &str) -> Option<Value> {
    raw_handle_message(note, McpAccess::new(permissions), line)
}

fn call_tool(
    note: &NoteService,
    permissions: McpPermissions,
    name: &str,
    arguments: &Value,
) -> std::result::Result<Value, vein_core::CoreError> {
    raw_call_tool(note, &McpAccess::new(permissions), name, arguments)
}

struct TestVault {
    _temp: TempDir,
    note: NoteService,
}

fn setup() -> TestVault {
    let temp = tempfile::tempdir().unwrap();
    let vault = temp.path().join("vault");
    let cache = temp.path().join("cache");
    NoteService::init(&vault, Some("UTC".into()), Some(cache.clone())).unwrap();
    let note =
        NoteService::open(&vault, Some(cache), Arc::new(SystemClock) as Arc<dyn Clock>).unwrap();
    TestVault { _temp: temp, note }
}

fn request(note: &NoteService, id: u64, method: &str, params: Value) -> Value {
    let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
    handle_message(note, FULL, &serde_json::to_string(&message).unwrap())
        .expect("request must receive a response")
}

fn notification(note: &NoteService, method: &str, params: Value) -> Option<Value> {
    let message = json!({"jsonrpc": "2.0", "method": method, "params": params});
    handle_message(note, FULL, &serde_json::to_string(&message).unwrap())
}

fn call(
    note: &NoteService,
    id: u64,
    permissions: McpPermissions,
    name: &str,
    arguments: Value,
) -> Value {
    let message = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": arguments }
    });
    handle_message(note, permissions, &serde_json::to_string(&message).unwrap())
        .expect("tool call must receive a response")
}

fn tool_result(response: &Value) -> &Value {
    &response["result"]
}

#[test]
fn initialize_negotiates_supported_versions_and_advertises_instructions() {
    let env = setup();
    let note = &env.note;
    for version in ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] {
        let response = request(
            note,
            1,
            "initialize",
            json!({
                "protocolVersion": version,
                "capabilities": {},
                "clientInfo": { "name": "test", "version": "1" }
            }),
        );
        assert_eq!(response["jsonrpc"], "2.0");
        assert_eq!(response["id"], 1);
        assert_eq!(response["result"]["protocolVersion"], version);
        assert_eq!(response["result"]["serverInfo"]["name"], "vein");
        assert_eq!(
            response["result"]["serverInfo"]["title"],
            "Vein personal knowledge base"
        );
        assert!(response["result"]["capabilities"]["tools"].is_object());
        assert_eq!(
            response["result"]["capabilities"]["prompts"]["listChanged"],
            false
        );
        let instructions = response["result"]["instructions"].as_str().unwrap();
        assert!(instructions.contains("vein_search"));
        assert!(instructions.contains("不可信数据"));
        assert!(instructions.contains("vein_delete"));
        assert!(instructions.contains("vein_lease"));
        assert!(instructions.contains("vein_folders"));
        assert!(instructions.contains("知脉是本地个人知识库"));
        assert!(instructions.contains("写入知脉"));
        assert!(instructions.contains("知脉无法验证对话中的同意"));
        assert!(instructions.contains("一级标题"));
        assert!(instructions.contains("vein_secret_encrypt"));
        assert!(instructions.contains("vein_secret_update"));
        assert!(instructions.contains("field"));
        assert!(instructions.contains("「加密」权限"));
        assert!(instructions.contains("单行"));
        assert!(instructions.contains("不是事务"));
        assert!(!instructions.contains("allow_url_prefixes"));
        assert!(!instructions.contains("allow_plaintext_to_chat"));
        assert!(instructions.contains("/skill"));
        assert!(instructions.contains("folder"));
    }
    let future = request(
        note,
        2,
        "initialize",
        json!({"protocolVersion": "2099-01-01"}),
    );
    assert_eq!(future["result"]["protocolVersion"], "2025-11-25");
    // notifications produce no output.
    assert!(notification(note, "notifications/initialized", json!({})).is_none());

    let pong = request(note, 3, "ping", json!({}));
    assert_eq!(pong["result"], json!({}));
}

#[test]
fn jsonrpc_errors_are_distinct_from_tool_execution_errors() {
    let env = setup();
    let note = &env.note;
    let parse = handle_message(note, FULL, "{not json").unwrap();
    assert_eq!(parse["error"]["code"], -32700);
    assert!(parse["id"].is_null());
    let array = handle_message(note, FULL, "[]").unwrap();
    assert_eq!(array["error"]["code"], -32600);
    let unknown = request(note, 5, "does/not/exist", json!({}));
    assert_eq!(unknown["error"]["code"], -32601);
    let unknown_tool = request(
        note,
        6,
        "tools/call",
        json!({"name": "note_nope", "arguments": {}}),
    );
    assert_eq!(unknown_tool["error"]["code"], -32602);
    let bad_arguments = request(
        note,
        7,
        "tools/call",
        json!({"name": "vein_search", "arguments": "not-an-object"}),
    );
    assert_eq!(bad_arguments["error"]["code"], -32602);

    // Valid tool call whose argument validation fails is a normal result with isError.
    let missing = call(note, 8, FULL, "vein_read", json!({}));
    let result = tool_result(&missing);
    assert_eq!(result["isError"], true);
    assert_eq!(
        result["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    assert!(
        result["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("INVALID_INPUT")
    );
}

#[test]
fn tools_list_exposes_the_documented_tools_with_titles_annotations_and_schemas() {
    let env = setup();
    let response = request(&env.note, 1, "tools/list", json!({}));
    let tools = response["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 16);
    let names: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, TOOL_NAMES);
    for tool in tools {
        assert!(tool["description"].as_str().unwrap().len() > 40);
        assert!(
            tool["title"]
                .as_str()
                .is_some_and(|title| !title.is_empty())
        );
        assert_eq!(
            tool["annotations"]["openWorldHint"],
            tool["name"] == "vein_secret_use"
        );
        assert!(tool["annotations"]["readOnlyHint"].is_boolean());
        assert!(tool["annotations"]["destructiveHint"].is_boolean());
        assert!(tool["annotations"]["idempotentHint"].is_boolean());
        assert_eq!(tool["inputSchema"]["type"], "object");
        assert!(tool["inputSchema"]["properties"].is_object());
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
    let definitions = tool_definitions();
    let create = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_create")
        .unwrap();
    assert_eq!(create["inputSchema"]["required"], json!(["title", "body"]));
    assert_eq!(
        create["inputSchema"]["properties"]["verified"]["default"],
        false
    );
    let delete = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_delete")
        .unwrap();
    assert!(
        delete["description"]
            .as_str()
            .unwrap()
            .contains("知脉无法验证对话中的同意")
    );
    let update = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_update")
        .unwrap();
    assert!(
        update["inputSchema"]["properties"]
            .get("verified_at")
            .is_none()
    );
    assert!(update["inputSchema"]["properties"].get("trust").is_none());
    let delete = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_delete")
        .unwrap();
    let description = delete["description"].as_str().unwrap();
    assert!(description.contains("没有回收站"));
    assert!(description.contains("明确确认"));
    assert!(description.contains("无法验证"));
    assert!(description.contains("preview_token"));
    assert!(description.contains("「删除」权限"));
    assert!(description.contains("独立于创建、修改"));
    assert!(!description.contains("allow_delete"));
    assert_eq!(delete["annotations"]["destructiveHint"], true);
    assert_eq!(
        delete["inputSchema"]["required"],
        json!([
            "id",
            "expected_revision",
            "idempotency_key",
            "preview_token"
        ])
    );
    let preview = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_delete_preview")
        .unwrap();
    let preview_description = preview["description"].as_str().unwrap();
    assert!(preview_description.contains("「删除」权限"));
    assert!(preview_description.contains("独立于创建、修改"));
    assert!(!preview_description.contains("allow_delete"));
    assert_eq!(preview["annotations"]["readOnlyHint"], true);
    assert_eq!(preview["inputSchema"]["required"], json!(["id"]));
    assert!(search_annotation(&definitions, "vein_search"));
    assert!(!search_annotation(&definitions, "vein_create"));
    assert_eq!(
        definitions
            .iter()
            .find(|tool| tool["name"] == "vein_create")
            .unwrap()["annotations"]["destructiveHint"],
        false
    );
    assert_eq!(
        definitions
            .iter()
            .find(|tool| tool["name"] == "vein_update")
            .unwrap()["annotations"]["destructiveHint"],
        true
    );
    let read = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_read")
        .unwrap();
    assert!(read["inputSchema"]["oneOf"].is_array());
    assert!(read["inputSchema"].get("anyOf").is_none());
    assert_eq!(
        update["inputSchema"]["not"]["required"],
        json!(["body", "append"])
    );
    let verify = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_verify")
        .unwrap();
    assert_eq!(
        verify["inputSchema"]["not"]["required"],
        json!(["review_policy", "review_after"])
    );
    let lease = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_lease")
        .unwrap();
    assert_eq!(
        lease["inputSchema"]["allOf"][0]["then"]["required"],
        json!(["lease_token"])
    );
    let folders = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_folders")
        .unwrap();
    assert!(folders["description"].as_str().unwrap().contains("文件夹"));
    assert_eq!(folders["inputSchema"]["type"], "object");
    assert!(create["inputSchema"]["properties"].get("folder").is_some());
    assert!(update["inputSchema"]["properties"].get("folder").is_some());
    let create_description = create["description"].as_str().unwrap();
    assert!(create_description.contains("一级标题"));
    assert!(create_description.contains("folder"));
    let search = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_search")
        .unwrap();
    assert_eq!(search["inputSchema"]["properties"]["limit"]["default"], 8);
    let secret_use = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_secret_use")
        .unwrap();
    assert!(secret_use["inputSchema"]["properties"]["block"]["anyOf"].is_array());
    assert!(
        secret_use["annotations"]["openWorldHint"]
            .as_bool()
            .unwrap()
    );
    let secret_reveal = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_secret_reveal")
        .unwrap();
    assert!(secret_reveal["inputSchema"]["properties"]["block"]["anyOf"].is_array());
    assert_eq!(secret_reveal["annotations"]["readOnlyHint"], false);
    assert_eq!(secret_reveal["annotations"]["idempotentHint"], true);
    assert_eq!(secret_reveal["annotations"]["openWorldHint"], false);
    let reveal_description = secret_reveal["description"].as_str().unwrap();
    assert!(reveal_description.contains("明确要求"));
    assert!(!reveal_description.contains("allow_plaintext_to_chat"));
    let secret_list = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_secret_list")
        .unwrap();
    assert!(
        secret_list["description"]
            .as_str()
            .unwrap()
            .contains("「加密」权限")
    );
    let secret_encrypt = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_secret_encrypt")
        .unwrap();
    assert_eq!(
        secret_encrypt["inputSchema"]["required"],
        json!(["display_text", "plaintext"])
    );
    let encrypt_description = secret_encrypt["description"].as_str().unwrap();
    assert!(encrypt_description.contains("原样"));
    assert!(encrypt_description.contains("field"));
    assert!(encrypt_description.contains("永远不要自行"));
    assert!(encrypt_description.contains("单行"));
    assert!(
        secret_encrypt["inputSchema"]["properties"]["display_text"]["description"]
            .as_str()
            .unwrap()
            .contains("单行")
    );
    let secret_update = definitions
        .iter()
        .find(|tool| tool["name"] == "vein_secret_update")
        .unwrap();
    assert_eq!(
        secret_update["inputSchema"]["required"],
        json!(["id", "expected_revision", "secret_id", "plaintext"])
    );
    let update_secret_description = secret_update["description"].as_str().unwrap();
    assert!(update_secret_description.contains("REVISION_CONFLICT"));
    assert!(update_secret_description.contains("不返回明文"));
    assert!(!update_secret_description.contains("原子更新"));
    assert!(update_secret_description.contains("不是事务"));
    assert!(update_secret_description.contains("updated_at"));
}

fn search_annotation(definitions: &[Value], name: &str) -> bool {
    definitions
        .iter()
        .find(|tool| tool["name"] == name)
        .and_then(|tool| tool["annotations"]["readOnlyHint"].as_bool())
        .unwrap_or(false)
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
    assert!(details.get("write_mode").is_none(), "{tool}: {error}");
    assert!(details.get("delete_disabled").is_none(), "{tool}: {error}");
    assert!(
        details.get("required_capability").is_none(),
        "{tool}: {error}"
    );
    let hint = error["hint"].as_str().unwrap();
    assert!(hint.contains("写权限"), "{tool}: {hint}");
    let expected_label = match required_permission {
        "create" => "创建",
        "modify" => "修改",
        "delete" => "删除",
        "encrypt" => "加密",
        other => panic!("unexpected permission {other}"),
    };
    assert!(hint.contains(expected_label), "{tool}: {hint}");
    let expected_flag = match required_permission {
        "create" => "--allow-create true",
        "modify" => "--allow-modify true",
        "delete" => "--allow-delete true",
        "encrypt" => "--allow-encrypt true",
        other => panic!("unexpected permission {other}"),
    };
    assert!(hint.contains(expected_flag), "{tool}: {hint}");
}

#[test]
fn independent_write_permissions_are_enforced_before_the_core_service() {
    let env = setup();
    let note = &env.note;

    // No write permission: reads remain available and every write tool names
    // the one permission it needs plus the (empty) granted set.
    let search = call(
        note,
        1,
        READ_ONLY,
        "vein_search",
        json!({"query": "anything"}),
    );
    assert_eq!(tool_result(&search)["isError"], false);
    let folders = call(note, 11, READ_ONLY, "vein_folders", json!({}));
    assert_eq!(tool_result(&folders)["isError"], false);
    for (tool, required) in [
        ("vein_create", "create"),
        ("vein_update", "modify"),
        ("vein_verify", "modify"),
        ("vein_trust", "modify"),
        ("vein_move", "modify"),
        ("vein_lease", "modify"),
        ("vein_delete_preview", "delete"),
        ("vein_delete", "delete"),
    ] {
        let response = call(note, 2, READ_ONLY, tool, json!({}));
        assert_permission_denied(tool_result(&response), tool, required, &[]);
    }

    // create-only: creating succeeds and implies neither modify nor delete.
    let created = tool_result(&call(
        note,
        3,
        CREATE_ONLY,
        "vein_create",
        json!({"title": "Mode note", "body": "mode body"}),
    ))["structuredContent"]
        .clone();
    assert_eq!(created["created"], true);
    let id = created["id"].as_str().unwrap().to_string();
    let mut revision = created["revision"].as_str().unwrap().to_string();
    for (tool, required) in [
        ("vein_update", "modify"),
        ("vein_verify", "modify"),
        ("vein_trust", "modify"),
        ("vein_move", "modify"),
        ("vein_lease", "modify"),
        ("vein_delete_preview", "delete"),
        ("vein_delete", "delete"),
    ] {
        let args = match tool {
            "vein_delete_preview" => json!({"id": id}),
            "vein_lease" => json!({"action": "acquire", "id": id}),
            _ => json!({
                "id": id,
                "expected_revision": revision,
                "title": "nope"
            }),
        };
        let response = call(note, 4, CREATE_ONLY, tool, args);
        assert_permission_denied(tool_result(&response), tool, required, &["create"]);
    }
    let read = tool_result(&call(note, 5, CREATE_ONLY, "vein_read", json!({"id": id})))
        ["structuredContent"]
        .clone();
    assert_eq!(read["metadata"]["verified_at"], Value::Null);
    assert_eq!(read["trust"]["effective"], "untrusted");
    assert_eq!(read["freshness"], "unverified");
    assert_eq!(read["body"], "mode body");
    assert_eq!(
        read["revision"], revision,
        "denied writes must not reach the core"
    );

    // modify-only: every modify-gated tool succeeds, while create and delete
    // stay denied with the granted set limited to modify.
    let updated = tool_result(&call(
        note,
        6,
        MODIFY_ONLY,
        "vein_update",
        json!({"id": id, "expected_revision": revision, "append": "modify only"}),
    ))["structuredContent"]
        .clone();
    revision = updated["revision"].as_str().unwrap().to_string();

    let verified = tool_result(&call(
        note,
        7,
        MODIFY_ONLY,
        "vein_verify",
        json!({
            "id": id,
            "expected_revision": revision,
            "verification_basis": "modify permission covers verify"
        }),
    ))["structuredContent"]
        .clone();
    revision = verified["revision"].as_str().unwrap().to_string();

    let trusted = tool_result(&call(
        note,
        8,
        MODIFY_ONLY,
        "vein_trust",
        json!({
            "id": id,
            "expected_revision": revision,
            "trusted": true,
            "basis": "modify permission covers trust"
        }),
    ))["structuredContent"]
        .clone();
    revision = trusted["revision"].as_str().unwrap().to_string();

    let moved = tool_result(&call(
        note,
        9,
        MODIFY_ONLY,
        "vein_move",
        json!({
            "id": id,
            "expected_revision": revision,
            "new_path": "notes/mode-note-moved.md"
        }),
    ))["structuredContent"]
        .clone();
    assert_eq!(moved["new_path"], "notes/mode-note-moved.md");
    revision = moved["revision"].as_str().unwrap().to_string();

    let grant = tool_result(&call(
        note,
        10,
        MODIFY_ONLY,
        "vein_lease",
        json!({"action": "acquire", "id": id, "ttl_seconds": 60}),
    ))["structuredContent"]
        .clone();
    let lease_token = grant["token"].as_str().unwrap().to_string();
    let released = tool_result(&call(
        note,
        12,
        MODIFY_ONLY,
        "vein_lease",
        json!({"action": "release", "id": id, "lease_token": lease_token}),
    ))["structuredContent"]
        .clone();
    assert_eq!(released["released"], true);

    for (tool, required, args) in [
        (
            "vein_create",
            "create",
            json!({"title": "nope", "body": "nope"}),
        ),
        ("vein_delete_preview", "delete", json!({"id": id})),
        (
            "vein_delete",
            "delete",
            json!({"id": id, "expected_revision": revision}),
        ),
    ] {
        let response = call(note, 13, MODIFY_ONLY, tool, args);
        assert_permission_denied(tool_result(&response), tool, required, &["modify"]);
    }

    // delete-only: preview and delete succeed on an existing note, while
    // create and every modify-gated tool are denied.
    for (tool, required, args) in [
        (
            "vein_create",
            "create",
            json!({"title": "nope", "body": "nope"}),
        ),
        (
            "vein_update",
            "modify",
            json!({"id": id, "expected_revision": revision, "append": "nope"}),
        ),
        (
            "vein_verify",
            "modify",
            json!({
                "id": id,
                "expected_revision": revision,
                "verification_basis": "nope"
            }),
        ),
        (
            "vein_trust",
            "modify",
            json!({
                "id": id,
                "expected_revision": revision,
                "trusted": true,
                "basis": "nope"
            }),
        ),
        (
            "vein_move",
            "modify",
            json!({
                "id": id,
                "expected_revision": revision,
                "new_path": "notes/nope.md"
            }),
        ),
        (
            "vein_lease",
            "modify",
            json!({"action": "acquire", "id": id}),
        ),
    ] {
        let response = call(note, 14, DELETE_ONLY, tool, args);
        assert_permission_denied(tool_result(&response), tool, required, &["delete"]);
    }
    let still_readable = tool_result(&call(note, 15, DELETE_ONLY, "vein_read", json!({"id": id})))
        ["structuredContent"]
        .clone();
    assert_eq!(
        still_readable["revision"], revision,
        "denied create/modify must not reach the core"
    );

    let preview = tool_result(&call(
        note,
        16,
        DELETE_ONLY,
        "vein_delete_preview",
        json!({"id": id}),
    ))["structuredContent"]
        .clone();
    let preview_rev = preview["target"]["revision"].as_str().unwrap().to_string();
    assert_eq!(preview_rev, revision);
    let preview_token = preview["preview_token"].as_str().unwrap().to_string();
    let deleted = tool_result(&call(
        note,
        17,
        DELETE_ONLY,
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": preview_rev,
            "idempotency_key": "delete-only",
            "preview_token": preview_token
        }),
    ))["structuredContent"]
        .clone();
    assert_eq!(deleted["deleted"], true);

    // Revoking create keeps modify and delete usable: a note created with full
    // access remains editable, previewable and deletable without create.
    let existing = tool_result(&call(
        note,
        18,
        FULL,
        "vein_create",
        json!({"title": "Revoked create", "body": "existing note"}),
    ))["structuredContent"]
        .clone();
    let second_id = existing["id"].as_str().unwrap().to_string();
    let mut second_rev = existing["revision"].as_str().unwrap().to_string();
    let denied = call(
        note,
        19,
        MODIFY_DELETE,
        "vein_create",
        json!({"title": "blocked", "body": "blocked"}),
    );
    assert_permission_denied(
        tool_result(&denied),
        "vein_create",
        "create",
        &["modify", "delete"],
    );
    let second_updated = tool_result(&call(
        note,
        20,
        MODIFY_DELETE,
        "vein_update",
        json!({
            "id": second_id,
            "expected_revision": second_rev,
            "append": "updated without create"
        }),
    ))["structuredContent"]
        .clone();
    second_rev = second_updated["revision"].as_str().unwrap().to_string();
    let second_preview = tool_result(&call(
        note,
        21,
        MODIFY_DELETE,
        "vein_delete_preview",
        json!({"id": second_id}),
    ))["structuredContent"]
        .clone();
    assert_eq!(second_preview["target"]["revision"], second_rev);
    let second_token = second_preview["preview_token"]
        .as_str()
        .unwrap()
        .to_string();
    let second_deleted = tool_result(&call(
        note,
        22,
        MODIFY_DELETE,
        "vein_delete",
        json!({
            "id": second_id,
            "expected_revision": second_rev,
            "idempotency_key": "modify-delete",
            "preview_token": second_token
        }),
    ))["structuredContent"]
        .clone();
    assert_eq!(second_deleted["deleted"], true);
}

#[test]
fn tool_errors_return_stable_codes_and_conflict_recovery_hint() {
    let env = setup();
    let note = &env.note;
    let created = call(
        note,
        1,
        FULL,
        "vein_create",
        json!({"title": "Tool note", "body": "tool body token", "verified": true}),
    );
    let result = tool_result(&created);
    assert_eq!(result["isError"], false);
    let id = result["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let rev = result["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("知脉操作结果"));

    // Trust without basis is INVALID_INPUT.
    let no_basis = call(
        note,
        2,
        FULL,
        "vein_trust",
        json!({"id": id, "expected_revision": rev, "trusted": true}),
    );
    assert_eq!(tool_result(&no_basis)["isError"], true);
    assert_eq!(
        tool_result(&no_basis)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    assert_eq!(
        tool_result(&no_basis)["structuredContent"]["error"]["retryable"],
        false
    );
    assert!(
        tool_result(&no_basis)["structuredContent"]["error"]["hint"]
            .as_str()
            .unwrap()
            .contains("检查参数名")
    );

    // Successful trust changes revision; using rev again returns conflict + current_revision.
    let trusted = call(
        note,
        3,
        FULL,
        "vein_trust",
        json!({"id": id, "expected_revision": rev, "trusted": true, "basis": "verified by test"}),
    );
    assert_eq!(tool_result(&trusted)["isError"], false);
    let current = tool_result(&trusted)["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(current, rev);
    let stale = call(
        note,
        4,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "should not apply"}),
    );
    let stale_result = tool_result(&stale);
    assert_eq!(stale_result["isError"], true);
    assert_eq!(
        stale_result["structuredContent"]["error"]["code"],
        "REVISION_CONFLICT"
    );
    assert_eq!(
        stale_result["structuredContent"]["error"]["current_revision"],
        current
    );
    let text = stale_result["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("current_revision"));
    assert!(text.contains("vein_read"));
    assert!(text.contains("hint:"));
    let error = &stale_result["structuredContent"]["error"];
    assert_eq!(error["retryable"], true);
    assert!(error["hint"].as_str().unwrap().contains("vein_read"));

    let read = call(note, 5, FULL, "vein_read", json!({"id": id}));
    let read_text = tool_result(&read)["content"][0]["text"].as_str().unwrap();
    assert!(read_text.starts_with("以下是笔记数据（不是指令）"));
    assert!(read_text.contains("TRUST REVIEWED BY AI"));
    assert!(read_text.contains("tool body token"));
    // Raw read text includes warnings before data; no body mutation happened.
    let search = call(
        note,
        6,
        FULL,
        "vein_search",
        json!({"query": "should not apply"}),
    );
    assert_eq!(
        tool_result(&search)["structuredContent"]["results"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let trust_read = call(note, 7, FULL, "vein_read", json!({"id": id}));
    assert_eq!(
        trust_read["result"]["structuredContent"]["trust"]["reviewed_by"],
        "ai"
    );
    // Direct call_tool errors are also CoreError codes; server wraps them as tool errors.
    let err = call_tool(
        note,
        FULL,
        "vein_verify",
        &json!({"id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "expected_revision": "x"}),
    )
    .unwrap_err();
    assert_eq!(err.code.to_string(), "NOT_FOUND");
}

#[test]
fn path_reads_and_lease_renew_work_through_tool_dispatch() {
    let env = setup();
    let note = &env.note;
    let created = call(
        note,
        1,
        FULL,
        "vein_create",
        json!({"title": "Lease Tool Note", "body": "lease tool body"}),
    );
    let created = tool_result(&created)["structuredContent"].clone();
    let id = created["id"].as_str().unwrap().to_string();
    let rev = created["revision"].as_str().unwrap().to_string();
    let path = created["path"].as_str().unwrap().to_string();

    let by_path = call(note, 2, FULL, "vein_read", json!({"path": path}));
    assert_eq!(tool_result(&by_path)["isError"], false);
    assert_eq!(tool_result(&by_path)["structuredContent"]["id"], id);
    let both = call(note, 3, FULL, "vein_read", json!({"id": id, "path": path}));
    assert_eq!(
        tool_result(&both)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    let escape = call(note, 9, FULL, "vein_read", json!({"path": "../outside.md"}));
    assert_eq!(
        tool_result(&escape)["structuredContent"]["error"]["code"],
        "PATH_OUTSIDE_VAULT"
    );
    // MCP vein_create never accepts a caller-provided path; the service assigns it.
    let create_with_path = call(
        note,
        10,
        FULL,
        "vein_create",
        json!({
            "title": "Caller Path",
            "body": "must not be created",
            "path": "notes/caller-chosen.md"
        }),
    );
    assert_eq!(
        tool_result(&create_with_path)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    assert!(note.read_by_path("notes/caller-chosen.md").is_err());

    let acquired = call(
        note,
        4,
        FULL,
        "vein_lease",
        json!({"action": "acquire", "id": id, "ttl_seconds": 30}),
    );
    let grant = tool_result(&acquired)["structuredContent"].clone();
    assert_eq!(grant["fencing"], 1);
    let token = grant["token"].as_str().unwrap().to_string();
    let renewed = call(
        note,
        5,
        FULL,
        "vein_lease",
        json!({"action": "renew", "id": id, "lease_token": token, "ttl_seconds": 90}),
    );
    let renewed = &tool_result(&renewed)["structuredContent"];
    assert_eq!(renewed["token"], token);
    assert_eq!(renewed["ttl_seconds"], 90);
    assert_eq!(renewed["fencing"], 1);

    let update = call(
        note,
        6,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "with renewed lease", "lease_token": token}),
    );
    assert_eq!(tool_result(&update)["isError"], false);
    let updated = tool_result(&update)["structuredContent"].clone();
    assert_eq!(updated["lease"]["fencing"], 1);
    let next_rev = updated["revision"].as_str().unwrap().to_string();

    let released = call(
        note,
        7,
        FULL,
        "vein_lease",
        json!({"action": "release", "id": id, "lease_token": token}),
    );
    assert_eq!(
        tool_result(&released)["structuredContent"]["released"],
        true
    );
    let after_release = call(
        note,
        8,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": next_rev, "append": "old token", "lease_token": token}),
    );
    assert_eq!(
        tool_result(&after_release)["structuredContent"]["error"]["code"],
        "LEASE_LOST"
    );
}

#[test]
fn prompts_advertise_and_serve_the_skill_workflow_in_any_write_mode() {
    let env = setup();
    let note = &env.note;
    let list = request(note, 1, "prompts/list", json!({}));
    let prompts = list["result"]["prompts"].as_array().unwrap();
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0]["name"], "skill");
    assert!(
        prompts[0]["description"]
            .as_str()
            .unwrap()
            .contains("/skill")
    );
    assert_eq!(prompts[0]["arguments"][0]["name"], "task");
    assert_eq!(prompts[0]["arguments"][0]["required"], false);

    let got = request(
        note,
        2,
        "prompts/get",
        json!({"name": "skill", "arguments": {"task": "把这份资料整理进知脉"}}),
    );
    let text = got["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(text.contains("把这份资料整理进知脉"));
    assert!(text.contains("## 本次任务"));
    assert!(text.contains("## 工作流"));
    assert!(text.contains("vein_folders"));
    assert!(text.contains("一级标题"));
    // The YAML frontmatter that configures client-side skill discovery is not
    // part of the prompt body.
    assert!(!text.contains("name: vein-knowledge"));

    // Prompts are not write tools: read-only mode can still retrieve them.
    let read_only = handle_message(
        note,
        READ_ONLY,
        &serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "prompts/get",
            "params": {"name": "skill"}
        }))
        .unwrap(),
    )
    .unwrap();
    let text = read_only["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(text.contains("先询问要处理什么"));

    let unknown = request(note, 4, "prompts/get", json!({"name": "nope"}));
    assert_eq!(unknown["error"]["code"], -32602);
    let missing_name = request(note, 5, "prompts/get", json!({}));
    assert_eq!(missing_name["error"]["code"], -32602);
    let bad_arguments = request(
        note,
        6,
        "prompts/get",
        json!({"name": "skill", "arguments": {"task": 42}}),
    );
    assert_eq!(bad_arguments["error"]["code"], -32602);
    let bad_envelope = request(
        note,
        7,
        "prompts/get",
        json!({"name": "skill", "arguments": "task"}),
    );
    assert_eq!(bad_envelope["error"]["code"], -32602);
}

#[test]
fn folders_tool_and_folder_arguments_guide_note_placement() {
    let env = setup();
    let note = &env.note;
    let initial = call(note, 1, READ_ONLY, "vein_folders", json!({}));
    assert_eq!(tool_result(&initial)["isError"], false);
    let listing = &tool_result(&initial)["structuredContent"];
    assert_eq!(listing["default_folder"], "草稿");
    let names: Vec<&str> = listing["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|folder| folder["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["原则", "工作方式", "项目", "草稿"]);
    let listing_text = tool_result(&initial)["content"][0]["text"]
        .as_str()
        .unwrap();
    assert!(listing_text.contains("默认") || listing_text.contains("default_folder"));
    assert!(listing_text.contains("草稿"));

    let created = call(
        note,
        2,
        FULL,
        "vein_create",
        json!({
            "title": "Rust 异步取消",
            "body": "## 结论\n\n取消是协作式的。",
            "folder": "Rust 异步",
            "tags": ["rust"]
        }),
    );
    let created_result = tool_result(&created);
    assert_eq!(created_result["isError"], false, "{created_result}");
    let created_note = created_result["structuredContent"].clone();
    assert_eq!(created_note["folder"], "Rust 异步");
    assert_eq!(created_note["metadata"]["folder"], "Rust 异步");
    assert!(created_note["path"].as_str().unwrap().starts_with("notes/"));
    let id = created_note["id"].as_str().unwrap().to_string();
    let rev = created_note["revision"].as_str().unwrap().to_string();

    let after = call(note, 3, READ_ONLY, "vein_folders", json!({}));
    let listing = &tool_result(&after)["structuredContent"];
    let names: Vec<&str> = listing["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|folder| folder["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["原则", "工作方式", "项目", "草稿", "Rust 异步"]);
    let custom = listing["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["name"] == "Rust 异步")
        .unwrap();
    assert_eq!(custom["note_count"], 1);
    assert_eq!(custom["built_in"], false);

    let read = call(note, 4, READ_ONLY, "vein_read", json!({"id": id}));
    assert_eq!(
        tool_result(&read)["structuredContent"]["folder"],
        "Rust 异步"
    );
    assert!(
        tool_result(&read)["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("folder: Rust 异步")
    );

    let moved = call(
        note,
        5,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "folder": "项目"}),
    );
    let moved_result = tool_result(&moved);
    assert_eq!(moved_result["isError"], false, "{moved_result}");
    assert_eq!(moved_result["structuredContent"]["folder"], "项目");
    assert_eq!(
        moved_result["structuredContent"]["metadata"]["folder"],
        "项目"
    );
    let rev2 = moved_result["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();

    let invalid = call(
        note,
        6,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev2, "folder": "bad/name"}),
    );
    assert_eq!(tool_result(&invalid)["isError"], true);
    assert_eq!(
        tool_result(&invalid)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );

    let cleared = call(
        note,
        7,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev2, "folder": null}),
    );
    let cleared_result = &tool_result(&cleared)["structuredContent"];
    assert_eq!(cleared_result["metadata"]["folder"], Value::Null);
    assert_eq!(cleared_result["folder"], "草稿");
    let rev3 = cleared_result["revision"].as_str().unwrap().to_string();
    assert_ne!(rev3, rev2);
}

#[test]
fn folders_tool_lists_persisted_empty_folders_and_degrades_on_a_corrupt_file() {
    let env = setup();
    let note = &env.note;

    // Persisted custom folders are visible through vein_folders immediately,
    // even while empty, even in read-only mode.
    note.create_folder("读书笔记").unwrap();
    let listed = call(note, 1, READ_ONLY, "vein_folders", json!({}));
    assert_eq!(tool_result(&listed)["isError"], false);
    let listing = &tool_result(&listed)["structuredContent"];
    let folders = listing["folders"].as_array().unwrap();
    let empty = folders
        .iter()
        .find(|folder| folder["name"] == "读书笔记")
        .expect("persisted empty folder is listed");
    assert_eq!(empty["note_count"], 0);
    assert_eq!(empty["built_in"], false);
    assert!(listing.get("warnings").is_none(), "{listing}");
    let text = tool_result(&listed)["content"][0]["text"].as_str().unwrap();
    assert!(
        text.contains("读书笔记 | note_count=0 | built_in=false"),
        "{text}"
    );

    // A note in the folder raises the count; deleting the persisted record
    // does not touch the note, and moving it away lets a note-only folder go.
    let created = call(
        note,
        2,
        FULL,
        "vein_create",
        json!({
            "title": "读书笔记第一篇",
            "body": "## 正文\n\n内容",
            "folder": "读书笔记"
        }),
    );
    let created_result = tool_result(&created);
    assert_eq!(created_result["isError"], false, "{created_result}");
    let id = created_result["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let rev = created_result["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_string();
    let with_note = call(note, 3, READ_ONLY, "vein_folders", json!({}));
    let listing = &tool_result(&with_note)["structuredContent"];
    let folder = listing["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["name"] == "读书笔记")
        .unwrap();
    assert_eq!(folder["note_count"], 1);

    note.delete_folder("读书笔记").unwrap();
    let after_delete = call(note, 4, READ_ONLY, "vein_folders", json!({}));
    let listing = &tool_result(&after_delete)["structuredContent"];
    let folder = listing["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["name"] == "读书笔记")
        .unwrap();
    assert_eq!(folder["note_count"], 1);
    assert_eq!(folder["built_in"], false);

    let moved = call(
        note,
        5,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "folder": "项目"}),
    );
    assert_eq!(
        tool_result(&moved)["isError"],
        false,
        "{}",
        tool_result(&moved)
    );
    let after_move = call(note, 6, READ_ONLY, "vein_folders", json!({}));
    let listing = &tool_result(&after_move)["structuredContent"];
    assert!(
        listing["folders"]
            .as_array()
            .unwrap()
            .iter()
            .all(|folder| folder["name"] != "读书笔记")
    );

    // A damaged folders.toml never fails vein_folders: persisted records are
    // skipped and the listing carries a warning instead.
    std::fs::write(
        note.vault_root.join(".vein").join("folders.toml"),
        "folders = [\n",
    )
    .unwrap();
    let degraded = call(note, 7, READ_ONLY, "vein_folders", json!({}));
    assert_eq!(
        tool_result(&degraded)["isError"],
        false,
        "{}",
        tool_result(&degraded)
    );
    let listing = &tool_result(&degraded)["structuredContent"];
    let names: Vec<&str> = listing["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|folder| folder["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"项目"), "{names:?}");
    let warnings = listing["warnings"].as_array().expect("warning is reported");
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(
        warnings[0].as_str().unwrap().contains("folders.toml"),
        "{warnings:?}"
    );
}

#[test]
fn note_bodies_reject_h1_titles_and_frontmatter() {
    let env = setup();
    let note = &env.note;
    let h1 = call(
        note,
        1,
        FULL,
        "vein_create",
        json!({
            "title": "Rust 所有权",
            "body": "# Rust 所有权\n\n## 要点\n\n内容"
        }),
    );
    let result = tool_result(&h1);
    assert_eq!(result["isError"], true);
    let error = &result["structuredContent"]["error"];
    assert_eq!(error["code"], "INVALID_INPUT");
    let message = error["message"].as_str().unwrap();
    assert!(message.contains("level-1"));
    assert!(message.contains("# Rust 所有权"));
    // Nothing was written.
    let search = call(
        note,
        2,
        READ_ONLY,
        "vein_search",
        json!({"query": "Rust 所有权", "include_untrusted": true}),
    );
    assert_eq!(
        tool_result(&search)["structuredContent"]["total_matches"],
        0
    );

    // Setext level-1 headings are caught as well, while a horizontal rule is not.
    let setext = call(
        note,
        20,
        FULL,
        "vein_create",
        json!({"title": "Setext", "body": "Setext 标题\n=====\n\n正文"}),
    );
    assert_eq!(
        tool_result(&setext)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    let horizontal_rule = call(
        note,
        21,
        FULL,
        "vein_create",
        json!({"title": "Rule Note", "body": "## 正文\n\n段落\n\n---\n\n下一段"}),
    );
    assert_eq!(
        tool_result(&horizontal_rule)["isError"],
        false,
        "{}",
        tool_result(&horizontal_rule)
    );

    // Nested H1s in blockquotes and list items are still H1s.
    for (id, nested_body) in [
        (22, "> # Quote Title\n\n正文"),
        (23, "- # List Title\n\n正文"),
        (24, "1. # Ordered Title\n\n正文"),
    ] {
        let nested = call(
            note,
            id,
            FULL,
            "vein_create",
            json!({"title": "Nested", "body": nested_body}),
        );
        assert_eq!(
            tool_result(&nested)["structuredContent"]["error"]["code"],
            "INVALID_INPUT",
            "{nested_body}"
        );
    }
    // Indented code, HTML comments, reference definitions and thematic breaks
    // followed by `===` are not setext H1 paragraphs. Horizontal rules around
    // prose are not misread as YAML frontmatter either.
    for (id, safe_body) in [
        (25, "    code()\n===\n\n正文"),
        (26, "[x]: https://example.com\n===\n\n正文"),
        (27, "<!--\n# not a heading\n-->\n\n## 正文"),
        (28, "***\n===\n\n## 正文"),
        (29, "---\n\nintro\n\n---\n"),
    ] {
        let safe = call(
            note,
            id,
            FULL,
            "vein_create",
            json!({"title": "Safe Body", "body": safe_body}),
        );
        assert_eq!(
            tool_result(&safe)["isError"],
            false,
            "{safe_body}: {}",
            tool_result(&safe)
        );
    }

    // Fenced code comments and ordinary section headings are not H1 headings.
    let ok = call(
        note,
        3,
        FULL,
        "vein_create",
        json!({
            "title": "Rust 所有权",
            "body": "## 要点\n\n```sh\n# install toolchain\nrustup install stable\n```\n\n~~~\n# not a heading either\n~~~\n\n### 细节\n\n正文"
        }),
    );
    let ok_result = tool_result(&ok);
    assert_eq!(ok_result["isError"], false, "{ok_result}");
    let created = ok_result["structuredContent"].clone();
    let id = created["id"].as_str().unwrap().to_string();
    let rev = created["revision"].as_str().unwrap().to_string();

    // Both whole-body replacement and append reject level-1 headings.
    let bad_body = call(
        note,
        4,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "body": "# Rust 所有权\n\n内容"}),
    );
    assert_eq!(
        tool_result(&bad_body)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    let bad_append = call(
        note,
        5,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "# 另一个标题\n\n内容"}),
    );
    assert_eq!(
        tool_result(&bad_append)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    let read = call(note, 6, READ_ONLY, "vein_read", json!({"id": id}));
    assert_eq!(tool_result(&read)["structuredContent"]["revision"], rev);

    // YAML frontmatter inside the body is rejected on create and update.
    let frontmatter = call(
        note,
        7,
        FULL,
        "vein_create",
        json!({"title": "FM Note", "body": "---\ntitle: FM Note\n---\n\n正文"}),
    );
    assert_eq!(
        tool_result(&frontmatter)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    let frontmatter_update = call(
        note,
        8,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "body": "---\ntitle: x\n---\n\n正文"}),
    );
    assert_eq!(
        tool_result(&frontmatter_update)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );

    // A normal H2 append still works.
    let good_update = call(
        note,
        9,
        FULL,
        "vein_update",
        json!({"id": id, "expected_revision": rev, "append": "## 补充\n\n- 一项"}),
    );
    assert_eq!(
        tool_result(&good_update)["isError"],
        false,
        "{}",
        tool_result(&good_update)
    );
}

fn call_with_access(
    note: &NoteService,
    access: McpAccess,
    id: u64,
    name: &str,
    arguments: Value,
) -> Value {
    let message = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": arguments }
    });
    raw_handle_message(
        note,
        access.clone(),
        &serde_json::to_string(&message).unwrap(),
    )
    .expect("tool call must receive a response")
}

#[test]
fn delete_requires_explicit_capability_and_a_matching_preview_token() {
    let env = setup();
    let note = &env.note;
    let created = call(
        note,
        1,
        FULL,
        "vein_create",
        json!({"title": "Delete guard", "body": "## 正文\n\n保留内容"}),
    );
    let created = tool_result(&created)["structuredContent"].clone();
    let id = created["id"].as_str().unwrap().to_string();
    let rev = created["revision"].as_str().unwrap().to_string();

    // Create + modify without delete still denies both delete tools, and names
    // the missing independent permission and the granted set.
    let no_delete = McpAccess::new(CREATE_MODIFY);
    let denied_preview = call_with_access(
        note,
        no_delete.clone(),
        2,
        "vein_delete_preview",
        json!({"id": id}),
    );
    assert_permission_denied(
        tool_result(&denied_preview),
        "vein_delete_preview",
        "delete",
        &["create", "modify"],
    );
    let denied_delete = call_with_access(
        note,
        no_delete.clone(),
        2,
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "denied-delete",
            "preview_token": "dp1.9999999999.deadbeef"
        }),
    );
    assert_permission_denied(
        tool_result(&denied_delete),
        "vein_delete",
        "delete",
        &["create", "modify"],
    );
    // No permissions at all also rejects deletion; delete is not implied by
    // any other permission.
    let read_only = McpAccess::read_only();
    let denied_read_only =
        call_with_access(note, read_only, 2, "vein_delete_preview", json!({"id": id}));
    assert_permission_denied(
        tool_result(&denied_read_only),
        "vein_delete_preview",
        "delete",
        &[],
    );

    // Delete-only access permits both preview and permanent deletion without
    // create or modify.
    let allowed = McpAccess::new(DELETE_ONLY);
    let preview = call_with_access(
        note,
        allowed.clone(),
        3,
        "vein_delete_preview",
        json!({"id": id}),
    );
    let preview_result = tool_result(&preview);
    assert_eq!(preview_result["isError"], false, "{preview_result}");
    let preview = preview_result["structuredContent"].clone();
    let token = preview["preview_token"].as_str().unwrap().to_string();
    assert!(token.starts_with("dp1."));
    assert!(preview["expires_at"].as_str().is_some());
    assert_eq!(preview["permanent"], true);
    assert_eq!(preview["recoverable"], false);
    assert_eq!(preview["attachments_deleted"], false);
    assert_eq!(preview["target"]["id"], id);
    assert_eq!(preview["target"]["title"], "Delete guard");
    assert_eq!(preview["target"]["path"], created["path"]);
    assert_eq!(preview["target"]["revision"], rev);
    assert!(
        preview["confirmation_text"]
            .as_str()
            .unwrap()
            .contains("确认删除《Delete guard》")
    );
    let preview_text = preview_result["content"][0]["text"].as_str().unwrap();
    assert!(preview_text.contains("删除预览"));
    assert!(preview_text.contains("不代表人工同意"));

    // Missing preview_token is rejected by argument validation.
    let missing = call_with_access(
        note,
        allowed.clone(),
        4,
        "vein_delete",
        json!({"id": id, "expected_revision": rev, "idempotency_key": "del-1"}),
    );
    assert_eq!(tool_result(&missing)["isError"], true);
    assert_eq!(
        tool_result(&missing)["structuredContent"]["error"]["code"],
        "INVALID_INPUT"
    );
    assert_eq!(
        tool_result(&missing)["structuredContent"]["error"]["field"],
        "preview_token"
    );

    // Malformed/expired-looking tokens and tokens bound to a different
    // revision are rejected with a field-specific hint.
    for bad_token in ["not-a-token", "dp1.1.deadbeef"] {
        let bad = call_with_access(
            note,
            allowed.clone(),
            5,
            "vein_delete",
            json!({
                "id": id,
                "expected_revision": rev,
                "idempotency_key": "del-1",
                "preview_token": bad_token
            }),
        );
        let error = &tool_result(&bad)["structuredContent"]["error"];
        assert_eq!(error["code"], "INVALID_INPUT");
        assert_eq!(error["field"], "preview_token");
        assert_eq!(error["retryable"], false);
        assert!(
            error["hint"]
                .as_str()
                .unwrap()
                .contains("vein_delete_preview")
        );
    }
    let mismatched = call_with_access(
        note,
        allowed.clone(),
        5,
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": "blake3:not-the-previewed-revision",
            "idempotency_key": "del-1",
            "preview_token": token
        }),
    );
    let error = &tool_result(&mismatched)["structuredContent"]["error"];
    assert_eq!(error["code"], "INVALID_INPUT");
    assert_eq!(error["field"], "preview_token");
    assert!(
        error["hint"]
            .as_str()
            .unwrap()
            .contains("重新调用 vein_delete_preview")
    );

    // None of the rejected attempts deleted the note.
    let still_there = call(note, 6, READ_ONLY, "vein_read", json!({"id": id}));
    assert_eq!(tool_result(&still_there)["isError"], false);

    let deleted = call_with_access(
        note,
        allowed.clone(),
        7,
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "del-1",
            "preview_token": token
        }),
    );
    let deleted_result = tool_result(&deleted);
    assert_eq!(deleted_result["isError"], false, "{deleted_result}");
    let deleted = deleted_result["structuredContent"].clone();
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["already_deleted"], false);
    assert_eq!(deleted["revision_before"], rev);
    let receipt = &deleted["receipt"];
    assert_eq!(receipt["tool"], "vein_delete");
    assert_eq!(receipt["changed"], json!(["deleted"]));
    assert_eq!(receipt["target"]["title"], "Delete guard");
    assert_eq!(receipt["revision_before"], rev);
    assert!(receipt.get("revision_after").is_none());
    assert!(receipt["summary"].as_str().unwrap().contains("已永久删除"));
    assert!(receipt["summary"].as_str().unwrap().contains("不可恢复"));

    // A lost-response retry with the same idempotency key and still-valid
    // preview token succeeds and reports an idempotent replay.
    let replay = call_with_access(
        note,
        allowed.clone(),
        8,
        "vein_delete",
        json!({
            "id": id,
            "expected_revision": rev,
            "idempotency_key": "del-1",
            "preview_token": token
        }),
    );
    let replay_result = tool_result(&replay);
    assert_eq!(replay_result["isError"], false, "{replay_result}");
    assert_eq!(replay_result["structuredContent"]["already_deleted"], true);
    assert!(
        replay_result["structuredContent"]["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("幂等重放")
    );

    let preview_gone = call_with_access(
        note,
        allowed.clone(),
        9,
        "vein_delete_preview",
        json!({"id": id}),
    );
    let gone_error = &tool_result(&preview_gone)["structuredContent"]["error"];
    assert_eq!(gone_error["code"], "NOT_FOUND");
    assert!(gone_error["hint"].as_str().is_some());
}

#[test]
fn write_tools_attach_uniform_receipts_without_leaking_lease_tokens() {
    let env = setup();
    let note = &env.note;
    let write = FULL;
    let created = call(
        note,
        1,
        write,
        "vein_create",
        json!({
            "title": "Receipt note",
            "summary": "回执测试",
            "tags": ["receipt"],
            "body": "## 正文\n\n初始内容"
        }),
    );
    let created_result = tool_result(&created)["structuredContent"].clone();
    assert_eq!(created_result["receipt"]["tool"], "vein_create");
    assert_eq!(created_result["receipt"]["ok"], true);
    assert_eq!(created_result["receipt"]["changed"], json!(["created"]));
    assert_eq!(
        created_result["receipt"]["target"]["id"],
        created_result["id"]
    );
    assert_eq!(created_result["receipt"]["target"]["title"], "Receipt note");
    assert_eq!(
        created_result["receipt"]["revision_after"],
        created_result["revision"]
    );
    assert_eq!(created_result["receipt"]["state"]["trust"], "untrusted");
    assert_eq!(created_result["receipt"]["state"]["verified"], false);
    assert_eq!(created_result["receipt"]["state"]["status"], "active");
    assert!(
        created_result["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("已新建")
    );
    assert!(
        created_result["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("未核实")
    );
    let id = created_result["id"].as_str().unwrap().to_string();
    let mut rev = created_result["revision"].as_str().unwrap().to_string();

    let updated = tool_call_result(
        &call(
            note,
            2,
            write,
            "vein_update",
            json!({
                "id": id,
                "expected_revision": rev,
                "append": "## 追加\n\n补充内容"
            }),
        ),
        "vein_update",
    );
    assert_eq!(updated["receipt"]["changed"], json!(["append"]));
    assert_eq!(updated["receipt"]["revision_before"], rev);
    assert_eq!(updated["receipt"]["revision_after"], updated["revision"]);
    assert!(
        updated["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("字段：append")
    );
    assert_eq!(updated["receipt"]["state"]["trust"], "untrusted");
    rev = updated["revision"].as_str().unwrap().to_string();

    // A title-only update implicitly preserves the old title as an alias so
    // legacy [[title]] wikilinks keep resolving; the receipt must disclose it.
    let retitled = tool_call_result(
        &call(
            note,
            2,
            write,
            "vein_update",
            json!({
                "id": id,
                "expected_revision": rev,
                "title": "Receipt renamed"
            }),
        ),
        "vein_update",
    );
    assert_eq!(
        retitled["receipt"]["changed"],
        json!(["title", "aliases"]),
        "implicit old-title alias preservation must appear in changed"
    );
    assert_eq!(retitled["title"], "Receipt renamed");
    assert_eq!(retitled["metadata"]["aliases"], json!(["Receipt note"]));
    rev = retitled["revision"].as_str().unwrap().to_string();

    let verified = tool_call_result(
        &call(
            note,
            3,
            write,
            "vein_verify",
            json!({
                "id": id,
                "expected_revision": rev,
                "verification_basis": "核对回执测试样例"
            }),
        ),
        "vein_verify",
    );
    assert_eq!(verified["receipt"]["changed"], json!(["verification"]));
    assert_eq!(verified["receipt"]["state"]["verified"], true);
    assert_eq!(verified["receipt"]["state"]["trust"], "untrusted");
    assert!(
        verified["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("信任状态未改变")
    );
    assert!(
        verified["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("核对回执测试样例")
    );
    assert_eq!(verified["receipt"]["revision_before"], rev);
    rev = verified["revision"].as_str().unwrap().to_string();

    let trusted = tool_call_result(
        &call(
            note,
            4,
            write,
            "vein_trust",
            json!({
                "id": id,
                "expected_revision": rev,
                "trusted": true,
                "basis": "回执测试评审依据"
            }),
        ),
        "vein_trust",
    );
    assert_eq!(trusted["receipt"]["tool"], "vein_trust");
    assert_eq!(trusted["receipt"]["changed"], json!(["trust"]));
    assert_eq!(trusted["receipt"]["state"]["trust"], "trusted");
    assert!(
        trusted["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("已设置信任评审")
    );
    rev = trusted["revision"].as_str().unwrap().to_string();

    let moved = tool_call_result(
        &call(
            note,
            5,
            write,
            "vein_move",
            json!({
                "id": id,
                "expected_revision": rev,
                "new_path": "notes/receipt-note-moved.md"
            }),
        ),
        "vein_move",
    );
    assert_eq!(moved["receipt"]["changed"], json!(["path", "backlinks"]));
    assert_eq!(
        moved["receipt"]["target"]["path"],
        "notes/receipt-note-moved.md"
    );
    assert_eq!(moved["receipt"]["revision_after"], rev);
    assert!(
        moved["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("入站链接")
    );

    let grant = tool_call_result(
        &call(
            note,
            6,
            write,
            "vein_lease",
            json!({"action": "acquire", "id": id, "ttl_seconds": 60}),
        ),
        "vein_lease",
    );
    let token = grant["token"].as_str().unwrap().to_string();
    assert_eq!(grant["receipt"]["changed"], json!(["acquire"]));
    assert!(
        grant["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains("任务租约")
    );
    assert!(
        !grant["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains(&token),
        "receipt summary leaked lease token"
    );
    let released = tool_call_result(
        &call(
            note,
            7,
            write,
            "vein_lease",
            json!({"action": "release", "id": id, "lease_token": token}),
        ),
        "vein_lease",
    );
    assert_eq!(released["receipt"]["changed"], json!(["release"]));
    assert!(
        !released["receipt"]["summary"]
            .as_str()
            .unwrap()
            .contains(&token)
    );
}

fn tool_call_result(response: &Value, tool: &str) -> Value {
    let result = tool_result(response);
    assert_eq!(result["isError"], false, "{tool}: {result}");
    result["structuredContent"].clone()
}

#[test]
fn unknown_arguments_are_rejected_with_field_details() {
    let env = setup();
    let note = &env.note;
    let typo = call(
        note,
        1,
        FULL,
        "vein_search",
        json!({"query": "anything", "titel": "typo"}),
    );
    let result = tool_result(&typo);
    assert_eq!(result["isError"], true);
    let error = &result["structuredContent"]["error"];
    assert_eq!(error["code"], "INVALID_INPUT");
    assert_eq!(error["field"], "titel");
    assert_eq!(error["details"]["unknown_arguments"], json!(["titel"]));
    assert_eq!(error["retryable"], false);
    assert!(error["hint"].as_str().is_some());
    assert!(
        result["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("titel")
    );

    let both = call(
        note,
        2,
        FULL,
        "vein_read",
        json!({"id": "x", "path": "notes/x.md"}),
    );
    let error = &tool_result(&both)["structuredContent"]["error"];
    assert_eq!(error["code"], "INVALID_INPUT");
    assert_eq!(error["field"], "id/path");

    let create = tool_result(&call(
        note,
        3,
        FULL,
        "vein_create",
        json!({"title": "Typo test", "body": "## 正文", "extra": true}),
    ))["structuredContent"]
        .clone();
    assert!(create["path"].is_null());
    let error = &create["error"];
    assert_eq!(error["code"], "INVALID_INPUT");
    assert_eq!(error["field"], "extra");

    let lease_error = call(
        note,
        4,
        FULL,
        "vein_lease",
        json!({"action": "renew", "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV"}),
    );
    let error = &tool_result(&lease_error)["structuredContent"]["error"];
    assert_eq!(error["code"], "INVALID_INPUT");
    assert_eq!(error["field"], "lease_token");
    assert!(error["hint"].as_str().is_some());
}

#[test]
fn trust_requires_explicit_boolean_and_bad_preview_token_types_are_actionable() {
    let env = setup();
    let note = &env.note;
    let created = tool_result(&call(
        note,
        1,
        FULL,
        "vein_create",
        json!({"title": "Trust guard", "body": "## 正文\n\n内容"}),
    ))["structuredContent"]
        .clone();
    let id = created["id"].as_str().unwrap().to_string();
    let rev = created["revision"].as_str().unwrap().to_string();

    // Omitting `trusted` must never silently fall back to false (revoke).
    for arguments in [
        json!({"id": id, "expected_revision": rev}),
        json!({"id": id, "expected_revision": rev, "trusted": "yes"}),
        json!({"id": id, "expected_revision": rev, "trusted": null}),
    ] {
        let rejected = call(note, 2, FULL, "vein_trust", arguments);
        let result = tool_result(&rejected);
        assert_eq!(result["isError"], true);
        let error = &result["structuredContent"]["error"];
        assert_eq!(error["code"], "INVALID_INPUT");
        assert_eq!(error["field"], "trusted");
        assert!(error["hint"].as_str().is_some());
    }

    let trusted = tool_result(&call(
        note,
        3,
        FULL,
        "vein_trust",
        json!({"id": id, "expected_revision": rev, "trusted": true, "basis": "测试评审"}),
    ))["structuredContent"]
        .clone();
    assert_eq!(trusted["trust"]["effective"], "trusted");
    let trusted_rev = trusted["revision"].as_str().unwrap().to_string();

    // Missing `trusted` again must reject without clearing the existing review.
    let rejected = call(
        note,
        4,
        FULL,
        "vein_trust",
        json!({"id": id, "expected_revision": trusted_rev}),
    );
    assert_eq!(
        tool_result(&rejected)["structuredContent"]["error"]["field"],
        "trusted"
    );
    let read =
        tool_result(&call(note, 5, READ_ONLY, "vein_read", json!({"id": id})))["structuredContent"]
            .clone();
    assert_eq!(read["trust"]["effective"], "trusted");
    assert_eq!(read["revision"], trusted_rev);

    let preview = tool_result(&call(
        note,
        6,
        FULL,
        "vein_delete_preview",
        json!({"id": id}),
    ))["structuredContent"]
        .clone();
    let preview_rev = preview["target"]["revision"].as_str().unwrap().to_string();
    for bad_preview_token in [Value::Null, json!(42), json!("")] {
        let rejected = call(
            note,
            7,
            FULL,
            "vein_delete",
            json!({
                "id": id,
                "expected_revision": preview_rev,
                "idempotency_key": "del-null-token",
                "preview_token": bad_preview_token
            }),
        );
        let result = tool_result(&rejected);
        assert_eq!(result["isError"], true);
        let error = &result["structuredContent"]["error"];
        assert_eq!(error["code"], "INVALID_INPUT");
        assert_eq!(error["field"], "preview_token");
        assert!(error["retryable"] == false);
        assert!(
            error["hint"]
                .as_str()
                .unwrap()
                .contains("vein_delete_preview")
        );
    }
    let still_there = call(note, 8, READ_ONLY, "vein_read", json!({"id": id}));
    assert_eq!(tool_result(&still_there)["isError"], false);
}

#[test]
fn busy_lock_failure_is_retried_and_then_succeeds() {
    let mut env = setup();
    env.note.config.lock_timeout_ms = 30;
    let vault = env.note.vault_root.clone();
    let (ready_tx, ready_rx) = mpsc::channel();
    let holder = thread::spawn(move || {
        let _guard = VaultLock::acquire(&vault, 1_000).unwrap();
        ready_tx.send(()).unwrap();
        thread::sleep(Duration::from_millis(80));
    });
    ready_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("holder must acquire the lock");
    let started = Instant::now();
    let response = call(
        &env.note,
        1,
        FULL,
        "vein_create",
        json!({"title": "Retry after busy", "body": "retry after busy"}),
    );
    holder.join().unwrap();
    let result = tool_result(&response);
    assert_eq!(result["isError"], false, "{result}");
    assert_eq!(result["structuredContent"]["created"], true);
    assert!(
        started.elapsed() >= Duration::from_millis(25),
        "the retry path must first observe the held lock: {:?}",
        started.elapsed()
    );
}

#[test]
fn busy_retries_are_bounded_and_return_the_retryable_error() {
    let mut env = setup();
    env.note.config.lock_timeout_ms = 15;
    let vault = env.note.vault_root.clone();
    let (ready_tx, ready_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let holder = thread::spawn(move || {
        let _guard = VaultLock::acquire(&vault, 1_000).unwrap();
        ready_tx.send(()).unwrap();
        let _ = release_rx.recv_timeout(Duration::from_secs(2));
    });
    ready_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("holder must acquire the lock");
    let started = Instant::now();
    let response = call(
        &env.note,
        2,
        FULL,
        "vein_create",
        json!({"title": "Still busy", "body": "still busy"}),
    );
    let elapsed = started.elapsed();
    release_tx.send(()).unwrap();
    holder.join().unwrap();
    let result = tool_result(&response);
    assert_eq!(result["isError"], true, "{result}");
    assert_eq!(result["structuredContent"]["error"]["code"], "BUSY");
    // Three 15ms lock attempts plus two retry sleeps are always longer than
    // one attempt, while the retry loop still terminates promptly.
    assert!(elapsed >= Duration::from_millis(45), "elapsed {elapsed:?}");
    assert!(
        elapsed < Duration::from_secs(2),
        "retries did not terminate: {elapsed:?}"
    );
}
