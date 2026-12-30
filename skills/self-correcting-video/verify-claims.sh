#!/usr/bin/env bash
# verify-claims.sh <film-dir>
# Re-measures every claim in <film-dir>/claims.json and compares with what the film shows.
# kinds: live | static | recorded  -> exact match required
#        snapshot                 -> numeric; film froze an "as of" value: growth <=5% passes,
#                                    growth >5% = AGED (exit 1, re-render), decrease = REGRESSION (exit 1)
# exit 0 all pass | exit 1 drift/aged | exit 2 unanchored claim (measurement failed/empty)
set -uo pipefail
DIR="${1:-$PWD}"
CLAIMS="$DIR/claims.json"
if [ ! -f "$CLAIMS" ]; then
  echo "verify-claims: no claims.json in $DIR" >&2
  exit 2
fi
python3 - "$CLAIMS" <<'PY'
import json, re, subprocess, sys

path = sys.argv[1]
data = json.load(open(path))
claims = data.get("claims") or []
if not claims:
    print("UNANCHORED  ledger has no claims")
    sys.exit(2)

def first_num(s):
    m = re.search(r"-?\d[\d ]*", s)
    return int(m.group(0).replace(" ", "")) if m else None

bad = unanchored = 0
for cl in claims:
    cid = cl.get("id", "?")
    cmd = (cl.get("cmd") or "").strip()
    exp = str(cl.get("expect", "")).strip()
    kind = cl.get("kind", "live")
    if not cmd or not exp:
        print(f"UNANCHORED  {cid}: missing cmd or expect")
        unanchored += 1
        continue
    try:
        r = subprocess.run(["bash", "-lc", cmd], capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        print(f"UNANCHORED  {cid}: cmd timed out")
        unanchored += 1
        continue
    lines = [l.strip() for l in (r.stdout or "").splitlines() if l.strip()]
    got = lines[0] if lines else ""
    if r.returncode != 0 or not got:
        print(f"UNANCHORED  {cid}: rc={r.returncode} got={got!r} stderr={(r.stderr or '').strip()[:140]}")
        unanchored += 1
        continue
    if got == exp:
        print(f"PASS        {cid}: {got}")
        continue
    if kind == "snapshot":
        a, b = first_num(exp), first_num(got)
        if a is not None and b is not None:
            if b < a:
                print(f"REGRESSION  {cid}: film={a} now={b} (state shrank — film is wrong)")
                bad += 1
            elif (b - a) > max(1, int(a * 0.05)):
                print(f"AGED        {cid}: film={a} now={b} (+{100*(b-a)/max(a,1):.1f}% > 5% — re-render)")
                bad += 1
            else:
                print(f"SNAPSHOT OK {cid}: film={a} now={b} (as-of snapshot, growth within 5%)")
            continue
    print(f"DRIFT       {cid}: film={exp!r} now={got!r} kind={kind}")
    bad += 1

n = len(claims)
print(f"\n{n} claims: {n - bad - unanchored} ok, {bad} drift/aged, {unanchored} unanchored  (ledger: {path})")
sys.exit(2 if unanchored else (1 if bad else 0))
PY
