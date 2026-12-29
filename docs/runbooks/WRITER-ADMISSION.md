# Writer admission — lease, supervisor, restart window

Writer admission is a **cooperative** lock on a Memphis data directory: every
writer surface verifies at startup that it inherits a shared `flock` on
`<data>/state/writers.lock`, and an operator can close the ingress, wait for
running writers to finish, and reopen it. It is not a sandbox: a process that
does not run the check (an old binary, a hand-started script) is not stopped
by it.

## Files (all under `<data>/state/`, owner-only)

| File | Mode | Meaning |
| --- | --- | --- |
| `writers.lock` | 0600 | the lease every writer shares (or an operator takes exclusively) |
| `writer-ingress.lock` / `writer-ingress.json` | 0600 | maintenance gate: `{"version":1,"mode":"open"\|"closed"}` |
| `writer-admission.json` | 0600 | the enrollment marker — without it nothing is enforced |

The verifiers live in `bin/writer-admission.mjs` (TS + launcher),
`crates/memphis-operator/src/writer_admission.rs` (native TUI), plus the
bootstrap/container/CLI entrypoints. They accept two exact marker shapes:

- `{"version":1,"scope":"synthetic-fixture-only","protocol":"memphis-writer-admission-v1","surfaces":[…7…]}` — test fixtures only;
- `{"version":1,"scope":"production","protocol":…,"surfaces":[…7…],"enrolled_at":"<ISO time ≤64 chars>"}` — written by the supervisor's `enroll`.

Anything else (a partial marker, an unknown scope, a missing surface) is
refused with `production enrollment unavailable or incomplete surface inventory`.

The seven surfaces: `native-tui`, `ts-cli`, `ts-service`, `worker`,
`backup-runner`, `wal-checkpoint`, `chain-integrity`.

## Supervisor — `scripts/writer-supervisor.py`

```
--data-dir <dir>          default: $MEMPHIS_DATA_DIR or ~/.memphis

enroll --confirm          write the production enrollment (once; refuses to overwrite)
run <surface> -- <cmd…>   take the shared lease and exec the command
status                    JSON: marker, gate, writers (idle | busy | maintenance)
close --timeout <s>       close ingress; wait up to <s> for running writers to drain
reopen                    reopen ingress after maintenance
window --timeout <s> -- <cmd…>   close → run <cmd> → reopen (always reopens)
```

`run` refuses with exit 75 when the gate is closed, the lease is held
exclusively (maintenance), or the marker is missing/invalid. The child
receives `MEMPHIS_WRITER_ADMISSION_{REQUIRED,SURFACE,FD,LOCK,MODE}` plus
`MEMPHIS_DATA_DIR`.

### Unit wiring (once the enrollment is decided)

```
# memphis.service
ExecStart=/usr/bin/python3 -I -B /home/memphis/memphis/scripts/writer-supervisor.py \
  --data-dir %h/.memphis run ts-service -- /usr/bin/node %h/memphis/dist/infra/cli/index.js serve

# memphis-wal-checkpoint.service     → run wal-checkpoint   -- /usr/bin/node …/scripts/wal-checkpoint.mjs
# memphis-chain-integrity-sweep.service → run chain-integrity -- /usr/bin/node …/scripts/chain-integrity-sweep.mjs --tail 50
# memphis-scheduled-backup.service   → run backup-runner   -- /usr/bin/node …/scripts/scheduled-backup-runner.mjs --data-dir %h/.memphis
```

Interactive surfaces after enrollment must also go through the wrapper:
`writer-supervisor.py run ts-cli -- node bin/memphis.js …` and
`writer-supervisor.py run native-tui -- target/release/memphis-tui`.

## Controlled restart window

Stop every writer first (systemd units and timers, the interactive TUI, manual
CLI), then:

```
python3 -I -B scripts/writer-supervisor.py --data-dir ~/.memphis close --timeout 60
#   gate closed, drain finished  → deploy / restart
python3 -I -B scripts/writer-supervisor.py --data-dir ~/.memphis reopen
```

or in one step, `window --timeout 60 -- <deploy command>`. The gate reopens
even when the command fails. `close` on a busy lease exits 75 with
`drain timeout; ingress remains closed, no process killed` — the gate stays
closed on purpose.

## What enrollment changes (read before enrolling the host)

- **Host-only jobs refuse.** `crons/monday-admin.sh`, `crons/tuesday-code.sh`
  and `scripts/backup-to-usb.sh` exit 75 (`Host job refused during writer
  admission or conversation cutover`) while the marker exists. They are
  outside the seven surfaces by design; settle them before enrolling.
- **Un-wrapped writers refuse.** Anything started without the supervisor
  (or a hand-made lease) fails with `writer surface not admitted`.
- **Prerequisite — owner-only dirs.** The data dir and its `state/` must be
  0700 (umask-safe), not a symlink. Measured 2026-12-29 on this host:
  `~/.memphis` and `~/.memphis/state` are **0775** — `chmod 700` both first.
- **Enroll is one-shot.** `enroll --confirm` refuses when a marker or lock
  file already exists. There is no `unenroll`; rollback is deleting
  `state/writer-admission.json` (enforcement stops; state files may stay).

## Status on this host (2026-12-29)

Not enrolled: no marker in `~/.memphis/state`. Units call the programs
directly (no supervisor). The supervisor, both verifiers' production shape
and the window are in the repository with tests
(`tests/test_writer_supervisor.py`, `tests/unit/writer-admission.test.ts`,
`crates/memphis-operator/src/writer_admission.rs`); enrollment and unit
edits remain an operator decision.
