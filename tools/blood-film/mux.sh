#!/bin/sh
# Combine Blood-rendered video with the synthesized soundtrack, make 720p + cover.
set -eu
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="$DIR/out"
cd "$OUT"
python3 "$DIR/soundtrack.py" "$OUT/soundtrack.wav"
ffmpeg -y -hide_banner -loglevel error -i video.mp4 -i soundtrack.wav \
  -c:v copy -c:a aac -b:a 160k -shortest -movflags +faststart BloodWMemphis-1080p.mp4
ffmpeg -y -hide_banner -loglevel error -i BloodWMemphis-1080p.mp4 \
  -vf scale=1280:720:flags=lanczos -c:v libx264 -preset slow -crf 22 -pix_fmt yuv420p \
  -c:a copy -movflags +faststart BloodWMemphis-720p.mp4
ffmpeg -y -hide_banner -loglevel error -ss 13.2 -i BloodWMemphis-1080p.mp4 -frames:v 1 -q:v 2 cover.jpg
ls -l BloodWMemphis-1080p.mp4 BloodWMemphis-720p.mp4 cover.jpg
