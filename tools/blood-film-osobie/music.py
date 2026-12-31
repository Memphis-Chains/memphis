#!/usr/bin/env python3
"""Soundtrack for "O sobie." — synthesized with numpy only (no scipy on this box).

Every event is pinned to the same timeline Blood draws from (timing.json):
  beats at S[v02], S[v06], S[v11], S[v16], end_card; ticks on every line start.
Writes ../sound/music.wav (48 kHz stereo).
"""
import json, wave
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
BASE = ROOT.parent
TM = json.loads((ROOT / 'timing.json').read_text())
S = {l['id']: l['start'] for l in TM['lines']}
D = {l['id']: l['dur'] for l in TM['lines']}
T = TM['T']
END_CARD = TM['end_card']
SR = 48000
N = int(SR * T)
T_ = np.arange(N) / SR
rng = np.random.default_rng(11)


def env_decay(t, t0, attack, decay):
    x = t - t0
    e = np.zeros_like(t)
    m = x >= 0
    e[m] = np.minimum(1.0, x[m] / max(attack, 1e-6)) * np.exp(-np.maximum(0.0, x[m] - attack) / max(decay, 1e-6))
    return e


def thump(t, t0, f_hi=92.0, f_lo=38.0, decay=0.5):
    x = np.maximum(0.0, t - t0)
    m = t >= t0
    f = f_hi * (f_lo / f_hi) ** np.minimum(1.0, x / 0.35)
    phase = 2 * np.pi * np.cumsum(np.where(m, f, 0.0)) / SR
    return np.where(m, np.sin(phase) * env_decay(t, t0, 0.02, decay), 0.0)


def tick(t, t0, freq=1900.0, decay=0.035, gain=0.28):
    e = env_decay(t, t0, 0.0015, decay)
    s = np.sin(2 * np.pi * freq * np.maximum(0.0, t - t0))
    nz = rng.standard_normal(len(t)) * 0.35
    return (s + nz) * e * gain


B1 = S['v02'] - 0.20
B2 = S['v06'] - 0.20
B3 = S['v11'] - 0.20
B4 = S['v16'] - 0.20

# ---- pad: A minor drone, quiet in the turn, sub in the turn -----------------
pad = np.zeros(N)
for f, a, det in [(55.0, 0.45, 0.13), (82.41, 0.26, -0.21), (110.0, 0.20, 0.17),
                  (130.81, 0.13, -0.09), (164.81, 0.10, 0.11)]:
    pad += a * np.sin(2 * np.pi * (f + det) * T_)
    pad += a * 0.6 * np.sin(2 * np.pi * (f - det) * T_ + 1.3)
pad *= 0.55 + 0.25 * np.sin(2 * np.pi * 0.11 * T_)
lvl = np.full(N, 0.30)
lvl *= np.where((T_ >= B3) & (T_ < END_CARD), 0.55, 1.0)
pad = pad * lvl
pad *= np.minimum(1.0, T_ / 1.2)
pad *= np.clip((T - T_) / 1.8, 0.0, 1.0)

sub = np.sin(2 * np.pi * 41.2 * T_) * (0.6 + 0.4 * np.sin(2 * np.pi * 0.7 * T_))
sub *= np.where((T_ >= B3) & (T_ < END_CARD), 1.0, 0.0) * 0.22

# ---- shimmer in "co to robi" ------------------------------------------------
shim = np.zeros(N)
for f, a in [(440.0, 0.5), (659.25, 0.35), (880.0, 0.22)]:
    shim += a * np.sin(2 * np.pi * f * T_) * (0.6 + 0.4 * np.sin(2 * np.pi * 5.5 * T_))
shim *= np.clip((T_ - B2) / 1.5, 0.0, 1.0) * np.clip((B3 - T_) / 1.5, 0.0, 1.0) * 0.10

# ---- hits ---------------------------------------------------------------
low = np.zeros(N)
low += thump(T_, 0.0, decay=0.4) * 0.30
for tb, g in [(B1, 0.35), (B2, 0.45), (B4, 0.50)]:
    low += thump(T_, tb) * g
low += thump(T_, B3, f_hi=120.0, f_lo=34.0, decay=0.7) * 0.62
low += thump(T_, END_CARD, f_hi=80.0, f_lo=36.0, decay=0.9) * 0.50

# hard cut at B3: short noise burst
cut = env_decay(T_, B3, 0.004, 0.05) * rng.standard_normal(N) * 0.30

# ---- ticks on line starts -----------------------------------------------
ticks = np.zeros(N)
for i, l in enumerate(TM['lines']):
    ticks += tick(T_, l['start'] - 0.02)

# ---- counter ratchet: S[v04] -> S[v05]+D*0.92, accelerating ----------------
cf, ct = S['v04'], S['v05'] + D['v05'] * 0.92
ratchet = np.zeros(N)
tcur = cf
while tcur < ct:
    k = (tcur - cf) / (ct - cf)
    f = 1100.0 + 1300.0 * k
    ratchet += tick(T_, tcur, freq=f, decay=0.02, gain=0.10)
    tcur += 1.0 / (8.0 + 26.0 * k)

# ---- end chord: A minor add9, slow attack ---------------------------------
chord = np.zeros(N)
for f, a in [(110.0, 0.5), (220.0, 0.32), (261.63, 0.26), (329.63, 0.22), (440.0, 0.18), (493.88, 0.14)]:
    chord += a * np.sin(2 * np.pi * f * T_)
x = T_ - END_CARD
chord_env = np.where(x >= 0, np.minimum(1.0, x / 0.9), 0.0) * np.clip((T - T_) / 1.6, 0.0, 1.0)
chord = chord * chord_env * 0.30

mono = pad + sub + shim + low + cut + ticks + ratchet + chord

# gentle stereo: slight delay on one side
delay = int(0.011 * SR)
left = mono.copy()
right = mono.copy()
right[delay:] = 0.82 * mono[:-delay] + 0.18 * mono[delay:]
st = np.stack([left, right], axis=1)
peak = np.abs(st).max() + 1e-9
st = st / peak * 0.80
out = BASE / 'sound' / 'music.wav'
with wave.open(str(out), 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((st * 32767).astype('<i2').tobytes())
print('music:', out, 'peak', round(float(peak), 3), 'len', round(len(st) / SR, 2), 's')
