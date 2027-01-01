"""Build the isolated Rust control and run P3 on synthetic data only."""
import argparse
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

from compare import PROBES, frame, verify
from p5 import verify as verify_policy

HERE = Path(__file__).resolve().parent
RUST = HERE / "rust-control"
BLOOD = HERE.parents[1] / "engine/blood"

# Each pair changes the same single decision boundary. Expected first mismatch
# is a one-based index in the shared, independently labelled probe sequence.
SEEDS = [
    ("low", 2, ("reserve <= 10", "reserve <= 9"),
     ("const LOW: u64 = 10;", "const LOW: u64 = 9;")),
    ("age", 4, ("s.now - measured > 3600", "s.now - measured > 3599"),
     ("saturating_sub(WINDOW)", "saturating_sub(WINDOW - 1)")),
    ("recovery", 6, ("decide_at(s, e, 20)", "decide_at(s, e, 21)"),
     ("const RECOVER: u64 = 20;", "const RECOVER: u64 = 21;")),
]


def replace_once(file, before, after):
    text = file.read_text()
    if text.count(before) != 1:
        raise ValueError(f"{file.name}: ambiguous mutation point")
    file.write_text(text.replace(before, after))


def cargo(action, root, target, *, offline):
    cmd = ["cargo", action, "--locked", "--workspace", "--target-dir", target]
    if offline:
        cmd.append("--offline")
    subprocess.run(cmd, check=True, cwd=root)
    return target / "debug/control-driver"


def effects(work, target):
    # Compile only, no execution of the inserted operations.
    for name, expr in (("clock", "std::time::SystemTime::now()"),
                       ("file", 'std::fs::metadata("fixture")')):
        src = work / name
        shutil.copytree(RUST, src, ignore=shutil.ignore_patterns("target"))
        signature = "pub fn decide(s: &State, event: Event) -> Result<Transition, Invalid> {"
        replace_once(src / "src/lib.rs", signature, signature + "\n    let _ = " + expr + ";")
        result = subprocess.run(
            ["cargo", "check", "--locked", "--offline", "--lib", "--target-dir", target],
            cwd=src, text=True, capture_output=True)
        if result.returncode == 0 or "E0433" not in result.stderr or expr not in result.stderr:
            raise RuntimeError(f"{name}: unexpected Rust compiler result\n{result.stderr}")
        print(f"Rust {name} rejected: E0433 in no_std library")


def review(binary, label, expected):
    # Time only automatic detection, including process startup and JSON parsing.
    # A compiler failure, timeout or crash cannot count as detecting the rule.
    times = []
    hits = []
    for _ in range(5):
        start = time.perf_counter_ns()
        hit = None
        for index, (data, reason) in enumerate(PROBES, 1):
            if frame(binary, data)["report"]["decision"] != reason:
                hit = index
                break
        times.append((time.perf_counter_ns() - start) / 1e6)
        hits.append(hit)
    missed = sum(hit != expected for hit in hits)
    print(f"{label}: first={hits}, unexpected={missed}/5, median_ms={statistics.median(times):.3f}")
    if missed:
        raise ValueError(f"{label}: expected first mismatch at {expected}")


def mutations(work, target, rust):
    effects(work, target)
    review(rust, "Rust clean", None)
    for name, expected, blood_change, rust_change in SEEDS:
        src = work / ("rust-" + name)
        shutil.copytree(RUST, src, ignore=shutil.ignore_patterns("target"))
        replace_once(src / "src/lib.rs", *rust_change)
        mutant = cargo("build", src, target, offline=True)
        review(mutant, "Rust " + name, expected)

    # Same dev build settings for the clean copy and all three mutants.
    for name, expected, change, _ in [("clean", None, None, None)] + SEEDS:
        src = work / ("blood-" + name)
        (src / "core").mkdir(parents=True)
        for pattern in ("*.blood", "core/*.blood"):
            for path in BLOOD.glob(pattern):
                shutil.copyfile(path, src / path.relative_to(BLOOD))
        if change:
            replace_once(src / "core/state.blood", *change)
        subprocess.run(["blood", "build", "--dev"], cwd=src, check=True)
        review(src / "memphis", "Blood " + name, expected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--mutations", action="store_true")
    parser.add_argument("--offline", action="store_true", help="use cached Cargo packages only")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="memphis-p3-") as tmp:
        work = Path(tmp)
        target = work / "target"
        cargo("test", RUST, target, offline=args.offline)
        rust = cargo("build", RUST, target, offline=True)
        subprocess.run([sys.executable, "-B", HERE / "verify.py", rust], check=True)
        verify(args.binary.resolve(strict=True), rust)
        verify_policy(args.binary.resolve(strict=True), rust)
        if args.mutations:
            mutations(work, target, rust)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("assertions required")
    main()
