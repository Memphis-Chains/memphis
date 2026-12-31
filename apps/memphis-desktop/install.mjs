import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../..');
const bin = join(here, 'target/release/memphis-desktop');
const local = join(homedir(), '.local');
const lib = join(local, 'lib/memphis-desktop');
const target = join(lib, 'memphis-desktop');
const withBlood = process.argv.includes('--blood');
const windowTarget = join(lib, 'memphis-blood');
const windowBin = join(here, '../memphis-blood/target/memphis-blood');
if (withBlood && !existsSync(windowBin)) {
  throw new Error('Najpierw uruchom apps/memphis-blood/build-linux.sh build.');
}
const icon = join(lib, 'icon.png');
const command = join(local, 'bin/memphis-desktop');
const menu = join(
  process.env.XDG_DATA_HOME || join(local, 'share'),
  'applications/pl.memphis.desktop.desktop',
);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
if (
  version !== 'Memphis Desktop ' + pkg.version ||
  !existsSync(join(root, 'dist/infra/config/runtime-config-snapshot.js'))
) {
  throw new Error('Najpierw zbuduj silnik i aplikację w tej samej wersji.');
}
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const wrapper =
  '#!/bin/sh\nexec ' +
  quote(process.execPath) +
  ' ' +
  quote(join(here, 'launch.mjs')) +
  ' --installed "$@"\n';
const desktop = [
  '[Desktop Entry]',
  'Type=Application',
  'Name=Memphis',
  'GenericName=Memphis Desktop',
  'Comment=Chat, sessions and local memory',
  'Comment[pl]=Rozmowy i lokalna pamięć Memphis',
  'Exec="' + command.replaceAll('%', '%%').replace(/["`$\\]/g, '\\$&') + '"',
  'Icon=' + icon,
  'Terminal=false',
  'Categories=Utility;',
  'StartupNotify=false',
  'StartupWMClass=Memphis-desktop',
  '',
].join('\n');
const guard = join(root, 'skills/halt-aware-destructive-ops/check.sh');
if (existsSync(guard))
  execFileSync(guard, [target, icon, command, menu, ...(withBlood ? [windowTarget] : [])]);
if (existsSync(command) && !readFileSync(command, 'utf8').includes("launch.mjs' --installed")) {
  throw new Error('Nazwa memphis-desktop jest już zajęta.');
}
for (const [dest, src, mode] of [
  ...(withBlood ? [[windowTarget, windowBin, 0o755]] : []),
  [target, bin, 0o755],
  [icon, join(here, 'icons/icon.png'), 0o644],
  [command, wrapper, 0o755],
  [menu, desktop, 0o644],
]) {
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = dest + '.tmp-' + process.pid;
  if (dest === target || dest === icon || dest === windowTarget) copyFileSync(src, tmp);
  else writeFileSync(tmp, src, { flag: 'wx' });
  chmodSync(tmp, mode);
  renameSync(tmp, dest);
}
console.log(version + ' — ' + command);
