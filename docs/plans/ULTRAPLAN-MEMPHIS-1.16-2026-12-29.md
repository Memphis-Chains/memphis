# Memphis · ultraplan od 1.15.0 do wydania i pilotażu

**[Odbiór lokalny z 30 grudnia](ULTRAPLAN-ODBIOR-2026-12-30.md)** obejmuje przegląd zmian od DeepSeek, testy, skróty kompilacji i warunki wydania, które pozostają otwarte.

Punkt wyjścia 29.12.2026 · lokalne 1.15.0, baza f4466a90 z pracami w toku. Numer 1.16.0 jest propozycją dla nowej funkcjonalności desktopu. Ostateczny numer i publikację zatwierdzi operator.

**Cel użytkownika** — po zmianie modelu lub ponownym uruchomieniu komputera odnajduję pierwszą wiadomość, znam pochodzenie zapamiętanego faktu i widzę, co zrobił silnik. Mogę wycofać zgodę. Do sieci trafiają tylko wybrane przeze mnie dane.

**Wykonanie** — Memphis z DeepSeek V4.1 Flash przez MiniMax opracowuje implementacje i testy w wydzielonych porcjach. Codex przegląda zmiany względem aktualnych plików, integruje, odtwarza testy i rejestruje faktyczne wyniki. Operator decyduje o migracji hosta i publikacji, prowadzi Agorę i Workera. Każdy etap kończy się wskazaniem wersji, plików, dowodów, pominiętych prób i następnej decyzji. Odpowiedź modelu nie wystarcza do zaliczenia próby.

## Aktualizacja z 31.12.2026

Na osobne polecenie operatora uruchomiono ponownie lokalną usługę 1.15.0. Stan po starcie to `healthy`. Harmonogram ma aktywne [kontrole SLO, odtwarzania i zgodności skilli](../runbooks/SKILL-MONITORS.md). Tworzenie umiejętności w Desktop pozostaje świadomą decyzją użytkownika. Samo odczytanie podpowiedzi nie wysyła zadania.

TUI, Desktop z Mission Control i [opcjonalne okno GTK](../../apps/memphis-blood/README.md) pokazują fazę pracy modelu oraz przebieg narzędzi. Przerwanie tury bez wyniku pozostawia akcję do sprawdzenia. Publiczny czat zna jedynie czas oczekiwania oraz metadane otrzymane po odpowiedzi. Publikacja źródeł na GitHubie ma oddzielną zgodę operatora. Wydanie pakietu i wdrożenie strony pozostają osobne.

Równolegle trwa [B0 dla Memphis 2.0](memphis-2.0/RDZEN.md#6-pierwsza-próba-b0-na-blokach-1x). Pierwsza próba odczytu syntetycznego nie zmienia formatu ani ścieżki zapisu 1.x.

## Granice pierwotnego planu z 29.12.2026

- Tylko lokalne zmiany w wybranych źródłach, praca na danych syntetycznych w osobnym HOME. Bez odczytu prywatnych rozmów i poświadczeń, bez przekazywania konfiguracji hosta dostawcy. Chronić istniejące zmiany, nie nadpisywać równoległej pracy.
- Bez rejestracji produkcyjnej, zmian praw katalogów hosta, restartu usługi, utraty danych, kasowania, commitów, publikacji, PAT, push i PR. Bez zmian w repozytoriach Agory i Workera oraz w polityce narzędzi. Bez płatnych prób innych dostawców.
- Zatrzymać przejście do wydania przy braku dowodu, rozbieżności danych, utracie potwierdzonego zapisu, podwójnej akcji, niewłaściwej zgodzie lub braku ścieżki powrotu. Kontynuować niezależne testy. Osobno oznaczać przypadki odtworzone w symulatorze i na rzeczywistym urządzeniu.

## A · nadzór procesów zapisujących (P1.5)

1. **A1** Python. Zachować ścisły protokół v1 z siedmioma wpisami, ich nazwami i kolejnością. Nowe rejestracje używają v2, protokołu memphis-writer-admission-v2, tej samej kolejności oraz ósmego wpisu native-desktop. Zachować odczyt starych znaczników bez automatycznej migracji. Stary znacznik wyklucza desktop, dopuszcza siedem starych typów. Odrzucać niepełne, mieszane lub przestawione zestawy przed wykonaniem polecenia. Nie zmieniać starszego narzędzia do symulacji v1.
2. **A2** Node i Rust. Te same dwie dokładne kombinacje numeru, protokołu i listy, dla obu zakresów znacznika. Rozpoznawać uprawnienie danego procesu na podstawie listy faktycznie zapisanej w znaczniku. Zachować sprawdzenia właściciela, trybu, ścieżki, tożsamości pliku oraz blokady. Brak znacznika bez wymaganego nadzoru zachowuje działanie sprzed rejestracji.
3. **A3** Launcher Tauri. Przed startem silnika potwierdzić native-desktop. Przekazywać jedynie zweryfikowany deskryptor współdzielonej blokady i standardowe wejście oraz wyjścia. Wywołanie --version pozostaje informacyjne. Uruchomienie bez uprawnienia ma zakończyć się przed zapisem. Nie nadawać zgody na podstawie samej nazwy.
4. **A4** Próba na prywatnym katalogu tymczasowym. Python → Node → prawdziwy desktop Rust. Poprawny start, brak deskryptora, mylna rola, v1, niepełny v2, zamknięta brama, próba podczas konserwacji, ponowne otwarcie, oddanie blokady po wyjściu. Sprawdzić ścieżki z repozytorium i instalacji. Potwierdzić działanie poprzednich siedmiu typów. W razie niezgodności wycofać cały zestaw zmian we własnej kopii roboczej. Starsze programy nie obsługują v2.
5. **A5** Osobny odbiór hosta po audycie jednostek, timerów, zadań USB, skryptów ręcznych i uprawnień. Przed migracją zachować sprawdzoną kopię oraz poprzednie binaria, zatrzymać piszące procesy, zaplanować spójne przywrócenie znacznika z odpowiadającymi mu programami. Wymaga decyzji operatora. Nigdy nie dopisywać ósmego pola ręcznie.

## B · codzienna praca (P1.1–P1.4)

- **B1** Sprawdzić odmowę na Tier 0, przyznanie Tier 2 i cofnięcie zgody w toku operacji na dwóch izolowanych sesjach. Kryterium — po cofnięciu kolejna akcja nie następuje. Pokazać odrębnie rozpoczęte i niepewne skutki, bez zbiorczego potwierdzania.
- **B2** Rozmowa ze 101 wiadomościami i identycznymi znacznikami czasu. Przejść między stronami, zmienić model, wznowić sesję, odczytać pierwszą wiadomość i zweryfikować brak duplikatów. Sprawdzić przerwanie strumienia. Zmierzyć zimny i ciepły start Ollamy na dostępnych modelach bez wymuszania zatrzymania używanego modelu. Odnotować faktyczną obsługę narzędzi.
- **B3** Metadane odzyskiwania, kopie, zadania, budżety, zużycie zasobów, federacja i urządzenia. Brak pomiaru musi pozostać widoczny. Każda nowa operacja zmieniająca stan wymaga podglądu skutków i wyniku wykonawcy. Uzgodnić trwałość szkiców i tytułów przed zapisem.

## C · kandydat wydania na Linuksa (P2)

1. **C1** Ustalić jeden zestaw źródeł i wersji. Uruchomić kontrole typów, aktualności manifestu, TS, Rust, Tauri, WebKit oraz Python na izolowanych profilach. Zachować kody wyjść i liczniki. Zmapować wyniki do [V01–V15](2026-10-12-memphis-refactor/VALIDATION.md). Osobno rejestrować testy pominięte i awarie środowiska.
2. **C2** V01–V07. Na sztucznych danych sprawdzić zgodność konfiguracji, spójność po błędzie, odczyty, sanitizację, uprawnienia, wygasanie wyników i obsługę atrap dostawców z przerwaniem strumienia i odmową sieci. Żadnych prawdziwych sekretów.
3. **C3** V08–V14. Odtworzyć WAL, kopie, indeksy i harmonogram po restarcie na odrębnym profilu. Porównać diagnostykę CLI, HTTP, TUI i identyfikację ścieżek. Sprawdzić długi kontekst i powtarzalność terminala. Błędy dysku, procesu i zasilania symulować wyłącznie w jednorazowym środowisku testowym. Wymagane zachowanie wszystkich zatwierdzonych danych.
4. **C4** V15. Czyste Omarchy i drugi Linux z WebKitGTK, bez checkoutu dewelopera. Instalacja dwukrotna, menu, logowanie, restart, aktualizacja, powrót i usunięcie z zachowaniem danych. Zestawić wersje CLI, TUI, desktopu, N-API i paczki. Profil tymczasowy na hoście stanowi tylko dowód częściowy.
5. **C5** Pilotaż dokładnie sprawdzanej kompilacji, co najmniej pełny cykl kopii i restart. Odtworzenie na oddzielnym profilu, porównanie skrótów i potwierdzonych zapisów. Zmiana binariów rozpoczyna nową obserwację. Przy regresji wrócić do sprawdzonego kompletu.
6. **C6** Po zaliczeniu prób ustalić wersję, uzgodnić metadane oraz pliki blokad, zbudować finalne artefakty i powtórzyć odbiór na tych plikach. Changelog, instrukcje, sumy, przegląd prywatnych ścieżek i podział commitów według zasad hosta. Dopiero po osobnej zgodzie operatora publikacja, push i PR.

## D · ekosystem i urządzenia

- **D1** Agora i Worker pozostają wejściami w aplikacji. Po dostarczeniu kontraktów przez Marcina sprawdzić brak modułu, wersję, izolację danych, cofnięcie zgody, anulowanie, błąd oraz ponowienie. Pierwszy scenariusz obejmuje fikcyjną ofertę, wycenę, akceptację, pojedyncze zamówienie, symulowaną płatność, zadanie i pokwitowanie. Prywatne księgi zostają lokalnie.
- **D2** Dwa testowe węzły i prywatny pokój. Sprawdzić dokładnie które pola oferty opuściły warsztat i co dzieje się po wycofaniu dostępu. Watra i Kartograf wymagają potwierdzonego pochodzenia pakietu, licencji, zgodności urządzeń i limitu zasobów.
- **D3** Pilot iPhone po stabilizacji sesji. Zaufany certyfikat, parowanie i rozłączenie, wznowienie tej samej sesji oraz utrata sieci bez ponowienia operacji. Po odbiorze na urządzeniu osobne próby klientów iOS i Android.
- **D4** Film „Dalej” dostarczony prywatnie. Wariant z głosem tylko po wskazaniu nagrania przez operatora. Bez dalszej publikacji.

## Punkt odniesienia

[Roadmapa desktopu](MEMPHIS-DESKTOP-ROADMAP-2026-12-29.md) · [Wyniki S4–S9](S4-S9-2026-12-29.md) · [Procedura nadzoru](../runbooks/WRITER-ADMISSION.md) · [Izolacja testów](../postmortems/2026-10-15-vault-test-isolation.md)
