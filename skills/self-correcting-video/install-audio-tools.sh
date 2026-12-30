#!/usr/bin/env bash
# Installs the local audio stack without root:
#   TTS  — Kyutai pocket-tts (venv with Python 3.12 via uv) + Polish fine-tune shefowl/pocket-tts-polish-6l
#   MUSIC — fluidsynth 2.4 + FluidR3_GM SoundFont, extracted from Ubuntu debs into ~/.local/opt/audio
# Idempotent: each step checks for the artefact before doing anything.
set -euo pipefail
SKILL="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- TTS -------------------------------------------------------------------
TTS_ROOT="$HOME/.local/share/tts-pocket"
if [ ! -x "$TTS_ROOT/venv/bin/python" ]; then
  uv venv --python 3.12 "$TTS_ROOT/venv"
  uv pip install --python "$TTS_ROOT/venv/bin/python" 'pocket-tts[audio]' mido
fi
mkdir -p "$HOME/.local/share/memphis/tts-pocket"
if [ ! -f "$HOME/.local/share/memphis/tts-pocket/reference.wav" ]; then
  curl -sL -o "$HOME/.local/share/memphis/tts-pocket/reference.wav" \
    'https://huggingface.co/shefowl/pocket-tts-polish-6l/resolve/main/reference.wav'
fi
cp -n "$SKILL/tts-pocket-gen.py" "$HOME/.local/share/memphis/tts-pocket/gen.py" || true
echo "[tts] venv=$TTS_ROOT/venv  gen=$HOME/.local/share/memphis/tts-pocket/gen.py"

# --- MUSIC -----------------------------------------------------------------
AUDIO="$HOME/.local/opt/audio"
if [ ! -x "$AUDIO/root/usr/bin/fluidsynth" ] || [ ! -f "$AUDIO/root/usr/share/sounds/sf2/FluidR3_GM.sf2" ]; then
  mkdir -p "$AUDIO/debs"
  ( cd "$AUDIO/debs" && apt-get download fluidsynth libfluidsynth3 libsdl3-0 libinstpatch-1.0-2 fluid-soundfont-gm )
  for d in "$AUDIO"/debs/*.deb; do dpkg -x "$d" "$AUDIO/root"; done
fi
LD_LIBRARY_PATH="$AUDIO/root/usr/lib/x86_64-linux-gnu:$AUDIO/root/usr/lib" \
  "$AUDIO/root/usr/bin/fluidsynth" --version | head -1
echo "[music] sf2=$AUDIO/root/usr/share/sounds/sf2/FluidR3_GM.sf2"
