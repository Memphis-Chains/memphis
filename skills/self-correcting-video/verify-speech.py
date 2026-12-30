#!/usr/bin/env python3
"""verify-speech.py <jobs.json> <tts_dir> [--url http://127.0.0.1:9000/inference] [--min 0.80]
Round-trip check of a synthesized narration: every line is sent back through the local
whisper server and compared with the text that was supposed to be spoken.
A line below --min similarity is MISHEARD: rerun TTS for that line (temperature lower,
different reference clip) or rewrite the sentence.
exit 0 all lines heard | exit 1 misheard lines | exit 2 server unreachable"""
import sys, os, json, re, subprocess, difflib, urllib.request, argparse

ap = argparse.ArgumentParser()
ap.add_argument('jobs')
ap.add_argument('tts_dir')
ap.add_argument('--url', default='http://127.0.0.1:9000/inference')
ap.add_argument('--min', type=float, default=0.80)
a = ap.parse_args()

ON = ['zero','jeden','dwa','trzy','cztery','pięć','sześć','siedem','osiem','dziewięć',
      'dziesięć','jedenaście','dwanaście','trzynaście','czternaście','piętnaście',
      'szesnaście','siedemnaście','osiemnaście','dziewiętnaście']
TE = {2:'dwadzieścia',3:'trzydzieści',4:'czterdzieści',5:'pięćdziesiąt',6:'sześćdziesiąt',
      7:'siedemdziesiąt',8:'osiemdziesiąt',9:'dziewięćdziesiąt'}
HU = {1:'sto',2:'dwieście',3:'trzysta',4:'czterysta',5:'pięćset',6:'sześćset',7:'siedemset',
      8:'osiemset',9:'dziewięćset'}

def _below1000(n):
    out = []
    h, r = divmod(n, 100)
    if h:
        out.append(HU[h])
    if r >= 20:
        t, o = divmod(r, 10)
        out.append(TE[t])
        if o:
            out.append(ON[o])
    elif r:
        out.append(ON[r])
    return out

def pl_num(n):
    if n == 0:
        return 'zero'
    out = []
    th, r = divmod(n, 1000)
    if th:
        if th == 1:
            out.append('tysiąc')
        else:
            if th % 10 == 1 and th % 100 != 11:
                suffix = 'tysiąc'
            elif th % 10 in (2, 3, 4) and th % 100 not in (12, 13, 14):
                suffix = 'tysiące'
            else:
                suffix = 'tysięcy'
            out.extend(_below1000(th))
            out.append(suffix)
    if r >= 0:
        out.extend(_below1000(r))
    return ' '.join(out)

SYN = {'memphis': 'memfis'}  # whisper writes the Polish pronunciation of the brand

def norm(s, expand_numbers=False):
    s = s.lower()
    if expand_numbers:
        s = re.sub(r'\d+', lambda m: pl_num(int(m.group(0))) if int(m.group(0)) <= 999999 else m.group(0), s)
    s = re.sub(r'[^\wąćęłńóśźż ]+', ' ', s)
    s = ' '.join(s.split())
    for k, v in SYN.items():
        s = s.replace(k, v)
    return s

def asr(wav):
    p16 = wav + '.16k.wav'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', wav, '-ar', '16000', '-ac', '1', p16], check=True)
    body = open(p16, 'rb').read()
    try:
        os.unlink(p16)
    except OSError:
        pass
    rq = urllib.request.Request(a.url, data=body, method='POST')
    with urllib.request.urlopen(rq, timeout=180) as r:
        out = json.loads(r.read().decode('utf-8'))
    return out.get('text', '')

jobs = json.load(open(a.jobs))
bad = 0
for j in jobs:
    wav = os.path.join(a.tts_dir, j['id'] + '.wav')
    if not os.path.exists(wav):
        print(f'MISSING     {j["id"]}')
        bad += 1
        continue
    try:
        heard = asr(wav)
    except Exception as e:
        print('verify-speech: whisper unreachable:', e)
        sys.exit(2)
    want = norm(j['text'])
    got = norm(heard, expand_numbers=True)
    sim = difflib.SequenceMatcher(None, want, got).ratio()
    flag = 'OK       ' if sim >= a.min else 'MISHEARD '
    if sim < a.min:
        bad += 1
    print(f'{flag} {j["id"]} {sim:.2f}  want="{want}"  heard="{got}"')
print(f'\n{len(jobs)} lines, {bad} below {a.min}')
sys.exit(1 if bad else 0)
