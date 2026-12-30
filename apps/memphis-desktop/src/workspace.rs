//! Discovery is informational. Execution always goes through the native tool gate.
use crate::{
    backup_evidence,
    engine::{admitted, Result},
};
use memphis_operator::OperatorRuntime;
use serde_json::{json, Value};
use std::path::Path;

pub fn catalog() -> Result<Value> {
    serde_json::from_str(include_str!(
        "../../../docs/generated/desktop-catalog.v1.json"
    ))
    .map_err(|_| "Nie można odczytać spisu funkcji.")
}

fn schedule_status(dir: &Path) -> Option<Value> {
    let data = crate::management::tasks(dir).ok()?;
    let tasks = data.as_array()?;
    let (mut enabled, mut running, mut failed) = (0, 0, 0);
    for task in tasks {
        if task["enabled"].as_bool()? {
            enabled += 1;
        }
        match task["status"].as_str() {
            Some("running") => running += 1,
            Some("failed" | "timed_out") => failed += 1,
            _ => {}
        }
    }
    // Never pass task arguments, names, environment or error text to WebKit.
    Some(json!({"count":tasks.len(),"enabled":enabled,"running":running,"failed":failed}))
}

pub fn operations(runtime: &OperatorRuntime) -> Result<Value> {
    admitted(runtime)?;
    let dir = &runtime.config().data_dir;
    let snapshot = runtime.snapshot();
    let channels = snapshot.system.map(|s| {
        json!({
            "chains":s.chain_names,
            "matrix":{"enabled":s.matrix.enabled,"homeserver":s.matrix.homeserver_configured,
                "token":s.matrix.access_token_configured, "peers":s.matrix.peer_storage_ready},
            "telegram":{"configured":s.telegram.configured,"enabled":s.telegram.gateway_enabled,
                "allowlist":s.telegram.allowlist_enabled,"allowed":s.telegram.allowlist_count}
        })
    });
    Ok(json!({
        "backup": backup_evidence::read(dir),
        "schedule":schedule_status(dir),
        "channels":channels,
        "memory":snapshot.memory.map(|m|json!({"state":m.semantic_persistence_state,
            "semantic":m.semantic_docs, "exact":m.exact_entries, "chains":m.indexed_chains})),
        "overview":snapshot.overview.map(|v|json!({"mode":v.cognitive_mode_name.unwrap_or(v.cognitive_mode),
            "cases":v.case_rows,"sessions":v.sessions,"blocks":v.blocks})),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_exposes_every_executable_without_turning_gateway_entries_into_tools() {
        let data = catalog().unwrap();
        assert_eq!(data["version"], 1);
        let tools = data["tools"].as_array().unwrap();
        let names = memphis_operator::native_tool_catalog();
        for native in &names {
            assert!(tools.iter().any(|t| t["name"] == native.name
                && t["surfaces"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v == "native")));
        }
        assert!(tools.len() > names.len());
        assert!(data["cli"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["name"] == "backup"));
        assert!(data["tui"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["display"] == "/status"));
    }
    #[test]
    fn scheduler_summary_has_no_command_or_arguments() {
        let root = std::env::temp_dir().join(format!("memphis-schedule-ui-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let dir = root.join("config/scheduler");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tasks.json");
        assert!(schedule_status(&root).is_none());
        std::fs::write(&file,br#"[{"enabled":true,"command":"internal","lastStatus":"timed_out"},{"enabled":false}]"#).unwrap();
        assert_eq!(
            schedule_status(&root),
            Some(json!({"count":2,"enabled":1,"running":0,"failed":1}))
        );
        std::fs::write(&file, br#"[{}]"#).unwrap();
        assert!(schedule_status(&root).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }
}
