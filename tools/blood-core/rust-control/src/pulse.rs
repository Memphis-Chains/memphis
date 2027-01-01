//! Read-only PULSE evaluation. Input times are supplied by the test host.
use super::{fold, object::Object, Input, Invalid, Quality, LOW, WINDOW};
use alloc::{format, string::String, vec::Vec};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    schema: u64,
    now: u64,
    started: u64,
    history: String,
    checks: Vec<Object<Reading>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reading {
    name: String,
    measured: u64,
    status: String,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Health {
    Healthy,
    Unknown,
    Degraded,
    Unhealthy,
}

#[derive(Serialize)]
pub struct View {
    schema: u8,
    as_of: u64,
    health: Health,
    issues: Vec<String>,
}

impl View {
    fn issue(&mut self, health: Health, key: &str, reason: &str) {
        self.health = self.health.max(health);
        self.issues.push(format!("{key}:{reason}"));
    }
}

// Stable issue order, maximum age in seconds and severity of a fresh failure.
const CHECKS: [(&str, u64, Health); 9] = [
    ("heartbeat", 720, Health::Unhealthy),
    ("read", 120, Health::Unhealthy),
    ("write", 120, Health::Unhealthy),
    ("integrity", 120, Health::Unhealthy),
    ("slo", 3600, Health::Degraded),
    ("scheduler", 120, Health::Degraded),
    ("worker", 120, Health::Degraded),
    ("backup", 86400, Health::Degraded),
    ("restore", 604800, Health::Unhealthy),
];

pub fn assess(input: Snapshot) -> Result<View, Invalid> {
    use Health::*;
    let Snapshot {
        schema,
        now,
        started,
        history,
        mut checks,
    } = input;
    if schema != 1 || !(1..=now).contains(&started) || checks.len() > CHECKS.len() {
        return Err(Invalid);
    }
    let mut result = View {
        schema: 1,
        as_of: now,
        health: Healthy,
        issues: Vec::new(),
    };
    for (name, ttl, failure) in CHECKS {
        let Some(index) = checks.iter().position(|v| v.0.name == name) else {
            result.issue(Unknown, name, "missing");
            continue;
        };
        let Object(reading) = checks.swap_remove(index);
        let status = reading.status.as_str();
        let severity = match status {
            "ok" => Healthy,
            "warn" => Degraded,
            "fail" => failure,
            "unknown" => Unknown,
            _ => return Err(Invalid),
        };
        let earliest = if matches!(name, "backup" | "restore") {
            1
        } else {
            started
        };
        if !(earliest..=now).contains(&reading.measured) {
            result.issue(Unknown, name, "invalid_time");
        } else if now - reading.measured > ttl {
            result.issue(Unknown, name, "stale");
        } else if severity != Healthy {
            result.issue(severity, name, status);
        }
    }
    // Any remaining reading has an unknown or duplicate key.
    if !checks.is_empty() {
        return Err(Invalid);
    }
    let (frame, sample) = fold(history.as_bytes())?;
    let s = frame.report.state;
    if s.now > now {
        return Err(Invalid);
    }
    for (active, reason) in [
        (s.halted, "halted"),
        (s.pending != 0, "reconcile"),
        (s.limited, "limited"),
    ] {
        if active {
            result.issue(Degraded, "control", reason);
        }
    }
    match sample {
        Some(Input::Sample {
            stamp,
            quality,
            reserve,
        }) if stamp >= started && stamp > s.last_result => {
            if now - stamp > WINDOW {
                result.issue(Unknown, "resources", "stale");
            } else if quality == Quality::Unknown {
                result.issue(Unknown, "resources", "unknown");
            } else if quality == Quality::Fault || reserve <= LOW {
                result.issue(Degraded, "resources", "pressure");
            }
        }
        _ => result.issue(Unknown, "resources", "unconfirmed"),
    }
    Ok(result)
}
