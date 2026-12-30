import { createHash, createHmac, scryptSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  truncateSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  generateSalt,
  hashWithSalt,
  validateOperatorPassphrase,
} from '../../src/infra/auth/operator-gate.js';
import { authenticateFreshCredentialManifest } from '../../src/infra/backup/credential-package-auth.js';
import {
  createCredentialRecoveryPackage,
  inspectLegacyCredentialRecoveryPackage,
  restoreCredentialRecoveryPackage,
  verifyCredentialRecoveryPackage,
} from '../../src/infra/backup/credential-package.js';
import {
  buildCredentialPackageManifest,
  LEGACY_CREDENTIAL_PACKAGE_FORMAT,
  type CredentialPackageManifest,
  type AuthenticatedCredentialPackageManifest,
} from '../../src/infra/backup/recovery-format.js';
import { resetActiveVault } from '../../src/infra/storage/rust-vault-adapter.js';
import { readLatestVaultSecret } from '../../src/infra/storage/vault-entry-store.js';
import { writeCredentialPackageFixture } from '../helpers/credential-package-fixture.js';

const fault = vi.hoisted(() => ({ armed: false }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (fault.armed && String(args[0]).endsWith('/did.json')) {
        fault.armed = false;
        throw Object.assign(new Error('synthetic-sensitive-error'), { code: 'ENOSPC' });
      }
      actual.writeFileSync(...args);
    },
  };
});

afterEach(() => {
  resetActiveVault();
  fault.armed = false;
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memphis-test-credential-package-'));
  const source = join(root, 'source');
  const data = writeCredentialPackageFixture(source);
  const rawEnv = {
    ...data.rawEnv,
    MEMPHIS_ENV_FILE: join(root, 'runtime.env'),
    MEMPHIS_RUNTIME_ROOT: join(root, 'runtime'),
    MEMPHIS_SECURITY_AUDIT_LOG_PATH: join(root, 'test-audit.jsonl'),
    MEMPHIS_TEST_ALLOW_AUDIT_WRITE: '1',
  };
  const packageDir = join(root, 'package');
  const targetDataDir = join(root, 'restored');
  const options = { packageDir, targetDataDir, rawEnv, requiredKeys: [data.key] };
  const create = () => createCredentialRecoveryPackage({ ...options, outDir: packageDir });
  // Tamper cases need only the on-disk contract. Avoid asking the production
  // exporter to verify a second copy of every synthetic input before each case.
  const assemble = () => {
    mkdirSync(packageDir, { mode: 0o700 });
    const files = [
      ['vault-state.json', 'vault-state'],
      ['vault-entries.json', 'vault-entries'],
      ['did.json', 'identity-public'],
      ['operator.json', 'operator-config'],
    ].map(([path, role]) => {
      const bytes = readFileSync(join(source, role === 'operator-config' ? 'config' : '.', path));
      writeFileSync(join(packageDir, path), bytes, { mode: 0o600 });
      return {
        path,
        role,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
      };
    });
    const manifest = authenticateFreshCredentialManifest(
      buildCredentialPackageManifest({
        files,
        packageId: 'credential-20261201100000-f1e2d3c4',
        identity: { did: data.did, publicKeyHex: data.publicKeyHex, algorithm: 'ed25519' },
        vault: { stateVersion: 2, entryCount: 2 },
      }),
      data.pepper,
    );
    writeFileSync(join(packageDir, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
  };
  return { ...data, root, source, create, assemble, options, ...options };
}

function readFiles(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((name) => {
      const path = join(root, name);
      const stat = statSync(path);
      return [name, stat.mode & 0o777, stat.isFile() ? readFileSync(path, 'utf8') : null];
    });
}

function updateManifest(dir: string, change: (manifest: CredentialPackageManifest) => void) {
  const path = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as CredentialPackageManifest;
  change(manifest);
  writeFileSync(path, JSON.stringify(manifest));
}

// A trusted fixture signer is used only when testing deeper vault validation
// in the presence of a valid outer MAC. Adversarial storage-only tests NEVER sign.
function resignTrustedFixture(dir: string, pepper: string) {
  const path = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as AuthenticatedCredentialPackageManifest;
  writeFileSync(path, JSON.stringify(authenticateFreshCredentialManifest(manifest, pepper)));
}

function replaceFile(dir: string, name: string, content: string) {
  writeFileSync(join(dir, name), content);
  updateManifest(dir, (manifest) => {
    const file = manifest.files.find((entry) => entry.path === name)!;
    file.sha256 = createHash('sha256').update(content).digest('hex');
    file.bytes = Buffer.byteLength(content);
  });
}

describe('protected credential recovery', { timeout: 240_000 }, () => {
  it('exports, verifies repeatedly and restores a v2 credential, DID and operator verifier', async () => {
    const f = fixture();
    const source = readFiles(f.source);
    const archivePath = join(f.root, 'memphis-test.tar.gz');
    const archiveBytes = Buffer.alloc(1024 * 1024 + 17, 91);
    writeFileSync(archivePath, archiveBytes);
    const created = await createCredentialRecoveryPackage({
      ...f.options,
      outDir: f.packageDir,
      archivePath,
    });
    expect(created.manifest.pairedStandardArchive).toEqual({
      file: 'memphis-test.tar.gz',
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
    });
    const snapshot = readFiles(f.packageDir);
    expect(snapshot.map(([name]) => name)).toEqual([
      'did.json',
      'manifest.json',
      'operator.json',
      'vault-entries.json',
      'vault-state.json',
    ]);
    expect(statSync(f.packageDir).mode & 0o777).toBe(0o700);
    for (const [, mode] of snapshot) expect(mode).toBe(0o600);
    const verified = await verifyCredentialRecoveryPackage(f.options);
    expect(verified).toMatchObject({
      schemaVersion: 2,
      format: 'memphis-credential-recovery-v2',
      packageAuthenticated: true,
      filesVerified: 4,
      entriesChecked: 2,
      entriesDecrypted: 2,
      requiredKeysVerified: 1,
      identity: { matched: true, did: f.did, publicKeyHex: f.publicKeyHex },
    });
    const restored = await restoreCredentialRecoveryPackage(f.options);
    const manifestSha256 = createHash('sha256')
      .update(readFileSync(join(f.packageDir, 'manifest.json')))
      .digest('hex');
    expect(verified.manifestSha256).toBe(manifestSha256);
    expect(restored.verification.manifestSha256).toBe(manifestSha256);
    expect(readFiles(f.source)).toEqual(source);
    expect(readFiles(f.packageDir)).toEqual(snapshot);
    expect(readFiles(f.targetDataDir)).toEqual(source);
    expect(statSync(f.targetDataDir).mode & 0o777).toBe(0o700);
    expect(existsSync(`${f.rawEnv.MEMPHIS_ENV_FILE}.transactions`)).toBe(false);
    expect(existsSync(join(f.rawEnv.MEMPHIS_RUNTIME_ROOT, '.env.transactions'))).toBe(false);
    const reports = JSON.stringify([
      created,
      verified,
      restored,
      readFileSync(f.rawEnv.MEMPHIS_SECURITY_AUDIT_LOG_PATH, 'utf8'),
    ]);
    expect(reports.includes(f.key)).toBe(false);
    for (const value of [f.seedHex, f.plaintext, f.pepper, f.passphrase]) {
      expect(reports.includes(value)).toBe(false);
      expect(JSON.stringify(snapshot).includes(value)).toBe(false);
    }
    const targetEnv = {
      ...f.rawEnv,
      MEMPHIS_DATA_DIR: f.targetDataDir,
      MEMPHIS_HOME: f.targetDataDir,
      MEMPHIS_VAULT_STATE_PATH: join(f.targetDataDir, 'vault-state.json'),
      MEMPHIS_VAULT_ENTRIES_PATH: join(f.targetDataDir, 'vault-entries.json'),
    };
    expect(readLatestVaultSecret(f.key, targetEnv)?.plaintext === f.plaintext).toBe(true);
    expect(readLatestVaultSecret('did_seed', targetEnv)?.plaintext === f.seedHex).toBe(true);
    expect(validateOperatorPassphrase(f.passphrase, targetEnv)).toBe(true);
  });

  it('rejects plaintext v1 without upgrading the source or publishing a directory', async () => {
    const f = fixture();
    writeFileSync(
      join(f.source, 'vault-state.json'),
      JSON.stringify({
        salt: Buffer.alloc(32, 1).toString('base64'),
        masterKey: Buffer.alloc(32, 2).toString('base64'),
      }),
    );
    const before = readFiles(f.source);
    await expect(f.create()).rejects.toMatchObject({ code: 'VAULT_STATE_UNSUPPORTED_VERSION' });
    expect(readFiles(f.source)).toEqual(before);
    expect(existsSync(f.packageDir)).toBe(false);
  });

  it('rejects a DID from a different seed even if all manifest hashes agree', async () => {
    const f = fixture();
    const other = writeCredentialPackageFixture(join(f.root, 'other'));
    f.assemble();
    replaceFile(f.packageDir, 'did.json', readFileSync(join(f.root, 'other', 'did.json'), 'utf8'));
    updateManifest(f.packageDir, (manifest) => {
      manifest.identity = {
        algorithm: 'ed25519',
        did: other.did,
        publicKeyHex: other.publicKeyHex,
      };
    });
    resignTrustedFixture(f.packageDir, f.pepper);
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'IDENTITY_MISMATCH',
    });
    expect(existsSync(f.targetDataDir)).toBe(false);
  });

  it('fails closed on missing key material, incorrect pepper and missing credentials', async () => {
    const f = fixture();
    f.assemble();
    for (const [pepper, code] of [
      ['', 'VAULT_PEPPER_REQUIRED'],
      ['incorrect-synthetic-pepper', 'PACKAGE_AUTHENTICATION_FAILED'],
    ]) {
      const rawEnv = { ...f.rawEnv, MEMPHIS_VAULT_PEPPER: pepper };
      await expect(
        restoreCredentialRecoveryPackage({ ...f.options, rawEnv }),
      ).rejects.toMatchObject({ code });
    }
    await expect(
      restoreCredentialRecoveryPackage({ ...f.options, requiredKeys: ['absent'] }),
    ).rejects.toMatchObject({ code: 'MISSING_REQUIRED_KEY' });
    expect(existsSync(f.targetDataDir)).toBe(false);
  });

  it('authenticates every ciphertext even after matching checksums have been supplied', async () => {
    const f = fixture();
    f.assemble();
    const path = join(f.packageDir, 'vault-entries.json');
    const entries = JSON.parse(readFileSync(path, 'utf8'));
    entries[0].tag = Buffer.alloc(16).toString('base64');
    writeFileSync(path, JSON.stringify(entries));
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_CHECKSUM_MISMATCH',
    });
    replaceFile(f.packageDir, 'vault-entries.json', JSON.stringify(entries));
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_FAILED',
    });
    resignTrustedFixture(f.packageDir, f.pepper);
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'VAULT_ENTRY_AUTH_FAILED',
    });
    expect(existsSync(f.targetDataDir)).toBe(false);
  });

  it('rejects a structurally valid substitute operator verifier and rehashed manifest', async () => {
    const f = fixture();
    f.assemble();
    const source = readFiles(f.source);
    const original = JSON.parse(readFileSync(join(f.source, 'config', 'operator.json'), 'utf8'));
    const salt = generateSalt();
    const passphrase = 'different-synthetic-operator-passphrase';
    // Match the normal enrollment implementation's verifier format and primitives.
    replaceFile(
      f.packageDir,
      'operator.json',
      JSON.stringify({
        ...original,
        salt,
        passphraseHash: hashWithSalt(passphrase, salt),
        recoveryHash: hashWithSalt('different-synthetic-recovery-answer', salt),
      }),
    );
    const tampered = readFiles(f.packageDir);
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_FAILED',
    });
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_FAILED',
    });
    expect(existsSync(f.targetDataDir)).toBe(false);
    expect(readFiles(f.source)).toEqual(source);
    expect(readFiles(f.packageDir)).toEqual(tampered);
  });

  it('rejects optional encrypted entry omission with matching hash and recount, even without requiredKeys', async () => {
    const f = fixture();
    f.assemble();
    const entries = JSON.parse(readFileSync(join(f.packageDir, 'vault-entries.json'), 'utf8'));
    replaceFile(
      f.packageDir,
      'vault-entries.json',
      JSON.stringify(entries.filter((entry: { key: string }) => entry.key === 'did_seed')),
    );
    updateManifest(f.packageDir, (manifest) => {
      manifest.vault = { stateVersion: 2, entryCount: 1 };
    });
    const tampered = readFiles(f.packageDir);
    const options = { ...f.options, requiredKeys: undefined };
    await expect(verifyCredentialRecoveryPackage(options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_FAILED',
    });
    await expect(restoreCredentialRecoveryPackage(options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_FAILED',
    });
    expect(existsSync(f.targetDataDir)).toBe(false);
    expect(readFiles(f.packageDir)).toEqual(tampered);
  });

  it('binds independently exported archive identity and package identity under the same pepper', async () => {
    const f = fixture();
    const other = fixture();
    const firstArchive = join(f.root, 'first.tar.gz');
    const secondArchive = join(other.root, 'second.tar.gz');
    writeFileSync(firstArchive, 'first synthetic archive');
    writeFileSync(secondArchive, 'second synthetic archive');
    const first = await createCredentialRecoveryPackage({
      ...f.options,
      outDir: f.packageDir,
      archivePath: firstArchive,
    });
    const second = await createCredentialRecoveryPackage({
      ...other.options,
      outDir: other.packageDir,
      archivePath: secondArchive,
    });
    expect(first.manifest.authentication.salt).not.toEqual(second.manifest.authentication.salt);
    updateManifest(f.packageDir, (manifest) => {
      manifest.packageId = second.packageId;
      manifest.pairedStandardArchive = second.manifest.pairedStandardArchive;
    });
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_FAILED',
    });
    expect(existsSync(f.targetDataDir)).toBe(false);
  });

  it('allows only integrity diagnosis of legacy media, rejects v2 tag stripping and downgrade', async () => {
    const f = fixture();
    f.assemble();
    const original = readFileSync(join(f.packageDir, 'manifest.json'));
    const legacy = JSON.parse(original.toString()) as Record<string, unknown>;
    delete legacy.authentication;
    writeFileSync(join(f.packageDir, 'manifest.json'), JSON.stringify(legacy));
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_MANIFEST_MALFORMED',
    });
    writeFileSync(
      join(f.packageDir, 'manifest.json'),
      JSON.stringify({
        ...legacy,
        schemaVersion: 1,
        format: LEGACY_CREDENTIAL_PACKAGE_FORMAT,
      }),
    );
    const prior = readFiles(f.packageDir);
    expect(inspectLegacyCredentialRecoveryPackage(f.packageDir)).toMatchObject({
      integrityOnly: true,
      packageAuthenticated: false,
      restoreAuthorized: false,
      filesChecksumMatched: 4,
    });
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_REQUIRED',
    });
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_AUTHENTICATION_REQUIRED',
    });
    expect(readFiles(f.packageDir)).toEqual(prior);
    expect(existsSync(f.targetDataDir)).toBe(false);
  });

  it('rejects oversized unauthenticated manifest before parsing or touching credential files', async () => {
    const f = fixture();
    f.assemble();
    truncateSync(join(f.packageDir, 'manifest.json'), 64 * 1024 + 1);
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_FILE_TOO_LARGE',
    });
    expect(existsSync(f.targetDataDir)).toBe(false);
  });

  it('uses independently reproduced canonical MAC, with JSON property order irrelevant', async () => {
    const f = fixture();
    f.assemble();
    const path = join(f.packageDir, 'manifest.json');
    const manifest = JSON.parse(
      readFileSync(path, 'utf8'),
    ) as AuthenticatedCredentialPackageManifest;
    const {
      authentication: { tag, ...metadata },
      ...body
    } = manifest;
    const canonical = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(canonical);
      if (value !== null && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, canonical(v)]),
        );
      return value;
    };
    const domain = Buffer.from('memphis-credential-package-auth-v2\0');
    const key = scryptSync(
      f.pepper,
      Buffer.concat([domain, Buffer.from(metadata.salt, 'hex')]),
      32,
      {
        N: 16384,
        r: 8,
        p: 1,
        maxmem: 32 * 1024 * 1024,
      },
    );
    try {
      expect(
        createHmac('sha256', key)
          .update(domain)
          .update(JSON.stringify(canonical({ ...body, authentication: metadata })))
          .digest('hex'),
      ).toBe(tag);
    } finally {
      key.fill(0);
    }
    writeFileSync(path, JSON.stringify(Object.fromEntries(Object.entries(manifest).reverse())));
    await expect(verifyCredentialRecoveryPackage(f.options)).resolves.toMatchObject({
      packageAuthenticated: true,
    });
  });

  it('refuses unchecked fields and plaintext secrets in the operator config', async () => {
    const f = fixture();
    const path = join(f.source, 'config', 'operator.json');
    const operator = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...operator, passphrase: f.passphrase }));
    await expect(f.create()).rejects.toMatchObject({ code: 'OPERATOR_CONFIG_MALFORMED' });
    expect(existsSync(f.packageDir)).toBe(false);
  });

  it('refuses unexpected files and untrusted fields in a verified manifest', async () => {
    const f = fixture();
    f.assemble();
    const extra = join(f.packageDir, 'other.json');
    writeFileSync(extra, '{}', { mode: 0o600 });
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_MALFORMED',
    });
    renameSync(extra, join(f.root, 'other.json'));
    updateManifest(f.packageDir, ({ files }) => {
      Object.assign(files[0], { extra: 'untrusted-metadata' });
    });
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toThrow();
    expect(readFileSync(f.rawEnv.MEMPHIS_SECURITY_AUDIT_LOG_PATH, 'utf8')).not.toContain(
      'untrusted-metadata',
    );
  });

  it('fails export without exposing malformed document bytes or leaving a partial destination', async () => {
    const f = fixture();
    fault.armed = true;
    await expect(f.create()).rejects.toMatchObject({ code: 'CREDENTIAL_CHECK_FAILED' });
    expect(fault.armed).toBe(false);
    expect(readdirSync(f.root)).toEqual(['source']);
    writeFileSync(join(f.source, 'did.json'), '{malformed-private-identity}');
    await expect(f.create()).rejects.toMatchObject({
      code: 'DID_MALFORMED',
      message: 'DID_MALFORMED: recovery file contains malformed JSON',
    });
    expect(readdirSync(f.root)).toEqual(['source']);
  });

  it('rejects broad permissions and linked files', async () => {
    const f = fixture();
    f.assemble();
    chmodSync(f.packageDir, 0o750);
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_PERMISSIONS',
    });
    chmodSync(f.packageDir, 0o700);
    const path = join(f.packageDir, 'vault-entries.json');
    chmodSync(path, 0o644);
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_PERMISSIONS',
    });
    chmodSync(path, 0o600);
    linkSync(path, join(f.root, 'other-link'));
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_MALFORMED',
    });
    renameSync(path, join(f.root, 'actual-entries'));
    symlinkSync(join(f.root, 'actual-entries'), path);
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      code: 'PACKAGE_MALFORMED',
    });
  });

  it('rejects role substitution and a false vault entry count', async () => {
    const f = fixture();
    f.assemble();
    updateManifest(f.packageDir, ({ files }) => {
      [files[0].role, files[1].role] = [files[1].role, files[0].role];
    });
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toThrow();
    updateManifest(f.packageDir, (manifest) => {
      const { files } = manifest;
      [files[0].role, files[1].role] = [files[1].role, files[0].role];
      manifest.vault = { stateVersion: 2, entryCount: 999 };
    });
    await expect(verifyCredentialRecoveryPackage(f.options)).rejects.toThrow();
  });

  it('leaves existing or linked targets untouched, including when overwrite is requested', async () => {
    const f = fixture();
    f.assemble();
    const source = readFiles(f.source);
    mkdirSync(f.targetDataDir);
    symlinkSync(join(f.source, 'config'), join(f.targetDataDir, 'config'));
    await expect(
      restoreCredentialRecoveryPackage({ ...f.options, overwrite: true }),
    ).rejects.toMatchObject({ code: 'RESTORE_TARGET_EXISTS' });
    expect(readFiles(f.source)).toEqual(source);
    expect(readdirSync(f.targetDataDir)).toEqual(['config']);
    await expect(
      restoreCredentialRecoveryPackage({
        ...f.options,
        targetDataDir: join(f.targetDataDir, 'config', 'restored'),
      }),
    ).rejects.toThrow();
    expect(readFiles(f.source)).toEqual(source);
  });

  it('stages all writes privately, cleans up failures and emits safe errors', async () => {
    const f = fixture();
    f.assemble();
    writeFileSync(f.rawEnv.MEMPHIS_SECURITY_AUDIT_LOG_PATH, '', { mode: 0o600 });
    const before = readdirSync(f.root).sort();
    fault.armed = true;
    await expect(restoreCredentialRecoveryPackage(f.options)).rejects.toMatchObject({
      name: 'CredentialPackageError',
      code: 'CREDENTIAL_CHECK_FAILED',
    });
    expect(fault.armed).toBe(false);
    expect(readdirSync(f.root).sort()).toEqual(before);
    expect(existsSync(f.targetDataDir)).toBe(false);
    expect(readFileSync(f.rawEnv.MEMPHIS_SECURITY_AUDIT_LOG_PATH, 'utf8')).not.toContain(
      'synthetic-sensitive-error',
    );
  });
});
