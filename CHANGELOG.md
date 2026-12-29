## Unreleased

## v1.15.0 - 2026-12-29

### Memphis Desktop for Linux

The [Tauri 2 desktop application](./apps/memphis-desktop/README.md) uses
`memphis-operator` for streaming chat, session history, model selection,
reasoning effort and local memory search. The Linux build lives outside the
headless Cargo workspace. The [local build notes](./docs/releases/v1.15.0.md)
cover installation, verification and distribution limits.

### A background child holding a pipe is not an unknown outcome — the recovery guard no longer needs `/recovery` for a finished command

Measured 2026-12-27 15:56 UTC in session `tui-6b3132b5`: the model ran
`timeout 60 /tmp/phone-live-check.sh 2>&1`, which started
`( sleep 25 ) | ssh -tt ... &` — the subshell inherited stderr — and the
script then finished and printed its lines. The drain waited two seconds,
gave up and returned `ToolOutcomeUnknown("output pipes did not close
cleanly")`; the turn went `interrupted` and the recovery guard blocked the
session until the operator ran `/recovery`.

The shell's exit status was already known; one pipe was still held open by
a descendant the command had backgrounded on purpose. The drain now keeps
what was captured, marks the output `truncated` and carries
`outputIncomplete: true`; the result is the command's own exit code.
Timeout and cancellation still return `ToolOutcomeUnknown`.

$ cargo test -p memphis-operator → 349 passed.

### A refused tool call is not an unknown outcome — the recovery guard no longer demands `/recovery` for a call that never ran

Measured 2026-12-27 15:09 UTC in `primary::operator:local`: the model called
`memphis_exec` with `{"cmd": ...}` instead of `command`. The tool refused before
dispatch, but the loop recorded the operation as an unknown outcome ("tool
returned an error after dispatch") and the recovery guard then blocked every
side-effecting call until the operator ran `/recovery`.

A refusal is proof that nothing ran. `OperatorError::ToolNotDispatched` now
marks argument validation, unknown tool names, tier refusals and path/URL
guards; the loop settles those operations as `failed` and hands the error
back to the model, so the turn continues. `memphis_web_fetch`,
`memphis_brave_search` and `memphis_classify` — which read and write nothing
locally — are no longer treated as side-effecting while the guard is armed.
The same class was measured in five other turns over the previous two days:
tool-name typos, a `memphis_git` read-only refusal and web-tool failures.

$ cargo test -p memphis-operator → 348 passed; cargo test -p memphis-tui → 206 passed.

### A falsifier deleted the runtime's `.env` — and the pepper that opens the vault was one `rm` from being gone

The forbidden-path gate's falsifier wrote its payload to the **live**
`/home/memphis/memphis/.env` instead of a scratch path. `git add .env` rejected
it — because the path is gitignored, not because any gate refused it — and the
`rm -f .env` that followed removed the operator's configuration file.
`memphis.service` could not start: systemd refuses a unit whose
`EnvironmentFile=` is missing.

**Nothing was lost, and the reason is worth writing down.** The pepper that
opens the vault lived in exactly one file, and no backup on this host contains
it — `scripts/backup-exclude-policy.json` excludes `.env` from every archive,
correctly and deliberately. The three historical peppers in the pre-scrub git
backup do **not** open the live vault. The live pepper was found in the
operator's own chat history in `data/memphis.db`, and it was selected **by
proof**: a candidate counts only when it unwraps `vault-state.json` _and_
decrypts every entry. One candidate out of fifteen decrypts **17/17** entries —
the provider keys, the Telegram bot token, the GitHub PAT, the DID seed and
nine memory archives.

**The API token was reissued, not guessed.** The 2026-09-30 rotation is
redacted at every write site, and the daemon compares the token verbatim with
no verifier, so a candidate cannot be tested. A fresh token came from the
repository's own generator; off-host clients have to be updated by the operator.

**Measured after the restart:** `ActiveState=active`, `NRestarts=0`;
`memphis health` → `status: ok`, `vaultInitialized: true`; `memphis doctor` →
61 checks, 48 pass, 13 warn, **0 fail**; `memphis chain verify` → `ok: true`,
14 chains, 12 840 blocks; the Telegram gateway comes up with the same
provider/model pair it logged before the outage; an authenticated HTTP request
with the new token returns 200.

The vault was sealed into `~/runtime-archives/vault-recovery-2026-11-26/`
**before** any reinstall, because the setup wizard initialises a new vault and
`vault init --force` overwrites both vault files irrecoverably. The procedure
lives in `docs/runbooks/RESTORE-VAL-AFTER-ENV-LOSS.md`; the incident in
`docs/postmortems/2026-11-26-live-env-destroyed-by-falsifier.md`.

### The runtime's own `.env` sat in the published history for eight months

A file named `.env` was committed in March 2026 and stayed in the published
history of this repository until 2026-11-26 — sixteen commits, eight months.
It was not a template: it held four non-empty values under
`MEMPHIS_VAULT_PEPPER` and one under `MEMPHIS_API_TOKEN`.

**Measured before anything changed, and without printing a value:** two
distinct vault peppers (18 and 64 characters) and one API token; the live
pepper and the live token do **not** match the published ones, so nothing in
the running system was compromised. The exposure was real but stale — and a
pepper that is published is a pepper that is not secret, which leaves every
vault archive encrypted under the OLD pepper decryptable by a reader of the
history.

**The history was rewritten, and verified before it was published.** A
recovery point first (a byte copy of `.git`, a bundle of all 213 refs, a
bundle of the local-only branches), then a full mirror rewritten with
`git filter-repo --path .env --invert-paths` — 3 927 commits in 1.8 s. The
verification is the part that matters: `.env` in 0 commits, `git fsck` exit
0, and for **all 69 branches and tags** the tree is identical to the
original minus `.env`, with author, committer, dates and subject preserved
(400/400 sampled) and **0 commits pruned** — the shape of the history did
not change, only the file did. `.env.example` was kept on purpose: it is a
template with no values.

**`main` was refused, and the gate that refused it was not a bug.** The
ruleset "main" (id 14186283) carries `non_fast_forward` plus four required
checks and has **zero bypass actors** — not even the repository admin
passes. With the operator's consent, the checks were dispatched on the
rewritten SHA first (all four contexts green on the exact commit being
pushed), the rules were relaxed for the push alone, and the ruleset was
restored from its JSON dump and verified byte-identical right afterwards.
The push took under ten seconds.

**The cheap half of the answer is now in place.** `src/infra/audit/forbidden-paths.ts`
owns the rule, `scripts/check-forbidden-paths.mts` runs it over the staged
files, and `tests/fixtures/forbidden-path-cases.json` (15 cases) with
`tests/unit/forbidden-paths.test.ts` (21 tests) pin it. The pre-commit hook
runs it on every staged change. The gate reads PATHS only, so it can never
print a secret into a log. Staging a `.env` fails it with exit 1;
`.env.example` passes.

**Still open, measured:** the public fork `elathoxu-crypto/memphis-fork`
carries the pre-scrub history and no token on this host may write to it
(the rewrite is prepared and verified, 66/66 refs); six `.env` blobs remain
reachable through GitHub-owned `refs/pull/*`; five local branches and two
detached worktrees still point into the old history; and the open question
the incident actually leaves is whether any vault archive was encrypted
under the exposed pepper. See
`docs/postmortems/2026-11-26-secret-env-in-published-history.md`.

### Eight open items from the 22.09 incident — measured, then closed

The audit of 2026-09-22 ended with eight unchecked boxes. Two months later
they were still open, and the runtime audit still counted them:
`postmortem-status … open=8 in 1 document(s)`.

Every one of them was measured on this host **before** anything changed —
and three were not what their one-line summary claimed.

**A4 was already satisfied — by the unit that was RUNNING, and not by the
unit GENERATOR.** The live unit says `Restart=always` with `MemoryMax=4G`;
`buildUserServiceUnit` (what `memphis service install` deploys) said
`Restart=on-failure` and carried no ceiling at all. The gate read only
files, so it passed. The drift was invisible because the gate was looking
somewhere else. The policy now has ONE owner
(`src/infra/runtime/service-unit-policy.ts`), the generator renders it, and
the gate holds the shipped units **and the generated unit** to it.

**B2 was not "install, then sandbox-run for 60 s" — the loader never said
what it was about to write.** It now computes a PLAN first (directories,
files, sizes, whether an installed skill would be replaced) and the install
APPLIES that same plan, so the dry-run and the install cannot describe
different things. `memphis skills install <id> --dry-run` prints the plan
and writes nothing.

**B3 was about `boot-failures.json`, not about a directory layout.** The
counter existed exactly for this purpose — MEASURED 2026-09-22: 50+
failed restarts in three minutes, every ~5 s, the counter at 50 entries,
and the service kept restarting anyway. More than five failures in ten
minutes now refuses the start with exit **102**, which is in the unit's
`RestartPreventExitStatus=101 102 103` — so systemd does not restart it,
and the service stays DOWN with the reason in the log instead of
flickering through restarts that hide the cause.

**C1 gave every one of the seven skills a voice.** Each now carries a
`## Sidecar contract` section naming its sidecar writes and its audit
target (`none` is an answer, not an omission), and the rule that keeps
writes out of `chains/` — the shape that crashed Memphis on 2026-09-22 —
has one owner and a gate. The postmortem asked for a `compat.test.sh` per
skill; that is a copy of one rule in every directory, and a copy per
directory is how rules drift.

| item | what it was                                   | what it is now                                                           |
| ---- | --------------------------------------------- | ------------------------------------------------------------------------ |
| A4   | the generator wrote `on-failure`, no ceiling  | one policy owner; the gate reads the generated unit too                  |
| B2   | the loader wrote first and told nothing       | a plan first; `--dry-run` prints it and writes nothing                   |
| B3   | the counter existed, nobody read it           | > 5 failures / 10 min refuses the start (exit 102)                       |
| C1   | four skills said nothing                      | seven skills declare; a gate fails on a missing or `chains/` declaration |
| C2   | no pre-commit chain gate                      | the hook sweeps the corpus when the corpus — or its reader — changes     |
| C3   | `docs/SKILLS.md` did not exist                | it exists, with the rule, the table and the gate                         |
| C4   | the allowlist was read but not registered     | it is registered, and `memphis doctor` shows it                          |
| D2   | the roadmap said nothing about `chains/halt/` | it has a "Deprecated Paths And Sidecars" section                         |

**THE GATES, and they can fail.** The systemd rules live in
`src/infra/audit/systemd-unit-rules.ts` and are read by the gate and by
`tests/fixtures/systemd-unit-contract.json` (10 cases); the skill
contract lives in `src/infra/audit/skill-sidecar-contract.ts` and is read
by `tests/fixtures/skill-contract-cases.json` (10 cases). Measured
falsifiers: breaking the unit policy makes the gate fail with
`policy-mismatch` **and** `not-restart-always`; a skill that declares
`chains/halt/events.jsonl` fails with `writes-under-chains`; six boot
failures in ten minutes make the gate refuse.

### The backup path froze the runtime — and that is why a stop became a kill

On the night of 2026-11-25 the runtime was stopped at 02:28:53 and killed at
02:29:38. The shutdown handler **never ran**: not one `shutdown.*` line was
written in the 45 seconds in between, and systemd logged `Failed with result
'timeout'`.

MEASURED, from the runtime's own journal:

```
02:00:05  backup.scheduled.start
02:06:39  backup.scheduled.success   (182 229 559 bytes)
           ... the restore drill calls execFileSync('tar', ['-xzf', …]) — the loop is BLOCKED …
02:28:53  systemd: Stopping memphis.service  (SIGTERM)
02:29:38  systemd: State 'stop-sigterm' timed out. Killing. → SIGKILL
```

The cause was neither systemd nor the drill's logic. The drill's `tar` was a
**synchronous** child process; a synchronous child process holds the runtime's
event loop, and the event loop is what dispatches the signal handler. The
drill's own `tar` was a child of the unit, so the cgroup's SIGTERM killed it
and the drill reported the tar's death as a failed backup —
`lastError: "Command failed: tar -xzf …"`.

**ONE OWNER FOR THE TAR RULE.** `scripts/backup-tar.mjs` now owns how tar is
invoked, how its failures are read, and how its stderr reaches the operator —
and **every** call through it is asynchronous. The two runners had already
drifted: the CLI classified tar's failures one way, and the systemd runner
re-implemented the "file changed as we read it" rule inline and dropped the
reason from the message. The capability probes moved with it (tar's
`--version` probe: 6 ms; the substitution probe: 14 ms — once per process),
and the archive digest now **streams** instead of pulling 182 MB into the heap.

|                                  | before             | after                                      |
| -------------------------------- | ------------------ | ------------------------------------------ |
| the drill's longest silence      | **11 302 ms**      | **1 842 ms** (the chain verifier, not tar) |
| heartbeat ticks during the drill | 35 of 336 (10.4 %) | **520 of 693 (75 %)**                      |
| a SIGTERM aimed at the drill     | **never answered** | answered in **1 ms**, clean exit 0         |

**THE GATE, and it can fail.** `tests/integration/backup-event-loop.test.ts`
puts a `tar` shim first on `PATH` that sleeps a second and writes a marker
before and after the sleep, so the test knows exactly the window in which tar
ran; a 20 ms heartbeat runs for the whole call. Against the pre-fix code both
cases fail with **`expected 0 to be greater than 0`** — zero heartbeat ticks
inside the tar window — and pass after. The assertion is about the loop, not
about a duration, so there is no threshold to tune.

`tests/unit/backup-tar-contract.test.ts` holds the artefact of cases: the
bridge re-exports every runtime export of the shared module, the CLI and the
runner produce the **same archive** from the same tree, a tar failure still
names the reason, and no file in the archive path waits on a child process
synchronously.

### The live test passed — and it left 489 MB behind

The repair was verified on the **running service**, not only in a test harness:
the scheduled backup was triggered through the scheduler's own API, and a
SIGTERM was aimed at the drill while it was extracting.

```
10:41:52  backup.scheduled.start
10:42:35  backup.scheduled.success  (182 605 156 bytes)
10:42:42  the drill's tar -xzf starts
10:42:42  SIGTERM — the same second as the extraction
10:42:46  shutdown.exit exitCode=0 drained=true
```

The stop was answered in the second it was sent, and the unit drained cleanly.

**AND THE TEST FOUND SOMETHING ELSE.** The drill removes its scratch
directory in a `finally`, and a `finally` does not run when the process is
killed: the live test left `memphis-verified-drill-Jsb39N` in the backups root
— **489 MB and 13 002 files**, measured on this host — and nothing in the
runtime ever collected it.

**THE SCRATCH OF A KILLED DRILL IS NOW BURIED.** The scratch's name carries
the pid of the process that owns it, and the next drill buries the corpses it
can **prove** are corpses: the kernel says the owner is gone (ESRCH), or — for
the scratch of a drill that ran before the name carried the owner — the
directory's **ctime** is older than the drill's longest measured runtime. tar
RESTORES the mtime, so the mtime points at the archive's time and says
nothing about the drill; the ctime is the last time an entry was created
inside the scratch — the extraction — and tar cannot forge it. A scratch
whose owner is alive is never touched.

**THE GATE, and it can fail in both directions.** Against the pre-fix code
the burial case fails with `expected true to be false` — the corpse survived
the drill that should have buried it — and the "the owner is alive" case
fails when the liveness proof is mutated away.

### The chain verifier was the other half of the pause

The drill does not only extract — it verifies, and the verification was the
other half of the pause. The verifier read every block of a chain and hashed
it in **one uninterrupted burst**, so the silence grew with the length of the
chain. MEASURED on this host, 2026-11-25, on the live corpus (the `patterns`
chain, 5 544 blocks):

|                                   | before           | after               |
| --------------------------------- | ---------------- | ------------------- |
| the verifier's longest silence    | **963–1 029 ms** | **39–55 ms**        |
| heartbeat ticks during the verify | 5 of ~100 (5 %)  | **79 of 98 (81 %)** |
| the verification's own duration   | 2 047 ms         | 1 947 ms            |

and in the REAL drill, on the real archive
(`scheduled-2026-11-25-11-42.tar.gz` — 15 chains, 12 477 blocks verified):

|                              | before     | after      |
| ---------------------------- | ---------- | ---------- |
| the drill's longest silence  | **921 ms** | **115 ms** |
| heartbeat questions answered | 549 of 779 | 666 of 758 |
| the drill's own duration     | 15 588 ms  | 15 178 ms  |

The blocks are now read and validated in batches of 64, and the event loop is
handed back between them, which bounds the pause by **one batch** instead of
by the length of the chain. The verification did not get slower — it took the
same time, with a loop that stayed awake.

**THE GATE, and it can fail.** `tests/integration/chain-verify-event-loop.test.ts`
asks the loop a question every 20 ms while a 5 000-block chain is verified,
and counts the questions **answered** against the questions **asked** — the
count scales with the machine, so the gate carries no absolute threshold to
tune. Against the pre-fix code it fails with `expected 0.104 to be greater
than 0.333` — the loop answered 10 % of them; after the repair it answers
95 %.

### The drill verifies the rotation's archived history

The rotation moves the oldest blocks of a chain into a gzipped archive under
`chains/.archives/`. Those blocks **are** the chain's history — the rotation
only moved them aside — and they travel inside every backup. The drill
skipped the container and said so in its result (`foreignDirectories:
['.archives']`), so a backup could carry a corrupt archived history and still
drill clean. That was the one residual the backup round left open.

**ONE OWNER FOR THE RULE.** The restore already asked "is this archive
intact?" — inside `restoreChainFromArchive`, where the answer was buried and
unreachable. The drill asks the same question, so the answer is computed
once, in `chain-archive-verify.ts`, and both callers use it. The reader moved
to the format owner (`chain-archive-format.ts`) for the same reason: one
reader, not two.

The checks: every block's **hash**, every block's **identity** (the chain the
archive is named after — the hash cannot see a wrong identity, because the
identity sits inside the hash), the **index range** the name promises, and
the **prev_hash links** between the blocks. The verification runs in batches
of 64 with the event loop handed back between them — 15 271 blocks in one
burst is a ~450 ms pause.

MEASURED on this host, 2026-11-25, on the live corpus — the two archives
under `chains/.archives/`:

| archive                                                  | blocks | hash     | identity | links    |
| -------------------------------------------------------- | ------ | -------- | -------- | -------- |
| `insights_000001-000297_…jsonl.gz` (current JSON Lines)  | 297    | 297 ✓    | 297 ✓    | 297 ✓    |
| `system_000001-015271_…jsonl.gz` (legacy pretty-printed) | 15 271 | 15 271 ✓ | 15 271 ✓ | 15 271 ✓ |

Every block in both is intact — including the legacy one, a stream of
404 379 pretty-printed lines that the format owner's scanner reads with the
same code as the current JSON Lines.

**THE GATE, and it can fail.** `tests/integration/backup-content-drill.test.ts`
builds the container with the **real writer** (`rotateChain`), so the gate
reads an archive the runtime really produces. Three cases: the archives are
verified and counted, a corrupt archive **fails** the drill, and the
container is no longer in the list of what the drill did not look at.
Against the pre-fix code all three fail.

The drill on the real archive now verifies **15 chains (12 477 blocks) and 2
archives (15 568 blocks)** — 28 045 blocks — with a longest silence of
**115 ms**. And the scheduled backup's own log line now says what it
checked (`chainsChecked`, `blocksChecked`, `archivesChecked`,
`archiveBlocksChecked`) — a drill that says nothing about what it checked
cannot be told apart from a drill that checked nothing.

### The cockpit tells the operator to run `/recovery` — and now it has one

The cockpit's own error notice said: **Action: run `/recovery` to see the
pending work, acknowledge it, and continue.**

MEASURED on this host: the TUI has **54** slash commands and `/recovery` was
not one of them. Two more notices in the same cockpit pointed at
`memphis recovery list` — a CLI command that demands a **local interactive
TTY** and the operator's passphrase. So the cockpit offered three ways out
and none of them worked from the cockpit: one command that did not exist,
and two that needed a different machine.

The acknowledgement had no owner the cockpit could call: it is
`acknowledgeRecoveryTurn` in `src/infra/runtime/turn-recovery.ts`, and the
Rust arm has none at all — the Rust arm owns the table, the guard and the
listing, and the TypeScript arm owns the write.

|                              | before                                        | after                                  |
| ---------------------------- | --------------------------------------------- | -------------------------------------- |
| `/recovery`                  | named in the cockpit's own notice, and absent | a command that lists the pending turns |
| `/recovery acknowledge <id>` | not reachable from the cockpit                | reaches the SAME owner the CLI reaches |
| the authority                | the passphrase, typed into a CLI's TTY        | the cockpit's OWN tier-3 session       |

The owner now takes an **authority** and validates both kinds itself: the
CLI's passphrase, and the cockpit's tier-3 session — which `/tier 3
<passphrase>` already mints, and which expires on its own. One function, one
gate, two callers; the cockpit does not become a second, weaker door.

All five recovery notices now name `/recovery` (with the CLI named as the
alternative for a terminal), and the cockpit's help lists both commands.

**THE GATES.** The Rust arm pins that `/recovery`, `/recovery list` and
`/recovery acknowledge <id>` resolve to the host capabilities, and that the
help lists them. The TypeScript arm pins that the host answers
`recovery.list` over the stdio JSON protocol and refuses an unauthorised
acknowledgement with the authority that is missing. The owner pins that a
tier-3 session is accepted while it is alive and refused when it is not.

**THE RESIDUAL, stated rather than hidden.** The write is still in the
TypeScript arm while the Rust arm owns the schema and the guard — two arms,
one write. Moving it into the Rust core means adding `memphis-operator` to
the bridge's dependency set: a decision, not a repair. And the fifteen
recovery turns still need the operator — this gives him a place to do it
from.

### The runtime comes back — because a clean drain is not a failure

The runtime drains cleanly on SIGTERM and exits **0**, and the unit set
`Restart=on-failure`. A clean exit is not a failure, so the supervisor did
nothing: an unsolicited SIGTERM left the unit `inactive` with **pid 0** and
nothing in the log saying why. The runtime's own last words read like a
success — `shutdown.exit`, `exitCode: 0`, `drained: true`.

MEASURED on this host, with a scratch unit so the live service was never
the experiment:

| what was done to the unit             | `Restart=on-failure`  | `Restart=always`    |
| ------------------------------------- | --------------------- | ------------------- |
| `systemctl stop` (the operator asked) | stays `inactive`      | stays `inactive`    |
| an unsolicited `kill -TERM`, exit 0   | **`inactive`, pid 0** | comes back, new pid |

The entry was filed as "an exit 0 leaves the runtime down" — right about the
mechanism, wrong about the consequence: an operator-initiated stop is
honoured either way, because systemd does not restart a unit the operator
stopped. What `on-failure` loses is every UNSOLICITED exit.

Both shipped units (`scripts/systemd/memphis.service` and
`ops/memphis.service` — two units for the same runtime) now say
`Restart=always`. `RestartPreventExitStatus=101 102 103` still stops the
supervisor from looping on the same crash, and `StartLimitBurst=5` still
caps a boot loop.

`scripts/check-systemd-units.mts` now flags a long-running service whose
`Restart=` is not `always`. The gate can fail: flipping the unit back to
`on-failure` makes it exit 1 with a structured message.

MEASURED on the live service after the repair:

```
kill -TERM <MainPID> → shutdown.start → shutdown.exit exitCode=0 drained=true
→ 12 s later: active=active, new MainPID, NRestarts=1
systemctl --user stop → 8 s later: active=inactive, pid=0
```

### The restore drill tells the truth, and the retention is a bound

The scheduled backup ran a restore-drill on three consecutive nights and
reported it FAILED every time — on archives that were complete. The drill
was verifying a thing that is not a chain: the archive holds
`chains/.archives`, the rotation's container, and the drill walked every
directory under `chains/` and asked the verifier about each one.

**The owner already said so.** `classify_chain_directory` answers `foreign`
for `.archives`, and the artefact of cases carries that answer. The drill
never asked. REPRODUCED on this host: `drillBackup` of the newest archive
ended in `invalid chain name`, while `tar -xzf` of the same archive exits 0
and yields 486 MB.

**The drill's answer was a property of the machine.** It extracted into
`os.tmpdir()` — a tmpfs here, 8.09 GB of RAM — and probed "is this the JSON
fallback format?" by gunzipping the whole 182 MB archive into a 486 MB
buffer and a 486 MB string, to learn the answer was "no". MEASURED: the
drill held the Node event loop for **19 300 ms** — a 50 ms timer fired
**2** times where it should have fired 392 — and inside the runtime it took
**22 m 16 s** against 19.6 s standalone.

**And that is what turned a stop into a kill.** MEASURED in the journal:
systemd's SIGTERM arrived while the drill held the loop; the handler never
ran, not one `shutdown.*` line was written, `TimeoutStopSec=45` expired and
systemd sent SIGKILL — `Failed with result 'timeout'`. The drill's own
`tar` was a child of the unit, so the cgroup's SIGTERM killed it, and the
drill reported that as a failed backup.

|                       | before                                        | after                                              |
| --------------------- | --------------------------------------------- | -------------------------------------------------- |
| a non-chain directory | the whole drill aborted: `invalid chain name` | skipped, and NAMED in the result                   |
| the reason            | `Command failed: tar -xzf …` — nothing else   | tar's own stderr, in the message                   |
| the scratch           | `os.tmpdir()` — a tmpfs, so RAM               | next to the archive, on its own filesystem         |
| the format probe      | gunzip the WHOLE archive to ask one question  | read the archive's HEAD                            |
| the retention         | OFF once a drill failed — a latch             | a BOUND: the window plus ONE candidate, `keep + 1` |

The retention is the part the ledger filed, and it was right about it. One
failed drill used to switch the cleaner off for good; the drill had been
failing for three days, so the scheduled archives would have grown by one
182 MB archive a day, for ever, with nothing in the log saying so. The
intent is kept as a NUMBER: a failed drill buys exactly one extra recovery
candidate — the archive just beyond the window — and the cleaner runs either
way.

MEASURED after, on this host: a fresh archive of the repaired corpus drills
clean — **15 chains, 12 380 blocks, `foreignDirectories: [".archives"]`**,
14.1 s. The newest archive still fails, and now for the TRUE reason: the
`system.backup-1782897312539` copy inside it carries the wrong identity,
because that archive was written before E-15's repair.

### The case index's key carries the SOURCE — the chain directory the blocks were read from

The index's key was the block index ALONE, so two chains could not both live
in it, and the `chain` column it carried said `cases` for every row and so
told nobody anything.

The source cannot come from the blocks. MEASURED 2026-11-25 on this host:
the three archives do not agree — `cases.backup-…` and `journal.backup-…`
carry the chain's name, and `system.backup-1782897312539` carries **its own
directory name**. A key built from the blocks could not tell a copy from a
fork.

So the source is the chain **DIRECTORY**, and it is threaded from the caller
— the adapter, which knows the directory it read — down to the owner:

|                    | before                                           | after                                        |
| ------------------ | ------------------------------------------------ | -------------------------------------------- |
| the key            | `block_index INTEGER PRIMARY KEY`                | `PRIMARY KEY (source, block_index)`          |
| the schema version | `PRAGMA user_version = 0` — no versioning at all | `PRAGMA user_version = 1`                    |
| `rebuild()`        | `DELETE FROM case_entries` — a **global** wipe   | `DELETE … WHERE source = ?` — per source     |
| the status         | the total count                                  | the count for ONE source, plus `sourceAware` |

**The compatibility window is a handshake, not a parameter.** The obvious
repair is to add the source as a parameter to the three case exports — and
MEASURED on the bridge: napi-rs **ignores an extra argument**, so a newer
caller against an older binary would lose the source silently and go on
believing it had threaded it. So the source is optional on every export, and
the status payload says whether the binary understands the source at all
(`sourceAware`). A caller that does not find the flag knows, and keeps using
the legacy calls — whose bucket still works exactly as it did.

The migration drops the rows it cannot attribute. The legacy schema recorded
no source, and the blocks cannot be asked for one, so the legacy rows belong
to nobody: the index is a rebuildable cache and the chain files are the
truth, so the migration drops them and the caller's count check rebuilds
them, attributed this time.

Measured on this host: the legacy index was `user_version = 0` with **2 190**
rows and no `source` column; after the upgrade it holds **2 190** rows under
`source = 'cases'` and the legacy bucket holds **0**.

### A rollback copy can carry a different chain, and `chain verify` called it clean

The chain's identity is inside the hash: `canonicalHash` covers the block
with sorted keys, and the block carries its `chain`. So a block that
carries the wrong chain name hashes consistently **over the wrong value** —
every hash check passes, the prev_hash chain holds, and nothing sees it.

The host carried exactly that. The rollback copy
`chains/system.backup-1782897312539` — blocks 1…261 of the `system` chain's
prefix — carried **its own directory name** in all 261 blocks. The other
two archives are true copies (276/276 and 210/210 hashes shared with the
rotation archive); this one shared **0 of 261**, so its last block no
longer seamed with the blocks that follow it. A copy that verifies clean
and cannot be rolled back.

The rule already had an owner — `src/memory/chain-catalog.ts` says it out
loud, and the Rust core behind it owns it — and nothing enforced it.

`chain verify` now asks the question. The identity it compares against is
the directory's **logical** name (an archive's `.backup-<stamp>` suffix is
a copy marker, not part of the chain's name), put through the alias table.
The failure is structured, and the known-forks parser classifies it as
`identity_mismatch` rather than shrugging.

The falsifier, measured on this host before the repair:
`chain verify --chain system.backup-1782897312539` exited **4** —

```
chain 'system.backup-1782897312539' integrity check failed at block 1 (000001.json): chain field 'system.backup-1782897312539' ≠ expected 'system'.
```

— and the whole-corpus verify exited 4 as well.

`memphis chain repair-archive-identity --chain <archive>` puts the identity
back and recomputes the hash chain over it. It refuses anything that is not
an archive directory, and it copies the archive aside under the data dir's
`backups/` before the first byte is written. Measured after the repair:
**261/261** hashes shared with the rotation archive, the seam 261→262 holds
again, the copy is identical to the rotation's blocks in every field (key
order aside — the canonical hash sorts keys), and `chain verify` answers
`ok: true` over 14 chains.

The fixture in `tests/unit/chain-integrity.test.ts` carried the same fork —
`chain: 'journal'` inside `cases.backup-…` — and the gate found it there
first.

### The eight cases have eight shapes, and the type now says which is which

`CaseEntry` is eight cases with eight different field sets. A genitive
carries `owner` and `possessed`; a nominative carries `entity`, `action`
and `timestamp`; neither carries the other's fields. Measured on this
host, over the four case types the corpus holds:

| case           | the keys the wire carries                    |
| -------------- | -------------------------------------------- |
| `accusative`   | `case_type`, `subject`, `verb`, `object`     |
| `genitive`     | `case_type`, `owner`, `possessed`            |
| `instrumental` | `case_type`, `actor`, `instrument`, `target` |
| `nominative`   | `case_type`, `entity`, `action`, `timestamp` |

The TypeScript side knew this — it had written the strict union down by
hand, one arm per case — and **nothing compared it with the owner**. The
owner's flat shape was gated; the strict union was not, and a flat shape
cannot say "not on this variant".

The falsifier, measured: the owner grew a field on `CaseEntry::Dative`,
the owner's table and the generated mirror grew it with it — and the
contract gate was green (12/12), `tsc` was clean and the suite was green
(41/41), while the hand-written union still had **zero** occurrences of
the new field. Every gate green and the domain model wrong.

The union is the owner's now: the Rust table gained a per-variant split,
the gate checks it against the enum variant by variant and field by
field, and the projection renders it as a **discriminated union** — the
tag as a literal, because the fields that follow depend on it. The
hand-written copy is gone, so there is nothing left to drift.

With the union discriminated, the compiler said what the code had been
getting wrong: `memphis explain` read `entity`, `timestamp`, `actor` and
`target` off a value whose type says those belong to other cases, and
printed an **empty entity and a `?`** for every row of every case but
the nominative. It now prints the case's own fields — `owner` for a
genitive, `giver` for a dative, `invoker` for a vocative.

The new check also found a real bug in the gate's own parser: the
variant's field attributes were stripped before the field parser could
see them, so `skip_serializing_if` was invisible — and that attribute is
the only thing that decides whether `Ablative::destination` is absent or
present.

The path to the command was closed too. `memphis explain --case-type
<typ>` was unreachable: `CliArgs` had no `caseType` and no `entity` field,
so the parser dropped both flags and the command fell through to the
journal chain — while the usage line had promised both flags all along.
Measured on this host, before: `memphis explain --case-type genitive`
printed twenty journal blocks. Measured after:

```text
$ memphis explain --case-type genitive
  [#2180] genitive: soul
    possessed: self.learnings

$ memphis explain --case-type nominative
  [2026-09-29T17:54:00Z] nominative: collective/000025
    action: instance-council-response
```

Each case prints its own fields — `owner` for a genitive, `giver` for a
dative, `invoker` for a vocative — and the block index identifies the
entry when the case carries no timestamp, which only the nominative does.

### The case index is checked against the chain it caches

The case index is a cache; the chain files are the truth. On this host the
cache had lost a third of its entries, and nobody asked.

Measured on the operator's host: the `cases` chain holds **2 190** case
blocks; `~/.memphis/case-index.sqlite` held **1 372** rows — the missing
**818** included the host's only nominative entry and both instrumental
ones. The two query paths of the same adapter disagreed: the Rust path
(the live one) answered 1 372, the TypeScript path answered 2 190.

Two findings:

- **Nothing noticed, because the wrong signal was available.** The index's
  highest block index was the chain's last, so every check that looked at
  the tail said "fine" — a gap at the _head_ is invisible to it.
- **The repair existed and was dead code.** `reconcileIfNeeded()` — whose
  own doc says it ensures the index matches the filesystem — had no caller
  in the tree, and neither did `rebuildIndex()` beside it.

The index is now checked before it is read: the owner answers how many
entries it holds (`case_index_status`, a new optional bridge export — 43
exports now, not 42), the runtime compares that count with the chain's
count of case blocks, and the index is rebuilt when they differ. The count
is the chain's count of _case_ blocks, so the check cannot loop, and it
cannot miss a gap at the head.

This host is repaired: one query through the adapter took the index from
1 372 rows to **2 190**, and the two paths now agree to the entry.

The cost, stated plainly: the check scans the chain (233 ms for 2 190
blocks), so the Rust path now answers in 323 ms against the TypeScript
fallback's 283 ms. The Rust path's speed advantage on this host is gone,
because the check costs what the fallback costs — the old speed was bought
with a wrong answer. The check lands only on the MCP tool and the CLI.

The index's primary key is still `block_index` alone, and this host has a
second case chain whose 276 blocks carry the same indices as the live
chain. Nothing collides today — the rebuild covers one chain, and no code
path indexes an archive — and the collision would rewrite a row with its
own twin: all 276 overlapping indices carry the same hash, because a
chain is append-only and a copy of it shares its prefix.

Measured again on 2026-11-24, two numbers in this entry were wrong and are
corrected here. The `cases` chain is **1.15 MiB**, not 8.8 MB — that was
`du`'s allocated size, and the rotation reads `stat.size` — so it sits at
11.5% of the 10 MiB threshold and a rotation is **3.1 years** away, not
close. And the obvious fix, a composite key `(chain, block_index)`, would
not have separated the two anyway: the archived blocks carry
`chain: "cases"` too, because an archive's suffix is a copy marker, not
part of the chain's identity. The key has to carry the source, not the
logical chain name. That, plus the global `DELETE FROM case_entries` that
a per-chain rebuild has to stop doing, is a schema migration — not a
quiet edit.

### The embed-profile family has one owner — and the last hand-written type is gone

The last family of bridge payloads, and the last surface that owned a
payload type by hand.

Measured on the built module: the manifest answers six keys and the facts
fourteen, and the manifest's own `modes` carries **three** — `local`,
`alias` and `providers`.

- **The type did not describe the wire.** The hand-written
  `EmbedProfileManifest` declared `modes` with two keys; the wire has
  carried three since the manifest was written. The missing one is
  `alias` — the word that means "the OpenAI-compatible provider"
  (`RUST_EMBED_MODE=provider`). The shape comes from the owner now, and
  the closed vocabularies come with it.
- **The gate learned a third kind of source.** The embed profile's words
  live in constants (`SOURCE_ENV`, the four `VERDICT_*`,
  `PROVIDER_MODE_NAMES`), so the gate reads a constant as the source of a
  closed vocabulary — one word (`&str`) or a list of them (`&[&str]`). A
  name that resolves to two things is refused, not guessed.
- **A list of words is as closed as one word.** The manifest's three
  lists are rendered as unions —
  `('env' | 'index' | 'local-deterministic')[]` — with the brackets,
  because `'a' | 'b'[]` is a union of a word and an array.
- **The `Option` fields are present and null**, measured: an environment
  without an index answers `indexDimension: null`, and a process without a
  mismatch answers `dimensionRemedy: null`.

The ratchet counts the surfaces that still own a payload type: **one down
to zero**. No TypeScript surface declares a bridge payload type by hand any
more — every shape the bridge carries is the owner's, projected into one
mirror and checked by two runners.

### The manifest family has one owner too

The fourth family of bridge payloads, and the one the runtime reads first:
`bridge_manifest` is what the bridge serves about itself, and what the
runtime asks before it decides the bridge is good enough to start.

Measured on the built module: six keys, in this order — `exportBindings`,
`exports`, `name`, `optionalExports`, `requiredExports`, `schemaVersion`.

Three findings:

- **The shape was written down twice** — once in the runtime's
  `RustBridgeManifest` and once in the export projection's reader — and
  both copies were wrong the same way: they marked `exportBindings` and
  `optionalExports` optional, while the wire always sends both. Both
  copies now come from the owner.
- **`optionalExports` carried the wrong answer and nobody read it.** The
  wire carried a hand-written list of two names (`mv2_export`,
  `mv2_inspect`) — a leftover from June 2026, from before the export
  table existed — while the table already knew ten optional exports. It
  is derived from the table now, so the answer cannot drift from the rule
  it reports, and a gate holds it there.
- **The answer had no owner**: it was a `json!` literal, like the chain
  and soul families. It is a struct now, and the binding it carries is a
  typed struct too.

One measured wire change, and only one: `optionalExports` now carries the
table's ten optional exports instead of the hand-written two. The key set,
the types, the key order and every other value are identical.

`exportBindings` is optional in the contract for a measured reason: a
binary older than the vocabulary table (before 2026-11-23) does not send
it, and the export projection already failed loudly when it was missing.

The ratchet counts the surfaces that still own a payload type — two down
to one, and the one that remains is the embed-profile family.

### The embed family has one owner too

The embed family's payloads were measured on the built module — against an
isolated index, so the operator's own index was never touched — and three
things showed up that the source does not say out loud:

- **`embed_discard_replacement` carries TWO shapes.** Without an initialized
  pipeline it answers three keys; with one it answers seven. The TypeScript
  side declared `{ discarded: boolean }` and cast the other six away without
  knowing they were there.
- **The wire's `normalized` is a WORD, not a boolean** — `"true"` or
  `"provider-dependent"`, never `"false"`, never missing. The side declared
  `boolean | string` and wrote a helper to guess which it had got, including
  a branch for a `"false"` that cannot arrive and a fallback for a missing
  value that cannot arrive either. Both are dead code, and both are cut.
- **A closed vocabulary needs an owner too.** The owner declares the words
  _and_ the function that writes them; the gate parses that function out of
  the crate's source and compares, so the owner can neither invent a word
  the crate never writes nor forget one it does.

The embed family is migrated onto the same owner as the vault family: nine
payloads, nine shapes, the closed vocabularies rendered as unions
(`normalized: 'true' | 'provider-dependent'`) instead of a bare `string`.
The ratchet counts the surfaces that still own a payload type — six down to
four — and the counter may only go down.

Dead code went with it: the chain adapter's `embedStore` and `embedSearch`
had no callers anywhere in the tree, and with them three hand-written copies
of the embed payloads, one of which silently dropped the `tags` field of
every hit.

The wire itself did not move in MEANING: the probe before and after the
change answers the same keys with the same values. Its key ORDER did move —
a `json!` literal is a `serde_json::Value`, whose map is sorted, while a
struct serializes in declaration order. Nothing reads a JSON object by
position, so no consumer can observe the difference; the correction is
recorded in the ledger.

### The chain, soul and case families have one owner too

The third family of bridge payloads, and the one that had NO shape at all:
the `chain_*`, `soul_*` and `case_*` answers were built from `json!`
literals — a payload with no owner, which is how the TypeScript side
ended up hand-writing its shape.

Measured on the built module (the case family's SQLite index pointed at a
scratch directory, so the operator's own index was never touched):

- **`case_query` answers with SIX keys per row** — `block_index`,
  `block_hash`, `chain`, `case_type`, `full_json` and `entry`. The
  hand-written `CaseIndexRow` declared TWENTY-FOUR fields, none of which
  the wire sends, and was missing `entry`, the one key that carries the
  case itself. The adapter's two query paths therefore answered with two
  different shapes.
- **`memphis explain --case-type` read fields that never arrive.** It
  printed `entry.entity` and `entry_timestamp` off the row; on the Rust
  path those keys do not exist, so it printed an empty entity and a `?`
  for every row. It reads the case under `entry` now.
- **`case_rebuild` answers with THREE keys** — `indexed`, `skipped` and
  `errors`. The TypeScript side knew two of them.

The owner grew a rule it did not have: the ENUM shape. A tagged enum has
no struct and no field list — the wire carries the tag plus the fields of
that one variant — so the owner declares the tag and the union of the
variants' fields, and the gate checks the tag's name, the union's order
and the presence of each field. The gate also reads a vocabulary from an
enum now (its variant names, renamed by the enum's own rule) and refuses
a read-side alias in one: an alias is a word the crate accepts on read,
never a word the wire writes.

The ratchet counts the surfaces that still own a payload type — four down
to two, and the two that remain are the manifest and embed-profile
families.

Dead code went with it: the case adapter's `extractFields` built the
eighteen flat fields the wire never sends, and the row it fed them into
was the hand-written type. Both are gone.

### The bridge's payload shapes have one owner

The shape of what the bridge carries was guessed, in seven TypeScript files.
The guess was not carelessness: the Rust owner speaks two conventions — a
`#[napi(object)]` struct with an explicit `#[napi(js_name = "...")]` is
exported in snake_case, one without it in camelCase. Measured 2026-11-24 on
the built module: `vault_load_state` returns `error_code`,
`vault_decode_entry` returns `errorCode`, `vault_parse_entries` returns
`entriesJson`. One hand-written interface covered two payloads, so it hedged
over both spellings.

The shapes now have one owner (`crates/memphis-napi/src/bridge_payloads.rs`),
the projection copies them into an artefact and a TypeScript mirror, and both
arms check themselves against it. The vault family is migrated; the six
surfaces that still own a payload type are counted in the gate, and the
counter may only go down.

The compatibility with older binaries stays and is now declared rather than
guessed: the naming stabilization of 2026-03-21 changed `master_key` and
`created_at` from `masterKey` and `createdAt`.

## v1.14.2 - 2026-11-24

One ledger entry closed: the package that ships. The published v1.14.1 tarball
installed cleanly and then could not start — and every gate said it was fine.

### The tarball that ships is now the thing the gate looks at

Measured on the operator's host, 2026-11-24, against the **published** v1.14.1
tarball (`memphis-chains-memphis-1.14.1.tgz`, 4 599 032 B, checksum verified
against the workflow's own `SHA256SUMS`), installed into a clean prefix with
npm 12.0.2:

- the install **succeeded** (exit 0);
- every command died with `Could not locate the bindings file` and thirteen
  candidate paths;
- `node_modules/better-sqlite3/build/` did not exist — the native binding was
  never built.

npm 12 blocks dependency install scripts by default and reads `allowScripts`
from the **project root**, so a published package cannot approve its own
dependencies: the installed `package.json` carried
`{"better-sqlite3": true, "esbuild": true, "onnxruntime-node": true}` and the
script was blocked anyway. `better-sqlite3` ships no prebuilt binding — its
install script is the thing that fetches one.

The gates missed it because `ops:validate-package-artifact` installed with
`--ignore-scripts` — which guarantees that no binding is built — and probed
only `memphis --help` and `memphis completion bash`, neither of which opens
the journal database.

What changed:

- **The gate installs under a declared policy**, proves the native binding
  exists, and probes `memphis vault list --json` — a command that opens the
  database.
- **The CLI names the cause and the remedy.** A missing binding now prints
  what npm 12 did and the one line that fixes it, instead of thirteen paths.
- **The README documents the npm 12 rule** for operators, including why
  approving `onnxruntime-node` breaks the install (its script downloads a CUDA
  build that answers 404; the CPU runtime ships inside the package).

Falsifier, measured on this host: with the approval revoked in the install
prefix, the gate fails with `the installed package has no better-sqlite3 native
binding`. With it, the binding is there and `memphis vault list --json` answers
`{"ok": true, "entries": []}`.

## v1.14.1 - 2026-11-24

One ledger entry closed: the embed profile. The dimension and the index
path had defaults from two different eras, and four owners that disagreed.

### The embed profile has one owner, and it answers with its source

"Which embedding profile is in force?" had four owners on this host and four
answers. The dimension default was a hard-coded `32` in four places plus the
config schema — and `32` was never an embedding dimension: it is
`DEFAULT_EMBEDDING_DIM`, the width of the LOCAL DETERMINISTIC embedder,
the placeholder used when no provider is configured, applied unconditionally.
The index-path default was written twice with two roots (HOME-based in
TypeScript, data-dir-based in Rust), so the two sides read different files
whenever `MEMPHIS_DATA_DIR` is not `~/.memphis`.

Measured on the operator's host, 2026-11-23:

| process                                 | index it reads                        | dim                              | result                                                 |
| --------------------------------------- | ------------------------------------- | -------------------------------- | ------------------------------------------------------ |
| the service (systemd `EnvironmentFile`) | `embed/bge-m3-20261106/index-v1.json` | 1024                             | `mode: semantic`                                       |
| a shell, the CLI, any spawned script    | `embed/index-v1.json`                 | 768 on disk vs **32** configured | `index_dimension_mismatch: disk_dim=768 config_dim=32` |

The mismatch was not the cause. The cause was that the shell has no
provider configured at all.

The rule now lives in ONE module, `crates/memphis-embed/src/profile.rs`:
the index path, the dimension, the model, the source of each, and the
verdict. The dimension is resolved `env` → the dimension recorded **in the
index on disk** → the local deterministic width (reached only when there is
no index to contradict it). The model is never guessed from a name. The
TypeScript side asks through the bridge and keeps no copy of the rule; the
vocabulary reaches it as a projection.

Measured again, 2026-11-24, the owner asked for the two processes this host
has:

| process      | dimension                | verdict       |
| ------------ | ------------------------ | ------------- |
| the service  | **1024** (from `env`)    | `ok`          |
| a bare shell | **768** (from the index) | `no-provider` |

The false mismatch is gone, and the verdict names the cause that is there.

A claim the code no longer supported: the comment in
`src/infra/http/health.ts` said the provider's vector was "truncated to the
configured dim without warning". That was true on 2026-10-25 and stopped
being true on 2026-11-06, when the provider path became strict (PR #749).
The comment survived 18 days and was quoted in the error ledger; it is now
the measured behaviour — with a provider the wrong width is a **loud**
error, with the local embedder it is the **silent** one
(`cosine_similarity` returns 0.0 for vectors of unequal length).

Shape: one owner, one artefact of cases (14, every one naming a committed
fixture index), two runners (Rust 7 tests, TypeScript 9 tests), and a gate
that fails when the mirror drifts (`ops:sync-embed-profile-contract
-- --check`, in CI).

## v1.14.0 - 2026-11-23

316 commits since the `v1.13.5` tag — the count MEASURED on the release
branch at `2e93c84fc1f`, two commits before the release commit that
carries it. The published tag holds **251** commits in `main`'s graph:
the repository's `--squash` policy collapsed the branch's **324** authored
commits into one. The branch is kept at `keep/release-commits`. A new
chain, one owner for the tool contract, one owner for the chain-name rule,
and a measured error ledger that says what is still open — including what
is not.

The shape of the release is the shape of the house's rule: **one owner per
rule, one artefact per cross-boundary rule, two runners, and a gate that can
fail.** Every cross-arm rule that was decided in two places now has one owner
and a gate; every claim in the notes below is a number measured on the
operator's host.

### The tarball ships every module the CLI loads

The first attempt to publish v1.14.0 failed. The `release` workflow's first
step packs the npm tarball, installs it into a temporary prefix and runs the
real binary — and the binary died on startup:

```
[ERROR] Failed to load Memphis CLI: Cannot find module
  '.../node_modules/@memphis-chains/memphis/scripts/backup-manifest.mjs'
  imported from '.../node_modules/@memphis-chains/memphis/dist/infra/cli/commands/backup-manifest.js'
```

`src/infra/cli/commands/backup-manifest.ts` imports
`../../../../scripts/backup-manifest.mjs` — a file OUTSIDE `src/` — and
`package.json`'s `files` list did not mention it. The import is a
module-load-time import, so the omission broke **every** command, not one;
`memphis completion bash` was simply the first probe the validator ran.
Introduced by `f4b9bc2875`; `git log -S"scripts/backup-manifest.mjs" --
package.json` was empty, so the path had never been published.

The list in `files` was a denylist of omissions, and a denylist nobody checks
is a wish. The rule is now inverted: `scripts/check-package-runtime-closure.mts`
discovers every file the shipped code imports from outside its own tree, and
each one must be listed. Measured on this host: **2** such edges
(`scripts/backup-db-snapshot.mjs`, `scripts/backup-manifest.mjs`), both
covered. The artefact is `tests/fixtures/package-runtime-closure.json`; the
runners are the script and `tests/ops/package-runtime-closure.test.ts`.

The gap that let this reach CI was the gate list itself: the local preflight
never checked the tarball, so it reported `ok: true` for a broken artefact.
Both packaging gates now live in `ops:release-preflight` — the fast closure
check (seconds) and `ops:validate-package-artifact` (minutes) — so the suite
the operator runs before a release is the suite CI runs.

### The gate that was green where it was measured, and red where it was not

The public chat's `/ready` answers 200 only when the provider is configured
**and** the basal layer is healthy — and the basal layer is an HTTP service on
127.0.0.1:8000. The relay's test asked the **real** service, so its verdict
depended on whether a basal service happened to be running.

Measured 2026-11-23: this host answers `/health` with `{"ok":true,"ready":true}`,
so the test passed locally; a CI runner has nothing on that port, so the test
failed there with `expected 503 to be 200` — the required
`cross-arch (ubuntu-24.04-arm)` check was red, and the failure was already
present on `34cb179074`, before this release's fixes.

A test that is green where it was measured and red where it was not is a test
that hides itself. The readiness check is now injected next to the classifier
that was already injectable, and the test pins the three real cases — provider
configured and basal ready (200), provider unconfigured (503), basal not ready
(503). The third could not be told apart from the second before. The test
also points the ambient basal URL at a closed port for its duration, so it is
its own falsifier: if the injection is ever dropped, it fails with the CI
message instead of quietly depending on the room.

### One dependency bump (RUSTSEC-2026-0592)

`url` 2.5.8 → 2.5.9 (with `form_urlencoded` 1.2.2 → 1.2.3). The advisory was
issued on 2026-11-22: `Url::origin()` recursed into `blob:` URLs without a
depth limit, so a 50 KB URL with 10 000 nested `blob:` prefixes overflowed the
stack and killed the process — `catch_unwind()` does not catch a stack
overflow. `url` reaches Memphis transitively through `ureq` in
`memphis-embed`. Fixed upstream in 2.5.9; `scripts/cargo-audit-check.sh`
reports no vulnerabilities against the new lockfile.

### The chain-name vocabulary has one owner (ledger E-03)

"What is a chain called?" had four owners and three answers. The native
runtime asked _"does the name end in `.backup-<digits>`?"_ and nothing else —
so an archive whose stamp was a DATE was a live chain, an archive whose stamp
was a number was not, and `.archives` (the dot-directory the rotation writes
its `.jsonl.gz` files into) was a chain.

Measured on one disk state: the runtime's status counted **11 510 blocks in 14
directories**, the live chains hold **11 234 in 12**, and the audit counted
**11 981**. The 276-block gap was one archive of `cases`, counted as if it
were the chain itself.

Now: `crates/memphis-paths/src/chain_names.rs` owns the vocabulary, the
bridge serves it (`bridge_chain_name_manifest`, `bridge_chain_name_facts`),
the projection reads the owner's ANSWERS through the built bridge and writes
`tests/fixtures/chain-name-contract.json` (36 cases) plus the TypeScript
mirror, and both arms check themselves against that artefact. The native
runtime counts **12 directories and 11 236 blocks**; the audit keeps counting
archives on purpose — verifying an archive is its job — and now labels that
number "scannable" instead of "live" (747 of those blocks are copies of a
chain, not new memory).

### The bridge's export vocabulary has one owner (ledger E-01)

The vocabulary of the N-API bridge was declared in three places and compared by
nobody. Measured by reading the built module: the binary exported **37**
functions, the manifest named **34** — three real exports were unreachable from
TypeScript and nine names were spellings the bridge never exports. One table
(`crates/memphis-napi/src/bridge_exports.rs`) owns it now, the manifest serves
it, the projection copies it into the artefact and the TypeScript mirror, and
the gate checks the table against the crate's own `#[napi]` declarations.
The bridge exports **39** functions in this release (the two chain-name
vocabulary calls), and every one of them can be named from TypeScript.

The gate found a hole in itself on its first run — flipping one export's
`required` flag was caught by nothing — so the required FLOOR now lives in
the Rust arm, and relaxing it is a deliberate change to the gate rather than
a quiet edit in the table.

### One tool contract across the bridge (ADR-012)

The native surface advertised 23 tools whose schemas were a second copy of the
TypeScript registry, and the copies had drifted: five tools advertised
different arguments than the registry, and `memphis_self_modify` meant "write
one file" on one side and "apply changes to many files" on the other.

The native catalog is now a **projection** of the registry — every tool,
`23 of them`, and the `DIVERGENCES` table is **empty**: all five were closed
when the native arms started honouring the registry, and the table stays so
that the NEXT divergence is declared there instead of discovered in
production. The fixture `tests/fixtures/native-tool-contract.json` is read by
both arms. The commit-
culture stub, which described a tool that never shipped, is gone.

### The public chat: a gate per block, and a bounded window

Consent is read **per block**, not per chain: the journal's 1 071 blocks hold
287 `consent=exportable` marks and exactly one carries the `public-chat` tag,
so a chain-level default would publish far more than the operator agreed to.

The public catalog also stopped reading three chains in full on every
request. It asked for `Number.MAX_SAFE_INTEGER` blocks — 36 MB of JSON parsed
into objects per request, to find one usable note — and that is where the
runtime's 9.6 GB memory peak came from. The window is now 1 000 blocks for
the non-journal chains, the journal is still read in full (it carries the
consent annotations), and one block is in memory at a time.

The relay distinguishes a wrong body from a wrong conversation: a non-JSON
body is **415**, a JSON body that is not a conversation is **400**. Eleven
tests, eight falsifiers.

### The fatal guard and the CLI parser

The daemon guard decided "am I the daemon?" by scanning the whole argv for
the token `serve` — three of seven shapes were wrong, and `memphis ask serve`
never finished the process: it hung the shell. The guard now asks the parser
(`serve`, `mcp serve`) and resets cleanly.

The parser had a second defect: a logical flag **ate the command**. `memphis
--safe-mode health --json` printed the usage guide and exited 0 — the health
check never ran and safe mode was never on. 40 boolean flags are now declared
as such.

### Chain rotation, archives, and one block format

The chains grew without bound: the `system` chain held 15 748 blocks and
62 MB, and 180 of the last 200 were scheduler noise; the `insights` chain
held 33 MB because every generated insight embedded full copies of its
sources. Rotation existed and could not be enabled, because a rotated chain
produced a chain every validator rejected as "missing genesis block".

Fixed: the rotation head marker proves the live chain continues an archive,
the publish step runs under the same write lock the append path takes (so no
reader observes a chain mid-rotation), the archive is readable by the reader
that reads chains, and the archive GC keeps four archives per chain.

A block file now has **one byte format**, written by both arms — the
migration was the odd one out. The insights chain no longer copies its
sources into itself.

### The operator's to-do is structural, not prose (#773)

An item addressed to the operator sat inside the free-text `activeWork`
field, nothing said whose item it was, and the agent read the operator's
to-do as its own assignment — sixteen tool calls and a generic "I stopped at
the tool limit" reply to a one-word greeting. The distinction is now a
field: `context.operatorTodo`.

**The merge found the gap.** `main` added the field to the runtime's shape
and to the native hand-written schema, but not to the registry — and a zod
object strips the keys it does not declare, so the operator's to-do was
dropped before it reached the write path. The registry is the single truth,
so the field is declared there, and the projection carries it to the cockpit.

### Measured, not assumed: the error ledger

`docs/design/MEMPHIS-ERROR-LEDGER.md` lists ten open errors with a
measurement each, six **rejected** hypotheses (measured false, so nobody
spends a round on them again), the connections between the errors — one loop
in three families — and "developed" written as seven checks that can be run
rather than admired. Three of the seven open items are closed by this
release (E-01, E-03, E-04).

### What is still open

- **E-02 — the embed profile.** The semantic half works only in a process
  that has the service's environment. Measured at the recall surface: the
  service answers `mode: semantic`; a shell or the CLI answers
  `index_dimension_mismatch: disk_dim=768 config_dim=32`. The failure IS
  reported (`degraded: true` plus the message), but the dim default `32` is
  written in four places and the index-path default in two, so a fresh
  install reproduces the broken profile by construction.
- **E-05 — the wedge.** 15 recovery turns still wait for an operator who
  cannot clear them from where he is: the acknowledgement path wants a local
  TTY and the operator's passphrase, and the TUI has no recovery command.
- **E-07 / E-08 / E-09** — the clean drain that exits 0 (so systemd does not
  restart the runtime), the backup retention that stops when the restore
  drill fails, and the bridge's payload types (which have no `index.d.ts`).
- **The taxonomy.** The chain-NAME rule is shared now; the chain-LIST is
  not. The native runtime lists `_quarantine` as a chain and the TypeScript
  registry does not — twelve directories against eleven. It holds 0 blocks
  today, and that is the point.

## v1.13.5 - 2026-10-02

40 commits since the `v1.13.4` tag. Two release blockers closed, one test-isolation
defect that wrote to the operator's live configuration, and the Tauri/concurrency
work that was already in flight.

### Release blockers (both found via the nightly-crystal artifact, not the job log)

- **Format gate.** `scripts/format-check-changed.sh` checks `HEAD^..HEAD` only, so
  the gate saw a regression introduced in `ed2f1f4`: 11 files violated Prettier.
  Reformatted; the only text-level change is one `.toBe()` call collapsed to a
  single line, semantics identical, `tsc` clean.
- **Dependency audit.** `@grpc/grpc-js` 1.14.0–1.14.4 carries two High advisories
  (GHSA-m9gg-hp2v-232j, GHSA-f596-whhp-79r4). `nightly-crystal-pass.sh:143` runs
  `npm audit --omit=dev --audit-level=high`, so this is a hard gate, not advisory.
  Bumped to 1.14.5 in `overrides`.

### Configuration isolation (the `sk-test` mystery)

- **`mcp-config-set.test.ts` wrote to the operator's real `.env`.** The test set
  `MEMPHIS_ENV_PATH`; the variable `resolveDotEnvPath()` actually reads
  (`src/infra/config/dotenv-file.ts:7`) is `MEMPHIS_ENV_FILE`. The override was
  ignored, every run resolved the install-root `.env`, and `setDotEnvValues`
  wrote production config — which is how a `ANTHROPIC_API_KEY=sk-test` placeholder
  kept reappearing and why `GEN_TIMEOUT_MS` reverted to a stale 45000 against a
  600000 value the surrounding comment justified at length.
- Fixed the variable name, changed the test value to `123456` (45000 was a real
  operator setting), and added a guard test asserting writes land in the per-test
  tmp `.env`. All 8 original tests preserved.
- **`npm-shrinkwrap.json` is the pin, not `package-lock.json`.** The latter is in
  `.gitignore:9` and unused by `npm ci`. Changing `overrides` without syncing the
  shrinkwrap fails the `Install` step. One-line diff; rebuilding the lock dragged
  in unrelated drift (`@napi-rs/wasm-runtime`, `@tybys/wasm-util`).

### Providers and models

- **MiniMax M3 context window (#654).** The anchored regex in
  `model-capabilities.ts` missed `M3.1-Flash-Preview` and capped it at 32k instead
  of 1M. `MEMPHIS_CHAT_MAX_MESSAGES` raised to 20000 to match.
- **Health now separates "configured" from "usable" (#653).** A provider with a
  vault ref pointing at a non-existent entry is no longer reported as healthy.
- **Dead vault refs removed from `.env`.** `DEEPSEEK_VAULT_KEY` and
  `GLM_VAULT_KEY` pointed at entries that never existed, producing a
  `vault_not_found` loud skip on every boot (`doctor-v2.ts:977`). `MINIMAX_VAULT_KEY`
  is valid and stays.

### Telegram

- **`memphis_send` could not send with real configuration** (`ed2f1f4`). The tool
  read `process.env` directly, so `VAULT:telegram_bot_token` went out verbatim and
  Telegram returned 404, and it looked for `TELEGRAM_CHAT_ID` while the operator
  configures `MEMPHIS_TELEGRAM_CHAT_ID`. Added `resolveTelegramBotToken` with
  vault-first ordering; 10 new test files, one case each (the shared-`stubGlobal`
  approach made the file order-dependent and intermittently unbound).
- **Inbound logging added** to `telegram-presence.ts` — the middleware every
  update already passes through. Logs `updateId`, `fromId`, `username`, `chatId`,
  `allowed`, `tier`, and a 200-char preview, with allowlist-rejected messages on a
  separate `warn`. Previously the gateway logged nothing inbound, so traffic it
  received and dropped was invisible.

### Concurrency, memory, and runtime

- **ADR-009 cross-process write race (#643).** Regression test drives two
  concurrent `writeBlockAtomic` callers; the corruption class is a race, so the
  test has to actually race.
- **Memory persistence limit (#651).** `assistantReply.slice(0, 500)` truncated
  what the embed index saw, so semantic search could not recover long answers
  beyond 500 chars. Raised to 4000 with a `MEMPHIS_MEMORY_REPLY_LIMIT` env
  override and a regression test.
- **Four real bottlenecks behind the three "flaky" timeouts (#650).** Also
  carries the `memphis_soul_write` / `memphis_case_query` / `memphis_case_append`
  JSON Schemas, which were bare `{"type": "object"}` with no `properties` — the
  model was guessing the shape and reaching for `{"item": [...]}`. Now every list
  field is `array` + `items` with `additionalProperties: false`, guarded by
  `tool_schemas_declare_no_array_without_items`.
- **Worker panic surfacing (#652).** A panicking worker reported as
  "stopped without a terminal event"; the panic reason now reaches the operator.
- **Security event no longer corrupts runtime health** (`df290c6`).

### Ops and desktop

- **Backup USB autodetection** (`cd63745`, contract in `315a16d`). The script
  hardcoded a pre-XDG path while this host automounts under `/run/media`, so every
  run exited 2 and `SuccessExitStatus=0 1 2` reported it as success.
- **Tauri Phase G-minimal scaffold** (#644). Two real bugs fixed en route: the
  manifest path was two levels off, and adding Tauri to the cargo `members` list
  broke `cargo build --workspace` on `glib-sys`, so it moved to `exclude` with a
  documented build command.
- **Phase L offline-invariant CI gate**, dashboard DB + API, chain integrity
  sweep with an hourly timer, and `set-github-pat` helper.

### Repository hygiene

- Client data and a Telegram `chat_id` scrubbed from what was, until
  `68780a7`, a public repository. `.gitignore` hardened for operator artifacts
  (`7a99797`, `fe9f150`).
- CHANGELOG entry for v1.13.4, which had 61 undocumented commits (`536812a`).

### Verification

- `unit`: 405 files / 2876 tests passed. `integration`: 60 files / 227 tests passed.
- `tsc --noEmit` and `eslint` clean. `cargo test -p memphis-operator schema`: 6/6.
- `nightly-crystal-pass.sh`: pass=8 fail=0.
- CI run `37038551780` on `23ffbc9`: `quality-gate` 15/15, plus
  `cross-arch (macos-latest)` and `cross-arch (ubuntu-24.04-arm)` both success.
- `.env` md5 identical before and after the full 2876-test suite — the isolation
  fix holds at suite scale, not just on a single run.

### Known limitation

`format:check:changed` only inspects `HEAD^..HEAD`, so 186 files in the repository
do not pass `prettier --check .`. This is the gate's intended scope, not an
oversight, and no repository-wide reformat was done here.

## v1.13.4 - 2026-09-21

### CI portability + scheduled workflow PAT fix

- **CI portability.** Workflow runners and local toolchains diverged on shell/locale assumptions; release and CI paths normalized so `npm run ci` behaves identically on ubuntu-latest and on the operator's WSL2 host. Release commit `e6db168`.
- **weekly-runtime-kpi PAT.** The scheduled workflow could not write to `issues.create` — the repo-level cap on the scheduled token overrides any per-workflow `permissions:` block. Fixed by syncing the CI bot token used by the weekly job (`chore/sync-ci-bot-token-script`, PR #641). GitHub issue #638.
- **README version parity.** README claimed `v1.13.4` while CHANGELOG still stopped at v1.13.2. `daa6aa8` aligned README; this entry closes the CHANGELOG side. Contract covered by `tests/ops/public-status-docs-contract.test.ts` and `tests/ops/release-draft-version-parity-contract.test.ts`.

### Merged after v1.13.3

- **ADR-009 + cross-process write race regression** (PR #643, `4b12631`). Concurrent `writeBlockAtomic` race test, 450 lines, plus the ADR. Regression test is the point: the corruption class is a race, so it needs a test that actually races two writers.
- **Tauri Phase G-minimal desktop scaffold** (PR #644, `b55c94f`). Two real bugs fixed in the process: `src-tauri/Cargo.toml` used `path = "../../crates/..."` but sits two levels below `apps/memphis-gui`, so the manifest never loaded; adding Tauri to the workspace `members` list broke `cargo build --workspace` on `glib-sys`, so it was moved to `exclude` with a documented build command instead.
- **`canSelfModify` computed + MiniMax H3 integration** (PR #649, `738b50c`). Branch reduced from 39 to 7 commits before merge — `git cherry` showed 35 were already in main under different merge commits. Adds the `play-customer-promo-video` skill and `.gitignore` hardening.

### Repository hygiene (2026-09-29)

- **Post-reset memory restoration.** `memphis reset --runtime` cleared chains, soul memory, and several working directories. Restored 14,077 blocks from `pre-reset-2026-09-29` (SHA256-verified, custom linkage check 14,077/14,077 clean), soul selectively (10 preferences, 4 strengths, 9 of 35 learnings after dropping activity-clock noise), plus `halt/`, `audit/`, `scripts/`, `skills/`. Both search indexes rebuilt: FTS 2 → 5,435 entries, semantic 2,084 → 10,046 docs.
- **Embedding throughput characterized, not guessed.** nomic-embed-text costs ~418 ms/chunk on this host regardless of batch size (batch=8 → 381 ms, batch=64 → 410 ms) or concurrency (1/2/4/6 → 418/420/426/424 ms) — Ollama serializes internally. Token-limit edge case found and worked around: dense Polish text at 4,000 bytes exceeds the 2,048-token context window, so chunk 107-c0 needed byte-safe truncation to 3,800.
- **Offsite backup silently broken for 2+ days.** `scripts/backup-to-usb.sh` hardcoded `/media/memphis/usb-backup` (pre-XDG), but this host automounts at `/run/media/$USER/memphis-usb-back`. Every run logged "not a mountpoint", exited 2, and `SuccessExitStatus=0 1 2` reported it as success. Replaced with `resolve_usb_dir()` probe + `MEMPHIS_USB_DIR` override.
- **HALT registry: two dead entries removed.** `477256d46949788d` guarded a linter script that was never committed (verified via `git log --all`), and its premise was disproved — all 10 workflows using `actions/setup-node` already have an explicit `npm ci`. `a3e22cf68b5da623` said "staged but not committed" about a file committed 8 days earlier in `49d301c`, and carried a stale `memphis/` path prefix. Both deregistered with backups and audit entries; `bbb6dcf315560236` kept — `memphis-chain-draft/` is 1,287 LOC outside the repo and the roadmap marks it deferred.
- **Client and account data scrubbed from the public repo.** `notes/szczepan-briefing-2026-04-26.md` (a named third party) removed, copy at `~/private-work/`. Telegram chat id replaced with `${TELEGRAM_CHAT_ID}` across 11 files, and with the neutral `99999999` in 5 test fixtures — 62/62 unit tests still pass. Author name, contact, and host/port deliberately kept: attribution, not leakage.
- **`.gitignore` hardened.** Added `.test-tmp/` (25 stale vitest sandboxes, 804 KB), `work/` (96 MB of private client video renders and conversation dumps), `private-work/`, and `notes/szczepan-*.md`.

## v1.13.2 - 2026-09-12

### Monitoring, self-recovery, and chain-corruption defense

- **Chain integrity sweep + hourly systemd timer.** `scripts/chain-integrity-sweep.mjs` reads the tail (default: 5 blocks) of every chain in `/home/memphis/.memphis/chains/` and verifies each block parses as JSON with required fields (`index`, `hash`). Exits non-zero on any failure with details on stderr. Defensive: read-only probe first, per-chain optional, supports `--tail` and `--chain` flags. Companion unit `memphis-chain-integrity-sweep.{service,timer}` runs hourly with 0–5 min jitter (anti-thundering-herd). Detects the class of chain-corruption bugs observed in decisions #98 (cases/000382.json) and #146 (cases/000385.json) within an hour rather than discovered by a stuck TUI session.
- **Runtime warmup with GPU→CPU auto-fallback.** `scripts/runtime-warmup.mjs` pre-loads Ollama LLM + embedding models at boot so the first request after restart doesn't hit a cold-load timeout (which previously manifested as `Status: provider did not answer in time` on the TUI/Telegram surface). Probe Ollama via `/api/tags` first; GPU VRAM probe via `nvidia-smi` tunes `num_ctx` based on free VRAM. Phase 1: warm with GPU offload. Phase 2: on `signal arrived during cgo execution` (runner crash, observed on GTX 960 with 4 GB VRAM and `qwen2.5-coder:3b` at `num_ctx=8192`), auto-fallback to `num_gpu=0` (CPU only) at smaller `num_ctx`. 30s timeout per request with `AbortController`; per-model retry with backoff; best-effort `exit 0` (never blocks `memphis.service` boot). Companion unit `memphis-warmup.service` (`Type=oneshot, Before=memphis.service`); `memphis.service` modified with `After=memphis-warmup.service` so boot order is deterministic. Verified: `canSelfRecover` flipped from `false` to `true` because `ollamaReachable=true` + `provider.offline.ready=true` now hold at first turn.
- **Scheduled backup runner + standalone tier-0 fix.** `scripts/scheduled-backup-runner.mjs` replaces the broken builtin `scheduledBackup()` path (`scheduler-builtins.js:74` deletes `MEMPHIS_BACKUP_INTERVAL_MS` before calling `tickNow`, so the loop never starts). Standalone runner calls `wal-checkpoint.mjs` first (flushing WAL avoids `file changed as we read it` errors during tar), then runs tar with `--ignore-failed-read` (GNU tar returns exit 1 on any exclude pattern match even with `--warning=no-all`; this flag suppresses non-fatal exit codes). Excludes: `./backups`, `./cache`, `./logs`, `*.lock`, `*.wal`, `*.shm`. Verifies drill (chain blocks present in archive), cleans up old backups beyond `--keep N` (default 7), computes `sha256`. Companion unit `memphis-scheduled-backup.{service,timer}` runs daily at 02:00 UTC (off-peak). Verified: service exit 0/SUCCESS, 23 MB backup with 10859 entries, drill OK, 9 old backups cleaned.
- **Chain read-after-write verification (port of dist fix).** `src/infra/storage/chain-file-io.ts` now ports the existing `dist/` fix (commit `b2cde13 fix(runtime): repair chain reads and case tool payloads #609`) back to source. Without this port, every `npm run build` would compile the unchanged `src/` and overwrite the `dist/` fix, re-introducing chain corruption. Logic: capture previous file content (best-effort) before rename; after rename, read the just-written file back and compare against the payload sent to write — if they diverge (corrupted by trailing garbage, partial write, or serializer race), throw and either restore previous content (if file existed before) or remove the corrupted file (if new index), so the chain integrity sweep can heal it. Type-safe port: reads use `'utf8'` encoding so both `written` and `payload` are strings, compared byte-exact via `written !== payload`. Known limitation: catches corruption AT writeBlockAtomic boundaries — does NOT catch concurrent-process corruption between `writeFile` and `readFile`. For that, `chain-integrity-sweep.mjs` (above) remains the second line of defense.
- **Stable LLM model swap.** `OLLAMA_MODEL` swapped from `qwen2.5-coder:3b` to `qwen2.5:0.5b` in `.env` after the larger model was found to crash its runner with `signal arrived during cgo execution` on this operator's GTX 960. The 0.5b model is smaller (397 MB vs 1.9 GB) and 100% stable. Backup: `.env.bak-pre-model-swap-20260912-010538`.

### Decisions

- **#146** cases chain corruption #385 — root cause zlokalizowany, naprawa lokalna, plan działań na przyszłość
- **#147** chain sweep + integrity monitor — v1.13.2 bump?
- **#148** runtime warmup + GPU/CPU auto-fallback + memphis.service warmup dependency (homeostaza odblokowana)
- **#149** scheduled backup runner — standalone tier-0 fix for scheduler-builtins bug
- **#150** self-modify (tier-0): port dist fix to src — read-after-write verification in chain-file-io.ts

## v1.13.1 - 2026-09-11

### Hardening and self-discipline

- **Anti-confab phase 6 (external facts labeling).** `src/gateway/system-prompt.ts` now requires every concrete figure about the external world (prices, legal fees, dates, statistics, etc.) to be labeled `VERIFIED` (fetched this turn), `UNVERIFIED ESTIMATE` (from model knowledge, not fetched), or `OUT OF SCOPE` (need to fetch). This closes a third anti-confab incident in two days.
- **WAL checkpoint runner.** `scripts/wal-checkpoint.mjs` runs `PRAGMA wal_checkpoint(TRUNCATE)` on `data/memphis.db` with a `PRAGMA integrity_check` guard. Designed to be invoked by a systemd user timer (`memphis-wal-checkpoint.{service,timer}`) every 6 hours with 0–5 min jitter (anti-thundering-herd). Pure Node 22, no native deps.
- **Gitignore hardening for private operator artifacts.** New explicit patterns for `docs/operator/*.{md,html}`, `docs/pilots/memphis-*.md`, `.agent-prompts/`, `.README-PROPOSAL*.md`, `.README-SESSION-NOTES.md`, `wp-json*.json`, and `*.bak-pre-*`. These were staged by mistake in the v1.13 cycle and are per-operator-machine, never part of Memphis public source.
- **ADR-003 versioning model accepted.** Source-code `package.json.version` is the single source of truth; git tags follow `vX.Y.Z`; codenames stay internal. The "v5" leak into the domain and `agents.json` is documented as a known inconsistency to be reconciled in a future release.
- **AUTHORS.md corrected.** Cognitive subpersonas are now listed by their actual runtime identifiers (Model A — Conscious Capture, Model B — Inferred Decisions, Model C — Pattern Recognition, Model D — Collective Coordination, Model E — Meta-Cognitive Reflection). Drafted placeholders that had no implementation (`Iskra`, `Codex Snapshot`, `Cline`, `Claude Code`, `OpenClaw`, `Hermes`) are removed.
- **LICENSE updated.** Copyright holder line now lists only Marcin Kukla; a third-party attribution footer points at `AUTHORS.md` and `NOTICE` for full contributor and dependency license info. Aligns with the corrected `AUTHORS.md`.

## v1.13.0 - 2026-09-05
