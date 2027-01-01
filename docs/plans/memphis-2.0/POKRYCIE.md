# Mapa zależności i funkcji

[Plan](README.md) · [Wspólna logika](LOGIKA.md) · [Odbiór](ODBIOR.md)

**Weryfikacja 1.01.2027.** Katalogi do `9e3a8947` zachowują tę samą zawartość co w `3ff7592c`. [Moduły Blood](MAKSIMUM-BLOOD.md) odpowiadają próbom R01–R16. Uruchomienie `python3 tools/blood-core/verify_plan.py` z katalogu repozytorium porównuje spis poniżej z oboma katalogami i wykazem skutków Tier 0. [Fork i pomiary wydania 0.0.30](B0-2027-01-01.md) uzupełniają źródła z 31.12.

To mapa architektury do przeglądu. Obejmuje odpowiedzialności projektów, biblioteki bezpośrednie i katalogi produktów. Pełny wykaz wersji bibliotek pośrednich, licencji i bibliotek dostarczonych w paczce powstanie dla konkretnego kandydata wydania.

## 1. Co łączymy

| Źródło i punkt odniesienia | Co można wykorzystać | Czego sam fakt istnienia kodu nie rozstrzyga |
| --- | --- | --- |
| Memphis `565ef85d`, katalogi sprawdzone do `20931dbb`, następnie `619abcd5` i `3ff7592c` | Lokalny 1.15.0, dwa środowiska wykonawcze, [Mission Control](../MISSION-CONTROL-2026-12-30.md), [plan 1.16](../ULTRAPLAN-MEMPHIS-1.16-2026-12-29.md). | Zgodności wszystkich zainstalowanych programów, czystej instalacji i gotowości do wydania. |
| Gałąź `feat/agora-matrix-core`, `cde0de6e` | `docs/plans/AGORA-MATRIX-PILOT-2026-12-30.md`, ćwiczenie lokalne, dwa serwery na jednym hoście, parowanie i opcjonalne okno GTK w Blood. | Działania dwóch niezależnych instalacji po odtworzeniu, obsługi obcych firm i prawdziwego rozliczenia. |
| Osobna Agora `cbb1b3b` oraz Worker `c227560` | `contracts/checkout-fixture.md`, `validation-v3.md`, `worker-v2.md`, walidacja w osobnym procesie. | Pełnego obiegu między organizacjami, zapasu produkcyjnego i wysyłki. |
| Gałąź `feat/iphone-pilot`, `5892b45a` | `apps/memphis-phone/README.md`, SSH, tmux, wariant WWW i testy ponownego połączenia. | Odbioru na urządzeniu, zaufanego certyfikatu, podpisanego wydania iOS i generatora z forka. |
| [Wizja ekosystemu](https://github.com/elathoxu-crypto/memphis-fork/blob/89a15a8c/docs/plans/MEMPHIS-AGORA-ECOSYSTEM-VISION-2026-12-29.md) i [roadmapa](../../roadmap/ROADMAP_2026_2030.md) | Rozdział sprzedawcy, autora wiedzy, odbiorcy, obliczeń i polityki. | Dostępności rynku, wspólnego treningu, rozliczeń, aktywnego modelu lub rzeczywistych partnerów. |
| [Memphis-ML](https://github.com/Memphis-Chains/memphis-ml/tree/d9153c6a226a86751982a49b6548b924063dd821) | Pomysły na reguły, interpreter, symulator i abstrakcję urządzeń. | Zgodności z obecną pamięcią, działającej maszyny wirtualnej i izolacji. |
| [Blood 0.0.28](https://github.com/anomalyco/blood/tree/v0.0.28) i [blood-chains](../../../tools/blood-chains/README.md) | Natywny odczyt struktury, typowane efekty, testy właściwości, [interfejs C](https://github.com/anomalyco/blood/blob/v0.0.28/docs/guide/ffi.md). | Pełnej weryfikacji hashy, wydajności całego silnika i gotowości produkcyjnej. |

**Skan struktury · profil rosnący, natywny x86-64 na i3-2120 bez AVX2, 31.12.2026.** Trzy skany 11 242 bloków zajęły 123–176 ms. Późniejszy odczyt recenzenta na tym samym hoście objął 11 245 bloków i trwał 270 ms czasu rzeczywistego przy 180 ms CPU. QEMU TCG uruchamia tu kompilator. Gotowy skaner działa natywnie. Obserwacje z różnych stanów profilu nie służą do wyliczenia przyspieszenia. Do porównań stosujemy ustaloną kopię i zapisujemy czas pomiaru. Okno Blood korzysta z hosta Rust i GTK 3.

## 2. Dziewięć bibliotek Rust i ich następcy

| Dziś | Co przejmuje Blood | Co może zostać zewnętrzne |
| --- | --- | --- |
| [memphis-paths](../../../crates/memphis-paths) | Rozpoznawanie profilu, nazwy łańcuchów, rozróżnienie archiwów i źródeł. | Operacje systemowe na ścieżkach i blokadach. |
| [memphis-core](../../../crates/memphis-core) | Format bloku, ciągłość historii, reguły pamięci, pętla i walidacja wejścia. | Sprawdzone biblioteki podpisu oraz funkcji skrótu. |
| [memphis-vault](../../../crates/memphis-vault) | Kiedy i w jakim zakresie wolno użyć tożsamości, wersje, stan i wznowienie. | Wąska obsługa kluczy, szyfrowania i bezpiecznego przechowywania. Przejściowo obecny moduł chroniony. |
| [memphis-case-index](../../../crates/memphis-case-index) | Powiązanie spraw, źródła i odbudowa indeksu. | SQLite. |
| [memphis-embed](../../../crates/memphis-embed) | Dobór profilu, dzielenie materiału, filtrowanie, łączenie wyników i odnośniki. | Obliczanie wektorów, model ONNX, biblioteka indeksu. |
| [memphis-export](../../../crates/memphis-export) | Wybór dozwolonych danych, wersjonowanie formatu i zgodność odczytu. | Kodeki. Historyczny kontener `.mv2` v0 zachować jako format wymiany określonego podzbioru. Odtworzenie całości wymaga odrębnej kopii. |
| [memphis-operator](../../../crates/memphis-operator) | Cała logika sesji, uprawnień, kontekstu, budżetu, narzędzi, zatwierdzeń i wyników. | Przejściowy klient zgodności, konkretne SDK i funkcje systemowe. |
| [memphis-tui](../../../crates/memphis-tui) | Komendy, decyzje i spójne odpowiedzi. | Ratatui i Crossterm mogą pozostać warstwą prezentacji do czasu odbioru klienta Blood. |
| [memphis-napi](../../../crates/memphis-napi) | Jedno lokalne API operacji z kontrolą wersji. | N-API tylko dla zgodności z 1.x. Wycofać, gdy żaden wspierany klient go nie wymaga. |

**Granica zaufania.** Dotychczasowe zastosowania AES-GCM, Argon2, scrypt, HKDF, Ed25519 i czyszczenia pamięci wymagają zachowania zgodności z istniejącymi danymi. [Autorzy Blood 0.0.28](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) określają język jako pre-alpha, uprzedzają o zmianach i odradzają produkcyjne użycie wbudowanej kryptografii oraz TLS. Proponowany rdzeń nie zależy od ich gotowości. [bsqlite](https://github.com/anomalyco/blood/blob/v0.0.28/pkg/bsqlite/README.md) ma własne ograniczenia SQL i współdzielenia plików. Zmianę silnika bazy rozpatrywać osobno.

## 3. Zależności aplikacji

| Obecny obszar | Co zostaje w Blood | Sposób podłączenia |
| --- | --- | --- |
| [Uruchomienie](../../../src/app), [infrastruktura](../../../src/infra), konfiguracja i instalacja | Wybór profilu, ładowanie ustawień, kontrola stanu, aktualizacja, kopie, odzyskiwanie i zgodność schematów. | Systemd, instalatory i operacje systemowe przez wąską warstwę systemu. Obsługa dotychczasowych YAML i dotenv na granicy konfiguracji. Sekrety przez Vault. |
| [Gateway](../../../src/gateway), [MCP](../../../src/mcp), HTTP i dashboard | Jedna definicja operacji, argumentów, błędów, skutku i przywilejów. | Fastify, Zod, SDK MCP, grammY dziś w TS. Zostawić adaptery do czasu odbioru odpowiedników. Zachować klientów HTTP, zdarzenia i obsługę przerwania. |
| [CLI](../../../src/infra/cli), TUI, [desktop](../../../apps/memphis-desktop) | Wspólne polecenia, dokumentacja, wynik maszynowy, kody wyjścia i dostępność działań. | Komunikaty terminala, kolory, postęp i formularze zastępują użycia chalk, cli-progress i prompts. Tauri 2, WebKitGTK i GTK 3 tylko dla swoich okien. |
| [Dostawcy](../../../src/providers), agent i kanały | Routing, przerwanie, próby, koszt, źródła, limity, odmowy i bezpieczny dobór alternatywy. | Integracje MiniMax, OpenAI/Codex, Anthropic, GLM, Ollama oraz pozostałe profile przez adaptery. Publiczny Basal z osobnym zakresem. Brave, wyszukiwanie DDG i pobieranie WWW osobno. |
| [Pamięć](../../../src/memory), [storage](../../../src/infra/storage), przypadki i dane poznawcze | Semantyka odczytu, kolejność i spójność zapisu, korekty, retencja, wersje i kontrola eksportu. | Zastąpić wielu klientów better-sqlite3 i rusqlite w rdzeniu jednym mechanizmem dostępu do SQLite z WAL, FTS5, transakcjami i spójną kopią. Agora ma własną bazę. |
| [Kartograf](../../../src/kartograf), [poznanie](../../../src/cognitive), [Soul](../../../src/soul) | Interpretacja wyniku, ograniczanie kontekstu, aktywacja wersji i cofanie zmian. | ONNX Runtime, tokenizery i Transformers przez lokalne biblioteki lub procesy. Trening opcjonalnie w Pythonie. |
| Głos, obraz i narzędzia twórcze | Zgoda na rejestrację, pochodzenie mediów, limity i wybór miejsca przetwarzania. | Whisper, Piper, narzędzia obrazu, Sharp, nagrania, USB, FFmpeg i narzędzia Blood jako osobne źródła lub wykonawcy. |
| [Moduły](../../../src/modules), [zadania](../../../src/infra/work), samorozwój | Manifesty, plan, dopuszczenie, zakres plików, kontrola budżetu, ocena wyniku i wycofanie. | Git, procesy kompilacji, testy, skrypty i aplikacje zarządzane w ograniczonym środowisku. Osobny profil dla zmian samego silnika. |
| [Synchronizacja](../../../src/sync), [MP](../../../src/federation/mp) | Zaufanie, zgoda, mapowanie dozwolonych wiadomości, kolejność i rozwiązywanie konfliktów. | SDK Matrix, testowy Synapse, WebSocket i opcjonalna wymiana obiektów przez IPFS. Brak automatycznej publikacji historii. |
| [Obserwowalność](../../../src/observability), status, budżety | Znaczenie pomiaru, wiek danych, alarm, lokalne raporty bez sekretów. | Pino i pakiety OpenTelemetry służą jako punkt odniesienia. Zewnętrzny eksport diagnostyki opcjonalny. |

**Historia i pochodzenie.** [Katalog łańcuchów](../../../src/memory/chain-catalog.ts) obejmuje `journal`, `decisions`, `reflections`, `cases`, `patterns`, `autonom_archive`, `proposals`, `system`, `collective`, `proactive`, `insights`, `soul` i `messages`. Należy zachować ich zakres zgody, wyszukiwalność, warunki obecności i odczyt archiwów. Nowy widok sprawy nie wymusza przepisywania starych bloków.

## 4. Kontrola kompletności interfejsów 1.x

Stan według [manifestu narzędzi](../../generated/tool-manifest.v1.json) oraz [katalogu desktopu](../../generated/desktop-catalog.v1.json) z `565ef85d`. Liczymy 67 narzędzi, 94 nazwy CLI z aliasami i 57 wpisów pomocy TUI. Te zbiory się pokrywają. Nie sumujemy ich jako niezależnych funkcji. Identyfikatory R prowadzą do [prób odbiorowych](ODBIOR.md).

**Narzędzia.** W tabeli pominięto wspólny przedrostek `memphis_`. Przy migracji zachowujemy oddzielnie schemat, dostępny kanał, dopuszczalny skutek i efektywną politykę. Dziś 23 narzędzia mają obsługę natywną. Brama udostępnia 62 domyślnie, 3 eksperymentalnie i ukrywa 2. Żadna migracja opisu nie poszerza automatycznie tych zbiorów.

| Próba | Nazwy w manifeście | Co przenieść |
| --- | --- | --- |
| R01 | `config_reload config_set config_show self_describe` | Profil, generacja ustawień i prawdziwe możliwości wersji. |
| R02 | `credential_inspect credential_probe vault_list wallet_sign self_governance_status` | Stan uprawnień, operacje chronione i wyłącznie ich dozwolone wyniki. |
| R03 | `case_append case_query chain_query chain_verify decide journal recall search` | Pamięć, odzyskanie źródła, historia i zgodność zapisów. |
| R04 | `classify cognitive_mode_set kartograf loop_step soul_read soul_write tensor_status` | Poznanie i odrębna ochrona zapisu tożsamości. |
| R05 | `minimax_h3 provider_probe providers` | Dostawca, diagnostyka, zgoda na koszt i dane. |
| R06 | `brave_search media_ingest presence web_fetch web_search` | Kanały, prywatność danych i jawne wyjście do sieci. |
| R07 | `build code_read db deploy exec exec_analyze fs_ops fs_write git glob grep package test` | Wykonanie ograniczone do jawnego zakresu, limitów i dowodów. |
| R08 | `self_deploy_verify self_modify self_plan_advance self_plan_cancel self_plan_create self_plan_get self_pr_open self_review skill_create skill_install skill_list skill_show skill_validate` | Zmiana kodu i umiejętności w osobnym środowisku, sprawdzenie i zgoda. |
| R09 | `cron cron_script` | Jedno wystąpienie zadania, przerwanie i rozpoznawanie duplikatów. |
| R10 | `health health_check lr_dashboard repair restart slo_status system_info` | Spójny stan, diagnoza i odzyskiwanie. |

**Przykład wymagający rozstrzygnięcia.** [Rejestr Soul](../../../src/gateway/tool-registry/soul.ts) oznacza `memphis_soul_write` jako Tier 0. Zasady operatora wymagają świadomego Tier 2 dla dopisania do łańcucha Soul. Trzeba rozróżnić aktualizację manifestu od dopisania bloku, prześledzić każdy skutek i zastosować właściwą ochronę. W razie niejasności wstrzymać operację. Sama etykieta w katalogu nie rozstrzyga o dostępie.

**CLI.** Każda nazwa dostaje główną próbę. Polecenia wielofunkcyjne wymagają także prób odpowiadających poszczególnym skutkom. Weryfikujemy istniejące argumenty, odpowiedź JSON, kody zakończenia i odmowę. Alias może wskazywać tę samą operację.

| Próba | Nazwy CLI |
| --- | --- |
| R01 | `--help ascii celebrate completion config demo guide help init onboarding operator progress serve service setup status stop tui workspace` |
| R02 | `auth consent identity secret self-governance self_governance tier trust vault` |
| R03 | `attachments chain decide embed export import search` |
| R04 | `categorize classify connections dream explain infer insight insights kartograf knowledge learn predict reflect relationships soul suggest tensor tensors` |
| R05 | `ask ask-session budget chat context models provider providers providers:health route` |
| R06 | `brave mcp telegram voice` |
| R07 | `deploy git-stats tools` |
| R08 | `apps evolve self-update skill skills` |
| R09 | `schedule worker` |
| R10 | `audit audit-runtime backup debug doctor health kill-zombies readiness recovery repair reset restart slo` |
| R11 | `agents network sync trade` |

**TUI.** Numery liczone od 1 w tablicy `tui` zamrożonego katalogu. Z 57 pozycji 21 obsługuje dzisiaj klient natywny, 35 host, a jedna przekazuje starsze polecenia. Po przeniesieniu reguł do Blood może zmienić się trasa. Musi pozostać sprawdzalne zachowanie.

| Pozycje | Zachowanie i próba |
| --- | --- |
| 1–3, 17, 22–27, 55–57 | Pomoc, przegląd, system, diagnostyka, odświeżanie i start · R01, R10 |
| 4–8 | Pamięć dokładna i semantyczna, sesje · R03, R05 |
| 9–10, 44–53 | Vault, polityka narzędzi i kanałów, podniesienie i cofnięcie uprawnień · R02 |
| 11–16 | Dostawcy, model, poziom wysiłku · R05 |
| 18–21 | Telegram, stan i wysyłka · R06 |
| 28–29 | Przegląd operacji po awarii · R10 |
| 30–33 | Agenci, odkrywanie i synchronizacja · R11 |
| 34–37 | Aplikacje i podgląd planu · R08 |
| 38–43 | Refleksja, wnioski, wiedza i tryby · R04 |
| 54 | Starsze komendy przez kontrolowany adapter · R02, R07 |

### Co wymaga osobnego odbioru

- Wpisy katalogowe nie obejmują całego zachowania kodu. Trzeba uwzględnić [trasy HTTP](../../../src/infra/http/routes), transmisję strumieniową, skróty, narzędzia na żądanie, procesy systemowe, harmonogramy i obsługę błędów. R06 i R10 obejmują też ich działanie bez okna.
- Osobna gałąź dodaje `/agora`, parowanie i widoki Agory oraz Workera. R11–R13 obejmują właśnie tę różnicę. Dostęp z telefonu ma próbę R14, instalacja R15, a możliwy język reguł R16.
- Watra, LeWM, generowanie klienta mobilnego, oddawanie mocy obliczeniowej, integracje zewnętrznych sieci i rozliczenia wymagają osobnych dowodów. Ocena gotowości dotyczy określonej funkcji. Nie można jej odziedziczyć po działającym sąsiednim module.
