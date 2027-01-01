"""Check the resolved Blood 0.0.28/30 call graph. Run from any directory."""
import argparse
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2] / "engine" / "blood"
CORE = "blood$memphis.core_memphis.core."
ENTRIES = {"step", "decide", "apply", "compare", "replay", "recall", "project", "snapshot",
           "pulse", "authorize", "limit_reply", "authorize_search", "search_reply",
           "decide_at", "replay_policy", "journal_draft", "journal_next", "journal_complete",
           "recovery_offset", "series_draft", "series_next", "series_limit", "series_check",
           "series_offset"}

# Reviewed standard-library entry points reachable directly from memphis.core.
# Follow their implementations too, up to the trusted compiler runtime below.
LIBRARY = set("""
Eq_for_bool Eq_for_u64
Json_for_Option Json_for_Vec Json_for_bool Json_for_i32 Json_for_i64 Json_for_str
Json_for_u32 Json_for_u64 Show_for_str Show_for_u64 Map.insert Map.lookup Map.new
Result.ok Vec.new json.decode json.get_str json.put json.skip_ws json_derive_bad
json_derive_bad_duplicate json_derive_bad_in_slot json_derive_bad_missing
json_derive_bad_unknown json_derive_next_field json_derive_open_object
num.parse_u64 text.ends_with text.is_ascii_alnum text.lines text.split text.trim
""".split())

# Allocation, traps, compiler glue and primitive operations. Never grant a
# wildcard for std.rt: std.perf.now_ns lowers to std.rt.monotonic_ns.
LEAVES = set("""
__blood_blame __blood_buf_push_slot __blood_buf_reserve __blood_drop_t __blood_drop_t_Str
__blood_rehome_t __blood_retain_t_Str __blood_sso_pack __blood_str_push_bytes
__blood_str_push_lit_stack __blood_trap_arena_out_of_memory __blood_trap_assertion_failed
__blood_trap_bounds __blood_trap_bounds_check __blood_trap_division_by_zero
__blood_trap_ensures_violation __blood_trap_integer_overflow __blood_trap_requires_violation
__blood_trap_shift_out_of_bounds __blood_trap_utf8_boundary blood$std.rt.buf_alloc_exact_buf
blood$std.rt.buf_alloc_zeroed_buf blood$std.rt.buf_free_sized blood$std.rt.buf_grow_val
blood$std.rt.buf_regrow_u8_val blood$std.rt.str_push_bytes blood$std.rt.str_push_slow_place
blood$std.rt.str_slice_v2 memcmp llvm.assume llvm.ctlz.i64 llvm.ctpop.i32 llvm.ctpop.i64
llvm.cttz.i32 llvm.cttz.i64 llvm.fshr.i64 llvm.lifetime.end.p0 llvm.lifetime.start.p0
llvm.memcpy.p0.p0.i64 llvm.memmove.p0.p0.i64 llvm.memset.p0.i64 llvm.uadd.with.overflow.i64
llvm.uadd.with.overflow.i8 llvm.umul.with.overflow.i64 llvm.usub.sat.v32i8
llvm.usub.with.overflow.i64 llvm.vector.reduce.add.v16i16
""".split())


class Forbidden(Exception):
    pass


def name(symbol):
    # Compare resolved, specialized symbols exactly during traversal. Only
    # strip instantiation hashes for policy matching and diagnostics.
    return re.sub(r"_[0-9a-f]{12,}$", "", re.sub(r"\$[0-9a-f]{32}$", "", symbol))


def graph(folder):
    calls = {}
    instruction = re.compile(r"^\s*(?:%[\w.]+ = )?(?:\w+tail |tail )?(?:call|invoke|callbr)\s")
    symbol = re.compile(r"@([\w.$-]+)\(")
    for shard in folder.glob("*.ll"):
        caller = None
        with shard.open() as stream:
            for line in stream:
                if line.startswith("define "):
                    caller = symbol.search(line)[1]
                    calls.setdefault(caller, set())
                elif line.startswith("}"):
                    caller = None
                elif caller and instruction.match(line):
                    # Only the standard library's empty register barrier is known.
                    if caller.startswith("blood$std.") and ' asm "", "=r,0"(' in line:
                        continue
                    target = symbol.search(line)
                    calls[caller].add(target[1] if target else "<indirect or assembly>")
    return calls


def check_graph(folder):
    calls = graph(folder)
    roots = {f for f in calls if f.startswith(CORE)}
    missing = ENTRIES - {name(f)[len(CORE):] for f in roots}
    if missing or not all(calls[f] for f in roots if name(f) == CORE + "step"):
        raise RuntimeError(f"incomplete compiler graph, missing {sorted(missing)}")
    queue = list(roots)
    seen = set()
    while queue:
        caller = queue.pop()
        if caller in seen:
            continue
        seen.add(caller)
        for target in calls[caller]:
            key = name(target)
            if key in LEAVES:
                continue
            if target in roots:
                continue  # all emitted core helpers are themselves roots
            if target in calls and key.startswith("blood$std."):
                lib = key.removeprefix("blood$std.")
                if caller in roots:
                    allowed = lib in LIBRARY
                else:
                    allowed = not lib.startswith(("rt.", "sys.", "os.", "perf.", "dbg"))
                if allowed:
                    queue.append(target)
                    continue
            raise Forbidden(f"{name(caller)} -> {key}")
    print(f"graph OK: {len(roots)} core functions, {len(seen)} bodies including std")


def check_package():
    manifest = (ROOT / "core/package.blood").read_text()
    if "".join(manifest.split()) != 'Package{name:"memphis.core",caps:[]}':
        raise Forbidden("core manifest changed, review capability and dependency policy")
    for path in (ROOT / "core").rglob("*.blood"):
        # Extra source guard for interfaces and unused declarations outside
        # the executable graph. Keep it independent of the IR call checks.
        code = re.sub(r"//[^\n]*", "", path.read_text())
        if path.name != "package.blood" and not code.startswith("namespace memphis.core\n"):
            raise Forbidden(f"unexpected namespace in {path.name}")
        if re.search(r"\b(needs|provide|extern|unsafe|service)\b", code):
            raise Forbidden(f"service or unsafe declaration in {path.name}")


def emit(src, dest):
    result = subprocess.run(["blood", "build", "--emit", "ir", "-o", dest], cwd=src,
                            text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(result.stdout)
    check_graph(dest)
    if "dbg_in_release" in result.stdout:
        raise Forbidden("compiler reported dbg_in_release")


def mutate(root, tag, body, expected, helper=""):
    src = root / tag
    (src / "core").mkdir(parents=True)
    for pattern in ("*.blood", "core/*.blood"):
        for path in ROOT.glob(pattern):
            (src / path.relative_to(ROOT)).write_bytes(path.read_bytes())
    state = src / "core/state.blood"
    lines = state.read_text().splitlines()
    start, = [i for i, line in enumerate(lines) if line.startswith("pub fn step(")]
    lines.insert(start + 1, "    " + body)
    state.write_text("\n".join(lines) + "\n" + helper)
    if helper:
        try:
            emit(src, root / (tag + "-ir"))
        except Forbidden as err:
            if expected not in str(err):
                raise
            print(f"{tag} rejected: {err}")
            return
    else:
        result = subprocess.run(["blood", "check"], cwd=src, text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if result.returncode == 1 and "service_wiring" in result.stdout and expected in result.stdout:
            print(f"{tag} rejected: service_wiring {expected}")
            return
        raise RuntimeError(f"{tag}: unexpected compiler result\n{result.stdout}")
    raise RuntimeError(f"{tag} escaped graph check")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mutations", action="store_true")
    args = parser.parse_args()
    check_package()
    with tempfile.TemporaryDirectory(prefix="blood-effects-") as work:
        root = Path(work)
        emit(ROOT, root / "ir")
        if args.mutations:
            mutate(root, "clock", "if std.sys.Clock.now() == 0 { fail Invalid {} }", "std.sys.Clock")
            mutate(root, "file", 'let _ = try { std.sys.Fs.stat("fixture")? } catch { _ => fail Invalid {} }',
                   "std.sys.Fs")
            probe = "if probe(s.seq) == 0 { fail Invalid {} }"
            mutate(root, "perf", probe, "monotonic_ns",
                   "priv fn probe(s: u64) -> u64 { std.perf.now_ns() + s }\n")
            mutate(root, "debug", probe, "dbg",
                   "priv fn probe(s: u64) -> u64 { std.dbg(s, std.dbg_site()) }\n")


if __name__ == "__main__":
    main()
