import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSelfModifyRuntimeTools } from '../../src/gateway/tool-executor/domains/self-modify-tools.js';
import { EvolveRequestStore, evolveRequestDigest, validateEvolveRequest } from '../../src/infra/runtime/evolve-request.js';
import { SqliteEvolveSessionRepository } from '../../src/infra/storage/sqlite/repositories/evolve-session-repository.js';

describe('operator-local evolution requests', () => {
  const payload = { intent: 'fixture', files: ['src/a.ts'], changes: { 'src/a.ts': 'export const n = 1;\n' } };
  it('queues without a password or code write and refuses a password in tool input', async () => {
    const db = new Database(':memory:');
    const root = mkdtempSync(join(tmpdir(), 'evolve-queue-'));
    const repo = new SqliteEvolveSessionRepository(db);
    const tool = createSelfModifyRuntimeTools({ evolveSessionRepository: repo, projectRoot: root })[0];
    expect(() => tool.validateInput!({ ...payload, passphrase: 'fixture-secret' })).toThrow('do not send a passphrase');
    const validated = tool.validateInput!(payload);
    const out = await tool.execute(validated, {}) as { status: string; requestId: string; digest: string };
    expect(out.status).toBe('operator-review-required');
    const request = repo.requestStore().get(out.requestId)!;
    expect(request.status).toBe('pending');
    expect(request.digest).toBe(evolveRequestDigest(request.payload));
    expect(request.payload).not.toContain('fixture-secret');
    expect(JSON.parse(request.payload).changes).toEqual(payload.changes);
    db.close();
  });
  it('binds a one-time claim to the exact reviewed bytes and root', () => {
    const db = new Database(':memory:'); const root = mkdtempSync(join(tmpdir(), 'evolve-claim-'));
    const store = new EvolveRequestStore(db); const request = store.create(root, payload);
    expect(() => store.claim(request.id, request.digest, request.payload + ' ', request.root)).toThrow('changed');
    expect(store.get(request.id)?.status).toBe('pending');
    store.claim(request.id, request.digest, request.payload, request.root);
    expect(() => store.claim(request.id, request.digest, request.payload, request.root)).toThrow('claimed');
    store.finish(request.id, request.digest, true, 'synthetic-session');
    expect(store.get(request.id)).toMatchObject({ status: 'prepared', sessionId: 'synthetic-session' });
    db.close();
  });
  it('closes a request whose window ran out on the next read instead of leaving it pending', () => {
    const db = new Database(':memory:');
    const root = mkdtempSync(join(tmpdir(), 'evolve-expire-'));
    const store = new EvolveRequestStore(db);
    const stale = store.create(root, payload);
    const live = store.create(root, payload);
    // Only the clock moves: the stale row is past its window, the live one is inside it.
    db.prepare('UPDATE evolve_requests SET expires_at_ms=? WHERE id=?').run(Date.now() - 60_000, stale.id);
    const listed = store.list();
    expect(listed.find((row) => row.id === stale.id)).toMatchObject({ status: 'expired', note: null });
    expect(listed.find((row) => row.id === live.id)).toMatchObject({ status: 'pending' });
    // A row that left the queue can no longer be claimed, so the closing state is the truth.
    expect(() => store.claim(stale.id, stale.digest, stale.payload, stale.root)).toThrow('changed');
    expect(store.expireStale()).toBe(0);
    db.close();
  });
  it('closes a handled request as superseded with the note saying what landed it', () => {
    const db = new Database(':memory:');
    const root = mkdtempSync(join(tmpdir(), 'evolve-supersede-'));
    const store = new EvolveRequestStore(db);
    const request = store.create(root, payload);
    expect(() => store.supersede(request.id, '   ')).toThrow('note');
    store.supersede(request.id, 'landed in commit d74fab69');
    expect(store.get(request.id)).toMatchObject({
      status: 'superseded', note: 'landed in commit d74fab69',
      // The proposal itself is still on the row: closed, not deleted.
      digest: request.digest, payload: request.payload,
    });
    expect(() => store.supersede(request.id, 'second time')).toThrow('not open');
    db.close();
  });
  it('records the landing note over a row the sweep already marked expired', () => {
    const db = new Database(':memory:');
    const root = mkdtempSync(join(tmpdir(), 'evolve-supersede-expired-'));
    const store = new EvolveRequestStore(db);
    const request = store.create(root, payload);
    db.prepare('UPDATE evolve_requests SET expires_at_ms=? WHERE id=?').run(Date.now() - 60_000, request.id);
    expect(store.list()[0]).toMatchObject({ status: 'expired' });
    store.supersede(request.id, 'landed in commit d74fab69');
    expect(store.get(request.id)).toMatchObject({ status: 'superseded', note: 'landed in commit d74fab69' });
    db.close();
  });
  it('widens a ledger written by an older build without inventing a status', () => {
    const db = new Database(':memory:');
    const root = mkdtempSync(join(tmpdir(), 'evolve-widen-'));
    // The exact schema older builds created: narrow CHECK, no `note`.
    db.exec(`CREATE TABLE evolve_requests (
  id TEXT PRIMARY KEY, root TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','preparing','prepared','failed')),
  created_at TEXT NOT NULL, expires_at_ms INTEGER NOT NULL, session_id TEXT
)`);
    const old = new EvolveRequestStore(new Database(':memory:')).create(root, payload);
    db.prepare('INSERT INTO evolve_requests VALUES (?,?,?,?,?,?,?,?)').run(old.id, old.root, old.payload,
      old.digest, 'pending', old.createdAt, Date.now() - 60_000, null);
    const store = new EvolveRequestStore(db);
    expect(store.get(old.id)).toMatchObject({ payload: old.payload, digest: old.digest, note: null });
    expect(store.list()[0]).toMatchObject({ id: old.id, status: 'expired' });
    db.close();
  });
  it('rejects secrets as a field, unsafe paths, oversized content and mismatched files', () => {
    expect(() => validateEvolveRequest({ ...payload, passphrase: 'no' } as never)).toThrow('fields');
    expect(() => validateEvolveRequest({ intent: 'x', files: ['../secret'], changes: { '../secret': 'x' } })).toThrow('path');
    expect(() => validateEvolveRequest({ intent: 'x', files: ['x'], changes: { x: 'x'.repeat(1_048_577) } })).toThrow('MiB');
    expect(() => validateEvolveRequest({ intent: 'x', files: ['a'], changes: { b: 'x' } })).toThrow('match');
  });
});
