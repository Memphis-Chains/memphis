//! Read the scheduler's last verdict, never its raw error text. Age a healthy
//! result even if the daemon has not run since the last backup.
use chrono::Utc;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Evidence {
    pub state: &'static str,
    source: &'static str,
    age_ms: Option<i64>,
}
pub(crate) fn read(dir: &Path) -> Evidence {
    let path = dir.join("state/scheduled-backup.json");
    let value = std::fs::symlink_metadata(&path)
        .ok()
        .filter(|s| s.is_file() && s.len() <= 65536)
        .and_then(|_| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    classify(value.as_ref(), Utc::now().timestamp_millis())
}
fn classify(value: Option<&Value>, now: i64) -> Evidence {
    let mut out = Evidence {
        state: "unknown",
        source: "scheduled-backup",
        age_ms: None,
    };
    let Some(raw) = value.filter(|item| item["schemaVersion"] == 1) else {
        return out;
    };
    let report = &raw["observation"];
    let Some(time) = report["checkedAt"]
        .as_i64()
        .filter(|t| *t >= 0 && *t <= now)
    else {
        return out;
    };
    out.age_ms = Some(now - time);
    out.state = match report["state"].as_str() {
        Some("healthy") => match report["validUntil"].as_i64() {
            Some(end) if now <= end => "healthy",
            Some(_) => "degraded",
            None => "unknown",
        },
        Some("failed") => "failed",
        Some("degraded") => "degraded",
        Some("not-configured") => "not-configured",
        _ => "unknown",
    };
    out
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn absent_or_expired_verdict_does_not_claim_success() {
        assert_eq!(classify(None, 99).state, "unknown");
        let value = serde_json::json!({"schemaVersion":1,"observation":{"checkedAt":100,"validUntil":200,"state":"healthy"}});
        assert_eq!(classify(Some(&value), 99).state, "unknown");
        assert_eq!(classify(Some(&value), 101).state, "healthy");
        assert_eq!(classify(Some(&value), 201).state, "degraded");
    }
}
