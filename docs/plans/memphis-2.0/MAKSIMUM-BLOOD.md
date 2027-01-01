# Ultraplan 0.6 · Maksimum Blood

[Memphis 2.0](README.md) · [Pomiary z 1.01.2027](B0-2027-01-01.md) · [Odbiór](ODBIOR.md) · [Zależności](POKRYCIE.md)

**[S2 · nadzór w Blood](S2-SERIES.md)** obejmuje porządek partii w czystym rdzeniu i trwałe potwierdzenia w hoście Blood. Rust podpisuje nowe wpisy i weryfikuje ciąg od pierwszego bloku. Python uruchamia procesy i porównuje raporty. Przed przejściem do rzeczywistego profilu potrzebujemy niezależnego źródła najnowszego potwierdzenia i polityki kluczy.

**[S1 · wznowienie jednej partii](S1-JOURNAL.md#powrót-po-przerwaniu)** rozdziela przygotowanie podpisanych danych, ich utrwalenie i odpowiedź dla klienta. Nadzorca zachowuje punkt kontrolny poza dziennikiem. Biblioteka Blood ustala bezpieczną pozycję zapisu po sprawdzeniu wszystkich wcześniejszych bajtów. Nowy proces Rust wyłącznie weryfikuje. Utrata odpowiedzi po zatwierdzeniu prowadzi do ponownego odczytu. Ta próba B0 nie uruchamia Workera.

**[S1 · pierwszy zapis](S1-JOURNAL.md)** sprawdza w B0 wyłączność piszącego, dopisanie 10 000 podpisanych bloków i weryfikację z niezależnym punktem kontrolnym. Funkcje w `memphis.core` odpowiadają za treść i następstwo wpisów. Host Blood obsługuje blokadę, gniazdo i plik. Jednorazowy proces Rust używa aktualnych funkcji `memphis-core` z 1.x. Brak trwałego potwierdzenia po przerwaniu zatrzymuje automatyczne ponowienie.

**[P5 · próg powrotu, koszt i odtworzenie](P5.md)** obejmuje konfigurowalny próg od 11 do 100% w Blood i Rust. Starsze historie zachowują 20%. Wspólna próba obejmuje 522 porównania, 34 niezgodne historie po zmianie progu i 165 odrzuconych wejść. **B0 pozostaje otwarte.** Odbiór wymaga kwalifikacji obu maszyn i rzeczywistych rozliczeń prób programistycznych.

**[P4 · magazyn](RDZEN.md#10-p4--magazyn)** sprawdza odczyt kopii przez SQLite z FTS5 i podpisy 1.x. Blood decyduje, czy wolno wyszukać frazę i zwrócić numery bloków. W próbie z samym indeksem dopuszcza wyłącznie licznik. Wymiana SQLite pozostaje wstrzymana przy 6/8 prób. W P5 używamy oryginalnej biblioteki.

**[P3 · kontrola Rust](RDZEN.md#9-p3--kontrola-rust)** obejmuje decyzje homeostatu, kontrolę dostępu i PULSE. Zgodność potwierdzono na danych syntetycznych. Wykryte rozbieżności opisano w raporcie.

**[P2 · dostęp przed odczytem](RDZEN.md#8-p2--dostęp-przed-odczytem)** działa na Linuksie. Ten sam właściciel może zobaczyć limit 30 zł lokalnie, a próba podania go modelowi bez dodatkowej zgody kończy się przed pobraniem danych. Zaufany proces testowy przydziela prawa.

**Wynik P1 dla operatora** to lokalny odczyt „ile mogę wydać?” z dowolnej z dwóch spraw na syntetycznej kopii. W pierwszej dostaję 30 zł, poprzednie 40 zł, powód korekty i źródło. W drugiej sprawie obowiązuje inny limit. Gość nie odróżnia odmowy dla prywatnego wpisu od odmowy dla wpisu nieistniejącego. Po wyjęciu modelu, sieci, GUI i Node z toru wykonania odpowiedź pozostaje ta sama. Niezależny program odtwarza ją z historii bez Blood.

[Próba P1 i PULSE](RDZEN.md#7-p1--dwie-sprawy-i-pulse) działa na danych syntetycznych z wstrzykniętym zakresem. [Czytnik B0](../../../engine/blood/core/snapshot.blood) zachowuje pierwotny wektor. [Projekcja P1](../../../engine/blood/core/projection.blood) obsługuje zmienne liczby bloków i przeplatane wiadomości. **B0 pozostaje otwarte, D3 warunkowe.** Propozycja poniżej rozdziela decyzję o architekturze, wybór kompilatora i wymianę bibliotek. Każdą można wycofać oddzielnie.

## 1. Co dokładnie znaczy „maksimum”

Cel to **100% reguł Memphisa w Blood**. Liczymy zachowania. Dla każdej operacji z osobnym skutkiem zapisujemy identyfikator i wersję, dozwolone powierzchnie, wejście, wymagane prawo i zgodę, zmianę stanu, widok po redakcji, wykonawcę, dowód oraz scenariusz odmowy i powrotu. Alias ma ten sam identyfikator. Polecenie z odczytem i zapisem daje co najmniej dwie pozycje.

- **Mianownik** to zamrożony zbiór takich operacji, także HTTP, skróty, zadania bez okna i praca po restarcie. Licznik obejmuje wyłącznie operacje, dla których Blood sam podejmuje decyzję, wszystkie kanały korzystają z niej i przeszły próby równoważności. Dodatkowy warunek to zero niezależnych decyzji w klientach. Dziś mianownik jest otwarty. Brak podstaw do podania procentu migracji.
- **Drugi pomiar** obejmuje wykonanie. Dla każdego efektu oznaczamy wykonawcę Blood, zewnętrzną bibliotekę lub zewnętrzny proces. Oddzielnie podajemy obowiązkowe zależności instalacji minimalnej oraz opcjonalne. Celem B7 na Linux jest uruchomienie lokalnego profilu bez środowiska JS, Pythona, kompilatora Blood ani jego magazynu. Python zostaje narzędziem ratunkowym i kontrolnym.
- **Kontrola zakresu** działa dziś przez `python3 tools/blood-core/verify_plan.py`. Porównuje skróty obu katalogów, przypisania 67 narzędzi, 94 nazw CLI i 57 pozycji TUI z [mapą](POKRYCIE.md), listę skutków Tier 0 i kompletność R01–R16 poniżej. Zmiana katalogu zatrzymuje sprawdzian do przeglądu różnic według [zasad dla 1.x](ODBIOR.md). To kontrola spisu. Odbiór zachowania wymaga wykonania prób.

**Dwa tory.** Dla 1.x utrzymujemy poprawność, odtwarzanie i pomiary. Podstawa porównań pozostaje `3ff7592c`. Do rejestru różnic wpisujemy `69b9e0a6` (zapis SQLite i nadzór) oraz `9e3a8947` (widok aktywności, przegląd skilli i kontrole, próba B0). Oba katalogi pozostały identyczne. W 2.0 tworzymy własny profil testowy i porównujemy obserwowalne wyniki. Na profil przypada jeden proces z prawem zapisu.

## 2. Mała biblioteka i jeden program

Poniższy diagram przedstawia projekt. [Program demonstracyjny](../../../engine/blood/main.blood) obsługuje `--version`, `replay`, `recall`, `b0`, `b0-denied`, `project`, `project-denied`, `pulse` oraz próby `p2 SOCKET` i `p3`. Nazwa programu pozostaje `memphis`.

```text
CLI Blood  |  TUI Rust → Blood  |  Desktop TS/Rust → Blood  |  HTTP, MCP, telefon
                                     │
                   jeden protokół klienta, subskrypcja od numeru
                                     │
                 memphis.host  ·  sesja, walidacja, kolejka profilu
                                     │
           ┌─────────────────────────┴─────────────────────────┐
           │ memphis.core   ·   czysty Blood                   │
           │ dostęp → sprawa → pamięć → decyzja → propozycja   │
           │ obserwacja → homeostat → ograniczenie → kontrola  │
           └─────────────────────────┬─────────────────────────┘
                                     │
                    trwały zapis zamiaru i zlecenia
                                     │
       magazyn  |  modele  |  Worker  |  kanały  |  most do Agory
                                     │
                    dowód albo niepewność → nowe wejście
```

### Biblioteka bez urządzeń

[Pakiet memphis.core](../../../engine/blood/core/package.blood) zawiera [stan](../../../engine/blood/core/state.blood), projekcje i reguły dostępu. Budujemy go bez `needs` dla systemu, z `caps: []`, bez `provide`, FFI, `unsafe` i zależności od hosta. Dotyczy też zależności przechodnich. [Usługi i efekty Blood](https://github.com/Memphis-Chains/blood/blob/v0.0.30/docs/guide/effects.md) dają kontrolę wywołań. Przegląd grafu importów i testy negatywne zabezpieczają przed dodaniem usługi do interfejsu. Nazwy niżej to projekt kontraktu, zapis matematyczny.

| Wywołanie | Wynik | Warunek |
| --- | --- | --- |
| `decide(state, verified_input)` | Odrzucenie albo uporządkowane zdarzenia i propozycje skutków | Czas przyjęcia, numer, wersja polityki, dowód dostępu i budżet są danymi wejściowymi. Brak bezpośredniego I/O. |
| `apply(state, event)` | Następny stan albo błąd | Jedyna funkcja zmiany stanu. Ten sam kod obsługuje zwykły przebieg i odtwarzanie. Nie emituje zleceń. |
| `view(state, scope, query)` | Dozwolona projekcja z pochodzeniem lub jednolita odmowa | Zakres wylicza silnik z ustalonej tożsamości. Filtrowanie przed rankingiem, zliczaniem, cache i pobraniem treści. |

Stan minimalny to identyfikator profilu i sprawy, wersja historii, cel, decyzje ze wskazaniem poprzednika, odwołania do dowodów, generacja praw, rezerwa, ostatnia ważna próbka, ograniczenia i operacje oczekujące. Historia zawiera wersję schematu oraz polityki. Odtworzenie składa dawne fakty w dawnej kolejności. Nowe zapytanie zawsze stosuje aktualne prawa. Nieznana wersja, luka lub konflikt zamykają odczyt zależnej projekcji bez zwrócenia części danych.

**Próba, która zmieniła P2.** [Wariant z licznikiem czasu](B0-2027-01-01.md#trzy-mutacje-reguły) przeszedł kontrolę kompilatora nawet z `caps: []`. [Kontrola w CI](../../../.github/workflows/blood-core.yml) sprawdza wywołania w kodzie po rozstrzygnięciu nazw przez kompilator. Obejmuje pomocnicze funkcje i kod wygenerowany dla JSON. Testy celowo wprowadzają zależności od zegara, plików, licznika wydajności i diagnostyki. [Zakres kontroli](RDZEN.md#8-p2--dostęp-przed-odczytem) obejmuje też powtórzenie przy zmianie czasu hosta.

### Host Blood i interfejsy klientów

1. **Start.** Ustalić jeden kanoniczny profil. [`std.sys.Fs.lock`](https://github.com/Memphis-Chains/blood/blob/v0.0.30/std/sys/fs.blood) z wyłączną blokadą bez czekania na czas życia właściciela zapisu. Drugi proces łączy się z właścicielem albo zwraca błąd. Brak samodzielnego przejęcia na podstawie PID. Próba R01 obejmuje równoczesny start i obejście przez inną ścieżkę.
2. **Połączenie.** Na Linux prywatny katalog 0700, gniazdo 0600, [`std.sys.Unix.listen_with_mode` i `peer`](https://github.com/Memphis-Chains/blood/blob/v0.0.30/std/sys/unix.blood). Uzgodnić wersję i granice ramki, powiązać sesję z nadanym kanałem, profilem i generacją dostępu. UID potwierdza konto systemowe. Proces z tego samego konta nie staje się właścicielem przez samą deklarację. Wrogie adaptery wymagają izolacji systemowej od danych profilu i gniazda administracyjnego.
3. **Protokół v1 do próby.** JSON UTF-8 z 4-bajtową długością big-endian do 1 MiB. Odrzucić nadmiarowe i powtórzone pola, złą wersję i przekroczenie limitu przed wykonaniem. Klient podaje `request_id`, `case_id`, nazwę i argumenty. Mutacja dodatkowo `operation_id` i oczekiwaną rewizję. Odpowiedź zawiera identyfikator żądania, status i dozwolone dane. Odmowa pomija numer historii i dane obiektu. Subskrypcja ma własny kursor dla zakresu, limit kolejki i krok wznowienia. Po cofnięciu uprawnień wygasić kursor i sprawdzić każdą kolejną porcję.
4. **Klienty.** Wygenerować typy TS i Rust z jednego kontraktu i sprawdzać tymi samymi wektorami co CLI Blood. Udostępnić `query`, `submit`, `status`, `watch` i `cancel`. Interfejs prosi o zatwierdzenie przez odrębny zaufany kanał. Model, MCP oraz okno podłączone jako gość nie mogą samodzielnie potwierdzić własnej propozycji. Brak alternatywnej ścieżki bezpośrednio do bazy.

### Trwałość i niepewny wynik · propozycja do B2

Dla **nowego syntetycznego profilu** proponuję SQLite jako dziennik transakcyjny. Zapisujemy w jednej transakcji zdarzenia z oryginalnymi bajtami, oczekiwaną rewizję, wykorzystanie jednorazowej zgody oraz zlecenie do wysłania. Indeks wyszukiwania, eksport bloków i migawki mają własny numer odtworzenia i są odbudowywalne. Brak wymogu atomowego zapisu pliku razem z bazą. R03 i R10 muszą wykazać odzyskanie historii, zgodność bajtów i eksport do niezależnego czytnika. Oryginał 1.x pozostaje nietknięty.

| Punkt przerwania | Obowiązek po starcie |
| --- | --- |
| Przed trwałym zatwierdzeniem | Brak potwierdzenia i wykonania. Klient może ponowić identyczne żądanie. |
| Po zatwierdzeniu, przed wydaniem wykonawcy | Wznowić tylko niewydane, ważne zlecenie. Ponownie sprawdzić HALT, termin, aktualne prawa i zakres. |
| Po trwałym oznaczeniu próby jako rozpoczętej, bez dowodu wyniku | `reconcile`. Zapytać wykonawcę o tę operację. Przy braku wiarygodnej odpowiedzi pokazać niepewność i wstrzymać automatyczne powtórzenie. |
| Po zapisaniu dowodu, przed odpowiedzią | Zwrócić zachowany wynik po sprawdzeniu prawa do odczytu. Bez drugiej zgody i bez ponownego skutku. |

Klucz deduplikacji obejmuje profil, podmiot i `operation_id`. Wiążemy z nim kanoniczne żądanie, sprawę, odbiorcę, kwotę, zakres oraz rewizję. Ten sam klucz z inną treścią daje konflikt. Wykonawca dostaje wyłącznie dane i prawo do jednego określonego skutku. Utrata połączenia, `cancel` ani odtworzenie historii nie cofają skutku. O przyjęciu wyniku decyduje zweryfikowany dowód przypisany do próby.

## 3. Które części przejmuje Blood

Każdy wiersz [katalogu 1.x](POKRYCIE.md#4-kontrola-kompletności-interfejsów-1x) dziedziczy moduł po numerze próby. To odpowiedzialność główna. Np. `skill_install` należy do R08, wymaga też R02 dla praw, R07 dla plików i R10 dla powrotu. Moduły są proponowanymi granicami kodu. Nie uruchamiamy 16 procesów.

| Próba | Moduł Blood | Pierwsza odpowiedzialność | Granica wykonania |
| --- | --- | --- | --- |
| R01 | `profile` | Profil, wersje, przyjęcie piszącego, gotowość | Host Blood, system plików i gniazdo lokalne |
| R02 | `authority` | Podmiot, kanał, zakres, Tier, ważność, HALT, redakcja | Vault, podpis i szyfrowanie przez sprawdzone biblioteki. Rdzeń dostaje uchwyt i wynik |
| R03 | `memory` | Blok, archiwum, korekta, sprawa, indeks, pochodzenie | Blood składa widok. SQLite i weryfikator 1.x za wąskim interfejsem |
| R04 | `cognition` | Kartograf, tryby, refleksja, sen i propozycja zmiany Soul | Model i wektory są wymiennymi źródłami kandydatów |
| R05 | `turn` | Cel tury, kontekst dozwolony dla dostawcy, wybór modelu, koszt i przerwanie | Lokalna inferencja lub zdalny dostawca przez jawnie dopuszczony transport |
| R06 | `channels` | Redukcja widoku, strumień aktywności, pojedyncza dyspozycja narzędzia | CLI, TUI, Desktop, MCP, HTTP, Telegram, głos, media i czat publiczny |
| R07 | `actions` | Zakres procesu, pliku, repozytorium i sieci, limit oraz wymagany dowód | Izolowany wykonawca systemowy. Bez powłoki w bibliotece |
| R08 | `skills` | Wersja, różnica praw i treści, test, akceptacja, wycofanie | Instalator oraz odrębne środowisko prób zmian kodu |
| R09 | `jobs` | Wystąpienie zadania, dzierżawa, próba, uzgodnienie wyniku | Worker Memphisa z osobnym zakresem na każde zadanie |
| R10 | `regulation` | SLO, zasoby, stan kopii i próby odtworzenia, reakcja, nowy pomiar | Czujniki hosta i wykonawca kopii. Oddzielny kanał wysyłki metryk |
| R11 | `peers` | Zaufanie do urządzenia, dozwolone pola, wersja umowy i cofnięcie | Matrix przez utrzymywany SDK z obsługą szyfrowania |
| R12 | `commerce` | Powiązanie sprawy z ofertą, zgodą i potwierdzeniem | Agora ma wyłączność na księgę. Jej Worker v3 waliduje zamówienie |
| R13 | `knowledge` | Licencja, wersja, zakres importu i wycofanie indeksu | Watra dostarcza pakiet danych do odizolowanego sprawdzenia |
| R14 | `devices` | Ograniczony dostęp do już istniejącej sesji i jego odwołanie | Klient mobilny i bezpieczny transport, D6 odroczone |
| R15 | `release` | Zgodność wersji, stan aktualizacji i powrót | Pakiet Linux, podpisy i zarządca usługi |
| R16 | `rules` | Reguła formularza i wyjaśnienie propozycji | Opcjonalny eksperyment Memphis-ML po porównaniu trzech reguł |

Tier 0 · przegląd skutków · `case_append decide journal lr_dashboard repair self_deploy_verify self_plan_advance self_plan_cancel self_plan_create soul_write`

W [manifeście](../../generated/tool-manifest.v1.json) te pozycje mają jednocześnie `tier = 0` i `effect.sideEffecting = true`. Dla każdej prześledzić odmiany argumentów, rzeczywiste zapisy i kontakty z siecią. Rozdzielić bezpieczny podgląd od uruchomienia. Zapisać minimalny zakres i negatywny test per kanał. Do wyjaśnienia blokować niejednoznaczny skutek. Dopisanie do Soul wymaga świadomego Tier 2. Żadna etykieta nie staje się zgodą.

### Zależności, które warto usuwać w pierwszej kolejności

Źródłem oceny jest [kod wydania 0.0.30](https://github.com/Memphis-Chains/blood/tree/c28f09053cb2fdabfd3bd6ee6aa8222ad3614309). Obecność pakietu oznacza możliwość próby. Każde zastępstwo musi działać po odłączeniu starego wykonawcy i przejść te same próby awarii.

| Kolejność | Kandydat Blood | Sprawdzian przed wyłączeniem dawnej zależności |
| --- | --- | --- |
| B0–B1 | Biblioteka decyzji i projekcji, potem lokalny host z `Fs` i `Unix` | Odtworzenie bez modelu. Równoważny Rust jako kontrola. Uruchomienie na czystym Linux bez Node w torze odczytu. |
| B2 | Kodowanie historii, archiwum, transakcje sterowane z Blood | Najpierw adapter oryginalnego SQLite z operacjami dziedzinowymi i parametrami. [`sql.sqlite`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/sql/sqlite) używa [`bsqlite`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/bsqlite). [Próba FTS5](B0-2027-01-01.md) blokuje podmianę. Ponowna próba tylko na odbudowywalnej kopii. |
| B3 | [`schedule`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/schedule) i [`otel`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/otel) | Policzyć jedno wystąpienie mimo restartu, skoku zegara, zmiany czasu i awarii Workera. Porównać SLO z 1.x na tych samych próbkach. Kodowanie lokalne ma działać przy odciętej sieci. |
| B3–B4 | [`mcp.Session` i `mcp.stdio`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/mcp) oraz [`jsonrpc`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/jsonrpc) | Najpierw lista narzędzi i `recall`. Potem jedno zatwierdzane wywołanie, anulowanie, błędna ramka i obsługa wersji klienta. Zachować widoczność 62 domyślnych, 3 eksperymentalnych i 2 ukrytych do przeglądu zmian. |
| B4 | [`tui.kit`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/tui) z [`terminal`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/terminal), następnie [`ui`](https://github.com/Memphis-Chains/blood/tree/v0.0.30/pkg/ui) | Przetestować 57 pozycji, polskie znaki, rozmiar terminala, wznawianie, klawiaturę, dostępność, brak GPU i utratę połączenia podczas zatwierdzenia. Dotychczasowe aplikacje wyłączać osobno. |
| B5–B7 | Polityka współpracy i logika klienta w Blood | Transport TLS, kryptografia, SDK Matrix, akceleracja modeli, kodeki i integracje OS pozostają wymienne. Zmiana biblioteki wymaga osobnego przeglądu, wektorów zgodności, właściciela aktualizacji i powrotu. |

### Homeostat widoczny dla użytkownika

**Pętla szybka** chroni rozmowę, pamięć i odzyskiwanie. Receptor przekazuje źródło, czas obserwacji, czas przyjęcia, jakość i jednostkę. Korelator wiąże pomiar ze sprawą i ostatnim skutkiem. Rozdzielamy zasób dostępny, zarezerwowany i koszt proponowanej pracy. [Symulator](../../../engine/blood/core/state.blood) przy błędzie lub rezerwie ≤10% proponuje odciążenie. Powrót wymaga dwóch dobrych próbek z rezerwą ≥20% oraz spełnienia warunków czasu. To wartości eksperymentalne. Brak danych, przestarzała próbka i nierozstrzygnięta operacja mają własne stany. Otrzymanie pokwitowania wymaga kolejnego pomiaru poprawy.

**Pętla wolna** może zaproponować skill po powtarzalnym problemie SLO. Przykład to przesunięcie opcjonalnego indeksowania po trzech powtórzeniach przeciążenia w zadanym oknie. Próg jest przykładem do testu. GUI pokazuje dowody, oczekiwany zysk, koszt, utraconą świeżość indeksu, częstotliwość, zakres plików, wyjście do sieci, wersję, termin i plan cofnięcia. Do wyboru odrzucenie, próba na kopii lub świadoma aktywacja danej wersji. Zmiana treści, uprawnień lub harmonogramu unieważnia poprzednią akceptację. Brak odpowiedzi pozostawia propozycję nieaktywną. Po aktywacji porównać okna SLO i umożliwić wyłączenie oraz powrót.

**Wspólny widok pracy.** TUI i GUI pokazują fazę zgłoszoną przez dostawcę, model, zwięzły cel, akcję, oczekiwanie na zgodę, wynik i koszt albo brak pomiaru. Nie kopiować prywatnego toku rozumowania, treści sekretów ani pełnych argumentów narzędzi do telemetrii. Podpowiedź dla agenta powstaje z lokalnego sprawdzalnego wniosku z datą ważności i źródłem. [Próba z kartami](KONTEKST.md) wymaga niezależnego zestawu i historii wieloturowej. Eksport poza host wymaga osobnego wyboru odbiorcy i pól. Współczynnik próbkowania nie przyznaje zgody.

## 4. Kolejka zmian i warunki zatrzymania

Każdy wiersz to oddzielna zmiana do przeglądu. Numery P oznaczają proponowaną kolejność prac wewnątrz B0. Żaden nie zastępuje kryteriów [ODBIOR](ODBIOR.md).

| Krok | Wynik do oddania | Próba rozstrzygająca |
| --- | --- | --- |
| **P1 · dwie sprawy** | W `engine/blood` wydzielić czyste `scope.blood` i `projection.blood`. W `tools/blood-core/b0.mts` dodać drugą rodzinę danych. Zachować dawny wektor i jego skrót. Rozszerzyć `recover_snapshot.py` o niezależną interpretację. | Zmienić liczby bloków, pozycję korekty, nazwy sesji i kolejność przeplatanych wiadomości. Właściciel widzi prawidłowe źródło swojej sprawy. Odrzucić korektę cudzej decyzji, lukę, konflikt wersji i uszkodzenie bez częściowego wyniku. |
| **P2 · dostęp** | Wydzielić pakiet bez urządzeń i zaufane wejście hosta testowego. Dodać fałszywy magazyn liczący odczyty i kontrolę grafu zależności. | Dla gościa, obcego profilu, odwołanego urządzenia i eksportu do modelu bez prawa wymagać zera pobrań treści, identycznej odpowiedzi i braku śladów prywatnych. Powtórzyć trzy mutacje. Kompilator ma odrzucić usługi zegara i plików, dodatkowa kontrola ma zatrzymać licznik wydajności. |
| **P3 · kontrola Rust** | Zbudować równoważną bibliotekę kontrolną dla `decide/apply/view`. Jeden zestaw przypadków i niezależny czytnik Python. Pomierzyć czas znalezienia zasianego błędu i przeoczenia przy przeglądzie. | Wszystkie poprawne prefiksy mają zgodny stan, odmowy i proponowane skutki. Na błędnym prefiksie zero wykonania. Natywne `chain_validate` sprawdza blok i nie zastępuje biblioteki decyzji. |
| **P4 · magazyn** | Adapter tylko do odczytu kopii, oryginalny SQLite, rzeczywiste FTS5 i wektory podpisów 1.x. Osobno nowa wersja `bsqlite` na jednorazowym indeksie. | `probe_sqlite.py` musi dać 8/8 przed rozszerzeniem eksperymentu z zamiennikiem. Dla podstawowego adaptera wymagane testy migracji, wyszukiwania, braku zapisu na oryginale, blokad i odtwarzania z kopii. Niezgodność zamiennika nie wymusza porzucenia czystej biblioteki. |
| **P5 · koszt i wyjście** | Zbudować reprezentatywny szkielet 5–10 tys. linii, zmierzyć obie maszyny i tę samą zmianę parametru powrotu w obu językach. Odtworzyć każdy typ stanu na czystej maszynie bez Blood. | Zastosować pełny [protokół B0](ODBIOR.md#przejście-b0--b1). Brak jednej serii, rozliczeń lub odtwarzania pozostawia B0 otwarte. Decyzję o B1 zapisać osobno. |

**Przykład P1.** A i B mają ten sam czas zdarzenia i lokalny numer źródła 1. W A limit 40 → 30, w B limit 70. Widok A zwraca 30 i poprzednika A/1. Widok B zwraca 70 bez poprzednika. Zastąpienie A/1 przez B/2 jest błędem powiązania. Odmowa gościa ma identyczne bajty dla A, B i nieistniejącej C. Po powtórzeniu wejścia stan i liczba propozycji pozostają bez zmian. Testy P1 i P2 używają wstrzykniętego kontekstu. Uwierzytelnienie i izolację procesu sprawdzamy osobno.

**Budżet D3.** Dla pięciu czystych i pięciu przyrostowych przebiegów na maszynę obowiązują proponowane mediany `check/build/test` 30/90/90 s pod QEMU i 5/30/30 s natywnie na x86-64-v3 z AVX2, co najmniej 4 rdzeniami i 16 GiB RAM. Maksimum do 2× limitu. Pięć niezależnych zmian na język, wszystkie wywołania, oddzielny koszt dokumentacji. Proponowane wstrzymanie przy medianie ≥3× Rust w tokenach lub USD. Brak danych nie oznacza zera. Odczyt B1 i trwały zapis B2 porównujemy z równoważnym 1.x, p95 ≤1,10× i maksimum ≤1,25× po 5 zimnych i co najmniej 200 ciepłych próbach na ścieżkę.

### Po zgodzie na B1

1. **B1 → B2.** Najpierw odczyt tylko z kopii przez host Blood. Potem na syntetyku jeden piszący, dwie równoczesne próby zmiany tej samej rewizji, rotacja, cofnięcie zgody i przerwanie w każdym punkcie tabeli trwałości. Zaliczenie wymaga zera zgubionych i zdublowanych zapisów oraz niezależnego odtworzenia.
2. **B3 → B4.** Ta sama sprawa w dwóch klientach, zmiana modelu bez wyniesienia treści, jedna zatwierdzana akcja i utracony Worker. Następnie migracja narzędzi grupami R01–R10, po jednej możliwej do wyłączenia trasie. Porównanie równoległe obejmuje wyłącznie wyniki decyzji. Skutek wykonuje dokładnie jedna trasa.
3. **Po B3 osobno B5.** Dwa niezależne węzły Matrix oraz próba [dwóch zestawów szachów](README.md#02--jedna-demonstracja-całego-produktu). Kupująca udostępnia akceptację 24 zł, limit 30 zł zostaje lokalnie. Po zerwaniu sieci Agora wykazuje jedno zamówienie, jedną symulację, jedno zadanie. Worker Agory nie dziedziczy praw Workera Memphisa. Zero realnych płatności.
4. **B6 → B7.** Watra offline z wycofaniem. R16 porównuje formularz i ML dla ograniczenia kosztu, wyłączenia pracy opcjonalnej i propozycji przypomnienia. D6 wymaga osobnego odbioru telefonu. Podstawowy Linux przechodzi czystą instalację, aktualizację, odtworzenie i powrót. Odbiór wersji, zgoda na przeniesienie profilu i publikacja binariów są odrębne.

**Stop i powrót.** Przy ujawnieniu danych, braku dowodu dla potwierdzenia, utracie zapisu, ryzyku ponownego nieodwracalnego działania lub nieudanym powrocie wyłączamy badaną trasę. Zatrzymujemy przyjmowanie nowych zleceń, zachowujemy dowody i rozstrzygamy rozpoczęte operacje. Przed zapisem można wrócić do nietkniętego 1.x. Po zapisie przełączenie wymaga wyłącznego dostępu i zweryfikowanego odtworzenia do zgodnej wersji na osobnej kopii. Stary klient nie otwiera nowszego schematu do zapisu.

## 5. Fork i zmiany kompilatora

- [Memphis-Chains/blood](https://github.com/Memphis-Chains/blood) przechowuje źródła języka. [Memphis-Chains/memphis](https://github.com/Memphis-Chains/memphis) przechowuje silnik, plan i próby. Gałąź `dev` forka ma śledzić [upstream](https://github.com/anomalyco/blood) bez własnych zmian. Synchronizować wyłącznie w przód po sprawdzeniu pochodzenia i różnic. Rozjazd zatrzymuje synchronizację.
- Testy przypinać do pełnego SHA, wersji binarki, skrótu pobranego archiwum, platformy i wersji magazynu. [Kandydat 0.0.30](B0-2027-01-01.md) przeszedł próbę starego symulatora. Lokalnym narzędziem pozostaje 0.0.28. Każda zmiana wersji dostaje osobny przegląd licencji, różnic API i migracji, ponowienie prób starej i nowej wersji, kontrolę kosztu oraz działający powrót.
- Rozbieżność języka lub biblioteki zaczynać od minimalnego testu na przypiętym wydaniu i sprawdzenia bieżącego upstreamu. Poprawkę utrzymywać na osobnej gałęzi z testem, uzasadnieniem, kosztem i warunkiem usunięcia. Zakaz ruchomej zależności od `dev` w wydaniu Memphisa. Żadna poprawka kompilatora nie zastępuje decyzji o zmianie formatu danych.
