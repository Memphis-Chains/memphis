# Memphis na Linuksie · plan po S4–S9

Zakres z 29 grudnia 2026 obejmuje codzienną pracę w Tauri 2, odbiór silnika oraz przyszłe moduły. Punktem odniesienia są [wyniki S4–S9](S4-S9-2026-12-29.md), [macierz odbioru](2026-10-12-memphis-refactor/VALIDATION.md) i [stan prac Memphis](../../notes/sprints/2026-12-29-kontynuacja.md).

**Decyzja operatora** — prace w repozytoriach Agory i Workera prowadzi Wodzu. Do czasu uzgodnienia nowych kontraktów aplikacja pokazuje dwa miejsca na te moduły. Obecny klient nie uruchamia ich procesów ani nie odczytuje baz handlowych. Publikacja nastąpi po osobnej decyzji operatora.

## Kontynuacja 30 grudnia

[Mission Control i trwałe szkice](MISSION-CONTROL-2026-12-30.md) opisuje aktualną instalację, próby z lokalnym modelem i zakres pozostały przed wydaniem. [Poranny raport z odbioru lokalnego](ULTRAPLAN-ODBIOR-2026-12-30.md) dotyczy wcześniejszej kompilacji.

[Ultraplan wydania i pilotażu](ULTRAPLAN-MEMPHIS-1.16-2026-12-29.md) rozwija
P1.5 i P2. [Procedura nadzoru](../runbooks/WRITER-ADMISSION.md) opisuje v2
dla desktopu oraz zgodność starszych profili v1. Poniższe wyniki dotyczą
poprzedniej kompilacji.

## Wynik lokalny z 29 grudnia

[Instrukcja uruchomienia i skróty](../../apps/memphis-desktop/README.md) oraz [ekran centrum funkcji](../../apps/memphis-desktop/feature-center.png) dotyczą kompilacji desktopowej 1.15.0 po pracach nad nawigacją, odczytami operatora i historią. Wcześniejsza suma z raportu S4–S9 dotyczy poprzedniej kompilacji. SHA-256 zainstalowanego pliku po zmianach wynosi `2d37a29156f1d039ef4c335f442c36ba76d15285e63f70d9686b0b8a0096c7f2`.

- **P0.1–P0.4 wykonano lokalnie.** Centrum łączy widoki okna, 94 nazwy z rejestru CLI, 57 pozycji pomocy TUI i 67 narzędzi manifestu. Kategorie częściowo się pokrywają. Dla 17 nazw lub aliasów CLI bez osobnej składni w pomocy katalog wskazuje samą nazwę. Agora i Agora Worker pozostają na etapie wejść do modułów.
- **P1.1 wdrożono formularze** dla 23 narzędzi natywnych. W WebKicie ze sztucznymi odpowiedziami silnika sprawdzono zmianę poziomu w obie strony, blokadę podczas odpowiedzi, odmowę przy niewystarczającym poziomie, pominięcie pustych pól i brak uruchomień przy przeglądaniu. Pełny odbiór uprawnień wymaga jeszcze próby cofnięcia rzeczywistej zgody podczas pracy.
- **P1.2 wdrożono odczyt.** Okno czyta metadane aktualnego schematu SQLite w transakcji tylko do odczytu. Do oceny trafiają tury z nieprzejrzanymi operacjami `started` lub `unknown`, powiązanymi przez sesję i identyfikator tury. Tury trwające i operacje bez przypisanej tury są liczone osobno. Sam status `failed` nie identyfikuje przyczyny odmowy. Starsze schematy wymagają weryfikacji w CLI. Potwierdzenia pozostają w CLI i TUI.
- **P1.3 wdrożono odczyty** w [panelu operatora](../../apps/memphis-desktop/management.png). Dostępne są harmonogram, archiwa, rejestry umiejętności i aplikacji, budżety z limitami, podsumowanie audytu, jednostka użytkownika, zasoby komputera i statystyki federacji. Te ostatnie pochodzą z bazy i nie potwierdzają połączenia. Pozostają urządzenia zewnętrzne oraz operacje zmieniające stan z podglądem skutków i potwierdzeniem.
- **P1.4 wdrożono paginację** po 40 sesji i 100 wiadomości oraz filtr całej listy po identyfikatorze i znanych tytułach. Test SQLite sprawdził identyczne znaczniki czasu, dopisanie sesji pomiędzy stronami, pomijanie wpisów technicznych i odczyt jedynie zawartości do wyświetlenia. W oknie Tauri otwarto sesję 101 wiadomości i doładowano pierwszą. Trwałe szkice oraz tytuły wymagają wyboru operatora w przyszłych ustawieniach. Na tym etapie są przechowywane w pamięci otwartego okna.
- **Weryfikacja** objęła 19 testów Rust aplikacji, 11 testów TypeScript manifestu i pomocy CLI, sprawdzenie typów, aktualności katalogu i test interfejsu w WebKicie. Okno Tauri z lokalnym silnikiem zapisało pełną turę do tymczasowej bazy także po starcie przez zainstalowany launcher. Próba korzystała z `local-fallback` bez zewnętrznego modelu. Test `--check-tools` na tymczasowym profilu potwierdził dopuszczenie polecenia testowego na Tier 2 i odmowę na Tier 0. Pełne testy wydania pozostają w P2.

## Kolejność i kryteria odbioru

| Priorytet | Zadanie                        | Wynik do sprawdzenia                                                                                                                                                                                                                    | Zależność                              |
| --------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| P0.1      | Porządek w oknie               | Jedna nawigacja, historia i szkice pozostają dostępne. Z każdego widoku można wrócić do rozmowy. Obsługa klawiaturą i przy minimalnym rozmiarze.                                                                                        | Obecny desktop                         |
| P0.2      | Centrum funkcji                | Szukanie po nazwie i zastosowaniu. Widoki okna, narzędzia natywne, funkcje bramy, CLI i TUI mają oznaczone drogi dostępu. Spis pochodzi z rejestrów i jest sprawdzany podczas budowy.                                                   | P0.1                                   |
| P0.3      | Praca operatora                | Podgląd kopii, harmonogramu, pamięci, kanałów i szacunków kontekstu. Brak danych, błąd i wynik pomiaru mają różne oznaczenia. Odczyt nie wywołuje zadań ani płatnego testu modelu.                                                      | P0.2                                   |
| P0.4      | Integracje odłożone            | Wejście do Agory i Workera oraz opis granic odpowiedzialności. Uruchomienie okna bez obu repozytoriów.                                                                                                                                  | P0.1                                   |
| P1.1      | Narzędzia i uprawnienia        | Formularze według schematów. Operator widzi wymagany poziom. Kontrola pozostaje w silniku. Sprawdzić cofnięcie zgody, odmowę, zmianę poziomu i operacje w trakcie generowania.                                                          | P0.2                                   |
| P1.2      | Odzyskiwanie rozmów            | Widok przerwanych operacji oparty na istniejącym odczycie silnika, bez powtórnego wykonania. Rozróżnienie przerwania przed wysłaniem i nieznanego skutku. Potwierdzenia po ocenie operatora.                                            | P1.1                                   |
| P1.3      | Zarządzanie w oknie            | Kolejno dodać dedykowane odczyty harmonogramu, kopii, usług, umiejętności, aplikacji, audytu, budżetów i urządzeń. Następnie osobno dopuścić wybrane operacje ze zmianą stanu, z podglądem skutków, potwierdzeniem i dowodem wykonania. | P1.1, V01–V07                          |
| P1.4      | Ciągłość pracy                 | Historia z paginacją, trwałe tytuły i szkice za zgodą, wznowienie celów, test przerwanej odpowiedzi i dużego kontekstu. Pomiar zimnego startu Ollamy oraz narzędzi na dostępnych modelach.                                              | P1.2                                   |
| P1.5      | Zgodność procesów zapisujących | Uzgodnić identyfikator `native-desktop` z inwentarzem nadzorcy, walidatorami Node/Rust, testami dziedziczenia blokady i ścieżką startową Tauri. Zachować zgodność dotychczasowych znaczników.                                           | P1.2, przegląd jednostek i zadań hosta |
| P2.1      | Odbiór całego wydania          | Pełne TS, Rust, Tauri, Python i V01–V15 na tej samej wersji. Próby awarii dysku, procesu, utraty zasilania w środowisku testowym, przebudowy indeksów, odmowy sieci i cofania wersji.                                                   | P1                                     |
| P2.2      | Dystrybucja                    | Czysta maszyna Omarchy oraz wspierany Linux z WebKitGTK. Instalacja bez repozytorium programisty, menu, uruchomienie po logowaniu, restart, aktualizacja, rollback i usunięcie z zachowaniem danych.                                    | P2.1                                   |
| P2.3      | Pilotaż                        | Wydzielony profil i osobna obserwacja wersji docelowej przez co najmniej cykl kopii i restart. Sprawdzić odtworzenie i zgodność skrótów. Starsza obserwacja P6 pozostaje oddzielnym pomiarem.                                           | P2.2                                   |
| P2.4      | Wydanie                        | Ustalić numer po odbiorze. Propozycja 1.16.0 dla nowych funkcji desktopu. Spójność wersji, instrukcje, historia zmian, przegląd zmian i decyzja o publikacji.                                                                           | P2.3                                   |
| P3        | Urządzenia                     | Osobny pilot iPhone z certyfikatem zaufanym na urządzeniu, kontrolą parowania, rozłączania i odzyskania sesji. Dalej Android i iOS, po testach właściwych dla platform.                                                                 | Stabilny interfejs sesji               |

### Zależności operacyjne

- Odtworzyć bieżącą listę operacji wymagających oceny. Liczba 34 pochodzi z wcześniejszej notatki. Nie potwierdzać zbiorczo ani automatycznie.
- Przed rejestracją produkcyjną sprawdzić prawa katalogów i objąć planem skrypty hosta, kopie USB, procesy ręczne oraz desktop. Zobacz [procedurę](../runbooks/WRITER-ADMISSION.md). Obecnie desktop powinien odmówić zapisu przy niezgodnym nadzorze.
- Zweryfikować status dodatkowej umiejętności w nieśledzonym katalogu i zdecydować o zakresie dystrybucji. Oddzielić dane prywatne od publicznego wydania.
- Brave po odnowieniu subskrypcji lub poświadczenia sprawdzić osobno. PAT GitHuba potrzebny będzie do publikacji. Uwierzytelnienie zostaje po stronie operatora.

## Kolejny etap po dostarczeniu nowych kontraktów

W publicznej historii [Agory](https://github.com/elathoxu-crypto/memphis-agora/tree/250babb) są plan uniwersalnego sklepu, granice integracji i kontrakty v1/v2. [Worker](https://github.com/elathoxu-crypto/memphis-agora-worker/tree/7afc88d) ma opis i testy walidatora. Szerszą [wizję](https://github.com/elathoxu-crypto/memphis-fork/blob/89a15a8c/docs/plans/MEMPHIS-AGORA-ECOSYSTEM-VISION-2026-12-29.md) traktujemy jako propozycję. Nowy projekt operatora ma pierwszeństwo.

1. **Uzgodnienie interfejsu.** Opisać obsługiwane wersje, wykrywanie obecności, gotowość, tożsamość z Memphis, podstawę zgody, czas oczekiwania, anulowanie, błędy i zgodność przy aktualizacji. Dzisiejszy manifest Agory zawiera tylko dwie akcje demonstracyjne. Dzisiejsze biblioteki SQLite w desktopie i Agorze różnią się wersjami. Przed związaniem zależności porównać osobne procesy z kompatybilnym wspólnym interfejsem.
2. **Odczyt lokalny.** Pusta aplikacja sprzedawcy, podgląd wersjonowanych ofert, stanu zamówień i wyników zadań. Przetestować brak modułu, niezgodny kontrakt, dwóch sprzedawców i dwóch użytkowników. Memphis pozostaje właścicielem tożsamości i polityki.
3. **Próba całego procesu.** Oferta, wycena w jednostkach całkowitych, zgoda, jedno zamówienie, symulowana płatność, zadanie i potwierdzenie. Test powtórzeń, awarii po wysłaniu, anulowania, sporu i odtworzenia. Wynik `validated_fixture` potwierdza jedynie sprawdzenie danych. Prywatną księgę prowadzi Agora.
4. **Przestrzenie wymiany.** Dopiero po odbiorze lokalnym sprawdzić publiczne oferty i prywatne pokoje pomiędzy dwoma testowymi węzłami Memphis. Domyślna prywatność, jawny wybór publikowanych pól, cofnięcie dostępu i izolacja historii. Osobny sklep WWW korzysta z tych samych reguł.
5. **Rozszerzenia.** Rozliczenia wymagają niezależnego odbioru i uzgodnienia księgowego. Kartograf, Watra, wymiana wiedzy i współdzielone obliczenia wymagają zasad pochodzenia, licencji, zgodności urządzeń, limitów i testów izolacji. Każde rozszerzenie ma oddzielną decyzję o uruchomieniu.
