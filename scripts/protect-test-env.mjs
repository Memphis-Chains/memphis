// Tests can start shells and native executables. Protect the installed file
// in the child process tree, before a test runner loads its configuration.
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const checkout = fileURLToPath(new URL('../', import.meta.url));

function installedFiles() {
  const checkoutEnv = resolve(checkout, '.env');
  const configured = new Set();
  if (existsSync(join(checkout, '.git'))) {
    // Git hooks may export paths to a different repository.
    const gitEnv = { ...process.env };
    for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) delete gitEnv[key];
    const worktrees = execFileSync(
      'git',
      ['-C', checkout, 'worktree', 'list', '--porcelain', '-z'],
      {
        encoding: 'utf8',
        env: gitEnv,
      },
    );
    const primary = worktrees.split('\0\0', 1)[0].split('\0');
    if (!primary.includes('bare') && primary[0].startsWith('worktree ')) {
      const primaryEnv = resolve(primary[0].slice('worktree '.length), '.env');
      if (primaryEnv !== checkoutEnv) configured.add(primaryEnv);
    }
  }
  if (process.env.MEMPHIS_RUNTIME_ROOT)
    configured.add(resolve(process.env.MEMPHIS_RUNTIME_ROOT, '.env'));
  if (process.env.MEMPHIS_ENV_FILE) configured.add(resolve(process.env.MEMPHIS_ENV_FILE));
  const paths = new Set();
  for (const name of new Set([checkoutEnv, ...configured])) {
    const stat = lstatSync(name, { throwIfNoEntry: false });
    if (!stat) {
      // Reading configuration creates a journal even in a fresh source checkout.
      if (configured.has(name) && existsSync(name + '.transactions'))
        throw new Error('Installed dotenv is missing. Restore it before running tests.');
      continue;
    }
    if (!stat.isFile() || stat.nlink > 1)
      throw new Error(
        'Linked or non-regular installed dotenv: use an isolated checkout for tests.',
      );
    paths.add(realpathSync(name));
  }
  return [...paths];
}

function readOnlyMounts() {
  const paths = new Set();
  for (const line of readFileSync('/proc/self/mountinfo', 'utf8').split('\n')) {
    const fields = line.split(' ');
    if (fields[5]?.split(',').includes('ro')) {
      paths.add(
        fields[4].replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(parseInt(code, 8))),
      );
    }
  }
  return paths;
}

export function requireProtectedTestEnv() {
  const paths = installedFiles();
  if (!paths.length) return;
  const protectedPaths =
    process.platform === 'linux'
      ? readOnlyMounts()
      : new Set(JSON.parse(process.env.MEMPHIS_TEST_SANDBOX_PATHS ?? '[]'));
  if (paths.some((path) => !protectedPaths.has(path))) {
    throw new Error(
      'Installed dotenv is exposed. Run npm run test:ts -- <test> or node scripts/protect-test-env.mjs <command> <args...>.',
    );
  }
}

function run(command, args) {
  if (!command) throw new Error('Expected a test command and its arguments.');
  const paths = installedFiles();
  let exe = command;
  let argv = args;
  const env = { ...process.env };
  const fds = [];
  try {
    if (paths.length && process.platform === 'linux') {
      exe = 'bwrap';
      argv = [
        '--die-with-parent',
        '--unshare-pid',
        '--bind',
        '/',
        '/',
        '--dev-bind',
        '/dev',
        '/dev',
        '--proc',
        '/proc',
      ];
      // Bubblewrap mounts a private empty regular file on each existing
      // target. open(O_TRUNC), unlink and rename are refused by the kernel.
      for (const path of paths) {
        fds.push(openSync('/dev/null', 'r'));
        argv.push('--ro-bind-data', String(2 + fds.length), path);
      }
      argv.push('--', command, ...args);
    } else if (paths.length && process.platform === 'darwin') {
      exe = '/usr/bin/sandbox-exec';
      const params = paths.flatMap((path, i) => ['-D', 'DOTENV' + i + '=' + path]);
      const rules = paths.map((_, i) => '(deny file-write* (literal (param "DOTENV' + i + '")))');
      argv = [
        ...params,
        '-p',
        ['(version 1)', '(allow default)', ...rules].join('\n'),
        command,
        ...args,
      ];
      env.MEMPHIS_TEST_SANDBOX_PATHS = JSON.stringify(paths);
    } else if (paths.length) {
      throw new Error('Run tests in a clean checkout on this platform.');
    }
    const result = spawnSync(exe, argv, { env, stdio: ['inherit', 'inherit', 'inherit', ...fds] });
    if (result.error) throw result.error;
    if (result.signal) process.kill(process.pid, result.signal);
    return result.status ?? 1;
  } finally {
    for (const fd of fds) closeSync(fd);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = run(process.argv[2], process.argv.slice(3));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
