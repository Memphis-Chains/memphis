import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { audit, withVaultSecret, listVaultEntryMetadata } = vi.hoisted(() => ({
  audit: vi.fn(),
  withVaultSecret: vi.fn(),
  listVaultEntryMetadata: vi.fn(),
}));
vi.mock('../../src/infra/logging/security-audit.js', () => ({
  writeSecurityAudit: (event: unknown) => audit(event),
}));
vi.mock('../../src/security/vault-boundary.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/security/vault-boundary.js')>();
  return {
    ...actual,
    withVaultSecret,
    listVaultEntryMetadata,
  };
});

import { inspectCredential, probeCredential } from '../../src/providers/diagnostics.js';
import { VaultSecretUnavailableError } from '../../src/security/vault-boundary.js';

const sentinel = 'synthetic-vault-secret-sentinel';

describe('credential diagnostics over the vault boundary (S3/V06)', () => {
  beforeEach(() => {
    audit.mockClear();
    withVaultSecret.mockReset();
    listVaultEntryMetadata.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('inspect reads vault metadata without decrypting the credential', () => {
    listVaultEntryMetadata.mockReturnValue([
      {
        key: 'minimax_api_key',
        createdAt: '2026-12-22T00:00:00.000Z',
        fingerprint: 'opaque-metadata',
        integrityOk: true,
      },
    ]);

    const result = inspectCredential('minimax', { MINIMAX_VAULT_KEY: 'minimax_api_key' });

    expect(result).toMatchObject({
      operation: 'credential.inspect',
      credentialSource: 'vault',
      credentialState: 'present',
      outcome: 'configured',
      verification: { level: 'configuration', status: 'passed' },
    });
    expect(listVaultEntryMetadata).toHaveBeenCalledWith(
      { surface: 'system', command: 'credential.inspect' },
      expect.any(Object),
      'minimax_api_key',
      expect.objectContaining({ latestPerKey: true }),
    );
    expect(withVaultSecret).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });

  it('inspect reports invalid metadata integrity and conflict without decrypting', () => {
    listVaultEntryMetadata.mockReturnValueOnce([
      {
        key: 'minimax_api_key',
        createdAt: '2026-12-22T00:00:00.000Z',
        fingerprint: 'opaque-metadata',
        integrityOk: false,
      },
    ]);
    expect(inspectCredential('minimax', { MINIMAX_VAULT_KEY: 'minimax_api_key' })).toMatchObject({
      credentialSource: 'vault',
      credentialState: 'unavailable',
      outcome: 'credential-error',
      verification: { level: 'configuration', status: 'failed' },
    });

    listVaultEntryMetadata.mockReturnValueOnce([]);
    expect(
      inspectCredential('minimax', {
        MINIMAX_VAULT_KEY: 'minimax_api_key',
        MINIMAX_API_KEY: sentinel,
      }),
    ).toMatchObject({
      credentialSource: 'conflict',
      credentialState: 'conflict',
      outcome: 'conflict',
      verification: { level: 'configuration', status: 'failed' },
    });
    expect(withVaultSecret).not.toHaveBeenCalled();
  });

  it('credential.probe authenticates the vault secret through bounded-use and names local decryption', async () => {
    withVaultSecret.mockImplementation(
      (_key: string, _ctx: unknown, fn: (plaintext: string) => unknown) => fn(sentinel),
    );

    const result = await probeCredential('minimax', {}, { MINIMAX_VAULT_KEY: 'minimax_api_key' });

    expect(result).toMatchObject({
      operation: 'credential.probe',
      credentialSource: 'vault',
      credentialState: 'decryptable',
      outcome: 'usable',
      verification: { level: 'local-decryption', status: 'passed' },
    });
    expect(withVaultSecret).toHaveBeenCalledWith(
      'minimax_api_key',
      expect.objectContaining({ surface: 'system' }),
      expect.any(Function),
      expect.any(Object),
    );
    expect(await withVaultSecret.mock.results[0]!.value).toEqual(result);
    expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);
  });

  it('credential.probe distinguishes missing entry, invalid local state and placeholder secrets', async () => {
    withVaultSecret.mockImplementation(() => {
      throw new VaultSecretUnavailableError(
        'minimax_api_key',
        'no vault entry found',
        'VAULT_ENTRY_NOT_FOUND',
      );
    });
    expect(
      await probeCredential('minimax', {}, { MINIMAX_VAULT_KEY: 'minimax_api_key' }),
    ).toMatchObject({
      credentialState: 'missing',
      outcome: 'not-configured',
      verification: { level: 'local-decryption', status: 'failed' },
    });

    withVaultSecret.mockImplementation(() => {
      throw new VaultSecretUnavailableError(
        'minimax_api_key',
        'Vault entry decryption failed',
        'VAULT_DECRYPT_FAILED',
      );
    });
    expect(
      await probeCredential('minimax', {}, { MINIMAX_VAULT_KEY: 'minimax_api_key' }),
    ).toMatchObject({
      credentialState: 'decrypt-failed',
      outcome: 'credential-error',
      verification: { level: 'local-decryption', status: 'failed' },
    });

    withVaultSecret.mockImplementation(
      (_key: string, _ctx: unknown, fn: (plaintext: string) => unknown) => fn('sk-test'),
    );
    expect(
      await probeCredential('minimax', {}, { MINIMAX_VAULT_KEY: 'minimax_api_key' }),
    ).toMatchObject({
      credentialState: 'placeholder',
      outcome: 'placeholder',
      verification: { level: 'local-decryption', status: 'failed' },
    });
  });

  it('credential.probe reports missing vault entry + plaintext shadow as conflict', async () => {
    withVaultSecret.mockImplementation(() => {
      throw new VaultSecretUnavailableError(
        'minimax_api_key',
        'no vault entry found',
        'VAULT_ENTRY_NOT_FOUND',
      );
    });
    const result = await probeCredential(
      'minimax',
      {},
      { MINIMAX_VAULT_KEY: 'minimax_api_key', MINIMAX_API_KEY: sentinel },
    );
    expect(result).toMatchObject({
      credentialSource: 'conflict',
      credentialState: 'conflict',
      outcome: 'conflict',
      verification: { level: 'configuration', status: 'failed' },
    });
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });
});
