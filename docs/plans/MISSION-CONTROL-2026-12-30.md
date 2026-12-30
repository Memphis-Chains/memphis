# Memphis Desktop · Mission Control · 30 grudnia 2026

Na tym komputerze zainstalowano lokalną kompilację 1.15.0. Uruchom `memphis-desktop` i wybierz **Alt+D**. Okno uruchomione przed instalacją zachowuje poprzednią wersję do zamknięcia.

[Instrukcja i ekran](../../apps/memphis-desktop/README.md#mission-control) · [Ultraplan](ULTRAPLAN-MEMPHIS-1.16-2026-12-29.md) · [Poranny odbiór](ULTRAPLAN-ODBIOR-2026-12-30.md)

## Od pomysłu do przyjętego wyniku

1. **Ctrl+Shift+P** otwiera formularz projektu. Zapisz cel i opcjonalnie plan zużycia tokenów. Licznik uwzględnia dostępne pomiary. Przekroczenie planu nie zatrzymuje pracy.
2. **Ctrl+Shift+N** dodaje zadanie. Ustaw model, poziom rozumowania, priorytet i ewentualnego poprzednika. Przejrzyj treść przed wysłaniem. Dopiero potwierdzenie uruchamia silnik.
3. Otwórz rozmowę i sprawdź wynik. **Przyjmij** odblokowuje zależne zadanie. Wymaga ono osobnego uruchomienia. Przypięte źródła i wcześniejsze odpowiedzi pozostają do wglądu, dopóki sam nie uwzględnisz ich w poleceniu.
4. Po awarii sprawdź historię i **Alt+R**. Aplikacja nie powtarza zlecenia. Przy wybranej zakończonej turze zobaczysz powiązane operacje wymagające oceny. Po potwierdzeniu otworzy się terminal XFCE. CLI wymaga uwierzytelnienia operatora. Potwierdzenie obejmuje wszystkie nierozstrzygnięte operacje tej jednej tury.

## Co zostaje na dysku

Projekty, historia tablicy, polecenia, odnośniki, szkice i tytuły trafiają do `$XDG_DATA_HOME/memphis-desktop/workspace-v1.sqlite3`, domyślnie w `~/.local/share/memphis-desktop/`. Plik ma tryb `0600` i nie ma osobnego szyfrowania. Nie wpisuj sekretów. Kopię tej bazy trzeba uwzględnić osobno przy odtwarzaniu środowiska. Rozmowy zapisuje silnik. Projekty korzystają ze wspólnej pamięci profilu.

Poziom narzędzi zapisuje się atomowo. Zachowano dotychczasowe Tier 2 na nowym profilu. Nieczytelne lub niepoprawne ustawienie przy starcie oznacza Tier 0 z ostrzeżeniem. Błąd zapisu blokuje podwyższenie poziomu. Obniżenie działa wówczas tylko w bieżącym procesie. Memphis z DeepSeek-Flash przygotował propozycję funkcji zapisu. Po przeglądzie dodano synchronizację katalogu i sprawdzono zachowanie przy błędzie dysku.

## Wyniki na profilach testowych

| Próba               | Wynik i granice                                                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Testy kodu          | 30/30 Rust dla desktopu, 4/4 testy nadzoru nad zapisem, 28/28 wybranych testów TypeScript. Kontrole manifestu, formatowania i ESLint przeszły.                                                                                                                                           |
| WebKit i Tauri      | WebKit z atrapą silnika sprawdził interfejs w oknie 740 × 560. W Tauri na Xvfb sprawdzono rozmowę, odtworzenie szkicu po ponownym uruchomieniu, podgląd bez wysyłki i dokładnie jedną odpowiedź czekającą na ocenę. Powtórzono próby z zainstalowanego programu.                         |
| Lokalna Ollama      | Zadanie wysłane z tablicy na Tier 0 do `qwen2.5:0.5b` zwróciło oczekiwane `GOTOWE`. Ta próba dotyczyła odpowiedzi tekstowej.                                                                                                                                                             |
| Terminal XFCE       | Atrapa CLI uruchomiona w prawdziwym pseudoterminalu potwierdziła właściwy profil i dokładne argumenty wybranej tury. Test zakończył się przed uwierzytelnieniem. Żadna rzeczywista tura nie została potwierdzona.                                                                        |
| Instalacja i powrót | Na tym samym hoście sprawdzono ponowną instalację, restart procesu, kopię i odtworzenie danych testowych silnika, nadzorowane TUI i desktop oraz usunięcie programu. Przejście między dwiema kompilacjami desktopu 1.15.0 w obie strony i ponowna aktualizacja zachowały wpis kontrolny. |

Plik w instalacji użytkownika i wynik kompilacji są identyczne. SHA-256 wynosi `1c50f56b743dba8fdd769f27eda3c28c67c96f91cfaf7403db536681cb9e1f9a`. Silnik zgłasza `ok` i wersję 1.15.0. Usługa pozostała uruchomiona. Źródła obejmują lokalne zmiany kilku autorów poza historią Git. Nie publikowano wydania.

## Pierwszy projekt do założenia · Memphis 1.16

Cel projektu to odtworzenie pracy na drugim komputerze i wykazanie, że po przerwie żadne zadanie nie ruszy dwa razy. Poniższe zadania są propozycją. Instalacja nie dodaje ich do profilu użytkownika.

| Kolejność | Zadanie                                                                | Kryterium przyjęcia                                                                                                        |
| --------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 1         | Sprawdzić spójną kopię silnika i bazy desktopu na danych syntetycznych | Po odtworzeniu dostępne są projekt, szkic, rozmowa i powiązany wynik. Brak ponownej wysyłki.                               |
| 2         | Uzupełnić [macierz V01–V15](2026-10-12-memphis-refactor/VALIDATION.md) | Każdy punkt ma wynik, środowisko i dowód albo opis brakującej próby. Są wyniki awarii w trakcie zapisu i restartu systemu. |
| 3         | Sprawdzić kandydata na czystym Omarchy i drugim Linuksie               | Menu, aktualizacja, powrót, zachowanie danych i pełny cykl kopii przechodzą na wskazanych plikach.                         |

Przed 1.16.0 pozostają też pilotaż tej samej kompilacji i osobna decyzja o migracji nadzoru na hoście. Agora i Worker pozostają wejściami w interfejsie. Publikacja wymaga osobnej decyzji.
