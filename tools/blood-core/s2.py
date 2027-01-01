"""S2 Linux fixture launcher. Blood alone reads and advances checkpoints.

Only the acceptance tests below inspect raw evidence or inject faults.
No command accepts a profile path. A demo never falls back to initialization.
"""
import argparse
from contextlib import contextmanager, nullcontext
import fcntl
import json
import os
from pathlib import Path
import resource
import select
import signal
import stat
import subprocess
import sys
import tempfile
import uuid

from s1 import EMPTY, HERE, ROOT, build_probe, initialize


def fixture(root):
    root.mkdir(mode=0o700)
    witness = root / "witness"
    witness.mkdir(mode=0o700)
    (witness / "events").mkdir(mode=0o700)
    (witness / "lock").touch(mode=0o600)
    admission = initialize(root / "profile")
    marker = root / "profile/s2-profile"
    marker.touch(mode=0o600)
    marker.write_text(uuid.uuid4().hex)
    for path in (marker, witness / "lock", witness, root / "profile", root, root.parent):
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    return admission


@contextmanager
def peer(probe, directory, signing):
    mode = "series-sign" if signing else "series-verify"
    with subprocess.Popen([probe, mode], cwd=directory, env={}, umask=0o077,
                          stdout=subprocess.PIPE, stdin=subprocess.DEVNULL) as child:
        try:
            assert select.select([child.stdout], [], [], 10)[0], "adapter startup timeout"
            assert child.stdout.readline() == b"ready\n"
            yield child
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()


def call(binary, probe, root, action, generation=0, rows=0, *, limit=None, fail=None,
         block_ack=False, wrong_peer=False):
    profile = root / "profile"
    for path in (root, root / "witness", root / "witness/events", profile, profile / "state"):
        info = path.lstat()
        assert path.resolve(strict=True) == path and stat.S_ISDIR(info.st_mode)
        assert info.st_uid == os.getuid() and not info.st_mode & 0o077

    def restrict():
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))

    with tempfile.TemporaryDirectory(dir=profile, prefix="run-") as directory:
        endpoint = Path(directory).name
        if block_ack:  # Fail publication after journal sync, before the atomic rename.
            (root / "witness" / f"stage-{endpoint}").touch(mode=0o600)
        adapter = nullcontext(None) if action == "init" else peer(probe, directory, action == "prepare")
        with adapter as child:
            pid = child.pid if child else 0
            request = dict(schema=2, uid=os.getuid(), pid=pid + int(wrong_peer),
                           endpoint=endpoint, generation=generation, rows=rows)
            result = subprocess.run([binary, f"s2-{action}"], cwd=profile, env={}, umask=0o077,
                                    input=json.dumps(request).encode(), capture_output=True,
                                    timeout=120, preexec_fn=restrict if limit is not None else None)
            if fail is not None:
                assert result.returncode == fail and not result.stdout and not result.stderr, (
                    action, result.returncode, fail)
                return None
            assert result.returncode == 0 and not result.stderr, (action, result.returncode)
            receipt = json.loads(result.stdout)
            assert receipt["phase"] == ("prepared" if action == "prepare" else "committed")
            if child:
                assert child.wait(10) == 0
                tip = receipt["tip"]
                assert child.stdout.read().decode() == f"{tip['count']} {tip['signer']} {tip['hash']}\n"
            return receipt

def reference(data, expected, sizes):
    result = subprocess.run(["node", "scripts/protect-test-env.mjs", "./node_modules/.bin/tsx",
                             HERE / "s1-reference.mts", *map(str, sizes)], input=data, cwd=ROOT,
                            timeout=120, stdout=subprocess.PIPE, check=True)
    assert json.loads(result.stdout) == expected
    print(f"S2 1.x: {len(sizes)} signers, {sum(sizes)} TS hashes and strict NAPI decisions")


def exercise(binary, probe, root, with_reference):
    admission = fixture(root)
    profile = root / "profile"
    events = root / "witness/events"
    dest = profile / "s2.jsonl"

    def run(*args, **kwargs):
        return call(binary, probe, root, *args, **kwargs)

    def evidence():
        paths = [dest, *events.iterdir(), *profile.glob("point-*"), *profile.glob("batch-*")]
        return {p: (p.stat().st_ino, p.stat().st_mtime_ns, p.read_bytes()) for p in paths}

    def reject(*args, code=2, **kwargs):
        before = evidence()
        run(*args, fail=code, **kwargs)
        assert before == evidence()

    assert run("init") == dict(phase="committed", generation=0, end=0, tip=EMPTY)
    assert run("boot")["tip"] == EMPTY
    reject("init")
    reject("prepare", 2, 1)
    reject("prepare", 1, 0)
    reject("prepare", 1, 10001)
    reject("prepare", 1, 1, wrong_peer=True)
    with (root / "witness/lock").open("rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        reject("prepare", 1, 1, code=3)
    with admission.lease(False):
        reject("prepare", 1, 1, code=3)
    admission.close_and_drain(1)
    reject("prepare", 1, 1)
    admission.reopen()
    print("S2 admission: duplicate init, gap, bounds, peer, witness lock, writer and gate refused")

    def prepare(generation, rows):
        result = run("prepare", generation, rows)
        assert result["generation"] == generation
        record = json.loads((events / str(generation * 2 - 1)).read_bytes())
        assert record["tip"] == result["tip"]
        op = record["operation"]
        return dict(result, phase="committed"), profile / f"point-{op}.json", profile / f"batch-{op}.jsonl"

    sizes = [5, 17, 10000]
    first, point1, batch1 = prepare(1, sizes[0])
    assert not dest.read_bytes()
    reject("prepare", 1, 1)
    reject("prepare", 2, 1)
    assert run("boot") == first
    original = dest.read_bytes()
    assert original == batch1.read_bytes()
    batch1.unlink()  # No replay copy needed for a committed batch.
    reject("prepare", 1, sizes[0])
    second, point2, batch2 = prepare(2, sizes[1])
    assert dest.read_bytes() == original
    assert first["tip"]["signer"] != second["tip"]["signer"]
    assert json.loads(batch2.read_bytes().splitlines()[0])["prev_hash"] == first["tip"]["hash"]

    run("boot", limit=len(original) + 1250, fail=3)
    partial = dest.read_bytes()
    suffix = batch2.read_bytes()
    assert partial == original + suffix[:1250] and not (events / "4").exists()
    dest.write_bytes(original[:-1])  # Acknowledged data must never be repaired.
    reject("boot")
    dest.write_bytes(partial[:-1] + bytes([partial[-1] ^ 1]))
    reject("boot")
    dest.write_bytes(partial)
    batch2.write_bytes(suffix.replace(b"entry:5", b"entry:6", 1))
    reject("boot")
    batch2.write_bytes(suffix)
    saved = point2.read_bytes()
    point2.write_bytes(point1.read_bytes())
    reject("boot")
    point2.write_bytes(saved)
    run("boot", fail=3, block_ack=True)
    assert dest.read_bytes() == original + suffix and not (events / "4").exists()
    synced = dest.stat().st_mtime_ns
    assert run("boot") == second
    assert dest.stat().st_mtime_ns == synced and dest.read_bytes() == original + suffix
    print("S2 restart: 1250 bytes into batch 2, interrupted before ack, no duplicate writes")

    dest.write_bytes(original)
    reject("boot")
    reject("prepare", 3, 1)
    point2.rename(profile / "old-point")
    reject("boot", code=3)
    (profile / "old-point").rename(point2)
    dest.write_bytes(original + suffix)
    point2.write_bytes(point1.read_bytes())
    reject("boot")
    point2.write_bytes(saved)
    marker = profile / "s2-profile"
    identity = marker.read_bytes()
    marker.write_text(uuid.uuid4().hex)
    reject("boot")
    marker.write_bytes(identity)
    dest.rename(profile / "original")
    dest.touch(mode=0o600)
    dest.write_bytes(original + suffix)
    reject("boot")
    (profile / "original").replace(dest)
    os.link(dest, profile / "alias")
    reject("boot")
    (profile / "alias").unlink()
    (events / "1").rename(root / "absent")
    reject("boot", code=3)
    (root / "absent").rename(events / "1")
    (events / "2").rename(events / "swap")
    (events / "4").rename(events / "2")
    (events / "swap").rename(events / "4")
    reject("boot")
    (events / "2").rename(events / "swap")
    (events / "4").rename(events / "2")
    (events / "swap").rename(events / "4")
    assert run("boot") == second
    print("S2 rollback: older journal, stale/missing point, identity, aliases, witness gap and swap refused")

    third, _, batch3 = prepare(3, sizes[2])
    assert third["tip"]["signer"] not in (first["tip"]["signer"], second["tip"]["signer"])
    expected = original + suffix + batch3.read_bytes()
    assert run("boot") == third
    batch2.unlink()
    batch3.unlink()
    complete = evidence()
    assert run("boot") == third and evidence() == complete
    assert dest.read_bytes() == expected and len(expected) == third["end"]
    assert expected.count(b"\n") == third["tip"]["count"] == sum(sizes)
    assert len(list(events.iterdir())) == 7
    if with_reference:
        reference(expected, third["tip"], sizes)
    print(f"S2 committed: three batches, {sum(sizes)} blocks, {len(expected)} bytes, repeat boot read-only")


def main():
    if not __debug__ or sys.platform != "linux":
        sys.exit("Linux with Python assertions enabled required")
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("init")
    commands.add_parser("boot")
    prepare = commands.add_parser("prepare")
    prepare.add_argument("generation", type=int)
    prepare.add_argument("rows", type=int)
    test = commands.add_parser("test")
    test.add_argument("--binary", type=Path, default=ROOT / "engine/blood/memphis")
    test.add_argument("--probe", type=Path)
    test.add_argument("--reference", action="store_true")
    args = parser.parse_args()
    build = ROOT / "target/blood"
    build.mkdir(parents=True, exist_ok=True)
    assert build.resolve() == build
    if args.action == "test":
        with tempfile.TemporaryDirectory(dir=build, prefix="s2-") as directory:
            probe = args.probe or build_probe(build / "s2-adapter")
            exercise(args.binary.resolve(strict=True), probe.resolve(strict=True),
                     Path(directory) / "trial", args.reference)
        return
    try:
        binary = (ROOT / "engine/blood/memphis").resolve(strict=True)
        probe = build_probe(build / "s2-adapter")
        demo = build / "s2-demo"
        if args.action == "init":
            fixture(demo)
        status = call(binary, probe, demo, args.action, getattr(args, "generation", 0),
                      getattr(args, "rows", 0))
    except (OSError, ValueError, AssertionError, subprocess.SubprocessError) as err:
        print(json.dumps(dict(phase="reconcile", reason=type(err).__name__)), file=sys.stderr)
        sys.exit(2)
    print(json.dumps(dict(phase=status["phase"], generation=status["generation"],
                          blocks=status["tip"]["count"], end=status["end"])))


if __name__ == "__main__":
    main()
