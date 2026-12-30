"""Desktop admission end to end. Build the release binary first, then run this file."""
import fcntl
import json
import os
from pathlib import Path
import sqlite3
import subprocess as sp
import sys
import tempfile
import unittest

APP = Path(__file__).resolve().parent
SUPERVISOR = APP.parents[1] / "scripts/writer-supervisor.py"
DESKTOP = APP / "target/release/memphis-desktop"
LAUNCH = ["node", str(APP / "launch.mjs")]


@unittest.skipUnless(sys.platform == "linux", "the writer supervisor requires Linux")
class DesktopAdmission(unittest.TestCase):
    def setUp(self):
        if not DESKTOP.is_file():
            self.fail("Build Memphis Desktop before testing admission")
        sandbox = tempfile.TemporaryDirectory(prefix="memphis-admission-desktop-")
        self.addCleanup(sandbox.cleanup)
        self.root = Path(sandbox.name).resolve()
        self.data = self.root / "data"
        self.data.mkdir(mode=0o700)
        (self.data / "config").mkdir(mode=0o700)
        (self.data / "config/first-run.json").write_text(json.dumps({
            "schemaVersion": 1, "initializedAt": "2026-01-01T00:00:00Z",
            "mode": "minimal-baseline", "createdChains": [], "createdBlocks": 0,
            "origin": "controlled-init", "summary": "Admission fixture",
        }))
        self.db = self.data / "memphis.db"
        with sqlite3.connect(self.db) as db:
            db.execute("PRAGMA user_version=1")
        (self.root / "empty.env").touch()
        installed = self.root / ".local/lib/memphis-desktop/memphis-desktop"
        installed.parent.mkdir(parents=True)
        installed.symlink_to(DESKTOP)
        self.env = {
            "PATH": os.environ["PATH"], "HOME": str(self.root), "LANG": "C.UTF-8",
            "MEMPHIS_RUNTIME_ROOT": str(self.root), "MEMPHIS_ENV_FILE": str(self.root / "empty.env"),
            "MEMPHIS_DATA_DIR": str(self.data), "DATABASE_URL": "file:" + str(self.db),
            "DEFAULT_PROVIDER": "local-fallback",
        }
        self.supervise = [sys.executable, "-I", "-B", str(SUPERVISOR), "--data-dir", str(self.data)]
        self.check = [*LAUNCH, "--check-only"]
        self.admit = [*self.supervise, "run", "native-desktop", "--"]
        self.marker = self.data / "state/writer-admission.json"

    def call(self, cmd, code=0, **env):
        proc = sp.run(cmd, env={**self.env, **env}, cwd=self.root, timeout=30,
                      text=True, capture_output=True)
        if code is None:
            self.assertNotEqual(proc.returncode, 0)
            self.assertFalse(proc.stdout)
        else:
            self.assertEqual(proc.returncode, code, proc.stderr)
        return proc.stdout

    def accepted(self, cmd):
        status = json.loads(self.call(cmd))
        self.assertTrue(status["ok"])
        self.assertEqual(status["engine"], "memphis-operator")

    def enroll(self):
        self.call([*self.supervise, "enroll", "--confirm"])
        marker = json.loads(self.marker.read_text())
        self.assertEqual(marker["version"], 2)
        self.assertEqual(marker["surfaces"][-1], "native-desktop")
        return marker

    def test_checkout_installed_and_handoff(self):
        self.accepted(self.check)
        self.enroll()
        for cmd in (self.check, [*LAUNCH, "--installed", "--check-only"],
                    [str(DESKTOP), "--check-only"]):
            self.accepted(self.admit + cmd)
        self.assertEqual(json.loads(self.call([*self.supervise, "status"]))["writers"], "idle")
        self.call([*self.supervise, "close", "--timeout", "1"])
        self.call(self.admit + self.check, 75)
        self.assertIn("Memphis Desktop", self.call([*LAUNCH, "--version"]))
        self.call([*self.supervise, "reopen"])
        with (self.data / "state/writers.lock").open("r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.call(self.admit + self.check, 75)
        self.accepted(self.admit + self.check)

    def test_supervised_tool_check_enforces_both_tiers(self):
        self.enroll()
        command = [*LAUNCH, "--check-tools"]
        self.call(command, None)
        report = json.loads(self.call(self.admit + command))
        self.assertTrue(report["ok"])
        self.assertTrue(report["execTier0Denied"])
        self.assertTrue(report["execTier2"])

    def test_refused_before_database_changes(self):
        initial = self.db.read_bytes()
        for cmd in (self.check, [str(DESKTOP), "--check-only"]):
            self.call(cmd, None, MEMPHIS_WRITER_ADMISSION_FD="10")
        self.enroll()
        for cmd in (self.check, [str(DESKTOP), "--check-only"]):
            self.call(cmd, None)
            self.call([*self.supervise, "run", "native-tui", "--", *cmd], None)
        self.assertEqual(initial, self.db.read_bytes())
        self.assertEqual(list(self.data.glob("memphis.db-*")), [])

    def test_legacy_and_mixed_markers(self):
        marker = self.enroll()
        legacy = {**marker, "version": 1, "protocol": "memphis-writer-admission-v1",
                  "surfaces": marker["surfaces"][:-1]}
        for candidate in (legacy, {**marker, "version": 1},
                          {**marker, "protocol": legacy["protocol"]},
                          {**marker, "surfaces": legacy["surfaces"]}):
            self.marker.write_text(json.dumps(candidate))
            self.call(self.admit + self.check, 75)
        self.marker.write_text(json.dumps(marker))
        self.accepted(self.admit + self.check)


if __name__ == "__main__":
    unittest.main()
