#!/usr/bin/env node
// Start from the checkout, even when the desktop launcher runs in $HOME.
// Use exactly the CLI's config and vault resolution, never a second .env parser.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { verifyWriterAdmission } from '../../bin/writer-admission.mjs';
import { loadDotEnvFromInstallRoot } from '../../dist/infra/config/env.js';
import { resolveVaultSecrets } from '../../dist/infra/config/vault-resolve.js';
import {
  nativeRuntimeEnvironment,
  resolveRuntimeConfigSnapshot,
} from '../../dist/infra/config/runtime-config-snapshot.js';
import { inspectFirstRunStatus } from '../../dist/onboarding/first-run.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const installed = args[0] === '--installed';
if (installed) args.shift();
const binary = installed
  ? join(homedir(), '.local/lib/memphis-desktop/memphis-desktop')
  : join(root, 'apps/memphis-desktop/target/release/memphis-desktop');
const FLAGS = [
  '--version',
  '--check-only',
  '--check-api',
  '--check-tools',
  '--check-chat',
  '--blood',
];
if (args.length > 1 || (args.length && !FLAGS.includes(args[0]))) {
  console.error(
    'memphis-desktop [--blood | --check-only | --check-api | --check-tools | --check-chat | --version]',
  );
  process.exit(2);
}
if (!existsSync(binary)) {
  console.error('Brakuje aplikacji. Uruchom npm run desktop:build w katalogu Memphis.');
  process.exit(1);
}
const versionOnly = args[0] === '--version';
if (args[0] === '--blood' && (!installed || !existsSync(join(binary, '../memphis-blood')))) {
  console.error(
    'Zainstaluj okno przez npm run desktop:install -- --blood i użyj memphis-desktop --blood.',
  );
  process.exit(1);
}
if (!versionOnly) loadDotEnvFromInstallRoot();
const snapshot = resolveRuntimeConfigSnapshot(process.env, {
  rootHint: { path: root, source: 'binary-path' },
});
let stdio = 'inherit';
if (!versionOnly) {
  try {
    // False means no enrollment. An invalid or missing required lease throws.
    if (verifyWriterAdmission(snapshot.dataDir.path, ['native-desktop'], process.env)) {
      const lock = Number(process.env.MEMPHIS_WRITER_ADMISSION_FD);
      stdio = Array.from({ length: lock + 1 }, (_, fd) => {
        if (fd <= 2) return 'inherit';
        return fd === lock ? lock : 'ignore';
      });
    }
  } catch {
    console.error('Blokada zapisu Memphis. Sprawdź stan nadzoru w terminalu.');
    process.exit(1);
  }
  const status = inspectFirstRunStatus();
  if (!['initialized-clean', 'legacy-migrateable'].includes(status.state)) {
    console.error(
      'Przed uruchomieniem aplikacji skonfiguruj silnik przez memphis init lub memphis repair.',
    );
    process.exit(1);
  }
  resolveVaultSecrets(process.env);
}
const child = spawn(binary, args, {
  cwd: root,
  stdio,
  env: nativeRuntimeEnvironment(snapshot),
});
child.once('error', () => {
  console.error('Nie można uruchomić Memphis Desktop.');
  process.exitCode = 1;
});
child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
