// Type declarations for recovery-format.mjs (shared by the CLI and the
// plain-Node backup runner). Listed in knip.json's ignore for the same reason
// as backup-db-snapshot.d.mts: consumed by the compiler, not imported at runtime.

export const RECOVERY_MANIFEST_FILENAME: string;
export const STANDARD_ARCHIVE_FORMAT: 'memphis-standard-backup-v1';
export const STANDARD_SOUL_POLICY_ARCHIVE_FORMAT: 'memphis-standard-backup-v2-soul-policy';
export const CREDENTIAL_PACKAGE_FORMAT: 'memphis-credential-recovery-v2';
export const LEGACY_CREDENTIAL_PACKAGE_FORMAT: 'memphis-credential-recovery-v1';
export const RECOVERY_SET_FORMAT: 'memphis-recovery-set-v1';

export type RecoveryCoverageItem = {
  id: string;
  description: string;
  standardArchive: 'included' | 'excluded';
  credentialPackage: 'included' | 'excluded' | 'external';
  capability: string;
};

export const RECOVERY_COVERAGE: readonly RecoveryCoverageItem[];

export type RecoveryIdentity = {
  did: string;
  publicKeyHex: string;
  algorithm: 'ed25519';
};

export type RecoveryDatabaseSummary = {
  stagedPath: string;
  archivePath: string | null;
  role: 'data-dir' | 'runtime';
  bytes: number;
};

export type RecoveryWatermark = {
  /** Modern discriminator; historical v1/v2-soul manifests omit it. */
  version?: 2;
  capturedAt: string;
  chains: Array<{
    directory: string;
    blocks: number;
    blocksDigest?: string;
    lastBlockFile: string | null;
    lastBlockSha256: string | null;
  }>;
  projections: {
    embeddings: Array<{ path: string; bytes: number; sha256: string }>;
    caseIndex: { path: string; bytes: number; sha256: string } | null;
  };
};

export type StandardRecoveryManifest = {
  schemaVersion: 1;
  format: typeof STANDARD_ARCHIVE_FORMAT | typeof STANDARD_SOUL_POLICY_ARCHIVE_FORMAT;
  archiveKind: 'standard';
  soulPolicyPlacement?: {
    archivePath: '.memphis-recovery-soul-policy.json';
    restorePath: 'config/soul-manifest.json';
    legacyTier2Verifier: 'excluded';
  };
  files: Array<{ path: string; bytes: number; sha256: string }>;
  createdAt: string;
  archiveFile?: string;
  capabilities: string[];
  doesNotRestore: string[];
  requiresCredentialPackageFor: string[];
  externalKeyMaterialRequired: string[];
  coverage: RecoveryCoverageItem[];
  identity: RecoveryIdentity | null;
  databases: RecoveryDatabaseSummary[];
  watermark: RecoveryWatermark | null;
  consistency: {
    sqlite: 'sqlite-backup-api';
    chainsAndIndexes: 'watermark';
    tarWarningsAreNotConsistency: true;
  };
  captureWindow: { stable: boolean; changed: string[] } | null;
};

export function buildStandardRecoveryManifest(input?: {
  createdAt?: string;
  archiveFile?: string;
  identity?: unknown;
  files?: StandardRecoveryManifest['files'];
  hasToolPolicy?: boolean;
  databaseSnapshots?: unknown;
  watermark?: unknown;
  captureWindow?: unknown;
}): StandardRecoveryManifest;

export function parseStandardRecoveryManifest(value: unknown): StandardRecoveryManifest;

export type CredentialPackageFileEntry = {
  path: string;
  role: string;
  sha256: string;
  bytes: number;
};

type CredentialPackageManifestBody = {
  kind: 'credential-recovery';
  packageId: string;
  createdAt: string;
  capabilities: string[];
  requiresExternalKeyMaterial: string[];
  notIncluded: string[];
  files: CredentialPackageFileEntry[];
  identity: RecoveryIdentity;
  vault: unknown;
  pairedStandardArchive: { file: string; sha256: string } | null;
};

export type CredentialPackageAuthentication = {
  algorithm: 'scrypt-hmac-sha256-v1';
  salt: string;
  tag: string;
};
export type LegacyCredentialPackageManifest = CredentialPackageManifestBody & {
  schemaVersion: 1;
  format: typeof LEGACY_CREDENTIAL_PACKAGE_FORMAT;
};
export type AuthenticatedCredentialPackageManifest = CredentialPackageManifestBody & {
  schemaVersion: 2;
  format: typeof CREDENTIAL_PACKAGE_FORMAT;
  authentication: CredentialPackageAuthentication;
};
export type CredentialPackageManifest =
  | LegacyCredentialPackageManifest
  | AuthenticatedCredentialPackageManifest;

export function buildCredentialPackageManifest(input?: {
  createdAt?: string;
  packageId?: string;
  identity?: unknown;
  files?: CredentialPackageFileEntry[];
  vault?: unknown;
  pairedStandardArchive?: { file: string; sha256: string } | null;
  authentication?: CredentialPackageAuthentication;
}): CredentialPackageManifest;

export function parseCredentialPackageManifest(value: unknown): CredentialPackageManifest;

export type RecoverySetManifest = {
  schemaVersion: 1;
  format: typeof RECOVERY_SET_FORMAT;
  complete: boolean;
  createdAt?: string;
  standardArchive: { file: string; sha256: string };
  credentialPackage?: { dir?: string; packageId?: string; manifestSha256?: string } | null;
  verification?: {
    drillOk?: boolean;
    credentialOk?: boolean;
    verifiedAt?: string;
  };
};

export function parseRecoverySetManifest(value: unknown): RecoverySetManifest;

export function isCredentialArchivePath(entryPath: string): boolean;

export function captureRecoveryWatermark(memphisRoot: string): RecoveryWatermark;

export function hashRegularFileBounded(
  path: string,
  maxBytes?: number,
): { bytes: number; sha256: string };

export function compareRecoveryWatermarks(
  before: RecoveryWatermark | null | undefined,
  after: RecoveryWatermark | null | undefined,
): { stable: boolean; changed: string[] };
