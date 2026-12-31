#!/usr/bin/env bash
# schedule: 41 5 * * *
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
runner=dist/infra/runtime/skill-monitor.js
exec 9<"$runner"
flock -xn 9 || exit 1
exec node "$runner" sync
