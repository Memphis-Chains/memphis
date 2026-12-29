import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/writer-supervisor.py"
ADMISSION = ROOT / "bin/writer-admission.mjs"
SURFACES = ["native-tui", "ts-cli", "ts-service", "worker", "backup-runner", "wal-checkpoint", "chain-integrity"]
NODE = shutil.which("node")


def clean_env():
    env = {k: v for k, v in os.environ.items() if not k.startswith("MEMPHIS_")}
    env["PATH"] = os.environ.get("PATH", "/usr/bin:/bin")
    return env


def admit_script(surface):
    return (
        "import { verifyWriterAdmission } from " + json.dumps(ADMISSION.as_uri()) + ";\n"
        f"verifyWriterAdmission(process.env.MEMPHIS_DATA_DIR, [{json.dumps(surface)}], process.env);\n"
        "console.log('admitted', process.env.MEMPHIS_WRITER_ADMISSION_SURFACE);\n"
    )


class WriterSupervisor(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="memphis-writer-supervisor-")
        self.root = Path(self.temp.name)
        os.chmod(self.root, 0o700)

    def tearDown(self):
        self.temp.cleanup()

    def cli(self, *args, env=None):
        return subprocess.run(
            [sys.executable, "-I", "-B", str(SCRIPT), "--data-dir", str(self.root), *args],
            capture_output=True,
            text=True,
            timeout=30,
            env=env or clean_env(),
        )

    def enroll(self):
        result = self.cli("enroll", "--confirm")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_enroll_writes_the_production_marker_once(self):
        self.assertEqual(self.cli("enroll").returncode, 75, "enroll without --confirm must refuse")
        self.assertFalse((self.root / "state").exists())
        self.enroll()
        state = self.root / "state"
        self.assertEqual(state.lstat().st_mode & 0o777, 0o700)
        marker = json.loads((state / "writer-admission.json").read_text())
        self.assertEqual(marker["scope"], "production")
        self.assertEqual(marker["version"], 1)
        self.assertEqual(marker["protocol"], "memphis-writer-admission-v1")
        self.assertEqual(marker["surfaces"], SURFACES)
        self.assertTrue(marker["enrolled_at"].strip())
        self.assertEqual(json.loads((state / "writer-ingress.json").read_text()), {"version": 1, "mode": "open"})
        for name in ("writers.lock", "writer-ingress.lock", "writer-admission.json", "writer-ingress.json"):
            self.assertEqual((state / name).lstat().st_mode & 0o777, 0o600, name)
        again = self.cli("enroll", "--confirm")
        self.assertEqual(again.returncode, 75)
        self.assertIn("already enrolled", again.stderr)

    def test_run_hands_the_child_a_lease_the_node_verifier_accepts(self):
        if NODE is None:
            self.skipTest("node is required for the cross-language admission check")
        self.enroll()
        result = self.cli("run", "ts-cli", "--", NODE, "--input-type=module", "-e", admit_script("ts-cli"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("admitted ts-cli", result.stdout)
        # without the supervisor the same check refuses now that a marker exists
        direct = subprocess.run(
            [NODE, "--input-type=module", "-e", admit_script("ts-cli")],
            capture_output=True,
            text=True,
            timeout=30,
            env={**clean_env(), "MEMPHIS_DATA_DIR": str(self.root)},
        )
        self.assertNotEqual(direct.returncode, 0)
        self.assertIn("writer surface not admitted", direct.stderr)

    def test_closed_gate_refuses_new_writers_and_reopen_restores_them(self):
        self.enroll()
        closed = self.cli("close", "--timeout", "1")
        self.assertEqual(closed.returncode, 0, closed.stderr)
        self.assertEqual(json.loads(closed.stdout)["gate"], "closed")
        refused = self.cli("run", "ts-cli", "--", "true")
        self.assertEqual(refused.returncode, 75)
        self.assertIn("writer ingress closed for maintenance", refused.stderr)
        self.assertEqual(self.cli("reopen").returncode, 0)
        self.assertEqual(self.cli("run", "ts-cli", "--", "true").returncode, 0)

    def test_drain_timeout_refuses_close_and_leaves_the_gate_closed(self):
        self.enroll()
        holder = subprocess.Popen(
            [sys.executable, "-I", "-B", str(SCRIPT), "--data-dir", str(self.root),
             "run", "worker", "--", sys.executable, "-c", "import time; time.sleep(3)"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        try:
            until = time.monotonic() + 5
            state = None
            while time.monotonic() < until:
                state = json.loads(self.cli("status").stdout)
                if state["writers"] == "busy":
                    break
                time.sleep(0.05)
            self.assertEqual(state["writers"], "busy")
            refused = self.cli("close", "--timeout", "0.2")
            self.assertEqual(refused.returncode, 75)
            self.assertIn("drain timeout", refused.stderr)
            after = json.loads(self.cli("status").stdout)
            self.assertEqual(after["gate"], "closed")
        finally:
            holder.wait(timeout=10)
            holder.stdout.close()
            holder.stderr.close()

    def test_window_reopens_even_when_the_command_fails(self):
        self.enroll()
        probe = (
            "import json,pathlib,sys;"
            "m=json.loads(pathlib.Path(sys.argv[1]).read_text())['mode'];"
            "print('mode', m); sys.exit(7)"
        )
        result = self.cli(
            "window", "--timeout", "2", "--", sys.executable, "-c", probe,
            str(self.root / "state/writer-ingress.json"),
        )
        self.assertEqual(result.returncode, 7)
        self.assertIn("mode closed", result.stdout)
        self.assertEqual(json.loads(self.cli("status").stdout)["gate"], "open")

    def test_a_partial_or_wrong_marker_is_refused(self):
        self.enroll()
        marker = self.root / "state/writer-admission.json"
        record = json.loads(marker.read_text())
        for broken in (
            {k: v for k, v in record.items() if k != "enrolled_at"},
            {**record, "scope": "synthetic-fixture-only"},
            {**record, "surfaces": SURFACES[:-1]},
            {**record, "enrolled_at": ""},
            {**record, "extra": 1},
        ):
            marker.write_text(json.dumps(broken))
            os.chmod(marker, 0o600)
            result = self.cli("run", "ts-cli", "--", "true")
            self.assertEqual(result.returncode, 75, broken)
            self.assertIn("production enrollment unavailable", result.stderr)
            self.assertNotIn("Traceback", result.stderr)

    def test_status_reports_marker_gate_and_lease(self):
        out = json.loads(self.cli("status").stdout)
        self.assertEqual(out["statePresent"], False)
        self.enroll()
        out = json.loads(self.cli("status").stdout)
        self.assertEqual((out["marker"], out["gate"], out["writers"]), ("production", "open", "idle"))


if __name__ == "__main__":
    unittest.main()
