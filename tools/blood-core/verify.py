"""Compare native replay with independent recovery at every interruption."""
import json
from pathlib import Path
import subprocess
import sys

from recover import recover

binary = Path(sys.argv[1]).resolve(strict=True)
example = Path(__file__).with_name("example.events").read_bytes()
histories = [
    example,
    example.replace(b"\n", b"\r\n"),
    b"1 1 halt\r",
    b"1 1 limit 0 18446744073709551615",
    b"""1 1 sample 1 ok 5
2 2 halt
3 3 applied 1
4 4 sample 4 ok 70
5 5 resume
6 6 sample 4 fault 3
7 7 sample 7 ok 20
8 8 sample 8 ok 30
9 70 sample 70 ok 30
10 71 refused 9
11 72 sample 72 ok 99
12 74 sample 73 fault 50
13 80 sample 80 unknown 90
14 131 sample 130 ok 20
15 132 sample 132 ok 21
16 132 applied 15
17 133 sample 133 fault 3
18 200 sample 200 fault 3
19 202 refused 18
""",
    b"""1 4000 sample 399 fault 3
2 4010 sample 5000 fault 99
3 4011 sample 4011 ok 9
4 4100 applied 3
5 4300 sample 4100 ok 54
6 4301 sample 4301 ok 44
7 4302 sample 4301 ok 44
8 8000 sample 7999 ok 44
9 8003 sample 8002 ok 19
10 8004 limit 0 0
""",
]


def run(data):
    return subprocess.run([binary, "replay"], input=data, capture_output=True, timeout=5)


count = 0
for history in histories:
    prefix = b""
    for line in history.splitlines(keepends=True):
        prefix += line
        proc = run(prefix)
        proc.check_returncode()
        report = json.loads(proc.stdout)
        if report["schema"] != 1 or report["state"] != recover(prefix):
            raise SystemExit(f"recovery mismatch at prefix {count + 1}")
        if proc.stdout != run(prefix).stdout:
            raise SystemExit("replay changed between processes")
        count += 1
invalid = [
    b"", b"1 0 halt", b"1 1 halt\r\r\n", b"1 1 limit 0 05", b"2 1 resume", b"1 1 applied 1", b"1 1 limit 1 5",
    b"1 1 halt\n2 1 limit 0 5", example + b"11 202 applied 8",
    example + b"11 201 limit 1 60", b"1 2 halt\n2 1 resume", b"1 1 sample 0 ok 0",
    b"1 1 sample 1 ok 101", b"1 8 sample 3 fault 0\n\n", b"1 1 halt\xff",
    b"1 1 limit 0 18446744073709551616", b"x" * (2**20 + 1),
]
for data in invalid:
    proc = run(data)
    if proc.returncode not in (2, 3) or proc.stdout:
        raise SystemExit("invalid input accepted or partial report leaked")
    try:
        recover(data)
    except ValueError:
        continue
    raise SystemExit("independent reader accepted invalid input")
for args, expected in [(example, {"value": 30, "source": 2, "supersedes": 1}),
                       (b"1 2 halt", None)]:
    result = subprocess.run([binary, "recall"], input=args, capture_output=True, check=True)
    if json.loads(result.stdout) != expected:
        raise SystemExit("incorrect memory projection")
# This exercises the bounded event stream, not the Memphis 1.x block format.
long_history = example + b"".join(
    f"{seq} {seq + 200} sample {seq + 200} ok 59\n".encode()
    for seq in range(11, 10_001)
)
full = run(long_history)
full.check_returncode()
if json.loads(full.stdout)["state"] != recover(long_history):
    raise SystemExit("long recovery mismatch")
print(f"OK: {count} prefixes, {len(invalid)} rejections, 10,000 events")

# PULSE is a read-only projection of an injected snapshot. Contract checks
# include expiry, a prior boot, duplicate evidence and a receipt without proof.
frame = json.loads(Path(__file__).with_name("example.pulse").read_text())


def check_pulse(expected, issues=(), **changes):
    data = json.dumps({**frame, **changes}).encode()
    result = subprocess.run([binary, "pulse"], input=data, capture_output=True, timeout=5)
    if expected is None:
        if result.returncode != 2 or result.stdout:
            raise SystemExit("malformed pulse accepted or emitted a partial report")
        return
    result.check_returncode()
    want = dict(schema=1, as_of=frame["now"], health=expected, issues=list(issues))
    if json.loads(result.stdout) != want:
        raise SystemExit(f"pulse mismatch: {result.stdout!r} != {want}")


def change(name, **fields):
    return [{**c, **fields} if c["name"] == name else c for c in frame["checks"]]


check_pulse("healthy")
check_pulse("healthy", checks=list(reversed(frame["checks"])))
check_pulse("healthy", checks=change("heartbeat", measured=9280))
check_pulse("unknown", ["heartbeat:stale"], checks=change("heartbeat", measured=9279))
check_pulse("unknown", ["heartbeat:invalid_time"], started=9501)
check_pulse("unknown", ["worker:invalid_time"], checks=change("worker", measured=10001))
check_pulse("unknown", ["resources:unconfirmed"], history="")
check_pulse("unknown", ["resources:unknown"], history="1 9800 sample 9800 unknown 80")
check_pulse("unknown", ["resources:stale"], started=100, history="1 200 sample 200 ok 80")
check_pulse("degraded", ["control:reconcile", "resources:pressure"],
            history="1 9980 sample 9979 ok 10")
check_pulse("degraded", ["control:limited", "resources:unconfirmed"],
            history="1 9980 sample 9979 ok 10\n2 9981 applied 1")
check_pulse("degraded", ["scheduler:fail"], checks=change("scheduler", status="fail"))
check_pulse("unhealthy", ["restore:fail"], checks=change("restore", status="fail"))
check_pulse("unhealthy", ["write:fail", "restore:missing"], checks=change("write", status="fail")[:-1])
for item in frame["checks"]:
    name = item["name"]
    check_pulse("unknown", [name + ":missing"], checks=[c for c in frame["checks"] if c != item])
    check_pulse("degraded", [name + ":warn"], checks=change(name, status="warn"))
check_pulse(None, schema=2)
check_pulse(None, history="1 10001 sample 10001 ok 50")
check_pulse(None, history="1 9000 halt\n3 9001 resume")
check_pulse(None, checks=change("worker", status="healthy"))
check_pulse(None, checks=frame["checks"][:-1] + [frame["checks"][0]])
check_pulse(None, checks=[{"name": "mode-change", "measured": 10000, "status": "ok"}])
check_pulse(None, unexpected=True)
print("OK: PULSE freshness, missing evidence, failures, recovery and invalid snapshots")
