# Stary runtime i ślepy pomiar — plan 2026-12-31

Punkt wyjścia: `npm run -s ops:audit` → FAILURE, 2 otwarte (`deployment-freshness`,
`skill-catalog`). Zmierzone 31.12 przed 11:50 UTC.

## Co jest prawdą, a co nie

| twierdzenie audytu | zmierzone |
|---|---|
| `dist` jest 5 commitów w plecy | licznik się zgadza, ale `dist` jest treściowo BIEŻĄCY: `tsc --outDir /tmp/distcheck` + `diff -rq` → 0 różnic. 5 commitów to 4 nietknięte w `src/` (tools, scripts, skills) i jeden (`e8e36b3a`) zbudowany 14 s przed commitem. |
| 0 komend CLI brakuje | prawda |
| DDG skill bez manifestu nigdy nie trafi do runtime | prawda — loader czyta `catalog.manifests` (`src/mcp/tools/skill.ts:48`), repo ma tylko `SKILL.md` |
| klatka-film: runtime ≠ repo | prawda — runtime v1.1 (30.12 17:20), repo v1.2 (31.12 03:48) |
| (audyt tego NIE widzi) | **Rust jest stary**: `target/release/memphis-tui` z 30.12 22:59, `crates/memphis-napi/index.node` z 31.12 00:25, źródła `.rs` z 00:34. `strings` na oba: brak `superseded`. |

Skutek utajony: natywny arm robi `INSERT INTO evolve_requests VALUES (?,?,?,?,?,?,?,?)`
— 8 wartości, a ledger na żywo ma 9 kolumn (`note`). SQLite: `table evolve_requests has
9 columns but 8 values were supplied` (potwierdzone na kopii schematu). Następna
propozycja self-modify z kokpitu padnie przy zapisie. W transkryptach 0 trafień — błąd
jeszcze nie wystąpił.

## P1 — Rust: przebudować i zrestartować (prawdziwa dziura)

1. `cargo build --release -p memphis-tui` + `cargo build --release -p memphis-napi` z drzewa aa4a92c1.
2. Zrestartować serwis gateway (`memphis.service` startuje z `/run/user/1000/memphis-native/index.node`,
   kopia `crates/memphis-napi/index.node` robiona przy starcie) — **bez przerwania tej sesji**.
3. Zrestartować kokpit (proces TUI) — **przerywa tę sesję, decyzja operatora**.
4. Falsyfikator: `strings` obu binariów zawiera `superseded`; `INSERT` 8-wartościowy w
   `evolve_requests` przechodzi; `memphis evolve requests` dalej 4 zamknięte wiersze.

## P2 — `deployment-freshness` mierzy złą rzecz

Dziś: `git rev-list --count --since=<mtime najnowszego pliku dist> main`
(`src/infra/audit/runtime-audit.ts:373`). Mierzy KOLEJNOŚĆ, nie treść — commit zrobiony po
buildzie jest czerwony na zawsze, a stary Rust nie jest sprawdzany wcale.

1. Kontrakt: build zapisuje `dist/.build-stamp.json` = {head, builtAt, rustBinaries}.
2. Check czyta stempel i pyta o treść: czy `git diff <head>..main -- src/ crates/` jest pusty.
   Pusty → PASS, niezależnie od liczby commitów. Niepusty → FAIL z listą plików.
3. Drugi próg tego samego checku: mtime `target/release/memphis-tui` i `.node` vs mtime
   `crates/**` — stary Rust to FAIL, bo to jego dzisiaj nie widać.
4. Mutacje: stemplem sprzed src → FAIL; stemplem równym HEAD → PASS; starym binarium Rust
   przy bierzącym dist → FAIL.

## P3 — skill-catalog

1. `memphis-web-search-ddg`: dopisać `manifest.json` wg schematu `klatka-film`
   (schemaVersion, id, name, description, tags, tools, workflow, promptHints, examples, notes).
2. `klatka-film`: repo v1.2 → catalog + installed (narzędziem `memphis skills install`, nie ręcznym cp).
3. Falsyfikator: `npm run -s ops:audit` → `skill-catalog SUCCESS`, `drift=none`; `memphis skills list` pokazuje 10 skilli z repo.

## P4 — push

`git push origin main` (9 commitów, `gh auth` zalogowany, origin/main = 141443e0). Tanio i bezpiecznie — zrobić pierwsze.

## Kolejność

P4 → P3 → P2 → P1.1 → P1.2 → (P1.3 czeka na operatora: restart przerywa sesję).

## Bramy

`npm run -s ops:audit` = 0 otwartych; `cargo test -p memphis-operator --lib`;
`npm run typecheck`; test kontraktowy na nowy check (P2.4).
