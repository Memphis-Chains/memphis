"""P5 compiler budget. Linux, pinned Blood 0.0.30, no model or profile access."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import tempfile

from p5_shape import catalog, edit, generate, verify_binary

LIMITS = {"qemu": dict(check=30, build=90, test=90), "native": dict(check=5, build=30, test=30)}
PIN = "blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)"


def machine(mode):
    cpu = Path("/proc/cpuinfo").read_text().split("\n\n")[0]
    fields = {k.strip(): v.strip() for line in cpu.splitlines() if ":" in line
              for k, v in [line.split(":", 1)]}
    flags = set(fields["flags"].split())
    cores = set()
    for i in os.sched_getaffinity(0):
        topology = Path(f"/sys/devices/system/cpu/cpu{i}/topology")
        cores.add(tuple((topology / key).read_text().strip()
                        for key in ("physical_package_id", "core_id")))
    ram = int(Path("/proc/meminfo").read_text().splitlines()[0].split()[1])
    v3 = set("avx avx2 bmi1 bmi2 f16c fma abm movbe xsave".split()) <= flags
    if mode == "native" and not v3:
        raise ValueError("native mode requires x86-64-v3")
    return dict(cpu=fields["model name"], cores=len(cores), threads=len(os.sched_getaffinity(0)),
                memory_kib=ram, avx2="avx2" in flags, v3_flags=v3,
                native_candidate=mode == "native" and v3 and len(cores) >= 4 and ram >= 16 * 1024**2)


def environment(folder):
    # The release's immutable std-store is shared. Each pair gets a fresh
    # mutable store, project and HOME. No developer cache or verdict reuse.
    cc = shutil.which(os.environ.get("BLOOD_CC", "clang"))
    if not cc:
        raise RuntimeError("set BLOOD_CC to the Clang executable")
    return dict(PATH=os.environ["PATH"], HOME=str(folder / "home"), LC_ALL="C",
                BLOOD_TOOLCHAIN="local", BLOOD_NO_VERDICT_CACHE="1", BLOOD_CPU="generic",
                BLOOD_CC=cc, BLOOD_CACHE_DIR=str(folder / "cache"),
                XDG_CACHE_HOME=str(folder / "xdg"))


def measured(source, env, action):
    metric = source.parent / "time.txt"
    cmd = ["/usr/bin/time", "-f", "%e %U %S %M", "-o", metric, "blood", action]
    if action == "build":
        # Never mistake an old executable for the result of a failed rebuild.
        (source / "memphis").unlink(missing_ok=True)
    result = subprocess.run(cmd, cwd=source, env=env, text=True, capture_output=True, timeout=600)
    log = result.stdout + result.stderr
    if result.returncode or (action == "test" and ("executed=" not in log or "executed=0 " in log
                                                  or "failed=0 " not in log or "skipped=0" not in log)):
        raise RuntimeError(f"{action} failed\n{log[-1500:]}")
    wall, user, kernel, rss = metric.read_text().split()
    record = dict(wall_s=float(wall), cpu_s=round(float(user) + float(kernel), 2), rss_kib=int(rss))
    if action == "build":
        record["artifact"] = hashlib.sha256((source / "memphis").read_bytes()).hexdigest()
    if action == "test":
        record["test"] = log.strip().splitlines()[-1]
    return record


def summarize(rows, mode):
    summary = {}
    for stage in ("clean", "incremental"):
        for action, budget in LIMITS[mode].items():
            times = [r["wall_s"] for r in rows if r["stage"] == stage and r["action"] == action]
            med, peak = statistics.median(times), max(times)
            summary[f"{stage}_{action}"] = dict(n=len(times), median_s=med, max_s=peak,
                budget_s=budget, within_time=len(times) == 5 and med <= budget and peak <= 2 * budget)
    return summary


def run(mode, target):
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("Linux x86_64 required")
    info = machine(mode)
    rows = list(catalog())
    with tempfile.TemporaryDirectory(prefix="memphis-p5-") as work:
        root = Path(work)
        env = environment(root)
        (root / "home").mkdir()
        version = subprocess.check_output(["blood", "--version"], env=env, text=True).strip()
        if version != PIN:
            raise RuntimeError(f"expected {PIN}, got {version}")
        clang = subprocess.check_output([env["BLOOD_CC"], "--version"], env=env,
                                        text=True).splitlines()[0]
        report = dict(schema=1, mode=mode, machine=info, blood=version, cc=clang,
                      inputs="synthetic catalog + P1-P5", emitted="generic x86-64",
                      shapes={}, rows=[])
        print(version, clang, info, flush=True)
        for pair in range(1, 6):
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                folder = Path(tmp)
                env = environment(folder)
                (folder / "home").mkdir()
                source = folder / "engine"
                for stage in ("clean", "incremental"):
                    shape = generate(source, rows) if stage == "clean" else edit(source)
                    if report["shapes"].setdefault(stage, shape) != shape:
                        raise ValueError("sources changed during benchmark")
                    for action in LIMITS[mode]:
                        row = dict(pair=pair, stage=stage, action=action,
                                   utc=datetime.now(timezone.utc).isoformat(timespec="seconds"))
                        row.update(measured(source, env, action))
                        if action == "build":
                            row["review_delta"] = verify_binary(source, rows, stage == "incremental")
                            row["checked"] = len(rows)
                        report["rows"].append(row)
                        target.write_text(json.dumps(report, indent=2) + "\n")
                        print(pair, stage, action, row["wall_s"], row["cpu_s"], row["rss_kib"], flush=True)
                if not any((folder / "cache").iterdir()):
                    raise RuntimeError("expected a populated compiler store")
        result = summarize(report["rows"], mode)
        report["summary"] = result
        target.write_text(json.dumps(report, indent=2) + "\n")
        print("P5 measured, timing within limits:", all(s["within_time"] for s in result.values()))
        print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=LIMITS, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.touch(exist_ok=False)
    run(args.mode, args.out)
