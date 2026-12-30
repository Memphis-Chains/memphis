#!/usr/bin/env node
// Per-user Linux profile. No sudo, no activation of services and no edits to
// shell startup files. Only links pointing to this profile can be uninstalled.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  readdirSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = homedir();
const base = join(home, '.local/opt/memphis-linux');
const releases = join(base, 'releases');
const current = join(base, 'current');
const previous = join(base, 'previous');
const appDir = join(process.env.XDG_DATA_HOME || join(home, '.local/share'), 'applications');
const serviceDir = join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'systemd/user');
const bin = join(home, '.local/bin');
const links = [
  [join(bin, 'memphis-local'), 'cli'],
  [join(bin, 'memphis-local-tui'), 'tui'],
  [join(bin, 'memphis-local-desktop'), 'desktop'],
  [join(appDir, 'pl.memphis.local.desktop'), 'pl.memphis.local.desktop'],
  [join(serviceDir, 'memphis-local.service'), 'memphis-local.service'],
];
const guard = (paths) =>
  execFileSync(join(root, 'skills/halt-aware-destructive-ops/check.sh'), paths, { stdio: 'pipe' });
const quote = (x) => "'" + x.replaceAll("'", "'\\''") + "'";
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
function owned(path) {
  const item = stat(path);
  if (!item) return;
  if (!item.isSymbolicLink()) throw Error('Local override preserved at ' + path);
  const release = readlinkSync(path);
  if (!/^[a-f0-9]{64}$/.test(basename(release)) || release !== join(releases, basename(release)))
    throw Error('Unmanaged release pointer ' + path);
  return release;
}
function replaceLink(path, dest) {
  const stage = path + '.' + randomUUID();
  symlinkSync(dest, stage);
  try {
    renameSync(stage, path);
  } catch (err) {
    unlinkSync(stage);
    throw err;
  }
}
function digest(dir) {
  const sum = createHash('sha256');
  // The staged tree includes native code and nested production dependencies.
  // Never follow symlinks when fingerprinting an existing release.
  function visit(path) {
    for (const name of readdirSync(join(dir, path)).sort()) {
      const file = join(path, name);
      const full = join(dir, file);
      const meta = lstatSync(full);
      sum.update(JSON.stringify([file, meta.mode & 0o777]));
      if (meta.isDirectory()) visit(file);
      else if (meta.isFile()) sum.update(hash(full));
      else if (meta.isSymbolicLink()) sum.update(JSON.stringify(readlinkSync(full)));
      else throw Error('Unsupported runtime entry');
    }
  }
  visit('');
  return sum.digest('hex');
}
function verify(dir) {
  const blank = mkdtempSync(join(tmpdir(), 'memphis-linux-test-'));
  const env = {
    HOME: blank,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    MEMPHIS_RUNTIME_ROOT: dir,
    MEMPHIS_ENV_FILE: join(blank, 'absent'),
    MEMPHIS_DATA_DIR: join(blank, 'data'),
    DATABASE_URL: 'file:' + join(blank, 'runtime.db'),
    DEFAULT_PROVIDER: 'local-fallback',
    MEMPHIS_SKIP_FIRST_RUN_CHECKS: '1',
  };
  const run = (command, args) =>
    execFileSync(command, args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      timeout: 30000,
      stdio: 'pipe',
    }).trim();
  try {
    mkdirSync(env.MEMPHIS_DATA_DIR, { mode: 0o700 });
    const version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
    const desktop = run(join(dir, 'apps/memphis-desktop/target/release/memphis-desktop'), [
      '--version',
    ]);
    if (desktop !== 'Memphis Desktop ' + version) throw Error('Desktop/runtime mismatch');
    run(process.execPath, [
      '-e',
      "require('./crates/memphis-napi/index.node');const DB=require('better-sqlite3');new DB(':memory:').close()",
    ]);
    run(process.execPath, ['bin/memphis.js', '--help']);
    run(process.execPath, [
      '-e',
      "const sharp=require('sharp'); sharp({create:{width:2,height:2,channels:3,background:'white'}}).png().toBuffer().then(buf=>{if(buf.readUInt32BE(0)!==0x89504e47)process.exit(1)})",
    ]);
    const check = JSON.parse(
      run(join(dir, 'target/release/memphis-tui'), ['--check-only', '--json']),
    );
    if (!check.ok) throw Error('TUI preflight failed');
    return version;
  } finally {
    rmSync(blank, { recursive: true, force: true });
  }
}

function stageRelease() {
  const stage = mkdtempSync(join(releases, '.stage-'));
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const graph = JSON.parse(readFileSync(join(root, 'npm-shrinkwrap.json'), 'utf8'));
    const copy = (path) => {
      if (resolve(root, path) !== join(root, path) || path.split('/').includes('..'))
        throw Error('Unexpected artifact path');
      cpSync(join(root, path), join(stage, path), { recursive: true, verbatimSymlinks: true });
    };
    for (const path of [
      'package.json',
      'npm-shrinkwrap.json',
      ...pkg.files,
      'scripts/writer-supervisor.py',
      'scripts/writer_lease.py',
      'target/release/memphis-tui',
      'apps/memphis-desktop/launch.mjs',
      'apps/memphis-desktop/target/release/memphis-desktop',
      'apps/memphis-desktop/icons/icon.png',
    ]) {
      if (!existsSync(join(root, path))) throw Error('Missing build output ' + path);
      copy(path);
    }
    for (const [path, meta] of Object.entries(graph.packages)) {
      if (meta.dev || !path.startsWith('node_modules/') || path.lastIndexOf('node_modules/') !== 0)
        continue;
      if (!existsSync(join(root, path))) {
        if (meta.optional) continue;
        throw Error('Missing dependency ' + path);
      }
      copy(path);
    }
    const shell =
      '#!/bin/sh\nset -eu\numask 077\ncd ' +
      quote(current) +
      '\nexport MEMPHIS_RUNTIME_ROOT="$PWD"\nexport MEMPHIS_DATA_DIR="$HOME/.local/share/memphis-linux/data"\nexport MEMPHIS_ENV_FILE="$HOME/.config/memphis-linux/runtime.env"\nexport DATABASE_URL="file:$MEMPHIS_DATA_DIR/memphis.db"\nexport HOST=127.0.0.1\n';
    const node = quote(process.execPath);
    for (const [name, command] of [
      ['cli', node + ' bin/memphis.js'],
      ['desktop', node + ' apps/memphis-desktop/launch.mjs'],
      ['tui', './target/release/memphis-tui'],
    ]) {
      writeFileSync(join(stage, name), shell + 'exec ' + command + ' "$@"\n', { mode: 0o755 });
    }
    const desktopPath = join(bin, 'memphis-local-desktop')
      .replaceAll('%', '%%')
      .replace(/["`$\\]/g, '\\$&');
    writeFileSync(
      join(stage, 'pl.memphis.local.desktop'),
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Memphis Local',
        'Terminal=false',
        'Exec="' + desktopPath + '"',
        'Icon=' + join(current, 'apps/memphis-desktop/icons/icon.png'),
        'Categories=Utility;',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(stage, 'memphis-local.service'),
      [
        '[Unit]',
        'Description=Memphis local runtime',
        '[Service]',
        'ExecStart="%h/.local/bin/memphis-local" serve',
        'Restart=on-failure',
        'UMask=0077',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
    );
    verify(stage);
    const id = digest(stage);
    const dest = join(releases, id);
    if (stat(dest)) {
      if (!stat(dest).isDirectory() || digest(dest) !== id)
        throw Error('Modified release preserved');
      verify(dest);
    } else renameSync(stage, dest);
    return dest;
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
  }
}
function main(action) {
  if (
    process.platform !== 'linux' ||
    !['install', 'status', 'rollback', 'uninstall'].includes(action)
  )
    throw Error('Use install, status, rollback or uninstall on Linux');
  const active = owned(current);
  const old = owned(previous);
  if (action === 'status') return { active, previous: old, installed: !!active };
  for (const [path, name] of links) {
    const item = stat(path);
    if (item && (!item.isSymbolicLink() || readlinkSync(path) !== join(current, name)))
      throw Error('Local override preserved at ' + path);
  }
  guard([base, current, previous, ...links.map(([p]) => p)]);
  if (action === 'uninstall') {
    for (const path of [...links.map(([p]) => p), current, previous])
      if (stat(path)) unlinkSync(path);
    return { installed: false, retained: releases };
  }
  if (action === 'rollback' && !old) throw Error('No previous installation');
  mkdirSync(releases, { recursive: true, mode: 0o700 });
  for (const dir of [
    join(home, '.local/share/memphis-linux/data'),
    join(home, '.config/memphis-linux'),
  ]) {
    if (stat(dir) && !stat(dir).isDirectory()) throw Error('Local path preserved at ' + dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const next = action === 'rollback' ? old : stageRelease();
  if (!stat(next)?.isDirectory() || digest(next) !== basename(next))
    throw Error('Modified installation');
  if (action === 'rollback') verify(next);
  const added = [];
  try {
    for (const [path, name] of links) {
      if (!stat(path)) {
        mkdirSync(dirname(path), { recursive: true });
        symlinkSync(join(current, name), path);
        added.push(path);
      }
    }
    if (active !== next) {
      if (active) replaceLink(previous, active);
      try {
        replaceLink(current, next);
      } catch (e) {
        if (old) replaceLink(previous, old);
        else if (stat(previous)) unlinkSync(previous);
        throw e;
      }
    }
  } catch (error) {
    for (const path of added) unlinkSync(path);
    throw error;
  }
  return {
    installed: true,
    changed: active !== next,
    active: next,
    previous: owned(previous),
    node: process.version,
    abi: process.versions.modules,
    serviceActivated: false,
  };
}
console.log(JSON.stringify(main(process.argv[2] || 'status')));
