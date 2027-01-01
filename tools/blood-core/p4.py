"""P4 synthetic Linux acceptance. The optional profile audit returns only a hit count."""
import argparse
from contextlib import closing
from copy import deepcopy
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
from unittest.mock import patch

from access import run, wire
from probe_sqlite import SQLITE, search_contract
from sqlite_snapshot import manifest, read_source, reader, search, side, snapshot

HERE = Path(__file__).resolve().parent


def migrate(db):
    # Exercise the actual DDL, with an old session present before v9.
    source = (SQLITE / "client.ts").read_text()
    before, after = source.split("// Migration v9:", 1)
    old = re.findall(r"db\.exec\(`([^`]+)`\)", before)
    new = re.findall(r"db\.exec\(`([^`]+)`\)", after)
    assert len(old) == 5 and len(new) == 3 and new[0] == search_contract()[0]
    for sql in old:
        db.executescript(sql)
    db.execute("INSERT INTO _meta VALUES ('schema_version','8')")
    db.execute("INSERT INTO sessions VALUES ('preserved','t','t')")
    version = after.split("db.prepare(", 1)[1].split("`")[1]
    for _ in range(2):
        for sql in new:
            db.executescript(sql)
        db.execute(version)
        db.commit()
    assert db.execute("SELECT id FROM sessions").fetchall() == [("preserved",)]


def populate(db, blocks):
    db.execute("""INSERT INTO memory_search_entries
        (source_key,chain_name,block_index,block_hash,block_type,content,summary,indexed_at)
        VALUES ('other:0','other',0,'h','other','budżet budżet budżet','other','t')""")
    for block in blocks:
        i = block["index"]
        data = block["data"]
        db.execute("""INSERT INTO memory_search_entries
            (source_key,chain_name,block_index,block_hash,block_type,content,summary,
             tags_json,tags_text,indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (f"journal:{i}", "journal", i, block["hash"], "journal", data["content"],
             data["content"], wire(data["tags"]).decode(), " ".join(data["tags"]), "t"))
    db.commit()


def ask(binary, lookup, term="budżet", limit=10, *, signed=True, allow=True, deny=False,
        extra=None, **options):
    packet = dict(schema=1, op="search", term=term, limit=limit)
    packet.update(extra or {})
    answer = run(binary, {}, "journal", packet=wire(packet), search_rights=dict(
        read_search=allow, signed=signed), lookup=lookup, expected_reads=int(not deny), **options)
    return json.loads(answer)


def admission(binary):
    cases = [
        dict(allow=False), dict(grant=dict(owner=False)), dict(grant=dict(case_id="other")),
        dict(policy=dict(audience="model"), grant=dict(export_limit=True)),
        dict(policy=dict(profile="work")), dict(policy=dict(revoked=True)), dict(child=True),
        dict(wrong_store=True), dict(extra=dict(signed=False)), dict(extra=dict(op="limit")),
        dict(extra=dict(chain="other")), dict(extra=dict(schema=2)), dict(limit=101),
        dict(limit=0), dict(term=" "), dict(term="ą" * 129), dict(term="a\0b"),
    ]
    for opts in cases:
        assert ask(binary, None, deny=True, **opts) is None
    good = dict(profile="home", chain="journal", signed=True, indices=[2], count=1)
    for change in (dict(profile="work"), dict(chain="other"), dict(signed=False),
                   dict(indices=[2, 2], count=2), dict(indices=[]), dict(private="canary"),
                   dict(count=11, indices=list(range(11)))):
        assert ask(binary, lambda key: good | change) is None
    assert ask(binary, lambda key: good | dict(signed=False), signed=False) is None
    print(f"P4 admission: {len(cases)} denials without a query, 8 invalid replies rejected")


def evidence(probe, blocks, signer, tip):
    def verify():
        data = wire(dict(blocks=blocks, signer=signer, tip=tip))
        result = subprocess.run([probe], input=data, capture_output=True, timeout=3, env={})
        if result.returncode not in (0, 1) or result.stdout or result.stderr:
            raise RuntimeError("signature verifier failed")
        return blocks if result.returncode == 0 else None
    return verify


def signed_checks(binary, path, probe, blocks):
    signer, tip = blocks[0]["signer"], blocks[-1]["hash"]
    verify = evidence(probe, blocks, signer, tip)

    def store(key):
        return search(path, key, verify)

    for term, limit, indices in [
        (" budżet ", 10, [2, 0]), ("BUDŻET", 1, [2]), ("Zażółć gęślą", 2, [1]),
        ('zmiana "planu"', 10, [3]), ("budżet OR jutro", 100, []), ("p4", 100, [0, 1, 2, 3]),
    ]:
        answer = ask(binary, store, term, limit, grant=dict(read_limit=False))
        assert answer is not None and answer["signed"] and answer["count"] == len(indices)
        if term == "p4":  # do not require a tiebreaker from SQLite
            assert sorted(answer["indices"]) == indices
        else:
            assert answer["indices"] == indices
    damaged = [(blocks, "", tip), (blocks, "0" * 64, tip), (blocks, signer, "0" * 64),
               (blocks[:-1], signer, tip), (blocks[1:], signer, tip), ([], signer, tip)]
    for change in (dict(signature=None), dict(signature="00" * 64), dict(signer=None),
                   dict(prev_hash="0" * 64), dict(hash="0" * 64),
                   dict(data=blocks[3]["data"] | dict(content="changed"))):
        copy = deepcopy(blocks)
        copy[-1].update(change)  # even a non-hit at the end must invalidate all hits
        damaged.append((copy, signer, tip))
    for variant in damaged:
        check = evidence(probe, *variant)
        assert check() is None
        assert ask(binary, lambda key: search(path, key, check)) is None
    print(f"P4 journal: {len(blocks)} signed blocks, 6 FTS5 searches, {len(damaged)} rejections")
    return verify


def fingerprint(path):
    files = manifest(path)
    return files, {file: read_source(file) for file in files}


def expect_busy(db):
    try:
        db.execute("BEGIN IMMEDIATE")
    except sqlite3.OperationalError as exc:
        assert exc.sqlite_errorcode == sqlite3.SQLITE_BUSY
    else:
        raise AssertionError("second writer was admitted")


def unstable_copy(source, writer, root):
    # Commit a WAL frame after the first pass, without relying on a timer.
    def while_copying(file, target=None):
        digest = read_source(file, target)
        if target and file == side(source, "-wal"):
            writer.execute("UPDATE sessions SET updated_at='changed'")
            writer.commit()
        return digest

    with patch("sqlite_snapshot.read_source", while_copying):
        try:
            with snapshot(source, root):
                raise AssertionError("accepted a changing WAL")
        except ValueError as exc:
            assert "unstable database" in str(exc)


def reference(binary, root, blocks, verify):
    source = root / "ts.sqlite"
    with source.open("xb") as file:
        subprocess.run(["node", "scripts/protect-test-env.mjs", "./node_modules/.bin/tsx",
                        HERE / "p4-reference.mts"], input=wire(blocks), cwd=HERE.parents[1],
                       stdout=file, timeout=30, check=True)
    with snapshot(source, root) as copy:
        def store(key):
            return search(copy, key, verify)

        assert ask(binary, store)["indices"] == [2, 0]
        assert ask(binary, store, 'zmiana "planu"')["indices"] == [3]
        assert ask(binary, store, "budżet OR jutro")["indices"] == []
    print("P4 1.x: TS canonical hashes, NAPI signatures, migrations and search parity OK")


def synthetic(binary, probe, root, *, with_reference=False):
    blocks = json.loads(subprocess.check_output([probe, "fixture"], timeout=5, env={}))
    source = root / "synthetic.sqlite"
    with closing(sqlite3.connect(source, timeout=0)) as writer:
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        writer.execute("PRAGMA wal_autocheckpoint=0")
        migrate(writer)
        assert writer.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() == (0, 0, 0)
        populate(writer, blocks)
        assert side(source, "-wal").stat().st_size > 32
        unstable_copy(source, writer, root)
        writer.execute("BEGIN IMMEDIATE")
        writer.execute("DELETE FROM memory_search_entries")
        with closing(sqlite3.connect(source, timeout=0)) as rival:
            expect_busy(rival)
        before = fingerprint(source)
        with snapshot(source, root) as copy:
            original = fingerprint(copy)
            with reader(copy) as db:
                assert db.execute("SELECT id FROM sessions").fetchall() == [("preserved",)]
                try:
                    db.execute("DELETE FROM memory_search_entries")
                except sqlite3.OperationalError as exc:
                    assert exc.sqlite_errorcode == sqlite3.SQLITE_READONLY
                else:
                    raise AssertionError("writable copy")
            verify = signed_checks(binary, copy, probe, blocks)
            assert fingerprint(copy) == original
            assert set(copy.parent.iterdir()) == {copy, copy.parent / "stage"}
            # Reopen the backup without the staged files, using an independent directory.
            with tempfile.TemporaryDirectory(dir=root) as restored:
                recovered = Path(restored) / copy.name
                recovered.write_bytes(copy.read_bytes())
                recovered.chmod(0o400)
                assert ask(binary, lambda k: search(recovered, k, verify))["indices"] == [2, 0]
                side(recovered, "-wal").touch()
                assert ask(binary, lambda k: search(recovered, k, verify)) is None
        assert fingerprint(source) == before
        writer.rollback()
        # A consistent, updated index can still lie about a signed non-hit.
        writer.execute("UPDATE memory_search_entries SET content='changed' WHERE source_key='journal:3'")
        writer.commit()
        with snapshot(source, root) as copy:
            assert ask(binary, lambda k: search(copy, k, verify)) is None
        writer.execute("INSERT INTO memory_search_fts(memory_search_fts) VALUES('delete-all')")
        writer.commit()
        try:
            with snapshot(source, root):
                raise AssertionError("accepted stale external FTS index")
        except sqlite3.DatabaseError as exc:
            assert exc.sqlite_errorcode & 255 == sqlite3.SQLITE_CORRUPT
    print("P4 SQLite: v8 to v11, WAL, busy, readonly, restore, stale and forged index OK")
    if with_reference:
        reference(binary, root, blocks, verify)


def audit(binary, source):
    # Explicit, local-only audit of a known 1.x database on a quiet interval.
    # No blocks, credentials, snippets, paths, or row identifiers in the report.
    with snapshot(source, Path("/dev/shm")) as copy:
        reply = ask(binary, lambda k: search(copy, k), term="memphis", signed=False)
        if reply is None or reply["signed"] or reply["indices"]:
            raise ValueError("unexpected audit response")
        print("P4 index-only audit OK, matches (limit 10):", reply["count"])


if __name__ == "__main__":
    if not __debug__:
        sys.exit("assertions required")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--profile-copy", type=Path, help="copy DB and WAL to private tmpfs for count only")
    mode.add_argument("--reference", action="store_true", help="also test installed 1.x TS and NAPI")
    args = parser.parse_args()
    binary = args.binary.resolve(strict=True)
    print("P4 SQLite", sqlite3.sqlite_version)
    admission(binary)
    if args.profile_copy:
        try:
            audit(binary, args.profile_copy)
        except (OSError, sqlite3.Error, ValueError):
            sys.exit("profile audit refused, review snapshot stability and integrity")
    else:
        with tempfile.TemporaryDirectory(prefix="memphis-p4-") as tmp:
            root = Path(tmp)
            subprocess.run(["cargo", "build", "--locked", "--quiet", "--target-dir", root / "target"],
                           cwd=HERE / "signature-probe", check=True)
            synthetic(binary, root / "target/debug/signature-probe", root, with_reference=args.reference)
