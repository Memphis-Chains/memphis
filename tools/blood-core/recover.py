"""Read a v1 event history from stdin without Blood or Memphis. No effects."""
import json
import re
import sys

MAX_BYTES = 1 << 20


def number(token):
    if not re.fullmatch(r"0|[1-9][0-9]{0,19}", token) or int(token) >= 2**64:
        raise ValueError
    return int(token)


def recover(data):
    if not data or len(data) > MAX_BYTES:
        raise ValueError
    limit = dict(value=0, source=0, supersedes=0)
    halted = limited = False
    pending = floor = result = first = now = 0
    lines = data.decode("ascii").removesuffix("\n").split("\n")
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
            if status == "unknown":
                first = 0
                continue
            overload = status == "fault" or reserve <= 10
            if limited and not overload and reserve >= 20:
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
    return dict(seq=len(lines), now=now, halted=halted, limited=limited,
                pending=pending, sample_floor=floor, last_result=result,
                first_good=first, limit=limit)


if __name__ == "__main__":
    try:
        print(json.dumps(recover(sys.stdin.buffer.read(MAX_BYTES + 1))))
    except ValueError:
        sys.exit(2)
