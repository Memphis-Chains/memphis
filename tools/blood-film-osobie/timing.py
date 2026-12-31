#!/usr/bin/env python3
"""vo/*.wav -> timing.json + blood/book.tsv (the one table that owns time).

58 s template (klatka-film): speech ends ~53.3 s, the card takes the rest.
pocket-tts pads ~0.5 s of silence at both ends, and puts 1-2 s of dead air
between sentences; cut on |d| > 0.015, keep 30/70 ms margins, and squeeze any
internal silence longer than 0.35 s down to JOIN (0.22 s). The pieces list is
what mix.py cuts from the wav.
"""
import json, sys, wave
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
BASE = ROOT.parent
VO = BASE / 'vo'
JOBS = json.loads((ROOT / 'jobs.json').read_text())
ORDER = [j['id'] for j in JOBS]
SUB = {j['id']: j.get('sub', j['text']) for j in JOBS}

LEAD = 0.90
END_SPEECH_TARGET = 53.3
T_FIXED = 58.0
JOIN = 0.22

GAP = {
 'v00': 0.35, 'v01': 0.90, 'v02': 0.45, 'v03': 0.60, 'v04': 0.55, 'v05': 0.90,
 'v06': 0.50, 'v07': 0.45, 'v08': 0.45, 'v09': 0.45, 'v10': 1.00, 'v11': 0.60,
 'v12': 0.30, 'v12b': 0.60, 'v13': 0.55, 'v14': 0.55, 'v15': 0.90, 'v16': 0.0,
}


def pieces_of(vid):
    w = wave.open(str(VO / (vid + '.wav')))
    sr = w.getframerate()
    d = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype('f8') / 32768.0
    idx = np.where(np.abs(d) > 0.015)[0]
    if len(idx) == 0:
        return [[0.0, round(len(d) / sr, 3)]], round(len(d) / sr, 3)
    segs = []
    s = idx[0]; prev = idx[0]
    for i in idx[1:]:
        if i - prev > 0.35 * sr:
            segs.append((s, prev)); s = i
        prev = i
    segs.append((s, prev))
    out = []
    for a, b in segs:
        t0 = max(0.0, a / sr - 0.03)
        t1 = min(len(d) / sr, b / sr + 0.07)
        out.append([round(float(t0), 3), round(float(t1), 3)])
    dur = sum(p[1] - p[0] for p in out) + JOIN * (len(out) - 1)
    return out, round(float(dur), 3)


def main():
    missing = [v for v in ORDER if not (VO / (v + '.wav')).exists()]
    if missing:
        print('missing vo:', missing); sys.exit(1)
    TR = {v: pieces_of(v) for v in ORDER}
    D = {v: TR[v][1] for v in ORDER}
    speech_total = sum(D.values())
    gap_total = sum(GAP[v] for v in ORDER)
    slack = END_SPEECH_TARGET - LEAD - speech_total
    scale = max(0.55, min(1.60, slack / gap_total)) if gap_total > 0 else 1.0
    lines = []
    t = LEAD
    for v in ORDER:
        lines.append({'id': v, 'start': round(t, 3), 'dur': round(D[v], 3),
                      'pieces': TR[v][0], 'sub': SUB[v]})
        t += D[v] + GAP[v] * scale
    end_speech = lines[-1]['start'] + lines[-1]['dur']
    end_card = round(end_speech + 0.75, 3)
    T = T_FIXED
    if end_card + 3.6 > T:
        print('WARNING: end_card %.2f leaves only %.2f s for the card' % (end_card, T - end_card))
    out = {'T': T, 'join': JOIN, 'lines': lines, 'end_speech': round(end_speech, 3),
           'end_card': end_card, 'gap_scale': round(scale, 3),
           'speech_total': round(speech_total, 2), 'lead': LEAD}
    (ROOT / 'timing.json').write_text(json.dumps(out, ensure_ascii=False, indent=1))
    b = ['T\t%.3f' % T, 'end_card\t%.3f' % end_card]
    for l in lines:
        b.append('%s\t%.3f\t%.3f\t%s' % (l['id'], l['start'], l['dur'], l['sub']))
    (ROOT / 'blood' / 'book.tsv').write_text('\n'.join(b) + '\n')
    print(json.dumps({'speech': round(speech_total, 1), 'gaps': round(gap_total, 1), 'scale': round(scale, 3),
                      'end_speech': end_speech, 'end_card': end_card, 'T': T}))


if __name__ == '__main__':
    main()
