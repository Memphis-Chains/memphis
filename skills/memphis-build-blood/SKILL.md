---
name: memphis-build-blood
description: Budowanie, testowanie i diagnoza pakietów Blood w repozytorium Memphis. Użyj przy zmianach w plikach .blood, próbie B0, kompilacji okna GTK lub błędach blood, QEMU i Clang.
---

# Budowanie Memphis w Blood

Pracuj w katalogu głównym właściwego checkoutu Memphis. Za każdym razem zacznij od odczytania początku aktualnego kodu. Uruchom `bash skills/memphis-build-blood/scripts/build.sh core read`, podstawiając właściwy cel. Przeczytaj wypisany manifest, początek punktu wejścia i skryptu budowy, a przed poprawką także pierwsze linie zmienianego modułu. Sprawdź przestrzeń nazw, efekty, FFI i bieżące zmiany w Git. W razie rozbieżności kieruj się lokalnymi źródłami.

| Cel | Pakiet | Co sprawdzić |
| --- | --- | --- |
| `core` | `engine/blood` | Czyste reguły w `state.blood`, wejście i błędy w `main.blood`, próbka B0 w `snapshot.blood`. |
| `gtk` | `apps/memphis-blood` | GTK 3, Clang i symbole `desk_*`. Skrypt pakietu przekazuje ścieżki SDK do kompilatora przez wrapper. |
| `chains` | `tools/blood-chains` | Skaner sprawdza strukturę. Do walidacji skrótów używaj weryfikatora 1.x. |
| `film` lub `osobie` | `tools/blood-film` lub `tools/blood-film-osobie/blood` | Sama kompilacja programu bez renderowania. Pakiet `osobie` nie ma jeszcze testów. Raportuj ten brak osobno. |

Po odczycie zastąp `read` przez `build`. Skrypt powtarza odczyt przed kompilacją, sprawdza HALT, wykonuje check, lint, test i build oraz wypisuje ścieżkę wyniku. Dla rdzenia porównuje też historie z Pythonem. `core b0` dodatkowo sprawdza profil syntetyczny. Potrzebuje gotowego `crates/memphis-napi/index.node`, tsx i lokalnego środowiska do testów. Przy błędzie przerwij ten przebieg i diagnozuj pierwsze nieudane polecenie. Poprzedni plik wykonywalny może wciąż istnieć.

Na hoście bez AVX2 korzystaj z `blood` z PATH. Lokalny shim uruchamia kompilator pod QEMU TCG i emituje kod generic x86-64. Przy SIGILL sprawdź `command -v blood` i obsługę AVX2. Przy braku nagłówków sprawdź SDK z `build-linux.sh` oraz `BLOOD_CC`. Nie zastępuj shimu bezpośrednim wywołaniem pliku wymagającego x86-64-v3.

Podaj pakiet, wersję kompilatora, tryb wykonania i liczby testów z rozróżnieniem pamięci podręcznej. Oddziel wynik kompilacji od testu okna, dostępu do danych i wdrożenia. Kompilacja nie instaluje aplikacji, nie uruchamia skanera na profilu i nie restartuje usługi.

## Sidecar contract

- **Sidecar writes:** none — powstają lokalne artefakty kompilacji, pamięć podręczna Blood i tymczasowe dane syntetyczne próby B0.
- **Audit target:** none — wyniki kompilatora i testów są wypisywane w terminalu.
