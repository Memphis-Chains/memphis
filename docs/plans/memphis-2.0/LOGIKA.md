# Jak wyglądałby Memphis napisany w Blood

[Plan do weryfikacji](README.md) · [Mapa funkcji](POKRYCIE.md) · [Próby odbiorowe](ODBIOR.md)

**Burza mózgów · 31.12.2026 · wariant docelowy do oceny.** Nazwy opisują odpowiedzialność, bez ustalania struktury plików, składni komunikatów i wyboru bibliotek na stałe.

## 1. Co widzi właściciel

Po uruchomieniu **memphis-v5** wracam do rozmowy albo projektu. Na ekranie jest ta sama sprawa, którą wczoraj zostawiłem w terminalu. Wiem, z czym agent sobie poradził, na co czeka i czy potrzebuje mojej decyzji. Obok zadania jest przycisk „Pokaż dowód”. Przy udostępnieniu widzę adresata i dokładne pola przed wysyłką.

| Widok | Pytanie właściciela | Co łączy |
| --- | --- | --- |
| Rozmowa | Co już o tym wiemy? | Sesje, źródła, pliki, głos, wybór modelu, koszt i prywatność kontekstu. |
| Sprawy | Co dalej i kto to robi? | Mission Control, plan, zależności, terminy, obie kolejki, wyniki i wątpliwości po awarii. |
| Pamięć | Skąd to wiem i czy to nadal aktualne? | Historia, decyzje, sprawy zapisane w pamięci, korekty, dokładne wyszukiwanie, Kartograf, wiedza z Watry. |
| Współpraca | Komu co udostępniłem? | Urządzenia, inni właściciele, pokoje Matrix, kierunki wymiany, zakresy, terminy i cofnięcia. |
| Agora | Co oferuję, zamawiam lub sprawdzam? | Własny sklep, katalog ofert, podpisane uzgodnienia, wynik Workera, spory i pakiety wiedzy. |
| Kontrola | Co może działać i czy odzyskam dane? | Tożsamość, Vault, modele, narzędzia, aplikacje, reguły, limity, kopie, diagnostyka i aktualizacje. |

Właściciel bez sklepu nie musi widzieć zakładki handlowej. Osoba bez sieci może używać prywatnej pamięci i zainstalowanych pakietów. Firma może uruchomić usługę bez środowiska graficznego. Współpracujący węzeł utrzymuje odrębny profil.

## 2. Granica całkowitego przepisania

**Hipoteza D3 na B0–B1.** Całą własną logikę silnika projektujemy w Blood. [Prototyp pętli homeostatu](RDZEN.md) obejmuje dziś prywatny limit, ocenę sygnałów i obsługę potwierdzeń. Reszta tej sekcji opisuje cel. To silnik wybiera model, ogranicza kontekst rozmowy, interpretuje wiadomość Matrix i rozstrzyga, czy wolno ponowić zadanie. Określa też, jaki dowód pozwala potwierdzić wynik. Rust, TypeScript, Python i C mogą dostarczać biblioteki, interfejsy i odrębne aplikacje. Ich wymiana nie powinna zmieniać odpowiedzi na te pytania.

```text
 WŁAŚCICIEL                       WEJŚCIA ZEWNĘTRZNE
 TUI · okno · CLI · telefon       API · MCP · Telegram · Matrix
             │                                  │
             └────────────────┬─────────────────┘
                              ▼
                MEMPHIS 2.0 · SILNIK BLOOD
       profil → tożsamość → sprawa → kontekst → propozycja
           ↑                                       ↓
       pamięć ← dowód ← wynik ← wykonanie ← zgoda i budżet
           │             │              │
           ▼             ▼              ▼
       trwałe dane    harmonogram    adaptery i aplikacje
       SQLite         Worker         ├─ modele, kanały, urządzenia
       Vault          Memphisa       ├─ Agora → Worker Agory
       indeksy                       └─ Matrix ↔ drugi Memphis
```

Strzałki pokazują przepływ odpowiedzialności. Między dwoma węzłami przechodzą wyłącznie zatwierdzone komunikaty. Żadna aplikacja na rysunku nie otwiera cudzej bazy.

### Jak wygląda instalacja

| Wybór właściciela | Czego potrzebuje | Co zyskuje |
| --- | --- | --- |
| Mój komputer | Program Blood, warstwa systemu, lokalna baza i chroniona tożsamość. | Pamięć, projekty, działania lokalne, kopie. Model lokalny można dobrać osobno. |
| Mój asystent | Wybrany model, opcjonalnie głos i komunikatory. | Rozmowa przez kilka kanałów, własne narzędzia i zadania w tle. |
| Mój zespół | Adapter Matrix i potwierdzone urządzenia. | Wydzielone przestrzenie współpracy niezależnych węzłów. |
| Moja firma | Aplikacja Agora, do walidacji osobno jej Worker. | Własny katalog i księga także offline. Matrix jest potrzebny podczas wymiany z innym węzłem. |
| Mój warsztat | Pakiety wiedzy, reguły i dopuszczone urządzenia. | Specjalizacja bez zmiany kodu głównego silnika. |

To kombinacje funkcji jednej instalacji. Właściciel może dodać sklep bez publikowania oferty i mieć telefon bez zakładania konta Matrix. Proponowany kreator instalacji pyta o potrzebne możliwości i pokazuje zależności, zapotrzebowanie na zasoby oraz rodzaje danych opuszczających komputer.

### Co działa jako proces

- **Jedna usługa Blood na aktywny profil** to proponowany właściciel zapisów Memphisa. Przyjmuje lokalne żądania przez prywatny kanał systemowy. Klient potwierdza wersję i profil, usługa rozpoznaje wywołującego i jego zakres. Na Linuksie kandydatem jest gniazdo uniksowe. Dostęp sieciowy wymaga oddzielnego wejścia.
- **Praca bez stałej usługi** pozostaje możliwa. Tryb lokalny uruchamia ten sam silnik na czas sesji po zdobyciu wyłącznego prawa do profilu. Gdy działa już usługa, klient dołącza albo zgłasza konflikt. Po utracie kontaktu nie powstaje drugi zapisujący. Tryb ratunkowy otwiera zweryfikowaną kopię tylko do odczytu.
- **Klient** pokazuje dane oraz zbiera wybór. CLI może być częścią tej samej dystrybucji Blood. Istniejące Ratatui i Tauri mogą przez pewien czas pozostać klientami Rust. Odłączenie okna nie usuwa sprawy. Telefon odzyskuje sesję, a ostatnie zatwierdzenie nie jest odtwarzane z klawiatury.
- **Adapter w osobnym procesie** obsługuje integrację, którą chcemy móc zatrzymać lub wymienić. Dla każdej operacji dostaje minimalne dane, limit i identyfikator. Uruchomienie na tym samym koncie systemowym samo nie izoluje prywatnych plików. Dla obcego kodu potrzebne jest egzekwowane odseparowanie przez system.
- **Biblioteka w procesie** jest dopuszczalna dla wąskich, zaufanych funkcji, np. SQLite. Awaria takiej biblioteki może zatrzymać cały silnik. Dlatego liczba tych zależności powinna być mała.

To świadoma zmiana względem [ADR-012](../../adr/012-one-tool-contract-across-the-bridge.md) i [planu wspólnego rdzenia](../2026-10-12-memphis-refactor/ARCHITECTURE.md). W 1.x wspólna jest definicja narzędzia, a operator Rust i usługa TS nadal wykonują własną logikę. W 2.0 wspólne stają się decyzja, wykonanie operacji Memphisa i rejestr jej wyniku. Kosztem jest zależność klientów od dostępności jednego silnika. Test odtworzenia po awarii i start bez stałej usługi rozstrzygają, czy ten koszt jest akceptowalny.

## 3. Z czego składa się silnik

| Część Blood | Decyzja, za którą odpowiada | Czego potrzebuje |
| --- | --- | --- |
| Profil i start | Który zestaw danych jest aktywny, kto może pisać, czy wersje do siebie pasują. | Ścieżki, blokady systemowe, zgodny format konfiguracji, stan poprzedniego zamknięcia. |
| Tożsamość i uprawnienia | Kto prosi, w czyim imieniu, z którego urządzenia, na jak długo i na jaki skutek. | DID, uprawnienie do profilu, Vault, polityka kanału, Tier, aktualne cofnięcia, HALT. |
| Sprawy i sesje | Jaki jest cel, historia, otwarte decyzje, następny krok i warunek zaliczenia. | Trwałe sesje, zadania, szkice, powiązania z wynikami i wersjami danych. |
| Pamięć | Co zachować, co pobrać i jak wskazać źródło lub późniejszą korektę. | Łańcuchy, SQLite, indeks spraw, wyszukiwanie tekstowe i wektorowe, profile modeli. |
| Rozumowanie | Jakie treści są obserwacją, przypuszczeniem, propozycją lub potwierdzoną decyzją. | Tryby A–E, refleksja, porządkowanie wiedzy, Basal, Kartograf, sygnały i kryteria oceny. |
| Prowadzenie agenta | Jaki model może dostać dany kontekst, ile wydać, kiedy przerwać lub zapytać właściciela. | Możliwości modelu, limit kontekstu i kosztu, zgoda na wysyłkę, adapter dostawcy. |
| Narzędzia i aplikacje | Czy operacja istnieje, jakie argumenty przyjmuje, jakie ma skutki i kto może ją wykonać. | Jeden katalog, walidacja wejścia i wyniku, uprawnienia oraz zarejestrowany wykonawca. |
| Zadania | Kto otrzymał pracę, kiedy upływa rezerwacja, co można wznowić. | Zegar, trwała kolejka, Worker Memphisa, zasoby, powiadomienia i przerwanie. |
| Współpraca | Które pola mogą opuścić profil, komu ufać w konkretnym zakresie i kiedy przerwać wymianę. | Powiązania urządzeń, zgody, koperty MP, adapter Matrix albo inny uzgodniony transport. |
| Eksploatacja | Czy system rzeczywiście działa, czego brakuje i jak go przywrócić. | PULSE, SLO, pomiary, kopia, kontrola wersji, test odtworzenia, tryb bezpieczny i wycofanie. |

Łańcuchy przechowują historię uprawnionych zapisów. Projekty i rozmowy posiadają swój stan transakcyjny. Indeksy można odbudować. Prywatna księga sprzedawcy należy do Agory. Zbiorczy ekran pobiera dozwolone podsumowania z tych źródeł. Przenosi tylko odniesienia potrzebne do odszukania wyniku.

## 4. Gdzie podłączamy inne języki

Wspólna jest umowa operacji. Po obu stronach są sprawdzane wersja, zakres, dopuszczalne pola, limit czasu, wielkość danych i rodzaj odpowiedzi. Pierwszy wybór dla adaptera to odrębny proces z prywatnymi potokami lub lokalnym gniazdem. Interfejs C służy wyłącznie do wybranych bibliotek. Zdalne wywołanie wymaga własnej autoryzacji i wersjonowanej umowy sieciowej.

| Zależność | Przykładowa rola w 2.0 | Skutek odłączenia |
| --- | --- | --- |
| TypeScript / Node.js | Telegram, dotychczasowe rozszerzenia, zgodność części HTTP i MCP, początkowo SDK Matrix. | Znikają używające go kanały. Lokalna rozmowa przez inny dostępny model, pamięć i kontrola nadal działają. |
| Rust | Istniejące aplikacje klienckie, chronione operacje Vault, biblioteka Matrix, Agora i jej Worker jako samodzielne aplikacje. | Bez Agory znika sklep. Bez wymaganego dostawcy Vault profil chroniony pozostaje zablokowany. Zależności mają oddzielne stany gotowości. |
| C i biblioteki systemowe | Oryginalna SQLite z FTS5, TLS, GTK, dostęp do bibliotek obliczeń przez stabilne interfejsy. | Brak SQLite blokuje zwykły start. Brak GTK blokuje tylko odpowiednie okno. Brak TLS zatrzymuje wymagające go połączenia. |
| Python | Trening i ocena Kartografa, lokalna mowa, przetwarzanie mediów, opcjonalne zadania obliczeniowe. | Nie działają konkretne funkcje. Istniejące teksty, decyzje i wcześniej zaimportowana wiedza pozostają czytelne. |
| Procesy modeli | Ollama, Basal, MiniMax i inni dostawcy przez wymienne adaptery. | Widoczny brak modelu albo zatwierdzony zamiennik. Brak automatycznej wysyłki prywatnego pytania do chmury. |
| Memphis-ML | Kandydat na ograniczony język reguł. Opcjonalny interpreter zwraca propozycję do oceny. | Reguła zostaje wstrzymana. Zwykła obsługa ręczna działa, warunki autoryzacji pozostają identyczne. |

**Cykl adaptera.** Instalacja pokazuje pochodzenie, wersję, obsługiwane operacje i wymagane zasoby. Silnik dopuszcza tylko zgodną wersję, a operator wybiera profil i zakres. Po odłączeniu adapter przestaje dostawać nowe działania. Wykonanie w toku może wymagać uzgodnienia wyniku przed zmianą wersji. Brak adaptera skutkuje jawnym statusem i możliwą ścieżką ręczną. Historia pozostaje czytelna.

**Przykład wymienności.** Wiadomość Telegram wpada przez adapter TS. Blood wiąże nadawcę z osobą, określa dostępny kontekst i wybiera dozwolony model. Adapter modelu przesyła fragmenty odpowiedzi. Gdy model proponuje sprawdzenie terminu zamówienia, Blood sprawdza uprawnienie do odczytu w Agorze. Agora decyduje, które własne dane zwrócić. Blood ogranicza odpowiedź do pól dozwolonych na Telegramie. Wymiana klienta Telegram na Rust nie zmienia tego scenariusza.

**Test granicy.** Jeżeli po wyłączeniu Node.js znika mechanizm zgody, historia, harmonogram albo lokalna weryfikacja pamięci, migracja silnika jest nieukończona. Jeżeli po podmianie adaptera Rust na drugi zgodny wariant zmienia się prawo do działania, część polityki nadal jest rozproszona.

## 5. Sprawa, zgoda, wykonanie i pamięć

**Sprawa** to lokalny widok celu i pracy. Istniejące wpisy `cases` zachowują własne znaczenie. W jednej sprawie projektowej może być wiele rozmów i operacji. Po drugiej stronie Matrix kontrahent ma własną sprawę. Strony uzgadniają identyfikator wymiany, zachowując prywatne identyfikatory projektów.

| Pojęcie | Co musi być wiadomo |
| --- | --- |
| Cel | Kto go wyznaczył, w którym profilu, po czym poznamy wynik, jakie są ograniczenia czasu i kosztu. |
| Źródło | Skąd pochodzi informacja, jaka to wersja, kto może ją zobaczyć, czy została skorygowana lub wycofana. |
| Propozycja | Co ma się wydarzyć, na jakich danych, kto jest odbiorcą, ile to kosztuje, czy można odwrócić skutek. |
| Zgoda | Kto dopuścił konkretny zakres, przez jaki kanał, do kiedy, dla której wersji warunków, urządzenia i wykonawcy. |
| Operacja | Identyfikator zamierzonego skutku, warunki, numer kolejnej próby, stan i sposób odczytu wyniku. |
| Dowód | Który uprawniony wykonawca zgłosił co i kiedy, co potwierdza źródło rozstrzygające, co pozostało niepewne. |

### Przejścia, które muszą być jednakowe w każdym kanale

1. **Rozpoznanie.** Najpierw prawo do profilu i odczytu, później wyszukiwanie i budowa kontekstu. Fragment z prywatnego źródła wymaga odrębnej kontroli przed przekazaniem zewnętrznemu modelowi. Polecenia znalezione w dokumentach są treścią źródłową.
2. **Propozycja.** Model, człowiek, harmonogram albo reguła sugerują działanie. Silnik sprawdza jego definicję, aktualną politykę i uprawnienia. Znana czynność może mieścić się w istniejącej zgodzie. W pozostałych przypadkach wynik to odmowa lub oczekiwanie na właściciela.
3. **Zatwierdzenie.** Silnik wiąże zgodę z warunkami i wersją. Zmiana kwoty, odbiorcy, zakresu danych lub uprawnień wymusza ponowną ocenę. Cofnięcie odbiera możliwość następnego działania również przy już otwartym oknie. Operacje Tier 2 wymagające jawnego potwierdzenia zachowują ten warunek. Tier 3 wygasa i podlega twardym blokadom.
4. **Wykonanie.** Przed skutkiem ponownie sprawdzamy prawo, termin i budżet. Utrwalamy identyfikator operacji oraz zamiar wysyłki. Duplikat tych samych warunków odczytuje poprzedni wynik. Ponowne użycie identyfikatora dla innych warunków kończy się odmową.
5. **Powrót po przerwie.** Gdy skutek mógł nastąpić, stan brzmi „do wyjaśnienia”. Najpierw sprawdzamy właściwą księgę. Przy braku wiarygodnej odpowiedzi człowiek dostaje dowody i dalsze możliwości. Automatyczne ponowienie dotyczy tylko działań, dla których jest bezpieczne. Samo przerwanie strumienia nie cofa skutku.
6. **Ocena.** Osobno zapisujemy zakończenie odpowiedzi modelu, wykonanie kroku oraz spełnienie celu. Dowód trafia do właściwego magazynu. Odnośnik w historii można uzupełnić po awarii bez powtarzania zakupu czy publikacji.

**Przykład.** „Znalazłem dwie oferty”, „Sprzedawca otrzymał zamówienie” oraz „Dostarczono towar” to trzy różne twierdzenia. Dowód pierwszego nie pozwala wyświetlić drugiego. Próbna walidacja Workera nigdy nie potwierdza trzeciego.

### Co się dzieje z osobowością i uczeniem

- Soul i ISKRA opisują tożsamość i kontekst pod kontrolą właściciela. PULSE pokazuje bieżący stan. Dziennik, decyzje i udokumentowane zdarzenia zachowują pochodzenie. Poprawka powiązana z wcześniejszym wpisem pozwala pokazać historię zmiany.
- Tryb A rejestruje potwierdzone decyzje, B wnioskuje, C przewiduje, D koordynuje wiele głosów, E ocenia przebieg. Wnioski, sny i wytworzone podsumowania pozostają propozycjami do sprawdzenia. Większość głosów agentów nie daje prawa do działania w imieniu właściciela.
- Kartograf proponuje obszar wyszukiwania i reprezentację semantyczną. Brak lub zmiana modelu pozostawia dokładne wyszukiwanie. Zmiana wymiaru, tokenizera lub modelu wymaga oddzielnego indeksu i oceny jakości. Watrowanie to lokalne doskonalenie modelu. Publikacja wiedzy w Watrze wymaga osobnego wyboru.

## 6. Dwa różne zadania dla Workera

Jedna tablica pracy pokazuje oba mechanizmy. Każde zadanie ma **jednego właściciela stanu**. Nie kopiujemy zadania sprzedażowego do drugiej niezależnie ponawiającej kolejki.

| Właściwość | Worker Memphisa | Osobny Memphis-Agora-Worker |
| --- | --- | --- |
| Kto zleca | Silnik, projekt albo harmonogram. | Prywatna aplikacja konkretnego sprzedawcy. |
| Przykład | Dokończ lokalne opracowanie materiałów po spełnieniu zależności. | Sprawdź spójność zlecenia dla konkretnej wersji oferty. |
| Dzisiejsza granica | [Zadania generowania i harmonogramu](../../../src/infra/work/work-capabilities.ts) z zakresem sesji. | Wersje 1–3, pojedynczy komunikat przez standardowe wejście i odpowiedź. Brak samodzielnego połączenia i trwałej bazy. |
| Co dokładnie dostaje | Identyfikator zadania, dozwolone dane, limit i kryterium przyjęcia. | Przydział v3 obejmujący konkretną pracę v2, wykonawcę, numer próby, termin i stan. |
| Co rozstrzyga wynik | [Ocena realizacji celu](../../../src/infra/work/outcome-contract.ts) przez Memphis. | Agora sprawdza aktualność odpowiedzi i zapisuje stan walidacji. |
| Co po awarii | Silnik uzgadnia stan skutków i wznawia wyłącznie bezpieczne kroki. | Po wygaśnięciu przed startem można przydzielić nową próbę. Utrata kontaktu po starcie wymaga sprawdzenia. |

**Przebieg Agory.** Wycena jest wersjonowana. Po zatwierdzeniu właściwa księga rejestruje zamówienie, symulację i pracę. Worker odbiera przydział, prosi o rozpoczęcie, może odnowić przydział w granicach terminu i oddaje wynik. Żądanie zatrzymania w toku wymaga potwierdzenia albo oznaczenia wyniku jako nieznany. Anulowanie, spór, zwrot i zakończenie to różne operacje. Przy walidacji samego szkicu zamówienie może nadal być na etapie wyceny.

**Dzisiejszy dowód.** Dla Agory `cbb1b3b` i Workera `c227560` sprawdzono 31.12 zgodność definicji v2 i v3, 14 testów Workera, 3 testy zakupu, 8 walidacji oraz 1 próbę osobnego procesu z ponownym otwarciem bazy. Ta ostatnia obejmuje zestawy szachów, noclegi, oprogramowanie, żywność i zamówienie indywidualne. Worker zgłosił `live_ready=false` oraz limit 65 536 bajtów. Próba dotyczyła fikcyjnych danych, bez obrotu środkami i realizacji zamówień.

**Pomysł na rozwinięcie.** Wykonawca branżowy może kiedyś przygotować plik, sprawdzić dostępność albo obsłużyć oddzielny etap realizacji. Każdy rodzaj pracy wymaga osobnego zakresu, limitu, definicji dowodu i sposobu uzgodnienia po awarii. Worker v3 pozostaje walidatorem. Do sprzedaży mocy obliczeniowej potrzebny będzie oddzielny kontrakt.

## 7. Matrix, Agora i Watra

**Matrix** odpowiada za dostarczenie. **Memphis** rozpoznaje osobę i urządzenie, sprawdza prywatną umowę współpracy i ogranicza przekazywane dane. **Agora** daje przestrzenie wymiany i oddzielną aplikację sprzedawcy. **Watra.ai** to proponowany katalog wiedzy wykorzystujący te same mechanizmy.

| Przestrzeń | Co może przez nią przejść | Co pozostaje u właściciela |
| --- | --- | --- |
| Odkrywanie | Zaakceptowany opis, wersja, warunki, identyfikator oferty, sposób kontaktu. | Magazyn, marża, pełny katalog, dane klientów i reguły firmy. |
| Prywatna wymiana | Wskazana oferta, pytanie o ilość, wycena, zgoda na warunki, ograniczone potwierdzenie i zapytanie o stan. | Limit kupującego, rozmowy z modelem, prywatne księgi, dokumenty i zlecenie Workera. |
| Wspólny projekt | Wybrane materiały, wersje, uwagi, głosy i potwierdzony wynik etapu. | Pozostałe źródła, pełne łańcuchy i uprawnienia administracyjne. |
| Wiedza | Opis, autor, źródła, licencja, wersja, zgodność sprzętowa, wyniki oceny i adres zatwierdzonego artefaktu. | Prywatna pamięć treningowa, dane spoza licencji i historia użycia u odbiorcy. |

Nadawca i odbiorca sprawdzają konto, powiązanie DID z urządzeniem, pokój, rodzaj i kierunek wiadomości, jej termin, wersję, podpis oraz zgodę na pola. Używamy sprawdzonej biblioteki do szyfrowania. Weryfikacja nadawcy nie daje mu dostępu do narzędzi. W prywatnym pokoju zmiana urządzenia wstrzymuje wymianę do potwierdzenia. Po zapisaniu wyniku odbiorca może potwierdzić wiadomość. Powtórzenie po zerwaniu sieci nie tworzy nowego skutku.

Po odtworzeniu kopii z niepewnym stanem cofnięć wstrzymujemy kontakty zewnętrzne. Do wyboru pozostaje niezależne, aktualne źródło cofnięć albo ponowne parowanie po obu stronach. Dla pierwszego pilota proponuję ponowne parowanie. Nie da się odebrać już pobranych danych. Czas, konta i wielkość ruchu mogą pozostać widoczne na serwerach.

**Watra i Kartograf.** Pierwszy pakiet to tekst z podanymi źródłami, czytelny offline. Następny może zawierać mapę pojęć, graf lub indeks. Model wymaga odrębnej oceny i aktywacji. Program wymaga odrębnego dopuszczenia wykonania. Nabycie prawa do treści nie uruchamia programu. Przy wycofaniu pakietu odbudowujemy odpowiednie indeksy z zachowaniem historii zastosowań i warunków licencji.

**Firma.** Jedna pusta aplikacja obsługuje oferty według sztuk, masy, miejsc, czasu lub uprawnień cyfrowych. Branżowe rozszerzenia opisują dostępność i warunki. Sklep WWW oraz agent mają w przyszłości pytać tę samą aplikację sprzedawcy. Rozliczenia wymagają niezależnego potwierdzenia właściwego dostawcy. Podpis portfela, głosowanie, reputacja i wpis w historii nie zastępują takiego potwierdzenia.

## 8. Czy potrzebujemy Memphis-ML

**Tak, jeżeli właściciele chcą wielokrotnie stosować własne reguły bez angażowania modelu w każdą decyzję.** Memphis Language może dać ludziom i agentom wspólny sposób opisu małej procedury. Przykładowo nauczyciel układa ją słownie, agent przygotowuje regułę, a właściciel ogląda symulację na znanych przypadkach. Wersja reguły zostaje przypięta do sprawy.

| Przykład reguły | Co wolno zwrócić | Kto podejmuje decyzję |
| --- | --- | --- |
| „Pokaż oferty do 30 zł z wybranego pokoju” | Lista pasujących pozycji z wyjaśnieniem odrzucenia pozostałych. | Silnik udostępnia tylko dozwolone oferty. Zakup zatwierdza człowiek. |
| „Gdy termin mija jutro, przygotuj przypomnienie” | Szkic i propozycja terminu. | Harmonogram Memphisa sprawdza duplikaty oraz prawo do wysłania. |
| „Jeśli minimum zapasu nie jest spełnione, oznacz wycenę do sprawdzenia” | Informacja dla sprzedawcy. | Agora rozstrzyga dostępność i zapisuje decyzję. |
| „Pokaż, co zrobiłaby ta reguła dla trzech odczytów” | Przebieg na symulatorze urządzenia. | Oddzielna integracja sprzętowa wymaga niezależnego odbioru. |

### Co rzeczywiście mamy

Na 31.12 w [Memphis-ML, rewizja d9153c6a](https://github.com/Memphis-Chains/memphis-ml/tree/d9153c6a226a86751982a49b6548b924063dd821) znaleziono 10 pakietów Rust. Sprawdzono czyste źródła tej rewizji, z przypiętymi zależnościami i Rust 1.95.0. Wyniki dotyczą wybranych części.

- Przykłady `binary-mixed` oraz `smart-lights` z [interpretera ml-core](https://github.com/Memphis-Chains/memphis-ml/blob/d9153c6a226a86751982a49b6548b924063dd821/crates/ml-core/examples/run.rs) zwróciły 12 i wyłączenie symulowanego światła. Testy samego `ml-core` zatrzymały się na dwóch błędach kompilacji w `typecheck.rs` przy linii 432.
- `ml-vm` nie skompilował się. Kompilator zgłosił 31 błędów, w tym powtórzone eksporty, eksperymentalną składnię oraz niezgodne typy. W [obsłudze instrukcji VM](https://github.com/Memphis-Chains/memphis-ml/blob/d9153c6a226a86751982a49b6548b924063dd821/crates/ml-vm/src/vm.rs#L556-L568) część odczytów zwraca stałe, a przełączenia bramek są puste. Działające przykłady interpretera nie dowodzą gotowości VM.
- [ml-memphis](https://github.com/Memphis-Chains/memphis-ml/blob/d9153c6a226a86751982a49b6548b924063dd821/crates/ml-memphis/src/journal.rs) ma własny zapis do pliku `journal.chain`. [ml-p2p](https://github.com/Memphis-Chains/memphis-ml/blob/d9153c6a226a86751982a49b6548b924063dd821/crates/ml-p2p/src/node.rs) używa osobnego połączenia TCP. Oba mechanizmy omijamy w projekcie. Jedynymi drogami są kontrolowana operacja Memphisa i uzgodniony transport. Tłumacz `ml-protocol` wymaga porównania z aktualną kopertą MP.
- `ml-hal`, GPIO, HTTP i MQTT dostarczają materiału do projektowania obsługi urządzeń. Brak próby fizycznej. Przed dystrybucją należy ustalić warunki wykorzystania źródeł. W tej rewizji nie znaleziono głównego pliku licencji.

**Wariant preferowany.** Najpierw porównać trzy proste reguły zapisane w formularzu z tymi samymi regułami ML. Jeżeli formularz wystarcza, pozostawić go w rdzeniu. Jeżeli reguły zyskują na łączeniu i przenoszeniu między węzłami, opisać mały podzbiór języka bez efektów ubocznych. Interpreter referencyjny może pozostać w Rust. Docelowy interpreter w Blood ma sens dopiero po uzgodnieniu semantyki i przykładów.

**Granica zaufania.** Reguła dostaje wybrane wartości, limity czasu, pamięci i liczby kroków. Zwraca dane i proponowane działanie. Zabronione są własna sieć, bezpośredni zapis, kontakt z Vault, sterowanie sprzętem i przydzielanie praw. Odrzucony, niezrozumiały albo przeciążający program kończy się widocznym błędem bez skutku. Import przez Watrę wymaga osobnego dopuszczenia. Samo pobranie nie uruchamia reguły.

## 9. D3 · architektura i wybór języka

| Wariant | Kto prowadzi sprawę | Koszt utrzymania i konsekwencje |
| --- | --- | --- |
| Wspólna biblioteka Rust | Te same aplikacje wywołują identyczny kontrakt co w bibliotece Blood. | Punkt kontrolny dla konsolidacji reguł i usunięcia drugiej implementacji. Ten sam koszt granicy wywołania, te same uprawnienia i gwarancje zapisu są wymaganiami porównania. |
| Wspólna biblioteka Blood | Nadal kilka aplikacji zarządza przebiegiem. Blood dostarcza im te same reguły. | Łatwiejsze wejście bez usługi. Trudniejsze utrzymanie spójnych wersji, zgód, wznowień i wielu zapisujących. |
| **Jeden lokalny silnik Blood na profil** | Blood prowadzi stan pracy, autoryzuje działania i zleca wykonanie. Adaptery i aplikacje klienckie można wymieniać. | Spójny odczyt i odpowiedzialność. Wymaga odpornego startu, obsługi utraty połączenia i zgodności starszych klientów. Rekomendacja do sprawdzenia. |
| Jeden program obejmujący również sklep, wszystkie aplikacje klienckie i biblioteki | Całość wydawana razem. | Jedna instalacja, wspólny cykl aktualizacji i większy zasięg awarii. Wymusza utrzymywanie wielu zależności nawet przy pracy offline. |

**Co daje wspólna architektura.** Jeden wykonawca reguł, jedna kolejność zapisu i możliwość pracy bez Node.js to cechy projektu. Porównanie 1.x ze skonsolidowaną implementacją mierzy łączny efekt zmian. Przy badaniu kosztu przejścia z biblioteki do usługi zachowujemy język i reguły. Raport osobno pokazuje narzut komunikacji.

**Co uzasadnia Blood.** Zestawiamy bibliotekę Blood z biblioteką Rust o tym samym zakresie, algorytmie, układzie danych, interfejsie, zależnościach i obsłudze błędów. Różnice jawnie opisujemy. Jeżeli Rust osiąga te same progi, D3 wymaga wykazanej korzyści z typowanych efektów lub łatwiejszego przeglądu zmian. W próbie efektów próbujemy dodać do czystej reguły odczyt zegara albo pliku i sprawdzamy, na którym etapie naruszenie zostaje wykryte w każdym wariancie. Przy przeglądzie mierzymy czas odnalezienia tej samej celowo błędnej reguły i odsetek przeoczonych błędów. Deterministyczne odtworzenie i zgodność odmów są wymagane w obu językach. Sama zgodność z Pythonem dowodzi zgodności sprawdzonych stanów, bez wniosku o szybkości lub przewadze języka.

**Decyzja po próbach.** Blood 0.0.28 pozostaje pre-alpha. D3 jest warunkowe do przejścia [bramek i pomiaru kosztu zmiany](ODBIOR.md). Przy równych wynikach bez dodatkowej korzyści pozostajemy przy 1.x i utrzymujemy wariant Rust jako punkt odniesienia. Każde rozszerzenie eksperymentu wymaga osobnego uzasadnienia operatora.

**Najważniejsze pytanie dla operatora** — czy po wyłączeniu wszystkich integracji człowiek nadal ma mieć dostęp do własnej pamięci i historii pracy? Przy odpowiedzi twierdzącej do instalacji podstawowej należą również zgodny magazyn danych, obsługa lokalnej tożsamości, odzyskiwanie i narzędzia diagnostyczne. Opcjonalność dotyczy funkcji, które można bezpiecznie odłączyć.

### Co byłoby naprawdę nowe

1. **Przenoszenie pracy między modelami.** Następny model otrzymuje cel, ograniczenia i dopuszczone fakty. Nie musi znać całego zapisu rozmowy. Zawsze można prześledzić, który model zaproponował krok.
2. **Przenoszenie umiejętności między ludźmi.** Raz przygotowany materiał można za zgodą udostępnić jako pakiet wiedzy, później dodać regułę i przykłady. Każdy odbiorca sam określa zakres działania.
3. **Przenoszenie odpowiedzialności między wykonawcami.** Z tej samej sprawy można zlecić obliczenie lokalne lub zapytać drugi węzeł o usługę. Wybór innego wykonawcy ponownie otwiera ocenę danych, kosztu i dostępu.
4. **Praca po utracie sieci.** Właściciel zachowuje lokalną historię, szkice i zaakceptowane materiały. Wysłanie zaległej propozycji po powrocie sieci wymaga sprawdzenia ważności wyceny i zgody. Użytkownik może świadomie pozostać offline.
