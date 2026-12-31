//! Local, on-demand projections. No filesystem path, SQL or command is supplied by the renderer.
use crate::engine::{admitted, Result};
use memphis_operator::{OperatorConfig, OperatorRuntime};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Area {
    Tasks,
    Backups,
    Skills,
    Apps,
    Budget,
    Audit,
    System,
}

const INVALID: &str = "Dane są uszkodzone lub w nieobsługiwanym formacie.";
const IO_ERROR: &str = "Nie udało się odczytać danych lokalnych.";
const SQL_ERROR: &str = "Nie można odczytać rejestru z bazy.";

pub fn read(runtime: &OperatorRuntime, area: Area) -> Result<Value> {
    admitted(runtime)?;
    let config = runtime.config();
    let dir = &config.data_dir;
    match area {
        Area::Tasks => tasks(dir),
        Area::Backups => backups(&dir.join("backups")),
        Area::Skills => registry(&skill_dir(config), "skills"),
        Area::Apps => registry(&dir.join("apps"), "apps"),
        Area::Budget => {
            let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
            let mut rows = budget(&config.database_path, &day).map_err(|_| SQL_ERROR)?;
            if let Some(items) = rows.as_array_mut() {
                for item in items {
                    let Some(name) = item["provider"].as_str().filter(|s| *s != "?") else {
                        continue;
                    };
                    let key = name.to_ascii_uppercase().replace('-', "_");
                    for (field, period) in [("dailyCap", "DAILY"), ("monthlyCap", "MONTHLY")] {
                        let env_key = format!("MEMPHIS_COST_CAP_{key}_{period}_TOKENS");
                        item[field] = cap(config.env(&env_key));
                    }
                }
            }
            Ok(rows)
        }
        Area::Audit => audit(
            &config.runtime_root.join(
                config
                    .env("MEMPHIS_SECURITY_AUDIT_LOG_PATH")
                    .unwrap_or("data/security-audit.jsonl"),
            ),
        ),
        Area::System => Ok(system(&config.database_path)),
    }
}
fn skill_dir(config: &OperatorConfig) -> PathBuf {
    match config.env("MEMPHIS_SKILLS_DIR").filter(|s| !s.is_empty()) {
        Some(dir) if dir.starts_with("~/") => {
            PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(&dir[2..])
        }
        Some(dir) => config.runtime_root.join(dir),
        None => config.data_dir.join("skills"),
    }
}

// Missing data has its own state. Other errors must not be reported as an empty list.
fn regular(path: &Path) -> Result<Option<std::fs::File>> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() => std::fs::File::open(path).map(Some).map_err(|_| IO_ERROR),
        _ => Err(IO_ERROR),
    }
}
pub(crate) fn document(path: &Path) -> Result<Option<Value>> {
    const LIMIT: u64 = 2 * 1024 * 1024;
    let Some(file) = regular(path)? else {
        return Ok(None);
    };
    let mut data = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| IO_ERROR)?;
    if data.len() as u64 > LIMIT {
        return Err("Plik przekracza limit podglądu 2 MiB.");
    }
    serde_json::from_slice(&data).map(Some).map_err(|_| INVALID)
}
fn timestamp(v: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(v.as_str()?)
        .ok()
        .map(|d| d.timestamp_millis())
}
fn pick<'a>(v: &'a Value, choices: &[&str]) -> Option<&'a str> {
    v.as_str().filter(|s| choices.contains(s))
}
pub fn tasks(dir: &Path) -> Result<Value> {
    let Some(data) = document(&dir.join("config/scheduler/tasks.json"))? else {
        return Ok(Value::Null);
    };
    let mut rows = Vec::new();
    for (i, t) in data.as_array().ok_or(INVALID)?.iter().enumerate() {
        let status = pick(
            &t["lastStatus"],
            &[
                "running",
                "failed",
                "pending",
                "success",
                "skipped",
                "timed_out",
            ],
        );
        if !t["lastStatus"].is_null() && status.is_none() {
            return Err(INVALID);
        }
        let kind = pick(
            &t["command"]["type"],
            &["git-pull-build", "shell", "reflection", "builtin", "http"],
        );
        rows.push(json!({"index":i+1, "kind":kind,"enabled":t["enabled"].as_bool().ok_or(INVALID)?,
            "status":status,"runs":t["runCount"].as_u64(),"last":timestamp(&t["lastRun"]),"next":timestamp(&t["nextRun"])}));
    }
    Ok(Value::Array(rows))
}

fn registry(dir: &Path, key: &str) -> Result<Value> {
    let Some(data) = document(&dir.join("registry.json"))? else {
        return Ok(Value::Null);
    };
    if data["schemaVersion"] != 1 {
        return Err(INVALID);
    }
    let mut rows = Vec::new();
    for item in data[key].as_array().ok_or(INVALID)? {
        let id = item["id"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 160 && !s.chars().any(char::is_control))
            .ok_or(INVALID)?;
        let name = item["name"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 240 && !s.chars().any(char::is_control))
            .unwrap_or(id);
        let installed = item["installed"].as_bool().ok_or(INVALID)?;
        let mut row = json!({"id":id,"name":name,"installed":installed,"updated":timestamp(&item["updatedAt"])});
        if key == "apps" {
            row["state"] = json!(pick(
                &item["state"],
                &["installed", "planned", "stopped", "running", "unknown"]
            ));
            row["ok"] = json!(item["lastActionOk"].as_bool());
        } else {
            row["tools"] = json!(item["tools"].as_array().map(Vec::len));
        }
        rows.push(row);
    }
    Ok(Value::Array(rows))
}

fn backups(dir: &Path) -> Result<Value> {
    let items = match std::fs::read_dir(dir) {
        Ok(items) => items,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(_) => return Err(IO_ERROR),
    };
    let mut rows = Vec::new();
    for item in items {
        let item = item.map_err(|_| IO_ERROR)?;
        let name = item.file_name();
        let Some(file) = name.to_str() else { continue };
        if !file.ends_with(".tar.gz") || file.contains(".partial") {
            continue;
        }
        let meta = item.metadata().map_err(|_| IO_ERROR)?;
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().map_err(|_| IO_ERROR)?;
        let sidecar = dir
            .join(format!("{file}.sha256"))
            .symlink_metadata()
            .map(|m| m.is_file())
            .unwrap_or(false);
        rows.push(
            json!({"modified":chrono::DateTime::<chrono::Utc>::from(modified).timestamp_millis(),
            "bytes":meta.len(),"checksumFile":sidecar}),
        );
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r["modified"].as_i64()));
    Ok(Value::Array(rows))
}

fn audit(path: &Path) -> Result<Value> {
    const LIMIT: u64 = 256 * 1024;
    let Some(mut file) = regular(path)? else {
        return Ok(Value::Null);
    };
    let size = file.metadata().map_err(|_| IO_ERROR)?.len();
    let start = size.saturating_sub(LIMIT);
    file.seek(SeekFrom::Start(start.saturating_sub(1)))
        .map_err(|_| IO_ERROR)?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| IO_ERROR)?;
    let mut lines = bytes.split(|&v| v == b'\n');
    if start > 0 {
        lines.next();
    }
    let mut counts = [0usize; 5];
    let mut latest = None;
    for line in lines.rev().filter(|v| !v.is_empty()).take(100) {
        let data = serde_json::from_slice::<Value>(line).unwrap_or_default();
        let when = timestamp(&data["ts"]);
        let slot = match (data["status"].as_str(), when) {
            (Some("allowed"), Some(_)) => 0,
            (Some("blocked"), Some(_)) => 1,
            (Some("mitigated"), Some(_)) => 2,
            (Some("error"), Some(_)) => 3,
            _ => 4,
        };
        if slot < 4 && latest.is_none() {
            latest = when
        }
        counts[slot] += 1;
    }
    Ok(
        json!({"allowed":counts[0],"blocked":counts[1],"mitigated":counts[2],"error":counts[3],"invalid":counts[4],"latest":latest}),
    )
}

// Match providerBudgetCaps, including JavaScript's safe integer limit.
fn cap(raw: Option<&str>) -> Value {
    let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Value::Null;
    };
    match value.parse::<u64>() {
        Ok(n @ 1..=9_007_199_254_740_991) if value.bytes().all(|c| c.is_ascii_digit()) => json!(n),
        _ => json!("invalid"),
    }
}

// Same UTC accounting as providerBudgetLedgerSnapshot. Unsettled reservations
// remain in both totals until an operator reconciles them, regardless of age.
fn budget(path: &Path, day: &str) -> rusqlite::Result<Value> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let available: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master
         WHERE type='table' AND name='provider_budget_reservations')",
        [],
        |r| r.get(0),
    )?;
    if !available {
        return Ok(Value::Null);
    }
    let mut statement = db.prepare(
        "SELECT provider,
         sum(CASE WHEN status!='settled' THEN reserved_tokens
                  WHEN substr(started_at,1,10)=?1 THEN actual_tokens ELSE 0 END),
         sum(CASE WHEN status!='settled' THEN reserved_tokens
                  WHEN substr(started_at,1,7)=substr(?1,1,7) THEN actual_tokens ELSE 0 END),
         sum(status='reserved'),sum(status='unknown')
         FROM provider_budget_reservations GROUP BY provider ORDER BY provider",
    )?;
    let rows = statement
        .query_map([day], |r| {
            let provider: String = r.get(0)?;
            let valid = (1..=80).contains(&provider.len())
                && provider
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'));
            Ok(json!({
                "provider": if valid { &provider } else { "?" },
                "day": r.get::<_,i64>(1)?,
                "month": r.get::<_,i64>(2)?,
                "pending": r.get::<_,i64>(3)?,
                "unknown": r.get::<_,i64>(4)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(rows))
}

fn service() -> Option<String> {
    // Inspect only this user's Memphis unit. No caller-supplied arguments,
    // shell, output from logs or inherited provider credentials.
    let mut cmd = Command::new("/usr/bin/systemctl");
    cmd.env_clear()
        .args(["--user", "--no-pager", "is-active", "memphis.service"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for name in ["HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] {
        if let Some(val) = std::env::var_os(name) {
            cmd.env(name, val);
        }
    }
    let mut child = cmd.spawn().ok()?;
    let start = Instant::now();
    loop {
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        if start.elapsed() >= Duration::from_secs(2) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let text = String::from_utf8(child.wait_with_output().ok()?.stdout).ok()?;
    let state = text.trim();
    [
        "active",
        "inactive",
        "activating",
        "deactivating",
        "failed",
        "reloading",
        "maintenance",
        "unknown",
    ]
    .contains(&state)
    .then(|| state.to_string())
}

fn system(path: &Path) -> Value {
    let peers = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .ok()
        .and_then(|db| {
            db.query_row(
                "SELECT count(*), count(*) FILTER(WHERE status='online'),
                        count(*) FILTER(WHERE status='offline') FROM agent_peers",
                [],
                |row| {
                    Ok(json!({
                        "total":row.get::<_,i64>(0)?,
                        "online":row.get::<_,i64>(1)?,
                        "offline":row.get::<_,i64>(2)?
                    }))
                },
            )
            .ok()
        });
    let cpus = std::thread::available_parallelism().ok().map(|v| v.get());
    let memory = std::fs::read_to_string("/proc/meminfo").ok().and_then(|s| {
        s.lines().find_map(|line| {
            line.strip_prefix("MemTotal:")?
                .split_whitespace()
                .next()?
                .parse::<u64>()
                .ok()
        })
    });
    json!({"unit":service(),"arch":std::env::consts::ARCH,"cpus":cpus,"memoryKiB":memory,"peers":peers})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("desktop-{name}-{}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn projections_exclude_scripts_paths_and_private_audit_data() {
        let scratch = Scratch::new("summary");
        let dir = &scratch.0;
        fs::create_dir_all(dir.join("config/scheduler")).unwrap();
        fs::write(dir.join("config/scheduler/tasks.json"),br#"[{"enabled":true,"command":{"type":"shell","script":"private"},"name":"private","lastError":"private","lastStatus":"timed_out","runCount":7}]"#).unwrap();
        let data = tasks(dir).unwrap();
        assert_eq!(data[0]["kind"], "shell");
        assert_eq!(data[0]["runs"], 7);
        assert!(!data.to_string().contains("private"));
        assert!(registry(dir, "apps").unwrap().is_null());
        let registry_path = dir.join("registry.json");
        fs::write(&registry_path,br#"{"schemaVersion":1,"apps":[{"name":"App","id":"shop","installed":true,"state":"stopped","paths":{"cwd":"private"}}],"skills":[{"id":"test","name":"Skill","installed":false,"tools":["private"],"source":{"path":"private"}}]}"#).unwrap();
        let apps = registry(dir, "apps").unwrap();
        assert_eq!(apps[0]["state"], "stopped");
        assert!(!apps.to_string().contains("private"));
        let skills = registry(dir, "skills").unwrap();
        assert_eq!(skills[0]["tools"], 1);
        assert!(!skills.to_string().contains("private"));
        fs::write(&registry_path, b"{}").unwrap();
        assert_eq!(registry(dir, "skills").unwrap_err(), INVALID);
        let audit_path = dir.join("example.jsonl");
        let event =
            "{\"ts\":\"2026-12-29T11:00:00Z\",\"status\":\"blocked\",\"details\":\"private\"}\n";
        fs::write(&audit_path, event.repeat(102) + "malformed\n").unwrap();
        let counts = audit(&audit_path).unwrap();
        assert_eq!(counts["blocked"], 99);
        assert_eq!(counts["invalid"], 1);
        assert!(!counts.to_string().contains("private"));
    }

    #[test]
    fn only_complete_regular_archives_are_listed() {
        let scratch = Scratch::new("archives");
        let dir = &scratch.0;
        for file in [
            "a.partial.tar.gz",
            "b.tar.gz.partial",
            "c.tar.gz",
            "c.tar.gz.sha256",
        ] {
            fs::write(dir.join(file), b"fixture").unwrap();
        }
        std::os::unix::fs::symlink(dir.join("c.tar.gz"), dir.join("link.tar.gz")).unwrap();
        fs::create_dir(dir.join("folder.tar.gz")).unwrap();
        let data = backups(dir).unwrap();
        assert_eq!(data.as_array().unwrap().len(), 1);
        assert_eq!(data[0]["bytes"], 7);
        assert_eq!(data[0]["checksumFile"], true);
        assert!(!data.to_string().contains(".tar.gz"));
    }

    #[test]
    fn token_caps_distinguish_missing_and_invalid_values() {
        assert!(cap(None).is_null());
        assert_eq!(cap(Some(" 1200 ")), 1200);
        for value in ["0", "-1", "+2", "NaN", "9007199254740992"] {
            assert_eq!(cap(Some(value)), "invalid");
        }
    }

    #[test]
    fn utc_totals_keep_older_unsettled_reservations_in_both_periods() {
        let scratch = Scratch::new("budgets");
        let path = scratch.0.join("fixture.db");
        assert!(budget(&path, "2026-12-29").is_err());
        assert!(!path.exists());
        let db = Connection::open(&path).unwrap();
        assert!(budget(&path, "2026-12-29").unwrap().is_null());
        db.execute_batch("CREATE TABLE provider_budget_reservations(provider,started_at,status,reserved_tokens,actual_tokens);
            INSERT INTO provider_budget_reservations VALUES
            ('local','2026-12-29T00:00:00Z','settled',99,6),
            ('local','2026-12-28T23:59:59Z','settled',99,3),
            ('local','2026-11-28','settled',99,47),
            ('local','2026-11-20','reserved',50,NULL),
            ('local','2026-11-19','unknown',8,NULL);").unwrap();
        let data = budget(&path, "2026-12-29").unwrap();
        assert_eq!(
            data,
            json!([{"provider":"local","day":64,"month":67,"pending":1,"unknown":1}])
        );
    }
}
