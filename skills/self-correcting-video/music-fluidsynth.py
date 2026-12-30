#!/usr/bin/env python3
"""Compose the score as a MIDI file (mido) and render it with fluidsynth + FluidR3_GM.
Usage: music.py <out.mid> <out.wav> <seconds>"""
import sys, os, subprocess
import mido

mid_path, wav_path, seconds = sys.argv[1], sys.argv[2], float(sys.argv[3])
BPM = 92.0; TPQ = 480; BEAT = TPQ; BAR = 4 * BEAT
bar_seconds = 60.0 / BPM * 4
bars_needed = int(seconds / bar_seconds) + 2
TPQ_sec = 60.0 / BPM / TPQ

mid = mido.MidiFile(ticks_per_beat=TPQ)
tr = mido.MidiTrack(); mid.tracks.append(tr)
tr.append(mido.MetaMessage('set_tempo', tempo=int(60e6 / BPM), time=0))

def prog(ch, p):
    tr.append(mido.Message('program_change', channel=ch, program=p, time=0))

for ch, p in ((0, 89), (1, 95), (2, 38), (3, 45), (4, 48)):
    prog(ch, p)
# channel 9 = GM drums, default kit

CH = {
 'Dm': (38, [50, 53, 57], [62, 65, 69]),   # D2, D3 F3 A3, D4 F4 A4
 'Bb': (34, [46, 50, 53], [58, 62, 65]),   # Bb1, Bb2 D3 F3, Bb3 D4 F4
 'F':  (41, [53, 57, 60], [65, 69, 72]),
 'C':  (36, [48, 52, 55], [60, 64, 67]),
 'Gm': (43, [55, 58, 62], [67, 70, 74]),
 'Am': (45, [57, 60, 64], [69, 72, 76]),
}
PROG = ['Dm', 'Bb', 'F', 'C', 'Dm', 'Bb', 'F', 'C', 'Dm', 'Bb', 'Gm', 'Am']

events = []  # (abs_tick, order, msg)
def note(ch, n, vel, start, dur):
    events.append((start, 1, mido.Message('note_on', channel=ch, note=n, velocity=vel)))
    events.append((start + dur, 0, mido.Message('note_off', channel=ch, note=n, velocity=0)))

for b in range(bars_needed):
    ch_name = PROG[b % len(PROG)]
    root, triad, upper = CH[ch_name]
    t0 = b * BAR

    # pad (ch 0): whole bar, soft, overlapping
    for n in triad:
        note(0, n, 52 if b < 8 else 58, t0, BAR - 20)

    # pad sweep (ch 1) enters in the middle section
    if 8 <= b < bars_needed - 4:
        note(1, upper[2] - 12, 40, t0, BAR - 10)

    # bass (ch 2)
    if 8 <= b < bars_needed - 4:
        note(2, root, 70, t0, int(BEAT * 1.8))
        note(2, root + 12, 56, t0 + 2 * BEAT, int(BEAT * 1.6))
        if b % 4 == 3:
            note(2, root + 7, 52, t0 + 3 * BEAT, int(BEAT * 0.9))

    # arpeggio (ch 3) from bar 16
    if 16 <= b < bars_needed - 4:
        patt = [0, 1, 2, 1, 0, 2, 1, 2]
        for k, idx in enumerate(patt):
            note(3, upper[idx], 54 if k % 2 == 0 else 44, t0 + k * (BEAT // 2), BEAT // 2 - 20)

    # soft kick + hat (ch 9)
    if 16 <= b < bars_needed - 4:
        note(9, 36, 58, t0, 60)
        note(9, 36, 44, t0 + 2 * BEAT, 60)
        if b % 2 == 1:
            note(9, 42, 34, t0 + 3 * BEAT + BEAT // 2, 30)

    # string melody (ch 4) from bar 28
    if 28 <= b < bars_needed - 4:
        seq = [(0, 3), (2, 2), (1, 3)]
        tick = t0
        for idx, dur in seq[:3]:
            if idx < len(upper):
                note(4, upper[idx], 58, tick, dur * BEAT - 10)
                tick += dur * BEAT

events.sort(key=lambda e: (e[0], e[1]))
last = 0
for tick, _, msg in events:
    tr.append(msg.copy(time=tick - last))
    last = tick
tr.append(mido.MetaMessage('end_of_track', time=0))
mid.save(mid_path)
print('midi', mid_path, 'bars', bars_needed, 'events', len(events), flush=True)

ROOT = os.path.expanduser('~/.local/opt/audio')
SF = os.path.join(ROOT, 'root/usr/share/sounds/sf2/FluidR3_GM.sf2')
env = dict(os.environ, LD_LIBRARY_PATH=f"{ROOT}/root/usr/lib/x86_64-linux-gnu:{ROOT}/root/usr/lib")
cmd = [os.path.join(ROOT, 'root/usr/bin/fluidsynth'), '-ni', '-q',
       '-F', wav_path, '-r', '44100', '-g', '0.55',
       '-o', 'synth.reverb.active=1', '-o', 'synth.reverb.room-size=0.85',
       '-o', 'synth.reverb.damp=0.5', '-o', 'synth.reverb.level=0.75',
       '-o', 'synth.chorus.active=1', '-o', 'synth.chorus.level=0.4',
       SF, mid_path]
subprocess.run(cmd, check=True, env=env)
print('rendered', wav_path, os.path.getsize(wav_path), flush=True)
