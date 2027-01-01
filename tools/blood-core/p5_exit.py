"""Compare synthetic state on two hosts using only the aggregate digest in transit."""
import argparse
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

from p4 import ask, evidence, migrate, populate
from p5 import prefixes, read
from recover import recover
from recover_pulse import pulse
from recover_snapshot import project, snapshot
from sqlite_snapshot import search, snapshot as copy_db
from vectors import invalid, long_history

HERE = Path(__file__).resolve().parent
B0_DIGEST = "8d9ae6df960a4df99cc21224b66bd329cca92d599175ace0db57e6fa3b7db994"


def encode(value, sort=True):
    return json.dumps(value, ensure_ascii=False, sort_keys=sort, separators=(",", ":")).encode()


def blocks():
    # Reproduce b0.mts byte for byte, including the archive boundary and UTF-8.
    start = datetime(2026, 12, 30, tzinfo=timezone.utc)
    special = {4950: "Pierwsza wiadomość przed rotacją.", 5000: "Zażółć gęślą jaźń. " * 1024,
               9001: "Prywatny znacznik B0"}
    for chain, count in (("journal", 9998), ("decisions", 2)):
        prev = "0" * 64
        for i in range(count):
            if chain == "journal":
                tags = ["private"] if i == 9001 else []
                if 4950 <= i <= 5050:
                    tags = ["session:b0", "model:a" if i < 5000 else "model:b"]
                data = dict(type="journal", content=special.get(i, f"Wpis {i}"), tags=tags)
            else:
                data = dict(type="decision", content="limit 1 30" if i else "limit 0 40",
                            tags=["b0", "Zmniejszenie budżetu" if i else "Początkowy budżet"])
            when = start + timedelta(seconds=i // 3)
            block = dict(index=i, chain=chain, timestamp=when.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                         data=data, prev_hash=prev)
            prev = hashlib.sha256(encode(block)).hexdigest()
            yield encode(dict(block, hash=prev), sort=False) + b"\n"


def exported_profile():
    stream = blocks()
    archive = gzip.compress(b"".join(next(stream) for _ in range(5000)), mtime=0)
    data = gzip.decompress(archive) + b"".join(stream)
    if hashlib.sha256(data).hexdigest() != B0_DIGEST:
        raise ValueError("1.x synthetic export drift")
    return data


def rejected(function, *args):
    try:
        function(*args)
    except (ValueError, KeyError, TypeError, IndexError):
        return
    raise ValueError("corrupt recovery input accepted")


def signed_index(binary, probe):
    # Rebuild the derived FTS5 index on a private scratch DB. Each machine
    # uses a fresh ephemeral fixture signer. Only ordered indices are compared.
    data = json.loads(subprocess.check_output([probe, "fixture"], env={}, timeout=5))
    signer, tip = data[0]["signer"], data[-1]["hash"]
    verify = evidence(probe, data, signer, tip)
    assert verify() and evidence(probe, data[:-1], signer, tip)() is None
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        path = folder / "source.sqlite"
        with closing(sqlite3.connect(path)) as db:
            migrate(db)
            populate(db, data)
        with copy_db(path, folder) as copy:
            if binary:
                result = ask(binary, lambda key: search(copy, key, verify))
            else:
                key = dict(profile="home", chain="journal", phrase='"budżet"', limit=10, signed=True)
                result = search(copy, key, verify)
            assert result["indices"] == [2, 0] and result["signed"]
            return result


def exercise(binary, probe):
    digest = hashlib.sha256()
    counts = Counter()

    def include(kind, output):
        counts[kind] += 1
        digest.update(encode([kind, output]) + b"\n")

    # The durable projection excludes proposals, grants and external actions.
    legacy = prefixes(policy_example=False) | {long_history}
    for history in sorted(prefixes() | {long_history}):
        if history in legacy:
            state = read(binary, "replay", history)["state"] if binary else recover(history)
            include("history", state)
        for threshold in (11, 20, 35, 100):
            data = f"policy 2 {threshold}\n".encode() + history
            if binary:
                result = read(binary, "p5", data, None)
                view = None if result is None else dict(
                    schema=result["schema"], recovery=result["recovery"],
                    state=result["frame"]["report"]["state"])
            else:
                try:
                    view = recover(data, version=2)
                except ValueError:
                    view = None
            include("policy" if view else "incompatible", view)
            if not binary:
                rejected(recover, data.rstrip(b"\n") + b"\n0 0 halt", 2)
        if not binary:
            rejected(recover, history.rstrip(b"\n") + b"\n0 0 halt")
    if not binary:
        for bad in invalid:
            rejected(recover, bad)
            rejected(recover, b"policy 2 11\n" + bad, 2)

    _, *lines = (HERE / "example.p1").read_bytes().splitlines(keepends=True)
    total = Counter()
    for i, line in enumerate(lines, 1):
        total[json.loads(line)["chain"]] += 1
        data = f'p1 {total["journal"]} {total["decisions"]}\n'.encode() + b"".join(lines[:i])
        for case in ("A", "B", "absent"):
            if binary:
                output = json.loads(subprocess.check_output(
                    [binary, "project", case], input=data, timeout=5, env={}))
            else:
                output = project(data, case)
                rejected(project, data[:-1], case)
            include("case", output)
    data = exported_profile()
    if not binary:
        rejected(snapshot, data.replace(b"Wpis 42", b"Wpis 43", 1))
        rejected(snapshot, data.split(b"\n", 1)[1])
    include("profile", read(binary, "b0", data) if binary else snapshot(data))

    base = json.loads((HERE / "example.pulse").read_bytes())
    views = [base, dict(base, history=""), dict(base, history="1 9999 sample 9999 fault 50")]
    for item in base["checks"]:
        for status in ("warn", "unknown", "fail"):
            checks = [dict(c, status=status) if c is item else c for c in base["checks"]]
            views.append(dict(base, checks=checks))
        views.append(dict(base, checks=[c for c in base["checks"] if c is not item]))
    for view in views:
        data = encode(view)
        include("pulse", read(binary, "pulse", data) if binary else pulse(data))
    include("index", signed_index(binary, probe))
    print("P5 exit", dict(counts), "digest", digest.hexdigest())
    return digest.hexdigest()


if __name__ == "__main__":
    if not __debug__:
        sys.exit("assertions required")
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--blood", type=Path)
    source.add_argument("--expect", help="expected aggregate digest, no Blood invoked")
    parser.add_argument("--probe", required=True, type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    binary = args.blood.resolve(strict=True) if args.blood else None
    if not binary and shutil.which("blood"):
        sys.exit("clean recovery requires a PATH without Blood")
    result = exercise(binary, args.probe.resolve(strict=True))
    if args.expect is not None and args.expect != result:
        sys.exit("state mismatch")
    if args.output:
        with args.output.open("x") as stream:
            stream.write(result + "\n")
