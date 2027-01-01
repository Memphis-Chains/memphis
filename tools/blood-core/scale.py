"""B0 compiler load probe. Generate exclusively into a new temporary directory."""
from pathlib import Path
from tempfile import mkdtemp

source = Path(__file__).resolve().parents[2] / "engine" / "blood"
target = Path(mkdtemp(prefix="memphis-b0-"))
(target / "package.blood").write_text('Package { name: "memphis", entry: "memphis.main" }\n')
controller = (source / "core" / "state.blood").read_text()
calls = []
for i in range(40):
    name = f"probe_{i}"
    # Distinct namespaces keep every controller reachable. This is a
    # compiler stress test, not 40 implementations or a realistic workload.
    variant = controller.replace("namespace memphis.core", f"namespace memphis.{name}", 1)
    variant += f"""
pub fn exercise(now: u64) -> bool {{
    let s = initial()
    let event = Event {{
        seq: 1, now: now, signal: .Sample {{ measured: now, quality: "fault", reserve: {i} }},
    }}
    let result = step(mut s, event) ?? "invalid"
    result == "shed_for_fault" && s.pending == 1
}}
"""
    (target / f"{name}.blood").write_text(variant)
    calls.append(f"    if !memphis.{name}.exercise(now) {{ return 1 }}")
main = """namespace memphis

pub fn exercise_all(now: u64) -> u8 {
""" + "\n".join(calls) + """
    0
}

pub fn main() -> u8 {
    exercise_all(10)
}

test "all controllers accept a fresh sample" {
    assert exercise_all(20) == 0
}
"""
(target / "main.blood").write_text(main)
print(target)
