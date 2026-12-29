use std::io::{BufRead, Write};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use vein_core::{ErrorCode, NoteService};

use crate::prompts::{get_prompt, prompt_definitions};
use crate::protocol::{initialize_result, rpc_error, rpc_result, tool_error};
use crate::tools::{McpAccess, call_tool, is_known_tool, tool_definitions};

/// Handle one line-delimited JSON-RPC message. Returns `None` for
/// notifications (messages without an `id`).
pub fn handle_message(note: &NoteService, access: McpAccess, line: &str) -> Option<Value> {
    let message: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(_) => {
            return Some(rpc_error(
                Value::Null,
                -32700,
                "Parse error: message is not valid JSON",
                None,
            ));
        }
    };
    let Some(object) = message.as_object() else {
        return Some(rpc_error(
            Value::Null,
            -32600,
            "Invalid Request: expected a JSON object",
            None,
        ));
    };
    let id = object.get("id").cloned();
    let id_for_error = id.clone().unwrap_or(Value::Null);
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return id.as_ref().map(|_| {
            rpc_error(
                id_for_error,
                -32600,
                "Invalid Request: jsonrpc must be \"2.0\"",
                None,
            )
        });
    }
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        return id.as_ref().map(|_| {
            rpc_error(
                id_for_error,
                -32600,
                "Invalid Request: method must be a string",
                None,
            )
        });
    };
    let params = object.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = match method {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(Value::as_str);
            Some(Ok(initialize_result(requested)))
        }
        "ping" => Some(Ok(json!({}))),
        "tools/list" => Some(Ok(json!({ "tools": tool_definitions() }))),
        "tools/call" => Some(handle_tool_call(note, &access, &params)),
        "prompts/list" => Some(Ok(json!({ "prompts": prompt_definitions() }))),
        "prompts/get" => Some(handle_prompt_get(&params)),
        m if m.starts_with("notifications/") => {
            if id.is_some() {
                Some(Ok(json!({})))
            } else {
                None
            }
        }
        _ => Some(Err((-32601, format!("Method not found: {method}")))),
    };
    let result = result?;
    let id = id?;
    Some(match result {
        Ok(result) => rpc_result(id, result),
        Err((code, message)) => rpc_error(id, code, message, None),
    })
}

fn handle_prompt_get(params: &Value) -> Result<Value, (i64, String)> {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return Err((
            -32602,
            "Invalid params: prompts/get requires a prompt name".to_string(),
        ));
    };
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !arguments.is_object() && !arguments.is_null() {
        return Err((
            -32602,
            "Invalid params: prompt arguments must be a JSON object".to_string(),
        ));
    }
    get_prompt(name, &arguments).map_err(|message| (-32602, message))
}

fn handle_tool_call(
    note: &NoteService,
    access: &McpAccess,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return Err((
            -32602,
            "Invalid params: tools/call requires a tool name".to_string(),
        ));
    };
    if !is_known_tool(name) {
        return Err((-32602, format!("Invalid params: unknown tool `{name}`")));
    }
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !arguments.is_object() && !arguments.is_null() {
        return Err((
            -32602,
            "Invalid params: tool arguments must be a JSON object".to_string(),
        ));
    }
    // BUSY is produced before a mutation starts (lock acquisition failed), so
    // retrying the same logical operation cannot duplicate a committed write.
    // Two short jittered retries smooth over transient contention; the third
    // BUSY is returned to the client with the usual retryable hint.
    const BUSY_ATTEMPTS: usize = 3;
    let mut attempt = 1usize;
    let call_result = loop {
        match call_tool(note, access, name, &arguments) {
            Err(error) if error.code == ErrorCode::Busy && attempt < BUSY_ATTEMPTS => {
                std::thread::sleep(busy_retry_delay(attempt));
                attempt += 1;
            }
            result => break result,
        }
    };
    match call_result {
        Ok(call_result) => Ok(call_result),
        Err(error) => Ok(tool_error(&error)),
    }
}

fn busy_retry_delay(attempt: usize) -> Duration {
    let base_ms = 25u64 << (attempt.saturating_sub(1));
    let jitter_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| u64::from(elapsed.subsec_nanos()) % 25)
        .unwrap_or(0);
    Duration::from_millis(base_ms + jitter_ms)
}

/// Serve newline-delimited JSON-RPC on `input`/`output` until EOF.
///
/// Stdout (`output`) receives only JSON-RPC responses; callers must send logs
/// to stderr. Notifications produce no output.
pub fn serve_stdio<R: BufRead, W: Write>(
    note: &NoteService,
    access: McpAccess,
    mut input: R,
    mut output: W,
) -> std::io::Result<()> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = input.read_line(&mut line)?;
        if bytes == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(response) = handle_message(note, access.clone(), trimmed) {
            let encoded = serde_json::to_string(&response).map_err(|err| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("failed to encode response: {err}"),
                )
            })?;
            output.write_all(encoded.as_bytes())?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
    }
    Ok(())
}
