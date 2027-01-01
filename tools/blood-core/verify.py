"""Compare native replay with independent recovery at every interruption."""
import json
from pathlib import Path
import subprocess
import sys

from recover import recover
from recover_pulse import pulse
from vectors import example, histories, invalid, long_history

binary = Path(sys.argv[1]).resolve(strict=True)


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
        try:
            pulse(data)
        except ValueError:
            return
        raise SystemExit("recovery reader accepted invalid pulse")
    result.check_returncode()
    want = dict(schema=1, as_of=frame["now"], health=expected, issues=list(issues))
    if json.loads(result.stdout) != want or pulse(data) != want:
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
check_pulse("unknown", ["resources:unconfirmed"], history="1 9980 sample 9979 ok 45\n2 9981 resume")
check_pulse("degraded", ["control:halted", "resources:unconfirmed"], history="1 9980 halt")
check_pulse("degraded", ["control:reconcile", "resources:pressure"],
            history="1 9980 sample 9979 fault 99\n2 9981 sample 9981 ok 55")
check_pulse("unknown", ["resources:unconfirmed"],
            history="1 9980 sample 9979 fault 99\n2 9981 refused 1")
check_pulse("healthy", history="1 9980 sample 9979 fault 99\n2 9981 refused 1\n3 9982 sample 9982 ok 55")
for item in frame["checks"]:
    name = item["name"]
    check_pulse("unknown", [name + ":missing"], checks=[c for c in frame["checks"] if c != item])
    check_pulse("degraded", [name + ":warn"], checks=change(name, status="warn"))
check_pulse(None, schema=2)
check_pulse(None, history="1 10001 sample 10001 ok 50")
check_pulse(None, history="1 9000 halt\n3 9001 resume")
check_pulse(None, checks=change("worker", status="healthy"))
check_pulse(None, checks=[["heartbeat", 9500, "ok"], *frame["checks"][1:]])
check_pulse(None, checks=frame["checks"][:-1] + [frame["checks"][0]])
check_pulse(None, checks=[{"name": "mode-change", "measured": 10000, "status": "ok"}])
check_pulse(None, unexpected=True)
print("OK: PULSE freshness, missing evidence, failures, recovery and invalid snapshots")
