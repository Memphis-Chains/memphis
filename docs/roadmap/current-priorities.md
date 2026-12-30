# Priorytety — tydzień 2026-12-22 (auto, generowane z realnego stanu)

Źródło: `cron tuesday-code.sh` · issue 0 otwartych · PR 0 · gałęzię 36

> **Ten plik jest źródłem prawdy dla sesji kodowania.** Generowany wtorek 13:00
> z realnego stanu (issue, PR, gałęzie, CI). Nie edytuj ręcznie.
>
> **ZASADA SESJI KODOWANIA:** pierwszy krok = przeczytaj `docs/roadmap/current-priorities.md`.
> Zrób pozycje z A i B. Zatrzymaj się na F — decyzje operatora, nie zgaduj.
> Po zrobieniu: odznacz checkbox, dopisz co zrobiłeś pod daną pozycją.

## A. Do zrobienia TERAZ (bez pytania, odwracalne)

- [ ] Zamknąć issue z fixem już w main (patrz sekcja B)
- [ ] Przejrzeć PR-y czekające na review (sekcja C)
- [ ] Podjąć decyzję o gałęziach z konfliktami (sekcja D)

## B. Issue otwarte, ale fix już w main

Brak — albo wszystko zrobione, albo fixy nie mają `#NNN` w commicie.

## C. PR do review

Brak otwartych PR.

## D. Gałęzie poza main

| gałąź | commity | ostatni | stan |
|---|---|---|---|
| `fork` | +1285 | 2026-11-17 | CONFLICT x273 → .githooks/pre-commit |
| `fork/backup-before-history-cleanup` | +1070 | 2026-10-07 | CONFLICT x427 → .env.example |
| `fork/ci/automerge-ruleset-and-notes` | +1111 | 2026-10-10 | CONFLICT x436 → .env.example |
| `fork/docs/adr-011-cockpit-core-tauri-shell` | +1202 | 2026-10-27 | CONFLICT x370 → .claude/handoff-2026-10-27-tui-cockpit.md, .githooks/pre-commit |
| `fork/docs/handoff-2026-10-10` | +1114 | 2026-10-10 | CONFLICT x437 → .env.example |
| `fork/docs/handoff-pr704-merged` | +1216 | 2026-10-27 | CONFLICT x346 → .githooks/pre-commit |
| `fork/feat/cockpit-usability-layer1` | +1255 | 2026-10-30 | CONFLICT x336 → .githooks/pre-commit |
| `fork/feat/native-brave-search` | +1285 | 2026-11-14 | CONFLICT x267 → .githooks/pre-commit |
| `fork/feat/tui-cockpit-ergonomics` | +1215 | 2026-10-27 | CONFLICT x367 → .claude/handoff-2026-10-27-tui-cockpit.md, .githooks/pre-commit |
| `fork/feature/durable-tool-journal` | +1194 | 2026-10-26 | CONFLICT x368 → .githooks/pre-commit |
| `fork/fix/automerge-second-trigger` | +1114 | 2026-10-10 | CONFLICT x437 → .env.example |
| `fork/fix/embed-persistence-and-chain-parse` | +1128 | 2026-10-17 | CONFLICT x430 → .env.example |
| `fork/fix/local-runtime-vault-guard` | +1288 | 2026-11-17 | CONFLICT x287 → .env.example |
| `fork/fix/minimax-m3-family-capabilities` | +1039 | 2026-10-01 | CONFLICT x425 → .env.example |
| `fork/fix/native-code-read-range-overflow` | +1252 | 2026-10-30 | CONFLICT x336 → .githooks/pre-commit |
| `fork/fix/persist-reply-limit-4000` | +1036 | 2026-10-01 | CONFLICT x424 → .env.example |
| `fork/fix/provider-credential-state-and-tui-error-log` | +1037 | 2026-10-01 | CONFLICT x425 → .env.example |
| `fork/fix/slo-expected-tool-errors` | +1036 | 2026-10-01 | CONFLICT x424 → .env.example |
| `fork/fix/soul-write-clobber` | +1038 | 2026-09-30 | CONFLICT x426 → .env.example |
| `fork/fix/task-queue-wal-stale-lock` | +1288 | 2026-11-18 | CONFLICT x250 → .githooks/pre-commit |
| `fork/fix/tui-search-unsticks-transcript` | +1218 | 2026-10-27 | CONFLICT x351 → .claude/handoff-2026-10-27-tui-cockpit.md, .githooks/pre-commit |
| `fork/fix/tui-worker-panic-surfacing` | +1037 | 2026-10-01 | CONFLICT x424 → .env.example |
| `fork/fix/upstream-nightly-format` | +1287 | 2026-11-17 | CONFLICT x262 → .githooks/pre-commit |
| `fork/main` | +1285 | 2026-11-17 | CONFLICT x273 → .githooks/pre-commit |
| `fork/probe/invalid-file` | +1115 | 2026-10-10 | CONFLICT x437 → .env.example |
| `fork/update/675` | +1124 | 2026-10-11 | CONFLICT x437 → .env.example |
| `fork/verify/automerge-probe` | +1117 | 2026-10-10 | CONFLICT x437 → .env.example |
| `fork/verify/cron-single` | +1124 | 2026-10-11 | CONFLICT x437 → .env.example |
| `chore/priorities-weekly` | +1 | 2026-12-01 | MERGEABLE |
| `chore/remove-mcode-dependency` | +1 | 2026-12-01 | MERGEABLE |
| `feat/mv2-roundtrip-2026-10-26` | +3 | 2026-10-26 | CONFLICT x5 → knip.json, scripts/quarterly-exit-test-q2.mjs, src/infra/cli/handlers/system.handler.ts |
| `fix/ci-onnxruntime-install-404` | +8 | 2026-11-19 | CONFLICT x16 → crates/memphis-operator/src/chat.rs, crates/memphis-operator/src/chat_memory.rs, crates/memphis-operator/src/chat_tool_executor.rs |
| `fix/provider-credential-state-and-tui-error-log` | +1 | 2026-10-01 | CONFLICT x5 → crates/memphis-tui/src/app.rs, crates/memphis-tui/src/error_log.rs, crates/memphis-tui/src/ui.rs |
| `fix/public-chat-production-cherry` | +1 | 2026-11-19 | CONFLICT x10 → scripts/public-chat-gateway.mjs, scripts/systemd/memphis-public-chat-gateway.service, sites/memphis-v5/chat/api.php |
| `fix/runtime-recovery-guards-20261127` | +10 | 2026-12-01 | MERGEABLE |
| `verify/automerge-probe` | +2 | 2026-10-10 | CONFLICT x2 → .github/workflows/automerge.yml |

## E. CI — czerwone

Wszystko zielone w ostatnich 20 przebiegach.

## F. DO WERYFIKACJI PRZEZ OPERATORA

Też nie umiem rozstrzygnąć sam — potrzebuję Twojej decyzji:

- [ ] Pepper vaulta (rotacja unieważnia 12 wpisów) — robić czy nie
- [ ] `sudo journalctl --vacuum-time=7d` (brak TTY u mnie)
- [ ] Rozwiązywać konflikty w gałęziach z sekcji D czy zamknąć
- [ ] Rotacja tajnych (`master-key-rotate`)

## G. Plan długoterminowy

- [ ] `docs/plans/*-repair-plan.md` — fazy 1–4
- [ ] `docs/roadmap/2026-09-29-priorities.md` — rozbudowana wersja z kontekstem

