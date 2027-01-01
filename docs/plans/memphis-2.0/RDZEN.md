# Prototyp pętli homeostatu w Blood nad strumieniem zdarzeń

[Plan](README.md) · [Odbiór](ODBIOR.md) · [Cała architektura](LOGIKA.md) · 31.12.2026

**B0 otwarte.** Odtworzenie stanu jednej symulowanej sprawy z tekstu jest pierwszą próbą mechanizmu regulacji. Pełny rdzeń Memphis 2.0 wymaga jeszcze m.in. uwierzytelnienia, trwałego zapisu, izolacji profili i wykonywania pracy. [Uwagi Z1–Z6 do pierwszego podsumowania](../../research/memphis-2.0/RAPORT-DO-CODEXA-2026-12-31.md) uwzględniamy w opisie zakresu i warunkach pomiarów.

## 1. Co zostało z projektu Mazura

Punktem odniesienia są [Marian Mazur, „Cybernetyka i charakter”, rozdział 9](https://autonom.edu.pl/publikacje/mazur_marian/cybernetyka_i_charakter/czlowiek_jako_system_autonomiczny.php), lokalny plan `~/runtime-archives/homeostat-plan-2026-11-08.md` i [projekt rozdzielenia pamięci od kondycji usługi](../../design/DREAMING.md). Przyjmujemy inżynierską analogię dwóch torów. Dostępny RAM jest jednym ze wskaźników możliwości wykonania pracy. Nie mierzy energii fizycznej systemu.

| Funkcja | W 1.x | Próba w Blood | Otwarty problem |
| --- | --- | --- | --- |
| Receptor | Zdarzenia narzędzi, dostawców i tur z TS i natywnego TUI. [Ocena SLO](../../../src/observability/slo-evaluator.ts). | Obserwacja z czasem pomiaru, czasem przyjęcia i stanem `ok / fault / unknown`. | Wspólna identyfikacja źródła, wiarygodność, pokrycie i koszt. |
| Korelator | Wyszukiwanie, decyzje, przypominanie fragmentów przed turą, refleksje. | Prywatna decyzja o limicie, wersja źródłowa i wskazanie poprzedniej decyzji. | Pamięć spraw, konflikty i wycofywanie zgód. Wniosek modelu nie zmienia celu. |
| Alimentator i akumulator | [Odczyt zasobów hosta](../../dev/HOMEOSTAT-RESOURCE-OBSERVATIONS.md) obejmuje RAM, CPU, presję, filesystem i GPU. | Jawna procentowa rezerwa podana przez otoczenie. | Rozdzielić dostępny dopływ, zapas, rezerwacje i koszt jednostki pracy. Brakuje limitów cgroup, trendu i kalibracji hosta. |
| Homeostat | [Reguły](../../../src/infra/runtime/informational-homeostat.ts) wybierają ostrzeżenie lub odciążenie na podstawie SLO. | Wspólna ocena informacji i rezerwy, histereza, pauza, jedna oczekująca propozycja. | Pomiar po interwencji, opóźnienie wykrycia i liczba zbędnych interwencji na historii. |
| Efektor i sprzężenie zwrotne | [Nadzór harmonogramu](../../../src/infra/runtime/scheduler-builtins.ts) może wstrzymać trzy zadania opcjonalne. | Propozycja, potwierdzenie z identyfikatorem i osobny pomiar następstwa. | Wykonawca z trwałym rejestrem wyników i trybem rozstrzygania niepewności. |

**Cel regulacji.** Utrzymać możliwość rozmowy, zapamiętania decyzji, odczytania dowodu i odzyskania danych. Każda z tych zdolności musi mieć swój stan. Działający dostawca nie dowodzi odtwarzalności kopii. Pętla uczenia może proponować zmianę parametrów. Przyznawanie praw, zmiany Soul i samomodyfikacja pozostają decyzjami operatora.

## 2. Memphis 1.x · zmiany w źródłach i testy

W punkcie wyjścia `3ff7592c` zakres z listopadowego planu jest częściowo pokryty w krokach 1 i 2, a krok 4 ma pierwszą reakcję na sygnały informacyjne. Krok 3 wymaga połączenia dowodów o kopii, próbie odtworzenia, pamięci i dostawcy. Krok 5 ma dostarczyć budżety i spójny widok w kanałach. Obserwacje zasobów pozostają w trybie obserwacji w badanej wersji 1.x. Stan uprawnień Tier 2 wymaga osobnego sprawdzenia przez operatora.

**Testy poprzedzające lokalny restart 31.12.2026.** W ukierunkowanym przebiegu Vitest przeszło 258 testów w 24 plikach (dane testowe, Node.js natywnie na i3-2120 bez AVX2). [Próba regresji](../../../tests/unit/runtime-watch-feedback.test.ts) wykazała, że zdrowe API i udana tura mogły zamknąć kontrolę przed oceną świeżej awarii narzędzia. Teraz przekroczony próg narzędzi w ostatniej dobie wymaga również świeżego błędu tej klasy. Wiek i wynik sprawdzamy przed wyborem priorytetu. Alert opisuje rzeczywisty początek okna. Włączenie poprzednio wyłączonych zadań wymaga dwóch różnych obserwacji sukcesu po reakcji, mieszczących się w granicy świeżości. Powtarzanie jednego odczytu niczego nie potwierdza. Bez aktywności zadania mogą pozostać wstrzymane. Nadzór pokazuje oczekiwanie. Pozostaje sprawdzić scenariusz ręcznej zmiany zadania w trakcie odciążenia i awarii między zapisem zadań a zapisem stanu nadzoru.

Domyślna granica świeżości dla działania to godzina, odstęp między takimi samymi reakcjami to 6 godzin. Ograniczenie obejmuje wyłącznie diagnozę, retencję załączników i briefing. Chronimy nadzór i kopię zapasową. Przywracamy tylko identyfikatory zapisane przy odciążeniu. Zasady zgody i praw do restartu pozostają bez zmian.

## 3. Blood · zakres symulacji

[Stan i reguły](../../../engine/blood/core/state.blood) · [Wejście i wyjście](../../../engine/blood/main.blood) · [Testy](../../../engine/blood/core/state_tests.blood)

`step` przyjmuje bieżący stan oraz jedno zdarzenie. Sprawdza je przed zmianą stanu, po czym zwraca przyczynę decyzji. `recall` wybiera widok dozwolony zaufanemu wywołującemu. Funkcje nie wymagają zegara, sieci, dysku, SDK modelu, FFI ani środowiska JS. Program obsługujący stdin i stdout też jest w Blood. W tym przebiegu Python służy do niezależnego odbioru.

Polecenia z katalogu repozytorium działają w oddzielnym procesie. Używamy jawnej ścieżki, aby nie pomylić prototypu z zainstalowanym Memphis 1.x.

```sh
(cd engine/blood && blood check && blood lint && blood test && blood build)
engine/blood/memphis --version
engine/blood/memphis recall < tools/blood-core/example.events
head -n 4 tools/blood-core/example.events | engine/blood/memphis replay
engine/blood/memphis replay < tools/blood-core/example.events
python3 -B tools/blood-core/recover.py < tools/blood-core/example.events
python3 -B tools/blood-core/verify.py engine/blood/memphis
```

W [przykładzie](../../../tools/blood-core/example.events) zdarzenie 2 koryguje limit z 40 na 30. Odczyt daje `{"value":30,"source":2,"supersedes":1}`. W kroku 3 awaria powoduje propozycję odciążenia. Po kroku 4 stan ma `pending=3`, `limited=false`, decyzję `reconcile`. Nie wolno ponowić propozycji w ciemno. Dopiero krok 5 potwierdza wykonanie. Dwa nowe pomiary w krokach 7 i 8 uzasadniają powrót. Krok 9 potwierdza powrót i dopiero 10 dostarcza prawidłowy pomiar po zmianie.

### Kontrakt historii v1

Każdy wiersz ma prefiks `numer czas`. Numer rośnie o 1 od jedynki, czas jest dodatni, w sekundach, niemalejący. Liczby są dziesiętne, bez znaku i dodatkowych zer, w zakresie u64. Pola rozdziela pojedyncza spacja. Wejście do 1 MiB, wiersz do 128 bajtów bez końca linii, LF lub CRLF. Brak tolerowania uszkodzonej końcówki. Wynik pełnego przebiegu to jeden obiekt JSON z `schema=1`, ostatnią decyzją i stanem. Złe dane dają kod 2, problem wejścia lub wyjścia 3. Brak raportu częściowego.

| Pozostałe pola wiersza | Semantyka |
| --- | --- |
| `limit oczekiwane_źródło wartość` | Źródło 0 przy pierwszym zapisie. Korekta wskazuje bieżącą wersję. Jednostkę definiuje sprawa. Nieaktualna korekta i zapis po zatrzymaniu są odrzucane. |
| `sample pomiar jakość rezerwa` | Czas pomiaru, jakość `ok`, `fault` albo `unknown`, rezerwa od 0 do 100. Brak pełnego pomiaru oznaczamy jako `unknown`. Stary, przyszły lub ponowiony pomiar nie uruchamia pracy. |
| `applied id`, `refused id` | Wyłącznie numer oczekującej propozycji. Wykonanie zmienia tryb. Odmowa pozostawia go bez zmian. Każde rozstrzygnięcie ma własny czas. |
| `halt`, `resume` | Zatrzymanie blokuje nowe propozycje, pozwala rozliczyć wcześniejszy wynik. Wznowienie wymaga nowych pomiarów. |

**Parametry próby.** Obserwacja do 3600 s. Awaria lub rezerwa do 10% uzasadnia propozycję. Powrót wymaga co najmniej 20% rezerwy i dwóch odrębnych świeżych sukcesów. Od rozstrzygnięcia do kolejnej propozycji musi upłynąć 60 s. To wartości do symulacji. Ich wpływ na realną pracę wymaga kalibracji. Brak potwierdzenia utrzymuje niepewność bez limitu czasu.

**Granica zaufania.** Proces otrzymuje od właściciela całą historię próbną. `recall` w CLI zakłada dostęp właściciela. Ścieżka gościa w funkcji Blood jest testowana oddzielnie i zwraca identyczny brak wyniku dla danych prywatnych i nieobecnych. To nie jest uwierzytelnianie. Nie wolno dawać gościowi pełnego `replay`. Numeracja wykrywa lukę, lecz nie gwarantuje autentyczności ani wykrycia usuniętego końca historii. B1 i B2 muszą to rozwiązać przed użyciem prawdziwego profilu.

## 4. Eksperyment lokalny · telemetria i podpowiedzi

| Mechanizm | Zachowanie w kodzie |
| --- | --- |
| `MEMPHIS_TELEMETRY_LOCAL_SINK` | [TS](../../../src/infra/observability/console-exporter.ts) i [Rust](../../../crates/memphis-operator/src/telemetry.rs) zapisują lokalne pliki JSONL. Domyślnie aktywny. |
| `MEMPHIS_OTEL_SAMPLE_RATIO` | [Eksporter TS](../../../src/infra/observability/otel.ts) potrzebuje `MEMPHIS_OTEL_ENDPOINT`. Współczynnik domyślny 1 obejmuje nowe ślady. Nie pobiera historii JSONL. Syntetyk, Node.js natywnie na i3-2120 bez AVX2, odbiornik 127.0.0.1. Test 0 dał 0/5, test 1 dał 5/5 śladów. |
| `MEMPHIS_SURFACE_CLI_CHAT_ALLOW_COGNITIVE_PRELUDE` | Bramka [przygotowania kontekstu](../../../src/gateway/cognitive-runtime.ts) dla TS. [Kod tury](../../../src/gateway/turn-runtime.ts) nadal uwzględnia ryzyko, konfigurację i prawa kanału. W źródłach poprawiono podwójne wstawianie tej samej wskazówki. |

Z bieżącej telemetrii tworzymy dwojakie wnioski. Do sterowania potrzebne są świeże obserwacje. Do nauki porównujemy pokrycie okien 24 h, 7 i 90 dni z tym samym końcem czasu. Domyślny filtr wieku 24 h może skrócić żądany tydzień do doby. W analizie archiwum przekazujemy `maxAgeMs: 0` wyłącznie do lokalnego wywołania `evaluateSlos`. Luki w danych pozostają lukami. Ostrzeżenie detektora konfabulacji nie jest ustaleniem prawdziwości wypowiedzi.

**Próba wskazówki.** Pytanie naturalne może nie trafić w indeks wyszukujący całą frazę. [Lokalne doświadczenie](../../../tools/blood-core/research-context.mts) wiąże dwa tematy z dwiema uprzednio zapisanymi kartami. Przepuszcza wyłącznie z góry określony fragment potwierdzony w pamięci, z datą i źródłem. Proces pamięta użyte karty. Nie uruchamia modelu. Poza hostem z tymi kartami wynik to `null`. Wspólna wersja wymaga zatwierdzonych źródeł, daty wygaśnięcia, cofnięcia, zachowania granic profilu i oceny przydatności. Brak automatycznego podpięcia do TUI, Codex lub działającej usługi.

```sh
printf '%s\n' 'Czy warto przepisać Memphis na Blood?' 'Co blokuje B1 w Blood?' 'Pogoda' 'Telemetria Memphisa' |
  MEMPHIS_SURFACE_CLI_CHAT_ALLOW_COGNITIVE_PRELUDE=1 ./node_modules/.bin/tsx tools/blood-core/research-context.mts
```

**Selekcja na profilu lokalnym, pytania syntetyczne, Node.js natywnie na i3-2120 bez AVX2.** Wynik to S1, cisza, cisza, zastrzeżenie o oknie SLO. Przy wartości 0 są cztery puste wyniki. Karta S1 odsyła do `docs/research/memphis-2.0/S1-BLOOD.md`. [Agenda](../../research/memphis-2.0/00-AGENDA.md) wyznacza dalsze tematy. Nie uznajemy przyszłego wpisu z kalendarza za dowód. Osobny [pomiar kosztu i wpływu na odpowiedź](KONTEKST.md) wykonano z lokalnym modelem. Karta, która zużywa tokeny i nie poprawia żadnej decyzji w próbie odbiorowej, wypada z aktywnego zestawu. Powtórzenie przy tej samej decyzji albo ujawnienie cudzego kontekstu zatrzymuje próbę.

## 5. Dowody dla symulatora Blood z 31.12.2026

- **Testy syntetyczne · narzędzia Blood 0.0.28 pod QEMU TCG, i3-2120 bez AVX2.** Przeszło 7/7 testów oraz `check`, `lint` i `build`.
- **Historie syntetyczne · gotowy program generic x86-64 i Python natywnie na i3-2120 bez AVX2.** [Niezależny odczyt](../../../tools/blood-core/recover.py) i [porównanie](../../../tools/blood-core/verify.py) dały jednakowy stan dla 51 prefiksów, powtarzalny wynik w oddzielnych procesach i 17 odrzuconych wejść. Oba programy odtworzyły zgodny stan także po 10 000 zdarzeń v1 tego prototypu. Oddzielny test bloków 1.x opisano poniżej.
- **Profil lokalny · program natywny na i3-2120 bez AVX2.** Na pojedynczej zagregowanej obserwacji narzędzi i względnej rezerwy pamięci hosta wynik `steady`. Bez sterowania usługą.
- **Koszt kompilacji · syntetyk, QEMU TCG, i3-2120 bez AVX2.** Pierwsza seria z 6578 liniami dała `check / build / test` w 17,70 / 13,98 / 10,80 s. Po korekcie atrybutów typów [generator](../../../tools/blood-core/scale.py) daje 6618 linii, odpowiednio 15,96 / 8,58 / 7,20 s. Największy RSS drugiej serii 430 724 KiB. Każda seria obejmuje jeden przebieg kolejnych poleceń pod QEMU na maszynie z [B0](ODBIOR.md). Generator tworzy 40 przestrzeni nazw z osiągalnymi wariantami regulatora w nowym katalogu tymczasowym. To obciążenie kompilatora o jednorodnej strukturze. Brakuje wyników dla zróżnicowanego silnika i maszyny natywnej.
- **Odtworzenie pomiaru.** `cd "$(python3 tools/blood-core/scale.py)"` z głównego katalogu repozytorium, potem po kolei `/usr/bin/time -v blood check`, `/usr/bin/time -v blood build` i `/usr/bin/time -v blood test`.

## 6. Pierwsza próba B0 na blokach 1.x

**31.12.2026 · syntetyk · i3-2120 bez AVX2.** Kompilator Blood 0.0.28 pod QEMU TCG. Program generic x86-64, Node 22.23.2 z natywnym modułem Rust i Python 3.14.4 działały natywnie. Pliki weryfikacji 1.x w użytym drzewie `1f670717` nie zmieniły się względem punktu odniesienia `3ff7592c`. Typ próby to zgodność wyniku. Nie wyznaczamy z niej p95.

Z głównego katalogu repozytorium z gotowym modułem N-API i zależnościami deweloperskimi uruchom [procedurę budowania](../../../skills/memphis-build-blood/SKILL.md).

```sh
bash skills/memphis-build-blood/scripts/build.sh core read
bash skills/memphis-build-blood/scripts/build.sh core b0
```

[Generator i sprawdziany](../../../tools/blood-core/b0.mts) składają 9998 bloków dziennika i dwie decyzje. Pierwszych 5000 bloków przechodzi przez archiwum JSONL gzip oraz weryfikator rotacji 1.x. Walidator TS sprawdza ciągłość po połączeniu z resztą. Rust przez `chain_validate` weryfikuje każdy blok z poprzednikiem. Wejście dla każdego procesu to świeża kopia JSONL z końcowym LF o SHA-256 `8d9ae6df960a4df99cc21224b66bd329cca92d599175ace0db57e6fa3b7db994`.

- [Blood](../../../engine/blood/core/snapshot.blood) w dwóch procesach oraz [niezależny Python](../../../tools/blood-core/recover_snapshot.py) odtworzyły tę samą pierwszą wiadomość, uporządkowane identyfikatory 101 wiadomości mimo równych czasów, wpis prywatny właściciela, poprzedni limit 40 zł, nowy 30 zł oraz powód. Zmianę modelu oznaczają tagi. Test nie uruchamia dostawcy. Numer źródła w symulatorze to indeks decyzji plus jeden, więc źródło 2 zastępuje 1.
- `b0` przyjmuje do 8 MiB zweryfikowanego, niesygnowanego eksportu w układzie tej próby. `b0-denied` zwraca `null` przed odczytem także dla pustego lub błędnego wejścia. To symulacja decyzji zaufanego wywołującego. Wybór argumentu CLI nie zapewnia uwierzytelnienia.
- Uszkodzoną treść, zmianę powiązania po rotacji oraz przerwę wykryły TS, Rust i Python. Blood odrzucił błędne powiązanie, przerwę i uciętą końcówkę bez częściowego wyniku. Weryfikacja skrótów nadal należy do 1.x. Powtórzenie pozycji w modelowym indeksie dało `rebuild`. Oryginał pozostał niezmieniony.

## 7. P1 · dwie sprawy i PULSE

**1.01.2027 · próba lokalna B0.** Wejście programu w [main.blood](../../../engine/blood/main.blood) obsługuje argumenty i strumienie. [Historia](../../../engine/blood/core/history.blood), [reguły](../../../engine/blood/core/state.blood), [zakres](../../../engine/blood/core/scope.blood), [projekcja](../../../engine/blood/core/projection.blood) i [PULSE](../../../engine/blood/core/pulse.blood) działają bez odczytu zegara, plików i sieci. Po kompilacji do ich uruchomienia wystarcza binarka i wejście. Pełny sprawdzian B0 wymaga także walidatorów 1.x oraz Pythona.

```sh
bash skills/memphis-build-blood/scripts/build.sh core read
BLOOD_NO_VERDICT_CACHE=1 bash skills/memphis-build-blood/scripts/build.sh core b0
engine/blood/memphis project A < tools/blood-core/example.p1
engine/blood/memphis project B < tools/blood-core/example.p1
engine/blood/memphis project-denied A < tools/blood-core/example.p1
python3 -B tools/blood-core/recover_snapshot.py project A < tools/blood-core/example.p1
engine/blood/memphis pulse < tools/blood-core/example.pulse
```

### Widok decyzji

[Przykład P1](../../../tools/blood-core/example.p1) zawiera sześć syntetycznych bloków z tą samą datą. Dwie sprawy współdzielą nazwę pierwszej sesji. A ma też wiadomość z innej sesji. Każda decyzja ma lokalny numer w obrębie sprawy oraz indeks i skrót oryginalnego bloku `decisions`. Identyfikator sprawy i numer źródła należy przekazywać razem.

| Wywołanie | Wynik |
| --- | --- |
| `project A` | Wiadomości 0 i 2, limit 30 zł ze źródła A/2 w bloku 2. Zastępuje 40 zł z A/1 w bloku 0. Powód „Zmniejszenie budżetu”. |
| `project B` | Wiadomość 1, limit 70 zł ze źródła B/1 w bloku 1. Brak poprzednika. |
| `project C` | `null`. Brak decyzji w tej sprawie. |
| `project-denied A`, `B` lub `C` | Identyczne `null` z LF i pusty stderr. Proces pomija stdin. |

**Format próby.** Pierwszy wiersz to `p1 J D`, gdzie J i D są oczekiwanymi liczebnościami dziennika i decyzji. Dalej UTF-8 JSONL z końcowym LF, do 8 MiB łącznie. Bloki obu łańcuchów można przeplatać. Każdy zachowuje własną numerację od zera i ciągłość `prev_hash`. W dzienniku wymagamy tagów `case:ID` i `session:ID`. Decyzja zawiera `limit poprzednik wartość` i cztery tagi w kolejności `case:ID`, `revision:N`, `initial` albo `supersedes:ID/N` oraz niepusty powód. Identyfikatory mają 1–64 znaki ASCII z zakresu `[A-Za-z0-9_-]`. Sprawa projektowa ma własną tożsamość. Łańcuch `cases` w 1.x zachowuje znaczenie [przypadków gramatycznych](../../../src/memory/case-types.ts).

**Granica zaufania.** Ten wąski format używa pól `type`, `tags`, `content` objętych [skrótem danych 1.x](../../../src/core/chain-hash.ts). [Generator](../../../tools/blood-core/b0.mts) weryfikuje skróty w TS i Rust. Python liczy je niezależnie. Blood zakłada zweryfikowane wejście, kontroluje kształt, łącza, wersje i przynależność korekty. Zmiana treści z zachowaniem skrótu wymaga odrzucenia przed wywołaniem Blood. Nagłówek wykrywa utratę końca przy zachowanych licznikach. Nie uwierzytelnia danych. Błędne wejście właściciela daje kod 2 bez częściowego widoku, również przy błędzie w ostatnim bloku innej sprawy.

Argument CLI symuluje grant testowy. Właściciel przekazuje cały zweryfikowany eksport, a Blood odczytuje także obce bloki w celu kontroli spójności. To stanowisko dla jednego właściciela. Oddzielna próba P2 wiąże tożsamość z zakresem przed połączeniem z magazynem. B0 nadal nie obsługuje dowolnego profilu ani wszystkich form [decyzji 1.x](../../../src/core/decision-chain.ts).

### PULSE jako wynik oceny

W 1.x [watchdog](../../../src/infra/runtime/heartbeat-watchdog.ts) zapisuje heartbeat po zmianie stanu lub co dziesięć cykli. Start i [zmiana trybu](../../../src/infra/tui-host/commands.ts) mogą zapisać `healthy` bez nowego pomiaru. W próbie Blood źródłem jest [osobna, znormalizowana próbka](../../../tools/blood-core/example.pulse). Pole `history` zawiera historię v1 odtwarzaną tą samą funkcją co `replay`. Po starcie może być puste. `now` i `started` oraz czasy obserwacji podaje host w sekundach. Odpowiedź zawiera tylko wersję, czas oceny, stan i kody przyczyn. PULSE nie uruchamia efektów ani nie przyznaje uprawnień.

| Obserwacja | Maksymalny wiek w tej próbie | Znaczenie |
| --- | --- | --- |
| `heartbeat` | 720 s | Żywy nadzór od bieżącego startu. Sam wpis o starcie lub zmianie trybu nie jest pomiarem. |
| `read`, `write`, `integrity` | 120 s | Odczyt, zdolność do trwałego zapisu i spójność mają osobne dowody. |
| `scheduler`, `worker` | 120 s | Gotowość wykonania z procesu usługi. Lokalny CLI bez instancji harmonogramu może pokazać `running=false`. |
| `slo`, próbka rezerwy w historii | 3600 s | SLO od hosta i ostatnia przyjęta obserwacja homeostatu. Pokwitowanie unieważnia poprzedni pomiar. |
| `backup`, `restore` | 24 h i 7 dni | Osobne dowody kopii i próby odtworzenia. Mogą pochodzić sprzed uruchomienia procesu. |

W `checks` każdy pomiar ma `name`, `measured` i `status` równy `ok`, `warn`, `fail` lub `unknown`. Powtórzenie nazwy, nieznane pole albo nieobsługiwany status odrzuca ramkę. Do 1 MiB na wejście. Obowiązuje kolejność od najpoważniejszego stanu. Wszystkie wykryte problemy pozostają w `issues`.

1. `unhealthy` przy świeżym `fail` dla heartbeat, odczytu, zapisu, spójności lub odtworzenia.
2. `degraded` przy ostrzeżeniu, pozostałych awariach, presji zasobów, HALT, odciążeniu lub operacji oczekującej na rozstrzygnięcie.
3. `unknown` przy brakujących, nieznanych, przyszłych lub nieświeżych dowodach albo bez nowej próbki po interwencji.
4. `healthy` wyłącznie po przejściu wszystkich wymaganych kontroli. [Przykład](../../../tools/blood-core/example.pulse) daje `{"schema":1,"as_of":10000,"health":"healthy","issues":[]}`. Usunięcie obserwacji `restore` daje `unknown` i `restore:missing`. Jej świeże `fail` daje `unhealthy`.

To profil testowy z obowiązkowym lokalnym Workerem. Czasy są parametrami eksperymentu. Integracja z aktywnym hostem, dobór polityki dla wyłączonych modułów oraz podłączenie TUI i GUI pozostają otwarte. Ten program nie zapisuje `PULSE.md` i nie zmienia decyzji watchdogów 1.x.

### Wynik kontroli P1

1.01.2027, i3-2120 bez AVX2, kompilatory Blood 0.0.28 i 0.0.30 przez QEMU TCG, kod generic x86-64 uruchomiony natywnie. Oba przebiegi z `BLOOD_NO_VERDICT_CACHE=1`. Na każdym 13 wykonanych i zaliczonych testów Blood, 0 uwag lint, 51 prefiksów, 17 błędnych historii i 10 000 zdarzeń. [Sprawdzian PULSE](../../../tools/blood-core/verify.py) objął m.in. każdą brakującą obserwację, granicę świeżości, odmowę przy duplikacie i brak potwierdzenia po interwencji.

Skrót starego eksportu 10 000 bloków z punktu 6 pozostał zgodny i jest teraz sprawdzany podczas próby. Nowa rodzina P1 obejmuje trzy profile, siedem widoków porównanych dwukrotnie z niezależnym Pythonem, dziewięć odmów z kontrolą pozycji deskryptora i siedemnaście odrzuconych wejść. Wśród nich jest korekta B/2 wskazująca A/1 mimo prawidłowych skrótów bloków. Na 0.0.30 osobna kopia sześciu plików `history`, `state`, `scope`, `snapshot`, `projection` i `pulse` przeszła `blood check` jako `Package { name: "memphis", src: ".", caps: [] }` bez `main.blood`. Była to próba wydzielenia biblioteki przed P2.

## 8. P2 · dostęp przed odczytem

**1.01.2027 · próba na Linuksie.** Właściciel pyta o limit sprawy A. W kanale lokalnym otrzymuje `{"value":30,"source":2,"supersedes":1}`. Przy tych samych prawach w kanale modelu otrzymuje `null`. Dopiero po dodaniu `export_limit` model może dostać ten sam wąski wynik. Próba nie wywołuje modelu ani nie przesyła telemetrii. Zmiana odbiorcy to decyzja zaufanego hosta.

1. [Program testowy](../../../tools/blood-core/access.py) tworzy prywatny katalog 0700, uruchamia jeden proces na żądanie i przekazuje na stdin syntetyczny grant, bieżącą politykę urządzenia oraz adres i tożsamość magazynu. [Host Blood](../../../engine/blood/p2.blood) przyjmuje klienta przez osobne gniazdo Unix 0600. Tożsamość procesu pochodzi z jądra Linuksa.
2. Klient wysyła `{"schema":1,"op":"limit","case_id":"A"}`. Każdy dokument wejściowy mieści się w 4096 bajtach UTF-8 i kończy wraz ze strumieniem. Powtórzone i dodatkowe pola, nieznana operacja i niepoprawne identyfikatory powodują odmowę. Ten jednorazowy format służy wyłącznie P2. [Plan protokołu wielożądaniowego](MAKSIMUM-BLOOD.md#host-blood-i-interfejsy-klientów) pozostaje do realizacji.
3. [Reguła authorize](../../../engine/blood/core/admission.blood) porównuje UID, PID, profil, sprawę, urządzenie, generację, odwołanie, czas wygaśnięcia w sekundach Unix, rolę, prawo odczytu i prawo eksportu do modelu. Pozytywna decyzja daje klucz złożony z profilu i sprawy. Dopiero wtedy host łączy się z magazynem. Przed przekazaniem klucza kontroluje tożsamość drugiego końca i ponownie czas. Po pobraniu sprawdza czas, klucz i kolejność rewizji.
4. Magazyn przechowuje wyłącznie bieżące limity. Dla A i B wylicza je [niezależny czytnik P1](../../../tools/blood-core/recover_snapshot.py). Dodatkowy profil ma własną sprawę A z limitem 77. W odpowiedzi nie ma treści wiadomości, przyczyny decyzji ani danych o sesji. Odmowa i brak rekordu zwracają te same bajty `null` z LF.

| Próba | Oczekiwany kontakt z magazynem |
| --- | --- |
| 51 odmów, m.in. gość, inny profil, odwołanie, zmiana generacji, drugi proces o tym samym UID, brak zgody na eksport, wadliwe dane | Zero połączeń, pusty stdout i stderr hosta, w katalogu testu tylko dwa gniazda |
| Uprawniony odczyt A, B lub brakującej C | Jedno zapytanie tylko o właściwy klucz |
| Niezgodny PID magazynu | Jedno połączenie, zero wysłanych bajtów klucza |
| Cudzy klucz, błędna rewizja, nadmiarowe pole, błędne kodowanie lub rozmiar odpowiedzi | Jedno zapytanie, zero ujawnionych danych |

**Granica próby.** Test ufa rodzicowi i zawartości przygotowanej projekcji. PID może zostać ponownie użyty. Nie ma jeszcze wystawcy sesji produkcyjnych, ciągłego sprawdzania odwołań, izolacji wrogiego adaptera ani ochrony przed klientem blokującym odczyt. Limit czasu procesu wymusza program testowy. Sprawdzamy bajty i ślady w badanych kanałach. Nie sprawdzamy stałości czasu odpowiedzi. Polecenia P1 pozostają narzędziami do pracy na własnym eksporcie.

### Kontrola wywołań

[Skrypt](../../../tools/blood-core/check_effects.py) sprawdza manifest `caps: []` i niedozwolone deklaracje, następnie analizuje wywołania w LLVM IR programu. Zaczyna od wszystkich wyemitowanych funkcji pakietu, także pomocniczych, i wymaga obecności ośmiu wskazanych wejść. Porównuje rozstrzygnięte symbole z listą dozwolonych wywołań biblioteki standardowej. Śledzi je do operacji pierwotnych, zarządzania pamięcią i pułapek kompilatora. Odrzuca nierozpoznane wywołania pośrednie. Ufa przypiętemu kompilatorowi i wymienionym operacjom wykonawczym. Funkcje pominięte przez kompilator nie trafiają do grafu. Zmiana wersji i sposobu generowania IR wymaga ponownego przeglądu.

Na obu kompilatorach `blood check` odrzucił zegar i plik przez `service_wiring`. Dwa wywołania ukryte w dodatkowej funkcji przeszły do IR. Kontrola odrzuciła `std.perf.now_ns` jako `std.rt.monotonic_ns` oraz `std.dbg` pod własną nazwą. Zmiana sekundy zegara hosta w trakcie ważności grantu nie zmieniła bajtów odpowiedzi.

### Odtworzenie P2

```sh
bash skills/memphis-build-blood/scripts/build.sh core read
BLOOD_NO_VERDICT_CACHE=1 bash skills/memphis-build-blood/scripts/build.sh core b0
```

Na i3-2120 pod QEMU TCG z Clang 21 i natywnie uruchamianym wynikiem generic x86-64 wersje 0.0.28 i 0.0.30 zaliczyły po 14 testów Blood bez pamięci wyników, 0 uwag lint, 51 prefiksów, 17 błędnych historii i 10 000 zdarzeń. Zgodne wyniki P1 i PULSE oraz skrót eksportu z punktu 6. Graf zawierał 43 funkcje rdzenia, po uwzględnieniu biblioteki standardowej odpowiednio 364 i 365 ciał funkcji. [CI](../../../.github/workflows/blood-core.yml) używa zweryfikowanego archiwum 0.0.30 i osobnej kompilacji `--dev`. Pełne porównanie B0 obejmuje dodatkowo TS i Rust N-API.

## 9. P3 · kontrola Rust

**1.01.2027 · próba lokalna.** [Blood](../../../engine/blood/core/state.blood) i [niezależna biblioteka Rust](../../../tools/blood-core/rust-control/src/lib.rs) rozdzielają obliczenie decyzji i jej zastosowanie. `decide` pracuje na kopii. `apply` porównuje cały stan wejściowy z bieżącym. Odmawia przy innej wartości limitu nawet wtedy, gdy numer i czas ostatniego zdarzenia są identyczne. Powtórzenie tej samej zmiany też jest błędem. W Blood `step` łączy te wywołania. Widok limitu tworzy `recall` w Blood i `view` w Rust.

**Przykład.** Po zdarzeniu 3 z [historii](../../../tools/blood-core/example.events) występuje `proposal={"id":3,"action":"shed_optional"}`. Zdarzenie 4 daje `decision="reconcile"` i `pending=3`, a pole `proposal` jest puste. Dopiero pokwitowanie 5 zmienia `limited`. Odtworzenie nie uruchamia żadnej z tych operacji.

```sh
head -n 3 tools/blood-core/example.events | engine/blood/memphis p3
head -n 4 tools/blood-core/example.events | engine/blood/memphis p3
```

Polecenie `p3` jest stanowiskiem testowym właściciela. Wypisuje pełny raport v1, propozycję ostatniego kroku oraz oba widoki prywatnego limitu. Tylko pole `guest` reprezentuje wynik dla gościa. Nie wolno przekazywać mu całej ramki. Publiczny format `replay` pozostaje bez zmian. Blood rozpoznaje nową propozycję po zgodności niezerowego `pending` z numerem kroku. Rust tworzy ją bezpośrednio w regule.

### Co porównano

| Próba | Wynik |
| --- | --- |
| [Wspólne historie](../../../tools/blood-core/vectors.py) i [przypadki graniczne](../../../tools/blood-core/compare.py) | 123 różne poprawne prefiksy, 17 rodzajów decyzji. Zgodne stan, decyzja, identyfikator i rodzaj propozycji oraz widoki właściciela i gościa. Osobno pełny przebieg 10 000 zdarzeń. |
| Uszkodzenia | 17 błędnych wejść i 123 uszkodzone końcówki. Obie binarki zwróciły kod 2 bez wyniku i bez śladu na stderr. [Python](../../../tools/blood-core/recover.py) niezależnie odrzucił te same wejścia. |
| [Dostęp P2](../../../tools/blood-core/access.py) | Na każdym hoście 51 odmów bez połączenia z magazynem. Sprawdzono też zgodę na eksport liczby do modelu, inny profil, nieobecny rekord i podmienione wyniki. |
| [PULSE](../../../tools/blood-core/verify.py) | 45 prób dla każdego programu, w tym brak danych, rozstrzygnięcie bez nowego pomiaru, błędna ramka i powrót do `healthy`. |
| Kontrola zależności | Oba kompilatory Blood odrzuciły usługi zegara i plików. Graf zatrzymał licznik i `dbg`. W Rust `cargo check --lib` odrzucił `std::time` i `std::fs` z E0433 w bibliotece `no_std`. |

Python oblicza stan i sprawdza widoki oraz propozycję wynikającą ze stanu. Nazwę decyzji porównujemy między Blood i Rust. Osiem przypadków ma dodatkowo ręcznie ustalony klucz. Błędne wejście nie wytwarza raportu ani zlecenia. W tej próbie urządzenia wykonawcze są odłączone. Zachowanie prawdziwych wykonawców po awarii wymaga oddzielnej próby B2.

**Dwa wykryte problemy.** Pierwsza wersja [hosta Rust](../../../tools/blood-core/rust-control/driver/src/main.rs) ujawniała nazwę gniazda przed rozpoczęciem nasłuchu. Teraz publikuje gotowe gniazdo atomowo z `RENAME_NOREPLACE`. Drugi problem dotyczył PULSE. Domyślne dekodowanie struktury przez Serde przyjęło `["heartbeat",9500,"ok"]` jako prawidłowy pomiar, co przy pozostałych poprawnych danych dawało `healthy`. [Dekoder](../../../tools/blood-core/rust-control/src/object.rs) wymaga teraz obiektu JSON z nazwanymi polami, również dla zagnieżdżonych pomiarów, grantu i polityki. Obie wersje Blood i Rust odrzucają wadliwą ramkę.

### Granice porównania

Biblioteka Rust to odrębny pakiet testowy `no_std` z `alloc` i Serde. Sterownik na Linuksie używa standardowego środowiska Rust, serde_json i rustix. [Blokada wersji](../../../tools/blood-core/rust-control/Cargo.lock) jest niezależna od produkcyjnego Cargo. Blood używa własnej biblioteki standardowej. Zakaz `std` wykrywa wskazane dwa importy. Nadal trzeba kontrolować zależności, jawne dołączenie `std` i kod natywny. Próba nie dowodzi pełnej izolacji.

P3 obejmuje historię v1, kontrolę dostępu P2, bieżącą projekcję limitu i [ocenę PULSE w Rust](../../../tools/blood-core/rust-control/src/pulse.rs). Dla eksportów bloków P1 niezależnym czytnikiem pozostaje Python. Nie zmieniono usługi 1.x, jej profilu ani uprawnień użytkowników.

### Odtworzenie P3

```sh
bash skills/memphis-build-blood/scripts/build.sh core read
BLOOD_NO_VERDICT_CACHE=1 bash skills/memphis-build-blood/scripts/build.sh core b0
# Samo porównanie z gotowym silnikiem
python3 -Bu tools/blood-core/p3.py engine/blood/memphis --mutations
```

[Skrypt P3](../../../tools/blood-core/p3.py) tworzy tymczasowe katalogi kompilacji i mutacji. Cargo potrzebuje dostępu do pakietów z blokady lub lokalnej pamięci podręcznej z opcją `--offline`. W [CI](../../../.github/workflows/blood-core.yml) ten sam sprawdzian działa na Linuksie z Blood 0.0.30. W obu wersjach Blood przy wyłączonej pamięci wyników wykonano po 15 testów, lint zwrócił 0 uwag. Rust zaliczył trzy testy integracyjne.

### Wykrywanie celowo błędnych reguł

Każdy z trzech błędów wstawiono osobno do kopii kodu obu języków. [Osiem prób](../../../tools/blood-core/compare.py) ma stałą kolejność i niezależne oczekiwane decyzje. Każdy przebieg kończy się przy pierwszej różnicy. Czas obejmuje start kolejnych procesów, odczyt i sprawdzenie decyzji. Kompilację wykonano wcześniej. Awaria lub błąd budowy przerywa sprawdzian.

| Zmiana | Pierwsza różnica | Blood 0.0.28 | Rust w serii 0.0.28 | Blood 0.0.30 | Rust w serii 0.0.30 |
| --- | --- | ---: | ---: | ---: | ---: |
| Próg odciążenia 10 → 9% | Próba 2, rezerwa 10% | 3,213 | 8,982 | 5,217 | 13,053 |
| Maksymalny wiek próbki 3600 → 3599 s | Próba 4, wiek 3600 s | 6,633 | 10,590 | 18,962 | 24,426 |
| Próg powrotu 20 → 21% | Próba 6, rezerwa 20% | 9,511 | 10,211 | 8,863 | 46,635 |

Mediany w ms z pięciu przebiegów na wariant. W każdej serii oba programy wykryły 3/3 błędy we wszystkich powtórzeniach. Na wersjach bez zmian było zero fałszywych alarmów. Linux, i3-2120, rustc 1.95.0 i Cargo w trybie dev. Kompilatory Blood pod QEMU TCG z Clang 21 i `--dev`, binarki generic x86-64 uruchomione natywnie. Serie wykonywano równolegle na obciążonym hoście. Widoczny rozrzut czasu dla tego samego Rust wyklucza wnioskowanie o przewadze wydajnościowej.

To wynik kontroli automatycznej. Czas przeglądu przez człowieka i odsetek jego przeoczeń pozostają niezmierzone. [D3](LOGIKA.md#9-d3--architektura-i-wybór-języka) nadal wymaga osobnego uzasadnienia.

## 10. P4 · magazyn

**Co wiadomo po odczycie.** Właściciel pyta o „budżet”. W podpisanej próbce dostaje numery `[2, 0]` w kolejności ustalonej przez FTS5. Przy limicie 1 dostaje `[2]`. Gdy dostępny jest tylko indeks, odpowiedź zawiera liczbę trafień do limitu i pustą listę numerów. Podpis bloku obejmuje dane źródłowe. Kolejność trafień, wycinek tekstu i metadane indeksu nie mają takiego poświadczenia. Powodzenie tej próby nie wystarcza do ogłoszenia `healthy` przez PULSE.

### Kto za co odpowiada

1. [Host linuksowy](../../../engine/blood/p2.blood) dostaje uprawnienia od procesu nadzorującego, sprawdza UID i PID obu końców połączenia oraz ważność zgody przed odczytem i przed wydaniem wyniku. Żądanie klienta zawiera wersję, operację, frazę i limit. [Rdzeń Blood](../../../engine/blood/core/search.blood) wymaga właściciela, zgodnego urządzenia i profilu, lokalnego odbiorcy, zakresu `journal` i osobnego `read_search`. Odrzuca limity poza 1–100, znaki kontrolne ASCII poniżej 32 i frazy powyżej 256 bajtów. Cytuje frazę dla FTS5, w tym cudzysłowy. Odrzuca obce odpowiedzi, powtórzone numery oraz wyciek identyfikatora w trybie audytu. Błąd daje `null`.
2. [Adapter](../../../tools/blood-core/sqlite_snapshot.py) przyjmuje kopię przypisaną przez nadzorcę do jednego profilu testowego. Operator przygotowuje ją osobno przed obsługą zapytań. Dwa odczyty pliku i WAL muszą dać te same bajty i metadane. Zmiana zestawu plików lub obecność dziennika wycofywania przerywa próbę. Oryginał otwieramy jako plik tylko do odczytu. SQLite odtwarza pamięć współdzieloną na prywatnej kopii i przez API backup zapisuje zatwierdzony stan. Sprawdzamy integralność bazy oraz zgodność FTS5 z zewnętrzną tabelą treści. Po zamknięciu kopii odczyt korzysta z `mode=ro&immutable=1` i `query_only`. Plik z WAL, SHM lub dziennikiem jest w tej fazie odrzucany.
3. [Most do memphis-core](../../../tools/blood-core/signature-probe/src/main.rs) tworzy jednorazową parę kluczy i podpisuje cztery syntetyczne bloki. Nadzorca zachowuje oczekiwany klucz publiczny i końcowy skrót przed próbami uszkodzenia. Przy odczycie weryfikator sprawdza cały dostarczony dziennik przez `validate_block_strict`, ciągłość, podpisującego i koniec historii. Adapter porównuje z blokami wszystkie wpisy tej próbki, także poza wynikiem wyszukiwania. Brak lub błąd dowodu nie przełącza żądania na audyt.
4. [Wzorzec 1.x](../../../tools/blood-core/p4-reference.mts) sprawdza te same dane przez `canonicalHash` i NAPI w trybie ścisłym. Buduje drugą bazę w pamięci, uruchamia dwukrotnie `runMigrations` i używa `deriveExactSearchEntry` oraz `SqliteMemorySearchRepository`. Z serializacji tej bazy odczytujemy ponownie te same wyniki przez Blood. Do klienta nie trafiają treści ani wycinki.

### Wynik z 1.01.2027

Linux, i3-2120, kompilatory Blood 0.0.28 i 0.0.30 pod QEMU TCG, wykonanie generic x86-64 natywnie, SQLite 3.46.1 po stronie Pythona. Obie wersje wykonały 16/16 testów Blood przy wyłączonej pamięci wyników. Kontrola grafu objęła 61 funkcji rdzenia i odrzuciła cztery celowe naruszenia. Przy cytowaniu frazy użyto ograniczonego podziału tekstu. Wywołanie `std.text.replace` na 0.0.28 prowadziło do pośredniego wywołania w `str_from_writer`, którego kontrola grafu nie rozstrzyga.

| Próba | Wynik |
| --- | --- |
| Dostęp | 17 odmów bez wysłania zapytania do magazynu, w tym sprawdzenie tożsamości magazynu już po połączeniu. 8 odrzuconych wadliwych odpowiedzi. |
| Odczyt | 6 zapytań FTS5 obejmujących polskie znaki, cudzysłowy, operator jako tekst, limit i tag. Trzy porównania na bazie z TypeScript. |
| Dowody | 12 odrzuconych wariantów. Zmiana ostatniego bloku spoza wyniku unieważnia całą odpowiedź. |
| Migracja i blokada | DDL 1.x od v8 do v11 z zachowaniem sesji. Zmiana WAL podczas kopiowania odrzucona. Przy aktywnym piszącym drugi zapis dostał `SQLITE_BUSY`. W odtworzeniu jest zatwierdzony zapis z WAL, brak niezatwierdzonego usunięcia. |
| Odtwarzanie | Niezależny katalog bez plików pomocniczych daje tę samą kolejność. Zapis do czytnika odrzucony. Pliki źródłowe bazy i WAL oraz gotowa kopia zachowały bajty i metadane sprawdzane przez test. Odrzucono rozbieżny indeks i podmienioną treść. |

Odrębna lokalna próba na kopii bieżącego indeksu 1.x przeszła w trybie licznika. Prywatne dane i wynik zapytania pozostają poza repozytorium. To próba stabilnego przedziału odczytu na Linuksie. Nie obejmuje gwarancji kopii przy ciągłym zapisie, odzyskania po zaniku zasilania ani pełnej migracji profilu. Próba podpisów dotyczy krótkich, kanonicznych wpisów dziennika z jednym kluczem. W produkcji potrzebne są niezależne zaufane źródło punktu kontrolnego, izolacja profili, rotacja kluczy i obsługa historii bez podpisów.

### Powtórzenie

```bash
bash skills/memphis-build-blood/scripts/build.sh core build
python3 -Bu tools/blood-core/p4.py engine/blood/memphis
python3 -Bu tools/blood-core/p4.py engine/blood/memphis --reference
```

[Próba P4](../../../tools/blood-core/p4.py) wymaga Linuksa, Pythona 3.11+ z FTS5 i Cargo z zależnościami z blokady. CI wykonuje wariant syntetyczny. `core b0` dodaje lokalny wzorzec z Node, tsx, better-sqlite3 i zbudowanym NAPI. Osobny tryb `--profile-copy` wymaga wskazania pliku 1.x i prywatnej przestrzeni roboczej na `/dev/shm`. Nie wchodzi do automatycznej budowy.

**Osobna próba zamiennika.** Na tym samym [jednorazowym indeksie](B0-2027-01-01.md) wersja 0.0.30 i [nowsze źródła bsqlite](https://github.com/Memphis-Chains/blood/tree/286b98cdebf6521ea1184864db2269b561ef9872/pkg/bsqlite) uzyskały po 6/8. Nowszy CLI obsłużył MATCH, BM25 i cztery próby WAL. Zwrócił `unsupported SQLite feature` dla `snippet()` i pełnego zapytania. Pierwszą budowę nowszych źródeł kompilatorem 0.0.30 pod QEMU przerwał SIGSEGV. Powtórzenie z `--dev`, stosem 64 MiB i `qemu-x86_64 -cpu max -s 67108864` powiodło się. Zmieniono dwa warunki jednocześnie, więc przyczyna awarii pozostaje nieustalona. Do 8/8 zostaje oryginalny SQLite. [P5](MAKSIMUM-BLOOD.md) obejmuje koszty, dwie maszyny i wyjście bez Blood.
