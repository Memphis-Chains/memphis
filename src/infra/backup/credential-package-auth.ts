/** Domain-separated authenticated credential manifest v2.
 *
 * The external vault pepper is already needed to recover the encrypted vault.
 * Derive a separate MAC key with a random per-package salt and fixed scrypt
 * parameters, never an attacker-supplied work factor or a key in the archive.
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

import {
  CREDENTIAL_PACKAGE_FORMAT,
  parseCredentialPackageManifest,
  type AuthenticatedCredentialPackageManifest,
  type CredentialPackageManifest,
} from './recovery-format.js';

const DOMAIN = 'memphis-credential-package-auth-v2';
const ALGORITHM = 'scrypt-hmac-sha256-v1' as const;

// At this boundary the shared parser has validated the finite v2 schema.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(record[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

function computeMac(manifest: AuthenticatedCredentialPackageManifest, pepper: string): Buffer {
  const { authentication, ...body } = manifest;
  const authMetadata = { algorithm: authentication.algorithm, salt: authentication.salt };
  const salt = Buffer.concat([
    Buffer.from(DOMAIN + '\0', 'utf8'),
    Buffer.from(authMetadata.salt, 'hex'),
  ]);
  const key = scryptSync(pepper, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
  try {
    return createHmac('sha256', key)
      .update(DOMAIN + '\0', 'utf8')
      .update(canonicalJson({ ...body, authentication: authMetadata }), 'utf8')
      .digest();
  } finally {
    key.fill(0);
  }
}

/** Only for an independently trusted freshly captured source, never a migration of v1 media. */
export function authenticateFreshCredentialManifest(
  manifest: CredentialPackageManifest,
  pepper: string,
): AuthenticatedCredentialPackageManifest {
  const candidate = parseCredentialPackageManifest({
    ...manifest,
    schemaVersion: 2,
    format: CREDENTIAL_PACKAGE_FORMAT,
    authentication: {
      algorithm: ALGORITHM,
      salt: randomBytes(32).toString('hex'),
      tag: '0'.repeat(64),
    },
  });
  if (candidate.schemaVersion !== 2) throw new Error('Unsupported credential package version');
  const tag = computeMac(candidate, pepper);
  candidate.authentication.tag = tag.toString('hex');
  tag.fill(0);
  return candidate;
}

export function credentialManifestMacMatches(
  manifest: AuthenticatedCredentialPackageManifest,
  pepper: string,
): boolean {
  const expected = computeMac(manifest, pepper);
  const actual = Buffer.from(manifest.authentication.tag, 'hex');
  try {
    return actual.length === expected.length && timingSafeEqual(expected, actual);
  } finally {
    expected.fill(0);
    actual.fill(0);
  }
}
