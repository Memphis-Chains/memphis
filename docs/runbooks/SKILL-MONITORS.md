# Skille nadzoru Memphisa

Na Linuksie usługa Memphisa wykrywa skrypty w `~/memphis/crons/` co minutę.
Godziny dotyczą strefy hosta. Nie dodawaj tych poleceń drugi raz do systemowego crontaba.

| Skrypt              | Kiedy działa                      | Co sprawdza                                                                                                                 |
| ------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `slo-check.sh`      | 7 minut po każdej pełnej godzinie | Cztery SLO z 24 godzin i osobno czas całej tury                                                                             |
| `recovery-check.sh` | 03:37, 09:37, 15:37, 21:37        | Wiek i próbę odtworzenia najnowszej kopii, ostatnie wyniki nadzoru, kopii i diagnostyki oraz termin następnego uruchomienia |
| `skill-sync.sh`     | 05:41                             | Zgodność obu zainstalowanych pakietów z lokalnym `main`                                                                     |

`runtime-watch` nadal decyduje o alarmach co kwadrans. Nowe skrypty używają lokalnych pomiarów.
Nie wywołują modelu, nie wysyłają powiadomień i nie wykonują poleceń znalezionych w treści skilla.
Harmonogram zapisuje wyniki w `~/.memphis/config/scheduler/logs/crons-<nazwa>.log`
i rejestruje wykonanie w historii systemu. Raporty pomijają treści rozmów i surowe błędy.

## Instalacja i kontrola

Wymagane są zbudowany `dist`, Node, Git i `flock`. W katalogu repozytorium zainstaluj
oba pakiety. Jeśli któryś istnieje, przed zastąpieniem porównaj jego treść z wersją
lokalną i zachowaj poprzednią wersję. Przestrzegaj zasad HALT na hoście.

```bash
memphis skills install --file skills/self-steering-monitor/manifest.json
memphis skills install --file skills/self-steering-recovery/manifest.json
bash crons/slo-check.sh
bash crons/recovery-check.sh
bash crons/skill-sync.sh
```

Wynik `ok: false` kończy zadanie kodem niezerowym. Przy `unavailable` sprawdź obecność pakietu,
rejestr i kompletność próbek. Przy `overdue` termin minął ponad dwie minuty temu.
`backup` opisuje stan zapisany przez mechanizm kopii. Zadanie kontrolne nie odtwarza danych.
Udana ręczna próba odtworzenia może współistnieć z błędem ostatniego uruchomienia z harmonogramu.
Przy błędzie postępuj według [instrukcji odtwarzania](RESTORE-FROM-BACKUP.md).

## Aktualizacja i wyłączenie

Synchronizacja nie pobiera kodu z sieci. Obejmuje wyłącznie powyższe dwa pakiety.
Wersja robocza dokumentu i dane manifestu muszą zgadzać się z lokalnym `main`.
Obie kopie w profilu i wpis w rejestrze muszą być zgodne. Automatyczna aktualizacja
wymaga poprzedniej wersji rozpoznanej w ostatnich 20 zmianach pakietu na głównej linii.
Zmiana narzędzi, dodatkowe zapisy, dowiązania, brak instalacji lub sprzeczne wersje
wymagają ręcznego przeglądu. Przy `blocked`, `conflict` lub `uncommitted` sprawdź
`git status --short -- skills/` i `npm run -s ops:audit`. Po częściowej instalacji
sprawdź obie kopie przed powtórzeniem instalacji. Szkice i oceny z GUI są poza zakresem harmonogramu.

Aby wstrzymać synchronizację, po kontroli HALT wykonaj `chmod -x crons/skill-sync.sh`.
Przywróć ją przez `chmod +x crons/skill-sync.sh`. Tak samo możesz sterować każdym raportem.
Zmiana bitu wykonania jest widoczna w Git. Po zmianie sprawdź stan harmonogramu po upływie minuty.
Przy wycofaniu wersji zatrzymaj synchronizację i zainstaluj zachowany pakiet przez
`memphis skills install --file <ścieżka-do-manifestu> --force` po weryfikacji jego zawartości.
