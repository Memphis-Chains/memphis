#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# The feature directory is embedded into the binary at build time.
(cd ../.. && node_modules/.bin/tsx scripts/sync-tool-manifest.mts --check)
# On minimal installations an unpacked, user-owned SDK can supply the
# development symlinks. Prefer distribution packages when available.
if ! pkg-config --exists gtk+-3.0 webkit2gtk-4.1; then
  sdk="${XDG_DATA_HOME:-$HOME/.local/share}/memphis-desktop/sdk/usr"
  lib="$sdk/lib/$(cc -print-multiarch)"
  export PKG_CONFIG_PATH="$lib/pkgconfig:$sdk/share/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
  export LIBRARY_PATH="$lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
  export CPATH="$sdk/include:$sdk/include/$(cc -print-multiarch)${CPATH:+:$CPATH}"
fi
pkg-config --print-errors --exists gtk+-3.0 webkit2gtk-4.1
exec cargo "${1:-build}" --release --locked --target-dir target
