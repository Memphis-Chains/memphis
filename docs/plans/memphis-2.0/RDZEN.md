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

[Stan i reguły](../../../engine/blood/state.blood) · [Wejście i wyjście](../../../engine/blood/main.blood) · [Testy](../../../engine/blood/state_tests.blood)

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

- [Blood](../../../engine/blood/snapshot.blood) w dwóch procesach oraz [niezależny Python](../../../tools/blood-core/recover_snapshot.py) odtworzyły tę samą pierwszą wiadomość, uporządkowane identyfikatory 101 wiadomości mimo równych czasów, wpis prywatny właściciela, poprzedni limit 40 zł, nowy 30 zł oraz powód. Zmianę modelu oznaczają tagi. Test nie uruchamia dostawcy. Numer źródła w symulatorze to indeks decyzji plus jeden, więc źródło 2 zastępuje 1.
- `b0` przyjmuje do 8 MiB zweryfikowanego, niesygnowanego eksportu w układzie tej próby. `b0-denied` zwraca `null` przed odczytem także dla pustego lub błędnego wejścia. To symulacja decyzji zaufanego wywołującego. Wybór argumentu CLI nie zapewnia uwierzytelnienia.
- Uszkodzoną treść, zmianę powiązania po rotacji oraz przerwę wykryły TS, Rust i Python. Blood odrzucił błędne powiązanie, przerwę i uciętą końcówkę bez częściowego wyniku. Weryfikacja skrótów nadal należy do 1.x. Powtórzenie pozycji w modelowym indeksie dało `rebuild`. Oryginał pozostał niezmieniony.

**Kolejny krok.** Porównać bibliotekę Rust wykonującą te same decyzje z Blood, sprawdzić prawdziwy indeks SQLite i odmowę na granicach adapterów. [Warunki B0](ODBIOR.md) obejmują także próby kosztu zmian oraz natywną serię na AVX2. Zapis na profilach testowych pozostaje w B2. Agora, Matrix, Worker i reguły Memphis-ML czekają poza rdzeniem.
