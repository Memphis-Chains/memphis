#!/usr/bin/env python3
"""Exercise a real Rust TUI against a disposable, loopback-only model in a PTY."""
import argparse
import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import pty
import select
import signal
import struct
import subprocess
import tempfile
import termios
import threading
import time

PROMPT = "Łódź pamięta 東京"
MODEL = "synthetic:1"


class ModelHandler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_json(self, payload):
        self.wfile.write((json.dumps(payload) + "\n").encode())
        self.wfile.flush()

    def begin(self, stream=False):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson" if stream else "application/json")
        self.end_headers()

    def do_GET(self):
        self.begin()
        self.send_json({"models": [{"name": MODEL, "model": MODEL, "details": {"family": "llama"}}]})

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/api/show":
            self.begin()
            self.send_json({"model_info": {"llama.context_length": 8192},
                            "capabilities": ["completion", "tools"]})
            return
        if self.path != "/api/chat":
            self.send_error(404)
            return
        if self.server.fail.is_set():
            self.server.failed_request.set()
            self.send_error(503)
            return
        if PROMPT in json.dumps(data["messages"], ensure_ascii=False):
            self.server.received.set()
        self.begin(stream=True)
        self.send_json({"model": MODEL, "done": False,
                        "message": {"role": "assistant", "thinking": "PRIVATE_MODEL_MARKER"}})
        time.sleep(0.65)
        for i in range(120):
            try:
                self.send_json({"model": MODEL, "done": i == 119,
                                "message": {"role": "assistant", "content": "echo " if i else "TESTFRAGMENT "}})
            except OSError:
                # The TUI closes the connection while the stream is active.
                return
            time.sleep(0.1)


def resize(fd, rows, columns):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


def exercise(exe, runtime, root, server):
    data = root / "data"
    data.mkdir(mode=0o700)
    env = {
        "PATH": "/usr/bin:/bin", "HOME": str(root), "LANG": "C.UTF-8", "TERM": "xterm-256color",
        "MEMPHIS_DATA_DIR": str(data), "MEMPHIS_RUNTIME_ROOT": str(runtime),
        "MEMPHIS_ENV_FILE": str(root / "absent"), "DATABASE_URL": "file:" + str(data / "db.sqlite"),
        "DEFAULT_PROVIDER": "ollama", "OLLAMA_URL": f"http://127.0.0.1:{server.server_port}",
        "OLLAMA_MODEL": MODEL, "MEMPHIS_OPERATOR_MAX_TOOL_TIER": "0", "MEMPHIS_SKIP_FIRST_RUN_CHECKS": "1",
    }
    master, slave = pty.openpty()
    resize(slave, 38, 120)
    attributes = termios.tcgetattr(slave)
    out = bytearray()

    def pump(seconds, until=None):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.06)[0]:
                out.extend(os.read(master, 65536))
            if until and until():
                return
            if proc.poll() is not None:
                break

    def submit(message):
        os.write(master, ("\x1b[200~" + message + "\x1b[201~").encode())
        pump(0.25)
        os.write(master, b"\r")

    proc = None
    try:
        proc = subprocess.Popen([str(exe)], cwd=root, env=env, stdin=slave, stdout=slave,
                                stderr=slave, start_new_session=True)
        pump(18, lambda: b"\x1b[?1049h" in out)
        assert b"\x1b[?1049h" in out, "no alternate screen"
        pump(0.5)
        resize(slave, 29, 94)
        os.kill(proc.pid, signal.SIGWINCH)
        pump(0.3)
        submit(PROMPT)
        pump(18, lambda: b"TESTFRAGMENT" in out)
        assert server.received.is_set(), "Unicode prompt did not reach provider"
        assert b"analizuje" in out, "no model activity signal"
        assert b"PRIVATE_MODEL_MARKER" not in out, "unexpected model payload"
        assert b"TESTFRAGMENT" in out, "no streamed data"
        out.clear()
        os.write(master, b"\x03")
        pump(7, lambda: b"cancelled" in out.lower())
        assert proc.poll() is None and b"cancel" in out.lower(), "cancel was not acknowledged"
        pump(0.4)
        server.fail.set()
        out.clear()
        submit("druga próba")
        pump(15, lambda: server.failed_request.is_set() and b"503" in out)
        assert server.failed_request.is_set(), "second request did not reach test server"
        assert any(token in out.lower() for token in (b"503", b"error", b"unavailable", b"failed",
                                                      "błąd".encode())), "no failure notice"
        pump(0.5)
        os.write(master, b"\x03")
        pump(8)
        assert proc.wait(timeout=2) == 0, "unclean exit"
        assert termios.tcgetattr(slave) == attributes, "terminal attributes not restored"
        try:
            os.killpg(proc.pid, 0)
        except ProcessLookupError:
            pass
        else:
            raise RuntimeError("TUI process group still active")
    finally:
        if proc is not None and proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=5)
        os.close(master)
        os.close(slave)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--cycles", type=int, default=10)
    args = parser.parse_args()
    if not __debug__ or args.cycles < 1:
        parser.error("Use a positive cycle count and enable Python assertions")
    root = args.root.resolve()
    exe = root / "target/release/memphis-tui"
    if not exe.is_file() or not (root / "dist/infra/cli/index.js").is_file():
        parser.error("Build the release TUI and the TypeScript runtime first")
    for i in range(args.cycles):
        with tempfile.TemporaryDirectory(prefix="memphis-pty-") as home, \
                ThreadingHTTPServer(("127.0.0.1", 0), ModelHandler) as server:
            server.received = threading.Event()
            server.fail = threading.Event()
            server.failed_request = threading.Event()
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                exercise(exe, root, Path(home), server)
            finally:
                server.shutdown()
                thread.join(timeout=3)
        print(f"PASS {i + 1}/{args.cycles} Unicode, resize, model activity, stream, cancel, HTTP failure, terminal and exit", flush=True)


if __name__ == "__main__":
    main()
