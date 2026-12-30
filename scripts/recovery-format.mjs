// Shared recovery-set format contract for BOTH archive writers (CLI and the
// plain-Node runner). Keeping this in one module prevents the standard archive
// manifest from drifting between writers the same way the exclude lists did.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const RECOVERY_MANIFEST_FILENAME = '.memphis-recovery-manifest.json';
export const STANDARD_ARCHIVE_FORMAT = 'memphis-standard-backup-v1';
export const STANDARD_SOUL_POLICY_ARCHIVE_FORMAT = 'memphis-standard-backup-v2-soul-policy';
const STANDARD_SOUL_POLICY_PATH = '.memphis-recovery-soul-policy.json';
export const LEGACY_CREDENTIAL_PACKAGE_FORMAT = 'memphis-credential-recovery-v1';
export const CREDENTIAL_PACKAGE_FORMAT = 'memphis-credential-recovery-v2';
export const RECOVERY_SET_FORMAT = 'memphis-recovery-set-v1';

/**
 * One inventory of what the recovery set contains, which class can restore
 * each item, and what is deliberately external. Standard archives must never
 * carry credential material; credential packages must never carry the
 * plaintext vault pepper.
 */
export const RECOVERY_COVERAGE = Object.freeze([
  Object.freeze({
    id: 'chains',
    description: 'Append-only memory chains (blocks and hashes)',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-chains',
  }),
  Object.freeze({
    id: 'sqlite-snapshots',
    description:
      'Runtime and data SQLite databases snapshotted with the SQLite backup API (including committed WAL rows)',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-sqlite-snapshots',
  }),
  Object.freeze({
    id: 'case-index',
    description: 'Derived case index captured through the SQLite backup API',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-case-index',
  }),
  Object.freeze({
    id: 'embeddings',
    description: 'Semantic embedding index files',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-embeddings',
  }),
  Object.freeze({
    id: 'config',
    description: 'Non-secret runtime configuration and redacted dotenv snapshot',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-redacted-config',
  }),
  Object.freeze({
    id: 'scheduler',
    description: 'Scheduler tasks and persisted backup evidence',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-scheduler-state',
  }),
  Object.freeze({
    id: 'grants',
    description:
      'Persistent tool policy in runtime SQLite when present. Transient session grants are excluded.',
    standardArchive: 'included',
    credentialPackage: 'excluded',
    capability: 'restore-grants',
  }),
  Object.freeze({
    id: 'identity-public',
    description: 'Public DID document',
    standardArchive: 'included',
    credentialPackage: 'included',
    capability: 'restore-public-identity',
  }),
  Object.freeze({
    id: 'vault-secret-material',
    description: 'Encrypted vault state and vault entries',
    standardArchive: 'excluded',
    credentialPackage: 'included',
    capability: 'restore-vault-secret-material',
  }),
  Object.freeze({
    id: 'credential-state',
    description: 'Operator verifier configuration and encrypted credential entries',
    standardArchive: 'excluded',
    credentialPackage: 'included',
    capability: 'restore-credential-state',
  }),
  Object.freeze({
    id: 'external-key-material',
    description:
      'Vault pepper, operator passphrase and recovery answer supplied externally; never written into any archive or package',
    standardArchive: 'excluded',
    credentialPackage: 'external',
    capability: 'requires-external-key-material',
  }),
]);

function coverageForClass(field, value) {
  return RECOVERY_COVERAGE.filter((item) => item[field] === value).map((item) => item.capability);
}

function normalizeIdentity(identity) {
  if (!identity || typeof identity !== 'object') return null;
  const did = typeof identity.did === 'string' ? identity.did.trim() : '';
  const publicKeyHex =
    typeof identity.publicKeyHex === 'string' ? identity.publicKeyHex.trim() : '';
  if (!/^did:key:ed25519:[a-f0-9]{64}$/.test(did)) return null;
  if (!/^[a-f0-9]{64}$/.test(publicKeyHex) || did !== `did:key:ed25519:${publicKeyHex}`)
    return null;
  return { did, publicKeyHex, algorithm: 'ed25519' };
}

function normalizeDatabases(databases) {
  if (!Array.isArray(databases)) return [];
  return databases.map((entry) => ({
    stagedPath: entry.stagedPath,
    archivePath: typeof entry?.archivePath === 'string' ? entry.archivePath : null,
    role: entry?.role === 'runtime' ? 'runtime' : 'data-dir',
    bytes: Number.isSafeInteger(entry?.bytes) && entry.bytes >= 0 ? entry.bytes : 0,
  }));
}

export function buildStandardRecoveryManifest(input = {}) {
  const createdAt =
    typeof input.createdAt === 'string' && Number.isFinite(Date.parse(input.createdAt))
      ? input.createdAt
      : new Date().toISOString();
  const files = input.files ?? [];
  const paths = files.map((file) => file.path);
  const hasRedactedSoulPolicy = paths.includes(STANDARD_SOUL_POLICY_PATH);
  const databases = normalizeDatabases(input.databaseSnapshots);
  const present = {
    chains: input.watermark?.chains?.some((item) => item.blocks > 0),
    'sqlite-snapshots': databases.length > 0,
    'case-index': databases.some((item) => item.archivePath?.endsWith('case-index.sqlite')),
    embeddings: input.watermark?.projections?.embeddings?.length > 0,
    config:
      hasRedactedSoulPolicy ||
      paths.some((path) => path.startsWith('config/') || path === '.env-redacted'),
    scheduler: paths.includes('config/scheduler/tasks.json'),
    grants: databases.some((item) => item.role === 'runtime') && input.hasToolPolicy === true,
    'identity-public': Boolean(input.identity),
  };
  return {
    schemaVersion: 1,
    // A v1 reader cannot materialize the redacted policy alias. Its strict
    // format check must refuse this variant rather than silently omit policy.
    format: hasRedactedSoulPolicy ? STANDARD_SOUL_POLICY_ARCHIVE_FORMAT : STANDARD_ARCHIVE_FORMAT,
    archiveKind: 'standard',
    ...(hasRedactedSoulPolicy
      ? {
          soulPolicyPlacement: {
            archivePath: STANDARD_SOUL_POLICY_PATH,
            restorePath: 'config/soul-manifest.json',
            legacyTier2Verifier: 'excluded',
          },
        }
      : {}),
    createdAt,
    ...(typeof input.archiveFile === 'string' && input.archiveFile
      ? { archiveFile: input.archiveFile }
      : {}),
    files,
    capabilities: RECOVERY_COVERAGE.filter((item) => present[item.id]).map(
      (item) => item.capability,
    ),
    doesNotRestore: coverageForClass('standardArchive', 'excluded'),
    requiresCredentialPackageFor: coverageForClass('credentialPackage', 'included').filter(
      (capability) => !coverageForClass('standardArchive', 'included').includes(capability),
    ),
    externalKeyMaterialRequired: ['MEMPHIS_VAULT_PEPPER'],
    coverage: RECOVERY_COVERAGE.map((item) => ({ ...item, captured: Boolean(present[item.id]) })),
    identity: normalizeIdentity(input.identity),
    databases,
    watermark: input.watermark ?? null,
    consistency: {
      sqlite: 'sqlite-backup-api',
      chainsAndIndexes: 'watermark',
      tarWarningsAreNotConsistency: true,
    },
    captureWindow: input.captureWindow ?? null,
  };
}

function parseJsonOrThrow(value, label) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid ${label}: not valid JSON`);
  }
}

export function parseStandardRecoveryManifest(value) {
  const raw = parseJsonOrThrow(value, 'standard recovery manifest');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid standard recovery manifest: expected object');
  }
  if (raw.schemaVersion !== 1) {
    throw new Error('Invalid standard recovery manifest: unsupported schemaVersion');
  }
  if (
    raw.format !== STANDARD_ARCHIVE_FORMAT &&
    raw.format !== STANDARD_SOUL_POLICY_ARCHIVE_FORMAT
  ) {
    throw new Error('Invalid standard recovery manifest: unsupported format');
  }
  if (raw.archiveKind !== 'standard') {
    throw new Error('Invalid standard recovery manifest: unexpected archiveKind');
  }
  if (!Array.isArray(raw.capabilities)) {
    throw new Error('Invalid standard recovery manifest: missing capabilities');
  }
  if (!raw.capabilities.every((capability) => typeof capability === 'string' && capability)) {
    throw new Error('Invalid standard recovery manifest: invalid capability entry');
  }
  if (!Array.isArray(raw.doesNotRestore)) {
    throw new Error('Invalid standard recovery manifest: missing doesNotRestore');
  }
  if (
    !Array.isArray(raw.externalKeyMaterialRequired) ||
    !raw.externalKeyMaterialRequired.includes('MEMPHIS_VAULT_PEPPER')
  ) {
    throw new Error('Invalid standard recovery manifest: external key material not declared');
  }
  if (!raw.consistency || raw.consistency.sqlite !== 'sqlite-backup-api') {
    throw new Error('Invalid standard recovery manifest: consistency method missing');
  }
  if (!Array.isArray(raw.coverage) || raw.coverage.length === 0) {
    throw new Error('Invalid standard recovery manifest: coverage inventory missing');
  }
  if (raw.identity !== null && raw.identity !== undefined) {
    const identity = normalizeIdentity(raw.identity);
    if (!identity) {
      throw new Error('Invalid standard recovery manifest: malformed identity');
    }
  }
  if (
    !Array.isArray(raw.files) ||
    !Array.isArray(raw.databases) ||
    !raw.watermark ||
    !Number.isFinite(Date.parse(raw.createdAt)) ||
    !/^[a-zA-Z0-9_-]+[.]tar[.]gz$/.test(raw.archiveFile)
  ) {
    throw new Error('Invalid recovery inventory');
  }
  // Watermark discriminator: version 2 (modern) requires a full block digest
  // per chain. Historical v1/v2-soul manifests without the discriminator keep
  // the legacy head-only watermark and are verified read-only as weaker
  // evidence; they are never rewritten or upgraded in place.
  const watermark = raw.watermark;
  if (
    typeof watermark !== 'object' ||
    Array.isArray(watermark) ||
    !Array.isArray(watermark.chains)
  ) {
    throw new Error('Invalid recovery watermark');
  }
  if (watermark.version !== undefined) {
    if (watermark.version !== 2) {
      throw new Error('Invalid standard recovery manifest: unsupported watermark version');
    }
    for (const chain of watermark.chains) {
      if (!chain || !/^[a-f0-9]{64}$/.test(chain.blocksDigest ?? '')) {
        throw new Error('Invalid standard recovery manifest: missing required chain block digest');
      }
    }
  } else {
    for (const chain of watermark.chains) {
      if (chain && Object.hasOwn(chain, 'blocksDigest')) {
        throw new Error(
          'Invalid standard recovery manifest: block digest without watermark version',
        );
      }
    }
  }
  const canonical = buildStandardRecoveryManifest({
    ...raw,
    hasToolPolicy: raw.capabilities.includes('restore-grants'),
    databaseSnapshots: raw.databases,
  });
  if (!isDeepStrictEqual(canonical, raw)) throw new Error('Inconsistent standard manifest');
  return raw;
}

export function buildCredentialPackageManifest(input = {}) {
  const createdAt =
    typeof input.createdAt === 'string' && Number.isFinite(Date.parse(input.createdAt))
      ? input.createdAt
      : new Date().toISOString();
  const identity = normalizeIdentity(input.identity);
  if (!identity) throw new Error('Credential package requires a valid public DID identity');
  return {
    schemaVersion: input.authentication ? 2 : 1,
    format: input.authentication ? CREDENTIAL_PACKAGE_FORMAT : LEGACY_CREDENTIAL_PACKAGE_FORMAT,
    kind: 'credential-recovery',
    packageId: input.packageId,
    createdAt,
    capabilities: coverageForClass('credentialPackage', 'included'),
    requiresExternalKeyMaterial: ['MEMPHIS_VAULT_PEPPER'],
    notIncluded: [
      'MEMPHIS_VAULT_PEPPER',
      'operator-passphrase',
      'recovery-answer',
      'MEMPHIS_TIER2_PASSPHRASE',
    ],
    files: Array.isArray(input.files) ? input.files : [],
    identity,
    vault: input.vault ?? null,
    pairedStandardArchive: input.pairedStandardArchive ?? null,
    ...(input.authentication ? { authentication: input.authentication } : {}),
  };
}

export function parseCredentialPackageManifest(value) {
  const raw = parseJsonOrThrow(value, 'credential package manifest');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid credential package manifest: expected object');
  }
  const legacy = raw.schemaVersion === 1 && raw.format === LEGACY_CREDENTIAL_PACKAGE_FORMAT;
  const authenticated = raw.schemaVersion === 2 && raw.format === CREDENTIAL_PACKAGE_FORMAT;
  if (!legacy && !authenticated) throw new Error('Unsupported credential package version');
  if (authenticated) {
    const auth = raw.authentication;
    if (
      !auth ||
      typeof auth !== 'object' ||
      Array.isArray(auth) ||
      Object.keys(auth).length !== 3 ||
      auth.algorithm !== 'scrypt-hmac-sha256-v1' ||
      typeof auth.salt !== 'string' ||
      !/^[a-f0-9]{64}$/.test(auth.salt) ||
      typeof auth.tag !== 'string' ||
      !/^[a-f0-9]{64}$/.test(auth.tag)
    ) {
      throw new Error('Invalid credential package authentication');
    }
    const vault = raw.vault;
    if (
      !vault ||
      typeof vault !== 'object' ||
      Array.isArray(vault) ||
      Object.keys(vault).length !== 2 ||
      vault.stateVersion !== 2 ||
      !Number.isSafeInteger(vault.entryCount) ||
      vault.entryCount < 1
    ) {
      throw new Error('Invalid authenticated credential package vault inventory');
    }
  } else if (Object.hasOwn(raw, 'authentication')) {
    throw new Error('Unexpected legacy credential package authentication');
  }
  if (raw.kind !== 'credential-recovery') {
    throw new Error('Invalid credential package manifest: unexpected kind');
  }
  if (typeof raw.packageId !== 'string' || !/^[a-zA-Z0-9._:-]{8,128}$/.test(raw.packageId)) {
    throw new Error('Invalid credential package manifest: malformed packageId');
  }
  if (
    !Array.isArray(raw.capabilities) ||
    !raw.capabilities.includes('restore-vault-secret-material')
  ) {
    throw new Error('Invalid credential package manifest: missing capabilities');
  }
  if (
    !Array.isArray(raw.requiresExternalKeyMaterial) ||
    !raw.requiresExternalKeyMaterial.includes('MEMPHIS_VAULT_PEPPER')
  ) {
    throw new Error('Invalid credential package manifest: external key material not declared');
  }
  if (!normalizeIdentity(raw.identity)) {
    throw new Error('Invalid credential package manifest: malformed identity');
  }
  if (!Array.isArray(raw.files) || raw.files.length === 0 || raw.files.length > 4) {
    throw new Error('Invalid credential package manifest: invalid files list');
  }
  for (const file of raw.files) {
    if (
      !file ||
      typeof file !== 'object' ||
      typeof file.path !== 'string' ||
      !/^[a-zA-Z0-9._-]+$/.test(file.path) ||
      file.path.startsWith('.') ||
      typeof file.role !== 'string' ||
      !file.role ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      Object.keys(file).length !== 4
    ) {
      throw new Error('Invalid credential package manifest: malformed file entry');
    }
  }
  const pair = raw.pairedStandardArchive;
  if (
    pair !== null &&
    (!pair ||
      typeof pair.file !== 'string' ||
      !/^[^/\\]+[.]tar[.]gz$/.test(pair.file) ||
      typeof pair.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(pair.sha256) ||
      Object.keys(pair).length !== 2)
  ) {
    throw new Error('Invalid credential package pairing');
  }
  if (!isDeepStrictEqual(buildCredentialPackageManifest(raw), raw)) {
    throw new Error('Inconsistent credential package manifest');
  }
  return raw;
}

export function parseRecoverySetManifest(value) {
  const raw = parseJsonOrThrow(value, 'recovery set manifest');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid recovery set manifest: expected object');
  }
  if (raw.schemaVersion !== 1 || raw.format !== RECOVERY_SET_FORMAT) {
    throw new Error('Invalid recovery set manifest: unsupported format');
  }
  if (typeof raw.complete !== 'boolean') {
    throw new Error('Invalid recovery set manifest: complete flag missing');
  }
  if (
    !raw.standardArchive ||
    typeof raw.standardArchive.file !== 'string' ||
    !/^[a-f0-9]{64}$/.test(raw.standardArchive.sha256 ?? '')
  ) {
    throw new Error('Invalid recovery set manifest: malformed standard archive reference');
  }
  if (
    raw.complete &&
    (!raw.verification?.drillOk ||
      !raw.verification?.credentialOk ||
      !Number.isFinite(Date.parse(raw.verification?.verifiedAt)) ||
      !raw.credentialPackage?.packageId ||
      !/^[a-f0-9]{64}$/.test(raw.credentialPackage?.manifestSha256))
  ) {
    throw new Error('Unverified recovery set');
  }
  return raw;
}

const SECRET_BASENAMES = [
  /^vault-state\.json(\..*)?$/i,
  /^vault-entries\.json(\..*)?$/i,
  /^\.tier2-passphrase(\..*)?$/i,
  /^\.github-pat(\..*)?$/i,
  /^operator\.json/i,
  /^tier3-sessions\.json/i,
  /^vault-(state|entries)\.json/i,
];

/**
 * Credential material that must never ride inside a standard archive.
 * `.env-redacted` is the deliberate non-secret dotenv snapshot and is allowed.
 */
export function isCredentialArchivePath(entryPath) {
  const normalized = String(entryPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/$/, '');
  if (!normalized) return false;
  const base = normalized.split('/').pop() ?? '';
  if (
    normalized.split('/').some((part) => ['vault', 'site-secrets', 'site-recover'].includes(part))
  )
    return true;
  if (normalized === '.env-redacted') return false;
  if (/^\.env(?:$|[.-])/i.test(base)) return true;
  return SECRET_BASENAMES.some((pattern) => pattern.test(base));
}

const WATERMARK_FILE_LIMIT = 1024 ** 3;

/**
 * Bounded, no-follow streaming digest for source/watermark files. Enumeration
 * and read failures are fail-closed: an unreadable chain or index must not be
 * recorded as an empty or "unreadable" generation.
 */
export function hashRegularFileBounded(path, maxBytes = WATERMARK_FILE_LIMIT) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 0 || stat.size > maxBytes) {
      throw new Error('Recovery watermark refuses an unsupported file');
    }
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let total = 0;
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      total += count;
      if (total > stat.size) {
        throw new Error('Recovery watermark file changed while reading');
      }
      hash.update(chunk.subarray(0, count));
    }
    if (total !== stat.size) {
      throw new Error('Recovery watermark file changed while reading');
    }
    return { bytes: total, sha256: hash.digest('hex') };
  } finally {
    closeSync(fd);
  }
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function listJsonFiles(dir, prefix = '') {
  if (!lstatOrNull(dir)) return [];
  const out = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsonFiles(full, rel));
    } else if (entry.isFile()) {
      out.push({ rel, full });
    } else if (entry.isSymbolicLink()) {
      throw new Error('Recovery watermark refuses a linked source entry');
    }
  }
  return out;
}

/**
 * Watermark of the chain and derived-index state at one capture instant.
 * It records counts and content digests (full chain block digest, not only
 * the head) so a backup can state which generation it observed; tar's "file
 * changed as we read it" warning is explicitly not treated as evidence of
 * consistency. Any enumeration or read failure fails closed.
 */
export function captureRecoveryWatermark(memphisRoot) {
  const root = String(memphisRoot);
  const chainsDir = join(root, 'chains');
  const groups = new Map();
  if (lstatOrNull(chainsDir)) {
    if (!lstatOrNull(chainsDir).isDirectory()) throw new Error('Invalid chain directory');
    const collect = (dir, rel) => {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          collect(join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
        } else if (entry.isSymbolicLink()) {
          throw new Error('Recovery watermark refuses a linked chain entry');
        } else if (entry.isFile() && entry.name.endsWith('.json')) {
          const key = rel || '.';
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ name: entry.name, full: join(dir, entry.name) });
        }
      }
    };
    collect(chainsDir, '');
  }
  const chains = [...groups.entries()]
    .map(([directory, files]) => {
      files.sort((a, b) => a.name.localeCompare(b.name));
      const hashes = files.map((file) => ({
        name: file.name,
        ...hashRegularFileBounded(file.full),
      }));
      const blocksDigest = createHash('sha256')
        .update(hashes.map((file) => `${file.name}\0${file.sha256}\n`).join(''))
        .digest('hex');
      const last = hashes[hashes.length - 1];
      return {
        directory,
        blocks: files.length,
        blocksDigest,
        lastBlockFile: last?.name ?? null,
        lastBlockSha256: last?.sha256 ?? null,
      };
    })
    .sort((a, b) => a.directory.localeCompare(b.directory));

  const embeddingFiles = [];
  for (const candidate of [
    join(root, 'embed', 'index-v1.json'),
    join(root, 'embed', 'index-v1.ndjson'),
    join(root, 'embed', 'embed-index.ndjson'),
    join(root, 'embed', 'embed-index.json'),
    join(root, 'embed-index.json'),
  ]) {
    if (!lstatOrNull(candidate)) continue;
    const digest = hashRegularFileBounded(candidate);
    embeddingFiles.push({
      path: relative(root, candidate).split(sep).join('/'),
      bytes: digest.bytes,
      sha256: digest.sha256,
    });
  }
  for (const { rel, full } of listJsonFiles(join(root, 'embeddings'))) {
    if (!rel.endsWith('.json')) continue;
    const digest = hashRegularFileBounded(full);
    embeddingFiles.push({
      path: `embeddings/${rel}`,
      bytes: digest.bytes,
      sha256: digest.sha256,
    });
  }
  embeddingFiles.sort((a, b) => a.path.localeCompare(b.path));

  const caseIndexPath = join(root, 'case-index.sqlite');
  let caseIndex = null;
  if (lstatOrNull(caseIndexPath)) {
    const digest = hashRegularFileBounded(caseIndexPath);
    caseIndex = {
      path: 'case-index.sqlite',
      bytes: digest.bytes,
      sha256: digest.sha256,
    };
  }

  return {
    version: 2,
    capturedAt: new Date().toISOString(),
    chains,
    projections: {
      embeddings: embeddingFiles,
      caseIndex,
    },
  };
}

export function compareRecoveryWatermarks(before, after) {
  const changed = [];
  if (JSON.stringify(before?.chains ?? null) !== JSON.stringify(after?.chains ?? null)) {
    changed.push('chains');
  }
  if (JSON.stringify(before?.projections ?? null) !== JSON.stringify(after?.projections ?? null)) {
    changed.push('projections');
  }
  return { stable: changed.length === 0, changed };
}
