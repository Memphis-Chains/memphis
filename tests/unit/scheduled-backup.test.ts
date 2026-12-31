import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecoverySourcesChanged } from '../../src/infra/backup/source-change.js';
import {
  __resetScheduledBackupForTests,
  getScheduledBackupState,
  MIN_BACKUP_INTERVAL_MS,
  startScheduledBackupLoop,
} from '../../src/infra/runtime/scheduled-backup.js';

describe('scheduled backup loop (Phase 1.2 production sprint)', () => {
  beforeEach(() => {
    __resetScheduledBackupForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetScheduledBackupForTests();
  });

  it('discards a changing snapshot, waits, then drills and cleans exactly once', async () => {
    const createBackupFn = vi
      .fn()
      .mockRejectedValueOnce(new RecoverySourcesChanged())
      .mockResolvedValueOnce({ backupPath: '/tmp/fresh', file: 'fresh', size: 12 });
    const drillFn = vi.fn(async () => {});
    const cleanFn = vi.fn(async () => {});
    const job = startScheduledBackupLoop({
      schedule: 'cron',
      rawEnv: {},
      createBackupFn,
      drillFn,
      cleanFn,
    });
    const run = job.tickNow({ forceDrill: true });
    await vi.advanceTimersByTimeAsync(4999);
    expect(createBackupFn).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toMatchObject({ totalSuccess: 1, totalFailures: 0, lastDrillOk: true });
    expect(createBackupFn).toHaveBeenCalledTimes(2);
    expect(drillFn).toHaveBeenCalledOnce();
    expect(cleanFn).toHaveBeenCalledOnce();
    job.stop();
  });

  it.each([
    [new RecoverySourcesChanged(), 2],
    [new Error('other failure'), 1],
  ] as const)('bounds the retry and reports the final failure for %s', async (error, expected) => {
    const createBackupFn = vi.fn().mockRejectedValue(error);
    const job = startScheduledBackupLoop({ schedule: 'cron', rawEnv: {}, createBackupFn });
    const run = job.tickNow();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await run).lastError).toBe(error.message);
    expect(createBackupFn).toHaveBeenCalledTimes(expected);
    job.stop();
  });

  it('retains success and drill evidence across restart for a cron schedule without an interval timer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'backup-state-'));
    const rawEnv = { MEMPHIS_DATA_DIR: root };
    try {
      const directory = join(root, 'config', 'scheduler');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'tasks.json'),
        JSON.stringify([{ enabled: true, command: { type: 'builtin', job: 'scheduled-backup' } }]),
      );
      const createBackupFn = vi.fn(async () => ({
        backupPath: '/tmp/synthetic.tar.gz',
        file: 'synthetic.tar.gz',
        size: 12,
      }));
      const handle = startScheduledBackupLoop({
        rawEnv,
        schedule: 'cron',
        createBackupFn,
        drillFn: async () => {},
        cleanFn: async () => {},
      });
      await handle.tickNow({ forceDrill: true });
      handle.stop();
      __resetScheduledBackupForTests();
      const snapshot = getScheduledBackupState(rawEnv);
      expect(snapshot.state.enabled).toBe(true);
      expect(snapshot.state.totalSuccess).toBe(1);
      expect(snapshot.state.lastDrillOk).toBe(true);
      expect(snapshot.state.lastSuccessFile).toBe('synthetic.tar.gz');
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(createBackupFn).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does NOT start when MEMPHIS_BACKUP_INTERVAL_MS unset (operator opt-in only)', () => {
    const createBackupFn = vi.fn(async () => ({
      backupPath: '/tmp/x.tar.gz',
      file: 'x.tar.gz',
      size: 100,
    }));
    const handle = startScheduledBackupLoop({
      rawEnv: {} as NodeJS.ProcessEnv,
      createBackupFn,
    });
    vi.advanceTimersByTime(60_000);
    expect(createBackupFn).not.toHaveBeenCalled();
    expect(handle.state().enabled).toBe(false);
  });

  it('refuses intervals below the floor (5 min)', () => {
    const createBackupFn = vi.fn(async () => ({
      backupPath: '/tmp/x.tar.gz',
      file: 'x.tar.gz',
      size: 100,
    }));
    startScheduledBackupLoop({
      rawEnv: { MEMPHIS_BACKUP_INTERVAL_MS: '1000' } as NodeJS.ProcessEnv,
      createBackupFn,
    });
    vi.advanceTimersByTime(60_000);
    expect(createBackupFn).not.toHaveBeenCalled();
  });

  it('runs backup at the configured interval and records success', async () => {
    const createBackupFn = vi.fn(async () => ({
      backupPath: '/tmp/x.tar.gz',
      file: 'x.tar.gz',
      size: 1024,
    }));
    const cleanFn = vi.fn(async () => {});
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
      } as NodeJS.ProcessEnv,
      createBackupFn,
      cleanFn,
      drillFn: async () => {},
    });
    await handle.tickNow();
    const s = handle.state();
    expect(s.totalSuccess).toBe(1);
    expect(s.lastSuccessFile).toBe('x.tar.gz');
    expect(s.lastSuccessSizeBytes).toBe(1024);
    expect(cleanFn).toHaveBeenCalledOnce();
    handle.stop();
  });

  it('restore-drill runs every Nth tick and records outcome', async () => {
    const drillFn = vi.fn(async () => {});
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
        MEMPHIS_BACKUP_DRILL_EVERY_N: '3',
      } as NodeJS.ProcessEnv,
      createBackupFn: async () => ({
        backupPath: '/tmp/x.tar.gz',
        file: 'x.tar.gz',
        size: 100,
      }),
      cleanFn: async () => {},
      drillFn,
    });
    await handle.tickNow(); // 1
    await handle.tickNow(); // 2
    expect(drillFn).not.toHaveBeenCalled();
    await handle.tickNow(); // 3 → drill fires
    expect(drillFn).toHaveBeenCalledOnce();
    expect(handle.state().totalDrills).toBe(1);
    expect(handle.state().lastDrillOk).toBe(true);
  });

  it('failed restore-drill is recorded and alerts (lastDrillOk=false)', async () => {
    const cleanFn = vi.fn(async () => {});
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
        MEMPHIS_BACKUP_DRILL_EVERY_N: '1',
      } as NodeJS.ProcessEnv,
      createBackupFn: async () => ({
        backupPath: '/tmp/x.tar.gz',
        file: 'x.tar.gz',
        size: 100,
      }),
      cleanFn,
      drillFn: async () => {
        throw new Error('archive corrupt');
      },
    });
    await handle.tickNow();
    const s = handle.state();
    expect(s.totalSuccess).toBe(1);
    expect(s.lastDrillOk).toBe(false);
    expect(s.lastDrillError).toMatch(/archive corrupt/);
    // The retention is a BOUND, not a latch: the cleaner still runs, and it
    // runs with the window PLUS ONE — the failed drill buys exactly one
    // extra recovery candidate and never freezes the retention.
    expect(cleanFn).toHaveBeenCalledOnce();
    expect(cleanFn).toHaveBeenCalledWith({ keep: 8 });
  });

  it('the retention keeps the window plus ONE candidate after a failed drill, whatever the drill does', async () => {
    const cleanFn = vi.fn(async () => {});
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
        MEMPHIS_BACKUP_DRILL_EVERY_N: '1',
        MEMPHIS_BACKUP_KEEP: '3',
      } as NodeJS.ProcessEnv,
      createBackupFn: async () => ({
        backupPath: '/tmp/x.tar.gz',
        file: 'x.tar.gz',
        size: 100,
      }),
      cleanFn,
      drillFn: async () => {
        throw new Error('archive corrupt');
      },
    });
    // Three consecutive failures. The retention must NOT creep: the archives
    // on disk are bounded by keep + 1, not by how long the drill has been
    // failing. MEASURED 2026-11-25 on this host: the drill had failed for
    // three days and the old latch had stopped the cleaner entirely, so
    // the scheduled archives grew by one 182 MB archive a day.
    await handle.tickNow();
    await handle.tickNow();
    await handle.tickNow();
    expect(cleanFn).toHaveBeenCalledTimes(3);
    for (const call of cleanFn.mock.calls) {
      expect(call[0]).toEqual({ keep: 4 });
    }
  });

  it('the retention is the plain window when the drill succeeded', async () => {
    const cleanFn = vi.fn(async () => {});
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
        MEMPHIS_BACKUP_DRILL_EVERY_N: '1',
        MEMPHIS_BACKUP_KEEP: '5',
      } as NodeJS.ProcessEnv,
      createBackupFn: async () => ({
        backupPath: '/tmp/x.tar.gz',
        file: 'x.tar.gz',
        size: 100,
      }),
      cleanFn,
      drillFn: async () => {},
    });
    await handle.tickNow();
    expect(cleanFn).toHaveBeenCalledOnce();
    expect(cleanFn).toHaveBeenCalledWith({ keep: 5 });
  });

  it('records failure on createBackup throw', async () => {
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
      } as NodeJS.ProcessEnv,
      createBackupFn: async () => {
        throw new Error('disk full');
      },
      cleanFn: async () => {},
    });
    await handle.tickNow();
    const s = handle.state();
    expect(s.totalFailures).toBe(1);
    expect(s.lastError).toMatch(/disk full/);
    expect(s.lastErrorAt).toBeTruthy();
  });

  it('overlap guard: skips a tick when prior is still running', async () => {
    let resolveFirst: (() => void) | null = null;
    const createBackupFn = vi.fn(async () => {
      if (!resolveFirst) {
        await new Promise<void>((r) => {
          resolveFirst = r;
        });
      }
      return { backupPath: '/tmp/x.tar.gz', file: 'x.tar.gz', size: 100 };
    });
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
      } as NodeJS.ProcessEnv,
      createBackupFn,
      cleanFn: async () => {},
      drillFn: async () => {},
    });
    // Fire a tick that hangs
    const hung = handle.tickNow();
    // Try to fire another tick — should be skipped
    const skipped = await handle.tickNow();
    expect(skipped.totalSuccess).toBe(0);
    // Release the hung tick
    resolveFirst?.();
    await hung;
    expect(handle.state().totalSuccess).toBe(1);
  });

  it('getScheduledBackupState reports staleness based on age vs threshold', async () => {
    const handle = startScheduledBackupLoop({
      rawEnv: {
        MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
        MEMPHIS_BACKUP_STALE_ALERT_MS: '1', // anything is stale
      } as NodeJS.ProcessEnv,
      createBackupFn: async () => ({
        backupPath: '/tmp/x.tar.gz',
        file: 'x.tar.gz',
        size: 100,
      }),
      cleanFn: async () => {},
      drillFn: async () => {},
    });
    await handle.tickNow();
    // Use real time briefly to ensure age > 1ms
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 5));
    const report = getScheduledBackupState({
      MEMPHIS_BACKUP_INTERVAL_MS: String(MIN_BACKUP_INTERVAL_MS),
      MEMPHIS_BACKUP_STALE_ALERT_MS: '1',
    } as NodeJS.ProcessEnv);
    expect(report.isStale).toBe(true);
    expect(report.ageMs).toBeGreaterThan(0);
    handle.stop();
  });
});
