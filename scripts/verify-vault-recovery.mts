// Run against an offline copy. The operator supplies the escrowed pepper at a
// hidden terminal prompt. Never print keys, entry names or decrypted values.
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { promptOperatorPassphrase } from '../src/infra/cli/handlers/recovery.handler.js';
import { resolveRustBridgePath } from '../src/infra/runtime/install-root.js';
import { resetActiveVault, vaultDecrypt } from '../src/infra/storage/rust-vault-adapter.js';
import { listVaultEntries } from '../src/infra/storage/vault-entry-store.js';

export function verifyVaultRecovery(
  bundle: string,
  expected: number,
  pepper: string,
  bridge: string,
): number {
  if (!Number.isSafeInteger(expected) || expected < 1)
    throw new Error('Expected a positive entry count.');
  const scratch = mkdtempSync(join(tmpdir(), 'memphis-vault-verify-'));
  try {
    for (const file of ['vault-state.json', 'vault-entries.json']) {
      copyFileSync(join(bundle, file), join(scratch, file));
    }
    const state = join(scratch, 'vault-state.json');
    if (JSON.parse(readFileSync(state, 'utf8')).version !== 2) {
      throw new Error('An encrypted v2 vault state is required to verify the pepper.');
    }
    const env = {
      MEMPHIS_DATA_DIR: scratch,
      MEMPHIS_RUNTIME_ROOT: scratch,
      MEMPHIS_ENV_FILE: join(scratch, '.env'),
      MEMPHIS_VAULT_STATE_PATH: state,
      MEMPHIS_VAULT_ENTRIES_PATH: join(scratch, 'vault-entries.json'),
      MEMPHIS_VAULT_PEPPER: pepper,
      RUST_CHAIN_ENABLED: 'true',
      RUST_CHAIN_BRIDGE_PATH: bridge,
    };
    const entries = listVaultEntries(env);
    if (entries.length !== expected)
      throw new Error('Entry count differs from the recovery inventory.');
    for (const entry of entries) vaultDecrypt(entry, env);
    return entries.length;
  } finally {
    resetActiveVault();
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [bundle, count] = process.argv.slice(2);
  if (
    process.argv.length !== 4 ||
    !bundle ||
    !/^[1-9]\d*$/.test(count ?? '') ||
    !process.stdin.isTTY
  ) {
    console.error(
      'Run in a private terminal: node --import tsx scripts/verify-vault-recovery.mts <bundle-directory> <expected-entry-count>',
    );
    process.exitCode = 2;
  } else {
    try {
      const pepper = await promptOperatorPassphrase('Pepper from the off-host password manager: ');
      const verified = verifyVaultRecovery(bundle, Number(count), pepper, resolveRustBridgePath());
      console.log('Verified ' + verified + '/' + count + ' encrypted entries.');
    } catch {
      console.error(
        'Vault recovery check failed. Verify the encrypted pair, expected count, native bridge and escrowed pepper.',
      );
      process.exitCode = 1;
    }
  }
}
