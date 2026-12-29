"""Exercise the actual WebKit window and Rust engine, without using the operator's data."""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess as sp
import sys
import tempfile
import time

APP = Path(__file__).resolve().parent
LAUNCH = ["node", str(APP / "launch.mjs")]
PROMPT = "Memphis Linux GUI test"


def run_window():
    proc = sp.Popen(LAUNCH)
    try:
        window = sp.check_output(
            ["xdotool", "search", "--sync", "--onlyvisible", "--name", "^Memphis$"],
            text=True, timeout=25,
        ).splitlines()[0]
        sp.run(["xdotool", "windowfocus", "--sync", window], check=True, timeout=5)
        time.sleep(3)
        sp.run(["xdotool", "type", "--delay", "45", PROMPT], check=True)
        sp.run(["xdotool", "key", "Return"], check=True)
        db = Path(os.environ["MEMPHIS_DATA_DIR"]) / "memphis.db"
        with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as conn:
            for _ in range(60):
                if proc.poll() is not None:
                    raise RuntimeError("Window closed before the answer")
                if conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='operator_chat_messages'"
                ).fetchone():
                    rows = conn.execute(
                        "SELECT session_id,role,display_content,provider "
                        "FROM operator_chat_messages ORDER BY sequence"
                    ).fetchall()
                    if len(rows) == 2:
                        first, second = rows
                        assert first[0].startswith("desktop-") and second[0] == first[0]
                        assert first[1:3] == ("user", PROMPT)
                        assert second[1] == "assistant" and second[2] and second[3] == "local-fallback"
                        print("OK — desktop IPC, local engine, saved conversation")
                        return
                time.sleep(0.5)
            raise RuntimeError("No complete turn in the isolated database")
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=8)


def main():
    with tempfile.TemporaryDirectory(prefix="memphis-desktop-") as directory:
        root = Path(directory)
        for folder in ("home", "run", "data/config", "tmp"):
            (root / folder).mkdir(parents=True, mode=0o700)
        (root / "isolated.env").touch()
        (root / "data/config/first-run.json").write_text(json.dumps({
            "schemaVersion": 1, "initializedAt": "2026-01-01T00:00:00Z",
            "mode": "minimal-baseline", "createdChains": [], "createdBlocks": 0,
            "origin": "controlled-init", "summary": "Desktop smoke test",
        }))
        with sqlite3.connect(root / "data/memphis.db") as conn:
            conn.execute("PRAGMA user_version=1")
        env = {
            "PATH": os.environ["PATH"], "HOME": str(root / "home"), "LANG": "C.UTF-8",
            "XDG_RUNTIME_DIR": str(root / "run"), "TMPDIR": str(root / "tmp"),
            "MEMPHIS_RUNTIME_ROOT": str(root), "MEMPHIS_ENV_FILE": str(root / "isolated.env"),
            "MEMPHIS_DATA_DIR": str(root / "data"), "DATABASE_URL": "file:" + str(root / "data/memphis.db"),
            "DEFAULT_PROVIDER": "local-fallback", "GIO_USE_VFS": "local", "GTK_USE_PORTAL": "0",
        }
        check = sp.check_output(LAUNCH + ["--check-only"], text=True, env=env, cwd=root)
        status = json.loads(check)
        assert status["ok"] and status["engine"] == "memphis-operator"
        assert status["version"] == json.loads((APP.parent.parent / "package.json").read_text())["version"]
        for flag in ("MEMPHIS_WRITER_ADMISSION_REQUIRED", "MEMPHIS_CODE_CUTOVER_MODE"):
            blocked = sp.run(LAUNCH + ["--check-only"], cwd=root, env={**env, flag: "1"}, capture_output=True)
            assert blocked.returncode != 0 and not blocked.stdout
        print("OK — version, startup, writer admission and cutover guards", flush=True)
        if "--no-window" in sys.argv:
            return
        sdk = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "memphis-desktop/sdk/usr"
        if not (shutil.which("xvfb-run") and shutil.which("xdotool")) and sdk.is_dir():
            env["PATH"] = str(sdk / "bin") + ":" + env["PATH"]
            env["LD_LIBRARY_PATH"] = str(sdk / "lib" / sp.check_output(["cc", "-print-multiarch"],text=True).strip())
        try:
            sp.run(["xvfb-run", "-a", "-s", "-screen 0 1366x920x24", "dbus-run-session", "--",
                    sys.executable, str(Path(__file__).resolve()), "--window"],
                   env=env, cwd=root, check=True, timeout=85)
        finally:
            # D-Bus may exit slightly before its GVFS and document portal mounts.
            # Do not let TemporaryDirectory traverse them while they disconnect.
            prefix = str(root / "run") + "/"
            for _ in range(100):
                mounts = Path("/proc/self/mountinfo").read_text().splitlines()
                if not any(row.split()[4].startswith(prefix) for row in mounts):
                    break
                time.sleep(0.1)



if __name__ == "__main__":
    if "--window" in sys.argv:
        run_window()
    else:
        main()
