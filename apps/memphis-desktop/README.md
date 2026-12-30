# Memphis Desktop dla Linuksa

Aplikacja Tauri 2 korzysta bezpośrednio z biblioteki `memphis-operator`. Rozmowy, pamięć, dostawcy i kontrola zapisu pochodzą z lokalnej instalacji Memphis. Okno działa bez połączenia z HTTP usługi `memphis.service`. Wybrany model może wymagać połączenia z dostawcą.

![Ekran rozmowy na profilu testowym z lokalnym dostawcą diagnostycznym](./screenshot.png)

## Uruchamianie

Po instalacji wybierz **Memphis** w menu aplikacji lub wpisz `memphis-desktop`. Polecenie `memphis-desktop --check-only` otwiera silnik i sprawdza dostęp do bazy bez wysyłania wiadomości. Wersję wyświetla `memphis-desktop --version`.

1. Wybierz model w dolnym pasku. Na początku widać dostawcę z konfiguracji Memphis. Przycisk **Sprawdź dostępne modele** pyta skonfigurowanych dostawców o dostępność. Odpowiedź dostawcy może wymagać kilku sekund.
2. Jeśli silnik udostępnia poziomy rozumowania dla wybranego modelu, drugi przycisk zmienia poziom dla kolejnych wiadomości w tym oknie. Dla DeepSeek V4.1 Flash przez MiniMax są to `none`, `low`, `medium`, `high`, `xhigh` i `max`.
3. Naciśnij Enter, żeby wysłać wiadomość. Shift+Enter wstawia nową linię. Esc lub kwadrat w polu wiadomości zgłasza żądanie zatrzymania. Zależnie od dostawcy silnik może poczekać na kolejny fragment odpowiedzi. Przed zamknięciem okna trzeba zakończyć aktywną turę.

| Skrót                      | Działanie                                                                 |
| -------------------------- | ------------------------------------------------------------------------- |
| Ctrl+N                     | Nowa rozmowa                                                              |
| Ctrl+K                     | Wszystkie sesje i filtr według identyfikatora lub tytułu z tego okna      |
| Ctrl+M                     | Pamięć, wyszukiwanie dokładne i semantyczne                               |
| Ctrl+P                     | Centrum funkcji i wyszukiwanie we wszystkich interfejsach                 |
| Alt+S                      | Stan i zadania                                                            |
| Alt+R                      | Odzyskiwanie rozmów                                                       |
| Alt+T, Alt+E, Alt+F        | Narzędzia, terminal, pliki i media                                        |
| Alt+P, Alt+V, Alt+O, Alt+U | Dostawcy, Vault, propozycje zmian i ustawienia                            |
| Alt+A, Alt+W               | Agora i Agora Worker, oba moduły w planie                                 |
| Esc                        | Powrót do rozmowy, zamknięcie okna dialogowego lub zatrzymanie odpowiedzi |
| Ctrl+B                     | Panel boczny                                                              |
| Ctrl+/                     | Lista skrótów                                                             |

Panel boczny pokazuje 20 ostatnich sesji. **Ctrl+K** przeszukuje identyfikatory całej historii i tytuły poznane w tym oknie. Przycisk **Pokaż kolejne rozmowy** pobiera następną stronę po 40 sesji. Po otwarciu rozmowy widać do 100 ostatnich wiadomości użytkownika i asystenta. U góry dłuższej rozmowy wybierz **Wczytaj wcześniejsze wiadomości**. Dodatkowe wpisy pojawiają się nad bieżącym miejscem czytania. Historia korzysta wyłącznie z treści przeznaczonej do wyświetlenia. Nazwy na podstawie treści i niewysłane szkice pozostają w pamięci otwartego okna. Po ponownym uruchomieniu sesje desktopowe mają oznaczenie czasowe do chwili wczytania rozmowy.

## Centrum funkcji i praca operatora

![Centrum funkcji na profilu testowym](./feature-center.png)

- **Ctrl+P** otwiera widoki. Wpisz np. `kopie`, `backup`, `/status` albo `memphis_chain_verify`. Wybierz zakładkę, aby zawęzić wyniki. Enter otwiera pierwszą pozycję. Wyszukiwanie działa także bez polskich znaków.
- **Narzędzia** udostępniają formularze z opisów silnika oraz edycję JSON. Do wykonania potrzebne jest jawne kliknięcie **Uruchom** i zgoda silnika. Katalog zawiera również pozycje dostępne przez MCP, bramę, CLI i TUI. Opisy pokazują właściwy interfejs i dostępną składnię. Część nazw z rejestru CLI nie ma osobnego opisu w pomocy.
- **Stan i zadania** pokazuje ostatnią kontrolę kopii, liczbę zadań, indeksy pamięci, aktywność i konfigurację Matrix oraz Telegrama. Odświeżenie czyta lokalne dane. Konfiguracja kanału nie dowodzi dostępności sieci.
- **Odzyskiwanie rozmów** czyta rejestr tur tylko do odczytu. Pokazuje do 100 pozycji, zaczynając od tych wymagających oceny, oraz oddzielny licznik niepowiązanych operacji. Pozycja oznaczona jako trwająca wymaga sprawdzenia, czy proces zakończył pracę. Nie ponawiaj działania w ciemno. Do oceny użyj `memphis recovery list` lub `/recovery` w TUI. Aplikacja nie zatwierdza wpisów i nie odtwarza wywołań.
- **Pamięć** zawiera skróty do dziennika, decyzji, zdarzeń i profilu. Przycisk **Kontekst** pod nową odpowiedzią pozwala sprawdzić dostępne statystyki tokenów i szacunki dla ostatniego żądania.
- **Agora** i **Agora Worker** mają osobne ekrany dostępne też z centrum. Nie łączą się z repozytoriami, procesami ani bazami tych modułów. Polecenia `memphis worker` dotyczą istniejącej kolejki Memphis.

[Plan i zakres odbioru](../../docs/plans/MEMPHIS-DESKTOP-ROADMAP-2026-12-29.md) opisuje dalszy rozwój. [Katalog](../../docs/generated/desktop-catalog.v1.json) powstaje z rejestru poleceń, pomocy konsoli i manifestu narzędzi. Po zmianie źródeł uruchom `npm run ops:sync-tool-manifest` i przejrzyj różnice. Budowa sprawdza aktualność katalogu.

## Stan i zadania

**Alt+S** przełącza na ostatnio wybraną zakładkę panelu. Możesz też wyszukać nazwę zakładki przez **Ctrl+P**. Odświeżenie ponownie odczytuje aktywną zakładkę. Listy można filtrować także bez polskich znaków.

![Harmonogram na testowym profilu Memphis](./management.png)

| Zakładka                 | Co pokazuje                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Przegląd                 | Kontrola ostatniej kopii, harmonogram, pamięć, aktywność i konfiguracja kanałów                                                                                                                                   |
| Zadania                  | Typ i pozycja w harmonogramie, status, liczba uruchomień oraz poprzedni i następny termin w czasie lokalnym. Treść skryptów i komunikaty błędów pozostają poza oknem.                                             |
| Kopie                    | Czas modyfikacji i rozmiar lokalnych archiwów oraz obecność pliku SHA-256. Widok pomija pliki częściowe i dowiązania. Weryfikacja poprawności jest osobną operacją.                                               |
| Umiejętności i Aplikacje | Zarejestrowane instalacje, data aktualizacji, liczba narzędzi lub ostatni zapisany stan aplikacji. Brak pliku rejestru jest oznaczony oddzielnie.                                                                 |
| Budżety                  | Suma tokenów z rejestru dla dnia i miesiąca UTC, skonfigurowane limity, rezerwacje w toku i nieznane wyniki. Nierozliczone rezerwacje pozostają w obu sumach nawet po zmianie okresu. To częściowy obraz kosztów. |
| Audyt                    | Liczniki maksymalnie 100 wpisów z ostatnich 256 KiB bieżącego dziennika bezpieczeństwa, bez adresów i szczegółów zdarzeń                                                                                          |
| System                   | Odczyt stanu jednostki użytkownika `memphis.service`, pamięć RAM, architektura, wątki CPU oraz stan węzłów według rejestru federacji                                                                              |

Zakładki zarządzania służą do odczytu. Przyciski **Polecenia CLI** otwierają opis dostępnych poleceń. Panel samodzielnie nie uruchamia zadań, weryfikacji archiwów ani zmian w usługach.

## Budowa i instalacja z repozytorium

Potrzebujesz zbudowanego i zainicjalizowanego Memphis w tym samym katalogu projektu. Zachowaj istniejącą konfigurację operatora. Pierwszą instalację silnika opisuje [instrukcja uruchomienia](../../docs/operator/CLEAN-INSTALL.md). Sprawdź [zależności systemowe Tauri 2](https://v2.tauri.app/start/prerequisites/) dla swojej dystrybucji. Kompilacja wymaga Rust, kompilatora C, pkg-config i plików deweloperskich GTK 3 oraz WebKitGTK 4.1.

Z głównego katalogu Memphis uruchom kolejno

```sh
npm run desktop:build
npm run desktop:test
python3 -I -B apps/memphis-desktop/test-writer-admission.py -v
npm run desktop:smoke
npm run desktop:install
npm run desktop:smoke -- --installed
memphis-desktop --check-only
```

Test okna wymaga Pythona 3, Xvfb, xauth, xdotool i dbus-run-session. Wariant `--installed` sprawdza launcher z menu i zainstalowany plik wykonywalny na osobnym profilu. Tworzy tymczasową bazę, uruchamia silnik z `local-fallback` i sprawdza wiadomość oraz odpowiedź w bazie. Bez wirtualnego ekranu można sprawdzić sam start przez `npm run desktop:smoke -- --no-window`. Polecenie `npm run desktop` uruchamia wersję z lokalnego katalogu kompilacji.

Test samej nawigacji, formularzy i uprawnień korzysta z testowych odpowiedzi IPC. Potrzebuje dodatkowo PyGObject, GTK 3 i WebKit2 4.1 dla Pythona.

```sh
xvfb-run -a dbus-run-session -- python3 apps/memphis-desktop/test-workspace.py
```

Instalacja dotyczy bieżącego użytkownika. Zapisuje aplikację i ikonę w `~/.local/lib/memphis-desktop`, polecenie w `~/.local/bin` oraz wpis menu w katalogu aplikacji XDG. Uruchomienie wymaga tego repozytorium z działającym `dist` i Node.js. Po zmianie ścieżki projektu albo przebudowaniu aplikacji powtórz instalację. Kompilacja ma własny plik Cargo.lock. Skrypt preferuje systemowe pakiety deweloperskie i rozpoznaje także rozpakowany SDK w `$XDG_DATA_HOME/memphis-desktop/sdk/usr`, domyślnie pod `~/.local/share`.

## Nadzór nad zapisem

Przy zwykłym profilu bez rejestracji uruchomienie z menu pozostaje dostępne.
Na profilu objętym nadzorem potrzebny jest proces `native-desktop` i znacznik
w wersji 2. Wersja 1 zachowuje siedem dotychczasowych ról. Brak uprawnień
powstrzyma start przed otwarciem bazy. Polecenie `--version` nadal wyświetla
wersję. Bezpośredni skrót menu nie przekazuje blokady. Sposób startu oraz
warunki migracji opisuje [procedura nadzoru](../../docs/runbooks/WRITER-ADMISSION.md).
Do testów program tworzy oddzielny profil tymczasowy.

## Granice działania

- W **Ustawieniach** wybierasz maksymalny poziom od Tier 0 do Tier 2. Domyślna wartość to Tier 2. Wybór trafia do `~/.local/share/memphis-desktop/policy-tier`. Ostateczną decyzję dla każdego wywołania podejmuje silnik. Zmiana poziomu i uruchamianie narzędzi z formularza są blokowane podczas generowania odpowiedzi.
- Obniżenie poziomu unieważnia oczekujące w tym procesie wywołania z formularzy i żądania wyświetlenia zawartości katalogu. Ponowne podniesienie poziomu nie przywróci im zgody. Już rozpoczęta operacja może się zakończyć. Podwyższenie poziomu nie rozszerza uprawnień wcześniejszego żądania.
- Natywne formularze korzystają z `memphis_operator::run_native_tool`. Dostępność może zależeć od konfiguracji i bieżącej polityki. Katalog funkcji nie przyznaje uprawnień.
- **Pliki i media** przeglądają dysk i pokazują obrazy, wideo, dźwięk i tekst przez protokół `memphis-media://localhost/…` z obsługą `Range` (przewijanie wideo). Ścieżki przechodzą przez te same reguły co `memphis_code_read`: Tier 2, materiał vaulta zablokowany.
- Okno nadal nie wpisuje kluczy dostawców ani nie czyta sekretów z vaulta — to zostaje w terminalu (`/vault get`, konfiguracja).
- Model musi obsługiwać narzędzia operatora. Lokalny `local-fallback` odpowiada wyłącznie komunikatem diagnostycznym. Dostępność modelu u dostawcy nie gwarantuje prawidłowej obsługi wywołań narzędzi.
- Okno korzysta z tych samych reguł blokady zapisu co silnik. Przy aktywnej migracji nie przejmuje dzierżawy TUI. W razie przerwanej operacji sprawdź `memphis recovery list` przed ponowieniem.
- Przy zmianie konfiguracji dostawcy uruchom aplikację ponownie. Interfejs ładuje zasoby lokalne i dostaje wybrane dane przez polecenia Tauri. Nie zawiera formularza wpisywania kluczy.
