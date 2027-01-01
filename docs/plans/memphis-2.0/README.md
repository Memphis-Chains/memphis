# Memphis 2.0 · memphis-v5

**[Ultraplan 0.6 · Maksimum Blood](MAKSIMUM-BLOOD.md) · projekt do weryfikacji · 1 stycznia 2027**

**[S2 · kolejne partie](S2-SERIES.md)** przenosi nadzór nad zapisem do Blood. Trzy partie utworzyły jeden dziennik 10 022 bloków. Przy zachowanych potwierdzeniach poza profilem Blood wykrywa cofnięcie dziennika do starszego stanu. Próba dotyczy osobnej demonstracji na Linuksie.

**[S1 · powrót po przerwaniu](S1-JOURNAL.md#powrót-po-przerwaniu)** zachowuje punkt kontrolny na dysku. Przy następnym starcie Blood może dokończyć dokładnie tę samą podpisaną partię. Po zatwierdzeniu ponowny start tylko sprawdza wynik. Rozbieżności lub brak dowodu zatrzymują zapis. Tryb demonstracyjny jest odizolowany od usługi 1.x.

**[S1 · zapis i weryfikacja](S1-JOURNAL.md)** rozszerza B0 o dziennik 10 000 podpisanych bloków na dysku. Blood prowadzi zapis i ponowny odczyt, a biblioteka 1.x podpisuje i sprawdza bloki. Po przerwaniu zapisu silnik zachowuje niepełny plik i odmawia nadpisania. Próba dotyczy wyłącznie katalogu syntetycznego.

**[P5 · próg powrotu, koszt i odtworzenie](P5.md)** obejmuje konfigurowalny próg od 11 do 100% w Blood i Rust. Starsze historie zachowują 20%. Wspólna próba obejmuje 522 porównania, 34 niezgodne historie po zmianie progu i 165 odrzuconych wejść. **B0 pozostaje otwarte.** Odbiór wymaga kwalifikacji obu maszyn i rzeczywistych rozliczeń prób programistycznych.

**[P4 · magazyn](RDZEN.md#10-p4--magazyn)** łączy Blood z oryginalnym SQLite na kopii. Uprawniony odczyt podpisanej próbki zwraca numery bloków w kolejności trafień. Audyt samego indeksu zwraca jedynie licznik. Nowszy `bsqlite` nadal zalicza 6/8 prób.

**[P3 · Blood i Rust](RDZEN.md#9-p3--kontrola-rust)** dały zgodne wyniki dla 123 prefiksów historii i 17 rodzajów decyzji. Oba programy odrzuciły 140 błędnych wejść bez częściowego raportu.

**[P2 sprawdza dostęp przed odczytem](RDZEN.md#8-p2--dostęp-przed-odczytem).** W 51 próbach odmowy na Linuksie host ani razu nie połączył się z testowym magazynem. [P1 i PULSE](RDZEN.md#7-p1--dwie-sprawy-i-pulse) nadal działają na syntetycznych danych. [Publiczny fork języka](https://github.com/Memphis-Chains/blood) pozwala przypinać i sprawdzać źródła. Kod silnika zostaje w [engine/blood](../../../engine/blood).

**Nazwa publiczna** — memphis-v5. **Wersja techniczna** — Memphis 2.0. Numer pakietu, nazwy repozytoriów i instalacja 1.x pozostają bez zmian. Ten dokument przedstawia propozycję do oceny. Nie przyznaje uprawnień do migracji, publikacji, transakcji ani zmiany profilu.

> Zaczynam pracę na własnym komputerze. Mogę zmienić model, zaprosić drugi węzeł, zlecić zadanie i wrócić po awarii. Nadal wiem, co zatwierdziłem, co opuściło komputer, co naprawdę wykonano i skąd pochodzi odpowiedź.

**Hipoteza architektoniczna.** Na każdym komputerze działa jeden silnik Blood na profil. Kieruje sprawami, pamięcią, uprawnieniami i zadaniami. TypeScript, Rust, Python i C dostarczają wymienne połączenia z otoczeniem. Własny Worker Memphisa obsługuje pracę asystenta. Agora prowadzi księgę firmy i ma swojego Workera. Matrix łączy niezależne węzły. Autor może udostępnić wiedzę przez Watrę, a użytkownik zastosować do niej prywatną regułę Memphis-ML.

## Stan na 1.01.2027

**Nowe pomiary B0.** [Blood 0.0.28 i 0.0.30](B0-2027-01-01.md) przeszły ten sam sprawdzian 10 000 bloków. Kompilator 0.0.30 odrzucił odczyty przez usługi zegara i systemu plików. Przepuścił licznik czasu mimo pustego zestawu uprawnień. Silnik `bsqlite` przeszedł 6 z 8 kontroli. Zapytanie z `snippet()` zostało odrzucone. W projekcie zachowujemy oryginalny SQLite za adapterem. Próby nie zmieniły usługi ani lokalnej wersji kompilatora.

**1.x · uruchomienie lokalne.** Po restarcie usługi 1.15.0 działają harmonogram i trzy [kontrole](../../runbooks/SKILL-MONITORS.md). W TUI i Desktop użytkownik widzi fazę analizy, gdy model ją sygnalizuje, oraz rozpoczęte czynności i ich wyniki. [Ultraplan 1.x](../ULTRAPLAN-MEMPHIS-1.16-2026-12-29.md) rozróżnia uruchomienie lokalne i wydanie.

**Blood · prototyp.** [Symulator](RDZEN.md) odtwarza historię homeostatu. Dla każdej badanej sprawy Blood i Python zwracają zgodny widok decyzji. PULSE ocenia dostarczone pomiary, bez połączenia z działającą usługą. **B0 pozostaje otwarte.** Do B1 brakuje m.in. natywnego pomiaru na maszynie z AVX2. Pełny silnik wymaga m.in. uwierzytelnienia, trwałego zapisu i porównania z 1.x. Polecenie demonstracyjne po kompilacji to `engine/blood/memphis recall < tools/blood-core/example.events`.

**Podpowiedzi · eksperyment lokalny.** [Próba kosztu i wpływu na odpowiedź](KONTEKST.md) dotyczy dwóch wskazówek. Nie zmieniono konfiguracji działającej usługi ani eksportu telemetrii.

| Część | Co sprawdzić |
| --- | --- |
| [Maksimum Blood](MAKSIMUM-BLOOD.md) | Granice biblioteki i hosta, mapa modułów R01–R16, kolejność zmian P1–P5 i zasady utrzymania forka |
| [Pomiary B0 z 1.01](B0-2027-01-01.md) | Źródła, artefakty, trzy mutacje reguły i odtwarzalny test FTS5 oraz WAL |
| [Prototyp homeostatu](RDZEN.md) | Model Mazura, telemetria, zakres symulacji i odtwarzanie bez Blood |
| [Wspólna logika](LOGIKA.md) | Kto podejmuje decyzję, kto zapisuje wynik i jak wracamy po awarii |
| [Plan odbioru](ODBIOR.md) | Kolejność prac, testy, progi, dowody i warunki wycofania |
| [Mapa funkcji](POKRYCIE.md) | Powiązanie katalogów obecnego Memphisa ze scenariuszami 2.0 |

## 01 · Co ma domknąć wersja 2.0

Proponuję uznać za jednostkę pracy **sprawę**. To może być pytanie o wcześniejszą decyzję, projekt, zlecenie usługi albo zakup. Sprawa łączy cel, źródła, uczestników, kolejne decyzje i wyniki. Użytkownik może prowadzić ją przez wiele sesji. Zwykła rozmowa działa od razu, bez zakładania projektu czy konta w sieci.

**Jedna historia z punktu widzenia właściciela.** W Mission Control widzę cel, ostatni potwierdzony wynik, otwarte zobowiązania i następną decyzję. Otwieram dowód z pamięci albo z właściwej aplikacji. Gdy kontrahent wycofa dostęp, zostają moje uprawnione lokalne zapisy. Nowa synchronizacja wymaga aktualnej zgody.

| Sposób korzystania | Co powinienem móc zrobić |
| --- | --- |
| Sam, bez sieci | Otworzyć profil, wyszukać źródło, pracować z dostępnym modelem lokalnym, zachować szkic i odtworzyć projekt. Bez modelu nadal działa odczyt danych. |
| Z własnym agentem | Wybrać kontekst i budżet, obejrzeć plan, dopuścić konkretną akcję, zatrzymać wykonanie i sprawdzić wynik. |
| Z drugim właścicielem | Sparować urządzenia, udostępnić wybrane pola, wymienić ofertę lub pakiet wiedzy i cofnąć zgodę. Każda strona zachowuje własną księgę i politykę. |
| Jako firma lub twórca | Zacząć z pustą Agorą. Wystawić własną ofertę, przyjąć zlecenie testowe, sprawdzić wynik Workera i rozpatrzyć spór. |

**Granica wydania.** Rdzeń działa samodzielnie. Pełne domknięcie memphis-v5 wymaga również odbioru opcjonalnej współpracy dwóch niezależnych węzłów, Agory i Workera na danych fikcyjnych oraz kontrolowanego importu pakietu wiedzy. Instalacja tych modułów pozostaje dobrowolna. Bez udanej próby między węzłami publikujemy co najwyżej wynik pilota.

## 02 · Jedna demonstracja całego produktu

**Próba odbiorowa „Dwa zestawy szachów”.** Dwie osoby, dwa oddzielne komputery, dwie prywatne instalacje. Fikcyjna oferta z istniejącego scenariusza Agory. Przebieg docelowy łączy dzisiejsze odrębne próby. Każdy punkt zostawia sprawdzalny ślad.

1. **Cel.** Kupująca zakłada w Mission Control sprawę „Warsztaty szachowe”. Zapisuje limit 30 zł. Zmienia model i pyta o limit. Otrzymuje 30 zł z odnośnikiem do swojej decyzji. Treść notatki pozostaje lokalna.
2. **Odkrycie.** Sprzedawca w pustym sklepie tworzy ofertę. Świadomie udostępnia tylko nazwę, wariant, jednostkę, cenę i rewizję oraz potrzebne identyfikatory. Kupująca widzi ją w Agorze. Sprzedawca nie poznaje jej limitu.
3. **Uzgodnienie.** Strony potwierdzają urządzenia i zakres prywatnej wymiany przez Matrix. Agent uzyskuje wycenę dwóch zestawów po 12 zł. Ekran pokazuje odbiorcę, 24 zł, tryb symulacji i koniec ważności. Podmiana kwoty albo urządzenia unieważnia akceptację.
4. **Decyzja.** Kupująca zatwierdza dokładnie tę wycenę. Sprzedawca niezależnie sprawdza ofertę, dostęp i warunki. Agora zapisuje w jednej transakcji jedno zamówienie, jedną płatność testową i jedno zadanie walidacji.
5. **Awaria.** Zrywamy łączność po zapisie, przed dostarczeniem potwierdzenia. Po restarcie użytkowniczka widzi „Trzeba sprawdzić wynik”. Z innego dopuszczonego interfejsu odczytuje stan tej samej operacji. Drugi klik nie tworzy drugiego zamówienia.
6. **Praca.** Worker sprawdza dane zlecenia. Wynik „Dane poprawne” pozostawia dostawę i rozliczenie rzeczywiste poza próbą. Osobny przebieg obejmuje utratę kontaktu z Workerem po rozpoczęciu oraz spór.
7. **Wiedza.** Twórca udostępnia autorski konspekt zajęć z licencją. Kupująca osobno dopuszcza import przez katalog Watry na Agorze. Po rozłączeniu odszukuje regułę ze wskazaniem autora, wersji i źródła. Cofnięcie importu usuwa ją z aktywnego wyszukiwania.
8. **Domknięcie.** Kupująca cofa dostęp urządzeniu i odtwarza profil na czystej instalacji. Widzi projekt, zgodę historyczną i otrzymane potwierdzenie. Stare urządzenie nadal jest zablokowane. Odtworzenie nie uruchamia zakupów, publikacji ani ponownego zlecenia.

**Wynik końcowy** — obie strony potrafią osobno wyjaśnić przebieg. Raport porównuje liczby rekordów, listę przesłanych pól i historię zgód. Właściciele nie muszą wymieniać pełnych baz ani prywatnych rozmów.

## 03 · Karta decyzji operatora

**Wynik konsultacji z 31.12.2026.** D1, D2, D4, D5, D7 i D8 przyjęte jako założenia prób. D3 warunkowo na B0–B1. D6 odroczone. To zakres doświadczenia. Migracja, wdrożenie i publikacja pozostają odrębnymi decyzjami.

| ID | Ustalenie robocze | Co zależy od decyzji |
| --- | --- | --- |
| D1 | Binarka i pakiet zawsze `memphis`. Wersja techniczna `2.0.0` i publiczna `memphis-v5` w `--version` i metadanych artefaktów. Prototyp ma przyrostek `-dev`. | Nazewnictwo, wsparcie i niezależne wersje protokołów. |
| D2 | Zachować jeden przebieg sprawy i jeden punkt sprawdzania każdej operacji. Stan handlowy prowadzi wyłącznie Agora. | Odpowiedzialność modułów i sposób wymiany dowodów. |
| D3 | Eksperyment B0–B1. Wspólna biblioteka Rust stanowi kontrolę dla biblioteki Blood. [Uzasadnienie wyboru](LOGIKA.md) obejmuje typowane efekty, czytelność, odtwarzalność i koszt zmiany. | [Proponowany próg wstrzymania D3](ODBIOR.md) to ≥3× kosztu Rust w tokenach lub USD. SQLite, kryptografia, TLS i Matrix pozostają w sprawdzonych bibliotekach. |
| D4 | Pierwszy wspierany profil to Linux. [Maszyny i budżety B0](ODBIOR.md). Zachować CLI, TUI i Desktop przez adaptery. Pierwsze okno Blood pozostaje opcjonalne. | Zakres instalatora, testów i wymagań sprzętowych. |
| D5 | Do pełnego odbioru włączyć dwa niezależne węzły Matrix, zakup symulowany, Workera v3 i jeden pakiet offline. | Wymagane dwa urządzenia, dwoje operatorów i pomiar skutków awarii. |
| D6 | Odroczone. Dostęp mobilny wymaga próby na fizycznym iPhonie. Generator aplikacji z forka, Android i podpisane aktualizacje prowadzić osobno. | Brak urządzenia ogranicza deklarację mobilną. Nie blokuje lokalnego wydania Linux. |
| D7 | Oddzielnie oceniać rzeczywiste płatności, publiczny sklep, automatyczną realizację i współdzielone obliczenia. | W 2.0 jawna symulacja i ograniczony katalog. Bez rzeczywistych środków, klientów i zleceń wykonawczych. |
| D8 | Traktować Memphis-ML jako opcjonalny język reguł. Porównać go z prostym formularzem na tych samych trzech sytuacjach. | Brak zależności rdzenia od niedokończonej maszyny wirtualnej. Decyzja o interpreterze po próbie R16. |

### Granica pierwszego eksperymentu

Pierwszy wynik ma być mały i rozstrzygający. Na syntetycznym profilu pokażemy odczyt tej samej historii przez 1.x i Blood, odpowiedź ze źródłem oraz identyczną odmowę niedozwolonej operacji. Dostarczymy porównanie czasu i pamięci oraz osobny pomiar tokenów i USD na tę samą zmianę kodu w Blood i Rust. Dopiero wtedy powstanie estymacja dalszej migracji. Wcześniejsze 6–12 miesięcy pozostaje hipotezą.

**Odrębne decyzje** dotyczą zmiany produkcyjnego profilu, podniesienia uprawnień, uruchomienia integracji zewnętrznych i publikacji. Każde odstępstwo od planu powinno podać ograniczenie, decyzję właściciela, odpowiedzialnego za sprawdzenie i test, który zamknie temat.
