---
name: self-steering-monitor
description: Sprawdź lokalne SLO z ostatnich 24 godzin i wyjaśnij, które wyniki wpływają na zgodę na samodzielne działanie.
---

# Kontrola SLO Memphisa

1. Odczytaj memphis_slo_status z windowHours równym 24. W repozytorium możesz też uruchomić `bash crons/slo-check.sh`.
2. Dla opóźnienia p99, konfabulacji, błędów dostawcy i błędów narzędzi podaj wynik, próg i liczbę próbek. Brak lub duplikat pomiaru oznacza brak wiarygodnego wyniku.
3. Oddziel diagnostykę czasu całej tury od czterech SLO bramki. Gdy operator pyta o uprawnienia, potwierdź je przez memphis_self_governance_status.

Raportuj wyłącznie lokalnie. Pomiń treści rozmów, surowe błędy i ścieżki. Każdą naprawę zostaw do decyzji operatora.

## Sidecar contract

- **Sidecar writes:** none
- **Audit target:** `~/.memphis/config/scheduler/logs/crons-slo-check.log` (zapisuje harmonogram Memphisa)
