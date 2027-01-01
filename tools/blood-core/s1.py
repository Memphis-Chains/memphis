"""Linux S1. Only a new, private synthetic profile under the ignored build directory."""
import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import resource
import select
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from writer_lease import Admission

EMPTY = dict(count=0, signer="", hash="0" * 64)
MARKER = b"memphis-s1-synthetic-v1\n"


def initialize(folder):
    folder.mkdir(mode=0o700)
    (folder / "state").mkdir(mode=0o700)
    (folder / "s1-fixture").write_bytes(MARKER)
    lock = Admission(folder / "state")
    lock.initialize()
    return lock


@contextmanager
def adapter(probe, folder, signing):
    with subprocess.Popen([probe, "sign" if signing else "verify"], cwd=folder, env={},
                          umask=0o077, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL) as child:
        ready = False
        try:
            assert select.select([child.stdout], [], [], 10)[0], "adapter startup timeout"
            assert child.stdout.readline() == b"ready\n"
            ready = True
            yield child
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
            if ready:
                (folder / "s1.sock").unlink(missing_ok=True)


def control(pid, expected):
    return json.dumps(dict(schema=1, uid=os.getuid(), pid=pid, expected=expected)).encode()


def disk_limit():
    # A real short write on Linux, strictly confined to the child process.
    signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
    resource.setrlimit(resource.RLIMIT_FSIZE, (1250, 1250))


def invoke(binary, folder, signing, payload, *, limited=False, command=None):
    return subprocess.run([binary, command or ("s1-append" if signing else "s1-verify")],
                          input=payload, cwd=folder, env={}, umask=0o077, capture_output=True,
                          timeout=90, preexec_fn=disk_limit if limited else None)


def run(binary, probe, folder, expected, *, failure=None, limited=False, prepare=False, recovery=None):
    signing = expected == EMPTY
    assert not prepare or signing
    assert recovery is None or not signing
    directory = (tempfile.TemporaryDirectory(dir=folder, prefix="boot-")
                 if recovery is not None else nullcontext(folder))
    with directory as endpoint, adapter(probe, Path(endpoint), signing) as child:
        start = time.monotonic()
        payload = control(child.pid, expected)
        command = "s1-prepare" if prepare else None
        if recovery is not None:
            command = "s1-recover"
            payload = json.dumps(dict(recovery, trial=json.loads(payload),
                                      endpoint=Path(endpoint).name)).encode()
        result = invoke(binary, folder, signing, payload, limited=limited, command=command)
        elapsed = time.monotonic() - start
        if failure is not None:
            assert result.returncode == failure and not result.stdout and not result.stderr, (
                result.returncode, failure, len(result.stdout), result.stderr[:100])
            return
        assert result.returncode == 0 and not result.stderr, (result.returncode, result.stderr[:100])
        assert child.wait(timeout=5) == 0
        count, signer, digest = child.stdout.read().decode().split()
        receipt = json.loads(result.stdout)
        assert int(count) == 10000 and receipt == dict(count=10000, signer=signer, hash=digest)
        if not command:
            print(f"S1 {'append' if signing else 'verify'}: {count} signed blocks, {elapsed:.3f} s")
        return receipt


def reference(data, expected):
    result = subprocess.run(["node", "scripts/protect-test-env.mjs", "./node_modules/.bin/tsx",
                             HERE / "s1-reference.mts"], input=data, cwd=ROOT, timeout=90,
                            stdout=subprocess.PIPE, check=True)
    assert json.loads(result.stdout) == expected
    print("S1 1.x: 10000 TS canonical hashes and strict NAPI decisions, 3 bad signatures rejected")


def exercise(binary, probe, root, with_reference):
    folder = root / "batch"
    lock = initialize(folder)
    path = folder / "s1-journal.jsonl"
    checkpoint = run(binary, probe, folder, EMPTY)
    data = path.read_bytes()
    assert data.endswith(b"\n") and data.count(b"\n") == 10000
    assert path.stat().st_mode & 0o077 == 0
    assert run(binary, probe, folder, checkpoint) == checkpoint
    assert path.read_bytes() == data
    print(f"S1 size: {len(data)} bytes")
    if with_reference:
        reference(data, checkpoint)

    # Even a repeated operation with a fresh signer cannot replace a file.
    run(binary, probe, folder, EMPTY, failure=3)
    assert path.read_bytes() == data
    run(binary, probe, folder, dict(checkpoint, hash="0" * 64), failure=2)
    run(binary, probe, folder, dict(checkpoint, signer="0" * 64), failure=2)

    # Read a corrupted copy, never the successful batch. Alterations cover
    # bytes outside the payload, including a well-shaped but invalid signature.
    damaged = root / "damaged"
    initialize(damaged)
    copy = damaged / path.name
    rows = data.splitlines(keepends=True)
    first, second = rows[:2]

    def modified(field, value):
        obj = json.loads(first)
        obj[field] = value
        return (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode()

    def reject(content):
        copy.write_bytes(content)
        run(binary, probe, damaged, checkpoint, failure=2)
        assert copy.read_bytes() == content

    for bad in (modified("signature", "0" * 128), modified("hash", "1" * 64),
                modified("prev_hash", "1" * 64), modified("signer", "1" * 64),
                first.replace(b"entry:0", b"entry:1"), first.replace(b"S1", b"s1"),
                b'{"unknown":0,' + first[1:], b'{"index":0,' + first[1:],
                first.rstrip(b"\n") + b" \n"):
        assert bad != first
        reject(bad + data[len(first):])
    reject(data[:-1])
    reject(data[:-len(rows[-1])])
    reject(data + rows[-1])
    reject(first + first + data[len(first) + len(second):])
    reject(second + first + data[len(first) + len(second):])
    # A bad last signature has to fail after 9999 successful strict calls.
    last = json.loads(rows[-1])
    reject(data[:-len(rows[-1])] + rows[-1].replace(last["signature"].encode(), b"0" * 128))
    print("S1 verification: 15 corrupted journals and 2 wrong checkpoints refused")

    def denied(code, *, wrong_peer=False):
        with adapter(probe, empty, True) as child:
            payload = control(child.pid + int(wrong_peer), EMPTY)
            result = invoke(binary, empty, True, payload)
            assert result.returncode == code and not result.stdout and not result.stderr, result.returncode
            assert not (empty / path.name).exists()

    empty = root / "blocked"
    admission = initialize(empty)
    with admission.lease(False):
        denied(3)
    with admission.window(1):
        denied(3)
    admission.close_and_drain(1)
    denied(2)  # writers.lock is free but ingress is still closed.
    admission.reopen()
    denied(2, wrong_peer=True)
    marker = empty / "s1-fixture"
    marker.write_bytes(b"other\n")
    denied(2)
    marker.write_bytes(MARKER)
    admission.record.write_bytes(b'{"version":1,"mode":"closed","mode":"open"}')
    denied(2)
    print("S1 admission: 6 refusals without creating a journal")

    partial = root / "short"
    initialize(partial)
    run(binary, probe, partial, EMPTY, limited=True, failure=3)
    broken = partial / path.name
    prefix = broken.read_bytes()
    assert len(prefix) == 1250 and prefix.count(b"\n") == 2 and not prefix.endswith(b"\n")
    run(binary, probe, partial, EMPTY, failure=3)
    run(binary, probe, partial, checkpoint, failure=2)
    assert broken.read_bytes() == prefix
    assert path.read_bytes() == data and lock.mode() == "open"
    print("S1 short write: no receipt, retry and verification refused, 1250 bytes preserved")


def build_probe(target):
    subprocess.run(["cargo", "build", "--release", "--locked", "--bin", "s1",
                    "--target-dir", target], cwd=HERE / "signature-probe", check=True)
    return target / "release/s1"


def main():
    if not __debug__ or sys.platform != "linux":
        sys.exit("Linux with Python assertions enabled required")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--probe", type=Path, help="already built release signature-probe S1 adapter")
    parser.add_argument("--reference", action="store_true", help="compare TS and local 1.x NAPI")
    parser.add_argument("--recovery", action="store_true", help="also interrupt and restart the supervisor")
    args = parser.parse_args()
    build = ROOT / "target/blood"
    build.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=build, prefix="s1-") as directory:
        root = Path(directory)
        probe = args.probe or build_probe(root / "cargo")
        exercise(args.binary.resolve(strict=True), probe.resolve(strict=True), root, args.reference)
        if args.recovery:
            from s1_recovery import exercise_recovery
            exercise_recovery(args.binary.resolve(strict=True), probe.resolve(strict=True), root,
                              args.reference)


if __name__ == "__main__":
    main()
