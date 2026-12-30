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

The Node and native verifiers in `bin/writer-admission.mjs` and
`crates/memphis-operator/src/writer_admission.rs` use the same inventory as
the Python supervisor. The marker must match one row exactly, including order.

| Version | Protocol | Ordered surfaces |
| --- | --- | --- |
| 1 | `memphis-writer-admission-v1` | `native-tui`, `ts-cli`, `ts-service`, `worker`, `backup-runner`, `wal-checkpoint`, `chain-integrity` |
| 2 | `memphis-writer-admission-v2` | All seven v1 entries in that order, then `native-desktop` |

Both versions require exactly `version`, `protocol`, `surfaces` and `scope`
for `synthetic-fixture-only`. The `production` scope also requires a nonempty
`enrolled_at` timestamp. The supervisor writes UTC timestamps. A mixed or
incomplete inventory is refused before the command starts. The ingress gate
file has a separate format and stays at version 1.

New registrations use v2. An existing v1 marker remains unchanged and cannot
admit a desktop writer. Legacy fixture tools still exercise v1. The desktop
keeps ordinary startup on a profile without a marker or requested lease.
With enrollment, both the Node launcher and Rust check the desktop role, and
the launcher passes the validated descriptor to the child at the same number.
The informational `--version` path does not open the operator.

## Supervisor — `scripts/writer-supervisor.py`

```
--data-dir <dir>          default: $MEMPHIS_DATA_DIR or ~/.memphis

enroll --confirm          write the production enrollment (once; refuses to overwrite)
run <surface> -- <cmd…>   take the shared lease and exec the command
status                    JSON with marker, markerVersion, gate and writers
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

For an already enrolled v2 profile, pass the **same canonical data directory**
to the supervisor and desktop. The standalone Linux profile also ships the
supervisor and its lease module under the active release's `scripts/` directory.
These examples assume that the operator has already decided to enroll.

```sh
python3 -I -B scripts/writer-supervisor.py --data-dir "$profile" status
python3 -I -B scripts/writer-supervisor.py --data-dir "$profile" run native-desktop -- node apps/memphis-desktop/launch.mjs --check-only
python3 -I -B scripts/writer-supervisor.py --data-dir "$profile" run native-desktop -- memphis-desktop
```

A direct desktop menu entry has no supervisor lease and will refuse on an
enrolled profile. Review the menu and every other writer before enabling
production. For an isolated integration test, build the release desktop and
run `python3 -I -B apps/memphis-desktop/test-writer-admission.py -v`. The
test supplies its own HOME, data directory and dummy database.

## Controlled restart window

Stop every writer first (systemd units and timers, the interactive TUI, manual
CLI), then:

```
python3 -I -B scripts/writer-supervisor.py --data-dir ~/.memphis close --timeout 60
#   gate closed, drain finished  → deploy / restart
python3 -I -B scripts/writer-supervisor.py --data-dir ~/.memphis reopen
```

or in one step, `window --timeout 60 -- <deploy command>`. A window requires
open ingress. It holds the ingress lock and the exclusive writer lease during
the command. A second window or a concurrent reopen is refused. Start writers
only after the window exits. If the command fails, the window still reopens
its own gate. A pre-existing closure or a drain timeout stays closed. `close` on a busy lease exits 75 with
`drain timeout; ingress remains closed, no process killed` — the gate stays
closed on purpose.

## What enrollment changes (read before enrolling the host)

- **Host-only jobs refuse.** `crons/monday-admin.sh`, `crons/tuesday-code.sh`
  and `scripts/backup-to-usb.sh` exit 75 (`Host job refused during writer
  admission or conversation cutover`) while the marker exists. They are
  outside the registered surfaces by design; settle them before enrolling.
- **Un-wrapped writers refuse.** Anything started without the supervisor
  (or a hand-made lease) fails with `writer surface not admitted`.
- **Prerequisite — owner-only dirs.** The data dir and its `state/` must be
  0700 (umask-safe), not a symlink. Measured 2026-12-29 on this host:
  `~/.memphis` and `~/.memphis/state` are **0775** — `chmod 700` both first.
- **Enroll is one-shot.** The supervisor refuses to replace an existing
  marker or lock. There is no automatic v1 upgrade. Do not edit the inventory
  in place. Keep an existing profile at v1 until a separate migration has
  been rehearsed with all writers stopped and a verified recovery set.
- **Rollback requires a matching set.** Older writers reject a v2 marker.
  Keep the gate closed if a rollback would combine incompatible binaries
  and state. Restore a verified matching set on a separate profile and check
  the committed data before switching. Removing a marker would disable
  enforcement and is not a rollback procedure.

## Status on this host (2026-12-29)

Not enrolled: no marker in `~/.memphis/state`. Units call the programs
directly (no supervisor). The supervisor, both verifiers' production shape
and the window are in the repository with tests
(`tests/test_writer_supervisor.py`, `tests/unit/writer-admission.test.ts`,
`crates/memphis-operator/src/writer_admission.rs`); enrollment and unit
edits remain an operator decision.
