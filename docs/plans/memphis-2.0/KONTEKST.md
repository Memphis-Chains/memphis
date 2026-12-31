# Ile kosztuje podpowiedź dla agenta?

[Plan](README.md) · [Eksperyment](RDZEN.md) · [Koszt pracy programistycznej](ODBIOR.md) · 31.12.2026

**Werdykt dla tego pilota.** Obie wskazówki warto poddać szerszej próbie. W dwóch pytaniach o konkretne fakty model przeszedł od wstrzymania się do odpowiedzi zgodnej ze źródłem. Doliczono po 75 tokenów wejścia. Pozostałe pytania nie dostały podpowiedzi. Brak podstaw do włączenia tego mechanizmu dla wszystkich rozmów.

## Wynik lokalny

**Pytania syntetyczne, dwie karty z lokalnego profilu, CPU natywnie na i3-2120 bez AVX2.** Qwen2.5 Coder 3B Instruct GGUF (`4a188102020e9c…`), `llama-cpp-python` 0.3.36. Jedno wywołanie na pytanie w każdym wariancie (n = 1 na parę pytanie–wariant), jeden token odpowiedzi na wywołanie. C oznacza brak podstaw do wyboru. A i B są odpowiedziami zależnymi od pytania.

| Nr | Zadanie sprawdzające | Karta | Wejście bez / z selekcją | Różnica | Odpowiedź bez → z selekcją | Klucz |
| --- | --- | --- | ---: | ---: | --- | --- |
| 1 | Czy brakuje prób AVX2 i trwałości B0? | S1 | 107 / 182 | +75 | C → B | B |
| 2 | Który etap jest wcześniejszy, B0 czy B2? | Powtórny temat wyciszony | 84 / 84 | 0 | C → C | A |
| 3 | Rozpoznanie tematu „Pogoda” | Brak dopasowania | 76 / 76 | 0 | B → B | B |
| 4 | Czy filtr wieku może ograniczyć siedmiodniowy raport do doby? | SLO | 108 / 183 | +75 | C → A | A |
| **Razem** | **Cztery pary** | **Dwie karty, zero powtórzeń** | **375 / 525** | **+150** | **1 → 3 odpowiedzi zgodne z kluczem** | |

Narzut wejścia to 40% przy tych krótkich pytaniach. Z odpowiedziami oba warianty zużyły odpowiednio 379 i 529 tokenów. Nie było opłat API. Kosztu sprzętu i energii nie mierzono. Wstrzymanie się przy niedostatecznych danych może być właściwe. Dwie dodatkowe zgodności z kluczem nie stanowią dowodu usunięcia dwóch błędów. W szczególności pytanie 2 nadal pozostało bez rozstrzygnięcia.

## Jak odtworzyć

[Skrypt pomiarowy](../../../tools/blood-core/measure_context.py) zawiera dokładne pytania, opcje i klucz przyjęty przed pomiarem. Odczytuje wyniki [lokalnego selektora](../../../tools/blood-core/research-context.mts) dla trzech zestawów uprawnień. Zamknięcie bramki lub odmowa dostępu do pamięci muszą dać po cztery puste wyniki. Wariant z obiema zgodami musi znaleźć dwie różne karty. Brak wymaganych kart przerywa pomiar.

Selekcja działa w ramach jednej sesji dla każdego wariantu. Do wyboru karty trafia tylko pierwotne pytanie. Stałe pytanie kontrolne z opcjami dodajemy później. Osiem wywołań modelu ma oddzielne konteksty, naprzemienną kolejność wariantów, temperaturę 0, ziarno 42 i gramatykę ograniczoną do jednej litery. Za każdym razem liczymy tokeny pełnego wejścia ChatML wraz z opakowaniem `cognitive_context` i sprawdzamy licznik `usage`. Pustego wyniku nie dołączamy do promptu.

Na tym hoście z katalogu repozytorium, z już dostępnymi wagami i lokalnym środowiskiem Pythona, bez uruchamiania serwera lub pobierania modeli.

```sh
models=/usr/share/ollama/.ollama/models
manifest="$models/manifests/registry.ollama.ai/library/qwen2.5-coder/3b"
blob=$(jq -er '.layers[] | select(.mediaType=="application/vnd.ollama.image.model") | .digest | sub(":";"-")' "$manifest")
~/.local/share/basal/venv/bin/python -B tools/blood-core/measure_context.py \
  "$models/blobs/$blob" --guide "$HOME/.blood/skill/SKILL.md"
```

**Instrukcja Blood, osobny pomiar lokalnego pliku tym samym tokenizerem na CPU.** Cały `~/.blood/skill/SKILL.md` o rozmiarze 19 011 bajtów (początek SHA-256 `25067eb33084d1b39f`) daje 6375 tokenów bez tokenów specjalnych. Plik nie był włączony do żadnego z ośmiu promptów. Nie wiadomo, jaką część instrukcji przyjmie agent programistyczny w rzeczywistym zadaniu. Pomiar tej różnicy i kosztu USD należy do [próby D3](ODBIOR.md).

## Kiedy wskazówka ma zniknąć

Pytania dobrano do znanych kart. Ten test potwierdza możliwość przekazania faktu i koszt dołączenia go do krótkiego promptu. Nie bada samodzielnego planowania, realizacji zadania ani zachowania wieloturowej historii. W rzeczywistej rozmowie raz wyświetlona wskazówka może wracać z historią i ponownie generować koszt.

Przed wdrożeniem powtarzamy próbę z pełną historią wieloturową i niezależnym zestawem pytań. Z góry ustalamy właściwe decyzje, przypadki wymagające odmowy i budżet. Porównujemy te same rozmowy w obu wariantach. Mierzymy poprawione i pogorszone decyzje, niepotrzebne powtórzenia oraz sumę tokenów wraz z historią. **Kartę, która dodaje koszt i nie poprawia żadnej decyzji, wycofujemy.** Pogorszenie decyzji dotyczącej uprawnień, ujawnienie prywatnej informacji lub powtórzenie przy tej samej decyzji zatrzymuje próbę. O dopuszczeniu rozstrzyga wynik na niezależnych zadaniach.
