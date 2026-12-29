//! Public, model-independent entry point to the native tool surface.
//!
//! The desktop operator app (Tauri) renders a tools panel: the operator
//! picks a tool and runs it without a model turn. That call MUST go
//! through the same executor and the same tier policy a model turn goes
//! through — otherwise the UI is a second, unchecked permission path.
//! This module is the only export that lets the app do that, and it
//! carries no policy of its own: the caller passes the surface's
//! `max_tier`, and the executor's gate (tier, per-tool operator policy,
//! unknown-tool denial, telemetry) is reused untouched.

use serde::Serialize;
use serde_json::Value;

use crate::chat_tool_catalog::{native_tool_definitions, native_tool_is_read_only, tool_tier};
use crate::chat_tool_executor::execute_native_tool_for_turn;
use crate::provider::ChatToolCall;
use crate::runtime::{OperatorError, OperatorRuntime};

/// One advertised native tool: name, tier, effect and the input schema
/// the model sees.
#[derive(Debug, Clone, Serialize)]
pub struct NativeToolInfo {
    pub name: String,
    pub description: String,
    pub tier: u8,
    pub read_only: bool,
    pub input_schema: Value,
}

/// Every tool the native surface advertises, with its tier.
pub fn native_tool_catalog() -> Vec<NativeToolInfo> {
    native_tool_definitions()
        .into_iter()
        .map(|definition| NativeToolInfo {
            tier: tool_tier(definition.name.as_str()),
            read_only: native_tool_is_read_only(definition.name.as_str()),
            name: definition.name,
            description: definition.description,
            input_schema: definition.input_schema,
        })
        .collect()
}

/// Run one advertised native tool directly from an operator surface.
///
/// The tier gate, the per-tool operator policy and the telemetry are the
/// ones `execute_native_tool_for_turn` applies to a model's tool call.
/// Unknown tool names are denied by the same table.
pub fn run_native_tool(
    runtime: &OperatorRuntime,
    name: &str,
    arguments: Value,
    max_tier: u8,
) -> Result<String, OperatorError> {
    let call = ChatToolCall {
        id: "operator-ui".to_string(),
        name: name.to_string(),
        arguments,
    };
    let (_, payload) = execute_native_tool_for_turn(runtime, &call, max_tier, None, None)?;
    Ok(payload)
}

/// Pending `memphis_self_modify` requests queued by the model or the
/// operator UI. Metadata only: the payload's `changes` (full file
/// contents) stays in the database, because the operator reviews it in
/// the local terminal (`memphis evolve prepare <id>`), not in a webview.
pub fn pending_evolve_requests(config: &crate::config::OperatorConfig) -> Vec<Value> {
    use rusqlite::{Connection, OpenFlags};
    let Ok(conn) = Connection::open_with_flags(
        &config.database_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, status, created_at, expires_at_ms, payload FROM evolve_requests ORDER BY created_at DESC LIMIT 50",
    ) else {
        return Vec::new();
    };
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
        ))
    });
    let Ok(rows) = rows else { return Vec::new() };
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    rows.flatten()
        .map(|(id, status, created_at, expires_at_ms, payload)| {
            let parsed: Value = serde_json::from_str(&payload).unwrap_or(Value::Null);
            let files: Vec<String> = parsed
                .get("files")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            serde_json::json!({
                "id": id,
                "status": status,
                "createdAt": created_at,
                "expiresAtMs": expires_at_ms,
                "expired": expires_at_ms <= now_ms,
                "intent": parsed.get("intent").and_then(Value::as_str).unwrap_or_default(),
                "files": files,
                "command": format!("memphis evolve prepare {id}"),
            })
        })
        .collect()
}
