"""P3 differential acceptance. One process per prefix, no live data or executors."""
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

from access import verify as check_access
from recover import recover
from vectors import histories, invalid, long_history

# Decisions are fixed independently of both binaries and of Python state recovery.
PROBES = [
    (b"1 1 sample 1 ok 11", "steady"),
    (b"1 2 sample 2 ok 10", "shed_for_reserve"),
    (b"1 4001 sample 400 ok 30", "out_of_window"),
    (b"1 4000 sample 400 ok 30", "steady"),
    (b"1 1 sample 1 fault 100\n2 2 applied 1\n3 3 sample 3 ok 19", "reserve_low"),
    (b"1 1 sample 1 fault 100\n2 2 applied 1\n3 3 sample 3 ok 20", "confirm_recovery"),
    (b"1 1 sample 1 fault 100\n2 2 refused 1\n3 61 sample 61 ok 10", "cooldown"),
    (b"1 1 sample 1 fault 100\n2 2 refused 1\n3 62 sample 62 ok 10", "shed_for_reserve"),
]
REASONS = set("""
steady reconcile old_sample still_limited cooldown unknown reserve_low out_of_window
confirm_recovery shed_for_fault shed_for_reserve restore_optional limit_recorded
applied refused halted resumed
""".split())


def frame(binary, data):
    result = subprocess.run([binary, "p3"], input=data, capture_output=True, timeout=10)
    result.check_returncode()
    if result.stderr:
        raise ValueError(f"{binary.name}: unexpected trace")
    return json.loads(result.stdout)


def compare(blood, rust, data, expected=None):
    state = recover(data)
    a, b = frame(blood, data), frame(rust, data)
    decision = a["report"]["decision"]
    if expected is not None and decision != expected:
        raise ValueError(f"{expected} expected, got {decision}")
    owner = state["limit"] if state["limit"]["source"] else None
    proposal = None
    if state["pending"] == state["seq"]:
        action = "restore_optional" if state["limited"] else "shed_optional"
        proposal = dict(id=state["seq"], action=action)
    want = dict(report=dict(schema=1, decision=decision, state=state),
                proposal=proposal, owner=owner, guest=None)
    # Python's ordinary equality considers 1 == True. Compare JSON types too.
    canonical = [json.dumps(obj, sort_keys=True) for obj in (a, b, want)]
    if len(set(canonical)) != 1:
        raise ValueError(f"P3 mismatch at seq {state['seq']}: {canonical}")
    return decision


def reject(binaries, data):
    try:
        recover(data)
    except ValueError:
        pass
    else:
        raise ValueError("Python accepted an invalid history")
    for binary in binaries:
        result = subprocess.run([binary, "p3"], input=data, capture_output=True, timeout=10)
        if result.returncode != 2 or result.stdout or result.stderr:
            raise ValueError(f"{binary.name}: invalid input accepted or output leaked")


def cases():
    yield from histories
    # Cover both outcomes after HALT, exact cooldown and recovery boundaries,
    # ignored stale samples, pending work and the maximum u64 timestamp.
    yield b"1 18446744073709551615 sample 18446744073709551615 ok 10"
    for receipt in ("refused", "applied"):
        for gap in (59, 60):
            for quality, reserve in (("unknown", 0), ("fault", 100), ("ok", 10),
                                     ("ok", 11), ("ok", 19), ("ok", 20)):
                now = 100 + gap
                yield (f"1 1 sample 1 fault 100\n2 2 halt\n3 100 {receipt} 1\n"
                       f"4 101 resume\n5 102 sample 102 ok 20\n"
                       f"6 {now} sample {now} {quality} {reserve}\n"
                       f"7 {now + 1} sample {now} ok 30\n").encode()
    for gap in (3600, 3601):
        now = 10 + gap
        yield (f"1 1 sample 1 fault 99\n2 2 applied 1\n3 10 sample 10 ok 20\n"
               f"4 {now} sample {now} ok 20").encode()


def verify(blood, rust):
    decisions = Counter()
    bad = set(invalid)
    prefixes = set()
    for history in cases():
        prefix = b""
        for line in history.splitlines(keepends=True):
            prefix += line
            prefixes.add(prefix)
    for probe, reason in PROBES:
        compare(blood, rust, probe, reason)
        lines = probe.splitlines(keepends=True)
        for i in range(len(lines)):
            prefixes.add(b"".join(lines[:i + 1]))
    for prefix in sorted(prefixes):
        reason = compare(blood, rust, prefix)
        decisions[reason] += 1
        # A corrupt suffix must hide even an already computed proposal.
        bad.add(prefix.removesuffix(b"\n") + b"\n0 0 halt")
    if set(decisions) != REASONS:
        raise ValueError(f"uncovered or unexpected decisions: {set(decisions) ^ REASONS}")
    for data in sorted(bad):
        reject((blood, rust), data)
    compare(blood, rust, long_history, "steady")
    print(f"P3 OK: {len(prefixes)} unique prefixes, {len(decisions)} decisions, "
          f"{len(bad)} rejections, {len(PROBES)} boundary probes, 10,000 events")
    for binary in (blood, rust):
        print(f"Access contract: {binary.name}")
        check_access(binary)


if __name__ == "__main__":
    if not __debug__:
        sys.exit("assertions required")
    verify(*(Path(arg).resolve(strict=True) for arg in sys.argv[1:]))
