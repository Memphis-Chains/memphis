/**
 * Protected credential recovery package (S4.2).
 *
 * Standard backup archives deliberately exclude vault material and the
 * operator verifier. This package carries only the explicitly protected
 * credential-state files, with owner-only permissions and a keyed manifest
 * binding the entire inventory, contents, identity and optional archive pair. It never carries the vault pepper, operator passphrase or recovery
 * answer: those are external key material supplied at verification/restore
 * time (documented in the manifest).
 */
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

import {
  authenticateFreshCredentialManifest,
  credentialManifestMacMatches,
} from './credential-package-auth.js';
import {
  buildCredentialPackageManifest,
  CREDENTIAL_PACKAGE_FORMAT,
  parseCredentialPackageManifest,
  type AuthenticatedCredentialPackageManifest,
  type CredentialPackageManifest,
} from './recovery-format.js';
import { getDataDir } from '../../config/paths.js';
import { writeSecurityAudit } from '../logging/security-audit.js';
import { resolveRustBridgePath } from '../runtime/install-root.js';
import {
  parseVaultEntries,
  resetActiveVault,
  VaultEntryError,
  VaultStateError,
  vaultDecrypt,
} from '../storage/rust-vault-adapter.js';
import { resolveVaultPath } from '../storage/vault-paths.js';

export class CredentialPackageError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CredentialPackageError';
    this.code = code;
  }
}

export interface CredentialPackageVerificationResult {
  schemaVersion: 2;
  format: typeof CREDENTIAL_PACKAGE_FORMAT;
  packageAuthenticated: true;
  packageId: string;
  manifest: AuthenticatedCredentialPackageManifest;
  manifestSha256: string;
  filesVerified: number;
  entriesChecked: number;
  entriesDecrypted: number;
  requiredKeysVerified: number;
  identity: { did: string; publicKeyHex: string; matched: true };
  externalKeyMaterial: { pepperProvided: true };
  verifiedAt: string;
}

interface DidFile {
  schemaVersion: 1;
  did: string;
  publicKeyHex: string;
  algorithm: 'ed25519';
  createdAt: string;
}

function sha256Bytes(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function deriveEd25519PublicHex(seed: Buffer): string {
  if (seed.length !== 32) {
    throw new CredentialPackageError('INVALID_SEED', 'identity seed has an invalid length');
  }
  const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  const key = Buffer.concat([pkcs8Prefix, seed]);
  try {
    const privateKey = createPrivateKey({ key, format: 'der', type: 'pkcs8' });
    const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    return spki.subarray(-32).toString('hex');
  } finally {
    key.fill(0);
  }
}

function validateDidFile(value: unknown): DidFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CredentialPackageError('DID_MALFORMED', 'public DID document is malformed');
  }
  const raw = value as Record<string, unknown>;
  const publicKeyHex = typeof raw.publicKeyHex === 'string' ? raw.publicKeyHex : '';
  const did = typeof raw.did === 'string' ? raw.did : '';
  if (
    raw.schemaVersion !== 1 ||
    raw.algorithm !== 'ed25519' ||
    !/^[a-f0-9]{64}$/.test(publicKeyHex) ||
    did !== `did:key:ed25519:${publicKeyHex}` ||
    typeof raw.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.createdAt)) ||
    !onlyFields(raw, ['schemaVersion', 'algorithm', 'publicKeyHex', 'did', 'createdAt'])
  ) {
    throw new CredentialPackageError('DID_MALFORMED', 'public DID document is malformed');
  }
  return {
    schemaVersion: 1,
    did,
    publicKeyHex,
    algorithm: 'ed25519',
    createdAt: raw.createdAt,
  };
}

function withRegularFile<T>(path: string, code: string, read: (fd: number, stat: Stats) => T): T {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile())
        throw new CredentialPackageError(code, 'expected a regular recovery file');
      return read(fd, stat);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof CredentialPackageError) throw error;
    throw new CredentialPackageError(code, 'required recovery file is unreadable');
  }
}

const PAIRED_ARCHIVE_LIMIT = 1024 ** 3;

function archiveReference(path: string) {
  return withRegularFile(path, 'PAIRED_ARCHIVE_MISSING', (fd, stat) => {
    if (stat.size < 0 || stat.size > PAIRED_ARCHIVE_LIMIT) {
      throw new CredentialPackageError(
        'PAIRED_ARCHIVE_TOO_LARGE',
        'paired archive exceeds the supported size limit',
      );
    }
    const hash = createHash('sha256');
    const chunk = Buffer.alloc(1024 * 1024);
    let total = 0;
    for (;;) {
      const bytes = readSync(fd, chunk, 0, chunk.length, null);
      if (bytes === 0) break;
      total += bytes;
      if (total > stat.size) {
        throw new CredentialPackageError(
          'PAIRED_ARCHIVE_CHANGED',
          'paired archive changed while being read',
        );
      }
      hash.update(chunk.subarray(0, bytes));
    }
    if (total !== stat.size) {
      throw new CredentialPackageError(
        'PAIRED_ARCHIVE_CHANGED',
        'paired archive changed while being read',
      );
    }
    return { file: basename(path), sha256: hash.digest('hex') };
  });
}

function checkOwnerOnly(stat: Stats, isDir: boolean): void {
  if (isDir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
    throw new CredentialPackageError(
      'PACKAGE_MALFORMED',
      'credential package contains a non-regular entry',
    );
  }
  if (
    (stat.mode & (isDir ? 0o7077 : 0o7177)) !== 0 ||
    (process.geteuid && stat.uid !== process.geteuid())
  ) {
    throw new CredentialPackageError(
      'PACKAGE_PERMISSIONS',
      'credential package must be owner-only (0700 directory, 0600 files)',
    );
  }
}

function safeVaultError(error: unknown): CredentialPackageError {
  if (error instanceof CredentialPackageError) return error;
  if (error instanceof VaultStateError) {
    return new CredentialPackageError(error.code, 'vault state cannot be authenticated');
  }
  if (error instanceof VaultEntryError) {
    return new CredentialPackageError(error.code, 'vault credential entry check failed');
  }
  return new CredentialPackageError(
    'CREDENTIAL_CHECK_FAILED',
    'vault credential package check failed',
  );
}

const roles = new Map([
  ['vault-state.json', 'vault-state'],
  ['vault-entries.json', 'vault-entries'],
  ['did.json', 'identity-public'],
  ['operator.json', 'operator-config'],
]);

type PackageFiles = Map<string, Buffer>;
type VerificationOptions = {
  packageDir: string;
  rawEnv?: NodeJS.ProcessEnv;
  requiredKeys?: string[];
  /** Pure isolated verification: no live security-audit write side effect. */
  suppressAudit?: boolean;
};

function onlyFields(value: object, fields: string[]) {
  return Object.keys(value).every((key) => fields.includes(key));
}

function parseFile(bytes: Buffer, code: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new CredentialPackageError(code, 'recovery file contains malformed JSON');
  }
}

function validateOperatorConfig(bytes: Buffer) {
  const config = parseFile(bytes, 'OPERATOR_CONFIG_MALFORMED') as Record<string, unknown>;
  if (
    !config ||
    config.schemaVersion !== 1 ||
    !onlyFields(config, [
      'schemaVersion',
      'salt',
      'passphraseHash',
      'recoveryHash',
      'recoveryQuestionHint',
      'createdAt',
      'updatedAt',
    ]) ||
    typeof config.salt !== 'string' ||
    !/^[0-9a-f]{32}$/.test(config.salt) ||
    ![config.recoveryHash, config.passphraseHash].every(
      (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v),
    ) ||
    typeof config.recoveryQuestionHint !== 'string' ||
    ![config.createdAt, config.updatedAt].every(
      (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)),
    )
  ) {
    throw new CredentialPackageError('OPERATOR_CONFIG_MALFORMED', 'operator verifier is malformed');
  }
}

function inspectContents(files: PackageFiles) {
  for (const requiredName of ['vault-state.json', 'vault-entries.json', 'did.json']) {
    if (!files.has(requiredName)) {
      throw new CredentialPackageError('PACKAGE_INCOMPLETE', 'a required recovery file is missing');
    }
  }
  // The runtime reads v1 for compatibility and may auto-upgrade it on load.
  // Never package or pass that plaintext master key to the recovery reader.
  const state = parseFile(files.get('vault-state.json')!, 'VAULT_STATE_MALFORMED') as Record<
    string,
    unknown
  >;
  if (state?.version !== 2) {
    throw new CredentialPackageError(
      'VAULT_STATE_UNSUPPORTED_VERSION',
      'protected recovery requires encrypted vault v2',
    );
  }
  if (!onlyFields(state, ['version', 'salt', 'encryptedMasterKey', 'iv', 'tag'])) {
    throw new CredentialPackageError('VAULT_STATE_MALFORMED', 'unexpected vault state fields');
  }
  const entries = parseFile(files.get('vault-entries.json')!, 'VAULT_ENTRIES_MALFORMED');
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        !onlyFields(entry, ['key', 'encrypted', 'iv', 'id', 'tag', 'createdAt', 'fingerprint']),
    )
  ) {
    throw new CredentialPackageError(
      'VAULT_ENTRIES_MALFORMED',
      'unexpected credential entry fields',
    );
  }
  if (entries.length === 0) {
    throw new CredentialPackageError('PACKAGE_EMPTY', 'credential package contains no credentials');
  }
  const operator = files.get('operator.json');
  if (operator) validateOperatorConfig(operator);
  const did = validateDidFile(parseFile(files.get('did.json')!, 'DID_MALFORMED'));
  return { did, entryCount: entries.length };
}

// Bound untrusted input before parsing or allocating, including files that
// grow after fstat. The larger entry list is still intentionally finite.
const MANIFEST_LIMIT = 64 * 1024;
const ENTRY_FILE_LIMIT = 64 * 1024 * 1024;
const SMALL_FILE_LIMIT = 1024 * 1024;

function fileLimit(name: string) {
  return name === 'manifest.json'
    ? MANIFEST_LIMIT
    : name === 'vault-entries.json'
      ? ENTRY_FILE_LIMIT
      : SMALL_FILE_LIMIT;
}

function readBounded(fd: number, stat: Stats, limit: number): Buffer {
  if (stat.size > limit || stat.size < 0 || !Number.isSafeInteger(stat.size)) {
    throw new CredentialPackageError(
      'PACKAGE_FILE_TOO_LARGE',
      'recovery file exceeds the supported size limit',
    );
  }
  const bytes = Buffer.alloc(stat.size + 1);
  let length = 0;
  while (length < bytes.length) {
    const count = readSync(fd, bytes, length, bytes.length - length, null);
    if (count === 0) break;
    length += count;
  }
  if (length !== stat.size) {
    throw new CredentialPackageError(
      'PACKAGE_FILE_CHANGED',
      'recovery file changed while being read',
    );
  }
  return bytes.subarray(0, length);
}

function readPackageFile(path: string) {
  return withRegularFile(path, 'PACKAGE_FILE_MISSING', (fd, stat) => {
    checkOwnerOnly(stat, false);
    return readBounded(fd, stat, fileLimit(basename(path)));
  });
}

function recoveryPepper(rawEnv: NodeJS.ProcessEnv): string {
  const pepper = rawEnv.MEMPHIS_VAULT_PEPPER?.trim();
  if (!pepper || pepper.length < 12) {
    throw new CredentialPackageError(
      'VAULT_PEPPER_REQUIRED',
      'external MEMPHIS_VAULT_PEPPER is required',
    );
  }
  return pepper;
}

function readPackage(packageDir: string, rawEnv: NodeJS.ProcessEnv, legacyInspection = false) {
  const dirStat = lstatSync(packageDir, { throwIfNoEntry: false });
  if (!dirStat)
    throw new CredentialPackageError('PACKAGE_MISSING', 'credential package does not exist');
  checkOwnerOnly(dirStat, true);
  const manifestRaw = readPackageFile(join(packageDir, 'manifest.json'));
  let manifest: CredentialPackageManifest;
  try {
    manifest = parseCredentialPackageManifest(parseFile(manifestRaw, 'PACKAGE_MANIFEST_MALFORMED'));
  } catch {
    throw new CredentialPackageError(
      'PACKAGE_MANIFEST_MALFORMED',
      'credential package manifest is malformed',
    );
  }
  if (legacyInspection) {
    if (manifest.schemaVersion !== 1) {
      throw new CredentialPackageError(
        'PACKAGE_INSPECTION_REQUIRES_LEGACY',
        'use authenticated verification for v2 packages',
      );
    }
  } else {
    if (manifest.schemaVersion !== 2) {
      throw new CredentialPackageError(
        'PACKAGE_AUTHENTICATION_REQUIRED',
        'legacy package is integrity-only; re-export from an independently trusted source',
      );
    }
    // Establish provenance of the full manifest before reading, interpreting
    // or decrypting credential files. No authentication downgrade is allowed.
    if (!credentialManifestMacMatches(manifest, recoveryPepper(rawEnv))) {
      throw new CredentialPackageError(
        'PACKAGE_AUTHENTICATION_FAILED',
        'credential package authentication failed',
      );
    }
  }
  const allowed = new Set(['manifest.json']);
  for (const file of manifest.files) {
    if (
      allowed.has(file.path) ||
      roles.get(file.path) !== file.role ||
      !onlyFields(file, ['path', 'role', 'sha256', 'bytes'])
    ) {
      throw new CredentialPackageError('PACKAGE_MALFORMED', 'unexpected or duplicate file role');
    }
    allowed.add(file.path);
  }
  let seenEntries = 0;
  const directory = opendirSync(packageDir);
  try {
    let entry: ReturnType<typeof directory.readSync>;
    while ((entry = directory.readSync()) !== null) {
      seenEntries += 1;
      if (seenEntries > allowed.size || !entry.isFile() || !allowed.has(entry.name)) {
        throw new CredentialPackageError(
          'PACKAGE_MALFORMED',
          'credential package contains an unexpected entry',
        );
      }
    }
  } finally {
    directory.closeSync();
  }
  const files: PackageFiles = new Map();
  for (const file of manifest.files) {
    const content = readPackageFile(join(packageDir, file.path));
    if (content.byteLength !== file.bytes || sha256Bytes(content) !== file.sha256) {
      throw new CredentialPackageError(
        'PACKAGE_CHECKSUM_MISMATCH',
        'credential package file failed checksum verification',
      );
    }
    files.set(file.path, content);
  }
  return { files, manifest, manifestSha256: sha256Bytes(manifestRaw) };
}

function writePrivate(path: string, content: Buffer | string) {
  writeFileSync(path, content, { mode: 0o600, flag: 'wx', flush: true });
  chmodSync(path, 0o600);
}

function authenticate(
  files: PackageFiles,
  did: DidFile,
  rawEnv: NodeJS.ProcessEnv,
  requiredKeys: string[],
) {
  const pepper = recoveryPepper(rawEnv);
  // The native adapter opens a write-capable journal beside the state and
  // optionally beside the dotenv path. Never let it replay the operator's
  // journal, mutate the package or re-read unverified files from it.
  const scratch = mkdtempSync(join(tmpdir(), 'memphis-verify-credentials-'));
  try {
    const statePath = join(scratch, 'vault-state.json');
    writePrivate(statePath, files.get('vault-state.json')!);
    const env = {
      MEMPHIS_VAULT_STATE_PATH: statePath,
      MEMPHIS_VAULT_ENTRIES_PATH: join(scratch, 'vault-entries.json'),
      MEMPHIS_VAULT_PEPPER: pepper,
      RUST_CHAIN_BRIDGE_PATH: resolveRustBridgePath(rawEnv),
      RUST_CHAIN_ENABLED: rawEnv.RUST_CHAIN_ENABLED,
    };
    const entries = parseVaultEntries(files.get('vault-entries.json')!.toString('utf8'), env);
    const keys = new Set(entries.map((entry) => entry.key));
    if (requiredKeys.some((key) => !keys.has(key))) {
      throw new CredentialPackageError(
        'MISSING_REQUIRED_KEY',
        'a required credential entry is missing',
      );
    }
    let seedHex: string | undefined;
    for (const entry of entries) {
      // The shared native decoder checks fingerprints and authentication
      // before returning UTF-8. Latest means last appended, as in the vault.
      const plaintext = vaultDecrypt(entry, env);
      if (entry.key === 'did_seed') seedHex = plaintext;
    }
    if (!seedHex)
      throw new CredentialPackageError('IDENTITY_SEED_MISSING', 'missing encrypted identity seed');
    if (!/^[a-fA-F0-9]{64}$/.test(seedHex)) {
      throw new CredentialPackageError('INVALID_SEED', 'identity seed has an invalid format');
    }
    const seed = Buffer.from(seedHex, 'hex');
    try {
      if (deriveEd25519PublicHex(seed) !== did.publicKeyHex) {
        throw new CredentialPackageError(
          'IDENTITY_MISMATCH',
          'encrypted identity seed does not match the public DID',
        );
      }
    } finally {
      seed.fill(0);
    }
    return entries.length;
  } finally {
    resetActiveVault();
    rmSync(scratch, { recursive: true, force: true });
  }
}

function verifiedSnapshot(options: VerificationOptions) {
  const rawEnv = options.rawEnv ?? process.env;
  try {
    const { files, manifest, manifestSha256 } = readPackage(resolve(options.packageDir), rawEnv);
    if (manifest.schemaVersion !== 2) {
      throw new CredentialPackageError(
        'PACKAGE_AUTHENTICATION_REQUIRED',
        'authenticated package required',
      );
    }
    const { did, entryCount } = inspectContents(files);
    if (did.did !== manifest.identity.did || did.publicKeyHex !== manifest.identity.publicKeyHex) {
      throw new CredentialPackageError(
        'IDENTITY_MISMATCH',
        'public DID does not match the manifest',
      );
    }
    const vault = manifest.vault as { stateVersion?: unknown; entryCount?: unknown };
    if (
      vault?.stateVersion !== 2 ||
      vault.entryCount !== entryCount ||
      !onlyFields(vault, ['stateVersion', 'entryCount'])
    ) {
      throw new CredentialPackageError(
        'PACKAGE_MALFORMED',
        'vault metadata does not match package',
      );
    }
    const requiredKeys = [...new Set(options.requiredKeys)];
    const entriesDecrypted = authenticate(files, did, rawEnv, requiredKeys);
    const result: CredentialPackageVerificationResult = {
      schemaVersion: 2,
      format: CREDENTIAL_PACKAGE_FORMAT,
      packageAuthenticated: true,
      packageId: manifest.packageId,
      manifest,
      manifestSha256,
      filesVerified: files.size,
      entriesChecked: entryCount,
      entriesDecrypted,
      requiredKeysVerified: requiredKeys.length,
      identity: { did: did.did, publicKeyHex: did.publicKeyHex, matched: true },
      externalKeyMaterial: { pepperProvided: true },
      verifiedAt: new Date().toISOString(),
    };
    if (!options.suppressAudit) {
      writeSecurityAudit(
        {
          action: 'system.backup.credential_package.verified',
          status: 'allowed',
          details: {
            filesVerified: files.size,
            entriesChecked: entryCount,
            entriesDecrypted,
            identityMatched: true,
            packageAuthenticated: true,
          },
        },
        rawEnv,
      );
    }
    return { result, files };
  } catch (error) {
    const safe = safeVaultError(error);
    if (!options.suppressAudit) {
      writeSecurityAudit(
        {
          action: 'system.backup.credential_package.verified',
          status: 'blocked',
          details: { code: safe.code },
        },
        rawEnv,
      );
    }
    throw safe;
  }
}

/** Read-only legacy corruption diagnosis. Never verifies provenance or returns
 * an authorized restore plan. No secret needed and no decryption or migration. */
export function inspectLegacyCredentialRecoveryPackage(packageDir: string) {
  const { manifest, files, manifestSha256 } = readPackage(resolve(packageDir), {}, true);
  return {
    packageId: manifest.packageId,
    manifestSha256,
    filesChecksumMatched: files.size,
    integrityOnly: true as const,
    packageAuthenticated: false as const,
    restoreAuthorized: false as const,
  };
}

/** Authenticate the full manifest and every encrypted entry, then match the newest DID seed. */
export async function verifyCredentialRecoveryPackage(
  options: VerificationOptions,
): Promise<CredentialPackageVerificationResult> {
  return verifiedSnapshot(options).result;
}

function checkFreshTarget(target: string, code: string) {
  if (lstatSync(target, { throwIfNoEntry: false })) {
    throw new CredentialPackageError(code, 'recovery requires a fresh destination');
  }
  for (let dir = dirname(target); dir !== dirname(dir); dir = dirname(dir)) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new CredentialPackageError(
        'UNSAFE_RECOVERY_PATH',
        'destination has an unsafe parent directory',
      );
    }
  }
}

function syncDirectory(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!['EINVAL', 'ENOTSUP', 'EBADF'].includes(code)) {
      throw new CredentialPackageError(
        'RECOVERY_SYNC_FAILED',
        'recovery directory could not be synchronized',
      );
    }
  } finally {
    closeSync(fd);
  }
}

/** Publish a complete set in one same-filesystem rename, never an in-place merge. */
function publish<T>(target: string, code: string, build: (stage: string) => T): T {
  checkFreshTarget(target, code);
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(parent, '.memphis-credential-package-'));
  try {
    chmodSync(stage, 0o700);
    const result = build(stage);
    syncDirectory(stage);
    checkFreshTarget(target, code);
    renameSync(stage, target);
    // Durability of the published directory entry; a failure after rename
    // leaves the complete output in place and reports the uncertainty.
    syncDirectory(target);
    syncDirectory(parent);
    return result;
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

/** Export only ciphertext, the public identity and the optional operator verifier. */
export async function createCredentialRecoveryPackage(options: {
  outDir: string;
  rawEnv?: NodeJS.ProcessEnv;
  dataDir?: string;
  archivePath?: string;
  requiredKeys?: string[];
}) {
  const rawEnv = options.rawEnv ?? process.env;
  try {
    const outDir = resolve(options.outDir);
    checkFreshTarget(outDir, 'PACKAGE_TARGET_EXISTS');
    const dataDir = options.dataDir ?? getDataDir(rawEnv);
    const source = (name: 'vault-state.json' | 'vault-entries.json') =>
      options.dataDir ? join(dataDir, name) : resolveVaultPath(name, rawEnv);
    const sources = [
      ['vault-state.json', source('vault-state.json'), 'VAULT_STATE_MISSING'],
      ['vault-entries.json', source('vault-entries.json'), 'VAULT_ENTRIES_MISSING'],
      ['did.json', join(dataDir, 'did.json'), 'DID_MISSING'],
    ];
    const operatorPath = join(dataDir, 'config', 'operator.json');
    if (lstatSync(operatorPath, { throwIfNoEntry: false })) {
      sources.push(['operator.json', operatorPath, 'OPERATOR_CONFIG_UNREADABLE']);
    }
    const files: PackageFiles = new Map();
    for (const [name, path, code] of sources) {
      files.set(
        name,
        withRegularFile(path, code, (fd, stat) => readBounded(fd, stat, fileLimit(name))),
      );
    }
    const { did, entryCount } = inspectContents(files);
    const stamp = new Date()
      .toISOString()
      .replace(/[-:.TZ]/g, '')
      .slice(0, 14);
    const packageId = `credential-${stamp}-${randomBytes(4).toString('hex')}`;
    const pairedStandardArchive = options.archivePath
      ? archiveReference(options.archivePath)
      : null;
    const manifest = authenticateFreshCredentialManifest(
      buildCredentialPackageManifest({
        packageId,
        identity: { did: did.did, publicKeyHex: did.publicKeyHex, algorithm: 'ed25519' },
        vault: { stateVersion: 2, entryCount },
        pairedStandardArchive,
        files: [...files].map(([path, bytes]) => ({
          path,
          role: roles.get(path)!,
          sha256: sha256Bytes(bytes),
          bytes: bytes.byteLength,
        })),
      }),
      recoveryPepper(rawEnv),
    );
    const verification = publish(outDir, 'PACKAGE_TARGET_EXISTS', (stage) => {
      for (const [name, bytes] of files) writePrivate(join(stage, name), bytes);
      writePrivate(join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      const { result } = verifiedSnapshot({ ...options, packageDir: stage });
      // Opening the live journal could replay an unfinished transaction.
      // Instead fail closed if a file changed while the export was verified.
      if (
        sources.some(
          ([name, path, code]) =>
            !withRegularFile(path, code, (fd, stat) =>
              readBounded(fd, stat, fileLimit(name)),
            ).equals(files.get(name)!),
        ) ||
        existsSync(operatorPath) !== files.has('operator.json')
      ) {
        throw new CredentialPackageError(
          'CREDENTIAL_SOURCE_CHANGED',
          'credential files changed during export',
        );
      }
      return result;
    });
    writeSecurityAudit(
      {
        action: 'system.backup.credential_package.created',
        status: 'allowed',
        details: {
          packageId,
          files: files.size,
          entriesChecked: verification.entriesChecked,
          entriesDecrypted: verification.entriesDecrypted,
          pairedArchive: pairedStandardArchive !== null,
        },
      },
      rawEnv,
    );
    return { ok: true as const, packageDir: outDir, packageId, manifest, verification };
  } catch (error) {
    throw safeVaultError(error);
  }
}

/** Restore to a new directory only. Never write into a running installation. */
export async function restoreCredentialRecoveryPackage(
  options: VerificationOptions & {
    targetDataDir: string;
    /** Retained for source compatibility. Existing directories are always refused. */
    overwrite?: boolean;
  },
) {
  try {
    const target = resolve(options.targetDataDir);
    if (target.startsWith(resolve(options.packageDir) + sep)) {
      throw new CredentialPackageError(
        'UNSAFE_RECOVERY_PATH',
        'refusing to alter the credential package',
      );
    }
    checkFreshTarget(target, 'RESTORE_TARGET_EXISTS');
    const { result, files } = verifiedSnapshot(options);
    publish(target, 'RESTORE_TARGET_EXISTS', (stage) => {
      for (const [name, bytes] of files) {
        const parent = name === 'operator.json' ? join(stage, 'config') : stage;
        if (parent !== stage) mkdirSync(parent, { mode: 0o700 });
        writePrivate(join(parent, name), bytes);
      }
    });
    return {
      ok: true as const,
      verification: result,
      restoredFiles: result.manifest.files.map((file) => file.role),
      identity: { did: result.identity.did, publicKeyHex: result.identity.publicKeyHex },
      externalKeyMaterialRequired: ['MEMPHIS_VAULT_PEPPER'] as ['MEMPHIS_VAULT_PEPPER'],
    };
  } catch (error) {
    throw safeVaultError(error);
  }
}

export { deriveEd25519PublicHex };
