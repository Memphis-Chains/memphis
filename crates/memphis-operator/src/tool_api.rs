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
///
/// Only rows that can still be approved are returned: `status = 'pending'`
/// AND inside the window. A request whose window ran out, or one closed as
/// `expired`/`superseded` (the change landed by another path), is no
/// longer work to approve and must not keep the desktop tile counting it.
/// Measured 2026-12-30: four requests sat here for weeks — three already
/// landed in the repo, one expired — and every one of them still showed up
/// as "do zatwierdzenia".
pub fn pending_evolve_requests(config: &crate::config::OperatorConfig) -> Vec<Value> {
    use rusqlite::{Connection, OpenFlags};
    let Ok(conn) = Connection::open_with_flags(
        &config.database_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, status, created_at, expires_at_ms, payload FROM evolve_requests \
         WHERE status = 'pending' AND expires_at_ms > ?1 ORDER BY created_at DESC LIMIT 50",
    ) else {
        return Vec::new();
    };
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let rows = stmt.query_map([now_ms], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
        ))
    });
    let Ok(rows) = rows else { return Vec::new() };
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
                "intent": parsed.get("intent").and_then(Value::as_str).unwrap_or_default(),
                "files": files,
                "command": format!("memphis evolve prepare {id}"),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::OperatorConfig;
    use std::collections::HashMap;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_config(prefix: &str) -> OperatorConfig {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("unix time")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut vars: HashMap<String, String> = HashMap::new();
        vars.insert("HOME".to_string(), "/tmp/home".to_string());
        vars.insert(
            "MEMPHIS_DATA_DIR".to_string(),
            dir.to_string_lossy().into_owned(),
        );
        let mut config = OperatorConfig::from_iter(vars);
        config.database_path = dir.join("memphis.db");
        config
    }

    /// Rows that cannot be approved any more must not answer as pending.
    #[test]
    fn pending_requests_are_only_the_actionable_ones() {
        let config = temp_config("memphis-pending-requests");
        let conn = rusqlite::Connection::open(&config.database_path).expect("open db");
        conn.execute_batch(
            "CREATE TABLE evolve_requests (id TEXT PRIMARY KEY, root TEXT NOT NULL, payload TEXT NOT NULL, \
             digest TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','preparing','prepared','failed','expired','superseded')), \
             created_at TEXT NOT NULL, expires_at_ms INTEGER NOT NULL, session_id TEXT, note TEXT)",
        )
        .expect("schema");
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("unix time")
            .as_millis() as i64;
        let payload = r#"{"intent":"probe","files":["src/a.ts"],"changes":{"src/a.ts":"x"}}"#;
        let insert = |id: &str, status: &str, expires_at_ms: i64| {
            conn.execute(
                "INSERT INTO evolve_requests (id, root, payload, digest, status, created_at, expires_at_ms, session_id, note) \
                 VALUES (?1, '/repo', ?2, 'digest', ?3, '2026-12-30T00:00:00Z', ?4, NULL, NULL)",
                rusqlite::params![id, payload, status, expires_at_ms],
            )
            .expect("insert");
        };
        insert("live", "pending", now_ms + 60_000);
        insert("out-of-window", "pending", now_ms - 60_000);
        insert("closed-expired", "expired", now_ms + 60_000);
        insert("closed-superseded", "superseded", now_ms + 60_000);
        insert("preparing", "preparing", now_ms + 60_000);

        let pending = pending_evolve_requests(&config);
        let ids: Vec<&str> = pending
            .iter()
            .filter_map(|row| row.get("id").and_then(Value::as_str))
            .collect();
        assert_eq!(
            ids,
            vec!["live"],
            "only an open, in-window request is pending"
        );
        assert!(
            pending[0].get("command").and_then(Value::as_str)
                == Some("memphis evolve prepare live"),
            "the row still tells the operator how to approve it"
        );
        let _ = std::fs::remove_dir_all(&config.data_dir);
    }
}
