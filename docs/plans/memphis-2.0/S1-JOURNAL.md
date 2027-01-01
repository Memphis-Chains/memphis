# S1 · 10 000 podpisanych bloków na dysku

[Ultraplan 0.6](MAKSIMUM-BLOOD.md) · [Kryteria B0](ODBIOR.md) · [Pytania S1](../../research/memphis-2.0/S1-BLOOD.md) · 1 stycznia 2027

**Wynik próby.** Blood potrafi poprowadzić zapis od pierwszego wpisu do potwierdzenia całej partii i sprawdzić ją po wyjściu procesu. Test wykorzystuje rzeczywistą bibliotekę podpisów Memphis 1.x. Na dysku powstał nowy plik JSONL o długości 5 546 670 bajtów. Wspólne z 1.x są bloki i ich reguły walidacji. Kontener plikowy S1 służy wyłącznie do pomiaru.

**[Powrót po przerwaniu](#powrót-po-przerwaniu)** rozszerza prototyp o drugą ścieżkę. W pierwotnej próbie cały punkt kontrolny żyje w pamięci. Przy wznowieniu nadzorca odczytuje z dysku wcześniej zatwierdzony zamiar i ponownie sprawdza dowody.

## Jak powtórzyć

Z głównego katalogu repozytorium na Linuksie, z Pythonem 3.11+, Cargo i kompilatorem Blood w PATH. Zależności Rust są przypięte w [Cargo.lock](../../../tools/blood-core/signature-probe/Cargo.lock).

```bash
export BLOOD_NO_VERDICT_CACHE=1
bash skills/memphis-build-blood/scripts/build.sh core build
python3 -Bu tools/blood-core/s1.py engine/blood/memphis
```

Dla kontroli z lokalnym TypeScript i gotowym NAPI 1.x dodaj `--reference` do ostatniego polecenia. Pełny przebieg `bash skills/memphis-build-blood/scripts/build.sh core b0` obejmuje to porównanie. [CI](../../../.github/workflows/blood-core.yml) uruchamia próbę z Rust bez zależności Node. Nadzorca usuwa swój katalog roboczy po sprawdzeniu wszystkich wyników, również po błędzie.

## Co się dzieje przy zapisie

1. [Nadzorca](../../../tools/blood-core/s1.py) zakłada prywatny katalog pod `target/blood/`, nadaje mu znacznik `s1-fixture` i tworzy pliki [bramki 1.x](../../../scripts/writer_lease.py). Uruchamia w nim adapter i host. Na stdin hosta przekazuje wersję 1, UID i PID adaptera oraz oczekiwany stan początkowy.
2. [Host Blood](../../../engine/blood/s1.blood) sprawdza znacznik. Trzyma współdzieloną blokadę `writer-ingress.lock` podczas sprawdzania stanu bramki i przejmowania wyłącznej blokady `writers.lock`. Po dopuszczeniu zwalnia bramkę, zachowuje wyłączność i sprawdza tożsamość procesu po drugiej stronie gniazda Unix. Oba tryby wymagają wyłączności. Zamknięta bramka zatrzymuje próbę nawet po zwolnieniu ostatniej blokady piszącego.
3. [Czysty rdzeń Blood](../../../engine/blood/core/journal.blood) wyznacza indeks od 0 do 9999, poprzedni skrót, nazwę `journal`, znacznik czasu oraz treść z polskimi znakami i cudzysłowem. Tagi identyfikują próbę i numer wpisu. Przy pierwszym wpisie poprzednim skrótem jest 64 razy zero.
4. [Adapter Rust](../../../tools/blood-core/signature-probe/src/bin/s1.rs) w trybie zapisu tworzy jednorazową parę kluczy w pamięci. Dla każdej propozycji używa `sign_block` i `MemoryChain.append_strict` z 1.x. Zwraca zatwierdzony blok. Blood sprawdza zgodność z propozycją, format pól, ciągłość i stałość podpisującego. Dopiero wtedy dopisuje jeden wiersz. Przyjmuje najwyżej 1024 bajty z LF na wiersz. W danej chwili oczekuje na jedną odpowiedź.
5. Plik `s1-journal.jsonl` powstaje w trybie wyłącznego utworzenia. Po 10 000 dopisaniach Blood synchronizuje plik, zamyka go i synchronizuje katalog. Nadzorca porównuje wynik procesu Blood z osobnym raportem adaptera. Oba muszą potwierdzić tę samą liczbę, publiczny klucz podpisującego i skrót ostatniego bloku. Punkt kontrolny pozostaje w pamięci nadzorcy poza badanym plikiem.

## Co się dzieje przy weryfikacji

Nowy proces Blood dostaje ten punkt kontrolny. Wczytuje zwykły plik do 10 240 000 bajtów, wymaga dokładnie 10 000 pełnych wierszy i sprawdza każdy wpis. Nowy proces Rust działa w trybie weryfikacji bez klucza prywatnego. Wymaga kodowania wytworzonego przez adapter i potwierdza każdy skrót dopiero po ścisłej walidacji podpisu i powiązań. Nadzorca sprawdza zgodność obu raportów z pierwotnym punktem kontrolnym oraz porównuje bajty przed odczytem i po nim.

[Kontrola TypeScript](../../../tools/blood-core/s1-reference.mts) niezależnie odtwarza oczekiwaną treść i skróty przez `canonicalHash`. NAPI 1.x sprawdza wszystkie podpisy w trybie ścisłym z poprzednim blokiem oraz odrzuca trzy zmienione podpisy. NAPI i adapter korzystają z tej samej implementacji kryptografii.

## Próby negatywne

| Zdarzenie | Wymagany wynik |
| --- | --- |
| Aktywny piszący, okno serwisowe, trwałe zamknięcie, obcy PID, zły znacznik lub powtórzone pole bramki | Sześć odmów przed utworzeniem dziennika |
| Powtórzenie udanej partii | Odmowa i identyczne bajty oryginału |
| Zmiana podpisu, skrótu, poprzednika, podpisującego, tagu, treści, pól, kodowania, liczby lub kolejności wierszy | 15 kopii odrzuconych bez częściowego raportu, w tym zły podpis ostatniego bloku |
| Zmieniony klucz lub końcowy skrót w punkcie kontrolnym | Obie odmowy mimo niezmienionego pliku |
| Limit pliku 1250 bajtów narzucony procesowi Blood przez Linux | Dwa pełne wpisy i fragment trzeciego, brak potwierdzenia. Po ponownej próbie i po weryfikacji pozostaje tych samych 1250 bajtów |

## Powrót po przerwaniu

**Jedna operacja, jeden dziennik testowy.** Po restarcie nie ma prywatnego klucza. Dlatego przed rozpoczęciem właściwego zapisu Blood zachowuje na dysku podpisaną partię. Zatwierdzony zamiar pozwala dokończyć tylko tę partię. Pierwotne `s1-append` i `s1-verify` zachowują poprzednie zachowanie. Stary plik bez takiego dowodu pozostaje nierozstrzygnięty.

### Próba automatyczna

```bash
python3 -Bu tools/blood-core/s1.py engine/blood/memphis --recovery --reference
```

Wymagania są takie jak dla S1. W CI pomijamy `--reference`. Próba tworzy nowy katalog, uruchamia kolejne procesy i sprząta po sobie. [Nadzorca w Pythonie](../../../tools/blood-core/s1_recovery.py) rozdziela pliki profilu i zaufany katalog `trust`. Każdy restart uruchamia świeży interpreter. Dostaje ścieżki do testu i programów. Punkt kontrolny, pozycję zapisu i oczekiwany skrót ustala od nowa z dysku.

| Stan trwały | Zachowanie podczas startu |
| --- | --- |
| Brak wiarygodnego punktu kontrolnego | Wstrzymać zapis i zachować dowody. Nigdy nie tworzyć nowej partii przy starcie. |
| `prepared` i dokładny początek partii | Sprawdzić podpisy i cały dotychczasowy fragment. Dopisać tylko brakujące bajty. |
| `prepared` i cały plik | Ponownie zsynchronizować i sprawdzić dane. Opublikować potwierdzenie bez ponownego dopisania. |
| `committed` | Sprawdzić cały dziennik w trybie odczytu i zwrócić ten sam wynik. Kopia przygotowawcza może już nie istnieć. |
| Konflikt lub ubytek danych po zatwierdzeniu | Zwrócić `reconcile` w demonstracji. Bez automatycznego skracania, nadpisywania ani ponownego podpisu. |

1. **Przygotowanie.** [Host Blood](../../../engine/blood/s1.blood) pod blokadą tworzy pusty plik docelowy i zapisuje całą podpisaną partię jako `s1-prepared.jsonl`. Nadzorca porównuje wynik z osobnym raportem adaptera. W `trust/checkpoint.json` zapisuje wersję, identyfikator operacji, fazę, urządzenie i numer i-węzła pliku docelowego, rozmiar partii, liczbę bloków, publiczny klucz podpisującego i końcowy skrót. Najpierw synchronizuje plik tymczasowy, potem atomowo zastępuje nazwę docelową i synchronizuje katalog. Utrzymuje wyłączną blokadę katalogu nadzorcy przez całą operację.
2. **Wznowienie.** Host sprawdza tożsamość operacji, bramkę, blokadę i proces adaptera. Nowy weryfikator bada 10 000 podpisów. [Reguła Blood](../../../engine/blood/core/journal.blood) porównuje bajty, w tym urwany znak UTF-8. Przy zgodności host dopisuje brakującą część do otwartego pliku, synchronizuje go i odczytuje z tego samego deskryptora. Wymaga pełnej zgodności z przygotowaną partią i synchronizuje katalog.
3. **Potwierdzenie.** Nadzorca sprawdza dwa raporty i tożsamość pliku, trwale zmienia fazę na `committed` i dopiero wtedy odpowiada. Jeśli zniknie po publikacji, kolejny start weryfikuje zapis bez zmiany zawartości i czasu modyfikacji.

### Wynik z 1 stycznia 2027

Na i3-2120 oba kompilatory Blood (0.0.28 i 0.0.30) pracowały przez QEMU TCG. Każdy przebieg zaliczył 21 z 21 testów bez pamięci wyników. Kontrola efektów objęła 77 funkcji rdzenia. Programy wynikowe i adapter działały natywnie.

- Po `SIGKILL` nadzorcy w trzech punktach odtworzono 10 000 wpisów. Przerwania następowały po przygotowaniu, po synchronizacji dziennika oraz po utrwaleniu wyniku przed odpowiedzią. Wymuszone ograniczenie rozmiaru zatrzymało zapis na 1250 bajtach. Po wznowieniu plik miał 5 546 670 bajtów zgodnych z przygotowaną partią.
- Weryfikator Rust zatrzymany po pierwszym bloku pozostawił gniazdo Unix. Nowy proces użył własnego katalogu gniazda. Stary wpis pozostał nietknięty.
- Odrzucono 10 przypadków braku lub błędu punktu kontrolnego, podmianę pliku oraz dodatkowe dowiązanie twarde. Siedem prób wznowienia zatrzymały blokada, zamknięta bramka, inna operacja, dwie zmiany przygotowanej partii, obcy klucz i niezgodny początek pliku. Po zatwierdzeniu odrzucono również ubytek danych mimo dostępnej kopii.

### Zachowana demonstracja

Po zbudowaniu rdzenia użyj na Linuksie poniższych poleceń w repozytorium. `prepare` jest jednorazowe i odmawia, gdy katalog demonstracji już istnieje. Przy kolejnym uruchomieniu wykonaj tylko `boot`.

```bash
python3 -B tools/blood-core/s1_recovery.py prepare
python3 -B tools/blood-core/s1_recovery.py boot
```

Demonstracja pozostaje w ignorowanym przez Git katalogu `target/blood/s1-demo`. Czyszczenie wyników budowy może ją usunąć. Dane podpisane zajmują około 11 MB wraz z kopią przygotowawczą. Dostęp do rzeczywistego profilu i instalacja usługi pozostają poza próbą. Gdy stan jest niepewny, program kończy się kodem 2 i podaje `reconcile`. Zachowaj katalog do wyjaśnienia wyniku.

**Granica zaufania.** Prywatny katalog nadzorcy musi być chroniony przed zmianą i cofnięciem. Format sam nie chroni przed podmianą całego zaufanego katalogu. Numer i-węzła wiąże próbę z tym systemem plików. Powrót po skopiowaniu na inne urządzenie wymaga osobnego protokołu. Przerwanie procesu nie symuluje zaniku zasilania ani awarii dysku. PULSE potrzebuje odrębnych, świeżych pomiarów.

## Pomiary lokalne pierwszego zapisu

1 stycznia 2027, Linux x86-64, lokalny ext4, i3-2120, Clang 21. Kompilatory Blood pracowały przez QEMU TCG, a programy generic x86-64 i adapter Rust w trybie release działały natywnie. Każdy wiersz to jedna próba na osobnym profilu podczas innych lokalnych testów. Różne tryby budowy i obciążenie wykluczają porównanie wydajności wersji.

| Blood | Testy bez pamięci wyników | Zapis partii | Ponowna weryfikacja | Zgodne bloki 1.x |
| --- | ---: | ---: | ---: | ---: |
| 0.0.28, build | 20/20 | 4,059 s | 2,414 s | 10 000 |
| 0.0.30, build --dev | 20/20 | 4,859 s | 3,231 s | 10 000 |

Oba przebiegi zaliczyły próby negatywne. Kontrola efektów objęła 76 funkcji rdzenia w każdej wersji. Wyniki P5 dla 5255 linii dotyczą [wcześniejszego stanu projektu](https://github.com/Memphis-Chains/memphis/tree/351c4154ede4229a47a8731e3bdac8e861f46876). Przy kolejnych porównaniach szkieletu trzeba ponownie sprawdzić skróty źródeł.

## Jak interpretować wynik

**B0 pozostaje otwarte.** Próba dotyczy jednej partii i współpracujących procesów w zaufanym katalogu. Zapis wywołuje synchronizację raz na partię. Pomiar obejmuje proces Blood, komunikację z działającym adapterem i pracę nad 10 000 wpisów. Start adaptera, przygotowanie katalogu, niezależne NAPI i próby uszkodzeń są poza tym czasem. Osobny pomiar kosztu granicy biblioteki pozostaje do wykonania.

Przed obsługą rzeczywistego profilu trzeba jeszcze zabezpieczyć punkt kontrolny przed cofnięciem, powiązać go z tożsamością profilu, obsłużyć rejestrację piszących, rotację kluczy, istniejące archiwa i niepewne skutki zewnętrzne. B2 obejmie trwałość pojedynczych potwierdzeń, współbieżność i awarię zasilania. **PULSE** potrzebuje aktualnych pomiarów konkretnego profilu. Wynik S1 z katalogu tymczasowego nie może dać działającej usłudze statusu `healthy`.
