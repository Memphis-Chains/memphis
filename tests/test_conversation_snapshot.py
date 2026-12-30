import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from test_conversation_cutover_native import SCHEMA


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/verify-conversation-snapshot.py"


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "test database.sqlite"

    def probe(self, code):
        result = subprocess.run([sys.executable, "-B", str(SCRIPT), str(self.db)],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, code)
        self.assertNotIn("sensitive-placeholder", result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_missing_database_is_not_created(self):
        self.assertFalse(self.probe(2)["checksPassed"])
        self.assertFalse(self.db.exists())

    def test_roundtrip_leaves_source_unchanged(self):
        with sqlite3.connect(self.db) as db:
            db.executescript(SCHEMA)
        before = self.db.read_bytes()
        self.assertTrue(self.probe(0)["checksPassed"])
        self.assertEqual(self.db.read_bytes(), before)

    def test_checkpoint_alone_stops_cutover_without_claiming_unreviewed_operations(self):
        with sqlite3.connect(self.db) as db:
            db.executescript(SCHEMA)
            db.execute("INSERT INTO operator_turn_checkpoints(id,session_id,status,pending_json,updated_at) "
                       "VALUES('demo','session','blocked','sensitive-placeholder','now')")
        before = self.db.read_bytes()
        result = self.probe(1)
        self.assertEqual(result["checkpoints"], {"blocked": 1})
        self.assertEqual(result["unreviewedOperations"], 0)
        self.assertTrue(result["rollback"])
        self.assertEqual(self.db.read_bytes(), before)

    def test_pending_operation_without_turn_also_blocks(self):
        with sqlite3.connect(self.db) as db:
            db.executescript(SCHEMA)
            db.execute("INSERT INTO operator_tool_operations(id,session_id,tool_call_id,tool_name,status,"
                       "arguments_json,created_at,updated_at) VALUES('id','s','call','example','unknown',"
                       "'sensitive-placeholder','now','now')")
        result = self.probe(1)
        self.assertEqual(result["checkpoints"], {})
        self.assertEqual(result["unreviewedOperations"], 1)
