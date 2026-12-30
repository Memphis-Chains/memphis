# P6 — dokończenie po Codexie, 29 grudnia 2026

Punkt wyjścia: 3d74d589 (lokalna przygotowana wersja 1.15.0) i notatka
[P6](2026-12-28-p6.md). Praca z 28–29 grudnia (P3–P6, wdrożenie, fork)
jest w commitach 0278d8e9, 3f8b0944, fc21343e, bb9ec0a6, 0967b9d3, 3d74d589.
Poniżej domknięte rzeczy, które zostały otwarte.

## 1. Skill contract — jedyna czerwona bramka

`skills/self-correcting-video/SKILL.md` nie miał sekcji `## Sidecar contract`,
więc `scripts/check-skill-contracts.mts` kończył się `missing-section`.
Dopisano sekcję z tym, co skrypt naprawdę zapisuje:

- **Sidecar writes:** `~/memphis/work/<film>/` (claims.json, jobs.json, tts/*.wav, out.mid, out.wav, film.mp4), `~/.local/share/memphis/tts-pocket/voice-state.pt`
- **Audit target:** `~/memphis/work/<film>/claims.json`

Skopiowano SKILL.md do katalogu (`~/.memphis/skills/catalog/self-correcting-video/`),
`skills install self-correcting-video --dry-run` (overwrites: yes), potem `--force`.
Kopia zainstalowana ma sekcję.

- [x] `check-skill-contracts.mts`: `skill contract gate OK — 8 skill(s) declare their sidecar writes`
- [x] `npm run -s test:ts -- tests/unit/skill-contract.test.ts`: 15/15
- [x] `npm run -s ops:audit -- --json`: `ok: true`, `failures: 0`; skill-catalog `repo=8 catalog=11 installed=11 drift=none`

## 2. Obserwacja P6 wznowiona

Stara jednostka `memphis-p6-observe-20261228.service` miała 4 z 289 próbek —
zatrzymało ją wyłączenie hosta o 21:28 CET 28 grudnia (`report.json`: `complete: false`).
Ten sam `watch.py` w nowym katalogu `~/.cache/memphis-p6-observe-20261229/`,
jednostka tymczasowa `memphis-p6-observe-20261229.service` (systemd-run --user --collect).
Pierwsza próbka: `active: true, restarts: 0, healthy: true, memory ~1.0 GB`.
Zakończenie potwierdzi pole `complete` w `report.json` po 289 próbkach (24 h).
Restart hosta przerwie pomiar — tak samo jak poprzedni.

## 3. TUI release przebudowane

`target/release/memphis-tui` z 10:13 (SHA-256 `390fccc7…`) był starszy niż
`crates/memphis-operator/src/{lib,runtime,tool_api}.rs` (dopisana `tool_api`
i poprawka peppera ze snapshotu). Przebudowa:

`./scripts/run-rust.sh build --locked --release -p memphis-tui -p memphis-operator --bins`

- nowy plik: 12 465 832 B, SHA-256 `17b82dc8ae6523dab7ad…`
- `node bin/memphis.js tui --check-only --json` → `errors: []`

## 4. Preflight bazy (tylko odczyt)

`python3 -B scripts/verify-conversation-snapshot.py data/memphis.db` → exit 1:

- `integrity: true`, `foreignKeyErrors: 0`, `uniqueRunningIndex: true`,
  `schemaUnchanged: true`, `testWrite: true`, `rollback: true`
- `checkpoints: {blocked: 34, interrupted: 36, running: 2}`
- `unreviewedOperations: 1`

Wobec pomiaru z 28 grudnia (34 blocked / 26 interrupted / 1 running / 0 nieprzejrzanych):
+10 `interrupted` to tury z dzisiejszych prób okna i CLI (`desktop-repro-session`,
`desktop-…` z Xvfb, przerwana tura bieżącej sesji TUI) — wszystkie z 29 grudnia.
Z `running`: jedna to tura tej sesji (`tui-6b338512`, proces 87054 żyje),
druga to nieaktualna tura z 28 grudnia 12:21 (proces 226637 nie istnieje).
`unreviewedOperations: 1` należy do żywej tury tej sesji (`memphis_exec` started 17:31).
Żadnej tury nie potwierdzono i nie ponowiono — to decyzja operatora z passphrasą.

`package.json` i root `npm-shrinkwrap.json` (dependencies/devDependencies/
optionalDependencies) — bez rozjazdu; bramka z dokumentu S2–S9 spełniona.

## 5. Co nadal otwarte (poza tą sesją)

- `gh auth status`: token w keyringu nieprawidłowy → operator: `gh auth login --web`
- potwierdzenie 34 tur `blocked` (i nowych `interrupted`) — `memphis recovery acknowledge <id>` z passphrasą
- produkcyjny nadzorca writer-admission w jednostkach + okno kontrolowanego restartu
- Brave 422 (nieważny token subskrypcji) — po rotacji klucza
- iPhone: certyfikat zaufany na urządzeniu; Tauri na iOS (Mac + Xcode)

## 6. Nadzorca writer-admission i okno restartu (po P6)

Dwa z trzech warunków wdrożenia z P6 (nadzorca produkcyjny, okno kontrolowanego
restartu) mają teraz kod; trzeci (34 blocked tur) czeka na operatora z passphrasą.

- `scripts/writer-supervisor.py` — `run <surface> -- <cmd>` (shared flock na
  `writers.lock` + brama `writer-ingress.json`, env `MEMPHIS_WRITER_ADMISSION_*`,
  dziedziczony fd), `status`, `enroll --confirm` (znacznik `production` z
  `enrolled_at`, jednorazowy), `close --timeout`, `reopen`, `window --timeout -- <cmd>`.
- Weryfikatory przyjmują drugi dokładny kształt znacznika: `scope: production` +
  `enrolled_at` (≤64 znaki). Node `bin/writer-admission.mjs` i Rust
  `writer_admission.rs` — ten sam predykat, ta sama treść odmowy. Fixture bez zmian.
- Testy: `tests/test_writer_supervisor.py` (7 — w tym dziecko z Node-owym
  weryfikatorem przechodzi na fd od nadzorcy, brama zamyka, drain timeout,
  window reopens po błędzie komendy), `tests/unit/writer-admission.test.ts` +1,
  `writer_admission.rs` + produkcja.
- Runbook: `docs/runbooks/WRITER-ADMISSION.md`.
- Stan hosta: **niezarejestrowany** (brak markera). Zmierzone 29.12:
  `~/.memphis` i `~/.memphis/state` mają 0775 — przed enroll `chmod 700` obu;
  `monday-admin.sh`, `tuesday-code.sh`, `backup-to-usb.sh` odmawiają (exit 75)
  przy znaczniku, więc trzeba je rozstrzygnąć przed enroll. Jednostki nadal
  wołają programy bezpośrednio (bez nadzorcy).
