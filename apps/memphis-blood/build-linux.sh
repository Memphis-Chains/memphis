#!/usr/bin/env bash
# SDK headers may be unpacked in a user-owned prefix. Blood invokes its C
# compiler with a clean environment, so pass the search paths via a wrapper.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p target
if ! pkg-config --exists gtk+-3.0; then
  sdk="${XDG_DATA_HOME:-$HOME/.local/share}/memphis-desktop/sdk"
  lib="$sdk/usr/lib/$(cc -print-multiarch)"
  export PKG_CONFIG_PATH="$lib/pkgconfig:$sdk/usr/share/pkgconfig"
  export PKG_CONFIG_SYSROOT_DIR="$sdk"
fi
pkg-config --print-errors --exists gtk+-3.0
inc=$(pkg-config --cflags-only-I gtk+-3.0 | sed -e 's/ -I/:/g' -e 's/^-I//' -e 's/ $//')
compiler="${BLOOD_CC:-$(command -v clang || true)}"
if [[ -z "$compiler" ]]; then compiler="$HOME/.local/llvm21/usr/bin/clang-21"; fi
[[ -x "$compiler" ]] || { echo "Clang required" >&2; exit 1; }
export BLOOD_CC="$PWD/target/cc"
{
  echo '#!/usr/bin/env bash'
  printf 'export CPATH=%q\n' "$inc"
  printf 'export LIBRARY_PATH=%q\n' "${lib:-}"
  printf 'exec %q "$@"\n' "$compiler"
} > "$BLOOD_CC"
chmod 700 "$BLOOD_CC"
case "${1:-build}" in
  build) blood build -o target/memphis-blood ;;
  check|test|lint) blood "$1" ;;
  *) exit 2 ;;
esac
