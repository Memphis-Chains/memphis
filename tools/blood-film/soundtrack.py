#!/usr/bin/env python3
"""15 s soundtrack for the Blood film: drone + scene thumps + line ticks.

Everything is aligned to the frames the Blood renderer draws:
  scene cuts at 0, 78, 144, 240, 312; terminal lines at 78 + {0,8,14,22,28,38,44,52}
"""
import sys, wave
import numpy as np

SR = 48000
FPS = 24
DUR = 15.0
N = int(SR * DUR)
T = np.arange(N) / SR
rng = np.random.default_rng(7)


def env(t, attack, decay, t0):
    """attack/sustain-ish envelope starting at t0"""
    x = t - t0
    e = np.zeros_like(t)
    m = x >= 0
    e[m] = np.minimum(1.0, x[m] / max(attack, 1e-6)) * np.exp(-np.maximum(0.0, x[m] - attack) / max(decay, 1e-6))
    return e


def thump(t, t0, f_hi=90.0, f_lo=38.0, decay=0.45):
    x = np.maximum(0.0, t - t0)
    m = (t >= t0)
    f = f_hi * (f_lo / f_hi) ** np.minimum(1.0, x / 0.35)
    phase = 2 * np.pi * np.cumsum(f) / SR
    e = env(t, 0.02, decay, t0)
    return np.where(m, np.sin(phase) * e, 0.0)


def tick(t, t0, freq=1900.0, decay=0.035):
    e = env(t, 0.0015, decay, t0)
    s = np.sin(2 * np.pi * freq * np.maximum(0.0, t - t0))
    nz = rng.standard_normal(len(t)) * 0.35
    return (s + nz) * e * 0.28


# --- pad: A minor drone with slow beating -----------------------------------
pad = np.zeros(N)
for f, a, det in [(55.0, 0.45, 0.13), (82.41, 0.26, -0.21), (110.0, 0.20, 0.17),
                  (130.81, 0.13, -0.09), (164.81, 0.10, 0.11)]:
    pad += a * np.sin(2 * np.pi * (f + det) * T)
    pad += a * 0.6 * np.sin(2 * np.pi * (f - det) * T + 1.3)
pad *= 0.55 + 0.25 * np.sin(2 * np.pi * 0.11 * T)          # slow breath
pad *= np.minimum(1.0, T / 1.2)                             # fade in
pad *= np.clip((DUR - T) / 1.8, 0.0, 1.0)                   # fade out
pad *= 0.30

# --- shimmer for the capabilities scene (from frame 240) -------------------
shim = np.zeros(N)
t_sh = 240 / FPS
for f, a in [(440.0, 0.5), (659.25, 0.35), (880.0, 0.22)]:
    shim += a * np.sin(2 * np.pi * f * T) * (0.6 + 0.4 * np.sin(2 * np.pi * 5.5 * T))
shim *= np.clip((T - t_sh) / 1.5, 0.0, 1.0) * np.clip((DUR - T) / 2.2, 0.0, 1.0)
shim *= 0.10

# --- hits ------------------------------------------------------------------
low = np.zeros(N)
for tb in [0.0, 78 / FPS, 144 / FPS, 240 / FPS, 312 / FPS]:
    low += thump(T, tb) * 0.55

ticks = np.zeros(N)
for fr in [0, 8, 14, 22, 28, 38, 44, 52]:
    ticks += tick(T, (78 + fr) / FPS)

mono = pad + shim + low + ticks

# a touch of stereo: pad is slightly delayed on one side
delay = int(0.011 * SR)
left = mono.copy()
right = mono.copy()
right[delay:] = 0.82 * mono[:-delay] + 0.18 * mono[delay:]

st = np.stack([left, right], axis=1)
peak = np.abs(st).max()
st = st / peak * 0.82
pcm = (st * 32767.0).astype('<i2')

out = sys.argv[1] if len(sys.argv) > 1 else 'out/soundtrack.wav'
with wave.open(out, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
print(f"{out}: {DUR:.1f} s, {SR} Hz stereo, peak normalised to 0.82")
