#!/usr/bin/env bash
# Tuesday 13:00, run by memphis-tuesday-code.service. Use --dry-run to read only.
set -euo pipefail
# These host-only jobs can copy files or contact external services. They
# must stay outside synthetic enrollment and code-only maintenance.
for root in "$HOME/.memphis" "${MEMPHIS_DATA_DIR:-$HOME/.memphis}"; do
  marker="$root/state/writer-admission.json"
  if [[ -e "$marker" || -L "$marker" || -v MEMPHIS_WRITER_ADMISSION_REQUIRED ||
        -v MEMPHIS_CODE_CUTOVER_MODE || -v MEMPHIS_WRITER_ADMISSION_FD ]]; then
    echo "Host job refused during writer admission or conversation cutover" >&2
    exit 75
  fi
done
unset root marker

umask 077
export PATH="$HOME/.local/share/npm-global/bin:$HOME/.cargo/bin:$HOME/.local/bin:$PATH:/usr/local/bin:/usr/bin:/bin"
export GIT_TERMINAL_PROMPT=0 GH_PROMPT_DISABLED=1
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL

fail() { printf 'Priorytety — %s\n' "$*" >&2; exit 1; }
case "$#" in
  0) preview=false ;;
  1) [[ $1 == --dry-run ]] || fail 'użycie: tuesday-code.sh [--dry-run]'; preview=true ;;
  *) fail 'użycie: tuesday-code.sh [--dry-run]' ;;
esac

repo="$HOME/memphis"
project=Memphis-Chains/memphis
branch=chore/priorities-weekly
file=docs/roadmap/current-priorities.md
scratch=$(mktemp -d)
export TMPDIR="$scratch"
# Only this run owns the scratch clone. Never clean up by a shared /tmp glob.
trap 'rm -r -- "$scratch" </dev/null' EXIT
report="$scratch/report.md"

# The operator's checkout can be a partial clone. Referencing its object
# store would make merge-tree depend on blobs it has never downloaded.
origin=$(git -C "$repo" remote get-url origin)
git clone -q --no-checkout --no-tags --branch main -- "$origin" "$scratch/tree"
cd "$scratch/tree"
if git -C "$repo" remote | grep -Fxq fork; then
  fork=$(git -C "$repo" remote get-url fork)
  git fetch -q --no-tags --no-recurse-submodules "$fork" 'refs/heads/*:refs/remotes/fork/*'
fi
base=$(git rev-parse --verify refs/remotes/origin/main)
python3 "$repo/scripts/tuesday_priorities.py" | \
  (cd "$repo" && node_modules/.bin/prettier --stdin-filepath "$file") > "$report"
[[ -s $report ]] || fail 'pusty raport'

# A previous report may still have an open PR. Only continue its history
# when based on this main and every prior change belongs to this one file.
parent=$base
# A squash leaves a non-ancestor. Keep that ref untouched and use a
# deterministic replacement only after verifying the PR and both trees.
if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  tip=$(git rev-parse "refs/remotes/origin/$branch")
  if ! git merge-base --is-ancestor "$tip" "$base" && ! git merge-base --is-ancestor "$base" "$tip"; then
    merged=$(python3 "$repo/scripts/tuesday_priorities.py" --merged-report "$tip")
    if [[ -n $merged ]] && git merge-base --is-ancestor "$merged" "$base" && git diff --quiet "$tip" "$merged"; then
      branch="chore/priorities-weekly-${base:0:12}"
    fi
  fi
fi
if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  tip=$(git rev-parse "refs/remotes/origin/$branch")
  if git merge-base --is-ancestor "$tip" "$base"; then
    parent=$base
  elif git merge-base --is-ancestor "$base" "$tip" &&
       unrelated=$(git rev-list -1 "$base..$tip" -- . ":(exclude)$file") &&
       [[ -z $unrelated ]] && git diff --quiet "$base" "$tip" -- . ":(exclude)$file"; then
    parent=$tip
  else
    printf 'Priorytety — gałąź %s wymaga przeglądu (%s, main %s). Publikacja wstrzymana.\n' \
      "$branch" "${tip:0:8}" "${base:0:8}" >&2
    "$preview" || exit 1
  fi
fi
if "$preview"; then
  cat "$report"
  exit 0
fi

# Check authenticated access separately from the public, read-only snapshot.
existing=$(gh -R "$project" pr list --state open --base main --head "$branch" \
  --json number,isCrossRepository --jq '[.[] | select(.isCrossRepository == false)][0].number // 0') \
  || fail 'nie można sprawdzić PR w GitHub CLI'
[[ $existing =~ ^[0-9]+$ ]] || fail 'nieprawidłowa odpowiedź GitHub CLI'

git checkout -q --detach "$parent"
[[ -f $file && ! -L $file ]] || fail "brak zwykłego pliku $file"
cp -- "$report" "$file"
git add -- "$file"
day=$(date -I)
if ! git diff --cached --quiet; then
  [[ $(git diff --cached --name-only) == "$file" ]] || fail 'zmiany poza plikiem priorytetów'
  git diff --cached --check
  # The host installs the tracked pre-commit hook locally. A clone does not
  # inherit core.hooksPath, the npm dependencies or the local Git identity.
  if [[ -x .githooks/pre-commit ]]; then
    git config core.hooksPath .githooks
    ln -s "$repo/node_modules" node_modules
  fi
  name=$(git -C "$repo" config user.name)
  email=$(git -C "$repo" config user.email)
  git config user.name "$name"
  git config user.email "$email"
  # Use the runtime entry point for the decision, outside the scratch clone.
  decision=$(cd "$repo" && node --input-type=module - "$day" "$base" "$branch" <<'JS'
import './dist/infra/config/env.js';
import { runMemphisDecide } from './dist/mcp/tools/decide.js';
const result = await runMemphisDecide({
  title: 'Weekly priorities ' + process.argv[2],
  choice: 'Propose docs/roadmap/current-priorities.md alone through ' + process.argv[4] + '.',
  context: 'Commit culture checked on isolated origin/main ' + process.argv[3],
});
if (!result.success || !result.index) process.exit(1);
console.log(result.index);
JS
  )
  [[ $decision =~ ^[1-9][0-9]*$ ]] || fail 'brak numeru decyzji'
  body="Commit culture recorded in decisions/$decision."
  references=$(grep -oE 'docs/postmortems/[0-9]{4}-[0-9]{2}-[0-9]{2}-[A-Za-z0-9.-]+\.md' "$report" | sort -u || true)
  if [[ -n $references ]]; then
    body+=$'\n\n'"$references"
  fi
  git commit -q -m "chore(priorities): refresh weekly priorities for $day" -m "$body" \
    -m "Co-authored-by: $name <$email>" -- "$file"
  [[ $(git diff --name-only "$base" HEAD) == "$file" ]] || fail 'nieprawidłowy zakres PR'
  # Keep the literal refspec visible to the branch-boundary audit. No force.
  if [[ $branch == chore/priorities-weekly ]]; then
    git push -q origin HEAD:refs/heads/chore/priorities-weekly
  else
    git push -q origin HEAD:refs/heads/chore/priorities-weekly-"${base:0:12}"
  fi || fail 'Git odrzucił raport, nie tworzę PR'
fi

# Retry the PR step even if a previous run pushed this same report and
# failed before opening its PR. No changes relative to main need no PR.
if ! git diff --quiet "$base" HEAD -- "$file" && [[ $existing == 0 ]]; then
  gh -R "$project" pr create --head "$branch" --base main \
    --title "chore(priorities): refresh weekly priorities for $day" \
    --body "Tygodniowy przegląd zgłoszeń, PR, gałęzi i CI w $file." \
    || fail 'nie udało się utworzyć PR'
fi

# Deliver the exact report used for the PR, respecting UTF-8 boundaries.
cd "$repo"
logs="$HOME/.memphis/logs"
mkdir -p "$logs"
message=$(python3 - "$report" <<'PY'
from pathlib import Path
import sys
text = Path(sys.argv[1]).read_text()
if len(text.encode()) > 3900:
    # Keep the CI results visible even when the branch table is several pages.
    before, _, after = text.partition("## D. ")
    text = before + "## E. CI" + after.partition("## E. CI")[2]
    text = text.encode()[:3400].decode(errors="ignore") + "\n\nPełny raport w docs/roadmap/current-priorities.md"
print(text)
PY
)
timeout 60 memphis telegram send --value "$message" >/dev/null || fail 'nie dostarczono raportu'
snapshot=$(mktemp "$logs/.tuesday-code.XXXXXXXX")
cp -- "$report" "$snapshot"
mv -f -- "$snapshot" "$logs/last-tuesday-code.md"
printf '%s ok main=%s bytes=%s\n' "$(date -Is)" "$base" "$(wc -c < "$report")" >> "$logs/cron-tuesday-code.log"
