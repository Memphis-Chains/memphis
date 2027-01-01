"""Crash/restart acceptance for one synthetic S1 operation. Linux only.

The supervisor owns trust/ and the operation ID. Only the Blood host can
extend the journal. Nothing in this test selects a user's data directory.
"""
import argparse
from contextlib import contextmanager
import fcntl
import json
import multiprocessing
import os
import re
import select
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import uuid

from recover_snapshot import unique_fields
from s1 import EMPTY, ROOT, build_probe, initialize, reference, run

DEST = "s1-journal.jsonl"
SOURCE = "s1-prepared.jsonl"
STATE = "checkpoint.json"


def require(ok):
    if not ok:
        raise ValueError("invalid S1 checkpoint or file identity")


@contextmanager
def directory(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        yield fd
    finally:
        os.close(fd)


def private_file(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
            and info.st_nlink == 1 and not info.st_mode & 0o077)
    return [info.st_dev, info.st_ino]


def encode(record):
    return json.dumps(record, sort_keys=True, separators=(",", ":"), allow_nan=False).encode() + b"\n"


def load(root):
    path = root / "trust" / STATE
    private_file(path)
    with path.open("rb") as stream:
        raw = stream.read(1025)
    require(0 < len(raw) <= 1024)
    state = json.loads(raw, object_pairs_hook=unique_fields)
    require(type(state) is dict and raw == encode(state))
    require(set(state) == {"version", "operation", "phase", "length", "expected", "file"})
    require(type(state["version"]) is int and state["version"] == 1)
    require(state["operation"] == root.name and re.fullmatch("[0-9a-f]{32}", root.name))
    require(state["phase"] in ("prepared", "committed"))
    require(type(state["length"]) is int and 0 < state["length"] <= 10_240_000)
    require(type(state["file"]) is list and all(type(n) is int for n in state["file"])
            and state["file"] == private_file(root / "profile" / DEST))
    expected = state["expected"]
    require(type(expected) is dict and set(expected) == {"count", "hash", "signer"})
    require(type(expected["count"]) is int and expected["count"] == 10000)
    for name in ("hash", "signer"):
        require(type(expected[name]) is str and re.fullmatch("[0-9a-f]{64}", expected[name]))
    return state


def publish(root, lock, state):
    # Called only by the coordinator holding the trust directory lock. A
    # leftover staging file is never a checkpoint, even if its JSON is valid.
    trust = root / "trust"
    fd, stage = tempfile.mkstemp(dir=trust, prefix=".next-")
    with os.fdopen(fd, "wb") as stream:
        stream.write(encode(state))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stage, trust / STATE)
    os.fsync(lock)
    require(load(root) == state)


def prepare(binary, probe, root, lock):
    profile = root / "profile"
    require(not (root / "trust" / STATE).exists())
    expected = run(binary, probe, profile, EMPTY, prepare=True)
    state = dict(version=1, phase="prepared", operation=root.name, expected=expected,
                 file=private_file(profile / DEST), length=(profile / SOURCE).stat().st_size)
    # Persist the operation binding and directory entries before publishing.
    for name in ("s1-operation", "s1-fixture"):
        with (profile / name).open("rb") as stream:
            os.fsync(stream.fileno())
    for path in (profile / "state", profile, root, root.parent):
        with directory(path) as fd:
            os.fsync(fd)
    publish(root, lock, state)


def recover(binary, probe, root, lock, barrier, *, limited=False, failure=None):
    state = load(root)
    os.fsync(lock)  # Covers a previous crash between rename and directory sync.
    control = {k: state[k] for k in ("operation", "length", "phase")}
    receipt = run(binary, probe, root / "profile", state["expected"], recovery=control,
                  limited=limited, failure=failure)
    if failure is not None:
        return None
    require(receipt == state["expected"] and load(root) == state)
    if state["phase"] == "prepared":
        barrier("synced")
        state["phase"] = "committed"
        publish(root, lock, state)
        barrier("committed")
    return receipt


def supervisor(binary, probe, root, stop, limited, channel):
    # No key, checkpoint, expected hash or prefix is passed across restarts.
    def barrier(name):
        if stop == name:
            channel.send(("barrier", name))
            channel.recv()  # The test parent kills only this disposable process.

    with directory(root / "trust") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if stop == "prepared":
            prepare(binary, probe, root, lock)
            barrier("prepared")
        result = recover(binary, probe, root, lock, barrier, limited=limited,
                         failure=3 if limited else None)
        channel.send(("receipt", result))


def boot(binary, probe, root, *, stop=None, limited=False):
    ctx = multiprocessing.get_context("spawn")
    parent, channel = ctx.Pipe()
    child = ctx.Process(target=supervisor, args=(binary, probe, root, stop, limited, channel))
    with parent, channel:
        child.start()
        channel.close()
        try:
            assert parent.poll(120), "supervisor timeout"
            kind, value = parent.recv()
            if stop:
                assert (kind, value) == ("barrier", stop)
                child.kill()
                child.join(10)
                assert child.exitcode == -signal.SIGKILL
                return None
            child.join(10)
            assert child.exitcode == 0 and kind == "receipt"
            return value
        finally:
            if child.is_alive():
                child.kill()
                child.join()


def expect_invalid(root):
    try:
        load(root)
    except (ValueError, FileNotFoundError):
        return
    raise AssertionError("invalid checkpoint accepted")


def unchanged(path):
    info = path.stat()
    return info.st_ino, info.st_mtime_ns, path.read_bytes()


def interrupt_adapter(probe, profile, signed):
    # Stop an actual verifier between rows. The next boot must not require
    # the operator to identify or remove this socket.
    with subprocess.Popen([probe, "verify"], cwd=profile, env={}, umask=0o077,
                          stdout=subprocess.PIPE, stdin=subprocess.DEVNULL) as child:
        try:
            assert select.select([child.stdout], [], [], 10)[0]
            assert child.stdout.readline() == b"ready\n"
            with socket.socket(socket.AF_UNIX) as client, directory(profile) as fd:
                client.settimeout(10)
                client.connect(f"/proc/self/fd/{fd}/s1.sock")
                row = signed[:signed.index(b"\n") + 1]
                client.sendall(row)
                with client.makefile("rb") as stream:
                    assert stream.readline(66) == json.loads(row)["hash"].encode() + b"\n"
                child.kill()
                assert child.wait(10) == -signal.SIGKILL
        finally:
            if child.poll() is None:
                child.kill()
    return (profile / "s1.sock").stat().st_ino


def new_profile(base):
    root = base / uuid.uuid4().hex
    root.mkdir(mode=0o700)
    trust = root / "trust"
    trust.mkdir(mode=0o700)
    profile = root / "profile"
    admission = initialize(profile)
    (profile / "s1-operation").write_text(root.name)
    return root, admission


def exercise_recovery(binary, probe, base, with_reference):
    root, admission = new_profile(base)
    trust, profile = root / "trust", root / "profile"
    source, dest, record = profile / SOURCE, profile / DEST, trust / STATE

    boot(binary, probe, root, stop="prepared")
    state = load(root)
    assert state["phase"] == "prepared" and dest.read_bytes() == b""
    signed = source.read_bytes()
    checkpoint = record.read_bytes()
    assert len(signed) == state["length"] and signed.count(b"\n") == 10000
    stale = interrupt_adapter(probe, profile, signed)
    assert boot(binary, probe, root, limited=True) is None
    assert dest.read_bytes() == signed[:1250] and record.read_bytes() == checkpoint
    print("S1 restart: killed after preparation, short write at byte 1250, no receipt")

    # Faults on a disposable disk fixture. Never alter any runtime profile.
    record.rename(trust / ".next-only")
    expect_invalid(root)
    (trust / ".next-only").rename(record)
    for bad in (checkpoint[:-2], checkpoint * 2, encode(dict(state, version=2)),
                encode(dict(state, operation=uuid.uuid4().hex)), encode(dict(state, phase="open")),
                encode(dict(state, length=True)), encode(dict(state, length=10240001)),
                encode(dict(state, extra=0)), b'{"version":1,' + checkpoint[1:]):
        record.write_bytes(bad)
        expect_invalid(root)
    record.write_bytes(checkpoint)
    original = profile / "original"
    dest.rename(original)
    dest.write_bytes(original.read_bytes())
    dest.chmod(0o600)
    expect_invalid(root)
    original.replace(dest)
    os.link(dest, original)
    expect_invalid(root)
    original.unlink()
    assert load(root) == state

    def rejected(code=2):
        before = unchanged(dest)
        witness = unchanged(record)
        with directory(trust) as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            assert recover(binary, probe, root, lock, lambda _: None, failure=code) is None
        assert before == unchanged(dest) and witness == unchanged(record)

    with admission.lease(False):
        rejected(3)
    admission.close_and_drain(1)
    rejected()
    admission.reopen()
    (profile / "s1-operation").write_text("different")
    rejected()
    (profile / "s1-operation").write_text(root.name)
    source.write_bytes(signed[:-1])
    rejected()
    source.write_bytes(signed.replace(b"entry:0", b"entry:1", 1))
    rejected()
    source.write_bytes(signed)
    wrong = dict(state["expected"], signer="0" * 64)
    record.write_bytes(encode(dict(state, expected=wrong)))
    rejected()
    record.write_bytes(checkpoint)
    dest.write_bytes(signed[:1249] + bytes([signed[1249] ^ 1]))
    rejected()
    dest.write_bytes(signed[:1250])
    print("S1 restart: 10 invalid/missing checkpoints, 2 file identity failures, 7 blocked recoveries")

    # From a fresh interpreter, finish precisely the missing suffix. Kill before
    # committing. Restart and kill again after commit but before the reply.
    boot(binary, probe, root, stop="synced")
    complete = unchanged(dest)
    assert complete[2] == signed and record.read_bytes() == checkpoint
    boot(binary, probe, root, stop="committed")
    assert unchanged(dest) == complete
    assert load(root) == dict(state, phase="committed")
    committed = unchanged(record)
    source.unlink()  # A committed journal is verifiable without the redo copy.
    assert boot(binary, probe, root) == state["expected"]
    assert unchanged(dest) == complete and unchanged(record) == committed
    assert (profile / "s1.sock").stat().st_ino == stale
    if with_reference:
        reference(complete[2], state["expected"])
    print("S1 restart: 10000 verified, lost replies before/after commit, same bytes and receipt")

    # Once committed, even an exact short prefix is evidence of loss. No repair.
    source.write_bytes(signed)
    dest.write_bytes(signed[:1250])
    rejected()
    assert unchanged(record) == committed
    print("S1 restart: post-commit truncation refused, evidence preserved")


def demo(binary, probe, base, action):
    # One fixed synthetic profile. A missing checkpoint never means "start over".
    if action == "prepare":
        base.mkdir(mode=0o700, exist_ok=False)
        root, _ = new_profile(base)
    else:
        root, = base.iterdir()
    require(re.fullmatch("[0-9a-f]{32}", root.name))
    for path in (base, root, root / "trust", root / "profile", root / "profile/state"):
        info = path.lstat()
        require(path.resolve(strict=True) == path and stat.S_ISDIR(info.st_mode)
                and info.st_uid == os.getuid() and not info.st_mode & 0o077)
    with directory(root / "trust") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action == "prepare":
            prepare(binary, probe, root, lock)
            with directory(base.parent) as parent:
                os.fsync(parent)
            return dict(phase="prepared", operation=root.name)
        receipt = recover(binary, probe, root, lock, lambda _: None)
        return dict(phase="committed", operation=root.name, blocks=receipt["count"])


def main():
    if not __debug__ or sys.platform != "linux":
        sys.exit("Linux with Python assertions enabled required")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "boot"])
    args = parser.parse_args()
    build = ROOT / "target/blood"
    try:
        binary = (ROOT / "engine/blood/memphis").resolve(strict=True)
        build.mkdir(parents=True, exist_ok=True)
        require(build.resolve() == build)
        probe = build_probe(build / "s1-adapter")
        status = demo(binary, probe, build / "s1-demo", args.action)
    except (OSError, ValueError, AssertionError, subprocess.SubprocessError) as err:
        print(json.dumps(dict(phase="reconcile", reason=type(err).__name__)), file=sys.stderr)
        sys.exit(2)
    print(json.dumps(status))


if __name__ == "__main__":
    main()
