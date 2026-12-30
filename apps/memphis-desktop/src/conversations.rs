//! Keyset pagination over the operator's display transcript. Never fetch tool
//! calls, private prompts, raw model content or pending checkpoint payloads.
use rusqlite::{params, Connection, OpenFlags, Result};
use serde_json::{json, Value};
use std::path::Path;

const PAGE: usize = 40;
const MESSAGES: usize = 100;

fn open(path: &Path) -> Result<Connection> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn exists(db: &Connection, table: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
        [table],
        |row| row.get(0),
    )
}

pub fn sessions(
    path: &Path,
    query: &str,
    aliases: &[String],
    after: Option<[String; 2]>,
) -> Result<Value> {
    let db = open(path)?;
    if !exists(&db, "sessions")? {
        return Ok(json!({"rows":[],"next":null}));
    }
    let mut statement = db.prepare(
        "SELECT id, updated_at FROM sessions
         WHERE ?1 IS NULL OR (updated_at,id)<(?1,?2)
         ORDER BY updated_at DESC,id DESC",
    )?;
    let (time, id) = after.map(|[time, id]| (time, id)).unzip();
    let mut rows = statement.query(params![time, id])?;
    let query = query.trim().to_lowercase();
    let mut entries = Vec::new();
    let mut next = Value::Null;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if crate::engine::validate_session(&id).is_err()
            || (!query.is_empty() && !id.to_lowercase().contains(&query) && !aliases.contains(&id))
        {
            continue;
        }
        if entries.len() == PAGE {
            let last: &Value = &entries[PAGE - 1];
            next = json!([last["updated_at"], last["id"]]);
            break;
        }
        entries.push(json!({"id":id,"updated_at":row.get::<_,String>(1)?}));
    }
    Ok(json!({"rows":entries,"next":next}))
}

pub fn history(path: &Path, session: &str, before: Option<i64>) -> Result<Value> {
    let db = open(path)?;
    if !exists(&db, "operator_chat_messages")? {
        return Ok(json!({"rows":[],"next":null}));
    }
    let mut statement = db.prepare(
        "SELECT sequence, role, display_content, model, created_at FROM operator_chat_messages
         WHERE session_id=?1 AND (?2 IS NULL OR sequence < ?2) AND role IN ('user','assistant')
         ORDER BY sequence DESC",
    )?;
    let mut rows = statement.query(params![session, before])?;
    let mut entries = Vec::new();
    let mut last = None::<i64>;
    let mut next = None;
    while let Some(row) = rows.next()? {
        let text: String = row.get(2)?;
        if text.trim().is_empty() {
            continue;
        }
        if entries.len() == MESSAGES {
            next = last.map(|n| n.to_string());
            break;
        }
        last = Some(row.get(0)?);
        entries.push(json!({"role":row.get::<_,String>(1)?, "text":text,
            "model":row.get::<_,Option<String>>(3)?, "time":row.get::<_,String>(4)?}));
    }
    entries.reverse();
    Ok(json!({"rows":entries,"next":next}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_ties_filtering_and_display_only_history() {
        let path = std::env::temp_dir().join(format!("desktop-pages-{}", std::process::id()));
        assert!(open(&path).is_err());
        let db = Connection::open(&path).unwrap();
        assert_eq!(sessions(&path, "", &[], None).unwrap()["rows"], json!([]));
        db.execute_batch("CREATE TABLE sessions(id TEXT PRIMARY KEY, updated_at TEXT);
            CREATE TABLE operator_chat_messages(session_id,sequence INTEGER,role,display_content,model,created_at,content);
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<42)
            INSERT INTO sessions SELECT printf('sesja-%02d',i),'2026-12-29' FROM n;
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<101)
            INSERT INTO operator_chat_messages SELECT 'sesja-01',i,'user',printf('%d',i),NULL,'now','raw' FROM n;
            INSERT INTO operator_chat_messages VALUES ('sesja-01',102,'tool','internal',NULL,'now','raw'),
            ('sesja-01',103,'assistant',' ',NULL,'now','raw'),('sesja-02',103,'user','private',NULL,'now','raw');").unwrap();
        let first = sessions(&path, "", &[], None).unwrap();
        assert_eq!(first["rows"].as_array().unwrap().len(), PAGE);
        let cursor = serde_json::from_value(first["next"].clone()).unwrap();
        db.execute("INSERT INTO sessions VALUES ('new','2026-12-30')", [])
            .unwrap();
        let last = sessions(&path, "", &[], Some(cursor)).unwrap();
        assert_eq!(last["rows"][0]["id"], "sesja-02");
        assert_eq!(last["rows"].as_array().unwrap().len(), 2);
        assert!(last["next"].is_null());
        let filtered = sessions(&path, "SESJA-01", &["sesja-03".into()], None).unwrap();
        assert_eq!(filtered["rows"].as_array().unwrap().len(), 2);
        let recent = history(&path, "sesja-01", None).unwrap();
        assert_eq!(recent["rows"][0]["text"], "2");
        assert_eq!(recent["rows"][99]["text"], "101");
        assert_eq!(recent["next"], "2");
        assert!(!recent.to_string().contains("raw"));
        let older = history(&path, "sesja-01", Some(2)).unwrap();
        assert_eq!(older["rows"][0]["text"], "1");
        assert!(older["next"].is_null());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}
