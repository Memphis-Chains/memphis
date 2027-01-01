# S1 · 10 000 podpisanych bloków na dysku

[Ultraplan 0.6](MAKSIMUM-BLOOD.md) · [Kryteria B0](ODBIOR.md) · [Pytania S1](../../research/memphis-2.0/S1-BLOOD.md) · 1 stycznia 2027

**Wynik próby.** Blood potrafi poprowadzić zapis od pierwszego wpisu do potwierdzenia całej partii i sprawdzić ją po wyjściu procesu. Test wykorzystuje rzeczywistą bibliotekę podpisów Memphis 1.x. Na dysku powstał nowy plik JSONL o długości 5 546 670 bajtów. Wspólne z 1.x są bloki i ich reguły walidacji. Kontener plikowy S1 służy wyłącznie do pomiaru.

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

## Pomiary lokalne

1 stycznia 2027, Linux x86-64, lokalny ext4, i3-2120, Clang 21. Kompilatory Blood pracowały przez QEMU TCG, a programy generic x86-64 i adapter Rust w trybie release działały natywnie. Każdy wiersz to jedna próba na osobnym profilu podczas innych lokalnych testów. Różne tryby budowy i obciążenie wykluczają porównanie wydajności wersji.

| Blood | Testy bez pamięci wyników | Zapis partii | Ponowna weryfikacja | Zgodne bloki 1.x |
| --- | ---: | ---: | ---: | ---: |
| 0.0.28, build | 20/20 | 4,059 s | 2,414 s | 10 000 |
| 0.0.30, build --dev | 20/20 | 4,859 s | 3,231 s | 10 000 |

Oba przebiegi zaliczyły próby negatywne. Kontrola efektów objęła 76 funkcji rdzenia w każdej wersji. Wyniki P5 dla 5255 linii dotyczą [wcześniejszego stanu projektu](https://github.com/Memphis-Chains/memphis/tree/351c4154ede4229a47a8731e3bdac8e861f46876). Przy kolejnych porównaniach szkieletu trzeba ponownie sprawdzić skróty źródeł.

## Jak interpretować wynik

**B0 pozostaje otwarte.** Próba dotyczy jednej partii i współpracujących procesów w zaufanym katalogu. Zapis wywołuje synchronizację raz na partię. Pomiar obejmuje proces Blood, komunikację z działającym adapterem i pracę nad 10 000 wpisów. Start adaptera, przygotowanie katalogu, niezależne NAPI i próby uszkodzeń są poza tym czasem. Osobny pomiar kosztu granicy biblioteki pozostaje do wykonania.

Przed obsługą rzeczywistego profilu trzeba jeszcze rozwiązać trwałe przechowywanie punktów kontrolnych, tożsamość katalogu i plików, rejestrację piszących, klucze i ich rotację, istniejące archiwa oraz rozstrzyganie przerwanego zapisu. B2 obejmie trwałość pojedynczych potwierdzeń, współbieżność i awarię zasilania. **PULSE** potrzebuje aktualnych pomiarów konkretnego profilu. Wynik S1 z katalogu tymczasowego nie może dać działającej usłudze statusu `healthy`.
