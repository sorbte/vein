//! Real TCP integration tests for the hosted MCP HTTP/HTTPS services: start/stop,
//! independent endpoints, bearer auth, the three write modes, restart, failure
//! rollback and port release after `shutdown`.

mod common;

use std::net::TcpListener;
use std::time::Duration;

use common::*;
use serde_json::Value;
use vein_core::config::{McpPermissions, McpWriteMode};
use vein_runtime::{DesktopSettings, HttpRuntimeStatus, RuntimeEvent};

fn wait_for_event(
    runtime: &mut vein_runtime::DesktopRuntime,
    mut predicate: impl FnMut(&RuntimeEvent) -> bool,
    timeout: Duration,
) -> Option<RuntimeEvent> {
    let start = std::time::Instant::now();
    loop {
        let events = runtime.poll_events();
        if let Some(event) = events.into_iter().find(|event| predicate(event)) {
            return Some(event);
        }
        if start.elapsed() >= timeout {
            return None;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn tool_response(addr: &str, token: &str, payload: &Value) -> Value {
    let (code, body) = post_mcp(addr, Some(token), payload).unwrap();
    assert_eq!(code, 200, "{body}");
    serde_json::from_str(&body)
        .unwrap_or_else(|err| panic!("invalid JSON response ({err}): {body}"))
}

fn assert_permission_denied(response: &Value, required: &str) {
    assert_eq!(response["result"]["isError"], true, "{response}");
    let error = &response["result"]["structuredContent"]["error"];
    assert_eq!(error["code"], "READ_ONLY", "{response}");
    assert_eq!(
        error["details"]["reason"], "permission_disabled",
        "{response}"
    );
    assert_eq!(
        error["details"]["required_permission"], required,
        "{response}"
    );
}

#[test]
fn http_serves_readonly_then_create_only_then_write_then_releases_port_on_disable_and_shutdown() {
    let env = TestEnv::new();
    let port = free_port();
    let addr = format!("127.0.0.1:{port}");
    let mut runtime = env.runtime();

    let mut settings = http_enabled(port, "token-A", McpPermissions::NONE);
    runtime.update_settings(settings.clone()).unwrap();
    let status = runtime.http_status();
    assert!(status.running, "{status:?}");
    assert_eq!(status.scheme.as_deref(), Some("http"));
    assert_eq!(status.bound_addr.as_deref(), Some(addr.as_str()));
    assert_eq!(status.error, None);
    assert!(
        wait_for_event(
            &mut runtime,
            |event| matches!(event, RuntimeEvent::HttpStatusChanged(s) if s.running && s.bound_addr.as_deref() == Some(addr.as_str())),
            Duration::from_secs(2),
        )
        .is_some(),
        "HttpStatusChanged(running) event expected"
    );

    // No token / wrong token: rejected before reaching tools.
    let payload = create_payload("HTTP note", "body from http");
    let (code, _) = post_mcp(&addr, None, &payload).unwrap();
    assert_eq!(code, 401);
    let (code, _) = post_mcp(&addr, Some("wrong-token"), &payload).unwrap();
    assert_eq!(code, 401);

    // Correct token while read-only: vein_create is refused.
    let (code, body) = post_mcp(&addr, Some("token-A"), &payload).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_permission_denied(&response, "create");
    let vault_text: String = env
        .vault_snapshot()
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        !vault_text.contains("HTTP note"),
        "read-only must not create the note"
    );

    // Create-only: creation succeeds, updates are still refused by the same
    // listener without changing port or token.
    settings
        .http
        .set_permissions(McpPermissions::new(true, false, false));
    runtime.update_settings(settings.clone()).unwrap();
    let status = runtime.http_status();
    assert!(status.running, "{status:?}");
    assert_eq!(status.bound_addr.as_deref(), Some(addr.as_str()));
    assert_eq!(status.error, None);
    let create_only_payload = create_payload("HTTP create-only note", "created with create-only");
    let (code, body) = post_mcp(&addr, Some("token-A"), &create_only_payload).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_ne!(response["result"]["isError"], true, "{response}");
    let created_id = response["result"]["structuredContent"]["id"]
        .as_str()
        .expect("created id")
        .to_string();
    let created_revision = response["result"]["structuredContent"]["revision"]
        .as_str()
        .expect("created revision")
        .to_string();
    let update_payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "vein_update",
            "arguments": {
                "id": created_id,
                "expected_revision": created_revision,
                "append": "updated over http"
            }
        }
    });
    let (code, body) = post_mcp(&addr, Some("token-A"), &update_payload).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_permission_denied(&response, "modify");
    let vault_text: String = env
        .vault_snapshot()
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        vault_text.contains("HTTP create-only note"),
        "create-only must create the note"
    );
    assert!(
        !vault_text.contains("updated over http"),
        "create-only must not update existing notes"
    );

    // Rotate the token and enable writes: same port must be re-bound and only
    // the new token accepted. This also exercises restart-on-launch-spec-change.
    settings.http.bearer_token = Some("token-B".into());
    settings
        .http
        .set_permissions(McpPermissions::new(true, true, false));
    runtime.update_settings(settings.clone()).unwrap();
    let rotated = runtime.http_status();
    assert!(rotated.running, "{rotated:?}");
    assert_eq!(rotated.bound_addr.as_deref(), Some(addr.as_str()));
    assert_eq!(rotated.error, None);

    let (code, _) = post_mcp(&addr, Some("token-A"), &payload).unwrap();
    assert_eq!(code, 401, "old token rejected after rotation");
    let (code, body) = post_mcp(&addr, Some("token-B"), &payload).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_ne!(response["result"]["isError"], true, "{response}");
    let vault_text: String = env
        .vault_snapshot()
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        vault_text.contains("HTTP note"),
        "write-enabled create succeeds over HTTP"
    );
    assert!(vault_text.contains("body from http"));
    // Full read-write may also update the note created under create-only.
    let (code, body) = post_mcp(&addr, Some("token-B"), &update_payload).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_ne!(response["result"]["isError"], true, "{response}");
    let vault_text: String = env
        .vault_snapshot()
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        vault_text.contains("updated over http"),
        "read-write must update existing notes"
    );

    // UI-only changes do not stop the running server.
    let mut ui_only = settings.clone();
    ui_only.ui.graph_show_broken = false;
    runtime.update_settings(ui_only).unwrap();
    assert!(runtime.http_status().running);
    let (code, _) = post_mcp(&addr, Some("token-B"), &payload).unwrap();
    assert_eq!(code, 200);

    // Disabling stops the server, blocks until the port is released and emits
    // a status event.
    runtime.update_settings(DesktopSettings::default()).unwrap();
    assert_eq!(runtime.http_status(), HttpRuntimeStatus::stopped());
    assert_connection_refused(&addr);
    let probe = TcpListener::bind(&addr);
    assert!(probe.is_ok(), "port released after disable: {probe:?}");
    drop(probe);
    assert!(
        wait_for_event(
            &mut runtime,
            |event| matches!(event, RuntimeEvent::HttpStatusChanged(s) if !s.running && s.error.is_none()),
            Duration::from_secs(2),
        )
        .is_some()
    );

    // Re-enabling on the same port works after the release.
    runtime.update_settings(settings.clone()).unwrap();
    assert!(runtime.http_status().running);
    let (code, _) = post_mcp(&addr, Some("token-B"), &payload).unwrap();
    assert_eq!(code, 200);

    // Shutdown stops HTTP and is idempotent.
    runtime.shutdown();
    runtime.shutdown();
    assert_eq!(runtime.http_status(), HttpRuntimeStatus::stopped());
    assert_connection_refused(&addr);
    let probe = TcpListener::bind(&addr);
    assert!(probe.is_ok(), "port released after shutdown: {probe:?}");
    drop(probe);
}

#[test]
fn http_and_https_run_independently_with_own_tokens_modes_and_auto_self_signed_tls() {
    let env = TestEnv::new();
    let http_port = free_port();
    let https_port = free_port();
    let http_addr = format!("127.0.0.1:{http_port}");
    let https_addr = format!("127.0.0.1:{https_port}");
    let mut runtime = env.runtime();
    let mut settings = http_enabled(
        http_port,
        "http-token",
        McpPermissions::new(true, false, false),
    );
    settings.https = https_enabled(https_port, "https-token", McpPermissions::NONE);

    runtime.update_settings(settings.clone()).unwrap();
    let effective = runtime.settings().clone();
    assert!(effective.https.tls_auto_generated);
    let cert_pem = effective
        .https
        .tls_cert_pem
        .clone()
        .expect("auto-generated TLS certificate");
    assert!(cert_pem.contains("BEGIN CERTIFICATE"));
    assert!(
        effective
            .https
            .tls_key_pem
            .as_deref()
            .unwrap_or("")
            .contains("PRIVATE KEY")
    );
    assert_eq!(effective.http.bearer_token.as_deref(), Some("http-token"));
    assert_eq!(effective.https.bearer_token.as_deref(), Some("https-token"));
    assert_eq!(
        effective.http.effective_permissions(),
        McpPermissions::new(true, false, false)
    );
    assert_eq!(
        effective.https.effective_permissions(),
        McpPermissions::NONE
    );
    let status = runtime.http_status();
    assert!(
        status.running && status.http_running && status.https_running,
        "{status:?}"
    );
    assert_eq!(status.scheme.as_deref(), Some("http+https"));
    assert_eq!(status.http_bound_addr.as_deref(), Some(http_addr.as_str()));
    assert_eq!(
        status.https_bound_addr.as_deref(),
        Some(https_addr.as_str())
    );
    assert_eq!(status.bound_addr.as_deref(), Some(http_addr.as_str()));
    assert_eq!(status.error, None);

    // HTTP is create-only with its own token: creation succeeds, update is
    // refused.
    let http_create = create_payload("HTTP create-only note", "created over http");
    let (code, body) = post_mcp(&http_addr, Some("http-token"), &http_create).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_ne!(response["result"]["isError"], true, "{response}");
    let created_id = response["result"]["structuredContent"]["id"]
        .as_str()
        .expect("created id")
        .to_string();
    let created_revision = response["result"]["structuredContent"]["revision"]
        .as_str()
        .expect("created revision")
        .to_string();
    let update_payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "vein_update",
            "arguments": {
                "id": created_id,
                "expected_revision": created_revision,
                "append": "updated over http"
            }
        }
    });
    let (code, body) = post_mcp(&http_addr, Some("http-token"), &update_payload).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_permission_denied(&response, "modify");
    let vault_text: String = env
        .vault_snapshot()
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(vault_text.contains("HTTP create-only note"));
    assert!(
        !vault_text.contains("updated over http"),
        "create-only endpoint must not update notes"
    );

    // HTTPS is read-only with a different token: its own token reaches /mcp
    // but creation is refused; the HTTP token is rejected over HTTPS and vice
    // versa.
    let https_create = create_payload("HTTPS read-only note", "refused over https");
    let (code, body) =
        https_post_mcp(&https_addr, &cert_pem, Some("https-token"), &https_create).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_permission_denied(&response, "create");
    let (code, _) =
        https_post_mcp(&https_addr, &cert_pem, Some("http-token"), &https_create).unwrap();
    assert_eq!(code, 401, "HTTP token must not authenticate HTTPS");
    let (code, _) = post_mcp(&http_addr, Some("https-token"), &http_create).unwrap();
    assert_eq!(code, 401, "HTTPS token must not authenticate HTTP");
    let (code, _) = post_mcp(&http_addr, Some("http-token"), &http_create).unwrap();
    assert_eq!(code, 200);
    let (code, _) = https_post_mcp(&https_addr, &cert_pem, None, &https_create).unwrap();
    assert_eq!(code, 401, "missing token rejected over HTTPS");

    // Stopping only HTTP keeps HTTPS running and reachable.
    let mut http_off = effective.clone();
    http_off.http.enabled = false;
    runtime.update_settings(http_off.clone()).unwrap();
    let status = runtime.http_status();
    assert!(
        status.running && status.https_running && !status.http_running,
        "{status:?}"
    );
    assert_eq!(status.scheme.as_deref(), Some("https"));
    assert_eq!(
        status.https_bound_addr.as_deref(),
        Some(https_addr.as_str())
    );
    assert_eq!(status.http_bound_addr, None);
    assert_connection_refused(&http_addr);
    let (code, body) =
        https_post_mcp(&https_addr, &cert_pem, Some("https-token"), &https_create).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_permission_denied(&response, "create");

    // Re-enabling HTTP while stopping HTTPS leaves only HTTP running.
    let mut https_off = http_off.clone();
    https_off.http.enabled = true;
    https_off.https.enabled = false;
    runtime.update_settings(https_off).unwrap();
    let status = runtime.http_status();
    assert!(
        status.running && status.http_running && !status.https_running,
        "{status:?}"
    );
    assert_eq!(status.scheme.as_deref(), Some("http"));
    assert_eq!(status.http_bound_addr.as_deref(), Some(http_addr.as_str()));
    assert_eq!(status.https_bound_addr, None);
    assert_connection_refused(&https_addr);
    let (code, _) = post_mcp(&http_addr, Some("http-token"), &http_create).unwrap();
    assert_eq!(code, 200);

    // Disabling both stops all listeners and releases both ports.
    runtime.update_settings(DesktopSettings::default()).unwrap();
    let stopped = runtime.http_status();
    assert_eq!(stopped, HttpRuntimeStatus::stopped());
    assert_connection_refused(&http_addr);
    assert_connection_refused(&https_addr);
    let http_probe = TcpListener::bind(&http_addr);
    assert!(http_probe.is_ok(), "http port released: {http_probe:?}");
    drop(http_probe);
    let https_probe = TcpListener::bind(&https_addr);
    assert!(https_probe.is_ok(), "https port released: {https_probe:?}");
}

#[test]
fn failed_restart_rolls_back_to_previous_running_server_and_settings() {
    let env = TestEnv::new();
    let port_a = free_port();
    let addr_a = format!("127.0.0.1:{port_a}");
    let settings_a = http_enabled(port_a, "token-A", McpPermissions::NONE);
    let mut runtime = env.runtime();
    runtime.update_settings(settings_a.clone()).unwrap();
    let (code, _) = post_mcp(&addr_a, Some("token-A"), &create_payload("Before", "body")).unwrap();
    assert_eq!(code, 200);
    let _ = runtime.poll_events();

    // Keep port B occupied so the new settings cannot bind it.
    let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
    let port_b = blocker.local_addr().unwrap().port();
    let mut bad = settings_a.clone();
    bad.http.port = port_b;
    bad.http.bearer_token = Some("token-B".into());
    bad.http
        .set_permissions(McpPermissions::new(true, true, false));

    let err = runtime
        .update_settings(bad.clone())
        .unwrap_err()
        .to_string();
    assert!(err.contains("启动 HTTP 服务失败"), "{err}");
    assert!(
        !err.contains("token-B"),
        "error must not leak the token: {err}"
    );

    // Settings (memory + disk + http status) are exactly the old ones.
    assert_eq!(runtime.settings(), &settings_a);
    assert_eq!(env.settings_on_disk(), settings_a);
    let status = runtime.http_status();
    assert!(status.running, "{status:?}");
    assert_eq!(status.bound_addr.as_deref(), Some(addr_a.as_str()));
    assert_eq!(status.error, None);

    // The old token still works; the rejected token is unknown.
    let (code, _) = post_mcp(
        &addr_a,
        Some("token-A"),
        &create_payload("After rollback", "body"),
    )
    .unwrap();
    assert_eq!(code, 200);
    let (code, _) = post_mcp(
        &addr_a,
        Some("token-B"),
        &create_payload("After rollback", "body"),
    )
    .unwrap();
    assert_eq!(code, 401);

    // Events report the failure and the restored status.
    let events = runtime.poll_events();
    assert!(
        events
            .iter()
            .any(|event| matches!(event, RuntimeEvent::Error { source, .. } if source == "http")),
        "{events:?}"
    );
    assert!(
        events.iter().any(|event| matches!(event, RuntimeEvent::HttpStatusChanged(s) if s.running && s.bound_addr.as_deref() == Some(addr_a.as_str()))),
        "{events:?}"
    );

    // Once the port is free, the same update succeeds and switches atomically.
    drop(blocker);
    runtime.update_settings(bad.clone()).unwrap();
    let status = runtime.http_status();
    assert!(status.running);
    assert_eq!(
        status.bound_addr.as_deref(),
        Some(format!("127.0.0.1:{port_b}").as_str())
    );
    assert_connection_refused(&addr_a);
    let gone = post_mcp(&addr_a, Some("token-A"), &create_payload("Gone", "body"));
    assert!(gone.is_err() || gone.unwrap().0 == 401);
    let addr_b = format!("127.0.0.1:{port_b}");
    let (code, _) = post_mcp(&addr_b, Some("token-A"), &create_payload("New", "body")).unwrap();
    assert_eq!(code, 401);
    let (code, body) = post_mcp(&addr_b, Some("token-B"), &create_payload("New", "body")).unwrap();
    assert_eq!(code, 200, "{body}");
    let response: Value = serde_json::from_str(&body).unwrap();
    assert_ne!(response["result"]["isError"], true, "{response}");
}

#[test]
fn failed_start_when_previously_disabled_keeps_old_settings_and_reports_error() {
    let env = TestEnv::new();
    let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = blocker.local_addr().unwrap().port();
    let mut runtime = env.runtime();
    let old = runtime.settings().clone();

    let bad = http_enabled(port, "token-F", McpPermissions::NONE);
    let err = runtime
        .update_settings(bad.clone())
        .unwrap_err()
        .to_string();
    assert!(err.contains("启动 HTTP 服务失败"), "{err}");
    assert!(!err.contains("token-F"), "{err}");
    assert_eq!(runtime.settings(), &old);
    let mut old_on_disk = old.clone();
    old_on_disk.http.normalize_permissions();
    old_on_disk.https.normalize_permissions();
    assert_eq!(env.settings_on_disk(), old_on_disk);
    let status = runtime.http_status();
    assert!(!status.running);
    let error = status.error.clone().expect("readable error kept in status");
    assert!(error.contains("启动 HTTP 服务失败"), "{error}");
    assert!(!error.contains("token-F"), "{error}");
    let events = runtime.poll_events();
    assert!(
        events
            .iter()
            .any(|event| matches!(event, RuntimeEvent::Error { source, .. } if source == "http")),
        "{events:?}"
    );
    assert!(
        events.iter().any(|event| matches!(event, RuntimeEvent::HttpStatusChanged(s) if !s.running && s.error.is_some())),
        "{events:?}"
    );

    // Retrying after the port is free succeeds.
    drop(blocker);
    runtime.update_settings(bad.clone()).unwrap();
    assert!(runtime.http_status().running);
    assert_eq!(runtime.http_status().error, None);
    let addr = format!("127.0.0.1:{port}");
    let (code, _) = post_mcp(&addr, Some("token-F"), &create_payload("Retry", "body")).unwrap();
    assert_eq!(code, 200);
}

#[test]
fn bad_tls_files_fail_without_leaking_token_or_leaving_listener() {
    let env = TestEnv::new();
    let port = free_port();
    let mut runtime = env.runtime();
    let token = "tls-secret-token-9999";
    let mut https = https_enabled(port, token, McpPermissions::NONE);
    https.tls_cert_path = Some(
        env.dir
            .path()
            .join("missing-cert.pem")
            .to_string_lossy()
            .into_owned(),
    );
    https.tls_key_path = Some(
        env.dir
            .path()
            .join("missing-key.pem")
            .to_string_lossy()
            .into_owned(),
    );
    let settings = DesktopSettings {
        https,
        ..DesktopSettings::default()
    };
    let err = runtime.update_settings(settings).unwrap_err().to_string();
    assert!(!err.contains(token), "{err}");
    assert!(
        err.contains("TLS") || err.contains("启动 HTTPS 服务失败"),
        "{err}"
    );
    let mut expected_runtime = DesktopSettings::default();
    expected_runtime.http.normalize_permissions();
    expected_runtime.https.normalize_permissions();
    assert_eq!(runtime.settings(), &expected_runtime);
    let mut expected_on_disk = DesktopSettings::default();
    expected_on_disk.http.normalize_permissions();
    expected_on_disk.https.normalize_permissions();
    assert_eq!(env.settings_on_disk(), expected_on_disk);
    let status = runtime.http_status();
    assert!(!status.running);
    let error = status.error.clone().expect("error recorded");
    assert!(!error.contains(token), "{error}");
    let addr = format!("127.0.0.1:{port}");
    assert_connection_refused(&addr);
    let probe = TcpListener::bind(&addr);
    assert!(
        probe.is_ok(),
        "failed TLS start must not leave a listener: {probe:?}"
    );
}

#[test]
fn https_start_failure_stops_already_started_http_and_rolls_back() {
    let env = TestEnv::new();
    let http_port = free_port();
    let http_addr = format!("127.0.0.1:{http_port}");
    // Occupy the HTTPS port so binding fails after HTTP has already started.
    let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
    let https_port = blocker.local_addr().unwrap().port();
    let mut runtime = env.runtime();
    let old = runtime.settings().clone();
    let mut bad = http_enabled(http_port, "http-only-token", McpPermissions::NONE);
    bad.https = https_enabled(https_port, "https-only-token", McpPermissions::NONE);

    let err = runtime.update_settings(bad).unwrap_err().to_string();
    assert!(err.contains("启动 HTTPS 服务失败"), "{err}");
    assert!(!err.contains("http-only-token"), "{err}");
    assert!(!err.contains("https-only-token"), "{err}");

    // Settings and disk roll back to the previous (disabled) state.
    assert_eq!(runtime.settings(), &old);
    let mut old_on_disk = old.clone();
    old_on_disk.http.normalize_permissions();
    old_on_disk.https.normalize_permissions();
    assert_eq!(env.settings_on_disk(), old_on_disk);
    let status = runtime.http_status();
    assert!(!status.running, "{status:?}");
    assert!(!status.http_running);
    assert!(!status.https_running);
    assert_eq!(status.http_bound_addr, None);
    assert!(
        status
            .error
            .as_deref()
            .is_some_and(|message| message.contains("启动 HTTPS 服务失败")),
        "{status:?}"
    );

    // The already-started HTTP listener was stopped and its port released.
    assert_connection_refused(&http_addr);
    let probe = TcpListener::bind(&http_addr);
    assert!(
        probe.is_ok(),
        "HTTP listener must stop when HTTPS fails: {probe:?}"
    );
    drop(blocker);
}

#[test]
fn http_delete_permission_is_independent_and_toggles_by_restarting_the_endpoint() {
    let env = TestEnv::new();
    let note_id = env.add_note("Delete permission target", "body kept until delete");
    let port = free_port();
    let addr = format!("127.0.0.1:{port}");
    let mut runtime = env.runtime();
    let preview_payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "vein_delete_preview",
            "arguments": { "id": note_id }
        }
    });

    // Delete defaults off independently of create/modify.
    assert!(
        !DesktopSettings::default()
            .http
            .effective_permissions()
            .delete
    );
    let settings = http_enabled(port, "delete-token", McpPermissions::new(true, true, false));
    assert!(!settings.http.effective_permissions().delete);
    runtime.update_settings(settings.clone()).unwrap();
    assert!(runtime.http_status().running);
    let response = tool_response(&addr, "delete-token", &preview_payload);
    assert_permission_denied(&response, "delete");

    // Granting delete only adds that independent capability and restarts the
    // listener; the same note can now be previewed for deletion.
    let mut with_delete = settings.clone();
    with_delete
        .http
        .set_permissions(McpPermissions::new(true, true, true));
    let applied = runtime.update_settings(with_delete.clone()).unwrap();
    assert_eq!(
        applied.http.effective_permissions(),
        McpPermissions::new(true, true, true)
    );
    let status = runtime.http_status();
    assert!(status.running, "{status:?}");
    assert_eq!(status.bound_addr.as_deref(), Some(addr.as_str()));
    assert_eq!(status.error, None);
    let response = tool_response(&addr, "delete-token", &preview_payload);
    assert_ne!(response["result"]["isError"], true, "{response}");
    assert_eq!(
        response["result"]["structuredContent"]["target"]["id"].as_str(),
        Some(note_id.as_str()),
        "{response}"
    );
    assert!(
        response["result"]["structuredContent"]["preview_token"].is_string(),
        "{response}"
    );

    // Revoking delete restarts again and denies the preview immediately while
    // create/modify remain granted.
    let applied = runtime.update_settings(settings.clone()).unwrap();
    assert_eq!(
        applied.http.effective_permissions(),
        McpPermissions::new(true, true, false)
    );
    assert!(runtime.http_status().running);
    let response = tool_response(&addr, "delete-token", &preview_payload);
    assert_permission_denied(&response, "delete");

    runtime.update_settings(DesktopSettings::default()).unwrap();
    assert_eq!(runtime.http_status(), HttpRuntimeStatus::stopped());
}

#[test]
fn http_permissions_are_independent_for_every_capability_combination() {
    let env = TestEnv::new();
    let existing_id = env.add_note("Permission matrix target", "original matrix body");
    let port = free_port();
    let addr = format!("127.0.0.1:{port}");
    let mut runtime = env.runtime();
    let mut settings = http_enabled(port, "matrix-token", McpPermissions::NONE);
    let preview_payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": "vein_delete_preview",
            "arguments": { "id": existing_id }
        }
    });
    let cases = [
        (McpPermissions::NONE, [false, false, false]),
        (
            McpPermissions::new(true, false, false),
            [true, false, false],
        ),
        (
            McpPermissions::new(false, true, false),
            [false, true, false],
        ),
        (
            McpPermissions::new(false, false, true),
            [false, false, true],
        ),
        (McpPermissions::new(true, true, false), [true, true, false]),
        (McpPermissions::new(true, false, true), [true, false, true]),
        (McpPermissions::new(false, true, true), [false, true, true]),
        (McpPermissions::new(true, true, true), [true, true, true]),
    ];

    for (index, (permissions, [can_create, can_update, can_preview_delete])) in
        cases.into_iter().enumerate()
    {
        settings.http.set_permissions(permissions);
        let applied = runtime.update_settings(settings.clone()).unwrap();
        assert_eq!(applied.http.effective_permissions(), permissions);
        assert_eq!(runtime.settings().http.effective_permissions(), permissions);
        assert!(runtime.http_status().running);

        // Persisted permissions are exactly the selected set and the legacy
        // mirrors stay conservative; enforcement must use the explicit list.
        let on_disk = env.settings_on_disk();
        assert_eq!(
            on_disk.http.permissions,
            Some(permissions.to_vec()),
            "case {index}: {permissions:?}"
        );
        assert_eq!(on_disk.http.effective_permissions(), permissions);
        let (mirror_mode, mirror_allow_delete) = permissions.legacy_mirror();
        assert_eq!(
            on_disk.http.write_mode, mirror_mode,
            "case {index}: {permissions:?}"
        );
        assert_eq!(
            on_disk.http.write_enabled,
            mirror_mode == McpWriteMode::ReadWrite,
            "case {index}: {permissions:?}"
        );
        assert_eq!(
            on_disk.http.allow_delete, mirror_allow_delete,
            "case {index}: {permissions:?}"
        );

        let title = format!("Permission matrix create {index}");
        let create_response = tool_response(
            &addr,
            "matrix-token",
            &create_payload(&title, "matrix created body"),
        );
        if can_create {
            assert_ne!(
                create_response["result"]["isError"], true,
                "{index}: {create_response}"
            );
        } else {
            assert_permission_denied(&create_response, "create");
        }
        let vault_text: String = env
            .vault_snapshot()
            .values()
            .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(
            vault_text.contains(title.as_str()),
            can_create,
            "case {index}: create permission {permissions:?} must not touch notes"
        );

        let revision = env
            .note
            .read_by_id(&existing_id)
            .expect("read matrix target")
            .revision;
        let update_marker = format!("matrix update {index}");
        let update_payload = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "vein_update",
                "arguments": {
                    "id": existing_id,
                    "expected_revision": revision,
                    "append": update_marker
                }
            }
        });
        let update_response = tool_response(&addr, "matrix-token", &update_payload);
        if can_update {
            assert_ne!(
                update_response["result"]["isError"], true,
                "{index}: {update_response}"
            );
        } else {
            assert_permission_denied(&update_response, "modify");
        }
        let vault_text: String = env
            .vault_snapshot()
            .values()
            .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(
            vault_text.contains(update_marker.as_str()),
            can_update,
            "case {index}: modify permission {permissions:?} must not update notes"
        );

        let preview_response = tool_response(&addr, "matrix-token", &preview_payload);
        if can_preview_delete {
            assert_ne!(
                preview_response["result"]["isError"], true,
                "{index}: {preview_response}"
            );
            assert_eq!(
                preview_response["result"]["structuredContent"]["target"]["id"].as_str(),
                Some(existing_id.as_str()),
                "{index}: {preview_response}"
            );
            assert!(
                preview_response["result"]["structuredContent"]["preview_token"].is_string(),
                "{index}: {preview_response}"
            );
        } else {
            assert_permission_denied(&preview_response, "delete");
        }
    }

    runtime.update_settings(DesktopSettings::default()).unwrap();
    assert_eq!(runtime.http_status(), HttpRuntimeStatus::stopped());
}
