#!/usr/bin/env python3
"""Batch Polish TTS with Kyutai pocket-tts (fine-tune: shefowl/pocket-tts-polish-6l).
Usage: gen.py <jobs.json> <outdir>
jobs.json: [{"id": "s00", "text": "..."}]
Loads the model once, clones the reference voice, writes <outdir>/<id>.wav."""
import sys, os, json, time
import torch, soundfile as sf
from pocket_tts.models.tts_model import TTSModel

CFG = os.environ.get('POCKET_TTS_CONFIG', 'hf://shefowl/pocket-tts-polish-6l/config.yaml')
VOICE = os.environ.get('POCKET_TTS_VOICE', os.path.expanduser('~/.local/share/memphis/tts-pocket/reference.wav'))
jobs = json.load(open(sys.argv[1]))
outdir = sys.argv[2]
os.makedirs(outdir, exist_ok=True)
t0 = time.time()
model = TTSModel.load_model(config=CFG, quantize=os.environ.get('POCKET_TTS_QUANT', '1') == '1')
print('model loaded %.1fs' % (time.time() - t0), flush=True)
CACHE = os.path.join(os.path.dirname(VOICE), 'voice-state.pt')
if os.path.exists(CACHE):
    state = torch.load(CACHE, weights_only=True)
else:
    state = model.get_state_for_audio_prompt(VOICE, truncate=True)
    torch.save(state, CACHE)
print('voice state ready %.1fs' % (time.time() - t0), flush=True)
for j in jobs:
    out = os.path.join(outdir, j['id'] + '.wav')
    if os.path.exists(out) and os.path.getsize(out) > 2000:
        print('skip', j['id'], flush=True); continue
    t1 = time.time()
    audio = model.generate_audio(state, j['text'], max_tokens=1000)
    sf.write(out, audio.numpy(), model.sample_rate)
    dur = len(audio) / model.sample_rate
    print('%s dur=%.2fs gen=%.1fs rtf=%.2f' % (j['id'], dur, time.time() - t1, (time.time() - t1) / max(dur, .01)), flush=True)
