"""One-shot Linux supervisor for P2 and P4. The P2 fixtures are synthetic."""
import json
import os
from pathlib import Path
import select
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time

from recover_snapshot import project


def wire(value):
    return json.dumps(value, separators=(",", ":")).encode()


def request(case):
    return dict(schema=1, op="limit", case_id=case)


def exchange(path, payload):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(5)
        client.connect(path)
        # EOF delimits one document, even across a fragmented UTF-8 sequence.
        for part in (payload[:1], payload[1:]):
            client.sendall(part)
        client.shutdown(socket.SHUT_WR)
        with client.makefile("rb") as stream:
            return stream.read(4097)


def run(binary, rows, case="A", *, grant=None, policy=None, packet=None,
        control=None, child=False, expected_reads=0, override=None, wrong_store=False,
        search_rights=None, lookup=None):
    with tempfile.TemporaryDirectory(dir="/tmp") as root, socket.socket(socket.AF_UNIX) as store:
        public, backend = root + "/client", root + "/store"
        store.bind(backend)
        store.listen()
        store.settimeout(5)
        binding = dict(uid=os.geteuid(), pid=os.getpid(), profile="home", device="pc",
                       epoch=8, expires=int(time.time()) + 600, case_id=case, owner=True,
                       read_limit=True, export_limit=False)
        active = dict(profile="home", device="pc", epoch=8, revoked=False, audience="local")
        binding.update(grant or {})
        active.update(policy or {})
        context = dict(grant=binding, policy=active, store_path=backend,
                       store_uid=os.geteuid(), store_pid=os.getpid() + int(wrong_store))
        mode = "p2"
        if search_rights is not None:
            mode = "p4"
            context = dict(binding=context, rights=search_rights)
        payload = wire(request(case)) if packet is None else packet
        with subprocess.Popen([binary, mode, public], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, cwd=root, env={}) as host:
            try:
                host.stdin.write(wire(context) if control is None else control)
                host.stdin.close()
                deadline = time.monotonic() + 5
                while not Path(public).exists():
                    assert host.poll() is None, ("host failed", host.returncode)
                    assert time.monotonic() < deadline, "no listener"
                    time.sleep(0.002)
                assert stat.S_IMODE(os.stat(public).st_mode) == 0o600
                if child:
                    answer = subprocess.check_output(
                        [sys.executable, "-B", __file__, "--client", public], input=payload, timeout=6)
                elif expected_reads or wrong_store:
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(5)
                        client.connect(public)
                        client.sendall(payload)
                        client.shutdown(socket.SHUT_WR)
                        ready = select.select([client, store], [], [], 5)[0]
                        assert store in ready, "missing expected store connection"
                        with store.accept()[0] as conn:
                            conn.settimeout(5)
                            peer = conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
                            if struct.unpack("iII", peer)[:2] != (host.pid, os.geteuid()):
                                raise PermissionError("unexpected reader")
                            with conn.makefile("rb") as stream:
                                query = stream.readline(4097)
                            if wrong_store:
                                assert query == b"", "lookup disclosed before verifying backend"
                            elif mode == "p4":
                                conn.sendall(wire(lookup(json.loads(query))))
                                conn.shutdown(socket.SHUT_WR)
                            else:
                                key = dict(profile=active["profile"], case_id=case)
                                assert json.loads(query) == key
                                result = rows.get((active["profile"], case))
                                row = dict(**key, **result) if result else None
                                conn.sendall(wire(row) if override is None else override)
                                conn.shutdown(socket.SHUT_WR)
                        with client.makefile("rb") as stream:
                            answer = stream.read(4097)
                else:
                    answer = exchange(public, payload)
                assert host.wait(timeout=5) == 0
                assert not select.select([store], [], [], 0)[0], "unexpected store connection"
                assert not host.stdout.read() and not host.stderr.read(), "unexpected trace"
                assert set(os.listdir(root)) == {"client", "store"}, "unexpected file"
                if mode == "p4":
                    if not expected_reads:
                        assert answer == b"null\n", "non-uniform denial"
                    return answer
                if not expected_reads or override is not None or (active["profile"], case) not in rows:
                    assert answer == b"null\n", "non-uniform denial"
                else:
                    assert json.loads(answer) == rows[active["profile"], case]
                return answer
            finally:
                if host.poll() is None:
                    host.kill()


def verify(binary):
    raw = Path(__file__).with_name("example.p1").read_bytes()
    rows = {("home", c): project(raw, c)["current"]["limit"] for c in "AB"}
    rows["work", "A"] = dict(value=77, source=1, supersedes=0)
    count = 0

    def deny(*args, **kwargs):
        nonlocal count
        run(binary, rows, *args, **kwargs)
        count += 1

    for case in "ABC":
        for args in (dict(grant=dict(owner=False)), dict(policy=dict(profile="work")),
                     dict(policy=dict(revoked=True)), dict(policy=dict(audience="model")),
                     dict(policy=dict(epoch=9)), dict(grant=dict(read_limit=False)),
                     dict(grant=dict(case_id="other"))):
            deny(case, **args)
    deny(child=True)  # real SO_PEERCRED, same uid as the granted process
    for changes in (dict(uid=os.geteuid() + 1), dict(pid=0), dict(expires=int(time.time())),
                    dict(device="tablet"), dict(epoch=0), dict(owner=False, export_limit=True)):
        deny(grant=changes)
    deny(policy=dict(audience="unknown"), grant=dict(export_limit=True))
    deny(policy=dict(audience="model"), grant=dict(read_limit=False, export_limit=True))
    deny(policy=dict(epoch=0), grant=dict(epoch=0))
    for case in ("", "A/1", "x" * 65, "ż"):
        deny(case)
    q = request("A")
    for extra in (dict(owner=True), dict(profile="home"), dict(audience="local"),
                  dict(export_limit=True), dict(op="project"), dict(schema=2)):
        deny(packet=wire(q | extra))
    for malformed in (b"", b"\xff", b"[]", b'{"case_id":"A",' + wire(q)[1:],
                      wire(q) + wire(q), wire(q).ljust(4097)):
        deny(packet=malformed)
    for malformed in (b"", b"{}", b"\xff", b" " * 4097):
        deny(control=malformed)

    first = run(binary, rows, expected_reads=1)
    run(binary, rows, "B", expected_reads=1)
    run(binary, rows, "C", expected_reads=1)  # authorized absence, same bytes as denial
    run(binary, rows, grant=dict(profile="work"), policy=dict(profile="work"), expected_reads=1)
    run(binary, rows, grant=dict(export_limit=True), policy=dict(audience="model"), expected_reads=1)
    run(binary, rows, wrong_store=True)
    row = dict(profile="home", case_id="A", **rows["home", "A"])
    invalid = [wire(row | x) for x in (dict(case_id="B"), dict(profile="work"),
               dict(source=0), dict(supersedes=2), dict(private="canary"))]
    for data in invalid + [b"\xff", wire(row).ljust(4097)]:
        run(binary, rows, expected_reads=1, override=data)
    time.sleep(1.05)
    assert first == run(binary, rows, expected_reads=1), "changed after advancing host clock"
    print(f"P2 OK: {count} denials, 0 store connections, uniform null, no traces; "
          "owner, model, missing, backend identity, invalid rows and replay OK")


if __name__ == "__main__":
    if not __debug__:
        sys.exit("assertions required")
    if sys.argv[1] == "--client":
        sys.stdout.buffer.write(exchange(sys.argv[2], sys.stdin.buffer.read()))
    else:
        verify(Path(sys.argv[1]).resolve(strict=True))
