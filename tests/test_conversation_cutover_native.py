"""Actual native entrypoint integration; explicit fixture binary required."""
import http.server
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/"scripts/conversation-cutover.py"
spec=importlib.util.spec_from_file_location("cutover_native",SCRIPT)
cutover=importlib.util.module_from_spec(spec); spec.loader.exec_module(cutover)
BIN=os.environ.get("MEMPHIS_CUTOVER_NATIVE_FIXTURE_BIN")

PREVIOUS = os.environ.get("MEMPHIS_CUTOVER_PREVIOUS_FIXTURE_BIN")

SCHEMA="""
CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE operator_chat_messages (
  session_id TEXT NOT NULL, sequence INTEGER NOT NULL, role TEXT NOT NULL,
  content TEXT NOT NULL, display_content TEXT NOT NULL, tool_call_id TEXT,
  tool_name TEXT, tool_calls_json TEXT, provider TEXT, model TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(session_id,sequence));
CREATE INDEX idx_operator_chat_messages_session_sequence ON operator_chat_messages(session_id,sequence DESC);
CREATE TABLE operator_turn_checkpoints (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL, pending_json TEXT NOT NULL,
  partial_text TEXT NOT NULL DEFAULT '', partial_truncated INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  owner_pid INTEGER, owner_boot_id TEXT, owner_start_time INTEGER);
CREATE INDEX idx_operator_turn_checkpoints_session ON operator_turn_checkpoints(session_id,status,updated_at);
CREATE UNIQUE INDEX idx_operator_turn_one_running_per_session ON operator_turn_checkpoints(session_id) WHERE status='running';
CREATE TABLE operator_tool_operations (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, tool_name TEXT NOT NULL,
  status TEXT NOT NULL, arguments_json TEXT NOT NULL, result_summary TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, turn_id TEXT, reviewed_at TEXT);
CREATE INDEX idx_operator_tool_operations_session ON operator_tool_operations(session_id,created_at DESC);
CREATE INDEX idx_operator_tool_operations_call ON operator_tool_operations(tool_call_id);
CREATE INDEX idx_operator_tool_operations_turn ON operator_tool_operations(turn_id);
CREATE TABLE operator_turn_recovery_audit(turn_id TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL);
"""


class FixtureHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def answer(self,obj):
        raw=json.dumps(obj).encode() if not isinstance(obj,bytes) else obj
        self.send_response(200); self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_GET(self):
        if self.path!="/api/tags":
            self.send_error(404); return
        self.answer({"models":[{"name":"fixture-local:1b","details":{"context_length":4096}}]})
    def do_POST(self):
        payload=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path=="/api/show":
            self.answer({"model_info":{"fixture.context_length":4096}})
        elif self.path=="/api/chat":
            self.server.payloads.append(payload)
            wire=[{"model":"fixture-local:1b","message":{"role":"assistant","content":"NATIVE_CUTOVER_FIXTURE"},"done":False},
                  {"model":"fixture-local:1b","message":{"role":"assistant","content":""},"done":True,
                   "done_reason":"stop","prompt_eval_count":100,"eval_count":3}]
            self.answer(("\n".join(json.dumps(obj) for obj in wire)+"\n").encode())
        else:
            self.send_error(404)


@unittest.skipUnless(BIN and Path(BIN).is_file(),"provide explicit native fixture binary")
class NativeCutoverFixture(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix="ogar-native-cutover-")
        self.root=Path(self.temp.name)
        os.chmod(self.root,0o700)
        self.versions=self.root/"versions";self.versions.mkdir(mode=0o700)
        self.db=self.root/"state.sqlite"
        with sqlite3.connect(self.db) as conn:
            conn.executescript(SCHEMA)
            if self._testMethodName == "test_legacy_checkpoint_schema_is_refused":
                conn.execute("ALTER TABLE operator_turn_checkpoints DROP COLUMN owner_pid")
        os.chmod(self.db,0o600)
        self.schema=cutover.schema_fingerprint(self.db)
        self.before=self.db.read_bytes()
        # Only roundtrip tests use the predecessor. Negative tests must exercise
        # the candidate even when the previous binary used a different schema.
        predecessor = PREVIOUS if self._testMethodName.startswith(
            ("test_native_health", "test_revision_roundtrip")
        ) else None
        for name in ("fixture-old","fixture-new"):
            release=self.versions/name;release.mkdir(mode=0o700)
            source = predecessor if predecessor and name == "fixture-old" else BIN
            binary = release / "entry"
            shutil.copyfile(source, binary)
            os.chmod(binary, 0o500)
            manifest={"version":1,"id":name,"protocol":cutover.PROTOCOL,"schema":self.schema,
                      "entry":"entry","no_auto_ddl":True,"files":{"entry":cutover.file_digest(binary,True)}}
            path=release/"manifest.json";path.write_text(json.dumps(manifest));os.chmod(path,0o400)
            os.chmod(release,0o500)
        if predecessor:
            self.assertNotEqual(
                cutover.file_digest(self.versions / "fixture-old/entry", True),
                cutover.file_digest(self.versions / "fixture-new/entry", True),
                "two-build drill requires distinct artifacts",
            )
        self.server=http.server.ThreadingHTTPServer(("127.0.0.1",0),FixtureHandler)
        self.server.payloads=[]
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True);self.thread.start()
        self.endpoint=f"http://127.0.0.1:{self.server.server_port}"
        self.ok("init-fixture","fixture-old")

    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.thread.join()
        for base,_,_ in os.walk(self.root): os.chmod(base,0o700)
        self.temp.cleanup()

    def cli(self,*args,prompt=None):
        env={"PATH":"/usr/bin:/bin","MEMPHIS_FIXTURE_OLLAMA_URL":self.endpoint}
        return subprocess.run([sys.executable,str(SCRIPT),"--root",str(self.root),*args],env=env,
                              input=prompt,text=True,capture_output=True,timeout=45)

    def ok(self,*args,prompt=None):
        result=self.cli(*args,prompt=prompt)
        self.assertEqual(result.returncode,0,result.stderr)
        return result.stdout.strip()

    def test_revision_roundtrip_with_closed_ingress(self):
        def chat(text):
            return json.loads(self.ok("launch", "--", "--chat", "fixture-session", prompt=text))

        first = chat("old release message")
        self.assertEqual(len(first["messages"]), 2)
        # Rehearse on an actual Memphis snapshot of the synthetic predecessor.
        # Keep the source aside and only run the candidate against the copy.
        self.ok("close-and-drain-fixture", "--timeout", "2")
        snapshot = self.root / "restored.sqlite"
        source = self.root / "original.sqlite"
        module = SCRIPT.with_name("backup-db-snapshot.mjs").as_uri()
        program = """
            import { snapshotDatabases, cleanupDatabaseSnapshots } from %s;
            import { copyFileSync, constants } from 'node:fs';
            import { join } from 'node:path';
            const [root, db, dest] = process.argv.slice(1);
            const snap = await snapshotDatabases({memphisRoot:root, databasePath:db});
            try {
                if (!snap.ok || snap.snapshotted.length !== 1) throw Error("snapshot failed");
                copyFileSync(join(snap.snapshotDir, snap.snapshotted[0].stagedPath),
                             dest, constants.COPYFILE_EXCL);
            } finally { cleanupDatabaseSnapshots(snap); }
        """ % json.dumps(module)
        subprocess.run(["node", "--input-type=module", "-e", program,
                        str(self.root), str(self.db), str(snapshot)], cwd=self.root,
                       check=True, timeout=30, env={"PATH": os.defpath, "HOME": str(self.root),
                                                  "TMPDIR": str(self.root)})
        snapshot.chmod(0o600)
        self.assertEqual(cutover.schema_fingerprint(snapshot), self.schema)
        original = self.db.read_bytes()
        self.db.rename(source)
        snapshot.rename(self.db)
        for release, text, count in (("fixture-new", "new release message", 4),
                                     ("fixture-old", "after rollback", 6)):
            self.ok("close-and-drain-fixture", "--timeout", "2")
            before = self.db.read_bytes()
            self.ok("activate", release)
            blocked = self.cli("launch", "--", "--chat", "fixture-session", prompt="blocked")
            self.assertEqual(blocked.returncode, 75)
            self.assertIn("ingress closed", blocked.stderr)
            self.assertEqual(self.db.read_bytes(), before)
            self.ok("reopen-fixture")
            view = chat(text)
            self.assertEqual(len(view["messages"]), count)
            self.assertEqual(view["messages"][:2], first["messages"])
            self.assertEqual(cutover.schema_fingerprint(self.db), self.schema)
        self.assertEqual(source.read_bytes(), original)
        self.assertEqual(len(self.server.payloads), 3)
        self.assertIn("new release message", json.dumps(self.server.payloads[-1]["messages"]))

    def test_native_health_two_turns_code_revert_and_no_schema_or_manifest_migration(self):
        self.ok("activate","fixture-new")
        self.assertEqual(self.db.read_bytes(),self.before)
        self.assertEqual(len(self.server.payloads),0,"metadata health must not call a model")
        reply=json.loads(self.ok("launch","--","--chat","fixture-session",prompt="fixture question"))
        self.assertEqual(reply["reply"],"NATIVE_CUTOVER_FIXTURE")
        self.assertEqual(reply["provider"],"ollama")
        self.assertEqual(reply["effective_context_window"],4096)
        self.assertEqual(cutover.schema_fingerprint(self.db),self.schema)
        self.assertFalse((self.root/"fixture-data/config/soul-manifest.json").exists())
        self.ok("activate","fixture-old")
        second=json.loads(self.ok("launch","--","--chat","fixture-session",prompt="continue fixture"))
        self.assertEqual(second["reply"],"NATIVE_CUTOVER_FIXTURE")
        self.assertEqual([msg["role"] for msg in second["messages"]],["user","assistant","user","assistant"])
        self.assertEqual(cutover.schema_fingerprint(self.db),self.schema)
        self.assertEqual(len(self.server.payloads),2)
        for payload in self.server.payloads:
            self.assertEqual(payload["options"]["num_ctx"],4096)
            self.assertLessEqual(payload["options"]["num_predict"],256)
            self.assertFalse(payload.get("tools"))

    def test_greeting_history_is_omitted_only_for_one_request(self):
        for prompt in ("previous fixture question", "Cześć!", "continue fixture"):
            reply = json.loads(self.ok("launch", "--", "--chat", "fixture-session", prompt=prompt))
        first, greeting, followup = self.server.payloads
        self.assertIn("previous fixture question", json.dumps(first["messages"]))
        self.assertEqual([m["role"] for m in greeting["messages"]], ["system", "user"])
        self.assertEqual(greeting["messages"][-1]["content"], "Cześć!")
        self.assertIn("previous fixture question", json.dumps(followup["messages"]))
        self.assertEqual(len(reply["messages"]), 6)
        self.assertEqual(cutover.schema_fingerprint(self.db), self.schema)

    def test_unsettled_turn_refused_before_any_new_state_or_model(self):
        with sqlite3.connect(self.db) as conn:
            conn.execute("INSERT INTO operator_turn_checkpoints(id,session_id,status,pending_json,updated_at) VALUES('prior','fixture-session','interrupted','[]','2026-01-01T00:00:00Z')")
        before=self.db.read_bytes()
        result=self.cli("launch","--","--chat","fixture-session",prompt="fixture question")
        self.assertEqual(result.returncode,75)
        self.assertIn("unfinished prior operation/turn",result.stderr)
        self.assertEqual(self.db.read_bytes(),before)
        self.assertEqual(len(self.server.payloads),0)
        activation=self.cli("activate","fixture-new")
        self.assertEqual(activation.returncode,75)
        self.assertIn("candidate health failed",activation.stderr)
        self.assertEqual(json.loads(self.ok("status"))["current"]["release"],"fixture-old")
        self.assertEqual(self.db.read_bytes(),before)

    def test_explicit_fixture_review_acknowledges_unknown_without_claiming_success_and_never_forces_running(self):
        interrupted="a"*32
        running="b"*32
        with sqlite3.connect(self.db) as conn:
            conn.execute("INSERT INTO operator_turn_checkpoints(id,session_id,status,pending_json,partial_text,partial_truncated,updated_at) VALUES(?,?,?,?,?,?,?)",
                         (interrupted,"fixture-session","interrupted",'[{"private":"fixture pending"}]',"fixture partial",1,"2026-01-01T00:00:00Z"))
            conn.execute("INSERT INTO operator_turn_checkpoints(id,session_id,status,pending_json,updated_at) VALUES(?,?,?,?,?)",
                         (running,"other-session","running","[]","2026-01-01T00:00:00Z"))
            conn.execute("INSERT INTO operator_tool_operations(id,session_id,tool_call_id,tool_name,status,arguments_json,result_summary,created_at,updated_at,turn_id) VALUES(?,?,?,?,?,?,?,?,?,?)",
                         ("op","fixture-session","call","fixture_tool","unknown",'{"fixture":"argument"}',"fixture result","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z",interrupted))
        before=self.db.read_bytes()
        review=json.loads(self.ok("review-fixture"))
        self.assertEqual(self.db.read_bytes(),before)
        self.assertEqual({turn["id"] for turn in review["turns"]},{interrupted,running})
        self.assertNotIn("fixture partial",json.dumps(review))
        self.assertNotIn("fixture pending",json.dumps(review))
        denied=self.cli("acknowledge-fixture",running,"--confirm-effects-unknown")
        self.assertEqual(denied.returncode,75)
        self.assertIn("only interrupted or blocked",denied.stderr)
        self.assertEqual(self.db.read_bytes(),before)
        denied=self.cli("acknowledge-fixture",interrupted)
        self.assertNotEqual(denied.returncode,0)
        self.assertEqual(self.db.read_bytes(),before)
        report=json.loads(self.ok("acknowledge-fixture",interrupted,"--confirm-effects-unknown"))
        self.assertFalse(report["completionConfirmed"])
        self.assertEqual(report["status"],"acknowledged")
        self.assertEqual(report["reviewedUnknownOperations"],1)
        with sqlite3.connect(self.db) as conn:
            row=conn.execute("SELECT status,pending_json,partial_text,partial_truncated FROM operator_turn_checkpoints WHERE id=?",(interrupted,)).fetchone()
            self.assertEqual(row,("acknowledged",'[{"private":"fixture pending"}]',"fixture partial",1))
            status,reviewed,summary=conn.execute("SELECT status,reviewed_at,result_summary FROM operator_tool_operations WHERE id='op'").fetchone()
            self.assertEqual(status,"unknown");self.assertIsNotNone(reviewed);self.assertEqual(summary,"fixture result")
            self.assertEqual(conn.execute("SELECT action,actor FROM operator_turn_recovery_audit WHERE turn_id=?",(interrupted,)).fetchone(),
                             ("acknowledge-unknown","explicit-fixture-operator"))
            self.assertEqual(conn.execute("SELECT status FROM operator_turn_checkpoints WHERE id=?",(running,)).fetchone()[0],"running")
        self.assertEqual(cutover.schema_fingerprint(self.db),self.schema)
        self.assertEqual(len(self.server.payloads),0)

    def test_oversized_input_is_refused_before_trimming_or_checkpoint(self):
        result = self.cli("launch", "--", "--chat", "fixture-session", prompt="x" + " " * (1024 * 1024))
        self.assertEqual(result.returncode, 75)
        self.assertIn("invalid prompt length", result.stderr)
        self.assertEqual(self.db.read_bytes(), self.before)
        self.assertEqual(self.server.payloads, [])

    def test_legacy_checkpoint_schema_is_refused(self):
        # Even a matching manifest cannot authorize an implicit schema upgrade.
        result = self.cli("launch", "--", "--chat", "fixture-session", prompt="fixture question")
        self.assertEqual(result.returncode, 75)
        self.assertIn("existing SQLite schema or connection is incompatible", result.stderr)
        self.assertEqual(self.db.read_bytes(), self.before)
        self.assertEqual(self.server.payloads, [])

    def test_absent_schema_contract_refused_before_state_write(self):
        with sqlite3.connect(self.db) as conn:
            conn.execute("CREATE TABLE changed_fixture(x)")
        before=self.db.read_bytes()
        result=self.cli("launch","--","--chat","fixture-session",prompt="fixture question")
        self.assertEqual(result.returncode,75)
        self.assertIn("exact SQLite schema differs",result.stderr)
        self.assertEqual(self.db.read_bytes(),before)
        self.assertEqual(len(self.server.payloads),0)


if __name__=="__main__":
    unittest.main(verbosity=2)
