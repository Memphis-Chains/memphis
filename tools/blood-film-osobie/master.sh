#!/bin/sh
# master: film.mp4 + sound/final.wav + OSObie.srt -> 1080p and 720p
set -eu
cd "$(dirname "$0")"
ffmpeg -y -loglevel error -nostdin -i render/mobile.mp4 -i sound/final.wav -i OSobie.srt \
  -map 0:v:0 -map 1:a:0 -map 2:s:0 -c:v copy -c:a aac -b:a 256k -ar 48000 \
  -af 'volume=-1.6dB' -c:s mov_text -metadata:s:s:0 language=pol -metadata:s:s:0 title='Tekst filmu' \
  -disposition:s:0 0 -metadata:s:a:0 language=pol -metadata title="O sobie. Memphis" \
  -metadata comment="Memphis mówi o sobie. 31.12.2026." -movflags +faststart -t 58 "Memphis-OSobie-720p.mp4"
ffmpeg -y -loglevel error -nostdin -i render/film.mp4 -i sound/final.wav -i OSobie.srt \
  -map 0:v:0 -map 1:a:0 -map 2:s:0 -c:v copy -c:a aac -b:a 256k -ar 48000 \
  -af 'volume=-1.6dB' -c:s mov_text -metadata:s:s:0 language=pol -metadata:s:s:0 title='Tekst filmu' \
  -disposition:s:0 0 -metadata:s:a:0 language=pol -metadata title="O sobie. Memphis" \
  -metadata comment="Memphis mówi o sobie. 31.12.2026." -movflags +faststart -t 58 "Memphis-OSobie-1080p.mp4"
ls -l Memphis-OSobie-1080p.mp4 Memphis-OSobie-720p.mp4
