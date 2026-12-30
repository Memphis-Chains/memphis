#!/usr/bin/env python3
"""verify-motion.py <video> [--start S] [--seconds N] [--median 1.5] [--p95 6.0]
Measures frame-to-frame change (temporal jitter) of the decoded video in grayscale,
320x180. A steady typographic film has a low MEDIAN (most frames almost identical,
only easing moves); per-frame random text offsets, glitch over the finished frame
or a moving ticker push the median into the hundreds of times the baseline.

Calibrated 2026-12-27 on two films of the same length:
    memphis-reklama-v2.mp4  (random text offset + glitch over text)  p50=5.35 p95=8.52 -> TOO SHAKY
    memphis-v3-A.mp4        (static text, eased entry)               p50=0.10 p95=0.64 -> MOTION OK
    memphis-v3-B.mp4        (same, faster cuts)                      p50=0.06 p95=0.69 -> MOTION OK
An earlier gate on p95 alone called v2 "MOTION OK" at threshold 8.0 — a false green.
The median is the gate; p95 catches a film that shakes in bursts.
exit 0 MOTION OK | exit 1 TOO SHAKY | exit 2 too few frames
"""
import argparse, subprocess, sys
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('video')
ap.add_argument('--start', type=float, default=None)
ap.add_argument('--seconds', type=float, default=None)
ap.add_argument('--median', type=float, default=1.5)
ap.add_argument('--p95', type=float, default=6.0)
ap.add_argument('--size', default='320x180')
a = ap.parse_args()
w, h = map(int, a.size.split('x'))
cmd = ['ffmpeg', '-v', 'error']
if a.start is not None:
    cmd += ['-ss', str(a.start)]
if a.seconds is not None:
    cmd += ['-t', str(a.seconds)]
cmd += ['-i', a.video, '-vf', f'scale={w}:{h},format=gray', '-f', 'rawvideo', '-']
raw = subprocess.run(cmd, capture_output=True, check=True).stdout
fr = np.frombuffer(raw, dtype=np.uint8).reshape(-1, h, w).astype(np.int16)
if len(fr) < 3:
    print('verify-motion: too few frames decoded')
    sys.exit(2)
d = np.abs(np.diff(fr, axis=0)).mean(axis=(1, 2))
p50, p95 = float(np.percentile(d, 50)), float(np.percentile(d, 95))
print(f'frames={len(fr)} median={p50:.2f} p95={p95:.2f} max={float(d.max()):.2f} '
      f'gates: median<={a.median} p95<={a.p95} size={a.size}')
if p50 > a.median:
    print('TOO SHAKY — the median frame differs from its neighbour: text drifts every frame, '
          'a glitch or noise is applied over the finished frame, or something scrolls')
    sys.exit(1)
if p95 > a.p95:
    print('TOO SHAKY (bursts) — more than 5% of frames jump: random cuts, glitch in the middle of a scene')
    sys.exit(1)
print('MOTION OK')
sys.exit(0)
