import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  generateSalt,
  hashWithSalt,
  saveOperatorConfig,
} from '../../src/infra/auth/operator-gate.js';
import { getPersistencePath } from '../../src/security/tier3-session-persistence.js';

type Command = { op: string; actor?: string };
type Worker = { process: ChildProcessWithoutNullStreams; send: (cmd: Command) => Promise<unknown> };

let home: string;
let env: NodeJS.ProcessEnv;
let workers: Worker[];

async function worker(): Promise<Worker> {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(new URL('../helpers/tier3-concurrency-worker.mts', import.meta.url)),
    ],
    {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  child.stderr.resume(); // No real credentials; failed fixture is reported by exit status.
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error('Synthetic tier-3 worker terminated');
    return JSON.parse(line.value) as unknown;
  };
  const instance: Worker = {
    process: child,
    send: async (cmd) => {
      child.stdin.write(JSON.stringify(cmd) + '\n');
      return next();
    },
  };
  workers.push(instance);
  // A restricted subprocess spawn must fail the test, not silently pass.
  const ready = await Promise.race([
    next(),
    new Promise((_, reject) => child.once('error', reject)),
  ]);
  expect(ready).toEqual({ ready: true });
  return instance;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tier3-cross-process-'));
  env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    MEMPHIS_HOME: home,
    MEMPHIS_DATA_DIR: home,
    DATABASE_URL: 'file:' + path.join(home, 'runtime.sqlite'),
    NODE_ENV: 'test',
    MEMPHIS_TEST_ALLOW_AUDIT_WRITE: '1',
    MEMPHIS_SECURITY_AUDIT_LOG_PATH: path.join(home, 'audit.jsonl'),
  };
  workers = [];
  const salt = generateSalt();
  saveOperatorConfig(
    {
      schemaVersion: 1,
      salt,
      passphraseHash: hashWithSalt('fixture-only-passphrase', salt),
      recoveryHash: hashWithSalt('fixture-only-answer', salt),
      recoveryQuestionHint: 'Fixture?',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    env,
  );
});

afterEach(async () => {
  await Promise.all(
    workers.map(
      ({ process: child }) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
            resolve();
            return;
          }
          child.once('exit', () => resolve());
          child.stdin.end();
          child.kill();
        }),
    ),
  );
  fs.rmSync(home, { recursive: true, force: true });
});

describe('tier-3 durable authority across actual processes', () => {
  it('observes single revocation and cannot resurrect the revoked grant on a stale write', async () => {
    const a = await worker();
    expect(await a.send({ op: 'grant' })).toMatchObject({ ok: true });
    expect(await a.send({ op: 'grant', actor: 'charlie' })).toMatchObject({ ok: true });
    const b = await worker();
    expect(await b.send({ op: 'read' })).toMatchObject({ actorId: 'alice' });
    expect(await b.send({ op: 'revoke' })).toBe(true);
    // A held alice in memory before B committed. It writes another grant
    // WITHOUT first consulting the public read API.
    expect(await a.send({ op: 'grant', actor: 'bob' })).toMatchObject({ ok: true });
    expect(await a.send({ op: 'read' })).toBeNull();
    expect(await b.send({ op: 'read' })).toBeNull();
    expect(await b.send({ op: 'read', actor: 'bob' })).toMatchObject({ actorId: 'bob' });
    expect(await b.send({ op: 'read', actor: 'charlie' })).toMatchObject({ actorId: 'charlie' });
  }, 20_000);

  it('an old process denies grants after global revocation and new grants use new epoch', async () => {
    const a = await worker();
    expect(await a.send({ op: 'grant' })).toMatchObject({
      ok: true,
      session: { revocationVersion: 0 },
    });
    const b = await worker();
    expect(await b.send({ op: 'revoke-all' })).toBe(1);
    expect(await a.send({ op: 'read' })).toBeNull();
    expect(await a.send({ op: 'list' })).toEqual([]);
    expect(await a.send({ op: 'grant', actor: 'bob' })).toMatchObject({
      ok: true,
      session: { revocationVersion: 1 },
    });
    expect(await b.send({ op: 'read', actor: 'bob' })).toMatchObject({ revocationVersion: 1 });
    expect(await b.send({ op: 'read' })).toBeNull();
  }, 20_000);

  it('serializes competing writes or denies contention, without losing either confirmed grant', async () => {
    const a = await worker();
    const b = await worker();
    const results = await Promise.all([
      a.send({ op: 'grant', actor: 'alice' }),
      b.send({ op: 'grant', actor: 'bob' }),
    ]);
    const active = (await a.send({ op: 'list' })) as Array<{ actorId: string }>;
    const confirmed = results.flatMap((result, i) =>
      (result as { ok?: boolean }).ok ? [i === 0 ? 'alice' : 'bob'] : [],
    );
    expect(confirmed.length).toBeGreaterThan(0);
    expect(active.map((session) => session.actorId).sort()).toEqual(confirmed.sort());
    for (const result of results) {
      if (!(result as { ok?: boolean }).ok)
        expect(result).toMatchObject({ reason: 'persistence-unavailable' });
    }
  }, 20_000);

  it('denies cached grants when corrupt or failed persistence is observed; no success or destructive repair', async () => {
    const a = await worker();
    expect(await a.send({ op: 'grant' })).toMatchObject({ ok: true });
    const b = await worker();
    const file = getPersistencePath(env);
    const original = fs.readFileSync(file, 'utf8');
    // Directory at the temp target causes deterministic write failure
    // even if the test executor runs as root.
    fs.mkdirSync(file + '.tmp');
    expect(await b.send({ op: 'revoke-all' })).toMatchObject({
      error: expect.stringContaining('not confirmed'),
    });
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(await a.send({ op: 'read' })).toBeNull();
    expect(await a.send({ op: 'grant', actor: 'bob' })).toMatchObject({
      ok: false,
      reason: 'persistence-unavailable',
    });
    // The failed writer intentionally retains the lock. Remove only the
    // synthetic lock to test corrupt-data handling independently.
    fs.rmdirSync(file + '.lock');
    fs.rmdirSync(file + '.tmp');
    fs.writeFileSync(file, 'corrupt synthetic state');
    expect(await a.send({ op: 'read' })).toBeNull();
    expect(await b.send({ op: 'grant' })).toMatchObject({
      ok: false,
      reason: 'persistence-unavailable',
    });
    expect(fs.readFileSync(file, 'utf8')).toBe('corrupt synthetic state');
    const audit = fs
      .readFileSync(path.join(home, 'audit.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as { action: string; status: string; details?: { actorId?: string } },
      );
    expect(
      audit.some((event) => event.action === 'tier3-revoke-all' && event.status === 'allowed'),
    ).toBe(false);
    expect(
      audit.some(
        (event) =>
          event.action === 'tier3-grant' &&
          event.status === 'allowed' &&
          event.details?.actorId === 'bob',
      ),
    ).toBe(false);
  }, 20_000);
});
