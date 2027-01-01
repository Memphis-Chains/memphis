# S2 · Kolejne partie dziennika

**Memphis 2.0 · memphis-v5 · 1 stycznia 2027 · próba B0**

W [S1](S1-JOURNAL.md) nadzorca w Pythonie przekazywał do Blood oczekiwany skrót i stan pojedynczej operacji. W S2 **Blood sam odczytuje potwierdzenia, wybiera punkt wznowienia i publikuje wynik**. Trzy osobno podpisane partie tworzą jeden dziennik. Pierwszy blok następnej partii ma kolejny indeks i wskazuje ostatni skrót poprzedniej.

Próba wymaga Linuksa, prywatnego katalogu i współpracujących procesów. Obejmuje wyłącznie dane syntetyczne. Produkcyjny profil, PULSE usługi i Worker pozostają poza próbą.

## Powtórzenie

W głównym katalogu Memphis użyj skilla budowy, Pythona 3.11+ i Cargo. Przykład wymaga lokalnych zależności Node i gotowego NAPI 1.x. Na maszynie bez tych dwóch zależności pomiń `--reference`.

```bash
export BLOOD_NO_VERDICT_CACHE=1
bash skills/memphis-build-blood/scripts/build.sh core build
python3 -Bu tools/blood-core/s2.py test --reference
```

`test` tworzy osobny katalog na każdy przebieg. [CI](../../../.github/workflows/blood-core.yml) i `core b0` uruchamiają S2 obok S1. Wariant lokalny z `--reference` porównuje cały końcowy dziennik z [TypeScript i ścisłym NAPI 1.x](../../../tools/blood-core/s1-reference.mts).

### Zachowana demonstracja

Na czystej instalacji po kompilacji można uruchomić dwie partie. Wywołania wykonaj po kolei. Każde uruchamia osobny proces Blood.

```bash
python3 -B tools/blood-core/s2.py init
python3 -B tools/blood-core/s2.py prepare 1 5
python3 -B tools/blood-core/s2.py boot
python3 -B tools/blood-core/s2.py prepare 2 17
python3 -B tools/blood-core/s2.py boot
```

Jeśli `target/blood/s2-demo` już istnieje, zacznij od samego `boot`. Katalog jest ignorowany przez Git i może zniknąć przy czyszczeniu wyników budowy.

| Polecenie | Wynik |
| --- | --- |
| `init` | Tworzy wyłącznie nową demonstrację. Stan początkowy ma numer 0 i zero bloków. |
| `prepare N K` | Po pełnej weryfikacji historii przygotowuje K podpisanych bloków dla następnego numeru N. Wynik `prepared` opisuje stan docelowy. Dziennik czeka na `boot`. |
| `boot` | Weryfikuje kolejne partie. Dla zatwierdzonego zapisu zwraca `committed`. Dla przygotowanego zapisu może dopisać brakujące bajty i utrwalić potwierdzenie. |
| `reconcile` | Program demonstracyjny kończy się kodem 2. Zachowaj profil, katalog `witness` i kopie przygotowawcze. Sprawdź blokady, dostęp do plików i dowody operacji. |

Po utracie odpowiedzi wykonaj `boot` i porównaj `generation` z numerem zlecenia. Automatyczne nadanie kolejnego numeru mogłoby powtórzyć zamiar użytkownika.

## Podział pracy

- [Rdzeń Blood](../../../engine/blood/core/series.blood) z pustym zestawem uprawnień rozstrzyga kolejność, budżet rozmiaru, powiązanie z poprzednią partią i miejsce wznowienia. [Reguły wpisu](../../../engine/blood/core/journal.blood) dopuszczają zmianę klucza na granicy partii. Pierwotne ograniczenia S1 pozostają w mocy.
- [Host Blood](../../../engine/blood/s2.blood) sprawdza tożsamość profilu i pliku, blokadę katalogu potwierdzeń, bramkę piszących 1.x oraz UID i PID adaptera. Utrzymuje wyłączność podczas weryfikacji, dopisywania i publikacji. Żadne pole żądania nie nadaje klientowi prawa do wskazania pliku, fazy, pozycji, skrótu lub klucza.
- [Adapter Rust](../../../tools/blood-core/signature-probe/src/bin/s1.rs) weryfikuje ciąg od pierwszego wpisu przez `MemoryChain.append_strict`. Tylko tryb `series-sign` po wyraźnym żądaniu hosta generuje w pamięci nowy klucz dla następnej partii. Zwykły start używa `series-verify`. Host porównuje końcową liczbę, klucz i skrót z odpowiedzią adaptera jeszcze przed publikacją.
- [Program uruchamiający w Pythonie](../../../tools/blood-core/s2.py) zakłada katalog testowy, uruchamia procesy i porównuje raporty. W demonstracji nie odczytuje historii w celu rozstrzygnięcia stanu. W trybie testu wprowadza usterki oraz sprawdza bajty i czasy modyfikacji.

## Co pozostaje na dysku

1. **Początek.** Wpis `witness/events/0` wiąże identyfikator profilu z urządzeniem i numerem i-węzła katalogu `profile` oraz pliku `profile/s2.jsonl`. Kopia w innym miejscu wymaga osobnego procesu przywrócenia.
2. **Przygotowanie partii N.** Blood zapisuje pod nowymi nazwami podpisane dane `batch-*.jsonl` i punkt kontrolny `point-*.json`. Ten ostatni zawiera numer, identyfikator operacji, skrót poprzednika, koniec w bajtach oraz liczbę, klucz i skrót końcowego bloku. Po synchronizacji plików i katalogu Blood publikuje identyczny punkt poza profilem jako wpis `2N − 1`. Samo istnienie pliku w profilu nie zezwala na dopisanie.
3. **Zapis.** Blood sprawdza wszystkie wcześniejsze potwierdzenia i podpisy. Każdy punkt w profilu musi dokładnie odpowiadać kopii w `witness`. Dla otwartej partii weryfikuje podpisy z pliku przygotowawczego i porównuje już zapisany fragment bajt po bajcie. Nigdy nie uzupełnia ubytku we wcześniej zatwierdzonej części.
4. **Potwierdzenie.** Po dopisaniu brakującej części host synchronizuje dziennik, odczytuje go z tego samego deskryptora i sprawdza obie części. Ponownie sprawdza tożsamość pliku i publikuje wpis `2N` z etykietą `committed` i treścią poprzedniego punktu. Odpowiada dopiero po synchronizacji katalogu potwierdzeń. Kolejny start może zweryfikować wynik bez kopii przygotowawczej.

Publikacja każdego wpisu używa nowego pliku tymczasowego, synchronizacji, zmiany nazwy i synchronizacji katalogów. Obowiązuje jedna blokada dla wszystkich piszących do `witness`. Osierocone pliki tymczasowe leżą poza katalogiem zdarzeń. Przerwanie przed pierwszym wpisem wymaga wyjaśnienia. Program nie inicjuje samodzielnie uszkodzonej demonstracji.

## Wynik prób

1 stycznia 2027, Linux x86-64, i3-2120. Kompilatory Blood 0.0.28 i 0.0.30 pracowały pod QEMU TCG, a programy wynikowe generic x86-64 i adapter Rust działały natywnie. Obie wersje zaliczyły po 23 testy bez pamięci wyników. Kontrola efektów na 0.0.28 objęła 85 funkcji rdzenia.

| Próba | Obserwacja |
| --- | --- |
| Trzy partie po 5, 17 i 10 000 bloków | Łącznie 10 022 bloki, 5 558 946 bajtów, trzy klucze i siedem wpisów w katalogu potwierdzeń. Wszystkie wpisy zgodne z 1.x. |
| Limit pliku po 1250 bajtach drugiej partii | Pierwsza partia zachowana. Wznowienie kontynuowało od brakującego bajtu. |
| Wymuszony błąd publikacji po synchronizacji danych | Po ponownym starcie powstało potwierdzenie. Zawartość i czas modyfikacji dziennika pozostały identyczne. |
| Powrót do pierwszej partii po zatwierdzeniu drugiej | Odmowa zarówno odczytu jako stanu zatwierdzonego, jak i przygotowania trzeciej partii. |
| Stary lub brakujący punkt, podmieniony plik, dodatkowe dowiązanie, obcy profil, luka lub zamiana potwierdzeń | Odmowa, zachowane dowody. |
| Powtórzone lub pominięte żądanie, aktywny piszący, blokada potwierdzeń, zamknięta bramka, inny PID | Odmowa przed rozpoczęciem nowego zapisu. |

Osobno na 0.0.28 sprawdzono dwa skrajne przypadki. Dla 32 partii po jednym bloku program odmówił otwarcia 33. partii. Dla trzech partii po 10 000 bloków odmówił dodania bloku 30 001. W obu przypadkach ponowny odczyt potwierdził dotychczasowy stan bez zmiany bajtów i czasu modyfikacji. TypeScript i NAPI 1.x potwierdziły wszystkie 30 000 bloków większej próby.

## Granice wyniku

**Ochrona przed cofnięciem dotyczy profilu przy zachowanym, zaufanym katalogu `witness`.** W demonstracji oba katalogi leżą na tej samej maszynie. Użytkownik z prawem zmiany całego drzewa może cofnąć je razem. Produkcyjna ochrona wymaga niezależnie utrzymywanego dowodu najnowszego stanu. Nie sprawdzono tu zaniku zasilania ani awarii urządzenia.

Próba ma limit 32 partii, 10 000 bloków na partię i 30 000 łącznie. Przy każdym starcie host odczytuje cały dziennik. Używa syntetycznych wpisów i jednorazowych kluczy. Dla rzeczywistego profilu pozostają otwarte rejestracja i rotacja kluczy, migracja starych archiwów, koszt wielokrotnych odczytów oraz trwałość pojedynczych operacji. Sam wynik tej próby nie wystarcza do nadania usłudze statusu `healthy`. [B0 pozostaje otwarte](ODBIOR.md).
