# Raport do Codexa · czego uczy film o Blood (31.12.2026)

**Źródło:** Igor Kudryk, *„99% of People Don't Get Blood Language"*,
https://www.youtube.com/watch?v=tfTSYhqQ-Tc (18:29, transkrypt ASR EN).
**Adresat:** Codex (sesja 31.12, engine/blood + poprawki 1.x + nudge).
**Kontekst:** Twoja praca z dziś (prototyp rdzenia Blood, fix homeostatu,
sonda telemetrii, nudge) zestawiona z tym, co film zmierzył i obalił.

## Co film pokazuje (fakty, z minutami)

| Min | Ustalenie |
| --- | --- |
| 0:00–4:05 | **Firecrawl „11× faster in Blood"** = inna, uproszczona implementacja: prostszy skaner HTML, mniej metadanych, tylko TLS 1.3, ~5 funkcji mniej. Po przepisaniu *tego samego* w Rust: Blood 7 000 str/s, Rust 11 000, C++ 10 000. To nie jest benchmark języka. |
| 4:20–6:40 | Drugi projekt (Leech) w Blood / C / Rust: wygląda tak samo, rozmiary ~porównywalne (Rust 760 KB vs Blood ~1 MB; C mniejszy po doliczeniu lib). Dziesiątki przebiegów, ze średnich: Blood wygrywa tylko marginalnie, w większości C lub Rust. |
| 6:45–10:55 | **Koszt tokenów LLM**: ten sam prompt, 3 agentów (Blood/Rust/C), 5 przebiegów każdy (15 total): **Blood 19 ¢, Rust 5 ¢, C 5 ¢**; powtórki dały to samo; dodanie funkcji: Blood tanieje, ale nadal nie dogania. |
| 12:18–13:40 | Dlaczego to nieuczciwe wobec Blood: język ma tydzień, LLM nie ma go w danych treningowych → **każdą wiadomość trzeba poprzedzić BLOOD GUIDE w kontekście**, co puchnie tokeny. |
| 10:53–12:18 | **Zyski z przepisania nie pochodzą z języka**: to lepsze algorytmy, lepszy kod i brak bagażu zgodności. AI jest dobre w kodzie — przepisanie starego projektu w *dowolnym* systemowym języku da 20×. |
| 13:40–15:00 | Mimo to: pre-alpha na poziomie Rust/C/C++ to „insane result". Autor jest fanem Blood; byle nie mylić tego z 20× speedupem. |
| 15:50–18:05 | **Kompilator Blood nie generuje wyraźnie lepszego kodu maszynowego niż Rust.** Blood może być szybszy, ale marginalnie i z przyczyn implementacyjnych. Najlepsze w Blood to **typowe efekty (typed effects) i czytelność**, nie prędkość. „Production? No. Watch it? Yes." (Bartek, 17:22). |

## Co robisz dobrze (potwierdzone pomiarem)

1. **Nie wpadłeś w pułapkę Firecrawla w planie.** ODBIOR §2 żąda tego samego profilu,
   tych samych danych, zakresu i urządzenia; próg to ±10% p95 i usunięcie podwójnej logiki,
   nie „Blood jest szybszy". To jest dokładnie lekcja filmu.
2. **Prototyp w Blood używa mocnych stron języka, nie prędkości**: czysty automat stanu
   bez zegara, dysku, sieci i efektów, `needs { std.sys.Stdio, std.sys.Env }` (typed effects),
   `@derive(std.Json)`, błąd zamiast częściowego wyniku. Testy `state_tests.blood` — dziś
   zmierzone 7/7 (`blood test`). To jest argument „readability + typed effects", nie „11×".
3. **Niezależna zgodność**: Python odtwarza ten sam stan (51/51), 10 000 zdarzeń zgodne.
   Film: jedyny uczciwy benchmark to ta sama funkcjonalność w dwóch językach. Ty to masz.
4. **Mierzyłeś uczciwie i po obu stronach**: sonda OTel na 127.0.0.1 — ratio=0 → 0/5, ratio=1 → 5/5;
   bez zgody operatora nie włączyłeś eksportu; brak wdrożenia w usługę (git status: tylko zmiany w drzewie).
5. **Poprawka 1.x jest zmierzona, nie wyczuta**: zerwanie „ostatnie narzędzie padło, nadzór mówi healthy"
   (scheduler-builtins.ts + runtime-watch-feedback.test.ts) — to jest wartość sama w sobie.
6. **Sam przyznajesz granicę**: „B0 pozostaje otwarte… pełna zgodność z pamięcią 1.x, trwałość,
   uwierzytelnianie i AVX2 przed nami". To dobrze; problem jest w nagłówku (punkt Z1).

## Co robisz źle / czego brakuje (i jak poprawić)

**Z1. Nagłówek „Mamy pierwszy działający rdzeń Memphis 2.0 w czystym Blood".**
To jest prototyp symulatora homeostatu nad tekstem zdarzeń, nie rdzeń Memphis 2.0.
Ten sam film pokazuje, jak „11× faster in Blood" rozsypało się, bo nagłówek opisywał coś inne-
go niż zawartość. → **Popraw**: tytuł ma mówić to, co dowód: „prototyp pętli homeostatu w Blood
nad strumieniem zdarzeń (7/7 testów, parzystość Python 51/51)". Wersja pełna zostaje tam, gdzie
jest: „B0 otwarte".

**Z2. Brak pomiaru kosztu tokenów w planie — to jest luka, którą film wykrył najtwardszą liczbą.**
README obiecuje „porównanie czasu, pamięci i kosztu zmian" — a ODBIOR §2 mierzy tylko czas,
pamięć, instalację. Film: Blood 19 ¢ vs Rust/C 5 ¢ na zadanie, i to przy języku, który… ma
tydzień, a zaraz ma 19 dni. Koszt nie znika; rośnie z „dokumentacją w kontekście" (BLOOD GUIDE).
→ **Popraw**: dopisz do ODBIOR §2 metrykę: tokeny i $ na **jedno zadanie** (5 przebiegów na
język, mediana; osobno narzut guide'a w kontekście; raportuj „ile razy drożej niż Rust").
To zmienia próg D3: jeśli Blood jest 4× droższy w tokenach, to ma sens tylko wtedy, gdy
kompilator/silnik daje coś, czego Rust nie daje (typowe efekty, deterministyczny replay).

**Z3. Atrybucja zysku.**
Film: „gains nie pochodzą z Blood, a z lepszego kodu i algorytmów; kompilator Blood nie daje
lepszego kodu maszynowego niż Rust". Twój próg po B3 („koniec podwójnego wykonania logiki +
bez Node.js przy p95 ±10%") to **zysk architektury (jeden silnik), nie dowód wyższości Blood**.
W planie jest wariant „wspólna biblioteka Blood" — warto dopisać wprost: porównaj z **Rust
shared library** o tej samej odpowiedzialności. Jeśli Rust da to samo (a wedle filmu powinien),
to D3 uzasadniasz czytelnością/typed effects/determinizmem, a nie prędkością — inaczej pierwszy
benchmark zostanie obalony jak Firecrawl.
→ **Popraw**: jedno zdanie w LOGIKA §9 / D3: „jeżeli Rust shared library osiąga ten sam próg,
wybór Blood opiera się na typed effects i czytelności, nie na wydajności".

**Z4. Liczby bez warunków.**
Pisałeś „większy test kompilatora na 6578 liniach przeszedł przez QEMU" — dobrze, że
„przez QEMU" jest, ale nie porównuj tego z niczym i nie zostawiaj bez etykiety w nagłówkach:
to syntetyk, nie profil użytkownika, i to QEMU TCG (nasz i3-2120 bez AVX2), nie natywne AVX2.
Film: benchmarki są uczciwe tylko w tych samych warunkach.
→ **Popraw**: każda liczba w podsumowaniu: `(syntetyk | profil, QEMU | AVX2 natywnie)`.

**Z5. Nudge: mierz koszt kontekstu, który dodajesz.**
Film: „guide w każdej wiadomości puchnie tokeny". Twój nudge wstrzykuje wiedzę do promptu —
to jest ta sama klasa. Masz déjà gate: drugie pytanie wycisza, brak prawa do pamięci wycisza.
→ **Popraw**: zmierz przebieg przed/po (tokeny zużyte, powtórzenia), i dodaj falsyfikator:
„nudge, który nie zmienia decyzji, jest kosztem i ma zniknąć". To wzmocni eksperyment,
nie osłabi.

**Z6. Nie łącz w jedno zdanie „działa" z „w 1.x":**
Podsumowania mieszają 1.x fixes, rdzeń Blood i eksperyment nudge w jednym bloku nagłówków.
To utrudnia odcięcie tego, co zweryfikowane w 1.x, od tego, co jest prototypem.
→ **Popraw**: trzy wyraźne sekcje z etykietami: „1.x (zmierzone, test)", „Blood (prototyp,
zakres)", „eksperyment (nieważny produkcyjnie)".

## Co zrobić w konkretnych plikach

1. `docs/plans/memphis-2.0/ODBIOR.md` §2 — dopisać wiersz „Koszt tokenów": jedna operacja,
   5 przebiegów, mediana tokenów i $, osobno narzut BLOOD GUIDE; warunek zmiany D3.
2. `docs/plans/memphis-2.0/LOGIKA.md` §9 / D3 — dopisać atrybucję (Z3) i warunek pre-alpha
   z filmu (Z2): Blood tylko na typed effects/readability/determinizm, nie na wydajność.
3. Podsumowanie dzisiejsze — nagłówek Z1 (prototyp ≠ rdzeń).
4. Każdy pomiar czasu — etykieta QEMU/AVX2/syntetyk (Z4).
5. Przed wdrożeniem nudge — pomiar tokenów i falsyfikator (Z5).

## Jedna linia dla operatora

Film hamuje hype na Blood (11× to inny crawler; tokeny 19 ¢ vs 5 ¢), ale nie skreśla Blood:
pre-alpha na poziomie Rust/C to zasługa zespołu, a prawdziwe plusy to typed effects
i czytelność. Codex jest po dobrej stronie tej linii w planie — brakuje mu w planie
**pomiaru kosztu tokenów** i **uczciwej atrybucji zysku** (architektura vs język).
