# blood-film

15-second film about what Blood gives us in Memphis — and it is rendered by Blood.

```
1920x1080 · 24 fps · 360 frames · 15.00 s
memphis-bfilm <dir> [start] [count]   # raw rgb24 frames on stdout
./render.sh                           # Blood | ffmpeg -> out/video.mp4  (~10 s)
./mux.sh                              # + soundtrack.py -> 1080p, 720p, cover.jpg
```

## What is Blood and what is not

- **Blood** (`main.blood`, 0.0.28): the whole picture. Frame buffer (`Vec<u8>`), scanline
  background, blend/rect primitives, an 8x16 bitmap text renderer with an ASCII + Polish glyph
  table, five scenes, fades, centring, counters. 360 frames = 2.2 GB of rgb24 written straight to
  stdout; the full render takes less than 10 s including the H.264 encode.
- **Python** (`gen_font.py`, `soundtrack.py`): only bakes the glyph bitmaps from
  DejaVuSansMono (once) and synthesises the soundtrack (numpy, no samples).
- **ffmpeg**: H.264 encode, AAC mux, 720p downscale, cover frame.

## Scenes (fps 24)

| frames | time | scene |
|---|---|---|
| 0-77 | 0.0-3.2 s | title `BLOOD` / `w Memphis` / `renderowany w Blood 0.0.28` |
| 78-143 | 3.2-6.0 s | terminal: `blood new` · `check` · `test` · `build`, real output lines |
| 144-239 | 6.0-10.0 s | real numbers from `tools/blood-chains`: 11205 blocks, 120 ms scan, 6/6 tests |
| 240-311 | 10.0-13.0 s | six Blood capabilities, one line each |
| 312-359 | 13.0-15.0 s | end card: blood-lang.org, anomalyco/blood · MIT · 0.0.28 |

Every number on screen was measured in this repo (see `tools/blood-chains/README.md`); the tick
sounds in the soundtrack sit on the frames where the terminal lines land.

## Tests

`blood test` covers the glyph table (ASCII + ą ć ę ł ń ó ś ź ż and friends), text width with
multi-byte letters, frame-buffer size, pixel placement of a drawn glyph, and that every string the
film shows has a glyph — so a missing character cannot silently vanish from the picture.

## Host note

The prebuilt Blood 0.0.28 compiler needs x86-64-v3; this box is a Sandy Bridge i3-2120. The
`~/.local/bin/blood` shim runs it under qemu-x86_64 with `BLOOD_CPU=generic`, and the emitted
`memphis-bfilm` is baseline x86-64 — it runs natively.
