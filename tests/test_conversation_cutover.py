import importlib.util
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "conversation-cutover.py"
spec = importlib.util.spec_from_file_location("cutover", SCRIPT)
cutover = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cutover)

ENTRY = """#!/usr/bin/python3
import os,sqlite3,sys,time
from pathlib import Path
root = Path(os.environ["HOME"])
assert os.environ["MEMPHIS_CODE_CUTOVER_MODE"] == "no-ddl"
assert os.fstat(int(os.environ["MEMPHIS_CUTOVER_LEASE_FD"]))
release = os.environ["MEMPHIS_CODE_RELEASE_ID"]
schema = os.environ["MEMPHIS_CUTOVER_SCHEMA"]
db = Path(os.environ["MEMPHIS_CUTOVER_DB"])
if sys.argv[1:] == ["--activation-health"]:
    if release == "bad":
        sys.exit(9)
    if release == "mutating":
        with sqlite3.connect(db) as conn:
            conn.execute("INSERT INTO messages VALUES ('health changed fixture')")
    else:
        with sqlite3.connect(db.as_uri() + '?mode=ro&immutable=1', uri=True) as conn:
            conn.execute("PRAGMA query_only=ON")
            conn.execute("SELECT count(*) FROM messages").fetchone()
    print(f"MEMPHIS_CUTOVER_HEALTH {release} {schema} memphis-conversation-lease-v1 no-ddl")
else:
    if sys.argv[1:] == ["--hold"]:
        (root / "ready").write_text("held")
        time.sleep(2)
    print(release)
"""


class CutoverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ogar-cutover-fixture-")
        self.root = Path(self.temp.name)
        os.chmod(self.root, 0o700)
        self.versions = self.root / "versions"
        self.versions.mkdir(mode=0o700)
        self.db = self.root / "state.sqlite"
        with sqlite3.connect(self.db) as conn:
            conn.execute("CREATE TABLE messages(content TEXT NOT NULL)")
            conn.execute("INSERT INTO messages VALUES ('old fixture message')")
            conn.execute("PRAGMA user_version=7")
        os.chmod(self.db,0o600)
        self.schema = cutover.schema_fingerprint(self.db)
        self.before=self.db.read_bytes()
        for release in ("old","new","bad","mutating"):
            self.make_release(release,self.schema)
        self.make_release("wrong-schema","0"*64)
        self.ok("init-fixture","old")

    def tearDown(self):
        # Fixture immutable dirs are owner-only; restore write permissions
        # only within this known temporary root to permit cleanup.
        for base,dirs,files in os.walk(self.root):
            os.chmod(base,0o700)
        self.temp.cleanup()

    def make_release(self, name, schema):
        root = self.versions/name
        root.mkdir(mode=0o700)
        entry=root/"entry"
        entry.write_text(ENTRY)
        os.chmod(entry,0o500)
        manifest={
            "version":1,"id":name,"protocol":cutover.PROTOCOL,
            "schema":schema,"entry":"entry","no_auto_ddl":True,
            "files":{"entry":cutover.file_digest(entry,immutable=True)}
        }
        path=root/"manifest.json"
        path.write_text(json.dumps(manifest))
        os.chmod(path,0o400)
        os.chmod(root,0o500)

    def cli(self,*args,point=None):
        env={"PATH":"/usr/bin:/bin"}
        if point:
            env["MEMPHIS_FIXTURE_KILL_POINT"]=point
        return subprocess.run([sys.executable,str(SCRIPT),"--root",str(self.root),*args],env=env,
                              capture_output=True,text=True,timeout=15)

    def ok(self,*args):
        result=self.cli(*args)
        self.assertEqual(result.returncode,0,result.stderr)
        return result.stdout.strip()

    def launch(self): return self.ok("launch")
    def current(self): return json.loads(self.ok("status"))
    def assert_unchanged(self): self.assertEqual(self.db.read_bytes(),self.before)

    def test_promote_launch_and_code_only_revert(self):
        self.assertEqual(self.launch(),"old")
        self.ok("activate","new")
        self.assertEqual(self.launch(),"new")
        self.ok("activate","old")
        self.assertEqual(self.launch(),"old")
        self.assert_unchanged()
        self.assertFalse(self.current()["productionReady"])

    def test_failed_health_rolls_code_pointer_back_without_data_restore(self):
        result=self.cli("activate","bad")
        self.assertEqual(result.returncode,75)
        self.assertIn("candidate health failed",result.stderr)
        self.assertEqual(self.launch(),"old")
        self.assertFalse((self.root/"activation.json").exists())
        self.assert_unchanged()

    def test_crash_recovery_matrix(self):
        for point in ("after-journal","after-pointer","after-health"):
            with self.subTest(point=point):
                child=self.cli("activate","new",point=point)
                self.assertEqual(child.returncode,-signal.SIGKILL,child.stderr)
                self.assertIn("pending activation",self.cli("launch").stderr)
                self.ok("recover")
                self.ok("recover")
                self.assertEqual(self.launch(),"old")
                self.assert_unchanged()
        child=self.cli("activate","new",point="after-committed-marker")
        self.assertEqual(child.returncode,-signal.SIGKILL)
        self.assertIn("pending activation",self.cli("launch").stderr)
        self.ok("recover")
        self.assertEqual(self.launch(),"new")
        self.assert_unchanged()
        self.ok("activate","old")
        child=self.cli("activate","new",point="after-commit")
        self.assertEqual(child.returncode,-signal.SIGKILL)
        self.ok("recover")
        self.assertEqual(self.launch(),"new")
        self.assert_unchanged()

    def test_committed_switch_preserves_later_writes_and_journal_on_recovery(self):
        child = self.cli("activate", "new", point="after-committed-marker")
        self.assertEqual(child.returncode, -signal.SIGKILL)
        with sqlite3.connect(self.db) as conn:
            conn.execute("INSERT INTO messages VALUES ('later fixture message')")
        paths = [self.db, self.root / "current.json", self.root / "activation.json"]
        before = [path.read_bytes() for path in paths]
        for _ in range(2):
            result = self.cli("recover")
            self.assertEqual(result.returncode, 75)
            self.assertIn("state changed before activation cleanup", result.stderr)
            self.assertIn("pending activation", self.cli("launch").stderr)
            self.assertEqual([path.read_bytes() for path in paths], before)

    def test_node_writer_retains_shared_lease_after_parent_closes_descriptor(self):
        import shutil
        node = shutil.which("node")
        self.assertIsNotNone(node)
        data = self.root / "fixture-data"
        state = data / "state"
        guard = (SCRIPT.parents[1] / "bin/writer-admission.mjs").as_uri()
        script = """
            import { verifyWriterAdmission, WRITER_SURFACES } from %s;
            import { writeFileSync } from 'node:fs';
            const data = process.env.MEMPHIS_DATA_DIR;
            writeFileSync(data + '/state/writer-admission.json', JSON.stringify({
                protocol: 'memphis-writer-admission-v1', version: 1,
                scope: 'synthetic-fixture-only', surfaces: WRITER_SURFACES
            }), { mode: 0o600, flag: 'wx' });
            verifyWriterAdmission(data, ['worker'], process.env);
            writeFileSync(data + '/ready', 'held');
            process.stdin.resume();
        """ % json.dumps(guard)
        with cutover.Store(self.root).lock(False) as fd:
            env = {"MEMPHIS_DATA_DIR": str(data), "MEMPHIS_WRITER_ADMISSION_REQUIRED": "1",
                   "MEMPHIS_WRITER_ADMISSION_SURFACE": "worker", "MEMPHIS_WRITER_ADMISSION_MODE": "shared",
                   "MEMPHIS_WRITER_ADMISSION_FD": str(fd),
                   "MEMPHIS_WRITER_ADMISSION_LOCK": str(state / "writers.lock")}
            child = subprocess.Popen([node, "--input-type=module", "-e", script],
                stdin=subprocess.PIPE, stderr=subprocess.PIPE, cwd=self.root, env=env, pass_fds=(fd,))
        try:
            until = time.monotonic() + 5
            while not (data / "ready").exists() and time.monotonic() < until and child.poll() is None:
                time.sleep(.02)
            self.assertTrue((data / "ready").exists())
            result = self.cli("activate", "new")
            self.assertEqual(result.returncode, 75)
            self.assertIn("writer lease busy", result.stderr)
        finally:
            _, err = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0, err)
        self.ok("activate", "new")
        self.assertEqual(self.launch(), "new")
        self.assert_unchanged()

    def test_shared_writer_lease_blocks_activation(self):
        child=subprocess.Popen([sys.executable,str(SCRIPT),"--root",str(self.root),"launch","--","--hold"],
                               env={"PATH":"/usr/bin:/bin"},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            until=time.monotonic()+4
            while not (self.root/"ready").exists() and time.monotonic()<until:
                time.sleep(.02)
            self.assertTrue((self.root/"ready").exists())
            result=self.cli("activate","new")
            self.assertIn("writer lease busy",result.stderr)
            self.assertEqual(result.returncode,75)
        finally:
            out,err=child.communicate(timeout=10)
        self.assertEqual(child.returncode,0,err)
        self.assertEqual(out.strip(),"old")
        self.assertEqual(self.launch(),"old")
        self.assert_unchanged()

    def test_bad_release_digest_and_exact_schema_are_refused(self):
        result=self.cli("activate","wrong-schema")
        self.assertIn("exact SQLite schema differs",result.stderr)
        candidate=self.versions/"new"/"entry"
        os.chmod(candidate,0o700)
        candidate.write_text(ENTRY+"\n# tampered")
        os.chmod(candidate,0o500)
        result=self.cli("activate","new")
        self.assertIn("release file digest mismatch",result.stderr)
        self.assertEqual(self.launch(),"old")
        self.assert_unchanged()

    def test_untracked_files_and_symlinks_refused(self):
        directory=self.versions/"new"
        os.chmod(directory,0o700)
        marker=directory/"untracked"
        marker.symlink_to(self.db)
        os.chmod(directory,0o500)
        result=self.cli("activate","new")
        self.assertIn("unexpected release file",result.stderr)
        self.assertEqual(self.launch(),"old")
        self.assert_unchanged()

    def test_unsettled_wal_companion_refuses_without_reading_or_checkpointing(self):
        companion=Path(str(self.db)+"-wal")
        companion.write_bytes(b"fixture WAL marker")
        result=self.cli("activate","new")
        self.assertIn("SQLite companion exists",result.stderr)
        self.assertEqual(companion.read_bytes(),b"fixture WAL marker")
        self.assert_unchanged()

    def test_health_mutation_blocks_rollback_and_launch_leaving_evidence(self):
        result=self.cli("activate","mutating")
        self.assertEqual(result.returncode,75,result.stderr)
        self.assertIn("fixture state changed during activation",result.stderr)
        self.assertTrue((self.root/"activation.json").exists())
        self.assertIn("pending activation",self.cli("launch").stderr)
        self.assertIn("fixture state changed during activation",self.cli("recover").stderr)

    def test_production_marker_never_enables_unsupported_activation(self):
        path=self.root/"enrollment.json"
        value=json.loads(path.read_text())
        value["scope"]="production"
        path.write_text(json.dumps(value))
        result=self.cli("activate","new")
        self.assertEqual(result.returncode,75)
        self.assertIn("production enrollment unavailable",result.stderr)
        self.assert_unchanged()


if __name__ == "__main__":
    unittest.main(verbosity=2)
