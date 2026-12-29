#!/usr/bin/env python3
"""Memphis immutable conversation code-pointer transaction prototype.

Only explicitly initialized synthetic stores are supported. Production
enrollment requires actual native/TS no-auto-DDL and shared writer protocol
integration; this CLI deliberately has no switch that bypasses that gate.
"""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import sqlite3
import stat
import subprocess
import sys
import uuid

# Load sibling helper for both direct CLI and importlib test entrypoints.
sys.path.insert(0,str(Path(__file__).resolve().parent))
from writer_lease import Admission, LeaseRefused

PROTOCOL = "memphis-conversation-lease-v1"
SCHEMA_VERSION = 1
MAX_FILE = 2 * 1024**3
MAX_JSON = 1024 * 1024
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}\Z")
HEX = re.compile(r"[a-f0-9]{64}\Z")
UID = os.getuid()


class Refused(Exception):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise Refused(message)


def canonical_json(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def strict_object_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON member")
        result[key] = value
    return result


def fsync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_json(path: Path, value: object) -> None:
    temp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(canonical_json(value) + b"\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
        fsync_dir(path.parent)
    finally:
        if temp.exists():
            temp.unlink()


def safe_read(path: Path, limit: int, immutable: bool = False) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_nlink == 1,
                "unsafe nonregular or linked file in private store")
        require(not info.st_mode & 0o077, "file is not owner-only")
        if immutable:
            require(not info.st_mode & 0o222, "release file is writable")
        require(0 <= info.st_size <= limit, "file size exceeds verified bound")
        data = bytearray()
        while len(data) <= info.st_size:
            chunk = os.read(fd, min(info.st_size + 1 - len(data), 1024 * 1024))
            if not chunk:
                break
            data += chunk
        after = os.fstat(fd)
        require(len(data) == info.st_size and identity(info) == identity(after),
                "file changed while verifying")
        return bytes(data)
    finally:
        os.close(fd)


def read_json(path: Path, immutable: bool = False) -> dict:
    try:
        value = json.loads(safe_read(path, MAX_JSON, immutable), object_pairs_hook=strict_object_pairs)
    except (ValueError, UnicodeError) as exc:
        raise Refused("malformed transaction metadata") from exc
    require(isinstance(value, dict), "transaction metadata must be an object")
    return value


def identity(info: os.stat_result) -> tuple:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_mode, info.st_uid)


def file_digest(path: Path, immutable: bool = False) -> str:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_nlink == 1,
                "unsafe file in verified bundle")
        require(not info.st_mode & 0o077, "bundle/fixture file is not owner-only")
        if immutable:
            require(not info.st_mode & 0o222, "release bundle is writable")
        require(0 <= info.st_size <= MAX_FILE, "artifact exceeds verified size bound")
        hashed = hashlib.sha256()
        total = 0
        while total <= info.st_size:
            chunk = os.read(fd, min(info.st_size + 1 - total, 1024 * 1024))
            if not chunk:
                break
            total += len(chunk)
            hashed.update(chunk)
        require(total == info.st_size and identity(info) == identity(os.fstat(fd)), "artifact changed during digest")
        return hashed.hexdigest()
    finally:
        os.close(fd)


def private_directory(path: Path, immutable: bool = False) -> None:
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == UID and not info.st_mode & 0o077,
            "store directory is not private and owned")
    if immutable:
        require(not info.st_mode & 0o222, "release directory is writable")


def validate_root(path: Path) -> Path:
    root = path.absolute()
    require(root.resolve(strict=True) == root, "store root must be a canonical real path")
    private_directory(root)
    # Private root and trusted ordinary Unix ancestry; sticky /tmp accepted.
    for parent in root.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid in (0, UID)
                and (not info.st_mode & 0o022 or bool(info.st_mode & stat.S_ISVTX)),
                "store root has unsafe ancestry")
    return root


def valid_id(value: object) -> bool:
    return isinstance(value, str) and bool(ID.fullmatch(value)) and value not in (".", "..")


def safe_relative(value: object) -> bool:
    if not isinstance(value, str):
        return False
    path = PurePosixPath(value)
    return (not path.is_absolute() and len(path.parts) > 0
            and str(path) == value and all(part not in (".", "..") and not part.startswith(".")
                                         for part in path.parts))


def assert_no_companions(path: Path) -> None:
    for suffix in ("-wal", "-shm", "-journal"):
        companion = Path(str(path) + suffix)
        require(not os.path.lexists(companion), "SQLite companion exists; exact immutable compatibility is unavailable")


def schema_fingerprint(path: Path) -> str:
    # immutable=1 prevents SQLite creating shm/journal in the fixture. It
    # ignores WAL, so reject *all* companions before/after; never checkpoint.
    assert_no_companions(path)
    initial = path.lstat()
    require(stat.S_ISREG(initial.st_mode) and initial.st_nlink == 1 and initial.st_uid == UID
            and not initial.st_mode & 0o077, "unsafe fixture database")
    require(path.resolve(strict=True) == path, "fixture DB must be canonical")
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as conn:
        conn.execute("PRAGMA query_only=ON")
        require(conn.execute("PRAGMA query_only").fetchone()[0] == 1, "read-only SQLite guard failed")
        value = {
            "user_version": conn.execute("PRAGMA user_version").fetchone()[0],
            "application_id": conn.execute("PRAGMA application_id").fetchone()[0],
            "schema": conn.execute(
                "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name,tbl_name"
            ).fetchall(),
        }
    assert_no_companions(path)
    require(identity(initial) == identity(path.lstat()), "fixture DB changed during read-only preflight")
    return digest(canonical_json(value))


def snapshot_db(path: Path) -> dict:
    schema = schema_fingerprint(path)
    fingerprint = file_digest(path)
    assert_no_companions(path)
    return {"schema":schema, "bytes":fingerprint}


class Store:
    def __init__(self, path: Path, initialize: bool = False):
        self.root = validate_root(path)
        self.versions = self.root / "versions"
        private_directory(self.versions)
        self.db = self.root / "state.sqlite"
        self.enrollment = self.root / "enrollment.json"
        self.pointer = self.root / "current.json"
        self.journal = self.root / "activation.json"
        self.state = self.root / "fixture-data" / "state"
        self.lease = self.state / "writers.lock"
        if initialize:
            require(not os.path.lexists(self.enrollment) and not os.path.lexists(self.pointer), "store already initialized or ambiguous")
            (self.root / "fixture-data").mkdir(mode=0o700,exist_ok=True)
            private_directory(self.root / "fixture-data")
            self.state.mkdir(mode=0o700,exist_ok=True)
        self.admission=Admission(self.state)
        if initialize: self.admission.initialize()
        if not initialize:
            enrollment = read_json(self.enrollment)
            require(enrollment == {"version":1,"scope":"synthetic-fixture-only","protocol":PROTOCOL,
                                   "db":"state.sqlite"}, "production enrollment unavailable; writer/no-DDL contract not established")

    @contextlib.contextmanager
    def lock(self, exclusive: bool):
        with self.admission.lease(exclusive) as fd:
            yield fd

    def verify_release(self, release_id: str) -> tuple[Path, dict]:
        require(valid_id(release_id), "invalid release ID")
        directory = self.versions / release_id
        private_directory(directory, immutable=True)
        manifest_path = directory / "manifest.json"
        manifest = read_json(manifest_path, immutable=True)
        require(set(manifest) == {"version","id","protocol","schema","entry","no_auto_ddl","files"},
                "malformed release manifest")
        require(manifest["version"] == SCHEMA_VERSION and manifest["id"] == release_id
                and manifest["protocol"] == PROTOCOL and manifest["no_auto_ddl"] is True,
                "release lacks required no-DDL/lease contract marker")
        require(isinstance(manifest["schema"],str) and HEX.fullmatch(manifest["schema"]) is not None,
                "invalid exact schema fingerprint")
        require(safe_relative(manifest["entry"]), "unsafe release entrypoint")
        require(isinstance(manifest["files"],dict) and 0 < len(manifest["files"]) <= 50000,
                "invalid release inventory")
        observed: set[str] = set()
        for base, directories, files in os.walk(directory, followlinks=False):
            private_directory(Path(base), immutable=True)
            for name in directories:
                private_directory(Path(base) / name, immutable=True)
            for name in files:
                path = Path(base) / name
                rel = path.relative_to(directory).as_posix()
                if rel == "manifest.json":
                    continue
                require(safe_relative(rel) and rel in manifest["files"], "unexpected release file")
                expected = manifest["files"][rel]
                require(isinstance(expected,str) and HEX.fullmatch(expected) is not None,
                        "invalid manifest file digest")
                require(file_digest(path, immutable=True) == expected, "release file digest mismatch")
                observed.add(rel)
        require(observed == set(manifest["files"]), "release file missing from disk")
        require(manifest["entry"] in observed and bool((directory / manifest["entry"]).stat().st_mode & 0o100),
                "verified release has no executable entrypoint")
        return directory, manifest

    def current(self) -> dict:
        value = read_json(self.pointer)
        require(set(value) == {"release","manifest"} and valid_id(value["release"])
                and isinstance(value["manifest"],str) and HEX.fullmatch(value["manifest"]) is not None,
                "malformed current pointer")
        actual = self.release_pointer(value["release"])
        require(actual == value, "current release manifest changed")
        return value

    def release_pointer(self, release_id: str) -> dict:
        directory, _ = self.verify_release(release_id)
        return {"release":release_id,"manifest":file_digest(directory / "manifest.json", immutable=True)}

    def compatible(self, pointer: dict, expected: dict) -> tuple[Path, dict]:
        require(self.release_pointer(pointer["release"]) == pointer, "release pointer changed")
        directory, manifest = self.verify_release(pointer["release"])
        require(manifest["schema"] == expected["schema"], "exact SQLite schema differs from release contract")
        return directory, manifest

    def initialize_fixture(self, release_id: str) -> None:
        with self.lock(True):
            require(not os.path.lexists(self.enrollment) and not os.path.lexists(self.pointer)
                    and not os.path.lexists(self.journal), "store already initialized or ambiguous")
            db = snapshot_db(self.db)
            pointer = self.release_pointer(release_id)
            self.compatible(pointer,db)
            atomic_json(self.pointer,pointer)
            atomic_json(self.enrollment, {"version":1,"scope":"synthetic-fixture-only","protocol":PROTOCOL,
                                         "db":"state.sqlite"})

    def fault(self, point: str) -> None:
        # Fixture-only deterministic crash hook, never a production flag.
        if os.environ.get("MEMPHIS_FIXTURE_KILL_POINT") == point:
            os.kill(os.getpid(),signal.SIGKILL)

    def read_journal(self) -> dict:
        record = read_json(self.journal)
        require(set(record) == {"version","old","new","db","phase"} and record["version"] == 1
                and record["phase"] in ("prepared","switched","health-passed","committed"),
                "activation journal malformed; launch blocked")
        for key in ("old","new"):
            pointer = record[key]
            require(isinstance(pointer,dict) and set(pointer) == {"release","manifest"}
                    and valid_id(pointer["release"]) and isinstance(pointer["manifest"],str)
                    and HEX.fullmatch(pointer["manifest"]) is not None,
                    "activation journal has invalid release pointer")
        db = record["db"]
        require(isinstance(db,dict) and set(db) == {"schema","bytes"}
                and all(isinstance(value,str) and HEX.fullmatch(value) for value in db.values()),
                "activation journal has invalid state evidence")
        return record

    def revert(self) -> None:
        record = self.read_journal()
        require(record["phase"] != "committed", "activation committed; finish durable journal cleanup, do not revert")
        require(snapshot_db(self.db) == record["db"],
                "fixture state changed during activation; refuse automatic rollback, journal retained")
        self.compatible(record["old"],record["db"])
        atomic_json(self.pointer,record["old"])
        self.journal.unlink()
        fsync_dir(self.root)

    def recover(self) -> None:
        with self.lock(True):
            if os.path.lexists(self.journal):
                record = self.read_journal()
                if record["phase"] == "committed":
                    require(snapshot_db(self.db) == record["db"],
                            "fixture state changed before activation cleanup; journal retained")
                    require(self.current() == record["new"], "committed code pointer mismatch")
                    self.compatible(record["new"],record["db"])
                    self.journal.unlink()
                    fsync_dir(self.root)
                else:
                    self.revert()
            else:
                self.current()

    def child_env(self, pointer: dict, schema: str, lease_fd: int, mode: str) -> dict[str,str]:
        # Synthetic process receives only explicit fixture context. Production
        # integration must independently define trusted/sealed runtime env.
        return {
            "PATH":"/usr/bin:/bin","LANG":"C.UTF-8","HOME":str(self.root),
            "MEMPHIS_CODE_CUTOVER_MODE":"no-ddl",
            "MEMPHIS_CODE_RELEASE_ID":pointer["release"],
            "MEMPHIS_CUTOVER_SCHEMA":schema,
            "MEMPHIS_CUTOVER_DB":str(self.db),
            "MEMPHIS_CUTOVER_LEASE_FD":str(lease_fd),
            "MEMPHIS_CUTOVER_LEASE_PATH":str(self.lease),
            "MEMPHIS_CUTOVER_LEASE_MODE":mode,
            "MEMPHIS_CUTOVER_ENROLLMENT":str(self.enrollment),
            "DATABASE_URL":"file:"+str(self.db),
            "MEMPHIS_DATA_DIR":str(self.root / "fixture-data"),
            "MEMPHIS_RUNTIME_ROOT":str(self.versions / pointer["release"]),
            "MEMPHIS_LOCAL_TEXT_ONLY":"1","DEFAULT_PROVIDER":"ollama",
            "OLLAMA_URL":os.environ.get("MEMPHIS_FIXTURE_OLLAMA_URL","http://127.0.0.1:1"),
            "OLLAMA_MODEL":"fixture-local:1b","OLLAMA_NUM_CTX":"4096","OLLAMA_NUM_PREDICT_OFFLINE":"256",
        }

    def activate(self, release_id: str) -> None:
        with self.lock(True) as lease_fd:
            require(not os.path.lexists(self.journal), "pending activation; recover before new switch")
            old = self.current()
            new = self.release_pointer(release_id)
            db = snapshot_db(self.db)
            self.compatible(old,db)
            directory, manifest = self.compatible(new,db)
            if new == old:
                return
            record = {"version":1,"old":old,"new":new,"db":db,"phase":"prepared"}
            atomic_json(self.journal,record)
            self.fault("after-journal")
            try:
                atomic_json(self.pointer,new)
                self.fault("after-pointer")
                record["phase"] = "switched"
                atomic_json(self.journal,record)
                completed = subprocess.run([str(directory / manifest["entry"]), "--activation-health"],
                            cwd=directory,env=self.child_env(new,db["schema"],lease_fd,"exclusive"),
                            pass_fds=(lease_fd,),capture_output=True,timeout=10,check=False,text=True)
                expected = f"MEMPHIS_CUTOVER_HEALTH {new['release']} {db['schema']} {PROTOCOL} no-ddl"
                require(completed.returncode == 0 and completed.stdout.strip() == expected,
                        "candidate health failed")
                require(snapshot_db(self.db) == db, "fixture state changed during candidate health")
                record["phase"] = "health-passed"
                atomic_json(self.journal,record)
                self.fault("after-health")
                # Durable commit record precedes deletion. If unlink/dir
                # sync is interrupted, recovery recognizes committed intent
                # and keeps the verified new pointer, never reverts it.
                record["phase"] = "committed"
                atomic_json(self.journal,record)
                self.fault("after-committed-marker")
                self.journal.unlink()
                fsync_dir(self.root)
                self.fault("after-commit")
            except Exception:
                # Restore code pointer only, never restore or rewrite DB.
                # If commit publication became uncertain, keep its intent
                # rather than making an unverified second cutover decision.
                if os.path.lexists(self.journal) and self.read_journal()["phase"] != "committed":
                    self.revert()
                raise

    def launch(self,args: list[str]) -> int:
        with self.lock(False) as lease_fd:
            require(not os.path.lexists(self.journal), "pending activation; launch blocked until recovery")
            current = self.current()
            schema = schema_fingerprint(self.db)
            directory, manifest = self.compatible(current,{"schema":schema})
            # Keep the lease in the supervisor and pass the same descriptor to
            # the fixture executable, so abrupt supervisor exit does not free
            # the lock while a conforming fixture still has it open.
            return subprocess.call([str(directory / manifest["entry"]),*args],
                       cwd=directory,env=self.child_env(current,schema,lease_fd,"shared"),pass_fds=(lease_fd,))

    def recovery_fixture(self, args: list[str]) -> int:
        with self.lock(True) as lease_fd:
            require(not os.path.lexists(self.journal), "pending activation; recover before reviewing a fixture turn")
            current = self.current()
            schema = schema_fingerprint(self.db)
            directory, manifest = self.compatible(current,{"schema":schema})
            result = subprocess.call([str(directory / manifest["entry"]),*args],cwd=directory,
                env=self.child_env(current,schema,lease_fd,"exclusive"),pass_fds=(lease_fd,))
            require(schema_fingerprint(self.db)==schema,"fixture recovery unexpectedly changed schema")
            return result

    def status(self) -> dict:
        return {"scope":"synthetic-only","current":self.current(),
                "pending":os.path.lexists(self.journal),"productionReady":False,"ingress":self.admission.mode()}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",type=Path,required=True)
    commands = parser.add_subparsers(dest="command",required=True)
    init = commands.add_parser("init-fixture")
    init.add_argument("release")
    act = commands.add_parser("activate")
    act.add_argument("release")
    commands.add_parser("recover")
    commands.add_parser("status")
    drain=commands.add_parser("close-and-drain-fixture")
    drain.add_argument("--timeout",type=float,required=True)
    commands.add_parser("reopen-fixture")
    commands.add_parser("review-fixture")
    acknowledge=commands.add_parser("acknowledge-fixture")
    acknowledge.add_argument("id")
    acknowledge.add_argument("--confirm-effects-unknown",action="store_true",required=True)
    launch = commands.add_parser("launch")
    launch.add_argument("args",nargs=argparse.REMAINDER)
    args = parser.parse_args()
    try:
        store = Store(args.root, initialize=args.command == "init-fixture")
        if args.command == "init-fixture":
            store.initialize_fixture(args.release)
        elif args.command == "activate":
            store.activate(args.release)
        elif args.command == "recover":
            store.recover()
        elif args.command == "close-and-drain-fixture":
            store.admission.close_and_drain(args.timeout)
        elif args.command == "reopen-fixture":
            require(not os.path.lexists(store.journal),"pending activation; recover before reopening")
            store.admission.reopen()
        elif args.command == "status":
            print(json.dumps(store.status(),sort_keys=True))
        elif args.command == "review-fixture":
            return store.recovery_fixture(["--recovery-review-fixture"])
        elif args.command == "acknowledge-fixture":
            return store.recovery_fixture(["--acknowledge-unknown-fixture",args.id,"--confirm-effects-unknown"])
        elif args.command == "launch":
            rest=args.args[1:] if args.args and args.args[0]=="--" else args.args
            return store.launch(rest)
        return 0
    except (Refused,LeaseRefused,OSError,sqlite3.Error,ValueError,subprocess.TimeoutExpired) as exc:
        # Only known synthetic fixture inputs; no provider credentials or DB
        # contents are read or printed. Unexpected errors are not success.
        message=str(exc) if isinstance(exc,(Refused,LeaseRefused)) else type(exc).__name__
        print(f"cutover refused: {message}",file=sys.stderr)
        return 75


if __name__ == "__main__":
    raise SystemExit(main())
