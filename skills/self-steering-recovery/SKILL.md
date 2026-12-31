---
name: self-steering-recovery
description: Sprawdź świeżość i próbę odtworzenia kopii Memphisa oraz działanie zadań nadzoru, kopii i diagnostyki.
---

# Kontrola kopii i harmonogramu

1. Uruchom w repozytorium `bash crons/recovery-check.sh`. Do sprawdzenia ogólnej kondycji usługi użyj memphis_health.
2. Podaj wiek kopii, stan jej weryfikacji oraz status każdego zadania. Za zdrową uznaj wyłącznie świeżą kopię z udaną próbą odtworzenia tej samej wersji.
3. Rozróżnij ostatni wynik zadania od stanu archiwum. Po ręcznej weryfikacji ostatnie uruchomienie z harmonogramu nadal może być nieudane. Przy braku danych zgłoś niepewność.

Raportuj wyłącznie lokalnie. Pomiń treści rozmów, surowe błędy i ścieżki. Każdą naprawę zostaw do decyzji operatora.

## Sidecar contract

- **Sidecar writes:** none
- **Audit target:** `~/.memphis/config/scheduler/logs/crons-recovery-check.log` (zapisuje harmonogram Memphisa)
