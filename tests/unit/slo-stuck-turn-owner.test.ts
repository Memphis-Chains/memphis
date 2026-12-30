/**
 * A `running` checkpoint left behind by a dead process is not a turn in
 * flight.
 *
 * Measured 2026-12-27: session tui-6b0c5346 left a `running` row whose
 * owner pid was from a previous boot (updated 2026-11-29). The Rust
 * runtime already knows a row is only evidence of a live turn while its
 * owner is alive (`reclaim_abandoned_turns`), but `readRunningTurns` did
 * not ask — so `p99_turn_duration_ms` failed for 28 days and the
 * 15-minute runtime-watch alerted on it.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readRunningTurns } from '../../src/observability/stuck-turns.js';

interface OwnerRow {
  id: string;
  updatedAt: string;
  ownerPid: number | null;
  ownerBootId: string | null;
  ownerStartTime: number | null;
}

function writeOwnedDatabase(path: string, rows: OwnerRow[]): void {
  const db = new Database(path);
  db.exec(`CREATE TABLE operator_turn_checkpoints (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    status TEXT NOT NULL,
    pending_json TEXT,
    partial_text TEXT,
    partial_truncated INTEGER,
    updated_at TEXT NOT NULL,
    owner_pid INTEGER,
    owner_boot_id TEXT,
    owner_start_time INTEGER
  )`);
  const insert = db.prepare(
    'INSERT INTO operator_turn_checkpoints (id, session_id, status, updated_at, owner_pid, owner_boot_id, owner_start_time) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const row of rows) {
    insert.run(
      row.id,
      'session-a',
      'running',
      row.updatedAt,
      row.ownerPid,
      row.ownerBootId,
      row.ownerStartTime,
    );
  }
  db.close();
}

function selfIdentity(): { bootId: string; startTime: number } {
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return { bootId, startTime: Number(after[19]) };
}

const hasProc = existsSync('/proc/self/stat');

describe.skipIf(!hasProc)('SLO · a dead owner is not a running turn', () => {
  let dir: string;
  let databasePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memphis-stuck-owner-'));
    databasePath = join(dir, 'memphis.db');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('drops a running row whose owner process is dead', () => {
    const child = spawnSync('true');
    const deadPid = child.pid ?? 999999;
    writeOwnedDatabase(databasePath, [
      {
        id: 'a'.repeat(32),
        updatedAt: '2026-11-29T17:34:08Z',
        ownerPid: deadPid,
        ownerBootId: '00000000-0000-0000-0000-000000000000',
        ownerStartTime: 62228932,
      },
    ]);

    const result = readRunningTurns(databasePath, Date.parse('2026-12-27T20:00:00Z'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.turns).toEqual([]);
  });

  it('keeps a running row owned by a live process (this one)', () => {
    const self = selfIdentity();
    writeOwnedDatabase(databasePath, [
      {
        id: 'b'.repeat(32),
        updatedAt: '2026-12-27T19:59:30Z',
        ownerPid: process.pid,
        ownerBootId: self.bootId,
        ownerStartTime: self.startTime,
      },
    ]);

    const result = readRunningTurns(databasePath, Date.parse('2026-12-27T20:00:00Z'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.turns.map((turn) => turn.id)).toEqual(['b'.repeat(32)]);
    expect(result.turns[0].idleMs).toBe(30 * 1000);
  });

  it('treats a row with no recorded owner as abandoned, like the Rust reclaim does', () => {
    writeOwnedDatabase(databasePath, [
      {
        id: 'c'.repeat(32),
        updatedAt: '2026-12-27T19:00:00Z',
        ownerPid: null,
        ownerBootId: null,
        ownerStartTime: null,
      },
    ]);

    const result = readRunningTurns(databasePath, Date.parse('2026-12-27T20:00:00Z'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.turns).toEqual([]);
  });

  it('rejects a pid whose boot id is from a previous boot', () => {
    const self = selfIdentity();
    writeOwnedDatabase(databasePath, [
      {
        id: 'd'.repeat(32),
        updatedAt: '2026-12-27T19:59:30Z',
        ownerPid: process.pid,
        ownerBootId: '00000000-0000-0000-0000-000000000000',
        ownerStartTime: self.startTime,
      },
    ]);

    const result = readRunningTurns(databasePath, Date.parse('2026-12-27T20:00:00Z'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.turns).toEqual([]);
  });
});
