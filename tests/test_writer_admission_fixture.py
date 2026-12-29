import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/"scripts/writer-admission-fixture.py"
SURFACES=["native-tui","ts-cli","ts-service","worker","backup-runner","wal-checkpoint","chain-integrity"]
PROGRAM="""#!/usr/bin/python3
import fcntl,os,sys,time
from pathlib import Path
surface=os.environ["MEMPHIS_WRITER_ADMISSION_SURFACE"]
fd=int(os.environ["MEMPHIS_WRITER_ADMISSION_FD"])
assert os.fstat(fd)
mode=os.environ["MEMPHIS_WRITER_ADMISSION_MODE"]
fcntl.flock(fd,(fcntl.LOCK_SH if mode=="shared" else fcntl.LOCK_EX)|fcntl.LOCK_NB)
root=Path(os.environ["HOME"])
if mode=="shared":
    (root/(surface+".ready")).write_text("held")
    deadline=time.monotonic()+15
    while not (root/(surface+".release")).exists() and time.monotonic()<deadline:
        time.sleep(.02)
    assert (root/(surface+".release")).exists()
print(surface)
"""


class WriterFixture(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix="ogar-writer-fixtures-")
        self.root=Path(self.temp.name)
        os.chmod(self.root,0o700)
        for directory in ("data","data/state","programs"):
            (self.root/directory).mkdir(mode=0o700)
        for name in SURFACES+["quiesce-check"]:
            file=self.root/"programs"/name
            file.write_text(PROGRAM);os.chmod(file,0o500)
    def tearDown(self):
        self.temp.cleanup()
    def cli(self,*args):
        return subprocess.run([sys.executable,str(SCRIPT),"--root",str(self.root),*args],capture_output=True,text=True,timeout=10)
    def test_external_host_jobs_stop_before_side_effects(self):
        for name in ("crons/monday-admin.sh", "crons/tuesday-code.sh", "scripts/backup-to-usb.sh"):
            with self.subTest(name=name):
                # Only execute the guard. If a check disappears, the test must
                # never fall through into host backup, network, or delivery code.
                text = (SCRIPT.parents[1] / name).read_text()
                guard, end, _ = text.partition("unset root marker")
                self.assertTrue(end)
                env = {"HOME": str(self.root), "PATH": "/nonexistent"}
                for extra in ({"MEMPHIS_WRITER_ADMISSION_REQUIRED": "1"},
                              {"MEMPHIS_CODE_CUTOVER_MODE": "no-ddl"}):
                    result = subprocess.run(["/bin/bash", "-c", guard + end],
                        env={**env, **extra}, cwd=self.root, capture_output=True, timeout=5)
                    self.assertEqual(result.returncode, 75)
                    self.assertIn(b"Host job refused", result.stderr)
                self.assertFalse((self.root / ".memphis").exists())

    @unittest.skipUnless(os.environ.get("MEMPHIS_TEST_USER_SYSTEMD") == "1", "requires user systemd")
    def test_transient_user_service_holds_lease_and_obeys_maintenance(self):
        sys.path.insert(0, str(SCRIPT.parent))
        try:
            from writer_lease import Admission, LeaseRefused
        finally:
            sys.path.pop(0)
        self.assertEqual(self.cli("enroll-fixture").returncode, 0)
        gate = Admission(self.root / "data/state")
        child = subprocess.Popen([sys.executable, "-B", str(SCRIPT), "--root", str(self.root),
                                  "systemd-run", "worker"], text=True,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            until = time.monotonic() + 6
            while not (self.root / "worker.ready").exists() and time.monotonic() < until and child.poll() is None:
                time.sleep(.025)
            self.assertTrue((self.root / "worker.ready").exists())
            with self.assertRaisesRegex(LeaseRefused, "drain timeout"):
                gate.close_and_drain(0)
            self.assertEqual(gate.mode(), "closed")
            denied = self.cli("systemd-run", "backup-runner")
            self.assertEqual(denied.returncode, 75, denied.stderr)
            self.assertFalse((self.root / "backup-runner.ready").exists())
            self.assertIsNone(child.poll())
        finally:
            (self.root / "worker.release").write_text("finish")
            _, err = child.communicate(timeout=10)
        self.assertEqual(child.returncode, 0, err)
        gate.close_and_drain(2)
        self.assertEqual(self.cli("quiesce").returncode, 0)
        gate.reopen()
        (self.root / "backup-runner.release").write_text("finish")
        self.assertEqual(self.cli("systemd-run", "backup-runner").returncode, 0)

    @unittest.skipUnless(os.environ.get("MEMPHIS_TEST_USER_SYSTEMD") == "1", "requires user systemd")
    def test_compiled_cli_and_worker_in_transient_units(self):
        node = shutil.which("node")
        self.assertIsNotNone(node)
        entry = SCRIPT.parents[1] / "dist/infra/cli/index.js"
        self.assertTrue(entry.is_file(), "build TypeScript before this integration test")
        data = self.root / "data"
        manifest = self.root / "manifest.json"
        manifest.write_text(json.dumps({"schemaVersion": 1, "id": "test-admission",
                                       "name": "Fixture skill", "description": "Fixture validation only."}))
        env = {"MEMPHIS_RUNTIME_ROOT": str(self.root), "MEMPHIS_ENV_FILE": str(self.root / "absent"),
               "DATABASE_URL": "file:" + str(data / "fixture.sqlite"), "NODE_ENV": "test",
               "DEFAULT_PROVIDER": "local-fallback", "MEMPHIS_SKIP_FIRST_RUN_CHECKS": "1"}
        for role, command in (("ts-cli", ["skills", "validate", "--file", str(manifest), "--json"]),
                              ("worker", ["worker", "status", "--json"]),
                              ("ts-service", ["serve"])):
            program = self.root / "programs" / role
            program.chmod(0o700)
            args = [node, str(entry), *command]
            program.write_text("#!/usr/bin/python3\nimport os\n"
                               f"os.environ.update({env!r})\nos.execv({node!r}, {args!r})\n")
            program.chmod(0o500)
        self.assertEqual(self.cli("enroll-fixture").returncode, 0)
        for role in ("ts-cli", "worker"):
            with self.subTest(role=role):
                run = self.cli("systemd-run", role)
                self.assertEqual(run.returncode, 0, run.stderr[-400:])
                self.assertTrue(json.loads(run.stdout)["ok"])

        # Match the systemd entry, then deliberately stop at the existing
        # singleton guard before the scheduler, gateway, or HTTP server starts.
        pid = data / "memphis.pid"
        holder = json.dumps({
            "pid": os.getpid(),
            "bootId": Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
            "startTime": int(Path("/proc/self/stat").read_text().rsplit(")", 1)[1].split()[19]),
        })
        pid.write_text(holder)
        service = self.cli("systemd-run", "ts-service")
        self.assertEqual(service.returncode, 13, service.stderr[-400:])
        self.assertIn("refusing to start", service.stderr)
        self.assertEqual(pid.read_text(), holder)

    @unittest.skipUnless(os.environ.get("MEMPHIS_TUI_FIXTURE_BIN"), "provide isolated TUI binary")
    def test_native_tui_checks_admission_before_client_startup(self):
        binary = Path(os.environ["MEMPHIS_TUI_FIXTURE_BIN"]).resolve(strict=True)
        data = self.root / "data"
        env = {"PATH": "/usr/bin:/bin", "HOME": str(self.root), "MEMPHIS_DATA_DIR": str(data),
               "MEMPHIS_RUNTIME_ROOT": str(self.root), "DEFAULT_PROVIDER": "local-fallback",
               "DATABASE_URL": "file:" + str(data / "fixture.sqlite")}
        args = [str(binary), "--check-only", "--json"]
        program = self.root / "programs/native-tui"
        program.chmod(0o700)
        program.write_text("#!/usr/bin/python3\nimport os\n"
                           f"os.environ.update({env!r})\nos.execv({str(binary)!r}, {args!r})\n")
        program.chmod(0o500)
        self.assertEqual(self.cli("enroll-fixture").returncode, 0)
        for extra in ({}, {"MEMPHIS_CODE_CUTOVER_MODE": "no-ddl"}):
            result = subprocess.run(args, cwd=self.root, env={**env, **extra},
                                    text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 75)
            self.assertFalse((data / "fixture.sqlite").exists())
        admitted = self.cli("systemd-run" if os.environ.get("MEMPHIS_TEST_USER_SYSTEMD") == "1" else "run", "native-tui")
        self.assertEqual(admitted.returncode, 0, admitted.stderr)
        self.assertEqual(json.loads(admitted.stdout)["data_dir"], str(data))

    def test_real_maintenance_entrypoints_require_the_matching_lease(self):
        node = shutil.which("node")
        self.assertIsNotNone(node)
        data = self.root / "data"
        chains = data / "chains"
        chains.mkdir(mode=0o700)
        commands = {
            "wal-checkpoint": [node, str(SCRIPT.with_name("wal-checkpoint.mjs")), "--dry-run"],
            "backup-runner": [node, str(SCRIPT.with_name("scheduled-backup-runner.mjs")),
                              "--data-dir", str(data), "--dry-run"],
            "chain-integrity": [node, str(SCRIPT.with_name("chain-integrity-sweep.mjs"))],
        }
        for name, command in commands.items():
            program = self.root / "programs" / name
            program.chmod(0o700)
            program.write_text(
                "#!/usr/bin/python3\nimport os\n"
                f"os.environ['CHAINS_DIR'] = {str(chains)!r}\n"
                f"os.execv({node!r}, {command!r})\n"
            )
            program.chmod(0o500)
        enrollment = self.cli("enroll-fixture")
        self.assertEqual(enrollment.returncode, 0, enrollment.stderr)
        for surface, command in commands.items():
            with self.subTest(surface=surface):
                denied = subprocess.run(command, cwd=self.root, capture_output=True, text=True,
                    env={"HOME": str(self.root), "MEMPHIS_DATA_DIR": str(data),
                         "CHAINS_DIR": str(chains), "MEMPHIS_WRITER_ADMISSION_REQUIRED": "1"},
                    timeout=10)
                self.assertNotEqual(denied.returncode, 0)
                self.assertIn("writer surface not admitted", denied.stderr)
                admitted = self.cli("systemd-run" if os.environ.get("MEMPHIS_TEST_USER_SYSTEMD") == "1" else "run", surface)
                self.assertEqual(admitted.returncode, 0, admitted.stderr)

    def test_all_registered_fixture_surfaces_hold_shared_lease_and_quiesce_exclusively(self):
        result=self.cli("enroll-fixture"); self.assertEqual(result.returncode,0,result.stderr)
        for surface in SURFACES:
            with self.subTest(surface=surface):
                child=subprocess.Popen([sys.executable,str(SCRIPT),"--root",str(self.root),"run",surface],
                                       stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
                try:
                    end=time.monotonic()+3
                    while not (self.root/(surface+".ready")).exists() and time.monotonic()<end:
                        time.sleep(.01)
                    self.assertTrue((self.root/(surface+".ready")).exists())
                    blocked=self.cli("quiesce")
                    self.assertEqual(blocked.returncode,75,blocked.stderr)
                    self.assertIn("writer lease busy",blocked.stderr)
                finally:
                    (self.root/(surface+".release")).write_text("finish")
                    out,err=child.communicate(timeout=5)
                self.assertEqual(child.returncode,0,err)
                self.assertEqual(out.strip(),surface)
                self.assertEqual(self.cli("quiesce").stdout.strip(),"quiesce-check")
    def test_missing_writer_fails_before_enrollment_and_tampered_program_is_refused(self):
        missing=self.root/"programs"/"wal-checkpoint"
        missing.unlink()
        self.assertEqual(self.cli("enroll-fixture").returncode,75)
        self.assertFalse((self.root/"data/state/writer-admission.json").exists())
        self.assertFalse((self.root/"data/state/writers.lock").exists())
        missing.write_text(PROGRAM);os.chmod(missing,0o500)
        self.assertEqual(self.cli("enroll-fixture").returncode,0)
        os.chmod(missing,0o700);missing.write_text(PROGRAM+"\n# tampered");os.chmod(missing,0o500)
        denied=self.cli("run","wal-checkpoint")
        self.assertEqual(denied.returncode,75)
        self.assertIn("digest mismatch",denied.stderr)


if __name__=="__main__": unittest.main(verbosity=2)
