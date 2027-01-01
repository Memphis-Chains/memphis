#!/usr/bin/env bash
# Run from the Memphis checkout, including when SKILL.md is read from the runtime.
set -euo pipefail

usage() {
  echo 'usage: build.sh (core|gtk|chains|film|osobie) [read|build|b0]' >&2
  exit 2
}
(( $# == 1 || $# == 2 )) || usage
target=$1
mode=${2:-read}
case "$target" in
  core)   dir=engine/blood; out=$dir/memphis ;;
  gtk)    dir=apps/memphis-blood; out=$dir/target/memphis-blood ;;
  chains) dir=tools/blood-chains; out=$dir/blood_chains ;;
  film)   dir=tools/blood-film; out=target/blood/blood_film ;;
  osobie) dir=tools/blood-film-osobie/blood; out=target/blood/o_sobie ;;
  *) usage ;;
esac
[[ $mode == read || $mode == build || ($mode == b0 && $target == core) ]] || usage
[[ -f $dir/package.blood && -f $dir/main.blood ]] || {
  echo "Missing $dir in this checkout. Run from the Memphis repository root." >&2
  exit 2
}
files=("$dir/package.blood" "$dir/main.blood")
if [[ $target == core ]]; then
  files+=("$dir/workspace.blood" "$dir/p2.blood" "$dir/s1.blood" "$dir/s2.blood" "$dir"/core/{package,state,history,snapshot,scope,projection,pulse,admission,search,journal,series}.blood)
fi
if [[ $target == gtk ]]; then files+=("$dir/build-linux.sh" "$dir/window.blood"); fi
for file in "${files[@]}"; do
  printf '\n--- %s ---\n' "$file"
  head -n 32 "$file"
done
git status -sb -- "$dir"
if [[ $mode == read ]]; then exit 0; fi

skills/halt-aware-destructive-ops/check.sh "$PWD/$dir" "$PWD/$out"
command -v blood
blood --version
if [[ $target == gtk ]]; then
  if [[ -z ${BLOOD_CC:-} && -x "$HOME/.local/llvm21/usr/bin/clang-21" ]]; then
    export BLOOD_CC="$HOME/.local/llvm21/usr/bin/clang-21"
  fi
  for stage in check lint test build; do "$dir/build-linux.sh" "$stage"; done
else
  dest="$PWD/$out"
  mkdir -p "$(dirname "$dest")"
  (
    cd "$dir"
    blood check
    blood lint
    if [[ $target == osobie ]]; then
      # This renderer currently has no tests. Blood 0.0.28 treats an empty
      # suite as a refusal. Never convert a failing test into a successful build.
      status=0
      result=$(blood test --json) || status=$?
      if (( status == 0 )); then
        printf '%s\n' "$result"
      elif (( status == 2 )) && python3 -c '
import json, sys
r = json.load(sys.stdin)
sys.exit(0 if r["listed"] == r["failed"] == r["executed"] == 0 and
         r["refusals"] == [{"name": "", "why": "no matching tests"}] else 1)
' <<< "$result"; then
        echo "osobie: no tests defined. Build only." >&2
      else
        printf '%s\n' "$result" >&2
        exit "$status"
      fi
    else
      blood test
    fi
    blood build -o "$dest"
  )
fi
test -x "$out"
printf 'Built %s\n' "$out"
if [[ $target == core ]]; then
  python3 -B tools/blood-core/verify.py "$out"
fi
if [[ $mode == b0 ]]; then
  python3 -B tools/blood-core/check_effects.py --mutations
  python3 -Bu tools/blood-core/p3.py "$out" --mutations
  python3 -B tools/blood-core/test_p5_cost.py
  python3 -Bu tools/blood-core/p4.py "$out" --reference
  python3 -Bu tools/blood-core/s1.py "$out" --reference --recovery
  python3 -Bu tools/blood-core/s2.py test --binary "$out" --reference
  node scripts/protect-test-env.mjs ./node_modules/.bin/tsx tools/blood-core/b0.mts
fi
