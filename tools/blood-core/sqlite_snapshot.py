"""Linux P4 copy boundary. Only disposable files are opened with SQLite."""
from contextlib import closing, contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import sqlite3
import stat
import tempfile

from probe_sqlite import search_contract


def side(path, suffix):
    return path.with_name(path.name + suffix)


def stamp(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("regular files required")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def manifest(path):
    if os.path.lexists(side(path, "-journal")):
        raise ValueError("rollback journal present")
    files = {path: stamp(path)}
    wal = side(path, "-wal")
    if os.path.lexists(wal):
        files[wal] = stamp(wal)
    return files


def read_source(path, target=None):
    digest = hashlib.sha256()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NOATIME | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as src:
        remaining = os.fstat(fd).st_size
        while remaining:
            chunk = src.read(min(remaining, 1024 * 1024))
            if not chunk:
                raise ValueError("source changed during copy")
            digest.update(chunk)
            if target is not None:
                target.write(chunk)
            remaining -= len(chunk)
    return digest.digest()


def stage(path, directory):
    # No SQLite locks or shared-memory writes on the source. Require a quiet
    # interval across both reads. Do not retry into a partially copied set.
    files = manifest(path)
    digests = {}
    for file in files:
        with (directory / file.name).open("xb") as target:
            digests[file] = read_source(file, target)
    if digests != {f: read_source(f) for f in files} or files != manifest(path):
        raise ValueError("unstable database or WAL")
    return directory / path.name


def configure(db):
    db.execute("PRAGMA trusted_schema=OFF")
    db.execute("PRAGMA temp_store=MEMORY")


@contextmanager
def snapshot(source, scratch):
    # Rebuild the WAL index privately. Use SQLite's backup API to materialize
    # the last committed transaction, including frames outside the main file.
    with tempfile.TemporaryDirectory(dir=scratch) as root:
        folder = Path(root)
        (folder / "stage").mkdir()
        staged = stage(source, folder / "stage")
        frozen = folder / "copy.sqlite"
        with closing(sqlite3.connect(staged, timeout=0)) as db, \
                closing(sqlite3.connect(frozen, timeout=0)) as dest:
            configure(db)
            configure(dest)
            db.backup(dest)
            if dest.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                raise ValueError("could not seal backup")
            if dest.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("invalid backup")
            # External-content FTS needs its own consistency check. Execute
            # this special command only on the private copy and roll it back.
            dest.execute("INSERT INTO memory_search_fts(memory_search_fts,rank)"
                         " VALUES('integrity-check',1)")
            dest.rollback()
        frozen.chmod(0o400)
        yield frozen


@contextmanager
def reader(path):
    if (path.name != "copy.sqlite" or stamp(path)[2] == 0 or path.stat().st_mode & 0o222
            or any(os.path.lexists(side(path, ext)) for ext in ("-wal", "-shm", "-journal"))):
        raise ValueError("expected a sealed copy")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True, timeout=0)) as db:
        configure(db)
        db.execute("PRAGMA query_only=ON")
        if db.execute("SELECT value FROM _meta WHERE key='schema_version'").fetchall() != [("11",)]:
            raise ValueError("unsupported schema")
        yield db


def check_entries(db, blocks):
    # Restricted signed fixture contract. Compare the entire journal, including
    # non-hits. A signature on a block hash alone cannot attest an FTS entry.
    entries = db.execute(
        "SELECT source_key,block_index,block_hash,block_type,content,summary,tags_json,tags_text"
        " FROM memory_search_entries WHERE chain_name='journal' ORDER BY block_index"
    )
    for row, block in zip(entries, blocks, strict=True):
        data = block["data"]
        tags = data["tags"]
        i = block["index"]
        content = data["content"].strip()
        summary = " ".join(content.split())
        if len(summary) > 160 or row != (
            f"journal:{i}", i, block["hash"], "journal", content, summary,
            json.dumps(tags, ensure_ascii=False, separators=(",", ":")), " ".join(tags),
        ):
            raise ValueError("index does not match signed journal")


def search(path, key, verify=None):
    """The supervisor binds the copy and checkpoint independently of the client."""
    if (set(key) != {"profile", "chain", "signed", "limit", "phrase"}
            or key["profile"] != "home" or key["chain"] != "journal"
            or key["signed"] is not (verify is not None) or not 1 <= key["limit"] <= 100):
        return None
    _, sql, suffix = search_contract()
    try:
        blocks = verify() if verify else None
        if verify and not blocks:
            return None
        with reader(path) as db:
            if blocks:
                check_entries(db, blocks)
            hits = db.execute(sql + suffix, (key["phrase"], "journal", key["limit"])).fetchall()
            if any(not isinstance(row[-2], str) or not math.isfinite(row[-1]) for row in hits):
                return None
            return dict(profile="home", chain="journal", signed=bool(blocks), count=len(hits),
                        indices=[row[2] for row in hits] if blocks else [])
    except (sqlite3.Error, ValueError, OSError):
        return None
