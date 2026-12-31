#!/bin/sh
# Render the 15 s film: Blood writes raw rgb24 frames to stdout, ffmpeg encodes.
set -eu
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-$DIR/out}"
mkdir -p "$OUT"
"$HOME/.local/bin/memphis-bfilm" "$DIR" \
  | ffmpeg -y -hide_banner -loglevel error \
      -f rawvideo -pix_fmt rgb24 -s 1920x1080 -r 24 -i - \
      -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart \
      "$OUT/video.mp4"
ls -l "$OUT/video.mp4"
