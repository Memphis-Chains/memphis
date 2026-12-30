#!/usr/bin/env python3
"""Read-only preflight. Rehearse a transaction on a second SQLite RAM copy.

No model calls, operator acknowledgement, schema migration or fixture enrollment.
The result describes the snapshot, never authorizes switching the live database.
"""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import time
import uuid


def schema(db):
    return db.execute(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name,tbl_name"
    ).fetchall()


def inspect_snapshot(path: Path):
    deadline = time.monotonic() + 90

    def bounded(*_):
        if time.monotonic() > deadline:
            raise TimeoutError()

    with closing(sqlite3.connect(":memory:")) as snapshot, closing(sqlite3.connect(":memory:")) as db:
        with closing(sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=ro",
                                     uri=True, timeout=2)) as source:
            source.execute("PRAGMA query_only=ON")
            source.backup(snapshot, pages=256, progress=bounded)
        snapshot.backup(db, pages=256, progress=bounded)
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA temp_store=MEMORY")
        integrity = db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        foreign_keys = sum(1 for _ in db.execute("PRAGMA foreign_key_check"))
        db.execute("SELECT id, session_id, status, pending_json, partial_text, partial_truncated, "
                   "updated_at, owner_pid, owner_boot_id, owner_start_time FROM operator_turn_checkpoints LIMIT 0")
        db.execute("SELECT id, session_id, turn_id, tool_name, status, reviewed_at, created_at "
                   "FROM operator_tool_operations LIMIT 0")
        unique = bool(db.execute(
            "SELECT 1 FROM sqlite_schema WHERE type='index' "
            "AND name='idx_operator_turn_one_running_per_session' "
            "AND sql LIKE '%UNIQUE INDEX%' AND sql LIKE '%WHERE status=''running''%'"
        ).fetchone())
        turns = dict(db.execute(
            "SELECT status, count(*) FROM operator_turn_checkpoints "
            "WHERE status IN ('running','interrupted','blocked') GROUP BY status"
        ))
        pending = db.execute(
            "SELECT count(*) FROM operator_tool_operations "
            "WHERE status IN ('started','unknown') AND reviewed_at IS NULL"
        ).fetchone()[0]
        sid = "snapshot-" + uuid.uuid4().hex
        count = "SELECT count(*) FROM operator_chat_messages"
        before = db.execute(count).fetchone()[0]
        db.execute("BEGIN")
        try:
            db.execute("INSERT INTO sessions(id,created_at,updated_at) VALUES(?,datetime('now'),datetime('now'))", (sid,))
            for seq, role in enumerate(("user", "assistant"), 1):
                db.execute(
                    "INSERT INTO operator_chat_messages(session_id,sequence,role,content,display_content,"
                    "tool_call_id,tool_name,tool_calls_json,provider,model,created_at) "
                    "VALUES(?,?,?,'fixture','fixture',NULL,NULL,NULL,NULL,NULL,datetime('now'))",
                    (sid, seq, role),
                )
            wrote = db.execute(count + " WHERE session_id=?", (sid,)).fetchone()[0] == 2
        finally:
            db.rollback()
        reverted = (db.execute(count).fetchone()[0] == before and not
                    db.execute("SELECT 1 FROM sessions WHERE id=?", (sid,)).fetchone())
        unchanged = schema(snapshot) == schema(db)
        return {
            "integrity": integrity, "foreignKeyErrors": foreign_keys, "uniqueRunningIndex": unique,
            "schemaUnchanged": unchanged, "testWrite": wrote, "rollback": reverted,
            "checkpoints": turns, "unreviewedOperations": pending,
            "checksPassed": all((integrity, not foreign_keys, unique, unchanged, wrote,
                                 reverted, not turns, not pending)),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    try:
        result = inspect_snapshot(parser.parse_args().database)
    except (OSError, sqlite3.Error, RuntimeError) as error:
        print(json.dumps({"checksPassed": False, "error": type(error).__name__}))
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0 if result["checksPassed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
