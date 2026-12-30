//! Read-only projection of turn-recovery.ts. No migration, resume or acknowledgement.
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
