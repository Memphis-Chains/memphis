# Memphis · odbiór lokalny z 30 grudnia 2026

Ten raport opisuje poranną kompilację. [Późniejszy odbiór Mission Control](MISSION-CONTROL-2026-12-30.md) zawiera nową sumę pliku i wyniki kolejnych prób.

**Werdykt** — poprawki do desktopu można sprawdzić lokalnie na Linuksie. Do wydania 1.16.0 brakuje prób na czystych systemach, pełnego testu awarii i pilotażu tej samej kompilacji. Nadal obowiązuje numer 1.15.0.

[Ultraplan i kryteria](ULTRAPLAN-MEMPHIS-1.16-2026-12-29.md) · [Roadmapa](MEMPHIS-DESKTOP-ROADMAP-2026-12-29.md) · [Macierz V01–V15](2026-10-12-memphis-refactor/VALIDATION.md) · [Start aplikacji](../../apps/memphis-desktop/README.md)

Punktem odniesienia był lokalny katalog roboczy ze zmianami kilku autorów, z HEAD `f9973330`. Sam commit nie odtwarza badanego kodu. W tej turze pozostawiono indeks projektu bez zmian. Nie wykonano commitu, push, PR ani publikacji strony czy paczki.

## Co wykonał Memphis z DeepSeek

Memphis przekazał przez MiniMax wybrane pliki i zadania do modelu `DeepSeek-Flash` w trybie `provider-only`. Model przygotował cztery zestawy zmian. Pierwsze zapytanie o Node wyczerpało limit odpowiedzi i zostało powtórzone w mniejszym zakresie. Codex sprawdził poprawki na kopiach, dostosował je do bieżących plików i uruchomił testy. Model nie wykonywał samodzielnie poleceń na komputerze.

| Część            | Wynik przeglądu                                                                                                                                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Python           | Przyjęto rozpoznawanie obu wersji znacznika. Uproszczono odczyt. Status rozróżnia brak rejestracji i uszkodzony znacznik.                                                                                                  |
| Rust             | Ujednolicono warunki akceptacji numeru, protokołu, kolejności ról i sposobu zgłaszania odmowy.                                                                                                                             |
| Node i launcher  | Pierwsza propozycja blokowała zwykłe uruchomienie na komputerze bez rejestracji. Poprawiona wersja przekazuje deskryptor tylko po potwierdzeniu blokady. Odmowa przerywa start przed otwarciem bazy.                       |
| Uprawnienia okna | Osobne odczyty poziomu i informacji o cofnięciu mogły pochodzić z różnych chwil. Teraz żądanie dostaje pod jedną blokadą swój limit i wspólny znacznik cofnięcia. Sprawdzanie objęło też wyświetlanie zawartości katalogu. |

## A · nadzór zapisów

**A1–A4 sprawdzone na profilach tymczasowych.** [Procedura nadzoru](../runbooks/WRITER-ADMISSION.md) opisuje sposób uruchomienia. Wersja v1 zachowuje siedem ról i wyklucza desktop. Nowa rejestracja v2 dodaje ósmą rolę `native-desktop`. Odczyt v1 nie zmienia pliku. Zwykły start bez rejestracji oraz `--version` nadal działają.

Testy objęły wywołanie Python → Node → Rust, uruchomienie bezpośrednie i z instalacji, niezgodny znacznik, brak deskryptora, mylną rolę, zamknięcie i otwarcie bramy, wyłączną blokadę podczas konserwacji oraz zwolnienie blokady po wyjściu. Po odmowie porównano bajty bazy i brak plików pomocniczych SQLite. Osobno sprawdzono wcześniejsze siedem ról na danych testowych.

**A5 pozostaje decyzją operatora.** Profil hosta nie ma znacznika, a kontrolowane katalogi miały tryb `0775`. Aktywne są zadania USB i kontroli integralności. Timer `memphis-scheduled-backup.timer` był wyłączony. Nie zmieniano jednostek, harmonogramów ani praw katalogów. Przed przejściem na v2 trzeba objąć nadzorem wszystkich zapisujących, w tym start z menu, zaplanować przerwę i sprawdzić kopię. Powrót wymaga zgodnego zestawu programów i znacznika. Test wycofania programu na osobnym profilu nie dowodzi możliwości cofnięcia migracji produkcyjnej.

## B · codzienna praca

- **B1.** Natywne sprawdzenie narzędzi potwierdziło wykonanie testowego polecenia na Tier 2 i odmowę na Tier 0. Test współbieżności z dwoma niezależnymi obiektami uprawnień potwierdził odrzucenie oczekującej akcji także po zmianie 2 → 0 → 2. Podniesienie poziomu nie rozszerza starszego żądania. Działa to w obrębie procesu dla formularzy i listy plików. Rozpoczęta operacja może się zakończyć. Podczas generowania odpowiedzi zmiana poziomu nadal jest zablokowana. Pozostaje test dwóch działających okien z rzeczywistym wykonawcą.
- **B2.** WebKit z symulowanym transportem pokazał 101 wiadomości po doładowaniu historii i po ponownym otwarciu rozmowy w tym samym oknie. Sprawdzono kolejność, brak duplikatów, zachowanie szkicu oraz przejście z DeepSeek z poziomem `max` na Ollamę bez tego ustawienia. Osobne testy SQLite objęły jednakowe czasy wpisów. Rzeczywiste okno Tauri z lokalnym silnikiem zapisało turę do tymczasowej bazy przy użyciu `local-fallback`. Próba okna nie korzystała z zewnętrznego modelu.
- **B3.** Panel udostępnia odczyty odzyskiwania, kopii, harmonogramu, budżetów, zasobów i statystyk federacji. Te statystyki nie potwierdzają połączenia. Potwierdzenia niepewnych działań pozostają w CLI i TUI. Do zaprojektowania pozostają obsługa urządzeń, podgląd skutków nowych operacji i decyzja o trwałym przechowywaniu szkiców oraz tytułów.

### Pomiar Ollamy

Jedna para pomiarów dla każdego modelu podczas prac kompilacyjnych. Czas obejmuje całą odpowiedź. Przekazano schemat narzędzia testowego, bez prośby o użycie go.

| Model              | Zimny start | Kolejne wywołanie |
| ------------------ | ----------: | ----------------: |
| `qwen2.5:0.5b`     |     5851 ms |            452 ms |
| `qwen2.5-coder:3b` |    14460 ms |            720 ms |

Wszystkie cztery odpowiedzi zawierały oczekiwane słowo i żadnego wywołania. To nie rozstrzyga jakości wykonywania narzędzi. Lokalny Bielik zgłaszał tylko `completion`, więc został pominięty. Zachowano dotychczasowe działanie silnika.

## C · kandydat na Linuksa

### C1. Kontrole źródeł i programów

| Kontrola   | Wynik                                                                                                                                                                                                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust       | 600 testów operatora i TUI, 309 pozostałych testów workspace i 24 testy Tauri. Razem **933 zaliczone**, dwa pominięte — usługa BASAL na żywo i przykład dokumentacji `ThinkStripper`.                                                                                             |
| Python     | 42 testy z włączonymi próbami przejściowych jednostek użytkownika i dwoma kompilacjami narzędzia przenoszenia rozmów. Dodatkowo 4 testy nadzoru desktopu, powtarzane po zmianie kompilacji.                                                                                       |
| TypeScript | Pierwszy przebieg Vitest, 801 plików w 2232,56 s. Zaliczone 5690 testów, 4 błędy i 5 pominiętych. Po poprawkach i osobnych próbach wszystkie 9 przypadków przeszło. Nie powtarzano całego przebiegu na końcowym drzewie.                                                          |
| Budowanie  | TypeScript skompilowany z `--noEmitOnError` do osobnego drzewa. Manifest narzędzi aktualny. Kontrola pakowania potwierdziła 6 zależności między katalogami. Prettier, ESLint i rustfmt na zmienianym zakresie bez błędów. ESLint ostrzega o starszym pliku ignorowania.           |
| Paczka npm | Z przygotowanego drzewa zbudowano lokalne archiwum bez ponownego wykonania `prepack`. Niezależny walidator `bounded-cli-distribution` zainstalował je w nowym katalogu, załadował `better-sqlite3` i sprawdził uzupełnianie Bash, pomoc oraz listę wpisów syntetycznego magazynu. |

### Wyjaśnienie błędów z Vitest

Cztery pliki z błędami i test procedury RC uruchomiono wspólnie w kopii źródeł. Przeszło **28/28** testów, w tym nowe przypadki. Tych wyników nie dodajemy do pierwszego licznika.

- Strona w źródłach wciąż wskazywała 1.14.2. Zsynchronizowano oznaczenie wersji kodu i JSON-LD z 1.15.0. Przykład stanu jest opisany jako archiwalny. Obecne liczby pochodzą z zapisu strony z 28 grudnia. Nie odświeżano ich z prywatnej instancji. Skrypt wydania sprawdza oba znaczniki przed zapisem metadanych. Sprawdzono także ponowną synchronizację metryk dla wersji z końcówką `-rc.2`, przejście do wydania stabilnego i brak znacznika.
- `runtime-launch-paths` uruchomiono ponownie z dostępem do magistrali użytkownika dla przejściowych usług systemd. W pierwszej próbie izolacja usunęła jej adres. Nadal używano syntetycznych danych.
- `atomic-write` zakładał prawa `0640` mimo maski `077`. Test uwzględnia teraz maskę procesu i obejmuje również wariant `0400`. Sprawdzono maski `022` i `077`. Nie zmieniano uprawnień użytkownika ani implementacji zapisu.
- `mutation-gate-git-isolation` pobiera pliki z indeksu Git. Główny indeks zawierał starą stronę, więc brakowało punktu podmiany wersji. Próbę przeprowadzono w osobnym repozytorium testowym z indeksem odzwierciedlającym przygotowane źródła. Przy późniejszym podziale commitów należy uwzględnić stronę razem z synchronizacją wersji. Samo uruchomienie tej próby na dotychczasowym indeksie ponownie odtworzy błąd.

### Pięć testów uruchomionych osobno

- **Jeden test odtwarzania** wymagał innego systemu plików dla katalogu tymczasowego. Z `TMPDIR` w prywatnym katalogu na tmpfs odtworzenie zostało odmówione przed zmianą istniejących danych lub wykonaniem kopii poprzedniego stanu.
- **Dwa testy zamykania** uruchomiono z `MEMPHIS_SEGV_STRESS=1`. Procesy testowe MCP przeszły 20 cykli startu i SIGTERM, a lokalny serwer przeszedł 10. Wszystkie osiągnęły gotowość i zakończyły się kodem 0 bez przekroczenia limitu czasu.
- **Dwa testy weryfikacji raportów incydentów** przeszły w oddzielnym procesie z opcją `MEMPHIS_NAPI_HARD_EXIT=1` wyłącznie dla profili `trust-root-strict` i `legacy-compat`. Nie zmieniano domyślnego zachowania całego zestawu ani usługi.

### C2–C4. Pokrycie macierzy odbioru

Wyniki poniżej pokazują zakres wykonanych prób. Każdy wiersz ma jeszcze warunek do zakończenia pełnego odbioru wydania.

| Próby   | Zebrane dowody                                                                                                                                                                                             | Pozostaje                                                                                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| V01–V04 | Testy konfiguracji, rotacji, współbieżności, usuwania danych wrażliwych z wyników i odczytów natywnych na sztucznym stanie.                                                                                | Powtórzenie całej macierzy przerwania zapisu, braku miejsca i różnych procesów na jednym kandydacie.      |
| V05–V07 | Manifest, kontrole poziomów, dane diagnostyczne dostawców, atrapy strumienia, odmowa i anulowanie.                                                                                                         | Przekrojowe sprawdzenie uprawnień różnych użytkowników i pełnej macierzy błędów dostawców.                |
| V08–V10 | Cykl kopii i odtworzenia na osobnym profilu, testy harmonogramu, WAL, odczytów diagnostycznych oraz kontrola stanu działającej usługi.                                                                     | Próby awarii w każdym punkcie zapisu i porównanie wszystkich interfejsów na tym samym stanie.             |
| V11–V12 | Osiem prób ścieżek, wznowienie historii, testy kontekstu i przenoszenia rozmów.                                                                                                                            | Długa rozmowa z korektą operatora, nierozstrzygniętą akcją i restartem systemu na docelowych plikach.     |
| V13     | 10/10 cykli rzeczywistego TUI w pseudoterminalu. Zmiana rozmiaru, tekst „Łódź pamięta 東京”, strumień lokalnej atrapy, Ctrl+C, błąd HTTP 503, przywrócenie terminala i brak pozostałych procesów w grupie. | Wymuszone zakończenie procesu roboczego w trakcie działania. Odpowiedź HTTP 503 to osobny scenariusz.     |
| V14     | Równoległe zapisy, kontrola współdzielonej blokady i odbudowa indeksu w odrębnym profilu.                                                                                                                  | Pełna próba przerwania dopisywania i opróżniania indeksu, z porównaniem wszystkich potwierdzonych danych. |
| V15     | Podwójna instalacja, kopia, restart procesu, odtworzenie i nadzorowany start TUI oraz desktopu. Aktualizacja, powrót, ponowne włączenie nowej kompilacji i odinstalowanie zachowały wpis testowy.          | Czyste Omarchy i druga dystrybucja, start z menu, ponowne logowanie oraz fizyczny restart.                |

### Identyfikacja kompilacji

| Plik                            | SHA-256                                                            |
| ------------------------------- | ------------------------------------------------------------------ |
| Memphis Desktop 1.15.0          | `ee833cee9ea759af0ca25c8216e382e83a0ace52df17f58eda44006b77db6d97` |
| Memphis TUI, kompilacja release | `a6240c1a650dea1b04ca0269f5b3404ef41f2c94b0f72cc156dee7a57ce686df` |
| Archiwum kontrolne npm 1.15.0   | `da625c2accaf2d8d46e4bd38c0564304f186d430a91721110d6fdcc5036eee11` |

Zainstalowany program `memphis-desktop` porównano bajt po bajcie z wynikiem budowania. Poprzednie otwarte okno pozostawiono operatorowi. Nową wersję wczyta następne uruchomienie. Usługa `memphis.service` zachowała ten sam proces i zgłosiła `ok` oraz 1.15.0. Nie wdrażano testowego katalogu `dist` do usługi.

Profil Linux działał z Node 22.23.2 i ABI 127. Dwie kompilacje miały numer 1.15.0 oraz wspólny wynik kompilacji TypeScript. Poprzedni desktop miał SHA-256 `2d37a29156f1d039ef4c335f442c36ba76d15285e63f70d9686b0b8a0096c7f2`. Podczas każdej zmiany porównywano z oczekiwanym źródłem skróty desktopu, TUI, launchera i modułu Node sprawdzającego uprawnienia do zapisu. Próba dotyczyła zmiany kompilacji na jednym systemie, bez migracji formatu danych.

**C5–C6 pozostają otwarte.** Próba na tymczasowym profilu nie zastępuje pilotażu z pełnym cyklem kopii, restartem i odtworzeniem. Po wyborze finalnej wersji trzeba ponownie zbudować artefakty, sprawdzić ich sumy i przejść odbiór dokładnie na tym zestawie. Zmiana pliku rozpoczyna nową obserwację.

## D · zależności zewnętrzne

- **D1.** Agora i Worker pozostały wejściami w aplikacji. Implementacje i kontrakty prowadzi operator. Próba zamówienia z symulowaną płatnością wymaga gotowych kontraktów.
- **D2.** Osobne próby dwóch węzłów, prywatnego pokoju i pochodzenia pakietów pozostają do wykonania.
- **D3.** Pilot telefonu wymaga zaufanego certyfikatu, parowania i sprawdzenia na urządzeniu.
- **D4.** Film „Dalej” dostarczono wcześniej prywatnie. Wariant z głosem operatora wymaga wskazania nagrania referencyjnego.

## Jak odtworzyć najważniejsze próby

Pracować na kopii źródeł z odrębnym profilem użytkownika, katalogiem tymczasowym i syntetycznymi danymi. Zapewnić lokalne zależności, WebKitGTK, Xvfb i skompilowane przykłady Rust. Próby systemd potrzebują magistrali sesji użytkownika. Próba izolacji Git czyta indeks kopii. Poniższe polecenia dotyczą przygotowanego środowiska testowego.

```bash
node_modules/.bin/tsx scripts/sync-tool-manifest.mts --check
node_modules/.bin/tsx scripts/check-package-runtime-closure.mts --check
node_modules/.bin/tsx scripts/sync-site-metrics.mts --check
npm run -s test:ts -- --maxWorkers=2 --testTimeout=90000 --hookTimeout=90000
node scripts/protect-test-env.mjs cargo test --locked --offline -p memphis-operator -p memphis-tui
node scripts/protect-test-env.mjs cargo test --workspace --locked --offline --exclude memphis-operator --exclude memphis-tui
bash apps/memphis-desktop/build-linux.sh test
bash apps/memphis-desktop/build-linux.sh build
MEMPHIS_TEST_USER_SYSTEMD=1 \
MEMPHIS_TUI_FIXTURE_BIN="$PWD/target/release/memphis-tui" \
MEMPHIS_CUTOVER_NATIVE_FIXTURE_BIN="$PWD/target/debug/memphis-conversation-cutover" \
MEMPHIS_CUTOVER_PREVIOUS_FIXTURE_BIN="$PWD/target/release/memphis-conversation-cutover" \
python3 -B -m unittest discover -s tests -p 'test_*.py' -v
python3 -I -B apps/memphis-desktop/test-writer-admission.py -v
xvfb-run -a dbus-run-session -- python3 -B apps/memphis-desktop/test-workspace.py
python3 -B apps/memphis-desktop/smoke.py --installed
python3 -I -B scripts/check-tui-stream.py --cycles 10
node scripts/check-linux-profile.mjs
node scripts/check-linux-rollback.mjs "${PREVIOUS_BUILD:?podaj ścieżkę do poprzedniego zaufanego drzewa po kompilacji}"
```

Skrypt okna z opcją `--installed` wymaga instalacji testowanego desktopu w danym profilu. Do sprawdzenia istniejącej paczki służy `npm run -s ops:validate-package-artifact -- --artifact-path <ścieżka-do-tgz> --json`. Próba zmiany między dwiema kompilacjami wymaga też zachowania poprzednich plików. [Skrypt próby powrotu](../../scripts/check-linux-rollback.mjs) wymaga dwóch zaufanych drzew z gotowymi programami. W profilu testowym wykonano `install` dla starej i nowej kompilacji, dwa razy `rollback` i na końcu `uninstall` przez [skrypt profilu](../../scripts/linux-profile.mjs). Po każdym kroku sprawdzono zachowanie wpisu testowego.
