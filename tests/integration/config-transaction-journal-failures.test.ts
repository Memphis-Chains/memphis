import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fault = vi.hoisted(() => ({
  armed: false,
  failOn: '' as '' | 'insert' | 'update',
  hits: 0,
}));

/**
 * Simulated disk-full for the SQLite configuration journal (journal.sqlite).
 * `PRAGMA max_page_count` is not persistent across connections, so the fault
 * is injected at the statement boundary with SQLite's own SQLITE_FULL code.
 */
vi.mock('better-sqlite3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('better-sqlite3')>();
  const Real = actual.default;
  function FaultInjectingDatabase(...args: ConstructorParameters<typeof Real>) {
    const db = new Real(...args);
    const originalPrepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      const statement = originalPrepare(sql);
      const lower = String(sql).toLowerCase();
      const originalRun = statement.run.bind(statement);
      statement.run = ((...params: unknown[]) => {
        const failInsert = fault.failOn === 'insert' && lower.includes('insert into transactions');
        const failUpdate =
          fault.failOn === 'update' &&
          lower.includes("update transactions set status = 'committed'");
        if (fault.armed && (failInsert || failUpdate)) {
          fault.hits += 1;
          const error = new Error('database or disk is full (simulated SQLITE_FULL)') as Error & {
            code?: string;
          };
          error.code = 'SQLITE_FULL';
          throw error;
        }
        return originalRun(...params);
      }) as typeof statement.run;
      return statement;
    }) as typeof db.prepare;
    return db;
  }
  return { ...actual, default: FaultInjectingDatabase };
});

import {
  commitConfigurationTransaction,
  configurationFileHash,
  recoverConfigurationTransaction,
} from '../../src/infra/config/config-transaction.js';
import { createIsolatedTestRuntime } from '../helpers/isolated-runtime.js';

const roots: string[] = [];

afterEach(() => {
  fault.armed = false;
  fault.failOn = '';
  fault.hits = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('SQLite configuration journal storage failure', () => {
  it('keeps every target byte-identical when the journal cannot persist the prepared intent', () => {
    const f = createIsolatedTestRuntime(process.env, resolve('.'));
    roots.push(f.root);
    const a = join(f.root, 'target-a.env');
    const b = join(f.root, 'target-b.cfg');
    writeFileSync(a, 'A=old\n', { mode: 0o600 });
    writeFileSync(b, 'B=old\n', { mode: 0o600 });
    const journal = join(f.root, 'transaction-control');
    const updates = [
      { path: a, content: 'A=new\n', expectedHash: configurationFileHash(a) },
      { path: b, content: 'B=new\n', expectedHash: configurationFileHash(b) },
    ];

    fault.armed = true;
    fault.failOn = 'insert';
    expect(() => commitConfigurationTransaction(journal, updates)).toThrow(
      /database or disk is full/,
    );
    expect(fault.hits).toBe(1);

    // The rolled-back intent left no prepared row and no published target.
    expect(readFileSync(a, 'utf8')).toBe('A=old\n');
    expect(readFileSync(b, 'utf8')).toBe('B=old\n');
    expect(recoverConfigurationTransaction(journal)).toBe(false);

    // Space is available again: the same transaction commits and recovers cleanly.
    fault.armed = false;
    commitConfigurationTransaction(journal, updates);
    expect(readFileSync(a, 'utf8')).toBe('A=new\n');
    expect(readFileSync(b, 'utf8')).toBe('B=new\n');
    expect(recoverConfigurationTransaction(journal)).toBe(false);
  });

  it('rolls forward when the journal cannot record the committed status after publication', () => {
    const f = createIsolatedTestRuntime(process.env, resolve('.'));
    roots.push(f.root);
    const a = join(f.root, 'target-a.env');
    writeFileSync(a, 'A=old\n', { mode: 0o600 });
    const journal = join(f.root, 'transaction-control');
    const updates = [{ path: a, content: 'A=new\n', expectedHash: configurationFileHash(a) }];

    fault.armed = true;
    fault.failOn = 'update';
    expect(() => commitConfigurationTransaction(journal, updates)).toThrow(
      /database or disk is full/,
    );
    expect(fault.hits).toBe(1);

    // The files were published before the failed status update; the durable
    // prepared intent survives, so the next process can roll it forward.
    expect(readFileSync(a, 'utf8')).toBe('A=new\n');
    fault.armed = false;
    expect(recoverConfigurationTransaction(journal)).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('A=new\n');
    expect(recoverConfigurationTransaction(journal)).toBe(false);
  });
});
