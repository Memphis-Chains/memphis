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
INSTALLED = "--installed" in sys.argv
BLOOD = "--blood" in sys.argv
LAUNCH = [str(Path.home() / ".local/bin/memphis-desktop")] if INSTALLED else ["node", str(APP / "launch.mjs")]
PROMPT = "Memphis Linux GUI test"


def enter_prompt():
    # The window is visible before WebKit has focused the input. In the
    # disposable Xvfb session confirm the selection before submitting once.
    selection = None
    if os.environ.get("MEMPHIS_DESKTOP_XVFB_TEST") == "1":
        try:
            import gi
            gi.require_version("Gtk", "3.0")
            gi.require_version("Gdk", "3.0")
            from gi.repository import Gdk, Gtk
            selection = Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
        except (ImportError, ValueError):
            pass
    if selection is None:
        time.sleep(6)
    for _ in range(8):
        sp.run(["xdotool", "key", "ctrl+a"], check=True, timeout=5)
        sp.run(["xdotool", "type", "--delay", "45", PROMPT], check=True, timeout=5)
        if selection is None:
            break
        sp.run(["xdotool", "key", "ctrl+a"], check=True, timeout=5)
        time.sleep(0.2)
        if selection.wait_for_text() == PROMPT:
            sp.run(["xdotool", "key", "End"], check=True, timeout=5)
            break
        time.sleep(0.5)
    else:
        raise RuntimeError("The composer did not accept the complete test message")
    sp.run(["xdotool", "key", "Return"], check=True, timeout=5)


def run_window():
    proc = sp.Popen(LAUNCH + (["--blood"] if BLOOD else []))
    try:
        window = sp.check_output(
            ["xdotool", "search", "--sync", "--onlyvisible", "--name",
             "^Memphis .*Blood$" if BLOOD else "^Memphis$"],
            text=True, timeout=25,
        ).splitlines()[0]
        sp.run(["xdotool", "windowfocus", "--sync", window], check=True, timeout=5)
        enter_prompt()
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
                        if BLOOD:
                            assert first[0].startswith("desktop-blood-")
                        print("OK —", "Blood" if BLOOD else "WebKit", "IPC, local engine, saved conversation")
                        return
                time.sleep(0.5)
            raise RuntimeError("No complete turn in the isolated database")
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=8)


def mission_window():
    """Two Tauri launches, a persisted draft and a single operator turn in Xvfb."""
    if os.environ.get("MEMPHIS_DESKTOP_XVFB_TEST") != "1":
        raise RuntimeError("Run through smoke.py with Xvfb")
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, Gtk

    db = Path.home() / ".local/share/memphis-desktop/workspace-v1.sqlite3"
    transcript = Path(os.environ["MEMPHIS_DATA_DIR"]) / "memphis.db"

    def cmd(*args):
        return sp.check_output(["xdotool", *args], text=True, timeout=20).strip()

    def key(name):
        cmd("key", "--clearmodifiers", name)
        time.sleep(0.35)

    def text(value):
        cmd("type", "--delay", "28", value)

    def wait(check, why):
        for _ in range(75):
            try:
                if check():
                    return
            except (sqlite3.Error, IndexError, TypeError):
                pass
            time.sleep(0.2)
        raise RuntimeError(why)

    def query(file, sql):
        with sqlite3.connect(file.as_uri() + "?mode=ro", uri=True) as conn:
            return conn.execute(sql).fetchone()[0]

    def board():
        return json.loads(query(db, "SELECT content FROM boards"))

    def start():
        proc = sp.Popen(LAUNCH)
        try:
            window = cmd("search", "--sync", "--onlyvisible", "--name", "^Memphis$").splitlines()[0]
            cmd("windowfocus", "--sync", window)
            wait(db.exists, "Missing desktop database")
            time.sleep(2)
            return proc
        except BaseException:
            stop(proc)
            raise

    def stop(proc):
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=8)

    draft = "Local draft 789"
    proc = start()
    try:
        text(draft)
        wait(lambda: query(db, "SELECT draft FROM notes WHERE session=''") == draft,
             "Draft not saved")
    finally:
        stop(proc)
    proc = start()
    try:
        # A visible WebKit window can still be waiting for its persisted draft.
        selection = Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
        for _ in range(12):
            key("ctrl+a")
            if selection.wait_for_text() == draft:
                break
        else:
            raise RuntimeError("Draft not restored")
        key("alt+d")
        time.sleep(1.5)
        key("ctrl+shift+p")
        text("Memphis fixture")
        key("ctrl+Return")
        wait(lambda: len(board()["projects"]) == 1, "Project missing")
        key("ctrl+shift+n")
        text("Check this synthetic assignment")
        key("ctrl+Return")
        wait(lambda: board()["tasks"][0]["status"] == "queued", "Task missing")
        key("ctrl+Return")
        time.sleep(0.6)
        assert board()["tasks"][0]["status"] == "queued", "Preview ran the task"
        key("Tab")
        key("Return")
        wait(lambda: board()["tasks"][0]["status"] == "review", "No result for review")
        assert query(transcript, "SELECT count(*) FROM operator_chat_messages WHERE role='user'") == 1
        assert query(transcript, "SELECT count(*) FROM operator_chat_messages WHERE role='assistant' AND provider='local-fallback'") == 1
        assert query(transcript, "SELECT session_id FROM operator_chat_messages WHERE role='assistant'") == board()["tasks"][0]["session"]
        assert query(db, "SELECT draft FROM notes WHERE session=''") == draft
        print("OK — Mission Control, restored draft, explicit dispatch, one answer for review")
    finally:
        stop(proc)


def main():
    with tempfile.TemporaryDirectory(prefix="memphis-desktop-") as directory:
        root = Path(directory)
        for folder in ("home", "run", "data/config", "tmp"):
            (root / folder).mkdir(parents=True, mode=0o700)
        if INSTALLED:
            # Only expose the selected executables to the disposable test profile.
            files = [".local/bin/memphis-desktop", ".local/lib/memphis-desktop/memphis-desktop"]
            if BLOOD:
                files.append(".local/lib/memphis-desktop/memphis-blood")
            for name in files:
                source = Path.home() / name
                if not source.is_file():
                    raise RuntimeError("Run npm run desktop:install before testing --installed")
                link = root / "home" / name
                link.parent.mkdir(parents=True, exist_ok=True)
                link.symlink_to(source)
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
                    sys.executable, str(Path(__file__).resolve()), "--window",
                    *(["--installed"] if INSTALLED else []),
                    *(["--blood"] if BLOOD else []),
                    *(["--mission"] if "--mission" in sys.argv else [])],
                   env={**env, "MEMPHIS_DESKTOP_XVFB_TEST": "1"}, cwd=root, check=True, timeout=150 if "--mission" in sys.argv else 85)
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
    if BLOOD and (not INSTALLED or "--mission" in sys.argv):
        sys.exit("Use --blood with --installed, in chat mode.")
    if "--window" in sys.argv:
        if "--mission" in sys.argv:
            mission_window()
        else:
            run_window()
    else:
        main()
