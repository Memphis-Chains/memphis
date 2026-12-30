# klatka-film

**Wersja:** 1.0 (2026-12-30) · **Tier:** 0
**Pliki:** `SKILL.md`, `manifest.json`
**Wzorzec:** film „Dalej." (84 s, 1920×1080, 24 fps) z 29.12.2026 —
katalog roboczy `~/Videos/Memphis/Klatka.*`, wynik `~/Videos/Memphis/Dalej/`.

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
