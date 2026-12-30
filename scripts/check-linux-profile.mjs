#!/usr/bin/env node
// Run a complete local backup cycle on an installed Linux profile in a new HOME.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'memphis-profile-test-'));
const bin = join(home, '.local/bin');
const data = join(home, '.local/share/memphis-linux/data');
const env = {
  HOME: home,
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
  TMPDIR: home,
  DEFAULT_PROVIDER: 'local-fallback',
};
function run(cwd, command, args, extra = {}) {
  return execFileSync(command, args, {
    cwd,
    env: { ...env, ...extra },
    encoding: 'utf8',
    timeout: 120000,
    stdio: 'pipe',
  }).trim();
}
function profile(action) {
  return JSON.parse(run(root, process.execPath, ['scripts/linux-profile.mjs', action]));
}
try {
  assert.equal(profile('status').installed, false);
  const first = profile('install');
  assert.equal(first.changed, true);
  assert.equal(first.serviceActivated, false);
  assert.equal(profile('install').changed, false);
  const version = JSON.parse(readFileSync(join(first.active, 'package.json'), 'utf8')).version;
  assert.equal(
    run(home, join(bin, 'memphis-local-desktop'), ['--version']),
    'Memphis Desktop ' + version,
  );
  run(home, join(bin, 'memphis-local'), ['--help']);
  const check = () =>
    JSON.parse(run(home, join(bin, 'memphis-local-tui'), ['--check-only', '--json']));
  const tui = check();
  assert.ok(tui.ok);
  assert.equal(tui.data_dir, data);
  assert.equal(tui.backup.state, 'unknown');
  const runtime = {
    MEMPHIS_DATA_DIR: data,
    MEMPHIS_ENV_FILE: join(home, 'absent'),
    MEMPHIS_RUNTIME_ROOT: first.active,
    DATABASE_URL: 'file:' + join(data, 'memphis.db'),
  };
  // Two independent Node processes exercise on-disk recovery and index reload.
  const engine = (code) =>
    run(first.active, process.execPath, ['--input-type=module', '-e', code], runtime);
  engine(`
    import assert from 'node:assert/strict';
    import {mkdirSync,writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    import {appendBlock} from './dist/infra/storage/chain-adapter.js';
    import {startScheduledBackupLoop} from './dist/infra/runtime/scheduled-backup.js';
    import {rebuildExactSearchIndex} from './dist/infra/memory/exact-search.js';
    const dir=join(process.env.MEMPHIS_DATA_DIR,'config/scheduler');
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'tasks.json'),JSON.stringify([{enabled:true,command:{type:'builtin',job:'scheduled-backup'}}]));
    await appendBlock('journal',{type:'journal',content:'Łódź pamięta. Tokio 東京.'},process.env);
    assert.equal(rebuildExactSearchIndex({chain:'journal'},process.env).indexed,1);
    const handle=startScheduledBackupLoop({schedule:'cron'});
    try {
      const result=await handle.tickNow({forceDrill:true});
      assert.equal(result.totalSuccess,1,result.lastError);
      assert.equal(result.lastDrillOk,true,result.lastDrillError);
    } finally { handle.stop(); }
  `);
  engine(`
    import assert from 'node:assert/strict';
    import {join} from 'node:path';
    import {getScheduledBackupState,backupObservation} from './dist/infra/runtime/scheduled-backup.js';
    import {restoreBackupInto} from './dist/infra/cli/commands/backup.js';
    import {verifyChainIntegrity} from './dist/infra/storage/chain-adapter.js';
    import {searchExactMemory} from './dist/infra/memory/exact-search.js';
    const {state,ageMs,isStale}=getScheduledBackupState();
    assert.equal(backupObservation(state,ageMs,isStale),'healthy');
    assert.equal(state.totalDrills,1);
    assert.ok(state.lastCoverage.databasesChecked>0);
    const restored=await restoreBackupInto({file:state.lastVerifiedFile,into:join(process.env.HOME,'recovery')});
    const clean={MEMPHIS_DATA_DIR:restored.dataDir,DATABASE_URL:'file:'+join(restored.dataDir,'memphis.db')};
    const report=await verifyChainIntegrity('journal',clean);
    assert.ok(report.ok);
    assert.equal(report.blockCount,1);
    for(const env of [process.env,clean]){
      for (const word of ['pamięta','東京']) assert.equal(searchExactMemory(word,3,env,'journal').count,1,word);
    }
  `);
  assert.equal(check().backup.state, 'healthy');
  // The installed programs must work without the checkout. Enroll only this
  // disposable profile, after testing the ordinary (unmanaged) backup cycle.
  writeFileSync(
    join(data, 'config/first-run.json'),
    JSON.stringify({
      schemaVersion: 1,
      initializedAt: '2026-01-01T00:00:00Z',
      mode: 'minimal-baseline',
      createdChains: [],
      createdBlocks: 0,
      origin: 'controlled-init',
      summary: 'Profile test',
    }),
    { flag: 'wx', mode: 0o600 },
  );
  const supervise = (...args) =>
    run(home, 'python3', [
      '-I',
      '-B',
      join(first.active, 'scripts/writer-supervisor.py'),
      '--data-dir',
      data,
      ...args,
    ]);
  assert.equal(JSON.parse(supervise('enroll', '--confirm')).enrolled, true);
  const desktop = join(bin, 'memphis-local-desktop');
  assert.throws(() => run(home, desktop, ['--check-only']), /Blokada zapisu/);
  const supervised = JSON.parse(supervise('run', 'native-desktop', '--', desktop, '--check-only'));
  assert.equal(supervised.ok, true);
  assert.equal(supervised.version, version);
  const terminal = JSON.parse(
    supervise('run', 'native-tui', '--', join(bin, 'memphis-local-tui'), '--check-only', '--json'),
  );
  assert.equal(terminal.ok, true);
  assert.equal(terminal.data_dir, data);
  assert.equal(JSON.parse(supervise('status')).writers, 'idle');
  assert.equal(profile('uninstall').installed, false);
  assert.ok(existsSync(join(data, 'memphis.db')));
  assert.ok(!existsSync(join(bin, 'memphis-local')));
  const local = join(bin, 'memphis-local');
  writeFileSync(local, 'local override', { flag: 'wx' });
  assert.throws(() => profile('install'), /Local override preserved/);
  assert.equal(readFileSync(local, 'utf8'), 'local override');
  console.log(
    JSON.stringify({
      version,
      release: first.active.split('/').pop(),
      node: first.node,
      abi: first.abi,
      backup: 'healthy',
      restart: true,
      restored: true,
      supervisedDesktop: true,
      supervisedTui: true,
      uninstalled: true,
    }),
  );
} finally {
  execFileSync(join(root, 'skills/halt-aware-destructive-ops/check.sh'), [home], { stdio: 'pipe' });
  rmSync(home, { recursive: true, force: true });
}
