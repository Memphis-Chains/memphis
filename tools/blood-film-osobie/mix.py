#!/usr/bin/env python3
"""Voice + music -> sound/final.wav (48 kHz stereo). numpy only.

Voice is cut to the trimmed window (t0, dur) from timing.json, placed at start,
high-passed at 70 Hz (FFT), compressed with tanh to 0.88, and the music is ducked
by the voice envelope (1 - 0.72*env) * 0.55 — same contract as the klatka-film mix.
"""
import json, wave
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
BASE = ROOT.parent
VO = BASE / 'vo'
TM = json.loads((ROOT / 'timing.json').read_text())
T = TM['T']
SR = 48000
N = int(SR * T)


def read_wav(p):
    w = wave.open(str(p))
    sr = w.getframerate(); ch = w.getnchannels()
    d = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype('f8') / 32768.0
    if ch > 1:
        d = d.reshape(-1, ch).mean(axis=1)
    return sr, d


def resample(x, sr_in, sr_out):
    if sr_in == sr_out:
        return x
    n_out = int(round(len(x) * sr_out / sr_in))
    idx = np.arange(n_out) * sr_in / sr_out
    return np.interp(idx, np.arange(len(x)), x)


def highpass(x, sr, fc):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1.0 / sr)
    g = 1.0 / np.sqrt(1.0 + (fc / np.maximum(f, 1e-6)) ** 4)
    return np.fft.irfft(X * g, n=len(x))


def movavg(x, w):
    c = np.cumsum(np.insert(x, 0, 0.0))
    out = (c[w:] - c[:-w]) / w
    return np.concatenate([np.full(w - 1, out[0] if len(out) else 0.0), out])[:len(x)]


voice = np.zeros(N)
used = 0
JOIN = TM.get('join', 0.22)
for lin in TM['lines']:
    vid = lin['id']
    sr, d = read_wav(VO / (vid + '.wav'))
    parts = []
    for k, (a_s, b_s) in enumerate(lin['pieces']):
        if k > 0:
            parts.append(np.zeros(int(round(JOIN * SR))))
        a = int(round(a_s * sr)); b = min(len(d), int(round(b_s * sr)))
        seg = d[a:b].copy()
        seg = resample(seg, sr, SR)
        f = int(0.005 * SR)
        if len(seg) > 2 * f:
            seg[:f] *= np.linspace(0, 1, f)
            seg[-f:] *= np.linspace(1, 0, f)
        parts.append(seg)
    seg = np.concatenate(parts) if parts else np.zeros(0)
    j = int(round(lin['start'] * SR))
    m = min(len(seg), N - j)
    voice[j:j + m] += seg[:m]
    used += 1

voice = highpass(voice, SR, 70.0)
peak = np.max(np.abs(voice)) + 1e-9
voice = np.tanh(voice / peak * 1.6) / np.tanh(1.6) * 0.88

w = wave.open(str(BASE / 'sound' / 'music.wav'))
sr_m = w.getframerate(); ch = w.getnchannels()
mus = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype('f8') / 32768.0
mus = mus.reshape(-1, ch) if ch > 1 else np.stack([mus, mus], 1)
if sr_m != SR:
    mus = np.stack([resample(mus[:, 0], sr_m, SR), resample(mus[:, 1], sr_m, SR)], 1)
if len(mus) < N:
    mus = np.vstack([mus, np.zeros((N - len(mus), 2))])
mus = mus[:N]

env = movavg(np.abs(voice), int(0.08 * SR))
env = np.clip(env * 5.0, 0.0, 1.0)
duck = 1.0 - 0.72 * env
mus_g = mus * duck[:, None]
mus_g *= 0.55

mix = np.stack([voice, voice], 1) + mus_g
peak = np.max(np.abs(mix)) + 1e-9
mix = mix / peak * 0.88
with wave.open(str(BASE / 'sound' / 'final.wav'), 'wb') as out:
    out.setnchannels(2); out.setsampwidth(2); out.setframerate(SR)
    out.writeframes((mix * 32767).astype('<i2').tobytes())
print('mix: lines', used, 'peak', round(float(np.max(np.abs(mix))), 3),
      'rms', round(float(np.sqrt((mix ** 2).mean())), 4))
