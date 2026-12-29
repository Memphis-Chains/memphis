# Memphis Desktop dla Linuksa

Aplikacja Tauri 2 korzysta bezpośrednio z biblioteki `memphis-operator`. Rozmowy, pamięć, dostawcy i kontrola zapisu pochodzą z lokalnej instalacji Memphis. Okno działa bez połączenia z HTTP usługi `memphis.service`. Wybrany model może wymagać połączenia z dostawcą.

![Okno aplikacji z modelem DeepSeek V4.1 Flash i pustą historią testową](./screenshot.png)

## Uruchamianie

Po instalacji wybierz **Memphis** w menu aplikacji lub wpisz `memphis-desktop`. Polecenie `memphis-desktop --check-only` otwiera silnik i sprawdza dostęp do bazy bez wysyłania wiadomości. Wersję wyświetla `memphis-desktop --version`.

1. Wybierz model w dolnym pasku. Na początku widać dostawcę z konfiguracji Memphis. Przycisk **Sprawdź dostępne modele** pyta skonfigurowanych dostawców o dostępność. Odpowiedź dostawcy może wymagać kilku sekund.
2. Jeśli silnik udostępnia poziomy rozumowania dla wybranego modelu, drugi przycisk zmienia poziom dla kolejnych wiadomości w tym oknie. Dla DeepSeek V4.1 Flash przez MiniMax są to `none`, `low`, `medium`, `high`, `xhigh` i `max`.
3. Naciśnij Enter, żeby wysłać wiadomość. Shift+Enter wstawia nową linię. Esc lub kwadrat w polu wiadomości zgłasza żądanie zatrzymania. Zależnie od dostawcy silnik może poczekać na kolejny fragment odpowiedzi. Przed zamknięciem okna trzeba zakończyć aktywną turę.

| Skrót  | Działanie                                                      |
| ------ | -------------------------------------------------------------- |
| Ctrl+N | Nowa rozmowa                                                   |
| Ctrl+K | Filtr ostatnich rozmów po widocznej nazwie lub identyfikatorze |
| Ctrl+M | Dokładne wyszukiwanie w lokalnej pamięci                       |
| Ctrl+B | Panel boczny                                                   |
| Ctrl+/ | Lista skrótów                                                  |

Panel pokazuje do 20 sesji z silnika. Okno wczytuje do 100 ostatnich wpisów sesji i wyświetla wiadomości rozmówców. Nazwy na podstawie treści i niewysłane szkice pozostają w pamięci otwartego okna. Po ponownym uruchomieniu sesje desktopowe mają oznaczenie czasowe do chwili wczytania rozmowy.

## Budowa i instalacja z repozytorium

Potrzebujesz zbudowanego i zainicjalizowanego Memphis w tym samym katalogu projektu. Zachowaj istniejącą konfigurację operatora. Pierwszą instalację silnika opisuje [instrukcja uruchomienia](../../docs/operator/CLEAN-INSTALL.md). Sprawdź [zależności systemowe Tauri 2](https://v2.tauri.app/start/prerequisites/) dla swojej dystrybucji. Kompilacja wymaga Rust, kompilatora C, pkg-config i plików deweloperskich GTK 3 oraz WebKitGTK 4.1.

Z głównego katalogu Memphis uruchom kolejno

```sh
npm run desktop:build
npm run desktop:test
npm run desktop:smoke
npm run desktop:install
memphis-desktop --check-only
```

Test okna wymaga Pythona 3, Xvfb, xauth, xdotool i dbus-run-session. Tworzy tymczasową bazę, uruchamia silnik z `local-fallback` i sprawdza wiadomość oraz odpowiedź w bazie. Bez wirtualnego ekranu można sprawdzić sam start przez `npm run desktop:smoke -- --no-window`. Polecenie `npm run desktop` uruchamia wersję z lokalnego katalogu kompilacji.

Instalacja dotyczy bieżącego użytkownika. Zapisuje aplikację i ikonę w `~/.local/lib/memphis-desktop`, polecenie w `~/.local/bin` oraz wpis menu w katalogu aplikacji XDG. Uruchomienie wymaga tego repozytorium z działającym `dist` i Node.js. Po zmianie ścieżki projektu albo przebudowaniu aplikacji powtórz instalację. Kompilacja ma własny plik Cargo.lock. Skrypt preferuje systemowe pakiety deweloperskie i rozpoznaje także rozpakowany SDK w `$XDG_DATA_HOME/memphis-desktop/sdk/usr`, domyślnie pod `~/.local/share`.

## Granice działania

- Uprawnienia okna ustawia **Ustawienia → Tier** (domyślnie Tier 2 — pełna kontrola komputera, jak w TUI; wybór jest zapamiętany w `~/.local/share/memphis-desktop/policy-tier`). Silnik czyta `MEMPHIS_OPERATOR_MAX_TOOL_TIER` przy każdej turze i każdym wywołaniu narzędzia, więc zmiana działa natychmiast.
- **Narzędzia** to pełny katalog 23 narzędzi z poziomem Tier i schematem wejścia; każde uruchomienie idzie przez ten sam executor, politykę per-tool i telemetrię, co wywołanie modelu (`memphis_operator::run_native_tool`).
- **Pliki i media** przeglądają dysk i pokazują obrazy, wideo, dźwięk i tekst przez protokół `memphis-media://localhost/…` z obsługą `Range` (przewijanie wideo). Ścieżki przechodzą przez te same reguły co `memphis_code_read`: Tier 2, materiał vaulta zablokowany.
- Okno nadal nie wpisuje kluczy dostawców ani nie czyta sekretów z vaulta — to zostaje w terminalu (`/vault get`, konfiguracja).
- Model musi obsługiwać narzędzia operatora. Lokalny `local-fallback` odpowiada wyłącznie komunikatem diagnostycznym. Dostępność modelu u dostawcy nie gwarantuje prawidłowej obsługi wywołań narzędzi.
- Okno korzysta z tych samych reguł blokady zapisu co silnik. Przy aktywnej migracji nie przejmuje dzierżawy TUI. W razie przerwanej operacji sprawdź `memphis recovery list` przed ponowieniem.
- Przy zmianie konfiguracji dostawcy uruchom aplikację ponownie. Interfejs ładuje zasoby lokalne i dostaje wybrane dane przez polecenia Tauri. Nie zawiera formularza wpisywania kluczy.
