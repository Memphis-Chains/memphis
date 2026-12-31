#!/bin/sh
# Render "O sobie." — Blood draws all 1392 frames straight into ffmpeg.
set -eu
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
python3 project/timing.py
BIN="$DIR/render/obself"
(cd project/blood && blood build -o "$BIN" >/dev/null)
"$BIN" project/blood srt "$DIR/OSobie.srt"
rm -f render/film.mp4
"$BIN" project/blood all | ffmpeg -loglevel warning -nostdin -hide_banner -n \
  -f rawvideo -video_size 1920x1080 -framerate 24 -pixel_format rgb24 -i - \
  -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" \
  -color_primaries bt709 -colorspace bt709 -color_trc bt709 -an \
  -c:v libx264 -preset veryfast -crf 16.4 -threads 4 -movflags +faststart \
  render/film.mp4 2> render/ff.log
ls -l render/film.mp4 OSobie.srt
