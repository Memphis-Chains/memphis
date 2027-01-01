"""Recompute the health view of a historical PULSE sample without Blood."""
import json
import sys

from recover import fold, MAX_BYTES
from recover_snapshot import unique_fields

AGES = {"heartbeat": 720, "read": 120, "write": 120, "integrity": 120,
        "slo": 3600, "scheduler": 120, "worker": 120, "backup": 86400, "restore": 604800}
CRITICAL = {"heartbeat", "read", "write", "integrity", "restore"}
LEVELS = ["healthy", "unknown", "degraded", "unhealthy"]


def unsigned(value):
    if type(value) is not int or not 0 <= value < 2**64:
        raise ValueError
    return value


def pulse(data):
    if len(data) > MAX_BYTES:
        raise ValueError
    src = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields)
    if type(src) is not dict or set(src) != {"schema", "started", "now", "checks", "history"}:
        raise ValueError
    start, now = unsigned(src["started"]), unsigned(src["now"])
    if (unsigned(src["schema"]) != 1 or not 0 < start <= now or type(src["checks"]) is not list
            or type(src["history"]) is not str):
        raise ValueError
    checks = {}
    for item in src["checks"]:
        if type(item) is not dict or set(item) != {"name", "measured", "status"}:
            raise ValueError
        name, status = item["name"], item["status"]
        if (type(name) is not str or name not in AGES or name in checks
                or status not in ("ok", "fail", "warn", "unknown")):
            raise ValueError
        checks[name] = unsigned(item["measured"]), status
    issues = []
    level = 0

    def add(reason, severity=1):
        nonlocal level
        level = max(level, severity)
        issues.append(reason)

    for name, age in AGES.items():
        if name not in checks:
            add(name + ":missing")
            continue
        at, status = checks[name]
        earliest = 1 if name in ("restore", "backup") else start
        if not earliest <= at <= now:
            add(name + ":invalid_time")
        elif now - at > age:
            add(name + ":stale")
        elif status == "unknown":
            add(name + ":unknown")
        elif status != "ok":
            add(name + ":" + status, 3 if status == "fail" and name in CRITICAL else 2)

    observation = None
    if src["history"]:
        state, observation = fold(src["history"].encode("ascii"))
        if state["now"] > now:
            raise ValueError
        for key, issue in (("halted", "halted"), ("pending", "reconcile"), ("limited", "limited")):
            if state[key]:
                add("control:" + issue, 2)
        if observation and observation[0] <= state["last_result"]:
            observation = None
    if not observation or observation[0] < start:
        add("resources:unconfirmed")
    elif now - observation[0] > 3600:
        add("resources:stale")
    elif observation[1] == "unknown":
        add("resources:unknown")
    elif observation[1] == "fault" or observation[2] <= 10:
        add("resources:pressure", 2)
    return dict(schema=1, as_of=now, health=LEVELS[level], issues=issues)


if __name__ == "__main__":
    try:
        print(json.dumps(pulse(sys.stdin.buffer.read(MAX_BYTES + 1))))
    except (ValueError, RecursionError):
        sys.exit(2)
