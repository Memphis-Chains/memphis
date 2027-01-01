---
name: memphis-build-blood
description: Budowanie i diagnoza pakietów Blood w Memphis oraz opieka nad forkiem Memphis-Chains/blood. Użyj przy zmianach w plikach .blood, próbie B0, kompilacji GTK, aktualizacji kompilatora lub kontroli upstreamu.
---

# Budowanie Memphis w Blood

Pracuj w katalogu głównym właściwego checkoutu Memphis. Za każdym razem zacznij od odczytania początku aktualnego kodu. Uruchom `bash skills/memphis-build-blood/scripts/build.sh core read`, podstawiając właściwy cel. Przeczytaj wypisany manifest, początek punktu wejścia i skryptu budowy, a przed poprawką także pierwsze linie zmienianego modułu. Sprawdź przestrzeń nazw, efekty, FFI i bieżące zmiany w Git. W razie rozbieżności kieruj się lokalnymi źródłami.

| Cel | Pakiet | Co sprawdzić |
| --- | --- | --- |
| `core` | `engine/blood` | Pakiet `core/` bez urządzeń, wejście w `main.blood`, host testowy Linuksa w `p2.blood`. |
| `gtk` | `apps/memphis-blood` | GTK 3, Clang i symbole `desk_*`. Skrypt pakietu przekazuje ścieżki SDK do kompilatora przez wrapper. |
| `chains` | `tools/blood-chains` | Skaner sprawdza strukturę. Do walidacji skrótów używaj weryfikatora 1.x. |
| `film` lub `osobie` | `tools/blood-film` lub `tools/blood-film-osobie/blood` | Sama kompilacja programu bez renderowania. Pakiet `osobie` nie ma jeszcze testów. Raportuj ten brak osobno. |

Po odczycie zastąp `read` przez `build`. Skrypt powtarza odczyt przed kompilacją, sprawdza HALT, wykonuje check, lint, test i build oraz wypisuje ścieżkę wyniku. Dla rdzenia porównuje też historie z Pythonem. `core b0` dodatkowo sprawdza na Linuksie profil syntetyczny, odmowy P2 przed połączeniem z magazynem oraz graf wywołań z czterema mutacjami w katalogu tymczasowym. P3 porównuje osobną bibliotekę Rust z Blood, testuje PULSE i mierzy wykrycie trzech celowych błędów w obu językach. Pełny przebieg potrzebuje Cargo, pakietów z blokady `tools/blood-core/rust-control/Cargo.lock`, gotowego `crates/memphis-napi/index.node`, tsx i lokalnego środowiska do testów. Samą próbę P3 wykonasz przez `python3 -Bu tools/blood-core/p3.py engine/blood/memphis --mutations` z opcją `--offline`, gdy Cargo ma już zależności. Przy błędzie przerwij ten przebieg i diagnozuj pierwsze nieudane polecenie. Poprzedni plik wykonywalny może wciąż istnieć.

W `core b0` P4 sprawdza syntetyczną kopię SQLite z WAL, FTS5 i podpisami 1.x. Wymaga Pythona 3.11+ z FTS5 i zależności Cargo z `tools/blood-core/signature-probe/Cargo.lock`. Sam test wykonasz przez `python3 -Bu tools/blood-core/p4.py engine/blood/memphis`. Lokalnie dodaj `--reference` dla porównania z migracjami, wyszukiwaniem TypeScript i NAPI w trybie ścisłym. Ścieżka `--profile-copy` jest oddzielną próbą na zlecenie operatora, poza budową, audytem forka i CI. Do bsqlite przekazuj wyłącznie jednorazowe dane syntetyczne.

W P5 skrypt P3 porównuje także próg powrotu w obu bibliotekach. Polecenie `engine/blood/memphis p5 < tools/blood-core/example.p5` odtwarza historię z progiem 35%. Porównaj stan z `python3 -B tools/blood-core/recover.py --v2 < tools/blood-core/example.p5`. Testy księgowania nie dostarczają rozliczeń modelu. Pełny pomiar 5+5 powtórz osobno według `docs/plans/memphis-2.0/P5.md` z przypiętym Blood 0.0.30. Zapisz model CPU, widoczne rdzenie, pamięć, wersję Clang i sumy źródeł. Przed oceną serii z GitHub sprawdź sprzęt i zgodność projektu.

Na hoście bez AVX2 korzystaj z `blood` z PATH. Lokalny shim uruchamia kompilator pod QEMU TCG i emituje kod generic x86-64. Przy SIGILL sprawdź `command -v blood` i obsługę AVX2. Przy braku nagłówków sprawdź SDK z `build-linux.sh` oraz `BLOOD_CC`. Nie zastępuj shimu bezpośrednim wywołaniem pliku wymagającego x86-64-v3.

Podaj pakiet, wersję kompilatora, tryb wykonania i liczby testów z rozróżnieniem pamięci podręcznej. Oddziel wynik kompilacji od testu okna, dostępu do danych i wdrożenia. Kompilacja nie instaluje aplikacji, nie uruchamia skanera na profilu i nie restartuje usługi.

### Próba zapisu S1

`core b0` sprawdza też zapis 10 000 syntetycznych bloków i ponowną weryfikację w osobnym procesie. Po zbudowaniu rdzenia możesz powtórzyć samo `python3 -Bu tools/blood-core/s1.py engine/blood/memphis --reference`. Wymagany Linux, Python 3.11+, Cargo i lokalne NAPI dla porównania 1.x. Nadzorca tworzy prywatny katalog w `target/blood`, znacznik i pliki blokady. Uruchom próbę przez ten skrypt. Polecenia `s1-append` i `s1-verify` mają działać wyłącznie w katalogu nadzorcy, nigdy w profilu użytkownika. Jedynym dowodem powodzenia jest zgodność obu procesów z oddzielnym punktem kontrolnym. Zgłoś odmowy, zachowanie po niepełnym zapisie i wersję kompilatora. W [protokole S1](../../docs/plans/memphis-2.0/S1-JOURNAL.md) oddzielono czas całej partii od trwałości pojedynczej operacji.

Opcja `--recovery` dodaje do próby S1 zatrzymanie procesów, niepełny zapis i odczyt trwałego punktu kontrolnego. Jest włączona w `core b0`. Tryb lokalny `python3 -B tools/blood-core/s1_recovery.py boot` odczytuje wyłącznie wcześniej przygotowaną demonstrację w `target/blood/s1-demo`. Oddzielne `prepare` jest jednorazowe i tworzy nową podpisaną partię. Przy wyniku `reconcile` zachowaj pliki. Nigdy nie zastępuj nieznanego stanu nową partią. Żaden wynik testu nie potwierdza bieżącego zdrowia usługi.

### Kolejne partie S2

`core b0` wykonuje [próbę S2](../../docs/plans/memphis-2.0/S2-SERIES.md) na nowym profilu. Po budowie powtórz ją przez `python3 -Bu tools/blood-core/s2.py test --reference`. Trzy partie mają wspólne indeksy i połączenia skrótami. Blood sam wczytuje punkty kontrolne i potwierdzenia spoza profilu. Program Rust weryfikuje całą historię i podpisuje nowe wpisy wyłącznie w trybie przygotowania.

Zachowaną demonstrację sprawdzisz przez `python3 -B tools/blood-core/s2.py boot`. Polecenie może dokończyć wcześniej przygotowany zapis. Używa wyłącznie `target/blood/s2-demo`. Zainicjuj nową demonstrację przez `init` tylko raz. Przy `reconcile` zachowaj profil oraz katalog `witness`. Nie twórz ponownie brakującej historii. Przywrócenie obu katalogów do wspólnej starszej wersji pozostaje poza ochroną S2.

## Opieka nad forkiem Blood

Przy pracy nad Blood po odczycie źródeł sprawdź stan forka raz na sesję. Z głównego katalogu Memphis uruchom `python3 skills/memphis-build-blood/scripts/fork_status.py`. Potrzebuje Python 3.9+ i skonfigurowanego `gh`. Wykonuje wyłącznie odczyty z GitHub. Pracę lokalną można prowadzić offline z przypiętą wersją, zaznaczając brak weryfikacji zdalnej.

- `0` oznacza zgodność `dev` i stabilnych tagów wersji. Porównaj najnowsze wydanie z kandydatem B0 i z `blood --version`. To trzy osobne informacje.
- `1` oznacza nowe commity lub brakujące tagi. Sprawdź różnice, także CI, licencje i pakiety Memphisa. Przy zleconej synchronizacji sprawdź adresy repozytoriów i pochodzenie konkretnego SHA. Dla `dev` dopuszczaj tylko fast-forward do sprawdzonej rewizji `anomalyco/blood`. Dodawaj wyłącznie zweryfikowane brakujące tagi. Po operacji powtórz kontrolę.
- `2` wymaga przeglądu rozbieżności. Zachowaj historię i tagi. Własne poprawki prowadź na oddzielnej gałęzi z minimalnym testem i warunkiem usunięcia po przyjęciu przez upstream.
- `3` oznacza brak wiarygodnego wyniku. Sprawdź dostęp do GitHub bez ujawniania poświadczeń.

Zwykła kompilacja nie zmienia forka. Oddziel synchronizację źródeł od aktualizacji kompilatora, zmiany przypięcia i wdrożenia. Przy zmianie wersji porównaj B0 na obu wydaniach w osobnych katalogach, zapisz skróty artefaktów i sprawdź powrót. Dla kandydata SQLite powtórz `tools/blood-core/probe_sqlite.py`, jeśli jest dostępny w badanej rewizji.

## Sidecar contract

- **Sidecar writes:** none — powstają lokalne artefakty kompilacji, pamięć podręczna Blood i tymczasowe dane syntetyczne próby B0.
- **Audit target:** none — wyniki kompilatora i testów są wypisywane w terminalu.
