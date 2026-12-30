//! Read-only projection and authenticated CLI handoff. No direct writes to the engine.
use rusqlite::{Connection, OpenFlags, Result};
use serde_json::{json, Value};
use std::path::Path;

pub fn summary(path: &Path) -> Result<Value> {
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction()?;
    let has_turns: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='operator_turn_checkpoints')",
        [], |r| r.get(0),
    )?;
    if !has_turns {
        return Ok(Value::Null);
    }
    // Require the modern linkage and review columns. A legacy DB must never
    // appear to have zero pending work merely because linkage is unavailable.
    let detached: i64 = tx.query_row(
        "SELECT count(*) FROM operator_tool_operations WHERE turn_id IS NULL
          AND status IN ('started','unknown') AND reviewed_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    // Only linked, unsettled calls can require review. Failed calls (including
    // refusal before dispatch) and reviewed calls do not qualify. Prioritize
    // unresolved turns even if newer interruptions fill the display limit.
    let mut query = tx.prepare(
        "WITH turns AS (
           SELECT t.id, t.status, t.updated_at,
                  count(o.turn_id) AS calls,
                  sum(CASE WHEN o.status IN ('started','unknown') AND o.reviewed_at IS NULL
                           THEN 1 ELSE 0 END) AS pending
           FROM operator_turn_checkpoints t LEFT JOIN operator_tool_operations o
             ON o.turn_id=t.id AND o.session_id=t.session_id
           WHERE t.status IN ('running','interrupted','blocked','abandoned')
           GROUP BY t.id
         )
         SELECT CASE WHEN length(id)=32 AND id NOT GLOB '*[^0-9a-f]*' THEN id END,
                status, calls, pending, count(*) OVER (),
                sum(pending>0 AND status!='running') OVER (), sum(status='running') OVER ()
         FROM turns
         ORDER BY (pending>0 AND status!='running') DESC, (status='running') DESC, updated_at DESC, id
         LIMIT 100",
    )?;
    let mut rows = query.query([])?;
    let (mut total, mut review, mut running) = (0_i64, 0_i64, 0_i64);
    let mut entries = Vec::new();
    while let Some(row) = rows.next()? {
        total = row.get(4)?;
        review = row.get(5)?;
        running = row.get(6)?;
        entries.push(json!({
            "id":row.get::<_,Option<String>>(0)?,
            "status":row.get::<_,String>(1)?,
            "calls":row.get::<_,i64>(2)?,
            "pending":row.get::<_,i64>(3)?
        }));
    }
    Ok(json!({"total":total,"review":review,"running":running,"detached":detached,"turns":entries}))
}

// Review only linked, stopped turns. The existing CLI remains the sole
// authenticator and writer. No partial messages, tool arguments or output.
pub fn details(path: &Path, id: &str) -> crate::engine::Result<Value> {
    const REFUSED: &str = "Sprawdź turę w terminalu. Nie można jej teraz rozstrzygnąć w oknie.";
    if id.len() != 32
        || !id
            .bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
    {
        return Err(REFUSED);
    }
    let db =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| REFUSED)?;
    let mut q=db.prepare(
        "SELECT t.status,t.updated_at,o.tool_name,o.status,o.id FROM operator_turn_checkpoints t
        JOIN operator_tool_operations o ON o.turn_id=t.id AND o.session_id=t.session_id
        WHERE t.id=? AND t.status IN ('interrupted','blocked','abandoned')
        AND o.status IN ('started','unknown') AND o.reviewed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM operator_tool_operations other WHERE other.turn_id=t.id AND other.session_id IS NOT t.session_id)
        ORDER BY o.id LIMIT 101").map_err(|_|REFUSED)?;
    let rows = q
        .query_map([id], |r| {
            let name: String = r.get(2)?;
            let tool = if name.len() <= 100
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            {
                name.as_str()
            } else {
                "nieznane narzędzie"
            };
            Ok(
                json!({"state":r.get::<_,String>(0)?,"updated":r.get::<_,String>(1)?,
                 "tool":tool,"status":r.get::<_,String>(3)?,"operation":r.get::<_,String>(4)?}),
            )
        })
        .map_err(|_| REFUSED)?
        .collect::<Result<Vec<_>>>()
        .map_err(|_| REFUSED)?;
    if rows.is_empty() || rows.len() > 100 {
        return Err(REFUSED);
    }
    Ok(json!({"id":id,"operations":rows}))
}

pub fn terminal(
    runtime: &memphis_operator::OperatorRuntime,
    id: &str,
) -> crate::engine::Result<()> {
    let config = runtime.config();
    let root = &config.runtime_root;
    let cli = root.join("bin/memphis.js");
    if !cli.is_file() || !root.is_absolute() || !config.database_path.is_absolute() {
        return Err("Otwórz memphis recovery list w terminalu tego profilu.");
    }
    let mut command = std::process::Command::new("/usr/bin/xfce4-terminal");
    command
        .env_clear()
        .current_dir(root)
        .env("PATH", "/usr/bin:/bin")
        .env("LANG", "C.UTF-8");
    for key in [
        "DISPLAY",
        "HOME",
        "USER",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command
        .env("MEMPHIS_RUNTIME_ROOT", root)
        .env("MEMPHIS_DATA_DIR", &config.data_dir)
        .env(
            "DATABASE_URL",
            format!("file:{}", config.database_path.display()),
        );
    if let Some(path) = &config.env_file_path {
        command.env("MEMPHIS_ENV_FILE", path);
    }
    command.args([
        "--disable-server",
        "--hold",
        "--title=Memphis · Potwierdzenie tury",
        "--execute",
    ]);
    if config
        .data_dir
        .join("state/writer-admission.json")
        .try_exists()
        .map_err(|_| "Sprawdź nadzór zapisu.")?
    {
        command
            .args(["/usr/bin/python3", "-I", "-B"])
            .arg(root.join("scripts/writer-supervisor.py"))
            .arg("--data-dir")
            .arg(&config.data_dir)
            .args(["run", "ts-cli", "--"]);
    }
    let mut child = command
        .arg("/usr/bin/node")
        .arg(cli)
        .args(["recovery", "acknowledge", id])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|_| "Brak terminala XFCE. Użyj memphis recovery w lokalnym terminalu.")?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_unsettled_calls_in_the_same_session_require_review() {
        let path = std::env::temp_dir().join(format!("memphis-review-{}", std::process::id()));
        assert!(summary(&path).is_err());
        assert!(!path.exists());
        let db = Connection::open(&path).unwrap();
        assert_eq!(summary(&path).unwrap(), Value::Null);
        db.execute_batch(
            "CREATE TABLE operator_turn_checkpoints(id TEXT PRIMARY KEY,session_id,status,updated_at,partial_text);
             CREATE TABLE operator_tool_operations(turn_id,session_id,status,reviewed_at,arguments_json);
             INSERT INTO operator_turn_checkpoints VALUES
             ('0123456789abcdef0123456789abcdef','s','interrupted',1,'private'),
             ('live','s','running',2,''), ('refused','s','blocked',3,''), ('done','s','completed',4,'');
             INSERT INTO operator_tool_operations VALUES
             ('0123456789abcdef0123456789abcdef','s','unknown',NULL,'private'),
             ('live','s','started',NULL,''),('refused','s','failed',NULL,''),
             ('refused','s','unknown',1,''),('refused','another','unknown',NULL,''),
             (NULL,'s','unknown',NULL,'');"
        ).unwrap();
        let data = summary(&path).unwrap();
        assert_eq!(data["total"], 3);
        assert_eq!(data["review"], 1);
        assert_eq!(data["running"], 1);
        assert_eq!(data["detached"], 1);
        assert_eq!(data["turns"][0]["id"], "0123456789abcdef0123456789abcdef");
        assert_eq!(data["turns"][2]["pending"], 0);
        assert!(data["turns"][2]["id"].is_null());
        assert!(!data.to_string().contains("private"));
        db.execute_batch("ALTER TABLE operator_tool_operations DROP COLUMN reviewed_at")
            .unwrap();
        assert!(summary(&path).is_err());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn preview_excludes_running_mismatched_reviewed_and_private_fields() {
    let path = std::env::temp_dir().join(format!("memphis-detail-{}", std::process::id()));
    let db = Connection::open(&path).unwrap();
    let id = "a".repeat(32);
    db.execute_batch("CREATE TABLE operator_turn_checkpoints(id,session_id,status,updated_at,partial_text);
    CREATE TABLE operator_tool_operations(id,turn_id,session_id,status,reviewed_at,tool_name,arguments_json);").unwrap();
    db.execute(
        "INSERT INTO operator_turn_checkpoints VALUES(?,'s','blocked','now','private')",
        [&id],
    )
    .unwrap();
    db.execute("INSERT INTO operator_tool_operations VALUES('o',?,'s','unknown',NULL,'memphis_exec','private')",[&id]).unwrap();
    let v = details(&path, &id).unwrap();
    assert_eq!(v["operations"][0]["tool"], "memphis_exec");
    assert!(!v.to_string().contains("private"));
    assert!(details(&path, "--force-running").is_err());
    db.execute_batch("UPDATE operator_turn_checkpoints SET status='running'")
        .unwrap();
    assert!(details(&path, &id).is_err());
    db.execute_batch("UPDATE operator_turn_checkpoints SET status='blocked';UPDATE operator_tool_operations SET session_id='other'").unwrap();
    assert!(details(&path, &id).is_err());
    db.execute_batch("UPDATE operator_tool_operations SET session_id='s',reviewed_at='now'")
        .unwrap();
    assert!(details(&path, &id).is_err());
    drop(db);
    std::fs::remove_file(path).unwrap();
}
