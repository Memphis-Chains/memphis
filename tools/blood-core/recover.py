"""Recover a v1 history or v2 policy and history without Blood. No effects."""
import json
import re
import sys

MAX_BYTES = 1 << 20


def number(token):
    if not re.fullmatch(r"0|[1-9][0-9]{0,19}", token) or int(token) >= 2**64:
        raise ValueError
    return int(token)


def recover(data, version=1):
    return fold(data, version)[0]


def fold(data, version=1):
    if not data or len(data) > MAX_BYTES or version not in (1, 2):
        raise ValueError
    limit = dict(value=0, source=0, supersedes=0)
    halted = limited = False
    pending = floor = result = first = now = 0
    observation = None
    lines = data.decode("ascii").removesuffix("\n").split("\n")
    threshold = 20
    if version == 2:
        header = lines.pop(0).removesuffix("\r")
        kind, schema, value = header.split(" ")
        threshold = number(value)
        if not lines or (kind, schema) != ("policy", "2") or not 11 <= threshold <= 100:
            raise ValueError
    for seq, line in enumerate(lines, 1):
        line = line.removesuffix("\r")  # Blood str.lines strips a trailing CR.
        if len(line) > 128:
            raise ValueError
        index, time, op, *args = line.split(" ")
        if number(index) != seq or number(time) < max(now, 1):
            raise ValueError
        now = number(time)
        if op == "limit" and not halted:
            expected, amount = map(number, args)
            if expected != limit["source"]:
                raise ValueError
            limit = dict(value=amount, source=seq, supersedes=expected)
        elif op in ("halt", "resume") and not args:
            first = 0
            halted = op == "halt"
            if not halted:
                floor = now
                observation = None
        elif op in ("applied", "refused") and pending and args == [str(pending)]:
            if op == "applied":
                limited = not limited
            pending, result = 0, now
        elif op == "sample":
            stamp, status, budget = args
            ts, reserve = number(stamp), number(budget)
            if not ts or reserve > 100 or status not in ("fault", "unknown", "ok"):
                raise ValueError
            if halted or pending:
                continue
            if ts <= result or not 0 <= now - ts <= 3600:
                first = 0
                continue
            if ts <= floor:
                continue
            floor = ts
            observation = ts, status, reserve
            if status == "unknown":
                first = 0
                continue
            overload = status == "fault" or reserve <= 10
            if limited and not overload and reserve >= threshold:
                if not first or now - first > 3600:
                    first = ts
                elif now - result >= 60:
                    first, pending = 0, seq
            else:
                first = 0
                if overload and not limited and (not result or now - result >= 60):
                    pending = seq
        else:
            raise ValueError
    state = dict(seq=len(lines), now=now, halted=halted, limited=limited,
                 pending=pending, sample_floor=floor, last_result=result,
                 first_good=first, limit=limit)
    result = state if version == 1 else dict(schema=2, recovery=threshold, state=state)
    return result, observation


if __name__ == "__main__":
    try:
        if sys.argv[1:] not in ([], ["--v2"]):
            raise ValueError
        version = 2 if sys.argv[1:] == ["--v2"] else 1
        print(json.dumps(recover(sys.stdin.buffer.read(MAX_BYTES + 1), version)))
    except ValueError:
        sys.exit(2)
