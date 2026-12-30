# self-correcting-video

**Wersja:** 3.2 (2026-12-27) · **Tier:** 0
**Pliki:** `SKILL.md`, `manifest.json`, `verify-claims.sh`, `verify-motion.py`, `verify-speech.py`,
`tts-pocket-gen.py`, `music-fluidsynth.py`, `install-audio-tools.sh`

## Cel

Wideo, w którym **każde zdanie jest przypięte do pomiaru**, obraz **się nie trzęsie**, głos **brzmi jak człowiek**, muzyka jest **zagrana z partytury** (MIDI → synth), a copy jest zrozumiałe dla każdego po maturze.
Każdy etap ma mierzalną bramkę:
- `verify-claims.sh` — czy liczby w filmie nadal są prawdziwe,
- `verify-motion.py` — czy obraz nie trzęsie się,
- `verify-speech.py` — czy syntezator powiedział to, co miał (round-trip przez whisper).

## Kiedy używać

- „zrób wideo / reklamę / spot" — zawsze
- „prawda i tylko prawda" — jedyny dopuszczalny tryb
- każde wideo z liczbami, wersjami, datami, słowem „zero"
- każde wideo, które ma wyglądać na zrobione przez człowieka

## Format claims.json (w katalogu filmu)

```json
{"film": "memphis-v4.mp4", "built_at": "2026-12-27T16:55:00+01:00",
 "claims": [
   {"id": "blocks", "shown": "10 150 BLOKÓW",
    "cmd": "cd ~/memphis && node bin/memphis.js chain verify 2>/dev/null | grep -oE 'blockCount: [0-9]+'",
    "expect": "blockCount: 10150", "kind": "snapshot"}]}
```

`kind`: `live` (stan rusza się sam), `static` (wersja, plik), `recorded` (kotwica w łańcuchu — w kadrze podaj źródło), `snapshot` (liczba zamrożona z datą: wzrost ≤5% = OK, >5% = AGED, spadek = REGRESSION).

## Kroki

1. **Szkic** scenariusza z zaznaczonymi liczbami.
2. **Ledger** — każda liczba/nazwa/„zero" → wpis `{id, shown, cmd, expect, kind}`. Twierdzenie bez `cmd` nie wchodzi.
3. **Pomiar** — wartości do filmu bierze się z wyjścia `cmd`, nigdy z pamięci ani z poprzedniej sesji.
4. **Preflight** — `./verify-claims.sh <film-dir>`: exit 2 = niekotwiczony (stop), exit 1 = drift (zmierz ponownie, przepisz scenariusz).
5. **Głos** — `tts-pocket-gen.py` (patrz niżej), linia po linii; potem `verify-speech.py`.
6. **Muzyka** — `music-fluidsynth.py` (partytura MIDI → fluidsynth + SoundFont), miks z duszeniem pod głosem.
7. **Render** — klatki PIL, surowe RGB → `ffmpeg` (libx264 + aac). Zamroź `built_at` w filmie i w ledgerze.
8. **Postflight** — `verify-claims.sh` + `verify-motion.py <film>` + `verify-speech.py`. Każda brama czerwona = renderuj ponownie.
9. **Próbki** — `ffmpeg -ss <t> -frames:v 1` z 5–9 punktów: jasność, rozmiar, czy tekst na kadrze = wartość z ledgera.
10. **Zamknięcie** — `memphis_decide` z ścieżką ledgera, `built_at` i listą poprawek.

## Głos

Piper (medium, 2 głosy) został wymieniony 27.12.2026 — brzmiał jak zabawka. Zainstalowany stos (bez roota, `install-audio-tools.sh`):

- **Kyutai pocket-tts** 4.0.1 w `~/.local/share/tts-pocket/venv` (Python 3.12 przez `uv`, `torch` CPU),
- polski fine-tune `shefowl/pocket-tts-polish-6l` (109,5 M, dystylacja 24→6 warstw, klonowanie głosu z 8,5-sekundowego `reference.wav`, WER 8,5% wg karty),
- skrypt `~/.local/share/memphis/tts-pocket/gen.py`: ładuje model RAZ, generuje listę `jobs.json` = `[{id, text}]` do `tts/<id>.wav`,
- `POCKET_TTS_QUANT=1` → **SIGILL** na tym CPU (int8), używaj `0`; stan głosu cache'owany w `voice-state.pt`,
- zmierzone: RTF ≈ 18–19 na 4 rdzeniach bez AVX-512 (13,4 s mowy ≈ 4 min). Planuj 30–40 min na 2 min filmu i puszczaj w tle.

Zasady:

- **jedno zdanie = jeden job**. Model gubi koniec długich zdań; osobne pliki dają kontrolę nad pauzami.
- **Liczby w mowie słownie** (`pl_num`: „dziesięć tysięcy sto pięćdziesiąt"), a na ekranie cyframi — TTS czyta cyfry nierówno.
- po sklejeniu: przytnij ciszę (próg 0,012), dodaj fade 10 ms na brzegach, pauzy ustawiaj sam (LEAD 0,65 s, GAP 0,42 s, TRAIL 1,05 s).
- **bramka**: `verify-speech.py jobs.json tts/` — whisper (127.0.0.1:9000) odsłuchuje każdą linię; `< 0,80` podobieństwa = MISHEARD, przeregeneruj linię albo przepisz zdanie.
- **z czym pocket-tts sobie nie radzi (zmierzone)**: jednosylabowe hasło po kropce („Liczby.” → whisper usłyszał „bidźmy”) i krótkie wyliczenia z dwukropkiem („Decyzji: sześćset czterdzieści.” → „that s easy”). Pełne zdania z czasownikiem („Teraz liczby.”, „Zapisanych decyzji jest sześćset czterdzieści.”) przechodzą. Po MISHEARD przepisz zdanie, nie tylko przegeneruj — ta sama treść w tym samym kształcie zwykle wraca tak samo.
- **napisy zsynchronizowane z mową za darmo**: jedno zdanie = jeden plik TTS, więc wejście linii na ekranie = początek jej pliku (LEAD + suma długości poprzednich). Jeśli scena ma jeden zbiorczy TTS, wyznacz wejścia z energii audio: RMS w oknach 20 ms, próg `max(0.008, 0.12*percentile(rms,80))`, pauza >= 0,16 s zamyka segment, start linii przyciągnięty do najbliższego startu segmentu w promieniu 0,7 s.

## Muzyka

Nie syntezuj podkładu z `numpy` (v1–v3 tak robiły — sine + arpeggio). Zagraj partyturę:

- **fluidsynth 2.4.8** + **FluidR3_GM.sf2** wyciągnięte z debów Ubuntu do `~/.local/opt/audio/root` (`apt-get download` + `dpkg -x`, zero sudo), `LD_LIBRARY_PATH` na `root/usr/lib/x86_64-linux-gnu`.
- **`music-fluidsynth.py <out.mid> <out.wav> <seconds>`** — komponuje MIDI (mido) i renderuje: warstwy wchodzą z czasem (pady → bas → arpeggio pizzicato → smyczki), reverb/chór wbudowane w syntezator.
- miks w ffmpegu: muzyka +6 dB, `afade in/out`, **`sidechaincompress` z głosem jako kluczem** (threshold 0.02, ratio 7, attack 20 ms, release 420 ms), `amix weights 1 0.9`, `alimiter 0.95`.
- **głos przed miksem**: `highpass=f=85,acompressor=threshold=-18dB:ratio=3:attack=5:release=140,equalizer=f=3200:t=q:w=1.2:g=2.5,loudnorm=I=-15:TP=-1.5:LRA=11`. Kontrola: `ffmpeg -i film -af volumedetect -f null -` → `mean_volume` ≈ −15 dB.
- **`asplit` obowiązkowo**, gdy głos idzie i do `sidechaincompress`, i do `amix`: `[vz]asplit=2[voz][sc]`. Bez tego ffmpeg przerywa: `Stream specifier 'voz' matches no streams` (zmierzone 27.12.2026).
- tonacja molowa, tempo ≈ 92 BPM, 4 warstwy, żadnych ostrych perkusji pod mową.

## Dyscyplina ruchu (jitter budget)

Zmierzone 27.12.2026: film v2 „strasznie trząsł się" wobec v1. Przyczyna: **losowe przesunięcie tekstu ±2 px na każdej klatce** + **glitch nakładany na gotową klatkę razem z tekstem** + **ruchome pasy ostrzegawcze** + ffmpeg `noise=...:allf=t+u`.

- **Tekst nie ma prawa się ruszać.** Zero `randrange` przy `paste`. Pozycja = stała liczba z layoutu.
- **Ruch to easing, nie drgawka.** `e = 1-(1-x)^3`, wejście alfy 0,4–0,65 s; linie już pokazane zostają na ekranie i tylko ciemnieją (alpha 13/20).
- **Glitch tylko na tle, nigdy na tekście.** Przesuwaj wycinki tła PRZED narysowaniem napisów; tylko w 2–5 pierwszych klatkach sceny.
- **Żadnych ruchomych pasów i tickerów.** Fakt na dole = statyczny tekst.
- **Siatka tła może dryfować** (2–8 px/s) — to ruch, nie drgawka.
- **Scanlines statyczne**, vignette stałe, ziarno z 4 stałych płytek zmienianych co 3 klatki (amplituda 2–3), filtr `noise` wyrzucony.
- **Bramka**: `verify-motion.py <film>` (cały film) — **mediana** różnicy klatek `<= 1.5`, `p95 <= 6.0`. Wycinek: `--start 40 --seconds 8`.
  Kalibracja (320x180, gray): `memphis-reklama-v2.mp4` median 5.35 / p95 8.52 → TOO SHAKY; `v3-A` 0.10 / 0.64 → OK; `v3-B` 0.06 / 0.69 → OK.
  Pierwsza wersja bramki patrzyła tylko na `p95` z progiem 8.0 i **przepuściła v2 jako MOTION OK** (5.35 mediany!). Mediana jest bramką — film trzęsący się na każdej klatce ma wysoką medianę; p95 łapie tylko serie skoków.

## Bramka integralności pliku (dodane 27.12.2026)

`ffprobe` i dekoder do rawvideo **przechodzą na uszkodzonym pliku** — v5-B po jednym z renderów miał 16166 błędów H.264, a ffprobe podał duration 163,75 s, a verify-motion zdekodował 3930 klatek i powiedział MOTION OK. Uszkodzenie wyszło dopiero przy pełnym dekodzie z `-v error`:

```bash
n=$(ffmpeg -v error -i film.mp4 -f null - 2>&1 | wc -l); [ "$n" = 0 ] || echo "CORRUPT ($n)"
```

Po każdym renderze: ta liczba ma być 0. Jeśli nie — renderuj ponownie (drugi przebieg dał identyczny rozmiar pliku i tym razem 0 błędów, więc to nie deterministyczny bug enkodera, tylko zdarzenie zapisu).

## Cięcia i hierarchia

- **Przejście sceny:** 0.18 s wejścia z przyciemnienia (0.55→1.0), 0.22 s wyjścia do czerni; film kończy się 0.8 s fade-out. Tanie, a czyta się jak montaż.
- **Jedna kreska akcentu** (64x3 px, rośnie w 0.45 s) nad blokiem tekstu — oznacza „tu zaczyna się nowa myśl" bez ozdabiania każdej linii.
- **Kontrast:** tekst `#E8ECF0` na tle o jasności 10–16, bez wzoru za tekstem; siatka tła dryfuje 3–8 px/s poza strefą tekstu.

## Praca obok równoległej sesji

Zmierzone 27.12.2026: dwie powierzchnie (TUI i Telegram) budowały tego samego dnia film o tej samej nazwie w `~/memphis/work/av-v4` — powstały `copy.py`, `jobs.json`, `memphis-v4.mp4`, a `claims.json` jednej strony nadpisał ledger drugiej. Ta sama sytuacja zdarzyła się z tym `SKILL.md` (nadpisany w trakcie edycji).

- Buduj w podkatalogu powierzchni: `work/<film>/tui/`, `work/<film>/telegram/`.
- Przed renderem: `ls -la` katalogu i `pgrep -af python3`. Ktoś inny pracuje? Zmień nazwę pliku, nie kasuj cudzego.
- Edytując wspólny plik (skill, skrypt), przeczytaj go ponownie tuż przed zapisem — jeśli `Wersja:` się zmieniła, merguj, nie nadpisuj.

## Copywriting (poziom matury)

- Zdanie = jedna myśl. Maks. ~12 słów na linijkę.
- Bez żargonu, bez „synergii", „ekosystemu", „rewolucji", bez sloganów wielkimi literami na cały ekran.
- **Bez odniesień do popkultury, gier i marek**, jeśli film nie jest o nich. Odniesienie do Cyberpunka/Johnny'ego Silverhanda wyleciało 27.12.2026 — brzmiało jak zapożyczona poza, nie jak treść.
- Konkret zamiast przymiotnika: „634 decyzji", nie „imponująca liczba decyzji".
- Każde „nie" i każde „zero" ma mieć zakres: nie „zero telemetrii", a „lokalny dziennik, zero wysyłki".
- Fakty mówione i fakty na ekranie muszą być **te same** (sprawdza `claims.json`).
- Jedna scena = jedno zdanie o sobie, jedno o operatorze, jedno o granicy.
- Nie obiecuj, że będzie dobrze — powiedz, co jest sprawdzalne.

## Czego NIE robić (zmierzone 27.12.2026)

| Błąd | Co było | Prawda |
|---|---|---|
| liczba z wygodnego `find` zamiast kanonicznego narzędzia | 9 129 bloków / 11 łańcuchów | `memphis chain verify`: 10 150 / 14 |
| policzona inna populacja niż nazwana | „542 pliki testów" (`ls tests/unit`) | 769 plików `*.test.*` (`git ls-files`) |
| absolut bez zakresu | „zero telemetrii" | grep SDK w `src` = 0; lokalny JSONL istnieje |
| liczba sprzed godziny | 1 472 commity / 627 decyzji | mierz przed renderem, zamroź `built_at` |
| pomiar z API niedostępny | „cztery wymagane bramki" | kotwica w `tests/ops/branch-protection-ruleset-contract.test.ts`; `gh api` dawał 401 |
| losowy tekst + glitch na tekście | v2 trząsł się na każdym napisie | tekst nieruchomy, glitch tylko na tle |
| podkład z numpy | v1–v3 sine + arpeggio | MIDI → fluidsynth + SoundFont |
| głos piper medium | brzmiał jak zabawka | pocket-tts polish (klonowanie głosu) |

## Odruch autokorekty

- `DRIFT` = film jest stary. Nie tłumacz — zmierz ponownie i renderuj.
- `UNANCHORED` = komenda nie działa albo daje pustkę. Napraw komendę albo usuń zdanie.
- `CORRUPT` = pełny dekod ma błędy. Nie ufaj `ffprobe` ani MOTION OK na takim pliku — renderuj ponownie.
- `TOO SHAKY` = coś drga. Szukaj `randrange`, glitchu na klatce z tekstem, ruchomego tekstu.
- `MISHEARD` = TTS się zaciął. Przegeneruj tę jedną linię (niższa temperatura, inny `reference.wav`) albo przepisz zdanie.
- Liczby, które rosną podczas pracy (decyzje, commity), mierz **bezpośrednio przed** renderem; decyzję zapisz **przed** pomiarem.
- Dwie wersje stylu = jedno copy, dwa zestawy parametrów (A/B). Nie zmieniaj tekstu między A i B.
- Po nieudanym `pkill -f <wzorzec>` pamiętaj: wzorzec w linii poleceń zabija własną powłokę. Pisz skrypt do pliku.

## Granice

- Nie publikuje, nie uploaduje, nie tyka `sudo`/usług.
- Nie ocenia prawdziwości twierdzeń spoza pomiaru (opinia w filmie = oznacz jako opinię).

## Sidecar contract

- **Sidecar writes:** `~/memphis/work/<film>/` (claims.json, jobs.json, tts/*.wav, out.mid, out.wav, film.mp4), `~/.local/share/memphis/tts-pocket/voice-state.pt`
- **Audit target:** `~/memphis/work/<film>/claims.json`
