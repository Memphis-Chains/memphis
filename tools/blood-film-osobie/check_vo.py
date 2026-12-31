#!/usr/bin/env python3
"""Whisper round-trip of vo/*.wav against jobs.json (server on :9000). Writes vo/check.json."""
import json, re, sys, difflib, wave, urllib.request
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
BASE = ROOT.parent
VO = BASE / 'vo'
JOBS = json.loads((ROOT / 'jobs.json').read_text())


def norm(s):
    s = s.lower()
    for a, b in [('memfis', 'memphis'), ('blad', 'blood'), ('blat', 'blood'),
                 ('jedenaście tysięcy dwieście jedenaście', '11211'), ('sto trzydzieści', '130'),
                 ('sto szesnaście', '116'), ('dwadzieścia trzy', '23'), ('trzy', '3'), ('zero', '0')]:
        s = s.replace(a, b)
    s = re.sub(r'[^a-ząćęłńóśźż0-9 ]+', ' ', s)
    return ' '.join(s.split())


def trimmed_dur(p):
    w = wave.open(str(p)); sr = w.getframerate()
    d = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype('f8') / 32768
    idx = np.where(np.abs(d) > 0.015)[0]
    if len(idx) == 0:
        return len(d) / sr
    return (idx[-1] - idx[0]) / sr


def asr(p):
    req = urllib.request.Request('http://127.0.0.1:9000/inference', data=Path(p).read_bytes(),
                                 headers={'Content-Type': 'audio/wav'})
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode())['text'].strip()


asr_path = VO / 'asr.json'
asr_data = json.loads(asr_path.read_text()) if asr_path.exists() else {}
for j in JOBS:
    p = VO / (j['id'] + '.wav')
    if not p.exists():
        continue
    if j['id'] not in asr_data or '--redo' in sys.argv:
        asr_data[j['id']] = asr(p)
        print('asr', j['id'], asr_data[j['id']], flush=True)
json.dump(asr_data, open(asr_path, 'w'), ensure_ascii=False, indent=1)

rows = []
print('id    sim   dur  exp  dur/exp  text')
for j in JOBS:
    jid = j['id']; p = VO / (jid + '.wav')
    if not p.exists():
        print(jid, 'MISSING'); continue
    a = norm(j['text']); b = norm(asr_data.get(jid, ''))
    r = difflib.SequenceMatcher(None, a, b).ratio()
    dur = trimmed_dur(p)
    exp = max(0.8, len(a) / 13.0)
    ratio = dur / exp
    flag = bool(r < 0.78 or ratio < 0.72)
    rows.append(dict(id=jid, sim=round(float(r), 2), dur=round(float(dur), 2), exp=round(float(exp), 2),
                     ratio=round(float(ratio), 2), flag=flag, asr=asr_data.get(jid, ''), text=j['text']))
    print('%-4s %.2f %5.2f %5.2f  %.2f   %s %-44s | %s' % (jid, r, dur, exp, ratio, '!!' if flag else '  ', j['text'], asr_data.get(jid, '')))
json.dump(rows, open(VO / 'check.json', 'w'), ensure_ascii=False, indent=1)
bad = [o['id'] for o in rows if o['flag']]
print('\nFLAGGED', len(bad), '/', len(rows), ':', ' '.join(bad))
