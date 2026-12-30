#!/usr/bin/env bash
# schedule: 0 3 * * *
set -uo pipefail

LOG=/tmp/dashboard-reseed.log

# Error detection used to grep the WHOLE append-only log, so one historical
# error line would notify on every later run — and the notifier it called,
# scripts/telegram-notify.sh, does not exist, so the "notification" was a
# missing-file error swallowed by `exit 0`. Under `set -e` the common case
# (a failed python step) aborted the script before the check was reached, so
# the notify path never ran for an actual failure. Now: each step's exit
# code is the signal, only THIS run's output is scanned, and the message
# goes through `memphis telegram send`, which exits non-zero when the send
# did not happen.
START_OFFSET=$( (wc -c < "$LOG" 2>/dev/null) || echo 0 )
FAILED=0

run_step() {
  "$@" >> "$LOG" 2>&1
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    FAILED=1
    echo "STEP FAILED rc=$rc: $*" >> "$LOG"
  fi
}

run_step python3 /home/memphis/memphis/scripts/seed-dashboard-db.py

# Rebuild the dashboard page from measured data.
#
# Measured 2026-10-29: the served page was a hand-written snapshot of the
# 2026-09-07 session. Its numbers ("17 zapisanych decyzji") were typed
# into the markup, so reseeding the database changed nothing the reader
# could see — the page stayed frozen while the chain grew by 453
# decisions. Generating the page here is what makes the reseed visible.
run_step python3 /home/memphis/memphis/scripts/dashboard_report.py
# The client view is a separate file: it carries the shop's measured
# state and the project's own decisions, and none of the runtime
# counters. The operator shares that one; the internal one stays local.
run_step python3 /home/memphis/memphis/scripts/dashboard_report.py \
  --audience client \
  /home/memphis/public/sites-discovery/dashboard/client.html

# Publish the client view to the web server.
#
# The client reads the page on the web, not on this machine, so a
# local rebuild that nobody publishes is the same frozen page as
# before — with one extra step to forget. The publish backs up, copies,
# verifies the generation stamp the server serves, and restores the
# backup if anything fails.
if [[ -f /home/memphis/.ssh/lhpl-active/config ]]; then
  if ! SITES_SSH_HOST=lhpl \
      SITES_SSH_CONFIG=/home/memphis/.ssh/lhpl-active/config \
      bash /home/memphis/memphis/scripts/publish-client-dashboard.sh >> "$LOG" 2>&1; then
    FAILED=1
    echo "client dashboard publish failed — page on the server left untouched" >> "$LOG"
  fi
else
  echo "client dashboard publish skipped: no ssh config for the web server" >> "$LOG"
fi

NEW_OUTPUT=$(tail -c +$((START_OFFSET + 1)) "$LOG" 2>/dev/null || true)
if [ "$FAILED" -ne 0 ] || printf '%s' "$NEW_OUTPUT" | grep -qiE 'traceback|\berror\b'; then
  ALERT="⚠️ dashboard reseed failed — $(tail -c 600 "$LOG")"
  timeout 60 memphis telegram send --value "$ALERT" >> "$LOG" 2>&1 \
    || echo "notify failed" >> "$LOG"
  exit 1
fi
exit 0
