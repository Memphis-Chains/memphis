/**
 * Tier-3 session persistence — load/save/expire/feature-gate.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  TIER3_GRANT_SCOPE,
  clearPersistedSessions,
  getPersistencePath,
  loadPersistedSessions,
  loadTier3PersistenceState,
  persistSessions,
  persistTier3PersistenceState,
} from '../../src/security/tier3-session-persistence.js';
import {
  TIER_3_TTL_MS,
  type Tier3LifecycleEvent,
  type Tier3Session,
} from '../../src/security/tier3-session.js';

describe('tier3-session-persistence', () => {
  let tmpDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tier3-persist-test-'));
    env = { ...process.env, MEMPHIS_HOME: tmpDir };
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const session = (overrides: Partial<Tier3Session> = {}): Tier3Session => {
    const surface = overrides.surface ?? 'tui';
    const actorId = overrides.actorId ?? 'local';
    const now = Date.now();
    return {
      grantId: `grant-${surface}-${actorId}`,
      principal: actorId,
      surface,
      actorId,
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt: now,
      expiresAt: now + 60_000,
      revocationVersion: 0,
      ...overrides,
    };
  };

  it('roundtrips a single session via disk', () => {
    const s = session();
    const map = new Map<string, Tier3Session>([['tui:local', s]]);
    persistSessions(map, env);

    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({
      surface: s.surface,
      actorId: s.actorId,
      tier: 3,
      grantedAt: s.grantedAt,
      expiresAt: s.expiresAt,
    });
  });

  it('roundtrips multiple sessions across surfaces', () => {
    const sessions: [string, Tier3Session][] = [
      ['tui:local', session({ surface: 'tui', actorId: 'local' })],
      ['telegram:42', session({ surface: 'telegram', actorId: '42' })],
      ['cli:operator', session({ surface: 'cli', actorId: 'operator' })],
    ];
    persistSessions(new Map(sessions), env);
    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(3);
    expect(restored.map((r) => r.surface).sort()).toEqual(['cli', 'telegram', 'tui']);
  });

  it('drops expired entries on load', () => {
    const future = session({ expiresAt: Date.now() + 60_000 });
    const past = session({
      actorId: 'expired',
      grantedAt: Date.now() - 10 * 60 * 60 * 1000,
      expiresAt: Date.now() - 7 * 60 * 60 * 1000,
    });
    persistSessions(
      new Map<string, Tier3Session>([
        ['tui:local', future],
        ['tui:expired', past],
      ]),
      env,
    );
    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(1);
    expect(restored[0].actorId).toBe('local');
  });

  it('writes file with 0600 permissions', () => {
    persistSessions(new Map([['tui:local', session()]]), env);
    const filePath = getPersistencePath(env);
    const stat = fs.statSync(filePath);
    // 0o600 = owner read+write only
    expect(stat.mode & 0o777).toBe(0o600);
  });

  it('returns empty array when file missing', () => {
    const restored = loadPersistedSessions(env);
    expect(restored).toEqual([]);
  });

  it('returns empty array on corrupt JSON', () => {
    const filePath = getPersistencePath(env);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'not-valid-json{{{');
    const restored = loadPersistedSessions(env);
    expect(restored).toEqual([]);
  });

  it('drops entries with missing/invalid fields silently', () => {
    const filePath = getPersistencePath(env);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const now = Date.now();
    const recentGrant = now - 1_000; // 1s ago — realistic
    fs.writeFileSync(
      filePath,
      JSON.stringify([
        {
          surface: 'tui',
          actorId: 'local',
          tier: 3,
          grantedAt: recentGrant,
          expiresAt: recentGrant + 60_000,
        },
        {
          surface: 'unknown-surface',
          actorId: 'x',
          tier: 3,
          grantedAt: recentGrant,
          expiresAt: recentGrant + 60_000,
        },
        { tier: 2 }, // wrong tier
        null,
        {
          surface: 'tui',
          actorId: '',
          tier: 3,
          grantedAt: recentGrant,
          expiresAt: recentGrant + 60_000,
        }, // empty actor — non-expired so the empty-actor guard fires, not the expiry filter
      ]),
    );
    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(1);
    expect(restored[0].actorId).toBe('local');
  });

  it('honors MEMPHIS_TIER3_PERSIST=0 (skip save)', () => {
    const disabledEnv = { ...env, MEMPHIS_TIER3_PERSIST: '0' };
    persistSessions(new Map([['tui:local', session()]]), disabledEnv);
    const filePath = getPersistencePath(disabledEnv);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it('honors MEMPHIS_TIER3_PERSIST=0 (skip load)', () => {
    persistSessions(new Map([['tui:local', session()]]), env);
    const disabledEnv = { ...env, MEMPHIS_TIER3_PERSIST: '0' };
    const restored = loadPersistedSessions(disabledEnv);
    expect(restored).toEqual([]);
  });

  it('clears persisted file', () => {
    persistSessions(new Map([['tui:local', session()]]), env);
    expect(fs.existsSync(getPersistencePath(env))).toBe(true);
    clearPersistedSessions(env);
    expect(fs.existsSync(getPersistencePath(env))).toBe(false);
  });

  it('atomic write via tmp + rename leaves no orphan tmp file', () => {
    persistSessions(new Map([['tui:local', session()]]), env);
    const filePath = getPersistencePath(env);
    const tmpPath = filePath + '.tmp';
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(tmpPath)).toBe(false);
  });

  it('rejects tampered expiresAt beyond grantedAt + TIER_3_TTL_MS (replay defense)', () => {
    // Hand-crafted state file claiming permanent elevation — bypasses
    // the load-time freshness check (expiresAt > now()) but should be
    // rejected by validateSession's TTL clamp.
    const filePath = getPersistencePath(env);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const grantedAt = Date.now();
    const tampered: Tier3Session = {
      grantId: 'tampered-expiry',
      principal: 'attacker',
      surface: 'tui',
      actorId: 'attacker',
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt,
      // Far-future expiry that would otherwise grant permanent elevation
      expiresAt: grantedAt + TIER_3_TTL_MS + 60_000,
      revocationVersion: 0,
    };
    fs.writeFileSync(filePath, JSON.stringify([tampered]));
    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(0);
  });

  it('rejects tampered grantedAt in the future (clock-skew defense)', () => {
    // Without bounding grantedAt, an attacker could write a future
    // grantedAt so the TTL clamp itself stretches arbitrarily forward.
    // Anything more than 60s ahead of now() is treated as tampering.
    const filePath = getPersistencePath(env);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const farFuture = Date.now() + 3600_000; // 1h ahead = clearly tampered
    const tampered: Tier3Session = {
      grantId: 'tampered-granted-at',
      principal: 'attacker',
      surface: 'tui',
      actorId: 'attacker',
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt: farFuture,
      expiresAt: farFuture + TIER_3_TTL_MS,
      revocationVersion: 0,
    };
    fs.writeFileSync(filePath, JSON.stringify([tampered]));
    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(0);
  });

  it('accepts legitimate session within TTL bounds', () => {
    // Sanity check — the TTL clamp shouldn't reject normal grants.
    const grantedAt = Date.now() - 60_000; // granted 1 min ago
    const legit: Tier3Session = {
      grantId: 'legit-grant',
      principal: 'real-operator',
      surface: 'tui',
      actorId: 'real-operator',
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt,
      expiresAt: grantedAt + TIER_3_TTL_MS, // exactly at the cap
      revocationVersion: 0,
    };
    persistSessions(new Map([['tui:real-operator', legit]]), env);
    const restored = loadPersistedSessions(env);
    expect(restored).toHaveLength(1);
    expect(restored[0].actorId).toBe('real-operator');
  });

  it('symlink defense — unlinks pre-existing tmp before write', () => {
    // Simulate an attacker pre-planting the .tmp path as a symlink to
    // an arbitrary target. After persistSessions(), the symlink should
    // be gone and the canonical file should be a regular file at
    // filePath (target untouched).
    const filePath = getPersistencePath(env);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = filePath + '.tmp';
    const attackerTarget = path.join(tmpDir, 'attacker-decoy.txt');
    fs.writeFileSync(attackerTarget, 'should-not-be-clobbered');
    fs.symlinkSync(attackerTarget, tmpPath);

    persistSessions(new Map([['tui:local', session()]]), env);

    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.lstatSync(filePath).isFile()).toBe(true);
    expect(fs.readFileSync(attackerTarget, 'utf-8')).toBe('should-not-be-clobbered');
  });
});

describe('hydrateFromDisk side effects (P1 #5 follow-up — codex findings)', () => {
  // Hydrate is a module-load side effect. Tests use vi.resetModules() +
  // dynamic import after seeding disk to exercise it cleanly.

  let tmpDir: string;
  let auditPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tier3-hydrate-'));
    auditPath = path.join(tmpDir, 'security-audit.jsonl');
    vi.resetModules();
    // Block 1853 incident guard (2026-05-12) — this suite exercises
    // the real audit path; opt in so writes proceed to the tmpdir.
    process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE = '1';
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.useRealTimers();
    vi.resetModules();
    delete process.env.MEMPHIS_HOME;
    delete process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH;
    delete process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE;
  });

  it('reschedules lifecycle timers for restored sessions', async () => {
    process.env.MEMPHIS_HOME = tmpDir;
    process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH = auditPath;

    const persistMod = await import('../../src/security/tier3-session-persistence.js');
    const grantedAt = Date.now();
    const seed: Tier3Session = {
      grantId: 'seed-hydrate',
      principal: 'hydrate-actor',
      surface: 'tui',
      actorId: 'hydrate-actor',
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt,
      expiresAt: grantedAt + 60_000, // expires in 60s
      revocationVersion: 0,
    };
    persistMod.persistSessions(
      new Map<string, Tier3Session>([['tui:hydrate-actor', seed]]),
      process.env,
    );

    vi.useFakeTimers({ now: grantedAt });

    const tier3Mod = await import('../../src/security/tier3-session.js');
    const events: Tier3LifecycleEvent[] = [];
    const unsubscribe = tier3Mod.subscribeTier3Lifecycle((e) => events.push(e));
    try {
      await vi.advanceTimersByTimeAsync(70_000); // past expiry
      const kinds = events.filter((e) => e.session.actorId === 'hydrate-actor').map((e) => e.kind);
      expect(kinds).toContain('expired');
    } finally {
      unsubscribe();
    }
  });

  it('emits tier3-hydrate audit event per restored session', async () => {
    process.env.MEMPHIS_HOME = tmpDir;
    process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH = auditPath;

    const persistMod = await import('../../src/security/tier3-session-persistence.js');
    const grantedAt = Date.now();
    const seed: Tier3Session = {
      grantId: 'seed-hydrate-audit',
      principal: 'hydrate-actor-audit',
      surface: 'telegram',
      actorId: 'hydrate-actor-audit',
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt,
      expiresAt: grantedAt + 60_000,
      revocationVersion: 0,
    };
    persistMod.persistSessions(
      new Map<string, Tier3Session>([['telegram:hydrate-actor-audit', seed]]),
      process.env,
    );

    // Importing the module triggers hydrateFromDisk side effect.
    await import('../../src/security/tier3-session.js');

    // Audit file should contain a tier3-hydrate entry with source: disk.
    expect(fs.existsSync(auditPath)).toBe(true);
    const lines = fs
      .readFileSync(auditPath, 'utf-8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { action: string; details?: Record<string, unknown> });
    const hydrate = lines.find((l) => l.action === 'tier3-hydrate');
    expect(hydrate).toBeDefined();
    expect(hydrate?.details?.source).toBe('disk');
    expect(hydrate?.details?.actorId).toBe('hydrate-actor-audit');
    expect(hydrate?.details?.surface).toBe('telegram');
  });
});

describe('explicit grant binding and fresh-process revocation (S2.3/V05)', () => {
  let grantDir: string;
  let grantAudit: string;
  let grantEnv: NodeJS.ProcessEnv;

  const grantSession = (overrides: Partial<Tier3Session> = {}): Tier3Session => {
    const surface = overrides.surface ?? 'tui';
    const actorId = overrides.actorId ?? 'alice';
    const now = Date.now();
    return {
      grantId: `grant-${surface}-${actorId}`,
      principal: actorId,
      surface,
      actorId,
      scope: [TIER3_GRANT_SCOPE],
      tier: 3,
      grantedAt: now,
      expiresAt: now + 60_000,
      revocationVersion: 0,
      ...overrides,
    };
  };

  beforeEach(() => {
    grantDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tier3-grant-binding-'));
    grantAudit = path.join(grantDir, 'security-audit.jsonl');
    grantEnv = {
      ...process.env,
      MEMPHIS_HOME: grantDir,
      MEMPHIS_SECURITY_AUDIT_LOG_PATH: grantAudit,
      MEMPHIS_TEST_ALLOW_AUDIT_WRITE: '1',
    };
    process.env.MEMPHIS_HOME = grantDir;
    process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH = grantAudit;
    process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE = '1';
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    delete process.env.MEMPHIS_HOME;
    delete process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH;
    delete process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE;
    fs.rmSync(grantDir, { recursive: true, force: true });
  });

  it('writes a schema-2 envelope with grantId, principal, scope and revocationVersion', () => {
    const grant = grantSession({
      grantId: 'grant-envelope',
      actorId: 'alice',
      principal: 'alice',
      revocationVersion: 4,
    });
    persistTier3PersistenceState(new Map([['tui:alice', grant]]), 4, grantEnv);

    const raw = JSON.parse(fs.readFileSync(getPersistencePath(grantEnv), 'utf-8')) as {
      schemaVersion: number;
      revocationVersion: number;
      sessions: Array<Record<string, unknown>>;
    };
    expect(raw.schemaVersion).toBe(2);
    expect(raw.revocationVersion).toBe(4);
    expect(raw.sessions[0]).toMatchObject({
      grantId: 'grant-envelope',
      principal: 'alice',
      actorId: 'alice',
      scope: [TIER3_GRANT_SCOPE],
      revocationVersion: 4,
    });
    expect(fs.statSync(getPersistencePath(grantEnv)).mode & 0o777).toBe(0o600);
  });

  it('restores only grants bound to the matching surface and actor after a fresh process', async () => {
    const alice = grantSession({
      surface: 'tui',
      actorId: 'alice',
      grantId: 'grant-tui-alice',
    });
    const bob = grantSession({
      surface: 'telegram',
      actorId: 'bob',
      principal: 'bob',
      grantId: 'grant-telegram-bob',
    });
    const expired = grantSession({
      surface: 'http',
      actorId: 'expired',
      principal: 'expired',
      grantId: 'grant-expired',
      grantedAt: Date.now() - 10 * 60 * 60 * 1000,
      expiresAt: Date.now() - 7 * 60 * 60 * 1000,
    });
    persistTier3PersistenceState(
      new Map([
        ['tui:alice', alice],
        ['telegram:bob', bob],
        ['http:expired', expired],
      ]),
      0,
      grantEnv,
    );

    vi.resetModules();
    const fresh = await import('../../src/security/tier3-session.js');

    expect(fresh.getActiveTier3Session('tui', 'alice', grantEnv)).toMatchObject({
      grantId: 'grant-tui-alice',
      principal: 'alice',
      surface: 'tui',
      actorId: 'alice',
      scope: [TIER3_GRANT_SCOPE],
      revocationVersion: 0,
    });
    expect(fresh.getActiveTier3Session('telegram', 'bob', grantEnv)?.grantId).toBe(
      'grant-telegram-bob',
    );
    expect(fresh.getActiveTier3Session('telegram', 'alice', grantEnv)).toBeNull();
    expect(fresh.getActiveTier3Session('tui', 'bob', grantEnv)).toBeNull();
    expect(fresh.getActiveTier3Session('http', 'expired', grantEnv)).toBeNull();
  });

  it('keeps a revoked grant revoked after a fresh process starts', async () => {
    const grant = grantSession({ surface: 'tui', actorId: 'alice', grantId: 'grant-revoke' });
    persistTier3PersistenceState(new Map([['tui:alice', grant]]), 0, grantEnv);

    vi.resetModules();
    const first = await import('../../src/security/tier3-session.js');
    expect(first.getActiveTier3Session('tui', 'alice', grantEnv)).not.toBeNull();
    expect(first.revokeTier3Session('tui', 'alice', 'operator-revoke', grantEnv)).toBe(true);
    expect(first.getActiveTier3Session('tui', 'alice', grantEnv)).toBeNull();
    expect(loadTier3PersistenceState(grantEnv).sessions).toEqual([]);

    vi.resetModules();
    const fresh = await import('../../src/security/tier3-session.js');
    expect(fresh.getActiveTier3Session('tui', 'alice', grantEnv)).toBeNull();
  });

  it('revokeAll increments the revocation epoch and invalidates all grants after restart', async () => {
    const alice = grantSession({ surface: 'tui', actorId: 'alice', grantId: 'grant-a' });
    const bob = grantSession({
      surface: 'telegram',
      actorId: 'bob',
      principal: 'bob',
      grantId: 'grant-b',
    });
    persistTier3PersistenceState(
      new Map([
        ['tui:alice', alice],
        ['telegram:bob', bob],
      ]),
      0,
      grantEnv,
    );

    vi.resetModules();
    const first = await import('../../src/security/tier3-session.js');
    expect(first.getTier3RevocationVersion()).toBe(0);
    expect(first.revokeAllTier3Sessions('operator-logout', grantEnv)).toBe(2);
    expect(first.getTier3RevocationVersion()).toBe(1);
    expect(first.getActiveTier3Session('tui', 'alice', grantEnv)).toBeNull();
    expect(first.getActiveTier3Session('telegram', 'bob', grantEnv)).toBeNull();
    const persisted = loadTier3PersistenceState(grantEnv);
    expect(persisted.revocationVersion).toBe(1);
    expect(persisted.sessions).toEqual([]);

    vi.resetModules();
    const fresh = await import('../../src/security/tier3-session.js');
    expect(fresh.getTier3RevocationVersion()).toBe(1);
    expect(fresh.getActiveTier3Session('tui', 'alice', grantEnv)).toBeNull();
    expect(fresh.getActiveTier3Session('telegram', 'bob', grantEnv)).toBeNull();
    const lines = fs
      .readFileSync(grantAudit, 'utf-8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { action: string; details?: Record<string, unknown> });
    expect(lines.find((line) => line.action === 'tier3-revoke-all')?.details).toMatchObject({
      reason: 'operator-logout',
      revokedCount: 2,
      revocationVersion: 1,
    });
  });

  it('drops sessions issued under an older revocation epoch on load', () => {
    const stale = grantSession({ revocationVersion: 0 });
    persistTier3PersistenceState(new Map([['tui:alice', stale]]), 1, grantEnv);
    expect(loadTier3PersistenceState(grantEnv).sessions).toEqual([]);
  });

  it('rejects unknown schema versions, unknown scopes and unbound v2 entries', () => {
    const filePath = getPersistencePath(grantEnv);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      JSON.stringify({ schemaVersion: 99, revocationVersion: 0, sessions: [] }),
    );
    expect(loadTier3PersistenceState(grantEnv)).toMatchObject({
      revocationVersion: 0,
      sessions: [],
    });

    const unknownScope = {
      ...grantSession({ grantId: 'bad-scope', actorId: 'alice', principal: 'alice' }),
      scope: [TIER3_GRANT_SCOPE, 'tier3:unknown'],
    };
    fs.writeFileSync(
      filePath,
      JSON.stringify({ schemaVersion: 2, revocationVersion: 0, sessions: [unknownScope] }),
    );
    expect(loadTier3PersistenceState(grantEnv).sessions).toEqual([]);

    const unbound = {
      surface: 'tui',
      actorId: 'alice',
      tier: 3,
      grantedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    fs.writeFileSync(
      filePath,
      JSON.stringify({ schemaVersion: 2, revocationVersion: 0, sessions: [unbound] }),
    );
    expect(loadTier3PersistenceState(grantEnv).sessions).toEqual([]);
  });

  it('migrates a legacy schema-1 array without extending original bounds', () => {
    const grantedAt = Date.now() - 1000;
    const expiresAt = grantedAt + 60_000;
    const filePath = getPersistencePath(grantEnv);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      JSON.stringify([{ surface: 'tui', actorId: 'legacy-user', tier: 3, grantedAt, expiresAt }]),
    );
    const state = loadTier3PersistenceState(grantEnv);
    expect(state.migratedFromLegacy).toBe(true);
    expect(state.revocationVersion).toBe(0);
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]).toMatchObject({
      principal: 'legacy-user',
      actorId: 'legacy-user',
      scope: [TIER3_GRANT_SCOPE],
      grantedAt,
      expiresAt,
      revocationVersion: 0,
    });
    expect(state.sessions[0]!.grantId.startsWith('legacy:tui:legacy-user:')).toBe(true);
  });
});
