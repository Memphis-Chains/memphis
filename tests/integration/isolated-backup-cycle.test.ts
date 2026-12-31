import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';

import * as gate from '../../src/infra/auth/operator-gate.js';
import {
  captureRecoveryWatermark,
  compareRecoveryWatermarks,
  hashRegularFileBounded,
} from '../../src/infra/backup/recovery-format.js';
import * as tar from '../../src/infra/cli/commands/backup-tar.js';
import {
  handleBackupCommand,
  cleanBackups,
  createBackup,
  restoreBackupInto,
  restoreBackup,
} from '../../src/infra/cli/commands/backup.js';
import { createCliContext } from '../../src/infra/cli/context.js';
import { parseCommand } from '../../src/infra/cli/parser.js';
import {
  startScheduledBackupLoop,
  getScheduledBackupState,
  __resetScheduledBackupForTests,
} from '../../src/infra/runtime/scheduled-backup.js';
import { appendBlock, verifyChainIntegrity } from '../../src/infra/storage/chain-adapter.js';
import { writeCredentialPackageFixture } from '../helpers/credential-package-fixture.js';

let root: string, data: string, into: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'memphis-cycle-'));
  data = join(root, 'local');
  into = join(root, 'isolated');
  mkdirSync(data, { mode: 0o700 });
});
afterEach(() => {
  vi.restoreAllMocks();
  __resetScheduledBackupForTests();
  rmSync(root, { recursive: true, force: true });
});

it('archives a WAL case index while the live writer checkpoints a later row', async () => {
  await appendBlock('journal', { type: 'journal', content: 'fixture' }, { MEMPHIS_DATA_DIR: data });
  const index = new Database(join(data, 'case-index.sqlite'));
  try {
    index.exec('PRAGMA journal_mode=WAL; CREATE TABLE cases(id); INSERT INTO cases VALUES(1)');
    const archive = tar.tarCreateArchive;
    vi.spyOn(tar, 'tarCreateArchive').mockImplementationOnce(async (...args) => {
      index.exec('INSERT INTO cases VALUES(2); PRAGMA wal_checkpoint(TRUNCATE)');
      return archive(...args);
    });
    const backup = await createBackup({ memphisRoot: data, showProgress: false });
    const restored = await restoreBackupInto({ memphisRoot: data, file: backup.backupPath, into });
    const path = join(restored.dataDir, 'case-index.sqlite');
    const coverage = JSON.parse(readFileSync(backup.backupPath + '.coverage.json', 'utf8'));
    expect(coverage.projections.caseIndex).toMatchObject(hashRegularFileBounded(path));
    const copy = new Database(path, { readonly: true });
    try {
      expect(copy.prepare('SELECT * FROM cases').all()).toEqual([{ id: 1 }]);
      expect(index.prepare('SELECT * FROM cases').all()).toHaveLength(2);
    } finally {
      copy.close();
    }
  } finally {
    index.close();
  }
});

it('rejects a changed embedding during archive creation even with a staged case index', async () => {
  const index = new Database(join(data, 'case-index.sqlite'));
  index.exec('CREATE TABLE cases(id)');
  index.close();
  const archive = tar.tarCreateArchive;
  vi.spyOn(tar, 'tarCreateArchive').mockImplementationOnce(async (...args) => {
    writeFileSync(join(data, 'embed-index.json'), '{}');
    return archive(...args);
  });
  await expect(createBackup({ memphisRoot: data, showProgress: false })).rejects.toThrow(
    'Recovery sources changed',
  );
});

it('recovers committed WAL and memory into a new tree, independently of live database paths', async () => {
  const env = { MEMPHIS_DATA_DIR: data };
  await appendBlock('journal', { type: 'journal', content: 'Zażółć gęślą jaźń こんにちは' }, env);
  const dbPath = join(root, 'history.db');
  const db = new Database(dbPath);
  const local = new Database(join(data, 'memphis.db'));
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE sessions(id); INSERT INTO sessions VALUES (42)');
    local.exec('CREATE TABLE memory(id); INSERT INTO memory VALUES (11)');
    const backup = await createBackup({
      memphisRoot: data,
      databasePath: dbPath,
      showProgress: false,
    });
    db.exec('INSERT INTO sessions VALUES(43)');
    const result = await restoreBackupInto({ memphisRoot: data, file: backup.backupPath, into });
    expect(existsSync(join(result.dataDir, 'state/chain-locks'))).toBe(false);
    expect(result.evidence.databasesChecked).toBe(2);
    expect(result.evidence.blocksChecked).toBe(1);
    const archive = new Database(join(result.dataDir, 'runtime/history.db'), { readonly: true });
    try {
      expect(archive.prepare('select * from sessions').all()).toEqual([{ id: 42 }]);
    } finally {
      archive.close();
    }
    expect(db.prepare('select * from sessions').all()).toHaveLength(2);
    expect(
      await verifyChainIntegrity('journal', { MEMPHIS_DATA_DIR: result.dataDir }),
    ).toMatchObject({ ok: true, blockCount: 1 });
    expect(
      JSON.parse(readFileSync(backup.backupPath + '.coverage.json', 'utf8')).sqlite,
    ).toHaveLength(2);
    await expect(
      restoreBackupInto({ memphisRoot: data, file: backup.backupPath, into }),
    ).rejects.toThrow();
  } finally {
    db.close();
    local.close();
  }
});
it('refuses active roots, linked destinations and damaged copies without replacing output', async () => {
  writeFileSync(join(data, 'marker'), 'unchanged');
  const backup = await createBackup({ memphisRoot: data, showProgress: false });
  const attempt = (dest: string) =>
    restoreBackupInto({ memphisRoot: data, file: backup.backupPath, into: dest });
  await expect(attempt(join(data, 'new'))).rejects.toThrow();
  symlinkSync(data, join(root, 'alias'));
  await expect(attempt(join(root, 'alias', 'new'))).rejects.toThrow();
  writeFileSync(backup.backupPath + '.sha256', '0'.repeat(64));
  await expect(attempt(into)).rejects.toThrow();
  expect(existsSync(into)).toBe(false);
  expect(readFileSync(join(data, 'marker'), 'utf8')).toBe('unchanged');
});
it('checks the archive paired to a credential package after operator authorization', async () => {
  const pkg = join(root, 'credentials');
  const login = vi.spyOn(gate, 'requireOperatorAuth').mockResolvedValue(false);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const cli = (...params: string[]) => {
    const argv = ['node', 'memphis', 'backup', ...params, '--json'];
    return handleBackupCommand(createCliContext(argv, parseCommand(argv)));
  };
  try {
    await expect(cli('export-credentials', pkg)).rejects.toThrow('authentication failed');
    expect(existsSync(pkg)).toBe(false);
    login.mockResolvedValue(true);
    const fixture = writeCredentialPackageFixture(data);
    for (const [key, value] of Object.entries(fixture.rawEnv)) vi.stubEnv(key, value);
    vi.stubEnv('MEMPHIS_SECURITY_AUDIT_LOG_PATH', join(root, 'audit.jsonl'));
    await expect(cli('export-credentials', join(data, 'unsafe'))).rejects.toThrow('isolated');
    const original = await createBackup({ memphisRoot: data, showProgress: false });
    expect(await cli('export-credentials', pkg, '--file', original.file)).toBe(true);
    expect(existsSync(original.backupPath + '.retain')).toBe(true);
    expect(await cli('verify-credentials', pkg, '--file', original.file)).toBe(true);
    writeFileSync(join(data, 'changed'), 'different');
    const other = await createBackup({ memphisRoot: data, showProgress: false });
    await expect(cli('verify-credentials', pkg, '--file', other.file)).rejects.toThrow(
      'do not match',
    );
    expect(await cli('restore-credentials', pkg, '--into', into)).toBe(true);
    expect(existsSync(join(into, 'did.json'))).toBe(true);
    expect(JSON.stringify(output.mock.calls)).not.toContain(fixture.plaintext);
  } finally {
    login.mockRestore();
    output.mockRestore();
    vi.unstubAllEnvs();
  }
}, 90000);
it('keeps instance locks and historical health out of a restored profile', async () => {
  const state = join(data, 'state');
  mkdirSync(state);
  const local = [
    'writer-admission.json',
    'writer-ingress.json',
    'writers.lock',
    'writer-ingress.lock',
    'scheduled-backup.json',
  ];
  for (const name of local) writeFileSync(join(state, name), 'local');
  const backup = await createBackup({ memphisRoot: data, showProgress: false });
  await expect(restoreBackup({ memphisRoot: data, file: backup.file })).rejects.toThrow(
    'writer admission',
  );
  const restored = await restoreBackupInto({ memphisRoot: data, file: backup.file, into });
  for (const name of local) {
    expect(existsSync(join(restored.dataDir, 'state', name))).toBe(false);
    expect(readFileSync(join(state, name), 'utf8')).toBe('local');
  }
});
it('retains the pinned credential pair and reports changes to the semantic projection', async () => {
  mkdirSync(join(data, 'embed'));
  const index = join(data, 'embed/index-v1.ndjson');
  writeFileSync(index, '{}\n');
  const before = captureRecoveryWatermark(data);
  const first = await createBackup({ memphisRoot: data, tag: 'scheduled', showProgress: false });
  writeFileSync(first.backupPath + '.retain', 'credential-recovery');
  writeFileSync(index, '{"changed":true}\n');
  expect(compareRecoveryWatermarks(before, captureRecoveryWatermark(data)).stable).toBe(false);
  await createBackup({ memphisRoot: data, tag: 'scheduled', showProgress: false });
  const clean = await cleanBackups({ memphisRoot: data, tag: 'scheduled', keep: 0 });
  expect(clean.kept).toBe(1);
  expect(existsSync(first.backupPath)).toBe(true);
});
it('persists evidence through a real backup, drill, scheduler restart and retention cycle', async () => {
  const rawEnv = { MEMPHIS_DATA_DIR: data };
  await appendBlock('journal', { type: 'journal', content: 'dowód' }, rawEnv);
  mkdirSync(join(data, 'config/scheduler'), { recursive: true });
  writeFileSync(
    join(data, 'config/scheduler/tasks.json'),
    JSON.stringify([{ enabled: true, command: { type: 'builtin', job: 'scheduled-backup' } }]),
  );
  const standalone = spawnSync(
    process.execPath,
    ['scripts/scheduled-backup-runner.mjs', '--data-dir', data],
    { encoding: 'utf8' },
  );
  expect(standalone.status).toBe(0);
  expect(JSON.parse(standalone.stdout)).toMatchObject({
    skipped: true,
    reason: 'builtin-scheduled-backup-enabled',
  });
  expect(existsSync(join(data, 'backups'))).toBe(false);
  const handle = startScheduledBackupLoop({
    rawEnv,
    schedule: 'cron',
    createBackupFn: () =>
      createBackup({ memphisRoot: data, tag: 'scheduled', showProgress: false }),
    cleanFn: async () => {
      await cleanBackups({ memphisRoot: data, tag: 'scheduled', keep: 1 });
    },
  });
  try {
    await handle.tickNow({ forceDrill: true });
  } finally {
    handle.stop();
  }
  __resetScheduledBackupForTests();
  expect(getScheduledBackupState(rawEnv).state).toMatchObject({
    enabled: true,
    lastDrillOk: true,
    totalDrills: 1,
    totalSuccess: 1,
    lastCoverage: { blocksChecked: 1 },
  });
});
