# blood-film-osobie — „O sobie." (58 s)

Film zrobiony skillem `skills/klatka-film`, ale **obraz rysuje Blood 0.0.28**
(zamiast moderngl/EGL + PIL): 1392 klatki 1920×1080 @ 24 fps idą surowym rgb24
prosto ze stdout do ffmpeg. Głos: pocket-tts (polish-6l) przez 18 zdań
z `jobs.json`; dźwięk: synteza numpy (zero sampli).

## Przebieg (58,0 s, 6 uderzeń z szablonu 57–58 s)

| s | beat | co mówi | co pokazuje |
|---|---|---|---|
| 0–4,98 | hook | Nazywam się Memphis. / Robię rzeczy, nie odpowiedzi. | napis MEMPHIS litera po literze, łańcuch 40 ogniw, „program, nie czat” |
| 4,98–18,0 | 02 / PAMIĘĆ | program na twoim komputerze; nie w chmurze; 15 łańcuchów; 11 211 bloków, zero błędów | lista chipów + pole 17×8 kratek (1 kratka = 100 bloków), licznik 0 → 11 211 |
| 18,0–32,8 | 03 / DZISIAJ | narzędzie w Blood: skan 130 ms; film 15 s; 6/6 testów; 23 GB | 5 kart: `blood-chains 313 KB`, `130 ms`, `15 s / 360 klatek`, `6/6`, `23 GB` |
| 32,8–49,7 | 04 / REGUŁA | nie wierzę notatkom: 116 GB vs 3 GB; licznik, plik, łańcuch; pomiar, nie wrażenie; błąd w naszym kodzie to mój błąd | jawne cięcie (amber, błysk), przekreślenia, 3 chipy, „3 GB” |
| 49,7–54,05 | 05 / PUENTA | Nie pytaj, co pamiętam. Przeczytaj, co zrobiłem. | dwie linie + łańcuch |
| 54,05–58,0 | karta | (cisza, akord) | Memphis. / memphis-v5.pl / 31 XII 2026 |

## Pliki

- `blood/main.blood` — cały obraz: Canvas rgb24, tło z liniami skanowania i winietą,
  blend `rect_mix`, renderer tekstu 8×16 (ASCII + polskie znaki), 5 scen + karta.
  Czyta `blood/book.tsv` (jedna tabela rządzi czasem), umie też `srt <path>`
  (napisy z tej samej tabeli) i `frames START COUNT` (podgląd).
- `timing.py` — mierzy wavy (`|d| > 0.015`, marginesy 30/70 ms), **ściska ciche
  przerwy wewnątrz zdania do 0,22 s** (pocket-tts wstawiał 1–2 s), skaluje
  odstępy tak, żeby mowa kończyła się 53,3 s; pisze `timing.json` i `blood/book.tsv`.
- `music.py` — 48 kHz stereo, numpy: dron a-moll, uderzenia na cięciach,
  tyknięcia na startach zdań, grzechotka licznika 11 211, akord na karcie.
- `mix.py` — głos z kawałków (`pieces`), FFT high-pass 70 Hz, tanh 1,6, ducking
  muzyki (1 − 0,72·env) · 0,55, peak 0,88.
- `check_vo.py` — round-trip Whisper (`:9000/inference`) 18/18 zdań (0 flag).
- `render.sh`, `master.sh` — Blood | ffmpeg → film.mp4; potem 1080p, 720p, SRT.

## Bramki (zmierzone 31.12.2026)

- ffprobe: v=1920×1080 24 fps h264, **1392 klatki**, `duration=58.000`; a=aac 48 kHz stereo; s=mov_text (36)
- pełny dekod `-v error -xerror`: 0 linii (1080p i 720p)
- streamhash audio+s napisów identyczny 1080p ↔ 720p
  (`0afdcf85…` / `de8205e7…`)
- volumedetect: mean −17,6 dB, max −2,6 dB
- Whisper na ścieżce z mastera: wszystkie 18 zdań w kolejności
- render: Blood 1392 klatki + x264 veryfast crf 16.4 → **36,8 s** na i3-2120
- pliki: 1080p 3,19 MB, 720p 2,65 MB (płaskie kolory pixel-artu kompresują się dobrze)

Liczby na ekranie zmierzone 31.12.2026: `memphis_chain_verify` 11211 bloków /
15 łańcuchów / ok; `memphis-bchains` 0.13 s; 6/6 testów `blood-chains`;
wolne na dysku 3,2 → 26 GB (sprzątanie 23 GB).

## Host note

Prebuilt `blood` 0.0.28 wymaga x86-64-v3; ten host to Sandy Bridge.
`~/.local/bin/blood` to shim: qemu-x86_64 + `BLOOD_CPU=generic`,
`BLOOD_CC=~/.local/llvm21/usr/bin/clang-21` — emitowane binarki są baseline i lecą natywnie.
