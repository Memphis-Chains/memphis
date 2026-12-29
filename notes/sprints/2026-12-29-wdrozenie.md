# Lokalne wdrożenie Memphis po integracji forka

29 grudnia 2026 o 10:18 CET usługa `memphis.service` wystartowała z nowego wydania lokalnego. [Raport z integracji](2026-12-29-fork.md) opisuje stan sprzed tego wdrożenia. Podstawą był `dd92ff74` z lokalnymi zmianami, w tym plikami spoza indeksu. Numer pakietu pozostał równy `1.14.2`.

## Budowa i testy

- Reguła `work/` pomijała nowy moduł `src/infra/work/outcome-contract.ts`. Wyjątek w `.gitignore` obejmuje tylko pliki TypeScript bezpośrednio w `src/infra/work/`. Sprawdzono pomijanie prywatnego katalogu `work/` i plików JSON.
- W osobnym katalogu wykonano `npm ci`, kompilację TypeScript i ponowną kompilację NAPI oraz TUI w profilu `release`. npm ostrzegł o czterech opcjonalnych wpisach platformowych w pliku blokady. Instalacja i kontrola zależności pakietu zakończyły się powodzeniem.
- Przeszło 100 testów w 16 plikach oraz dwa testy obejmujące 20 uruchomień MCP i 10 uruchomień serwera. We wszystkich 30 próbach proces osiągnął gotowość i po SIGTERM zakończył pracę z kodem 0. Był to zestaw wybrany do wdrożenia. Wcześniejszy wynik pełnego zestawu opisuje raport z integracji.

## Odbiór

Przed zatrzymaniem usługi nie było aktywnych ani oczekujących tur, oczekujących zadań ani aktywnych dzierżaw. Zachowano poprzednie `dist`, `node_modules`, oba pliki NAPI i binarny plik TUI. Od rozpoczęcia przełączenia do potwierdzenia gotowości minęło 8,1 s.

Po wdrożeniu `/health` zwrócił HTTP 200 i `healthy`. Kontrole bazy, Rust, katalogu danych, dostawcy embeddingów i wymiaru indeksu zwróciły `ok`. Sprawdzono zgodność modułu załadowanego przez usługę z plikiem używanym przez CLI. Zainstalowane wersje bibliotek to Transformers.js 4.4.0, ONNX Runtime 1.31.1 i sharp 0.35.6. Próba `memphis tui --check-only --json` na syntetycznej bazie potwierdziła wybór binarnego pliku `release` i wynik `ok`.
