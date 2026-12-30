import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { bootstrapDotEnv, writeSetupDotEnv } from '../../src/infra/config/setup-dotenv.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memphis-setup-'));
  const path = join(root, 'test-config');
  const env = {
    MEMPHIS_RUNTIME_ROOT: root,
    MEMPHIS_HOME: root,
    MEMPHIS_ENV_FILE: path,
    MEMPHIS_VAULT_STATE_PATH: join(root, 'test-state'),
    MEMPHIS_VAULT_ENTRIES_PATH: join(root, 'test-entries'),
  };
  return { path, env };
}

it('initializes a private configuration once and preserves existing settings', () => {
  const { path, env } = fixture();
  const template = 'DEFAULT_PROVIDER=ollama\nMEMPHIS_AGENT_NAME="Lokalny agent"\n';
  expect(bootstrapDotEnv(path, template, env)).toBe(true);
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  const first = readFileSync(path);
  expect(first.includes('DEFAULT_PROVIDER=ollama')).toBe(true);
  expect(first.includes('MEMPHIS_AGENT_NAME="Lokalny agent"')).toBe(true);
  expect(bootstrapDotEnv(path, '', env)).toBe(false);
  expect(() => writeSetupDotEnv(path, '', env, false)).toThrow('already exists');
  expect(readFileSync(path).equals(first)).toBe(true);
});

it('protects existing vault data during setup, forced replacement and bootstrap', () => {
  const { path, env } = fixture();
  writeFileSync(env.MEMPHIS_VAULT_STATE_PATH, '{}');
  expect(() => bootstrapDotEnv(path, '', env)).toThrow('Vault data already exists');
  expect(() => writeSetupDotEnv(path, '', env, false)).toThrow('Vault data already exists');
  expect(existsSync(path)).toBe(false);
  const original = 'DEFAULT_PROVIDER=local-fallback\n';
  writeFileSync(path, original);
  expect(() => writeSetupDotEnv(path, '', env, true)).toThrow('Vault data already exists');
  expect(() => bootstrapDotEnv(path, '', env)).toThrow('Vault data already exists');
  expect(readFileSync(path, 'utf8')).toBe(original);
});
