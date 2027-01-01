"""Independent acceptance for the B0 return threshold. Synthetic inputs only."""
import json
from pathlib import Path
import subprocess
import sys

from compare import PROBES, cases
from recover import recover
from vectors import invalid, long_history


def read(binary, op, data, ok=True):
    p = subprocess.run([binary, op], input=data, capture_output=True, timeout=15, env={})
    if ok is None:  # Cross-policy replay can invalidate an otherwise valid receipt.
        ok = p.returncode == 0
    if p.stderr or p.returncode != (0 if ok else 2) or (not ok and p.stdout):
        raise ValueError(f"{binary.name} {op}: unexpected exit or output ({p.returncode})")
    return json.loads(p.stdout) if ok else None


def prefixes(*, policy_example=True):
    inputs = set()
    histories = [*cases(), *(p for p, _ in PROBES)]
    if policy_example:
        histories.append(Path(__file__).with_name("example.p5").read_bytes().split(b"\n", 1)[1])
    for history in histories:
        lines = history.splitlines(keepends=True)
        for i in range(len(lines)):
            inputs.add(b"".join(lines[:i + 1]))
    return inputs


def verify(blood, rust):
    inputs = prefixes()
    probes = {}
    for threshold in (11, 20, 35, 100):
        start = b"1 1 sample 1 fault 99\n2 2 applied 1\n"
        for reserve in (threshold - 1, threshold):
            data = start + f"3 62 sample 62 ok {reserve}\n".encode()
            probes[threshold, data] = ("still_limited" if reserve == 10 else
                                       "reserve_low" if reserve < threshold else "confirm_recovery")
            probes[threshold, data + f"4 63 sample 63 ok {reserve}\n".encode()] = (
                "restore_optional" if reserve == threshold else probes[threshold, data])
    good = incompatible = 0
    for threshold in (11, 20, 35, 100):
        header = f"policy 2 {threshold}\n".encode()
        for history in sorted(inputs | {h for t, h in probes if t == threshold} | {long_history}):
            data = header + history
            a, b = [read(binary, "p5", data, None) for binary in (blood, rust)]
            try:
                recovered = recover(data, version=2)
            except ValueError:
                assert a is None and b is None and (threshold, history) not in probes
                incompatible += 1
                continue
            frame = a["frame"]
            state = frame["report"]["state"]
            expect = dict(schema=2, recovery=threshold, state=state)
            if (json.dumps(a, sort_keys=True) != json.dumps(b, sort_keys=True)
                    or json.dumps(recovered, sort_keys=True) != json.dumps(expect, sort_keys=True)
                    or a["schema"] != 2 or a["recovery"] != threshold):
                raise ValueError("P5 cross-language mismatch")
            if threshold == 20 and frame != read(blood, "p3", history):
                raise ValueError("legacy default changed")
            if (threshold, history) in probes:
                assert frame["report"]["decision"] == probes[threshold, history]
            assert frame["guest"] is None
            good += 1
    row = b"1 1 limit 0 30"
    header = b"policy 2 35\n"
    bad = {header + data for data in invalid}
    bad.update(header + data.rstrip(b"\n") + b"\n0 0 halt" for data in inputs)
    bad.update(b"policy 2 " + n + b"\n" + row for n in
               (b"0", b"10", b"101", b"-1", b"+11", b"011", b"1.0", b"11 ", b"18446744073709551616"))
    bad.update((row, header, header + header + row, b"policy 1 20\n" + row,
                header + row + b"\npolicy 2 50", header + b"x" * (1 << 20)))
    for data in bad:
        try:
            recover(data, version=2)
        except ValueError:
            pass
        else:
            raise ValueError("invalid P5 accepted by recovery")
        for binary in (blood, rust):
            read(binary, "p5", data, False)
    for binary in (blood, rust):
        read(binary, "replay", header + row, False)
    assert incompatible == 34, "review the cross-policy receipt cases"
    print(f"P5 policy OK: {good} comparisons, {incompatible} incompatible prefixes, "
          f"{len(bad)} rejections, {len(probes)} boundaries")


if __name__ == "__main__":
    if not __debug__:
        sys.exit("assertions required")
    verify(*(Path(arg).resolve(strict=True) for arg in sys.argv[1:]))
