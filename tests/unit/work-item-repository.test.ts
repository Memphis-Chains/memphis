import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createSqliteClient, runMigrations } from '../../src/infra/storage/sqlite/client.js';
import { SqliteWorkItemRepository } from '../../src/infra/storage/sqlite/repositories/work-item-repository.js';
import { SqliteWorkerSessionRepository } from '../../src/infra/storage/sqlite/repositories/worker-session-repository.js';

const SCOPE = ['task:chat.generate'];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'memphis-work-items-atomic-'));
  const dbPath = join(dir, 'runtime.db');
  const db = createSqliteClient(`file:${dbPath}`);
  onTestFinished(() => db.close());
  runMigrations(db);
  const sessions = new SqliteWorkerSessionRepository(db);
  const repo = new SqliteWorkItemRepository(db);
  const sessionA = sessions.create({
    workerId: 'worker-a',
    capabilityScope: SCOPE,
    expiresAtMs: Date.now() + 60_000,
  });
  const sessionB = sessions.create({
    workerId: 'worker-b',
    capabilityScope: SCOPE,
    expiresAtMs: Date.now() + 60_000,
  });
  return { dbPath, db, repo, sessionA, sessionB };
}

describe('work item lease atomicity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leases a pending item exactly once across two independent connections', () => {
    const { dbPath, repo, sessionA, sessionB } = setup();
    const db2 = createSqliteClient(`file:${dbPath}`);
    onTestFinished(() => db2.close());
    const repo2 = new SqliteWorkItemRepository(db2);

    repo.enqueue({ type: 'chat.generate', capabilityScope: SCOPE, payload: {} });

    const first = repo.leaseNext({
      workerSessionId: sessionA.sessionId,
      capabilityScope: SCOPE,
      leaseExpiresAtMs: 1_000_000_000_000,
      nowMs: 1_000,
    });
    expect(first).toMatchObject({
      status: 'leased',
      leaseSessionId: sessionA.sessionId,
      attempts: 1,
    });

    // The second connection sees the claim (WAL truth) and gets nothing.
    const second = repo2.leaseNext({
      workerSessionId: sessionB.sessionId,
      capabilityScope: SCOPE,
      leaseExpiresAtMs: 1_000_000_000_000,
      nowMs: 1_000,
    });
    expect(second).toBeNull();
  });

  it('re-claims an expired lease and rejects the stale owner afterwards', () => {
    const { repo, sessionA, sessionB } = setup();
    const enqueued = repo.enqueue({ type: 'chat.generate', capabilityScope: SCOPE, payload: {} });

    const leaseA = repo.leaseNext({
      workerSessionId: sessionA.sessionId,
      capabilityScope: SCOPE,
      leaseExpiresAtMs: 5_000,
      nowMs: 1_000,
    });
    expect(leaseA).toMatchObject({ leaseSessionId: sessionA.sessionId, attempts: 1 });

    // Before the lease expires nobody else can take the item.
    expect(
      repo.leaseNext({
        workerSessionId: sessionB.sessionId,
        capabilityScope: SCOPE,
        leaseExpiresAtMs: 9_000,
        nowMs: 4_999,
      }),
    ).toBeNull();

    // Expiry itself fences A, even before B makes another poll.
    vi.spyOn(Date, 'now').mockReturnValue(5_000);
    expect(repo.acknowledgeLease(enqueued.workId, sessionA.sessionId, 30_000)).toBeNull();
    expect(repo.heartbeat(enqueued.workId, sessionA.sessionId, 30_000)).toBeNull();
    expect(
      repo.complete({
        workId: enqueued.workId,
        workerSessionId: sessionA.sessionId,
        status: 'completed',
      }),
    ).toBeNull();

    // At expiry the item is requeued and claimed by B with the next attempt.
    const leaseB = repo.leaseNext({
      workerSessionId: sessionB.sessionId,
      capabilityScope: SCOPE,
      leaseExpiresAtMs: 20_000,
      nowMs: 5_000,
    });
    expect(leaseB).toMatchObject({ leaseSessionId: sessionB.sessionId, attempts: 2 });

    // Stale owner A is fenced out of ack, heartbeat and completion.
    expect(repo.acknowledgeLease(enqueued.workId, sessionA.sessionId, 30_000)).toBeNull();
    expect(repo.heartbeat(enqueued.workId, sessionA.sessionId, 30_000)).toBeNull();
    expect(
      repo.complete({
        workId: enqueued.workId,
        workerSessionId: sessionA.sessionId,
        status: 'completed',
        result: { by: 'stale-owner' },
      }),
    ).toBeNull();
    expect(repo.getById(enqueued.workId)).toMatchObject({
      status: 'leased',
      leaseSessionId: sessionB.sessionId,
      attempts: 2,
    });

    // The current owner still can, and only once.
    expect(repo.heartbeat(enqueued.workId, sessionB.sessionId, 60_000)).toMatchObject({
      leaseSessionId: sessionB.sessionId,
    });
    const completed = repo.complete({
      workId: enqueued.workId,
      workerSessionId: sessionB.sessionId,
      status: 'completed',
      result: { ok: true },
    });
    expect(completed).toMatchObject({ status: 'completed', result: { ok: true } });
    expect(
      repo.complete({
        workId: enqueued.workId,
        workerSessionId: sessionB.sessionId,
        status: 'failed',
      }),
    ).toBeNull();
  });

  it('returns the updated row for the current lease owner', () => {
    const { repo, sessionA } = setup();
    const enqueued = repo.enqueue({ type: 'chat.generate', capabilityScope: SCOPE, payload: {} });
    repo.leaseNext({
      workerSessionId: sessionA.sessionId,
      capabilityScope: SCOPE,
      leaseExpiresAtMs: Date.now() + 30_000,
      nowMs: Date.now(),
    });
    expect(
      repo.acknowledgeLease(enqueued.workId, sessionA.sessionId, Date.now() + 60_000),
    ).toMatchObject({
      leaseSessionId: sessionA.sessionId,
    });
    expect(repo.heartbeat(enqueued.workId, sessionA.sessionId, Date.now() + 60_000)).toMatchObject({
      leaseSessionId: sessionA.sessionId,
    });
  });
});
