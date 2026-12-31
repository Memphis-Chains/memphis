# Okno Memphis w Blood i GTK 3

Opcjonalny klient dla Linuksa. Widok w Blood łączy się przez dwa lokalne potoki z [adapterem Desktop](../memphis-desktop/src/blood.rs). Proces Rust obsługuje sesję, wybór dostawcy, prawa i wywołania narzędzi. Okno pokazuje fazy pracy oraz numer, wynik i czas czynności. Zamknięcie okna zgłasza przerwanie. Brak wyniku akcji wymaga sprawdzenia jej skutku przed ponowieniem.

Wymagane są działający [Desktop](../memphis-desktop/README.md), Blood, Clang oraz pliki deweloperskie GTK 3. Z głównego katalogu repozytorium wykonaj poniższe polecenia. Instalacja standardowego okna WebKit nadal działa bez kompilatora Blood.

```sh
bash skills/memphis-build-blood/scripts/build.sh gtk read
bash skills/memphis-build-blood/scripts/build.sh gtk build
apps/memphis-desktop/build-linux.sh
npm run desktop:install -- --blood
memphis-desktop --blood
```

Test `xvfb-run -a python3 apps/memphis-blood/test-window.py` podaje fikcyjne zdarzenia. Test `python3 apps/memphis-desktop/smoke.py --installed --blood` uruchamia zainstalowany interfejs na tymczasowym profilu i sprawdza zapisaną turę lokalnego dostawcy diagnostycznego. Oba używają Xvfb i xdotool. Wersja GTK obejmuje rozmowę, wyszukiwanie i stan silnika. Mission Control i edycja umiejętności pozostają w standardowym Desktop.

Pierwowzór okna pochodzi z lokalnej gałęzi rozwojowej Memphis. Ten wariant pomija prywatny pilotaż handlowy. [Prototyp rdzenia 2.0](../../docs/plans/memphis-2.0/RDZEN.md) działa jako oddzielny program do prób syntetycznych.
