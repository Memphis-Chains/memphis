import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { verifyVaultRecovery } from '../../scripts/verify-vault-recovery.mts';
import { resolveRustBridgePath } from '../../src/infra/runtime/install-root.js';
import { vaultEncrypt, vaultInit } from '../../src/infra/storage/rust-vault-adapter.js';
import { saveVaultEntry } from '../../src/infra/storage/vault-entry-store.js';

it('requires the correct pepper and all expected entries while preserving the backup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memphis-encrypted-fixture-'));
  const bridge = resolveRustBridgePath();
  const pepper = 'synthetic-recovery-test-pepper';
  const state = join(dir, 'vault-state.json');
  const entries = join(dir, 'vault-entries.json');
  const env = {
    MEMPHIS_RUNTIME_ROOT: dir,
    MEMPHIS_DATA_DIR: dir,
    MEMPHIS_VAULT_STATE_PATH: state,
    MEMPHIS_VAULT_ENTRIES_PATH: entries,
    MEMPHIS_VAULT_PEPPER: pepper,
    RUST_CHAIN_BRIDGE_PATH: bridge,
    RUST_CHAIN_ENABLED: 'true',
  };
  vaultInit(
    {
      passphrase: 'Synthetic-Drill-Only-123!',
      recovery_question: 'fixture?',
      recovery_answer: 'synthetic-answer',
    },
    env,
  );
  for (const key of ['first', 'second'])
    saveVaultEntry(vaultEncrypt(key, 'fixture value', env), env);
  const before = [readFileSync(state), readFileSync(entries)];
  expect(verifyVaultRecovery(dir, 2, pepper, bridge)).toBe(2);
  expect(() => verifyVaultRecovery(dir, 2, 'incorrect-synthetic-pepper', bridge)).toThrow();
  expect(() => verifyVaultRecovery(dir, 3, pepper, bridge)).toThrow();
  expect([readFileSync(state), readFileSync(entries)]).toEqual(before);
});
