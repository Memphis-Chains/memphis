/**
 * Fixed DTO contract for credential and provider diagnostics (S3).
 *
 * The operations are intentionally not generic callbacks: the provider
 * argument selects a configured adapter, never an arbitrary destination,
 * and every result carries fixed classification fields, timing, freshness
 * and no credential-derived material.
 */

export const PROVIDER_DIAGNOSTIC_PROVIDERS = ['minimax', 'anthropic', 'deepseek', 'glm'] as const;

export type DiagnosticProvider = (typeof PROVIDER_DIAGNOSTIC_PROVIDERS)[number];

export const PROVIDER_PROBE_QUOTA_LIMIT = 10;
export const PROVIDER_PROBE_QUOTA_WINDOW_MS = 15 * 60_000;
export const PROVIDER_PROBE_FRESHNESS_TTL_MS = 5 * 60_000;
export const PROVIDER_PROBE_DEFAULT_TIMEOUT_MS = 15_000;
export const PROVIDER_PROBE_MIN_TIMEOUT_MS = 100;
export const PROVIDER_PROBE_MAX_TIMEOUT_MS = 30_000;

export type DiagnosticVerificationLevel =
  | 'configuration'
  | 'local-decryption'
  | 'remote-authentication'
  | 'generation';

export type DiagnosticVerificationStatus = 'passed' | 'failed' | 'not-run' | 'unknown';

export type DiagnosticCredentialState =
  | 'missing'
  | 'placeholder'
  | 'present'
  | 'conflict'
  | 'decryptable'
  | 'decrypt-failed'
  | 'unavailable'
  | 'unknown';

export type DiagnosticCredentialSource = 'vault' | 'plaintext' | 'none' | 'conflict' | 'unknown';

export type DiagnosticOutcome =
  | 'configured'
  | 'not-configured'
  | 'placeholder'
  | 'conflict'
  | 'credential-error'
  | 'usable'
  | 'generated'
  | 'unsupported'
  | 'destination-denied'
  | 'unauthorized'
  | 'forbidden'
  | 'rate-limited'
  | 'model-or-endpoint-not-found'
  | 'bad-request'
  | 'provider-error'
  | 'network-error'
  | 'timeout'
  | 'cancelled'
  | 'invalid-response';

export type CredentialProbeOutcome =
  | 'usable'
  | 'not-configured'
  | 'placeholder'
  | 'conflict'
  | 'credential-error'
  | 'unsupported'
  | 'cancelled';

export interface DiagnosticVerification {
  level: DiagnosticVerificationLevel;
  status: DiagnosticVerificationStatus;
  checkedAt: string;
  durationMs: number;
  cached: boolean;
  stale: boolean;
  freshUntil: string;
}

export interface CredentialInspectResult {
  schemaVersion: 1;
  operation: 'credential.inspect';
  requestId: string;
  provider: string;
  credentialSource: DiagnosticCredentialSource;
  credentialState: DiagnosticCredentialState;
  outcome: DiagnosticOutcome;
  verification: DiagnosticVerification;
}

export interface CredentialProbeResult {
  schemaVersion: 1;
  operation: 'credential.probe';
  requestId: string;
  provider: string;
  credentialSource: DiagnosticCredentialSource;
  credentialState: DiagnosticCredentialState;
  outcome: CredentialProbeOutcome;
  verification: DiagnosticVerification;
}

export interface ProviderProbeResult {
  schemaVersion: 1;
  operation: 'provider.probe';
  requestId: string;
  provider: string;
  credentialSource: DiagnosticCredentialSource;
  credentialState: DiagnosticCredentialState;
  outcome: DiagnosticOutcome;
  verification: DiagnosticVerification;
}

export type ProviderDiagnosticResult =
  | CredentialInspectResult
  | CredentialProbeResult
  | ProviderProbeResult;

export function isProbeEvidenceStale(
  result: Pick<ProviderDiagnosticResult, 'verification'>,
  now: number = Date.now(),
): boolean {
  const freshUntil = Date.parse(result.verification.freshUntil);
  return !Number.isFinite(freshUntil) || now > freshUntil;
}

/**
 * Mark a stored/cached result with its freshness state as observed at `now`.
 * A result whose freshUntil has passed is marked stale; this never upgrades
 * stale evidence to a fresh claim.
 */
export function markCachedProbeEvidence<T extends ProviderDiagnosticResult>(
  result: T,
  now: number = Date.now(),
): T {
  return {
    ...result,
    verification: {
      ...result.verification,
      cached: true,
      stale: isProbeEvidenceStale(result, now),
    },
  };
}
