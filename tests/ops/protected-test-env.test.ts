import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const runner = fileURLToPath(new URL('../../scripts/protect-test-env.mjs', import.meta.url));

it.each(['drill:backup-restore', 'test:ops-artifacts', 'test:chaos'])(
  'routes the %s npm command through the protected TypeScript runner',
  (script) => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    expect(manifest.scripts[script]).toMatch(/^npm run -s test:ts -- /);
  },
);

it('allows a journal-only source checkout and guards an explicitly configured missing file', () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-only-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.env.transactions'));
  const script = join(root, 'scripts', 'protect-test-env.mjs');
  copyFileSync(runner, script);
  const args = [script, process.execPath, '-e', ''];
  const env = { ...process.env };
  delete env.MEMPHIS_RUNTIME_ROOT;
  delete env.MEMPHIS_ENV_FILE;
  const source = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
  expect(source.status, source.stderr).toBe(0);
  env.MEMPHIS_ENV_FILE = join(root, '.env');
  const configured = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
  expect(configured.status).toBe(1);
  expect(configured.stderr).toContain('Installed dotenv is missing');
  expect(existsSync(env.MEMPHIS_ENV_FILE)).toBe(false);
});

it('protects the installed file from a child shell and permits writes to the fixture', () => {
  const root = mkdtempSync(join(tmpdir(), 'installed-env-'));
  mkdirSync(join(root, 'scripts'));
  const script = join(root, 'scripts', 'protect-test-env.mjs');
  copyFileSync(runner, script);
  const target = join(root, '.env');
  writeFileSync(target, 'operator fixture\n');
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  const env = { ...process.env, MEMPHIS_RUNTIME_ROOT: root, MEMPHIS_ENV_FILE: target };
  const check = [
    'set -eu',
    'touch started',
    'printf fixture > .env',
    'if (printf mistake > "$1"); then exit 21; fi',
    'if rm -f "$1"; then exit 22; fi',
    'if mv -f .env "$1"; then exit 23; fi',
  ].join('\n');
  const child = spawnSync(
    process.execPath,
    [script, '/bin/sh', '-c', check, 'guard-test', target],
    { cwd: scratch, env, encoding: 'utf8' },
  );
  const kernel =
    process.platform === 'linux'
      ? spawnSync('bwrap', ['--bind', '/', '/', '--', 'true']).status === 0
      : process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
  if (kernel) {
    expect(child.status, child.stderr).toBe(0);
    expect(readFileSync(join(scratch, '.env'), 'utf8')).toBe('fixture');
  } else {
    expect(child.status).not.toBe(0);
    expect(existsSync(join(scratch, 'started'))).toBe(false);
  }
  expect(readFileSync(target, 'utf8')).toBe('operator fixture\n');
  writeFileSync(target, 'operator update\n');
  expect(readFileSync(target, 'utf8')).toBe('operator update\n');
});
