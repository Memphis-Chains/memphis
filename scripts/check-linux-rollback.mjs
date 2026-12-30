#!/usr/bin/env node
// Use two trusted, built trees. Neither installer sees the operator's HOME.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

if (process.platform !== 'linux' || process.argv.length !== 3) {
  throw Error('Usage on Linux: node scripts/check-linux-rollback.mjs <previous-built-tree>');
}
const current = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const previous = realpathSync(process.argv[2]);
assert.notEqual(previous, current, 'Use a separate previous build');
const artifacts = [
  'apps/memphis-desktop/target/release/memphis-desktop',
  'target/release/memphis-tui',
  'apps/memphis-desktop/launch.mjs',
  'bin/writer-admission.mjs',
];
const hash = (root, file) =>
  createHash('sha256')
    .update(readFileSync(join(root, file)))
    .digest('hex');
const home = mkdtempSync(join(tmpdir(), 'memphis-profile-rollback-'));
const bin = join(home, '.local/bin');
const marker = join(home, '.local/share/memphis-linux/data/rollback-check.txt');
const proof = 'Łódź pamięta 東京';

function run(cwd, command, ...args) {
  return execFileSync(command, args, {
    cwd,
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      TMPDIR: home,
      DEFAULT_PROVIDER: 'local-fallback',
    },
    encoding: 'utf8',
    timeout: 240000,
    stdio: 'pipe',
  }).trim();
}

function profile(source, action) {
  return JSON.parse(run(source, process.execPath, 'scripts/linux-profile.mjs', action));
}

function activate(source, action, expected) {
  const { active, changed, serviceActivated } = profile(source, action);
  assert.equal(changed, true);
  assert.equal(serviceActivated, false);
  const { version } = JSON.parse(readFileSync(join(expected, 'package.json'), 'utf8'));
  for (const file of artifacts) assert.equal(hash(active, file), hash(expected, file), file);
  assert.equal(
    run(home, join(bin, 'memphis-local-desktop'), '--version'),
    'Memphis Desktop ' + version,
  );
  const tui = JSON.parse(run(home, join(bin, 'memphis-local-tui'), '--check-only', '--json'));
  assert.equal(tui.ok, true);
  assert.equal(tui.data_dir, join(home, '.local/share/memphis-linux/data'));
  if (expected !== previous || action !== 'install')
    assert.equal(readFileSync(marker, 'utf8'), proof);
  return active;
}

try {
  const old = activate(previous, 'install', previous);
  writeFileSync(marker, proof, { flag: 'wx', mode: 0o600 });
  const next = activate(current, 'install', current);
  assert.notEqual(next, old);
  assert.equal(activate(current, 'rollback', previous), old);
  assert.equal(activate(current, 'rollback', current), next);
  assert.equal(profile(current, 'uninstall').installed, false);
  assert.equal(readFileSync(marker, 'utf8'), proof);
  console.log('PASS install, upgrade, rollback, restore, uninstall and data retention');
} finally {
  execFileSync(join(current, 'skills/halt-aware-destructive-ops/check.sh'), [home], {
    stdio: 'pipe',
  });
  rmSync(home, { recursive: true, force: true });
}
