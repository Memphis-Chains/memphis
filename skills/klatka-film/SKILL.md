# klatka-film

**Wersja:** 1.1 (2026-12-30) · **Tier:** 0
**Pliki:** `SKILL.md`, `manifest.json`
**Wzorce:** „Dalej." (84 s, 29.12) — `~/Videos/Memphis/Dalej/`; „STOPNIE."
(58 s, 30.12, raymarching + lektor) — `~/Videos/Memphis/Stopien.Ol2fDN2t/`.

## Cel

Film, w którym **każda klatka jest liczona na GPU** (moderngl + EGL, bez okna),
**dźwięk jest syntezowany w numpy/scipy** (zero sampli), a **jedna tablica
`book`** rządzi czasem napisów, tekstem na ekranie i plikiem SRT. Master to
jeden ffmpeg; wersja na Dysk Google to dwa przebiegi x264 pod 100 MB.

To inny format niż `self-correcting-video` (tam: typografia + claims ledger).
Tu: pejzaż 3D, cząstki, arkusz tekstu — narracja bez lektora.

## Kiedy używać

- „zrób film / wideo / spot", gdy ma być autorski, bez nagrań i stocku.
- gdy obraz ma być **ruchomy, ale nie trzęsący** (kamera w shaderze, tekst nieruchomy).
- gdy jest 84 s albo mniej i musi wejść w jeden plik < 100 MB na Drive.

## Krok 1 — katalog i venv

```sh
BASE=$(mktemp -d "$HOME/Videos/Memphis/Klatka.XXXXXXXX"); echo "$BASE"
mkdir -p "$BASE"/project "$BASE"/render "$BASE"/sound "$BASE"/review
python3 -m venv --system-site-packages "$BASE/tools"
"$BASE/tools/bin/pip" install moderngl scipy   # PIL i numpy są systemowe
```

Systemowy python3 (3.14) ma numpy + PIL, **nie ma scipy** i **nie ma moderngl** —
stąd venv. GPU w tym hoście: GTX 960, 4 GB; `create_standalone_context(backend="egl")`
działa bez X (ostrzeżenia `libEGL ... DRI3` w logu są nieszkodliwe).

## Krok 2 — `project/visual.py` (obraz)

Stałe: `W=1920, H=1080, FPS=24`. Szkielet:

1. `ctx = gl.create_standalone_context(backend="egl", device_index=0)`.
2. Programy-quady: `sky` (tło sceny, `s` = numer scenariusza, `t` = czas),
   `blur` + `finish` (bloom z 5 mipów 3/7/16/36/64, tonemap, winieta, ziarno
   z 4 stałych płytek co 3 klatki, scanlines `arr[::3]`), `surface` (mesh),
   `line` (instancjonowane linie, `gl_VertexID%6` → quad), `dots`
   (GL_POINTS z rozmiarem/odległością w shaderze), `panel` (podświetlany arkusz
   tekstu w 3D).
3. Sceny: `terrain()` (siatka 590×524 + 138 tys. świerków), `blueprint()` (dom
   z linii), `archive()` (101 kart), `hearth()`, `field(n, kind)` (5 chmur
   cząstek: 3.8k / 29k / 144k / 97k / 43k).
4. Typografia: `makeink(id, tag, text, xy, size, italic)` rysuje warstwę RGBA
   PIL 1920×1080 (tag małyżółty, `|` dzieli wiersze, drugi wiersz może być
   kursywą), `bits[id]=imageTex(p)`. Tekst na ekranie jest **nieruchomy** poza
   `shift` wjazdu w `finish` (`op`, `shift` z krzywej `curve(a,b,t)`).
5. `book = [(t_in, t_out, ink_id, srt_text), ...]` — jedyne źródło czasu.
   `render(t)` ma bloki `if t < ...` dla scen (84 s = 11 scen w „Dalej."),
   klamruje `fade`, `flash`, `dark`, `cut`, `film`, woła `combine(t, bits[key], ...)`.
6. `__main__`:
   - `python visual.py all` → zapisuje `../<Tytuł>.srt` z `book` i **strumieniuje**
     surowe RGB `84*24` klatek na stdout;
   - `python visual.py 4.5 18.35 …` → `review/t0045.jpg` itd. (podgląd klatek).

## Krok 3 — render na GPU

```sh
cd "$BASE"
./tools/bin/python project/visual.py all 2> render/scene.log |
ffmpeg -loglevel warning -nostdin -hide_banner -n \
  -f rawvideo -video_size 1920x1080 -framerate 24 -pixel_format rgb24 -i - \
  -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" \
  -color_primaries bt709 -colorspace bt709 -color_trc bt709 -an \
  -c:v libx264 -preset veryfast -crf 16.4 -threads 4 -movflags +faststart \
  render/film.mp4 2> render/ff.log
```

Zmierzone 29.12: 2016 klatek w ~140 s na GTX 960 (log `scene.log`: 0→1920
w 138 s), film.mp4 ≈ 443–463 MB. Drugi wariant 720p:

```sh
ffmpeg -i render/film.mp4 -vf 'scale=1280:720:flags=lanczos' \
  -colorspace bt709 -color_trc bt709 -color_primaries bt709 \
  -c:v libx264 -preset veryfast -crf 20 -maxrate 6200k -bufsize 7500k \
  -threads 3 -movflags +faststart render/mobile.mp4
```

## Krok 4 — `project/sonic.py` (dźwięk)

Synteza numpy/scipy, 48 kHz stereo, `T` = długość filmu: `clock`, `zero`,
`place(at, x, pan)`, `rod` (modalny pręt: 7 cząstek), `hum`, `swish`,
`beam`, `push`, `keypress`, `bed` (szumy), na końcu dwa pogłosy
`oaconvolve` (długi `room` 3.9 s i krótki `dry` 0.54 s), `tanh`, zapis
`../sound/architecture.wav` (16 MB, peak ~0.857). Zero sampli zewnętrznych.
Czas: rzędu minut (jeden proces, scipy).

## Krok 5 — master i cover

`project/master.sh` (uruchamiać z `$BASE`): dla 1080 i 720 bierze
`render/film.mp4|render/mobile.mp4` + `sound/architecture.wav` + `<Tytuł>.srt`:

```
-map 0:v:0 -map 1:a:0 -map 2:s:0 -c:v copy -c:a aac -b:a 256k -ar 48000
-af 'volume=-1.6dB' -c:s mov_text -metadata:s:s:0 language=pol
-disposition:s:0 0 -movflags +faststart -t 84 "Memphis-<Tytuł>...-<size>p.mp4"
```

`project/cover.py` importuje `visual.py` (to ten sam proces co render),
podmienia `bits['B2']` na plakat (PIL) i zapisuje ramkę `render(18.35)` jako
`../Memphis-<Tytuł>.jpg` (quality=96). `Obejrzyj.html` to strona z `<video>`
i linkiem do 720p + plakatu.

## Krok 6 — wersja na Drive (< 100 MB) i weryfikacja

Dwa przebiegi x264 (preset fast, `-b:v 9150k`), audio i napisy kopiowane
(`-c:a copy -c:s copy -map_metadata 0 -movflags +faststart -t 84`) →
`Memphis-<Tytuł>-1080p-Drive.mp4` ≈ 98,9 MB. Bramki, wszystkie zmierzone:

- `ffprobe`: strumienie v=1920×1080 24 fps h264, a=aac 48 k, s=mov_text;
  `nb_frames` 2016; `duration` 84.0.
- **pełny dekod**: `ffmpeg -v error -xerror -i plik -f null - | wc -l` = 0
  linii. (`ffprobe` i podgląd przechodzą przez uszkodzony plik — v5-B miał
  16166 błędów H.264 przy poprawnym `ffprobe`.)
- `streamhash` audio i napisów: `-map 0:a -c:a copy -map 0:s -c:s copy -f
  streamhash -hash sha256 -` — identyczne między 1080p i Drive.
- głośność: `-af volumedetect` → mean ≈ −16,7 dB, max ≈ −1.2 dB.
- podgląd: `visual.py <czasy>` → `review/*.jpg`, oraz player-test (WebKitGTK,
  `WebKit2.WebView` w Pythonie: ładuje `Obejrzyj.html`, czyta `duration`,
  `videoWidth`, `readyState`).

## Zasady copy (z „Dalej.")

- Jedna myśl na wiersz, ≤ ~12 słów; bez żargonu i sloganów; bez odniesień
  popkulturowych, jeśli film nie jest o nich.
- Liczba na ekranie cyframi, w mowie (gdy byłby lektor) słowami; stałe
  (wersja, bloki, dzień) mierzone w dniu renderu i zamrożone w `book`.
- Każdy kadr z tekstem ma tag sekcji (`01 / ZAWOJA`, `03 / PAMIĘĆ`).

## Czego nie robić

- Nie renderuj drugi raz tego samego pliku bez `rm render/film.mp4` — ffmpeg
  z `-n` odmówi po cichu (exit 1), log zostanie pusty.
- Nie zmieniaj `book` bez zmiany bloków `t < …` w `render(t)` — tekst i scena
  rozjadą się.
- Nie wstawiaj liczb w tekst bez pomiaru (patrz `self-correcting-video`:
  `verify-claims.sh`), jeśli film ma być fact-checkowany — `klatka-film` nie ma
  ledgera claims, więc liczby w `book` ustal sam przed renderem.
- Nie licz na `folderView`/aktualizację `Obejrzyj.html` po zmianie nazwy —
  podmień linki.

## Sidecar contract

- **Sidecar writes:** `~/Videos/Memphis/Klatka.XXXXXXXX/` (project, render, sound, review, tools), `~/Videos/Memphis/<Tytuł>/` (mp4, srt, jpg, Obejrzyj.html)
- **Audit target:** none — film nie pisze do łańcuchów Memphis.


## Format 57–58 s (wersja 1.1)

Krótki film = 57,0–58,0 s → **1368–1392 klatki** przy 24 fps. Trzymaj `T = 58.0`
w visual.py i `-t 58` w master.sh. Szablon, który się sprawdził (STOPNIE):

| s | beat | co ma być |
|---|---|---|
| 0–4 | hook | jedna linia, która nazywa temat; obraz już trzyma wzrok |
| 4–14 | czym to jest | definicja + 1 liczba; kamera pokazuje przedmiot |
| 14–30 | co to robi | trzy przykłady i konkretne liczby (czym się stało) |
| 30–44 | zwrot | reguła/warunek; tu jest ciemniejszy kolor i mocniejsze cięcie |
| 44–52 | puenta | zdanie, które ma zostać w głowie |
| 52–58 | karta | tytuł + strona + data, w tle rozbrzmiewa akord |

Oś czasu buduje `timing.py`, nie `visual.py`: czyta długości wavów (po trymowaniu),
skaluje odstępy tak, żeby mowa kończyła się ~53,5 s i zostawiała ~4 s na kartę
(`end_card`). `S = {id: start}`, `D = {id: dur}` idą do visual.py, sonic.py i mix.py —
żadnych magicznych stałych w trzech miejscach.

## Lektor (pocket-tts) + timing + mix

1. `project/jobs.json` — **jedno zdanie = jeden job** (ids `vNN`), bo pocket-tts gubi
   końcówki długich zdań. 20–22 krótkich linii = 35–40 s mowy.
2. Generacja: `POCKET_TTS_QUANT=0 ~/.local/share/tts-pocket/venv/bin/python \
   ~/.local/share/memphis/tts-pocket/gen.py project/jobs.json vo/`
   (model: `hf://shefowl/pocket-tts-polish-6l`, głos z `reference.wav` + cache
   `voice-state.pt`; RTF 15–90 zależnie od obciążenia hosta — puszczaj w tle,
   `vo/tts.log` po linii na job; wznawialne, gotowe wavy są pomijane).
3. **Trymowanie**: pocket-tts daje ~0,5 s ciszy z przodu i ~0,45 s z tyłu. `timing.py`
   mierzy `|d| > 0.015`, zapisuje `t0` i `dur` (plus 30/70 ms marginesu). Bez tego
   22 linie = 20 s samej ciszy i film nie ma szans zmieścić się w 58 s.
4. `timing.py` → `timing.json` (start, dur, t0, `end_card`, `gap_scale`).
5. `mix.py` — resample 24 k → 48 k (`resample_poly`), wysokoprzepust 70 Hz,
   `tanh` 1.6, peak 0.88; muzyka dostaje **ducking** z obwiedni głosu (80 ms
   smoothing, 1 − 0,72·env) i mnożnik 0.55; sum → `sound/final.wav`.
6. Weryfikacja: `verify-speech.py` z `self-correcting-video` do round-tripu Whisper
   (http://127.0.0.1:9000/inference, POST raw wav; zwraca `{"text": ...}`) i na koniec
   `ffprobe`/`volumedetect` z mastera.

## Zabawki do filmów na tej maszynie (30.12.2026)

| narzędzie | gdzie | co daje |
|---|---|---|
| ffmpeg 8.0.1 / ffprobe | /usr/bin | 558 filtrów, libx264, mov_text, x265, libx265, aac |
| moderngl 5.13 + EGL | `$BASE/tools` (venv) | shadery 330 na GTX 960 bez X (`device_index=0`) |
| numpy / PIL 12 / scipy 1.18 | venv (--system-site-packages) | PIL ink, gaussian, signal, wavfile |
| fluidsynth 2.4.8 + FluidR3_GM.sf2 | `~/.local/opt/audio/root/…` | instrumenty, MIDI → wav (LD_LIBRARY_PATH!) |
| Piper TTS (gosia, darkman) | `:5500/api/tts?voice=…` (POST tekst) | lektor awaryjny, ~2 s/zdanie, średnia jakość |
| Whisper (small) | `:9000/inference` (POST wav) | round-trip mowy, weryfikacja |
| pocket-tts (polish-6l) | `~/.local/share/tts-pocket/venv` | najlepszy polski głos, RTF 15–90 |
| torch 2.16 (CPU/CUDA) | ten venv | — |
| fonty | `lato/`, `noto/NotoSerifDisplay-*`, `dejavu/DejaVuSansMono*` | Lato Black, Noto Serif Display (Bold/Italic), DejaVu Mono (zwykły + Bold) |
| xdotool + Xvfb | `~/.local/share/memphis-desktop/sdk/usr/bin` | testy okna/gui (nie do filmu) |

Czego nie ma bez instalacji: blender, manim, sox, imagemagick — nie były potrzebne;
ffmpeg + PIL + moderngl + numpy/scipy pokrywają wszystko.

## Raymarching (STOPNIE) — przepis i pułapki

- Fullscreen: `ctx.vertex_array(prog, [])` + vertex shader
  `uv = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(uv*2.-1.,0.,1.)`
  (3 wierzchołki, indeksy 0..2; `<<1` a nie `>>1`!). Render `vertices=3`.
- SDF schodów: 4 boxy `center=(0, .22+.44i, .70+1.40i)`, `half=(3.4, .22, .70)`;
  `cut` (0..4) mówi, ile stopni istnieje — „odebranie stopnia" to `cut-=1`.
- `map()` zwraca `vec2(d, id)`; pętla 110 iteracji, próg `0.0009 + 0.0006*tt`;
  normalne z 6 wywołań `map` (central differences).
- Shading „Tron": ciemna płyta + krawędzie: `rim = exp(-edge*edge*260)` (ostra),
  `wrim = exp(-edge*edge*22)` (szeroka poświata), `topness = smoothstep(.35,.65,n.y)`,
  highlight `Hh` mnoży krawędź ×(1.6+4·Hh) i top ×0.55·Hh².
- Post: 1/8 downscale → gaussian → ×1.55 bloom; `1-exp(-x*1.85)` (bez gamma!),
  winieta, scanlines co 3. wiersz, ziarno 4 płytki.
- **Pułapki (wszystkie złapane na żywo):**
  - `prog['t']` → KeyError, jeśli uniform `t` nie jest użyty w FS: kompilator go usuwa.
    Użyj go (np. `sin(t*1.6+…)` oddech).
  - Zapomnisz `prog['res'].value = (W,H)` → `res.x/res.y = 0/0 = NaN` w promieniach i
    **żaden ray nie trafia** (kadr = samo tło).
  - Gamma 1/2.2 po `1-exp` rozjaśnia cienie do szarości; w tym pipeline pracujesz
    wprost na tonemapie (bez gamma), inaczej czarne tło staje się mleczne.
  - Kadr „z frontu" chowa dolne stopnie za wyższymi; highlight kroku 0–2 musi być
    widziany z boku/z góry (`(9.5,3.2,2.6) → (0,.9,2.8)`).
  - `fbo.read(components=3, dtype='f4')` daje wiersze od dołu → `[::-1]`.

## Wariant: obraz w Blood (v1.2, 31.12.2026)

Zamiast moderngl/PIL obraz może rysować **Blood 0.0.28** (program `main.blood`
w `project/blood/`): bufor rgb24 (`Vec<u8>`), tło z liniami skanowania i winietą
zrobione raz w `build_base()`, `rect_mix` z alfą, renderer tekstu 8×16 z tabelą
glifów ASCII + polskie znaki (`font_*.fnt`, wypiekane raz z DejaVuSansMono 13 px),
sceny z blokami `if beat == n`, liczniki i pasek postępu. Klatki lecą na stdout
tak samo jak z `visual.py` — reszta pipeline'u (ffmpeg, master, SRT, bramki) bez zmian.

- **Tabela czasu:** `timing.py` pisze `timing.json` ORAZ `blood/book.tsv`
  (`id\tstart\tdur\tsub`); Blood czyta TSV, nie JSON — mniej kodu, zero zależności.
  SRT też pisze Blood (`memphis-bfilm-style: <bin> <dir> srt <path>`) z tej samej tabeli.
- **Wewnętrzne cisze:** pocket-tts wstawia 1–2 s przerwy między zdaniami w jednym
  jobie (v03 2,18 s, v09 1,50 s, v08 1,12 s, v05 1,07 s). `timing.py` tnie wav na
  kawałki (`pieces`) i ściska przerwy > 0,35 s do 0,22 s; `mix.py` skleja kawałki.
  Bez tego 47,4 s mowy nie wchodzi w 58 s z odstępami; z tym wchodzi 43,6 s.
- **Twarde indeksy w Blood:** nie numeruj `b.lines[11]`; miej `line_i(b, "v12")`
  po id — dodanie linii (v12b) nie przesuwa scen.
- **Wydajność:** 1392 klatki 1920×1080: `base.clone()` (memcpy) na klatkę, nie
  pętla po pikselach tła; Blood pisze 8,6 GB rgb24; razem z x264 veryfast crf 16.4
  **36,8 s** na i3-2120 (4 wątki). Płaskie kolory: 1080p = 3,2 MB.
- **Składnia Blood, na której się potknąłem:** `let mut` nie istnieje; literał bez
  typu w `x += 1` → `let x: u64 = 0`; brak prelude'owego `min` → `std.num.min`;
  `std.text.push_u64(mut s, v)` wymaga `mut` w wywołaniu i `mut s: str` w parametrze;
  `.to_owned()` tylko na `view str` (na `str` jest `.clone()`); `parse_u64` dodaje
  `std.Overflow` do `fails`; `Option` nie ma `?` w asercie (`?? 9999`); glify `.bin`
  w repo są ignorowane przez root `.gitignore` → fonty jako `.fnt`.

Przykład: `~/Videos/Memphis/OSobie.T35aWQW8/` → `Memphis-OSobie-1080p.mp4`,
źródła w `~/memphis/tools/blood-film-osobie/` (README z liczbami i bramkami).
