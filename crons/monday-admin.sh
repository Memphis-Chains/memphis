#!/usr/bin/env bash
# Monday 13:00 CEST — ADMIN / STRONY (operator session)
# Zbiera: health runtime, stan witryn, otwarte issue GH, plan naprawczy.
# Dostarcza: Telegram digest (operator trigger).
set -uo pipefail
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


# systemd user units NIE dziedzicza PATH z shella — musimy ustawic recznie.
export PATH="/home/memphis/.local/share/npm-global/bin:/home/memphis/.cargo/bin:/home/memphis/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
MEMPHIS="memphis"

REPO="$HOME/memphis"
LOG="$HOME/.memphis/logs/cron-monday-admin.log"
mkdir -p "$(dirname "$LOG")"
OUT=$(mktemp /tmp/monday-admin-XXXXXX.md)

run() { echo "$1" >> "$OUT"; echo >> "$OUT"; }

{
  echo "PONIEDZIAŁEK — ADMIN / STRONY"
  echo "$(date '+%Y-%m-%d %H:%M %Z')"
  echo
} > "$OUT"

run "── RUNTIME ──"
(cd "$REPO" && timeout 45 npm run -s cli -- health 2>&1 | head -20) >> "$OUT" 2>&1

run "── WITRYNY (public) ──"
for u in \
  "https://memphis-v5.pl/" \
  "https://memphis-v5.pl/start/" \
  "https://memphis-v5.pl/docs/" \
  "https://memphis-v5.pl/roadmap/" \
  "https://memphis-v5.pl/demo/" \
  "https://memphis-v5.pl/panel/admin/login" \
  "https://memphis-v5.pl/llms.txt" \
  "https://memphis-v5.pl/.well-known/security.txt" ; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 12 "$u" 2>/dev/null || echo "ERR")
  if [ "$code" = "200" ]; then printf 'OK   %s\n' "$u" >> "$OUT"
  else printf 'ALERT %s → %s\n' "$u" "$code" >> "$OUT"; fi
done

run "── BACKUP LEAK CHECK (docroot) ──"
leaks=0
for f in index.html.bak test.bak site.env x.sqlite; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "https://memphis-v5.pl/$f" 2>/dev/null || echo "ERR")
  case "$code" in
    403|404) printf 'OK   /%s → %s (niedostępny)\n' "$f" "$code" >> "$OUT" ;;
    *) printf 'ALERT leak? /%s → %s\n' "$f" "$code" >> "$OUT"; leaks=$((leaks+1)) ;;
  esac
done
if [ "$leaks" -eq 0 ]; then
  echo "brak wycieków (403/404 na próbach)" >> "$OUT"
else
  echo "UWAGA: $leaks plik(ów) odpowiedziało inaczej niż 403/404" >> "$OUT"
fi

run "── OPEN ISSUES (GitHub) ──"
(cd "$REPO" && timeout 45 gh issue list --repo Memphis-Chains/memphis --state open --limit 40 \
  --json number,title,labels --template '{{range .}}#{{.number}}  {{.title}}  [{{range .labels}}{{.name}} {{end}}]
{{end}}' 2>&1) >> "$OUT"

run "── REPO ──"
(cd "$REPO" && echo "gałąź: $(git branch --show-current)") >> "$OUT"
(cd "$REPO" && echo "ahead/behind: $(git rev-list --left-right --count origin/main...HEAD 2>/dev/null || echo '?')") >> "$OUT"
(cd "$REPO" && git status --porcelain 2>/dev/null | head -10) >> "$OUT"

run "── BACKUPY (lokalne) ──"
(cd "$REPO" && timeout 60 npm run -s cli -- backup list 2>&1 | tail -12) >> "$OUT"

# --- delivery: Telegram ---
BYTES=$(wc -c < "$OUT")
if [ "$BYTES" -gt 4000 ]; then
  # Cut on a UTF-8 boundary — `head -c` on the byte count splits a Polish
  # character in half and Telegram rejects the message. (This branch used to
  # end with a literal "[...tutaj skrócone...]" placeholder, sent verbatim.)
  MSG="$(python3 - "$OUT" <<'PY'
import sys
text = open(sys.argv[1], encoding='utf-8').read()
print(text.encode()[:3900].decode(errors='ignore') + "\n\n…pełny raport: ~/.memphis/logs/last-monday-admin.md")
PY
)"
else
  MSG="$(cat "$OUT")"
fi

timeout 60 "$MEMPHIS" telegram send --value "$MSG" >>"$LOG" 2>&1
rc=$?
echo "=== $(date -Is) rc=$rc bytes=$BYTES ===" >> "$LOG"
cp "$OUT" "$HOME/.memphis/logs/last-monday-admin.md"
rm -f "$OUT"
exit $rc
