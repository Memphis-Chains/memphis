# Tier-3 Elevation — Operator Runbook

Tier-3 is Memphis's time-limited, passphrase-gated "full access" mode.
It is opt-in, audited, and auto-expires after **3 hours**. Use it only when
you need Memphis to do things that cross the tier-2 boundary (modify existing
files outside `~/memphis/`, run unrestricted commands, or bump the surface
`MAX_TOOL_TIER` to `3`).

This guide covers session status, expiry, revocation and the audit trail.

---

## What tier-3 unlocks

When a tier-3 session is active for `(surface, actorId)` Memphis merges these
into that turn's `rawEnv`:

| Env var                                | Value  | Effect                                                                 |
| -------------------------------------- | ------ | ---------------------------------------------------------------------- |
| `MEMPHIS_SURFACE_<SLUG>_MAX_TOOL_TIER` | `3`    | Surface may call tier-3 tools                                          |
| `MEMPHIS_AUTONOMY_MODE`                | `full` | Drops `GATEWAY_EXEC_RESTRICTED_MODE` (unrestricted exec allowlist)     |
| `MEMPHIS_TIER3_FS_UNRESTRICTED`        | `true` | Drops the "create-new only outside sandbox" rule for fs-write / fs-ops |

Outside the sandbox (`~/memphis/`), **without** tier-3:

- `create-new`, `copy-dest`, `move-dest`, `mkdir`, `stat` — allowed
- `append`, `overwrite`, `delete` on existing paths — **denied** (AppError 403)

Explicit tool policies and protected paths still apply when tier 3 is active.

## What tier-3 never unlocks (always-blocked)

These are blocked at every tier, including tier-3 — no exceptions, no override:

- `.env`, `.env.*` (any depth)
- `vault-state.json`, `vault-entries.json`
- `.git/` directories
- `node_modules/` directories

Use the supported configuration and vault workflows for protected data.

## Check tier-3 status

| Where     | Command                      | Result                                                                  |
| --------- | ---------------------------- | ----------------------------------------------------------------------- |
| TUI       | `/tier status` or `/tier`    | Effective tier and time remaining for the local TUI actor               |
| Telegram  | `/tier status` or `/tier`    | Effective tier for that chat                                            |
| Local CLI | `memphis tier status --json` | Authenticated daemon response with `ok`, `count`, `sessions` and `asOf` |

The TUI command `/status` displays the model and runtime snapshot. Use
`/tier status` to check permissions. The host can report effective tier 3
through a full-access policy without any time-limited grant. Check the
reported source before interpreting an empty session list.

A persisted grant lasts up to three hours. It belongs to one principal,
actor, surface and scope. The TUI uses the actor `local`. A CLI or Telegram
grant is separate. A denied operation can also reflect an explicit tool
policy. Review the returned `gate` and `remedy` and use
`/config tools check <tool>` in the TUI.

## Grant a tier-3 session

Only the operator should approve an elevation. The [local CLI](../../src/infra/cli/handlers/tier.handler.ts)
supports `memphis tier elevate` with a hidden terminal prompt and an explicit
target via `--surface` and `--actor`. Confirm that the CLI is connected to
the intended local daemon first. Keep the passphrase out of chat, shell
arguments, screenshots and logs. A bare `/tier 3` in the current Rust TUI
does not open a hidden prompt.

Check the result in the target surface. If the operation is rate-limited,
wait for the configured window. If operator configuration is missing, use
the operator recovery procedure before trying another elevation.

## Revoke a tier-3 session

Use `/tier revoke` in the originating TUI or Telegram chat. Then recheck
`/tier status` and the daemon's session list. A downgrade via `/tier 2`
also requests revocation. A persistence error means the revocation remains
unconfirmed.

The [session module](../../src/security/tier3-session.ts) supports global
revocation by advancing a persisted version. Grants from an older version
are invalid on the next authorization check. The current CLI exposes
`status` and `elevate` only. There is no global revocation subcommand.
Already dispatched operations can still finish.

## Auto-expiry

The [persistence module](../../src/security/tier3-session-persistence.ts)
stores grant metadata in the schema-2 file `state/tier3-sessions.json`
under the Memphis home. Expiry timers and authorization checks use the
original deadline. Restarting a process can restore unexpired grants and
does not extend them. With persistence disabled, sessions are local to
one process and end when it exits.

In persistent mode the TypeScript processes read the shared state on each
check. They serialize updates through a lock. A corrupt file, unreadable
state or an active writer lock prevents use of a cached grant. A failed
transaction can leave a lock behind. Treat this as an unconfirmed change.
Check for an active writer and involve the operator in offline recovery.
Do not delete the lock or edit the session file while the runtime is live.

## Audit trail

| Event              | Meaning                                                          |
| ------------------ | ---------------------------------------------------------------- |
| `tier3-grant`      | The runtime confirmed an elevation.                              |
| `tier3-hydrate`    | Startup restored a grant with its original expiry.               |
| `tier3-deny`       | The runtime denied the request or could not confirm persistence. |
| `tier3-revoke`     | A scoped revocation was attempted. Check the status.             |
| `tier3-revoke-all` | A global revocation was attempted. Check the status and version. |
| `tier3-expire`     | A grant reached its deadline.                                    |

Check the configured security audit destination for `status` and `reason`.
An `error` event is insufficient evidence of revocation.

## Verification

The following suite uses disposable data and synthetic credentials. It
checks independent processes, concurrent changes, expiration, restart
and unreadable state without granting access to the live operator.

```bash
npm run -s test:ts -- tests/unit/tier3-session.test.ts tests/unit/tier3-session-persistence.test.ts tests/unit/tier3-cross-process.test.ts
```
