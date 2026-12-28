/**
 * Tier-3 elevation sessions — time-limited, operator-passphrase-gated unlock
 * for fully unrestricted runtime (overwrite existing files anywhere, freeform
 * sudo, autonomy-mode=full).
 *
 * By default Memphis runs at tier 2: it can create new files anywhere on the
 * host, install packages, download things — but it cannot modify files that
 * already exist outside ~/memphis/. Tier 3 lifts that restriction for exactly
 * 3 hours and then auto-reverts.
 *
 * Grants and revocations are audited via writeSecurityAudit().
 */
import { randomUUID } from 'node:crypto';

import {
  TIER3_GRANT_SCOPE,
  clearPersistedSessions,
  loadTier3PersistenceState,
  getPersistencePath,
  isTier3PersistenceEnabled,
  readTier3AuthorizationState,
  withTier3PersistenceLock,
  type Tier3PersistenceState,
  persistTier3PersistenceState,
} from './tier3-session-persistence.js';
import { validateOperatorPassphrase } from '../infra/auth/operator-gate.js';
import { writeSecurityAudit } from '../infra/logging/security-audit.js';

export const TIER_3_TTL_MS = 3 * 60 * 60 * 1000;
// Pre-expiry warning lead time. Default 5 min before expiry — matches
// "operator can finish what they're doing or re-elevate" UX. Override
// via MEMPHIS_TIER3_WARN_MS for test/demo flows.
const TIER_3_WARN_LEAD_MS_DEFAULT = 5 * 60 * 1000;

export type Tier3Surface = 'tui' | 'telegram' | 'http' | 'cli';

export interface Tier3Session {
  /** Opaque grant identifier recorded in audits. */
  grantId: string;
  /** Principal this grant is bound to (equals actorId in the v1 model). */
  principal: string;
  surface: Tier3Surface;
  actorId: string;
  /** Closed capability scope for this grant. */
  scope: readonly string[];
  tier: 3;
  grantedAt: number;
  expiresAt: number;
  /** Global revocation epoch under which this grant was issued. */
  revocationVersion: number;
}

export type Tier3LifecycleEvent =
  | { kind: 'expiring-soon'; session: Tier3Session; remainingMs: number }
  | { kind: 'expired'; session: Tier3Session }
  | { kind: 'revoked'; session: Tier3Session; reason: string };

export type Tier3LifecycleListener = (event: Tier3LifecycleEvent) => void;

const lifecycleListeners = new Set<Tier3LifecycleListener>();
const scheduledTimers = new Map<string, { warn?: NodeJS.Timeout; expire?: NodeJS.Timeout }>();

// Cache for lifecycle timers and diagnostics, not authorization authority.
// Persistent mode re-reads the shared store for authorization, and every
// mutation commits under a process-shared lock. In explicitly nonpersistent
// mode this map is intentionally process-local.
const sessions = new Map<string, Tier3Session>();
// Global revocation epoch. Incremented by logout/revoke-all and persisted in
// the schema-2 envelope; grants issued under an older epoch are invalid.
let revocationVersion = 0;
let cacheStore = '';
const expiredReported = new Set<string>();
// Existing synthetic seed helper intentionally injects only into tests.
const testSeeds = new Map<string, Tier3Session>();

function storeKey(rawEnv: NodeJS.ProcessEnv): string {
  return isTier3PersistenceEnabled(rawEnv)
    ? getPersistencePath(rawEnv)
    : 'memory:' + getPersistencePath(rawEnv);
}

function selectStore(rawEnv: NodeJS.ProcessEnv): void {
  const next = storeKey(rawEnv);
  if (cacheStore === next) return;
  for (const key of scheduledTimers.keys()) clearTimers(key);
  sessions.clear();
  expiredReported.clear();
  revocationVersion = 0;
  cacheStore = next;
}

function reportExpired(session: Tier3Session, rawEnv: NodeJS.ProcessEnv): void {
  if (expiredReported.has(session.grantId)) return;
  expiredReported.add(session.grantId);
  writeSecurityAudit(
    {
      action: 'tier3-expire',
      status: 'allowed',
      details: {
        grantId: session.grantId,
        surface: session.surface,
        actorId: session.actorId,
        grantedAt: new Date(session.grantedAt).toISOString(),
        expiredAt: new Date(session.expiresAt).toISOString(),
      },
    },
    rawEnv,
  );
  notifyLifecycle({ kind: 'expired', session });
}

function installSnapshot(state: Tier3PersistenceState, rawEnv: NodeJS.ProcessEnv): void {
  selectStore(rawEnv);
  revocationVersion = state.revocationVersion;
  const fresh = new Map<string, Tier3Session>();
  const expired: Tier3Session[] = [];
  for (const session of state.sessions) {
    if (session.revocationVersion !== revocationVersion) continue;
    if (session.expiresAt <= now()) {
      expired.push(session);
      continue;
    }
    fresh.set(sessionKey(session.surface, session.actorId), session);
  }
  for (const [key, previous] of sessions) {
    if (fresh.get(key)?.grantId !== previous.grantId) clearTimers(key);
  }
  for (const [key, session] of fresh) {
    if (sessions.get(key)?.grantId !== session.grantId)
      scheduleLifecycleTimers(key, session, rawEnv);
  }
  sessions.clear();
  for (const [key, session] of fresh) sessions.set(key, session);
  for (const session of expired) reportExpired(session, rawEnv);
}

/** Disk is the authority on every lookup; no stale cache fallback. */
function refresh(rawEnv: NodeJS.ProcessEnv): boolean {
  selectStore(rawEnv);
  if (!isTier3PersistenceEnabled(rawEnv)) {
    for (const [key, session] of sessions) {
      if (session.expiresAt <= now()) {
        sessions.delete(key);
        clearTimers(key);
        reportExpired(session, rawEnv);
      }
    }
    return true;
  }
  try {
    let state = readTier3AuthorizationState(rawEnv);
    if (state.sessions.some((session) => session.expiresAt <= now())) {
      // Delete expired records durably without overwriting grants another
      // process issued/revoked after the original read. Retain the old
      // expiry information only for the local lifecycle audit.
      state = withTier3PersistenceLock(rawEnv, () => {
        const latest = loadTier3PersistenceState(rawEnv, { strict: true, includeExpired: true });
        const current = now();
        const active = latest.sessions.filter((session) => session.expiresAt > current);
        if (active.length !== latest.sessions.length) {
          persistTier3PersistenceState(
            active.map((session) => [sessionKey(session.surface, session.actorId), session]),
            latest.revocationVersion,
            rawEnv,
            true,
          );
        }
        return latest;
      });
    }
    installSnapshot(state, rawEnv);
    return true;
  } catch {
    // Drop cached authorization even for a transient lock/read failure.
    for (const key of scheduledTimers.keys()) clearTimers(key);
    sessions.clear();
    return false;
  }
}

function mutate<T>(
  rawEnv: NodeJS.ProcessEnv,
  change: (
    working: Map<string, Tier3Session>,
    epoch: number,
  ) => { result: T; epoch: number; changed: boolean },
): T {
  selectStore(rawEnv);
  const completed = withTier3PersistenceLock(rawEnv, () => {
    const state = isTier3PersistenceEnabled(rawEnv)
      ? loadTier3PersistenceState(rawEnv, { strict: true })
      : { revocationVersion, sessions: [...sessions.values()] };
    const working = new Map(
      state.sessions
        .filter(
          (session) =>
            session.expiresAt > now() && session.revocationVersion === state.revocationVersion,
        )
        .map((session) => [sessionKey(session.surface, session.actorId), session]),
    );
    const outcome = change(working, state.revocationVersion);
    if (outcome.changed) persistTier3PersistenceState(working, outcome.epoch, rawEnv, true);
    return { outcome, working };
  });
  installSnapshot(
    {
      schemaVersion: 2,
      revocationVersion: completed.outcome.epoch,
      sessions: [...completed.working.values()],
      migratedFromLegacy: false,
    },
    rawEnv,
  );
  return completed.outcome.result;
}

// Hydrate from disk on module load. Module-level side-effect is
// intentional: importing this module is "I want tier-3 session
// state" and we hide the load cost there rather than racing it later.
// Failures swallow to empty (logged) — daemon never fails to start
// because of a corrupt state file.
function hydrateFromDisk(rawEnv: NodeJS.ProcessEnv = process.env): void {
  selectStore(rawEnv);
  let state: Tier3PersistenceState;
  try {
    state = readTier3AuthorizationState(rawEnv);
  } catch {
    return;
  }
  revocationVersion = state.revocationVersion;
  for (const session of state.sessions) {
    if (session.revocationVersion !== revocationVersion || session.expiresAt <= now()) continue;
    const key = sessionKey(session.surface, session.actorId);
    sessions.set(key, session);
    // Reschedule warn + expire timers for the restored session.
    // Without this a daemon restart mid-session leaves the entry in
    // the Map but never fires the active "expiring-soon" / "expired"
    // lifecycle events — operator would only discover expiry on the
    // next denied action (lazy eviction via getActiveTier3Session).
    // Already-expired sessions are denied and pruned on the next access.
    scheduleLifecycleTimers(key, session, rawEnv);
    // Compliance — without this audit event, an operator reviewing
    // security-audit.jsonl after a daemon restart sees no trace that
    // elevation was restored from disk. The session just appears
    // active. Emit `tier3-hydrate` per restored session with the
    // source tag so the audit trail distinguishes disk-restore from
    // a fresh `tier3-grant` (which is what passphrase-validated
    // elevations emit).
    writeSecurityAudit(
      {
        action: 'tier3-hydrate',
        status: 'allowed',
        details: {
          grantId: session.grantId,
          surface: session.surface,
          actorId: session.actorId,
          scope: [...session.scope],
          revocationVersion: session.revocationVersion,
          grantedAt: new Date(session.grantedAt).toISOString(),
          expiresAt: new Date(session.expiresAt).toISOString(),
          source: 'disk',
        },
      },
      rawEnv,
    );
  }
}
hydrateFromDisk();

/**
 * Register a callback to be invoked when a tier-3 session approaches
 * or hits expiry. Each surface (telegram/tui/http) wires its own
 * listener so the operator gets an active "tier 3 wygasł" message
 * instead of silent expiry that's only discoverable on the next denied
 * action. Returns an unsubscribe function.
 */
export function subscribeTier3Lifecycle(listener: Tier3LifecycleListener): () => void {
  lifecycleListeners.add(listener);
  return () => {
    lifecycleListeners.delete(listener);
  };
}

function notifyLifecycle(event: Tier3LifecycleEvent): void {
  for (const listener of lifecycleListeners) {
    try {
      listener(event);
    } catch {
      // Listeners must not throw; swallow to keep the runtime alive.
    }
  }
}

function clearTimers(key: string): void {
  const timers = scheduledTimers.get(key);
  if (!timers) return;
  if (timers.warn) clearTimeout(timers.warn);
  if (timers.expire) clearTimeout(timers.expire);
  scheduledTimers.delete(key);
}

function scheduleLifecycleTimers(
  key: string,
  session: Tier3Session,
  rawEnv: NodeJS.ProcessEnv = process.env,
): void {
  clearTimers(key);
  const nowMs = now();
  const expireDelay = Math.max(0, session.expiresAt - nowMs);
  // Configurable warn lead time. Read once per scheduling so test
  // fixtures can vary it per session.
  const warnLeadRaw = (rawEnv.MEMPHIS_TIER3_WARN_MS ?? '').trim();
  let warnLead = TIER_3_WARN_LEAD_MS_DEFAULT;
  if (warnLeadRaw) {
    const parsed = Number(warnLeadRaw);
    if (Number.isFinite(parsed) && parsed >= 0) warnLead = parsed;
  }
  const warnDelay = expireDelay - warnLead;

  const timers: { warn?: NodeJS.Timeout; expire?: NodeJS.Timeout } = {};
  if (warnDelay > 0 && warnLead > 0) {
    timers.warn = setTimeout(() => {
      if (!refresh(rawEnv)) return;
      const current = sessions.get(key);
      if (current?.grantId !== session.grantId) return;
      notifyLifecycle({
        kind: 'expiring-soon',
        session: current,
        remainingMs: current.expiresAt - now(),
      });
    }, warnDelay);
    timers.warn.unref?.();
  }
  timers.expire = setTimeout(() => {
    // Re-read instead of writing a stale map or revoking a replacement grant.
    refresh(rawEnv);
  }, expireDelay);
  timers.expire.unref?.();
  scheduledTimers.set(key, timers);
}

export interface Tier3ElevationRequest {
  surface: Tier3Surface;
  actorId: string;
  passphrase: string;
  rawEnv?: NodeJS.ProcessEnv;
}

export type Tier3ElevationResult =
  | { ok: true; session: Tier3Session }
  | {
      ok: false;
      reason: 'bad-passphrase' | 'rate-limited' | 'not-configured' | 'persistence-unavailable';
      message: string;
    };

// `sessions` Map is now declared near the top of this module so the
// `hydrateFromDisk()` initializer can populate it before any caller
// touches the Map. See lines 38-66 for the persistence wiring.

function sessionKey(surface: Tier3Surface, actorId: string): string {
  return `${surface}:${actorId}`;
}

function now(): number {
  return Date.now();
}

/**
 * Request a tier-3 elevation. Validates the operator passphrase via
 * validateOperatorPassphrase(). On success, installs a session that expires
 * TIER_3_TTL_MS from now. Every outcome (grant, bad-passphrase, rate-limit,
 * not-configured) is audited.
 */
export function requestTier3Elevation(request: Tier3ElevationRequest): Tier3ElevationResult {
  const { surface, actorId, passphrase, rawEnv = process.env } = request;

  let valid: boolean;
  try {
    valid = validateOperatorPassphrase(passphrase, rawEnv);
  } catch {
    const message = 'Too many failed passphrase attempts; try again later.';
    writeSecurityAudit(
      {
        action: 'tier3-deny',
        status: 'blocked',
        details: { surface, actorId, reason: 'rate-limited' },
      },
      rawEnv,
    );
    return { ok: false, reason: 'rate-limited', message };
  }

  if (!valid) {
    writeSecurityAudit(
      {
        action: 'tier3-deny',
        status: 'blocked',
        details: { surface, actorId, reason: 'bad-passphrase' },
      },
      rawEnv,
    );
    return {
      ok: false,
      reason: 'bad-passphrase',
      message:
        'Invalid operator passphrase. Tier 3 requires the passphrase you set during `memphis init`.',
    };
  }

  let session: Tier3Session;
  try {
    session = mutate(rawEnv, (working, epoch) => {
      const grantedAt = now();
      const session: Tier3Session = {
        grantId: randomUUID(),
        principal: actorId,
        surface,
        actorId,
        scope: [TIER3_GRANT_SCOPE],
        tier: 3,
        grantedAt,
        expiresAt: grantedAt + TIER_3_TTL_MS,
        revocationVersion: epoch,
      };
      working.set(sessionKey(surface, actorId), session);
      return { result: session, epoch, changed: true };
    });
  } catch {
    writeSecurityAudit(
      {
        action: 'tier3-deny',
        status: 'error',
        details: { surface, actorId, reason: 'persistence-unavailable' },
      },
      rawEnv,
    );
    return {
      ok: false,
      reason: 'persistence-unavailable',
      message: 'Tier-3 state could not be committed; elevation not confirmed.',
    };
  }
  const grantedAt = session.grantedAt;

  writeSecurityAudit(
    {
      action: 'tier3-grant',
      status: 'allowed',
      details: {
        grantId: session.grantId,
        surface,
        actorId,
        scope: [...session.scope],
        revocationVersion: session.revocationVersion,
        grantedAt: new Date(grantedAt).toISOString(),
        expiresAt: new Date(session.expiresAt).toISOString(),
        ttlMs: TIER_3_TTL_MS,
      },
    },
    rawEnv,
  );

  return { ok: true, session };
}

/**
 * Return the active tier-3 session for {surface, actorId}, or null if none
 * or expired. Automatically evicts expired sessions (and audits the
 * auto-expiry on first check after the deadline).
 */
export function getActiveTier3Session(
  surface: Tier3Surface,
  actorId: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): Tier3Session | null {
  if (!refresh(rawEnv)) return null;
  const key = sessionKey(surface, actorId);
  const seeded = readTestSeeds(rawEnv).find(
    (session) => sessionKey(session.surface, session.actorId) === key,
  );
  return sessions.get(key) ?? seeded ?? null;
}

/**
 * Manually revoke an active tier-3 session. No-op (returns false) if there
 * is no active session. Audited when a session is actually revoked.
 */
export function revokeTier3Session(
  surface: Tier3Surface,
  actorId: string,
  reason = 'operator-request',
  rawEnv: NodeJS.ProcessEnv = process.env,
): boolean {
  const key = sessionKey(surface, actorId);
  let session: Tier3Session | undefined;
  try {
    session = mutate(rawEnv, (working, epoch) => {
      const current = working.get(key);
      working.delete(key);
      return { result: current, epoch, changed: Boolean(current) };
    });
  } catch {
    writeSecurityAudit(
      {
        action: 'tier3-revoke',
        status: 'error',
        details: { surface, actorId, reason: 'persistence-unavailable' },
      },
      rawEnv,
    );
    throw new Error('Tier-3 revocation not confirmed: persistence unavailable');
  }
  if (!session) return false;
  writeSecurityAudit(
    {
      action: 'tier3-revoke',
      status: 'allowed',
      details: {
        grantId: session.grantId,
        surface,
        actorId,
        reason,
        grantedAt: new Date(session.grantedAt).toISOString(),
        revokedAt: new Date(now()).toISOString(),
      },
    },
    rawEnv,
  );
  notifyLifecycle({ kind: 'revoked', session, reason });
  return true;
}

/**
 * Explicit logout / global revocation: increment the revocation epoch, drop
 * every active grant, persist the empty state under the new epoch and audit
 * the action. A fresh process loading the state sees no surviving grant, and
 * any in-memory grant from an older epoch is rejected. Returns the number of
 * revoked sessions.
 */
export function revokeAllTier3Sessions(
  reason = 'operator-logout',
  rawEnv: NodeJS.ProcessEnv = process.env,
): number {
  let active: Array<[string, Tier3Session]>;
  try {
    active = mutate(rawEnv, (working, epoch) => {
      if (epoch >= Number.MAX_SAFE_INTEGER) throw new Error('Revocation version exhausted');
      const active = [...working.entries()];
      working.clear();
      return { result: active, epoch: epoch + 1, changed: true };
    });
  } catch {
    writeSecurityAudit(
      {
        action: 'tier3-revoke-all',
        status: 'error',
        details: { reason: 'persistence-unavailable' },
      },
      rawEnv,
    );
    throw new Error('Tier-3 global revocation not confirmed: persistence unavailable');
  }
  testSeeds.clear();
  writeSecurityAudit(
    {
      action: 'tier3-revoke-all',
      status: 'allowed',
      details: {
        reason,
        revokedCount: active.length,
        revocationVersion,
        surfaces: [...new Set(active.map(([, session]) => session.surface))].sort(),
      },
    },
    rawEnv,
  );
  for (const [, session] of active) {
    notifyLifecycle({ kind: 'revoked', session, reason });
  }
  return active.length;
}

/** Current revocation epoch (for diagnostics/tests). */
export function getTier3RevocationVersion(): number {
  return revocationVersion;
}

/**
 * Test helper: wipe all sessions. Not exported from the package barrel —
 * only used by unit tests. Threads rawEnv so test fixtures running with
 * a tmpDir MEMPHIS_HOME (the canonical pattern in
 * tier3-session-persistence.test.ts) clear ONLY the fixture file, not
 * the operator's real `~/.memphis/state/tier3-sessions.json`.
 */
export function __resetTier3SessionsForTests(rawEnv: NodeJS.ProcessEnv = process.env): void {
  sessions.clear();
  testSeeds.clear();
  expiredReported.clear();
  cacheStore = '';
  for (const key of [...scheduledTimers.keys()]) clearTimers(key);
  revocationVersion = 0;
  // Clear disk-backed state too so tests don't bleed sessions between
  // runs. Honors MEMPHIS_TIER3_PERSIST=0 (no-op).
  clearPersistedSessions(rawEnv);
}

/**
 * Test helper: inject a session bypassing the operator-passphrase flow.
 * Lets unit tests for surface-facing flows assert tier-gated behavior
 * without standing up a real operator config.
 */
export function __seedTier3SessionForTests(
  surface: Tier3Surface,
  actorId: string,
  ttlMs: number = TIER_3_TTL_MS,
): Tier3Session {
  const grantedAt = Date.now();
  const session: Tier3Session = {
    grantId: randomUUID(),
    principal: actorId,
    surface,
    actorId,
    scope: [TIER3_GRANT_SCOPE],
    tier: 3,
    grantedAt,
    expiresAt: grantedAt + ttlMs,
    revocationVersion,
  };
  const testEnv = process.env;
  if (testEnv.NODE_ENV !== 'test') throw new Error('Test-only tier-3 seed');
  testSeeds.set(sessionKey(surface, actorId), session);
  return session;
}

/**
 * True if at least one tier-3 session is currently active in this process.
 * Used as a secondary signal for tools that can't easily plumb rawEnv but
 * still need to respect the bypass. Surface-level policy enforcement is the
 * primary gate; this is an in-process fallback.
 */
export function hasAnyActiveTier3Session(rawEnv: NodeJS.ProcessEnv = process.env): boolean {
  return listActiveTier3Sessions(rawEnv).length > 0;
}

function readTestSeeds(rawEnv: NodeJS.ProcessEnv): Tier3Session[] {
  const testEnv = process.env;
  if (testEnv.NODE_ENV !== 'test') return [];
  for (const [key, session] of testSeeds) {
    if (session.expiresAt <= now()) {
      testSeeds.delete(key);
      reportExpired(session, rawEnv);
    }
  }
  return [...testSeeds.values()];
}

/** Authoritative snapshot of active grants (never an in-process stale map). */
export function listActiveTier3Sessions(rawEnv: NodeJS.ProcessEnv = process.env): Tier3Session[] {
  if (!refresh(rawEnv)) return [];
  const active = new Map(sessions);
  for (const seed of readTestSeeds(rawEnv)) {
    const key = sessionKey(seed.surface, seed.actorId);
    if (!active.has(key)) active.set(key, seed);
  }
  return [...active.values()];
}

/**
 * Build the rawEnv overrides that should be merged into turn-runtime
 * processing when a tier-3 session is active. Returns an empty object if
 * no session is active.
 *
 * The overrides:
 *   - bump the surface's MAX_TOOL_TIER to 3
 *   - allow registered tools not known to the surface prompt
 *   - allow URL fetch/operator override on the elevated surface
 *   - set MEMPHIS_AUTONOMY_MODE=full (flips restrictedMode=false)
 *   - set MEMPHIS_TIER3_FS_UNRESTRICTED=true (fs-permission bypass)
 *   - allow memphis_web_fetch to reach operator-local services
 */
export function buildTier3EnvOverride(
  surface: Tier3Surface,
  actorId: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const session = getActiveTier3Session(surface, actorId, rawEnv);
  if (!session) return {};
  const slug = surface.toUpperCase();
  return {
    [`MEMPHIS_SURFACE_${slug}_MAX_TOOL_TIER`]: '3',
    [`MEMPHIS_SURFACE_${slug}_ALLOW_UNKNOWN_TOOLS`]: 'true',
    [`MEMPHIS_SURFACE_${slug}_ALLOW_URL_FETCH`]: 'true',
    [`MEMPHIS_SURFACE_${slug}_ALLOW_OPERATOR_OVERRIDE`]: 'true',
    MEMPHIS_AUTONOMY_MODE: 'full',
    MEMPHIS_TIER3_FS_UNRESTRICTED: 'true',
    MEMPHIS_WEB_FETCH_ALLOW_PRIVATE_NETWORK: 'true',
  };
}

/**
 * Minutes remaining until tier-3 session expires (0 if not active).
 */
export function getTier3RemainingMs(
  surface: Tier3Surface,
  actorId: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): number {
  const session = getActiveTier3Session(surface, actorId, rawEnv);
  if (!session) return 0;
  return Math.max(0, session.expiresAt - now());
}
