"""Common synthetic v1 histories for Blood, Rust and independent Python recovery."""
from pathlib import Path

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

invalid = [
    b"", b"1 0 halt", b"1 1 halt\r\r\n", b"1 1 limit 0 05", b"2 1 resume", b"1 1 applied 1", b"1 1 limit 1 5",
    b"1 1 halt\n2 1 limit 0 5", example + b"11 202 applied 8",
    example + b"11 201 limit 1 60", b"1 2 halt\n2 1 resume", b"1 1 sample 0 ok 0",
    b"1 1 sample 1 ok 101", b"1 8 sample 3 fault 0\n\n", b"1 1 halt\xff",
    b"1 1 limit 0 18446744073709551616", b"x" * (2**20 + 1),
]

long_history = example + b"".join(
    f"{seq} {seq + 200} sample {seq + 200} ok 59\n".encode()
    for seq in range(11, 10_001)
)
