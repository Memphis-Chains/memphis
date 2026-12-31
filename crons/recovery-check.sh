#!/usr/bin/env bash
# schedule: 37 3,9,15,21 * * *
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
runner=dist/infra/runtime/skill-monitor.js
exec 9<"$runner"
flock -sn 9 || exit 1
exec node "$runner" recovery
