#!/usr/bin/env python3
"""Writer-admission supervisor for a Memphis instance.

Every writer surface verifies at startup that it inherits a shared lease on
`<data>/state/writers.lock` (bin/writer-admission.mjs and
crates/memphis-operator/src/writer_admission.rs). This script is what gives
them one: it checks the maintenance gate, takes the shared flock, and execs
the wrapped command with the same open file description and the
`MEMPHIS_WRITER_ADMISSION_*` environment.

The lease is cooperative: a writer started WITHOUT this wrapper refuses once
an enrollment marker exists, and the maintenance gate refuses new writers
while an operator is draining the instance (`close` / `window`).

Commands
  run <surface> -- <command...>   take the shared lease and exec the command
  status                          JSON: marker, gate, writer lease
  enroll --confirm                write the production enrollment (once)
  close --timeout <seconds>       close ingress, wait for writers to drain
  reopen                          reopen ingress after maintenance
  window --timeout <s> -- <cmd>   close -> run command -> reopen
"""
import argparse
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from writer_lease import Admission, LeaseRefused  # noqa: E402

SURFACES_V1 = [
    "native-tui",
    "ts-cli",
    "ts-service",
    "worker",
    "backup-runner",
    "wal-checkpoint",
    "chain-integrity",
]
SURFACES = SURFACES_V1 + ["native-desktop"]
PROTOCOL_V1 = "memphis-writer-admission-v1"
PROTOCOL = "memphis-writer-admission-v2"
UID = os.getuid()


class Refused(Exception):
    pass


def need(condition, message):
    if not condition:
        raise Refused(message)


def private_dir(path):
    info = path.lstat()
    need(
        stat.S_ISDIR(info.st_mode)
        and info.st_uid == UID
        and not info.st_mode & 0o077
        and path.resolve(strict=True) == path,
        "state directory not canonical or not owner-only",
    )


def read_private(path, limit=4096):
    """Read an owner-only, single-link regular file without following links."""
    info = path.lstat()
    need(
        stat.S_ISREG(info.st_mode)
        and info.st_uid == UID
        and info.st_nlink == 1
        and not info.st_mode & 0o077
        and info.st_size <= limit,
        f"unsafe file {path.name}",
    )
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        with os.fdopen(fd, "rb") as stream:
            data = stream.read(limit + 1)
        need(len(data) <= limit, f"file {path.name} too large")
    except ValueError as exc:
        raise Refused(f"malformed {path.name}") from exc
    try:
        return json.loads(data)
    except ValueError as exc:
        raise Refused(f"malformed {path.name}") from exc


def marker_scope(record):
    """The marker is one of the exact v1/v2 shapes — the same predicate as the
    Node and Rust verifiers. `enrolled_at` carries the operator's enrollment
    time. v1 admits only the historical seven surfaces; v2 adds native-desktop."""
    if not isinstance(record, dict):
        return None
    version = record.get("version")
    if type(version) is not int:
        return None
    if version == 1:
        protocol, surfaces = PROTOCOL_V1, SURFACES_V1
    elif version == 2:
        protocol, surfaces = PROTOCOL, SURFACES
    else:
        return None
    if record.get("protocol") != protocol or record.get("surfaces") != surfaces:
        return None
    keys = set(record)
    if keys == {"version", "scope", "protocol", "surfaces"}:
        return record["scope"] if record["scope"] == "synthetic-fixture-only" else None
    if keys == {"version", "scope", "protocol", "surfaces", "enrolled_at"}:
        stamp = record["enrolled_at"]
        if (
            record["scope"] == "production"
            and isinstance(stamp, str)
            and stamp.strip()
            and len(stamp) <= 64
        ):
            return "production"
    return None


def write_once(path, value):
    """Publish a JSON record atomically and never overwrite another one."""
    temp = path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(value, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temp, path)
        parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        temp.unlink(missing_ok=True)


def data_root(value):
    """Resolve the data dir; it must exist and be owner-only, not a symlink."""
    root = Path(value).absolute()
    need(root.exists() and root.resolve(strict=True) == root, "data directory not canonical")
    private_dir(root)
    return root


def state_of(root):
    return root / "state"


def enrolled_marker(root):
    """Return the validated marker record or refuse. Missing state is a refusal
    too: a supervisor exists only after `enroll` has written the enrollment."""
    state = state_of(root)
    need(state.is_dir(), "instance is not enrolled (no state directory)")
    private_dir(state)
    marker = state / "writer-admission.json"
    need(marker.exists(), "instance is not enrolled (no enrollment marker)")
    record = read_private(marker)
    need(marker_scope(record), "production enrollment unavailable or incomplete surface inventory")
    return record


def cmd_enroll(args):
    root = data_root(args.data_dir)
    state = state_of(root)
    if state.exists():
        private_dir(state)
        need(
            not (state / "writer-admission.json").exists()
            and not (state / "writers.lock").exists()
            and not (state / "writer-ingress.lock").exists(),
            "instance already enrolled or ambiguous state",
        )
    else:
        os.mkdir(state, 0o700)
        private_dir(state)
    admission = Admission(state)
    admission.initialize()
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    write_once(
        state / "writer-admission.json",
        {
            "version": 2,
            "scope": "production",
            "protocol": PROTOCOL,
            "surfaces": SURFACES,
            "enrolled_at": stamp,
        },
    )
    print(
        json.dumps(
            {
                "enrolled": True,
                "dataDir": str(root),
                "scope": "production",
                "enrolled_at": stamp,
            },
            sort_keys=True,
        )
    )
    return 0


def cmd_run(args):
    root = data_root(args.data_dir)
    record = enrolled_marker(root)
    need(args.surface in record["surfaces"], "writer surface not admitted by this enrollment")
    need(args.command, "run requires a command after --")
    admission = Admission(state_of(root))
    with admission.lease(False) as fd:
        os.set_inheritable(fd, True)
        env = dict(os.environ)
        env.update(
            {
                "MEMPHIS_DATA_DIR": str(root),
                "MEMPHIS_WRITER_ADMISSION_REQUIRED": "1",
                "MEMPHIS_WRITER_ADMISSION_SURFACE": args.surface,
                "MEMPHIS_WRITER_ADMISSION_FD": str(fd),
                "MEMPHIS_WRITER_ADMISSION_LOCK": str(admission.writer),
                "MEMPHIS_WRITER_ADMISSION_MODE": "shared",
            }
        )
        os.execvpe(args.command[0], args.command, env)


def cmd_status(args):
    root = data_root(args.data_dir)
    state = state_of(root)
    out = {
        "dataDir": str(root),
        "statePresent": state.is_dir(),
        "marker": None,
        "markerVersion": None,
        "gate": None,
        "writers": None,
    }
    if not state.is_dir():
        print(json.dumps(out, sort_keys=True))
        return 0
    marker = state / "writer-admission.json"
    if marker.exists() or marker.is_symlink():
        try:
            record = read_private(marker)
            out["marker"] = marker_scope(record) or "invalid"
            if out["marker"] != "invalid":
                out["markerVersion"] = record["version"]
        except (OSError, Refused):
            out["marker"] = "invalid"
    record = state / "writer-ingress.json"
    if record.exists():
        try:
            out["gate"] = read_private(record, limit=128).get("mode")
        except (OSError, Refused, AttributeError):
            out["gate"] = "invalid"
    lock = state / "writers.lock"
    if lock.exists():
        import fcntl

        fd = os.open(lock, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            try:
                # An exclusive probe answers "could maintenance start now?".
                # Failure then means someone holds a lease: a shared one is a
                # running writer, an exclusive one is a maintenance holder.
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                out["writers"] = "idle"
            except BlockingIOError:
                try:
                    fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                    out["writers"] = "busy"
                except BlockingIOError:
                    out["writers"] = "maintenance"
        finally:
            os.close(fd)
    print(json.dumps(out, sort_keys=True))
    return 0


def cmd_close(args):
    root = data_root(args.data_dir)
    enrolled_marker(root)
    Admission(state_of(root)).close_and_drain(args.timeout)
    print(json.dumps({"gate": "closed", "drained": True}, sort_keys=True))
    return 0


def cmd_reopen(args):
    root = data_root(args.data_dir)
    enrolled_marker(root)
    Admission(state_of(root)).reopen()
    print(json.dumps({"gate": "open"}, sort_keys=True))
    return 0


def cmd_window(args):
    root = data_root(args.data_dir)
    enrolled_marker(root)
    need(args.command, "window requires a command after --")
    admission = Admission(state_of(root))
    with admission.window(args.timeout):
        result = subprocess.call(args.command)
    print(json.dumps({"gate": "open"}, sort_keys=True), file=sys.stderr)
    return result


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("MEMPHIS_DATA_DIR") or os.path.join(os.path.expanduser("~"), ".memphis"),
    )
    sub = parser.add_subparsers(dest="action", required=True)
    enroll = sub.add_parser("enroll", help="write the production enrollment (once)")
    enroll.add_argument("--confirm", action="store_true", help="the operator's deliberate confirmation")
    run = sub.add_parser("run", help="take the shared lease and exec the command")
    run.add_argument("surface", choices=SURFACES)
    run.add_argument("command", nargs=argparse.REMAINDER)
    sub.add_parser("status", help="JSON: marker, gate, writer lease")
    close = sub.add_parser("close", help="close ingress and wait for writers to drain")
    close.add_argument("--timeout", type=float, required=True)
    sub.add_parser("reopen", help="reopen ingress after maintenance")
    window = sub.add_parser("window", help="close -> run command -> reopen")
    window.add_argument("--timeout", type=float, required=True)
    window.add_argument("command", nargs=argparse.REMAINDER)
    return parser


def main():
    args = build_parser().parse_args()
    if args.action == "enroll" and not args.confirm:
        print("writer admission refused: enroll requires --confirm", file=sys.stderr)
        return 75
    try:
        if args.action in ("run", "window") and args.command[:1] == ["--"]:
            args.command = args.command[1:]
        handler = {
            "enroll": cmd_enroll,
            "run": cmd_run,
            "status": cmd_status,
            "close": cmd_close,
            "reopen": cmd_reopen,
            "window": cmd_window,
        }[args.action]
        return handler(args)
    except (Refused, LeaseRefused, OSError, ValueError) as error:
        detail = str(error) if isinstance(error, (Refused, LeaseRefused)) else type(error).__name__
        print("writer admission refused:", detail, file=sys.stderr)
        return 75


if __name__ == "__main__":
    raise SystemExit(main())
