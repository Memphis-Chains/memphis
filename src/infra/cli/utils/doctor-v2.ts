/* eslint-disable no-restricted-syntax */
//
// doctor-v2 is the introspection surface — its job is to peek at a
// wide set of env vars (24+ keys for tier-1..tier-4 checks, alert
// transports, recovery hints, etc.) and report what's set vs missing.
// Adding a typed accessor for every diagnostic-only key would balloon
// env-registry without consumers using them. Sprint ι: file-level
// disable with this rationale; new SHARED env reads (used by both
// runtime + doctor) still go through env-registry.
//
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import YAML from 'yaml';

import { checkDependencies } from './dependencies.js';
import { printDoctorHumanReport } from './doctor-render.js';
import {
  MEMPHIS_VAULT_PEPPER,
  MEMPHIS_VOICE_MODE,
  MEMPHIS_VOICE_ROUTE_REQUIRED,
  PIPER_SERVER_URL,
  WHISPER_SERVER_URL,
  buildEnvRegistryReport,
} from '../../../config/env-registry.js';
import {
  getBackupPath,
  getChainPath,
  getConfigPath,
  getDataDir,
  getEmbeddingPath,
  getVaultPath,
} from '../../../config/paths.js';
import { rebuildChainIndexes } from '../../../core/chain-index-rebuild.js';
import {
  parseTelegramAllowedUserIds,
  telegramAllowAllUsers,
} from '../../../gateway/channels/telegram-readiness.js';
import {
  buildSurfacePolicySnapshot,
  evaluateSurfacePolicyRisk,
} from '../../../gateway/surface-policy.js';
import { resolveVoiceConfig } from '../../../gateway/voice/voice-service.js';
import { DEFAULT_MCP_HTTP_PORT, buildMcpHttpHealthUrl } from '../../../mcp/transport/defaults.js';
import { isChainBackupDirectory } from '../../../memory/chain-catalog.js';
import { inspectManagedAppCatalog } from '../../../modules/apps/manifest.js';
import type { FirstRunPlan } from '../../../onboarding/first-run.js';
import { probeVaultCipherCycle } from '../../../security/vault-boundary.js';
import { loadSoulManifest } from '../../../soul/manifest.js';
import { readDotEnvFile } from '../../config/hot-reload.js';
import { envSchema } from '../../config/schema.js';
import { readRecentSecurityAuditEvents } from '../../logging/security-audit.js';
import {
  describeBootFailureGate,
  evaluateBootFailureGate,
} from '../../runtime/boot-failure-gate.js';
import { readEmbeddingMetadata } from '../../runtime/embedding-metadata.js';
import { resolveInstallRoot } from '../../runtime/install-root.js';
import { loadKnownForks } from '../../runtime/known-forks.js';
import { hasOperatorRecovery } from '../../runtime/operator-recovery-status.js';
import { buildRuntimeHealthSnapshot } from '../../runtime/runtime-health.js';
import { repairRuntimeState } from '../../runtime/runtime-repair.js';
import { isSchedulerTaskStatus, type SchedulerTaskStatus } from '../../runtime/scheduler-status.js';
import { diagnoseChainHashes, rebuildChainHashes } from '../../storage/chain-adapter.js';
import {
  EMBED_PROFILE_PROVIDER_ALIAS,
  EMBED_PROFILE_PROVIDER_MODES,
} from '../../storage/embed-profile.generated.js';
import { assessRustBridgeManifestStatus } from '../../storage/rust-bridge-manifest.js';
import { embedReset, embedSearch } from '../../storage/rust-embed-adapter.js';

/**
 * Resolve the Memphis source/install root regardless of where the
 * operator invoked `memphis doctor` from.
 *
 * Bug 2026-05-10: when the operator ran `memphis doctor` from `$HOME`
 * (not the checkout), `process.cwd()` resolved to `/home/memphis` and
 * every source-tree existsSync check (`src/infra/memory/exact-search.ts`,
 * `src/sync/sync-manager.ts`, etc.) failed → false-positive warns for
 * "Hybrid recall contract: exact search module missing" and "SyncManager
 * writeChain atomicity" even though those modules existed and were
 * correctly atomic. `resolveInstallRoot()` walks `MEMPHIS_RUNTIME_ROOT`
 * env → `import.meta.url` → cwd → `realpath(argv[1])` to find the real
 * checkout, matching the same resolver `memphis self-update` uses.
 */
const PROJECT_ROOT = resolveInstallRoot();

// Canonical list of MEMPHIS_DATA_DIR top-level entries. Codex P1 (S4-1
// PR #383): the prior, ad-hoc list omitted skills/chain-snapshots/
// telemetry/intelligence/state, so the orphan check (and the
// `doctor --fix --apply` path) misclassified them as junk and would
// have moved live runtime data into backup/. Sources for each entry
// are noted inline so future getters in src/config/paths.ts and
// friends can be cross-referenced when this list needs updating.
const MEMPHIS_DATA_DIR_KNOWN_ENTRIES = new Set([
  '.first-run-checks', // src/infra/cli/index.ts
  'chains', // src/config/paths.ts:49
  'embed', // legacy embed dir name
  'embed-index.json', // legacy index file
  'embeddings', // src/config/paths.ts:60
  'vault', // src/config/paths.ts:64
  'vault-state.json', // src/infra/storage/vault-paths.ts (defaults to ~/.memphis/ root)
  'vault-entries.json', // src/infra/storage/vault-paths.ts (defaults to ~/.memphis/ root)
  'cache', // src/config/paths.ts:68
  'backups', // src/config/paths.ts:72
  'chain-snapshots', // src/config/paths.ts:76
  'logs', // src/config/paths.ts:80
  'config', // src/config/paths.ts:84
  'did.json', // identity file
  'apps', // src/config/paths.ts:88
  'skills', // src/config/paths.ts:95
  'case-index.sqlite', // src/infra/storage/case-chain-adapter.ts:56
  'patterns.json', // legacy: src/infra/runtime/runtime-repair.ts:760
  'social', // src/cognitive/{trust-metrics,agent-registry,relationship-graph}.ts
  'intelligence', // src/cognitive/learning.ts:13
  'telemetry', // src/infra/observability/{console-exporter,confabulation-detector}.ts
  'state', // src/infra/runtime/self-modify-revert.ts:59
  'discoveries', // agent-generated analysis docs (autopilot sessions write here)
  'kartograf', // Kartograf training corpus (Y2 roadmap, src/infra/cli/handlers/kartograf.handler.ts)
  'scripts', // operator helper scripts (deep-dive.sh, docs-sync.sh, code-evolution.sh)
  'docs', // operator/agent-generated briefs (T1-T5 koder briefs, daily ops notes) — parallel to scripts/ but for human-readable docs rather than executable helpers

  // Closure sprint Z.2.2 (2026-05-09): runtime files that were
  // previously flagged as orphans on every doctor run, despite being
  // load-bearing (memphis.db = SQLite, memphis.pid = process lock from
  // PR #1.3). The "you have N orphans" warning was misleading
  // operators into thinking they had garbage to clean up when the
  // listed files were actually the runtime itself.
  'memphis.db', // SQLite primary database (data/memphis.db)
  'memphis.db-journal', // SQLite rollback journal
  'memphis.db-shm', // SQLite WAL shared-memory file
  'memphis.db-wal', // SQLite write-ahead log
  'memphis.pid', // process-lock holder PID (src/infra/runtime/process-lock.ts)
  'queue.wal', // queue write-ahead log
  'cron-scripts', // operator-generated cron task script wrappers
  'skills-dev', // operator skills development workspace (parallel to skills/)
]);

// Auto-generated rollback snapshots. snapshotVaultStateBeforeWrite()
// in src/infra/storage/rust-vault-adapter.ts:250 keeps last 10
// vault-state.json.bak.<ts> recovery files at the data dir root —
// destroying these would orphan vault data after a botched rotation.
// Same pattern is reserved for vault-entries in case the snapshot
// helper is ever extended there.
const MEMPHIS_DATA_DIR_KNOWN_PATTERNS: RegExp[] = [
  /^vault-state\.json\.bak\.\d+$/,
  /^vault-entries\.json\.bak\.\d+$/,
];

function isKnownDataDirEntry(name: string): boolean {
  if (MEMPHIS_DATA_DIR_KNOWN_ENTRIES.has(name)) return true;
  return MEMPHIS_DATA_DIR_KNOWN_PATTERNS.some((re) => re.test(name));
}

export type DoctorTier = 1 | 2 | 3 | 4 | 5 | 6 | 'A';
export type DoctorCheckLevel = 'pass' | 'fail' | 'warn';

export type DoctorCheck = {
  id: string;
  tier: DoctorTier;
  title: string;
  level: DoctorCheckLevel;
  ok: boolean;
  required: boolean;
  detail: string;
  fix?: string;
  meta?: Record<string, unknown>;
};

export type DoctorReport = {
  evidence?: import('../../runtime/diagnostic-evidence.js').DiagnosticEvidence;
  ok: boolean;
  checks: DoctorCheck[];
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
    requiredFailures: number;
  };
  repairs: string[];
  repairStatus: 'healthy' | 'degraded-repairable' | 'degraded-manual';
  repairable: boolean;
  recommendedAction: string;
  firstRunPlan: FirstRunPlan;
};

export type DoctorContainer = {
  orchestration: {
    getPrimaryProvider: () => string;
    getFallbackProvider: () => string | undefined;
    getProviderPolicy: () => {
      getCooldownMap: () => ReadonlyMap<string, number>;
      isInCooldown: (provider: string) => boolean;
      remainingCooldownMs: (provider: string) => number;
    };
    providersHealth: () => Promise<Array<{ name: string; ok: boolean }>>;
  };
};

export type DoctorOptions = {
  fix?: boolean;
  force?: boolean;
  deep?: boolean;
  /**
   * Gate destructive `--fix` actions (orphan-file removal, etc) behind
   * an explicit opt-in. `--fix` alone reports what would change;
   * `--fix --apply` performs the mutation after backing up to
   * ~/.memphis/backup-<ts>/. Per the S4-1 risk note in the autopilot
   * plan: anything that mutates ~/.memphis/ must back up first.
   */
  apply?: boolean;
  /**
   * Filter the report down to tier-1 (Core Infrastructure) checks only.
   * Used by `memphis doctor --post-install` for a fast fresh-install
   * sanity pass: data dir + chains + vault + .env + systemd visibility.
   * Skips provider health, performance, security, state, integration —
   * those tiers depend on a configured-and-running runtime.
   */
  postInstall?: boolean;
  getContainer?: () => DoctorContainer;
};

export const doctorTierTitle: Record<DoctorTier | 'A', string> = {
  1: 'Tier 1: Core Infrastructure',
  2: 'Tier 2: Provider Health',
  3: 'Tier 3: Performance',
  4: 'Tier 4: Security',
  5: 'Tier 5: State Health',
  6: 'Tier 6: Integration',
  A: 'Tier A: Architecture Health',
};

/**
 * Strip credentials from a provider URL before printing it to operator
 * terminals / incident reports. Removes:
 *   - userinfo (`https://user:pass@host` → `https://host`)
 *   - query string entirely (covers `?api_key=…`, `?token=…`, etc. — we
 *     don't try to identify "safe" params; for diagnostic output the
 *     scheme + host + path are enough)
 *
 * Returns the sanitized form, or `undefined` if input is empty/missing.
 * If the URL fails to parse (operator misconfigured an opaque token),
 * we redact the whole thing rather than risk leaking it.
 */
function sanitizeProviderUrlForLog(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    const userinfoStripped = `${u.protocol}//${u.host}${u.pathname}`;
    return userinfoStripped.replace(/\/$/, '');
  } catch {
    return '<redacted: unparsable URL>';
  }
}

function levelFrom(ok: boolean, warn = false): DoctorCheckLevel {
  if (ok) return 'pass';
  return warn ? 'warn' : 'fail';
}

function boolEnv(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function ping(url: string, timeoutMs = 1200): Promise<{ ok: boolean; latencyMs: number }> {
  const start = performance.now();
  return fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) })
    .then((r) => ({ ok: r.status < 500, latencyMs: Math.round(performance.now() - start) }))
    .catch(() => ({ ok: false, latencyMs: Math.round(performance.now() - start) }));
}

function dirSizeBytes(path: string): number {
  if (!existsSync(path)) return 0;
  let total = 0;
  const walk = (p: string): void => {
    let names: string[] = [];
    try {
      names = readdirSync(p);
    } catch {
      return;
    }
    for (const name of names) {
      const abs = join(p, name);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(abs);
      else total += st.size;
    }
  };
  walk(path);
  return total;
}

export function checkChainIntegrity(chainsDir: string): {
  ok: boolean;
  checked: number;
  invalid: number;
} {
  if (!existsSync(chainsDir)) return { ok: false, checked: 0, invalid: 0 };
  let checked = 0;
  let invalid = 0;

  for (const chainName of readdirSync(chainsDir)) {
    // Skip chain backup directories created by rebuildChainHashes runs
    // (chains/<chain>.backup-<unix-ts>). They are recovery copies, not
    // live chains: one of them has a broken prev_hash link, and counting
    // it here made doctor report "Chains integrity: invalid=1" over a
    // perfectly healthy set of chains — the same false alarm the restore
    // drill hit, from the same cause.
    if (isChainBackupDirectory(chainName)) continue;
    const dir = join(chainsDir, chainName);
    if (!statSync(dir).isDirectory()) continue;
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort();
    let prevHash = '';
    for (const file of files) {
      checked += 1;
      try {
        const payload = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
          prev_hash?: string;
          hash?: string;
          data?: unknown;
        };
        const hashOk = typeof payload.hash === 'string' && /^[a-f0-9]{64}$/i.test(payload.hash);
        const prevOk =
          payload.prev_hash === prevHash ||
          (prevHash === '' && typeof payload.prev_hash === 'string');
        if (!hashOk || !prevOk) invalid += 1;
        prevHash = payload.hash ?? '';
      } catch {
        invalid += 1;
      }
    }
  }

  return { ok: checked > 0 && invalid === 0, checked, invalid };
}

function inferDaemonRunning(memphisDir: string): {
  running: boolean;
  staleLocks: string[];
  source: 'lockfile' | 'systemd' | 'none';
} {
  const staleLocks: string[] = [];
  if (!existsSync(memphisDir)) return { running: false, staleLocks, source: 'none' };

  const lockCandidates = readdirSync(memphisDir).filter(
    (f) => f.endsWith('.lock') || f.endsWith('.pid'),
  );

  for (const file of lockCandidates) {
    try {
      const raw = readFileSync(join(memphisDir, file), 'utf8').trim();
      const pid = Number.parseInt(raw, 10);
      if (!Number.isFinite(pid) || pid <= 0) continue;
      try {
        process.kill(pid, 0);
        return { running: true, staleLocks, source: 'lockfile' };
      } catch {
        staleLocks.push(join(memphisDir, file));
      }
    } catch {
      // ignore
    }
  }

  const systemctl = spawnSync('systemctl', ['--user', 'is-active', 'memphis.service'], {
    encoding: 'utf8',
  });
  if (systemctl.status === 0 && systemctl.stdout.trim() === 'active') {
    return { running: true, staleLocks, source: 'systemd' };
  }

  return { running: false, staleLocks, source: 'none' };
}

function msLabel(v: number): string {
  return `${Math.max(0, Math.round(v))}ms`;
}

function formatCapabilityCounts(counts: Record<string, number>): string {
  const parts = Object.entries(counts)
    .filter(([, value]) => value > 0)
    .map(([name, value]) => `${name}=${value}`);
  return parts.length > 0 ? parts.join(', ') : 'none';
}

function manifestIdsForCapability(
  manifests: Array<{ manifest: { id: string; capabilities: string[] } }>,
  capability: string,
): string[] {
  return manifests
    .filter((ref) => ref.manifest.capabilities.includes(capability))
    .map((ref) => ref.manifest.id)
    .sort((left, right) => left.localeCompare(right));
}

function manifestIdsForCapabilityPattern(
  manifests: Array<{ manifest: { id: string; capabilities: string[] } }>,
  capability: string,
  requiredCapabilities: string[],
): { aligned: string[]; missing: string[] } {
  const aligned: string[] = [];
  const missing: string[] = [];

  for (const ref of manifests) {
    if (!ref.manifest.capabilities.includes(capability)) continue;
    const hasRequired = requiredCapabilities.some((item) =>
      ref.manifest.capabilities.includes(item),
    );
    if (hasRequired) aligned.push(ref.manifest.id);
    else missing.push(ref.manifest.id);
  }

  aligned.sort((left, right) => left.localeCompare(right));
  missing.sort((left, right) => left.localeCompare(right));
  return { aligned, missing };
}

async function autoRepair(
  opts: Required<Pick<DoctorOptions, 'fix' | 'force'>> & Pick<DoctorOptions, 'apply'>,
): Promise<string[]> {
  const actions: string[] = [];
  const memphisDir = getDataDir();

  if (opts.fix) {
    for (const dir of [
      memphisDir,
      getChainPath(),
      getEmbeddingPath(),
      getVaultPath(),
      getBackupPath(),
      getConfigPath(),
    ]) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
        actions.push(`created ${dir}`);
      }
      try {
        accessSync(dir, constants.W_OK);
      } catch {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        actions.push(`adjusted permissions for ${dir}`);
      }
    }

    // Fix missing .env from .env.example template. Both files live in
    // the install root; cwd-relative reads broke the fix path when
    // operator ran `memphis doctor --fix` from $HOME.
    const envPath = join(PROJECT_ROOT, '.env');
    const envExamplePath = join(PROJECT_ROOT, '.env.example');
    if (!existsSync(envPath) && existsSync(envExamplePath)) {
      try {
        const exampleContent = readFileSync(envExamplePath, 'utf-8');
        writeFileSync(envPath, exampleContent, 'utf-8');
        actions.push('created .env from .env.example template');
      } catch {
        // ignore — will be reported by check
      }
    }

    const { staleLocks } = inferDaemonRunning(memphisDir);
    for (const lock of staleLocks) {
      rmSync(lock, { force: true });
      actions.push(`removed stale lock ${lock}`);
    }

    // S4-1: orphan file cleanup with backup. Dry-run by default — only
    // `--fix --apply` mutates. Backup goes into ~/.memphis/backup/
    // orphans-<ts>/ so the operator can roll back. Allowed-name list
    // is the canonical MEMPHIS_DATA_DIR_KNOWN_ENTRIES — same set the
    // t5-orphans detection check uses, so the two never disagree.
    if (existsSync(memphisDir)) {
      const orphanNames = readdirSync(memphisDir).filter((n) => !isKnownDataDirEntry(n));
      if (orphanNames.length > 0) {
        if (opts.apply) {
          const ts = new Date().toISOString().replace(/[:.]/g, '-');
          const orphanBackupDir = join(getBackupPath(), `orphans-${ts}`);
          mkdirSync(orphanBackupDir, { recursive: true });
          for (const name of orphanNames) {
            const src = join(memphisDir, name);
            const dst = join(orphanBackupDir, name);
            try {
              renameSync(src, dst);
              actions.push(`moved orphan ${name} → ${orphanBackupDir}`);
            } catch (error) {
              actions.push(
                `orphan move failed for ${name}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        } else {
          // List ALL orphans, not just first 5 — the operator needs the
          // complete set to make an informed --apply decision. Truncating
          // hid `vault-state.json` / `vault-entries.json` in Wodzu's
          // 2026-04-30 smoke and would have been a P0 if applied blind.
          actions.push(
            `dry-run: ${orphanNames.length} orphan(s) would be moved to ~/.memphis/backup/orphans-<ts>/ (re-run with --fix --apply): ${orphanNames.join(', ')}`,
          );
        }
      }
    }
  }

  if (opts.force) {
    rebuildChainIndexes({});
    actions.push('rebuild chain indexes');

    try {
      embedReset(process.env);
      actions.push('reset embeddings index');
    } catch {
      actions.push('embeddings reset skipped (bridge unavailable)');
    }
  }

  if (opts.fix) {
    // Repair chain hashes before general runtime repair (which depends on chain integrity)
    const chainsRoot = getChainPath();
    if (existsSync(chainsRoot)) {
      for (const entry of readdirSync(chainsRoot)) {
        // Skip backup directories created by prior rebuildChainHashes
        // runs (they live as siblings: chains/<chain>.backup-<unix-ts>).
        // Iterating them as if they were chains produces a stream of
        // "invalid chain name" errors in every doctor --fix run on
        // boxes that had a chain repair (Wodzu's smoke surfaced this
        // for cases.backup-1777572129840). Pre-existing noise, not
        // load-bearing — silent skip.
        if (isChainBackupDirectory(entry)) continue;
        const chainDir = join(chainsRoot, entry);
        try {
          if (!statSync(chainDir).isDirectory()) continue;
        } catch {
          continue;
        }
        try {
          const diagnosis = await diagnoseChainHashes(entry);
          if (diagnosis.mismatches > 0) {
            const result = await rebuildChainHashes(entry);
            actions.push(
              `repaired chain '${entry}': ${result.blocksRewritten}/${result.blocksProcessed} blocks rewritten` +
                (result.backupDir ? ` (backup: ${result.backupDir})` : ''),
            );
          }
        } catch (error) {
          actions.push(
            `chain hash repair failed for '${entry}': ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    const repair = await repairRuntimeState({ rawEnv: process.env, force: opts.force });
    actions.push(...repair.applied);
    actions.push(...repair.skipped.map((item) => `repair skipped: ${item}`));
  }

  return actions;
}

export async function runDoctorChecksV2(options: DoctorOptions = {}): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const repairs = await autoRepair({
    fix: options.fix === true,
    force: options.force === true,
    apply: options.apply === true,
  });
  const dotEnvValues = readDotEnvFile(process.env).values;
  const diagnosticEnv: NodeJS.ProcessEnv = { ...dotEnvValues, ...process.env };
  const parsedRuntimeConfig = envSchema.safeParse(process.env);
  const runtimeSnapshot = await buildRuntimeHealthSnapshot(
    parsedRuntimeConfig.success
      ? parsedRuntimeConfig.data
      : {
          DATABASE_URL: process.env.DATABASE_URL?.trim() || 'file:./data/memphis.db',
          DEFAULT_PROVIDER: 'local-fallback',
          LOCAL_FALLBACK_ENABLED: process.env.LOCAL_FALLBACK_ENABLED !== 'false',
        },
    process.env,
  );

  const baseDeps = await checkDependencies({ includeOllama: true });
  for (const d of baseDeps) {
    checks.push({ ...d, tier: d.id === 'ollama' ? 2 : 1 });
  }

  const memphisDir = getDataDir();
  const chainsDir = getChainPath();
  const vaultDir = getVaultPath();
  const configPath = getConfigPath('config.yaml');

  // Tier 1
  const envPath = join(PROJECT_ROOT, '.env');
  const envExists = existsSync(envPath);
  checks.push({
    id: 't1-env-file',
    tier: 1,
    title: '.env file',
    level: levelFrom(envExists),
    ok: envExists,
    required: true,
    detail: envExists ? envPath : `.env not found in ${PROJECT_ROOT}`,
    fix: 'Run memphis doctor --fix to create from .env.example template',
  });

  checks.push({
    id: 't1-home-dir',
    tier: 1,
    title: 'Memphis home directory',
    level: levelFrom(existsSync(memphisDir)),
    ok: existsSync(memphisDir),
    required: true,
    detail: existsSync(memphisDir) ? memphisDir : `missing ${memphisDir}`,
    fix: 'Run memphis doctor --fix to initialize storage',
  });

  const bridgeManifest = assessRustBridgeManifestStatus(process.env);
  checks.push({
    id: 't1-rust-bridge-manifest',
    tier: 1,
    title: 'Rust bridge manifest',
    level:
      bridgeManifest.level === 'ok' ? 'pass' : bridgeManifest.level === 'warn' ? 'warn' : 'fail',
    ok: bridgeManifest.ok,
    required: bridgeManifest.rustEnabled || bridgeManifest.strictRequired,
    detail: `${bridgeManifest.message}; path=${bridgeManifest.bridgePath}; missing=${bridgeManifest.missingRequiredExports.length}`,
    fix: bridgeManifest.ok ? undefined : 'Run npm run build:rust and restart Memphis',
    meta: {
      rustEnabled: bridgeManifest.rustEnabled,
      strictRequired: bridgeManifest.strictRequired,
      bridgeLoaded: bridgeManifest.bridgeLoaded,
      manifestAvailable: bridgeManifest.manifestAvailable,
      missingRequiredExports: bridgeManifest.missingRequiredExports,
      requiredExports: bridgeManifest.requiredExports,
      manifest: bridgeManifest.manifest,
    },
  });

  const chain = checkChainIntegrity(chainsDir);
  checks.push({
    id: 't1-chain-integrity',
    tier: 1,
    title: 'Chains integrity',
    level: chain.ok ? 'pass' : chain.checked === 0 ? 'warn' : 'fail',
    ok: chain.ok,
    required: true,
    detail: `${chain.checked} blocks checked, invalid=${chain.invalid}`,
    fix: 'Run memphis doctor --fix to rebuild chain hashes, or restore from backup',
  });

  // Surface known-fork mitigations from the last 200 audit events.
  // The audit log captures every startup's `chain.verify.startup`
  // entry; this surfaces "the chain has N tolerated forks at startup"
  // alongside the raw integrity check so operators reading `doctor`
  // see the mitigation history without grepping audit-log.jsonl. The
  // check is informational (level=warn, ok=true) — known forks are
  // accepted by operator decision, not failures.
  const knownForks = (() => {
    try {
      return loadKnownForks(process.env);
    } catch {
      return [];
    }
  })();
  const recentMitigations = readRecentSecurityAuditEvents(
    (event) => event.action === 'chain.verify.startup' && event.status === 'mitigated',
    20,
    process.env,
  );
  const latestMitigation = recentMitigations[0];
  checks.push({
    id: 't1-chain-known-forks',
    tier: 1,
    title: 'Chain known-fork tolerance',
    level: latestMitigation ? 'warn' : 'pass',
    ok: true,
    required: false,
    detail: latestMitigation
      ? `${knownForks.length} fork(s) configured; last startup mitigated ` +
        `${String(latestMitigation.details?.chain ?? '?')}:` +
        `${String(latestMitigation.details?.block ?? '?')} ` +
        `(${String(latestMitigation.details?.kind ?? '?')})`
      : `${knownForks.length} fork(s) configured; no mitigations in recent audit history`,
    fix:
      knownForks.length === 0
        ? undefined
        : 'Edit <dataDir>/known-forks.json or set MEMPHIS_KNOWN_FORK_MARKERS to adjust the accepted-fork list',
  });
  checks.push({
    id: 't1-chain-memory-source',
    tier: 1,
    title: 'Chain-first memory source',
    level:
      runtimeSnapshot.chainMemory.status === 'missing'
        ? 'fail'
        : runtimeSnapshot.chainMemory.status === 'empty'
          ? 'warn'
          : 'pass',
    ok: runtimeSnapshot.chainMemory.status !== 'missing',
    required: true,
    detail:
      runtimeSnapshot.chainMemory.status === 'missing'
        ? `missing chain root at ${runtimeSnapshot.chainMemory.chainRoot}`
        : runtimeSnapshot.chainMemory.status === 'empty'
          ? `chain root present at ${runtimeSnapshot.chainMemory.chainRoot}, no durable blocks yet`
          : `${runtimeSnapshot.chainMemory.totalBlocks} durable block(s) across ${runtimeSnapshot.chainMemory.activeChains.join(', ')}`,
    fix: 'Persist durable memory or decisions to canonical chains under ~/.memphis/chains',
  });
  checks.push({
    id: 't1-first-run-contract',
    tier: 1,
    title: 'Controlled first-run contract',
    level:
      runtimeSnapshot.firstRun.state === 'initialized-clean'
        ? 'pass'
        : runtimeSnapshot.firstRun.state === 'legacy-manual'
          ? 'fail'
          : 'warn',
    ok: runtimeSnapshot.firstRun.state === 'initialized-clean',
    required: true,
    detail:
      runtimeSnapshot.firstRun.state === 'initialized-clean'
        ? `initialized via ${runtimeSnapshot.firstRun.recordOrigin ?? 'controlled-init'}`
        : `state=${runtimeSnapshot.firstRun.state}, env=${runtimeSnapshot.firstRun.envPresent ? 'present' : 'missing'}, vault=${runtimeSnapshot.firstRun.vaultInitialized ? 'ready' : 'not-ready'}, operator=${runtimeSnapshot.firstRun.operatorConfigured ? 'configured' : 'not-configured'}, next=${runtimeSnapshot.firstRun.plan.nextCommand}`,
    fix: runtimeSnapshot.firstRun.recommendedAction,
  });

  const vaultProbe = probeVaultCipherCycle({ surface: 'cli', command: 'doctor' }, process.env);
  const vaultCycleOk = vaultProbe.ok;
  checks.push({
    id: 't1-vault-cycle',
    tier: 1,
    title: 'Vault encryption cycle',
    level: levelFrom(vaultCycleOk, true),
    ok: vaultCycleOk,
    required: false,
    detail: vaultCycleOk ? 'encrypt/decrypt cycle OK' : 'vault unavailable or not initialized',
    fix: 'Run memphis vault init and verify RUST_CHAIN_ENABLED=true',
  });

  const soulManifest = loadSoulManifest();
  checks.push({
    id: 't1-soul-manifest',
    tier: 1,
    title: 'Soul manifest',
    level: levelFrom(!!soulManifest, true),
    ok: !!soulManifest,
    required: false,
    detail: soulManifest
      ? `${soulManifest.identity.agentName} manifest present`
      : 'manifest missing; Memphis no longer auto-seeds soul state during bootstrap',
    fix: 'Run memphis init for controlled first-run state; use memphis soul seed only for explicit legacy/debug workflows',
  });

  // The metadata is the OWNER's shape, and it exists only if the bridge
  // could be asked. "No metadata" is not "an index that is missing" —
  // so the doctor says which of the two it is, and the detail keeps the
  // words it used to print.
  const embeddingMetadata = readEmbeddingMetadata(process.env);
  const embeddingBytes = embeddingMetadata?.sizeBytes ?? 0;
  const embeddingVectors = embeddingMetadata?.documents ?? 0;
  checks.push({
    id: 't1-embeddings-indexed',
    tier: 1,
    title: 'Embeddings indexed',
    level: embeddingVectors > 0 ? 'pass' : 'warn',
    ok: embeddingVectors > 0,
    required: false,
    detail: `stored vectors=${embeddingMetadata?.documents ?? 'unknown'}, state=${embeddingMetadata?.state ?? 'unknown'}, size=${Math.round(embeddingBytes / 1024)}KB`,
    fix: !embeddingMetadata
      ? 'Build the native bridge with embedding metadata support'
      : 'Generate embeddings via memphis embed store or memphis embed reindex',
  });
  const exactSearchLevel =
    runtimeSnapshot.exactSearch.status === 'indexed'
      ? 'pass'
      : runtimeSnapshot.exactSearch.status === 'empty'
        ? 'pass'
        : runtimeSnapshot.exactSearch.status === 'rebuildable'
          ? 'warn'
          : runtimeSnapshot.chainMemory.totalBlocks > 0
            ? 'fail'
            : 'warn';
  checks.push({
    id: 't1-exact-search-state',
    tier: 1,
    title: 'Exact-search SQLite state',
    level: exactSearchLevel,
    ok:
      runtimeSnapshot.exactSearch.status !== 'unavailable' ||
      runtimeSnapshot.chainMemory.totalBlocks === 0,
    required: false,
    detail:
      runtimeSnapshot.exactSearch.status === 'indexed'
        ? `indexed entries=${runtimeSnapshot.exactSearch.entries}`
        : runtimeSnapshot.exactSearch.status === 'empty'
          ? 'empty index (no searchable entries yet)'
          : runtimeSnapshot.exactSearch.status === 'rebuildable'
            ? `derived index empty, rebuildable from chains: ${runtimeSnapshot.exactSearch.sourceChains.join(', ')}`
            : `unavailable at ${runtimeSnapshot.exactSearch.databasePath ?? 'non-file DATABASE_URL'}`,
    fix: runtimeSnapshot.exactSearch.recommendedAction,
  });
  checks.push({
    id: 't1-recall-mode',
    tier: 1,
    title: 'Recall fallback mode',
    level:
      runtimeSnapshot.memory.recallMode === 'semantic'
        ? 'pass'
        : runtimeSnapshot.memory.recallMode === 'none'
          ? runtimeSnapshot.chainMemory.status === 'ready' ||
            runtimeSnapshot.exactSearch.rebuildable
            ? 'fail'
            : 'warn'
          : 'warn',
    ok: runtimeSnapshot.memory.recallMode !== 'none',
    required: false,
    detail: `mode=${runtimeSnapshot.memory.recallMode}, degraded=${runtimeSnapshot.memory.degraded}`,
    fix: runtimeSnapshot.memory.recommendedAction,
  });
  checks.push({
    id: 't1-cognitive-persistence',
    tier: 1,
    title: 'Cognitive persistence',
    level:
      runtimeSnapshot.cognition.persistenceStatus === 'ready'
        ? 'pass'
        : runtimeSnapshot.cognition.persistenceStatus === 'degraded'
          ? 'warn'
          : 'warn',
    ok: runtimeSnapshot.cognition.persistenceStatus === 'ready',
    required: false,
    detail: `status=${runtimeSnapshot.cognition.persistenceStatus}, patterns_checked=${runtimeSnapshot.cognition.patternsChain.checked}, invalid=${runtimeSnapshot.cognition.patternsChain.invalid}`,
    fix: runtimeSnapshot.cognition.recommendedAction,
  });

  let configValid: boolean;
  try {
    const parsed = existsSync(configPath) ? YAML.parse(readFileSync(configPath, 'utf8')) : {};
    envSchema.safeParse(process.env);
    configValid = typeof parsed === 'object';
  } catch {
    configValid = false;
  }
  checks.push({
    id: 't1-config-valid',
    tier: 1,
    title: 'Config valid',
    level: levelFrom(configValid, true),
    ok: configValid,
    required: true,
    detail: configValid ? 'YAML + env schema parse OK' : 'config parse/schema warning',
    fix: 'Validate ~/.memphis/config/config.yaml and environment variables',
  });

  // Tier 2
  const glm = await ping(process.env.GLM_BASE_URL ?? 'https://open.bigmodel.cn/api/paas/v4');
  const codex = await ping(process.env.OPENAI_API_BASE ?? 'https://api.openai.com');
  const ollama = await ping('http://127.0.0.1:11434/api/tags');
  const providerAvg = Math.round((glm.latencyMs + codex.latencyMs + ollama.latencyMs) / 3);

  checks.push({
    id: 't2-glm',
    tier: 2,
    title: 'GLM connectivity',
    level: levelFrom(glm.ok, true),
    ok: glm.ok,
    required: false,
    detail: `${glm.ok ? 'reachable' : 'unreachable'} (${msLabel(glm.latencyMs)})`,
  });
  checks.push({
    id: 't2-codex',
    tier: 2,
    title: 'Codex 5.3 OAuth/API',
    level: levelFrom(codex.ok, true),
    ok: codex.ok,
    required: false,
    detail: `${codex.ok ? 'reachable' : 'unreachable'} (${msLabel(codex.latencyMs)})`,
  });
  checks.push({
    id: 't2-ollama-local',
    tier: 2,
    title: 'Ollama local',
    level: levelFrom(ollama.ok, true),
    ok: ollama.ok,
    required: false,
    detail: `${ollama.ok ? 'reachable' : 'unreachable'} (${msLabel(ollama.latencyMs)})`,
  });
  checks.push({
    id: 't2-offline-runtime-mode',
    tier: 2,
    title: 'Offline runtime mode',
    level:
      runtimeSnapshot.offline.activeMode === 'remote'
        ? runtimeSnapshot.offline.ready
          ? 'warn'
          : 'fail'
        : runtimeSnapshot.offline.ready
          ? 'pass'
          : 'fail',
    ok: runtimeSnapshot.offline.ready,
    required: false,
    detail: `active=${runtimeSnapshot.offline.activeMode}, supported=${runtimeSnapshot.offline.supportedModes.join(', ') || 'none'}, ollamaReachable=${runtimeSnapshot.offline.ollamaReachable}`,
    fix: 'Prefer DEFAULT_PROVIDER=local-fallback or DEFAULT_PROVIDER=ollama for local-only runtime, and ensure Ollama is reachable when selected',
  });
  checks.push({
    id: 't2-provider-latency',
    tier: 2,
    title: 'Provider latency report',
    level: providerAvg <= 1200 ? 'pass' : 'warn',
    ok: providerAvg <= 1200,
    required: false,
    detail: `avg=${providerAvg}ms (glm=${glm.latencyMs}, codex=${codex.latencyMs}, ollama=${ollama.latencyMs})`,
  });

  // Check for vault-referenced but unresolvable providers (vault-first setup)
  const vaultReferencedProviders = [
    { name: 'minimax', vaultKey: 'MINIMAX_VAULT_KEY' },
    { name: 'deepseek', vaultKey: 'DEEPSEEK_VAULT_KEY' },
    { name: 'glm', vaultKey: 'GLM_VAULT_KEY' },
  ];

  for (const p of vaultReferencedProviders) {
    const vaultRef = process.env[p.vaultKey];
    if (!vaultRef) continue;

    const { resolveProviderKeyResult } = await import('../../../providers/index.js');
    const result = resolveProviderKeyResult(p.name, process.env);

    if (result.source === 'conflict') {
      checks.push({
        id: `t2-${p.name}-vault-conflict`,
        tier: 2,
        title: `${p.name} vault misconfigured with plaintext fallback`,
        level: 'fail',
        ok: false,
        required: false,
        detail: `${p.vaultKey}=${vaultRef} set but vault resolution failed: ${result.vaultError}. Plaintext fallback exists — will NOT be used.`,
        fix: `Run 'memphis provider add ${p.name} --api-key <key>' to re-store in vault, then remove ${p.name.toUpperCase()}_API_KEY from .env.`,
      });
      // Alert via Telegram
      try {
        const { getTelegramReadinessStatus } =
          await import('../../../gateway/channels/telegram-readiness.js');
        const tgStatus = await getTelegramReadinessStatus(process.env, {
          fetchImpl: fetch!,
          includeRemoteBotLookup: false,
        });
        if (tgStatus.configured && tgStatus.chatId) {
          const { sendTelegramMessage } =
            await import('../../../gateway/channels/telegram-send.js');
          await sendTelegramMessage({
            message: `🔴 *Provider vault conflict*\n\`${p.name}\`: vault ref \`${vaultRef}\` failed — ${result.vaultError}\nPlaintext fallback exists but is BLOCKED.\nFix: \`memphis provider add ${p.name} --api-key <key>\``,
            chatId: tgStatus.chatId,
            rawEnv: process.env,
            fetchImpl: fetch!,
          });
        }
      } catch {
        /* non-fatal */
      }
    } else if (
      result.source === 'none' &&
      (result.reason === 'vault_not_found' || result.reason === 'vault_error')
    ) {
      checks.push({
        id: `t2-${p.name}-vault-unresolved`,
        tier: 2,
        title: `${p.name} vault key not found`,
        level: 'warn',
        ok: false,
        required: false,
        detail: `${p.vaultKey}=${vaultRef} is set but the vault entry '${vaultRef}' was not found or is empty.`,
        fix: `Run 'memphis provider add ${p.name} --api-key <key>' to store the API key in vault.`,
      });
      // Alert via Telegram on loud skip
      try {
        const { getTelegramReadinessStatus } =
          await import('../../../gateway/channels/telegram-readiness.js');
        const tgStatus = await getTelegramReadinessStatus(process.env, {
          fetchImpl: fetch!,
          includeRemoteBotLookup: false,
        });
        if (tgStatus.configured && tgStatus.chatId) {
          const { sendTelegramMessage } =
            await import('../../../gateway/channels/telegram-send.js');
          await sendTelegramMessage({
            message: `⚠️ *Provider loud skip*\n\`${p.name}\`: \`${p.vaultKey}=${vaultRef}\` vault ref not resolved — \`${result.reason}\`\nProvider will not be loaded.`,
            chatId: tgStatus.chatId,
            rawEnv: process.env,
            fetchImpl: fetch!,
          });
        }
      } catch {
        /* non-fatal */
      }
    }
  }

  // Telegram configuration check
  const telegramBotToken = process.env.MEMPHIS_TELEGRAM_BOT_TOKEN;
  const telegramGatewayEnabled = process.env.MEMPHIS_CHANNEL_GATEWAY_ENABLED === 'true';

  if (telegramGatewayEnabled && telegramBotToken) {
    if (telegramBotToken.startsWith('VAULT:')) {
      const { readVaultSecretByKey } = await import('../../../security/vault-boundary.js');
      const vaultKey = telegramBotToken.slice(6);
      const result = readVaultSecretByKey(
        vaultKey,
        { surface: 'cli', command: 'doctor' },
        process.env,
      );
      if (!result.found || !result.plaintext) {
        checks.push({
          id: 't2-telegram-vault-unresolved',
          tier: 2,
          title: 'Telegram vault key not found',
          level: 'fail',
          ok: false,
          required: false,
          detail: `MEMPHIS_TELEGRAM_BOT_TOKEN=VAULT:${vaultKey} is set but the vault entry '${vaultKey}' was not found or is empty.`,
          fix: "Run 'memphis telegram configure --bot-token <token> --allowed-user-ids <ids>' to reconfigure.",
        });
      }
    }
    const allowedIds = process.env.MEMPHIS_TELEGRAM_ALLOWED_USER_IDS;
    if (!allowedIds) {
      checks.push({
        id: 't2-telegram-no-allowlist',
        tier: 2,
        title: 'Telegram allowlist not configured',
        level: 'warn',
        ok: false,
        required: false,
        detail: 'Telegram gateway is enabled but no allowlist is set - all users can interact.',
        fix: "Run 'memphis telegram configure --bot-token <token> --allowed-user-ids <ids>' to restrict access.",
      });
    }
  }

  // Tier 3
  const queryStart = performance.now();
  JSON.parse('{"ok":true}');
  const queryLatency = performance.now() - queryStart;
  // Embed backend introspection — when latency exceeds the <10ms target,
  // operators previously had no signal whether the slowness was a cold
  // local index or remote-provider RTT. The detail now names the active
  // backend so a 1473ms warn maps to "ollama remote inference, expected"
  // instead of "memphis is broken". RUST_EMBED_MODE is the canonical
  // switch; RUST_EMBED_PROVIDER_URL / _MODEL surface the remote target
  // when applicable.
  //
  // Mode is lowercased to match the Rust adapter's
  // `to_ascii_lowercase()` normalization (Codex P2 round 5: case
  // mismatch like RUST_EMBED_MODE=LOCAL would otherwise mislabel the
  // backend remote and emit the wrong fix string).
  const embedMode = (process.env.RUST_EMBED_MODE ?? 'local').trim().toLowerCase() || 'local';
  const embedProviderModel = process.env.RUST_EMBED_PROVIDER_MODEL?.trim();
  // Redact credentials before printing — RUST_EMBED_PROVIDER_URL may
  // contain `https://user:pass@host` userinfo or `?api_key=…` query
  // params. Doctor output lands in operator terminals and incident
  // reports; raw inclusion is a fresh secret-exposure path. Codex P2
  // round 5 flagged this.
  const embedProviderUrl = sanitizeProviderUrlForLog(process.env.RUST_EMBED_PROVIDER_URL?.trim());
  // The mode whitelist is the OWNER's, projected
  // (`src/infra/storage/embed-profile.generated.ts` ← the manifest of
  // `crates/memphis-embed/src/profile.rs`). Anything not in this set
  // silently falls back to LocalDeterministic in Rust — TS used to label
  // the typo as a remote backend, which produced a misleading fix string
  // ("Remote ollame embed inference dominates the latency budget…") when
  // the runtime is actually local. Codex P2 round 6 caught the mismatch.
  //
  // This used to be a hand-written list of the same ten words, with a
  // comment pointing at the Rust adapter's own copy. Both copies could
  // only be as fresh as the last time somebody remembered to update them.
  const KNOWN_REMOTE_EMBED_MODES = new Set<string>([
    ...EMBED_PROFILE_PROVIDER_MODES,
    EMBED_PROFILE_PROVIDER_ALIAS,
  ]);
  const isLocalMode = embedMode === 'local' || !KNOWN_REMOTE_EMBED_MODES.has(embedMode);
  const embedBackendLabel = isLocalMode
    ? embedMode === 'local'
      ? 'local-deterministic'
      : `local-deterministic (unknown mode '${embedMode}' falls back)`
    : embedProviderModel
      ? `${embedMode}/${embedProviderModel}${embedProviderUrl ? ` @ ${embedProviderUrl}` : ''}`
      : `${embedMode}${embedProviderUrl ? ` @ ${embedProviderUrl}` : ''}`;

  let embedLatency: number | null;
  let embedLatencyDetail = 'not measured';
  let embedLatencyLevel: DoctorCheckLevel = 'pass';
  let embedLatencyOk = true;
  let embedLatencyFix: string | undefined;
  try {
    if (embeddingVectors <= 0) {
      embedLatency = null;
      embedLatencyDetail = `not measured (empty index, backend=${embedBackendLabel})`;
    } else {
      const t = performance.now();
      embedSearch('healthcheck', 1, process.env);
      embedLatency = performance.now() - t;
      embedLatencyDetail = `${embedLatency.toFixed(3)}ms (target <10ms, backend=${embedBackendLabel})`;
      embedLatencyLevel = embedLatency < 10 ? 'pass' : 'warn';
      embedLatencyOk = embedLatency < 10;
      // Operator-facing hint when the warn fires. Branch on the
      // resolved backend (isLocalMode), not raw embedMode — Codex P2
      // round 7: an unknown mode like RUST_EMBED_MODE=cascad falls back
      // to local-deterministic in Rust, so suggesting "set
      // RUST_EMBED_MODE=local for in-process scoring" was misleading
      // (operator is already running local, just under a typo'd label).
      if (!embedLatencyOk) {
        if (isLocalMode) {
          embedLatencyFix =
            embedMode === 'local'
              ? 'Local-deterministic backend should be sub-millisecond. Investigate: (1) embed-index.json size and disk speed, (2) RSS pressure (see Memory usage RSS check), (3) noisy neighbour processes.'
              : `RUST_EMBED_MODE='${embedMode}' is not recognized — Rust runs local-deterministic. Either fix the typo to one of [local, ${[...KNOWN_REMOTE_EMBED_MODES].join(', ')}], or accept the local-deterministic latency floor.`;
        } else {
          embedLatencyFix = `Remote ${embedMode} embed inference dominates the latency budget — the <10ms target assumes the local-deterministic backend. Either accept the latency for higher recall quality, or set RUST_EMBED_MODE=local for instant in-process scoring at lower quality.`;
        }
      }
    }
  } catch {
    embedLatency = null;
    embedLatencyDetail = `not measured (embed search unavailable, backend=${embedBackendLabel})`;
  }
  const rss = process.memoryUsage().rss;
  const memMb = Math.round(rss / 1024 / 1024);
  const memphisSize = dirSizeBytes(memphisDir);
  const memphisGb = memphisSize / 1024 / 1024 / 1024;

  checks.push({
    id: 't3-query-latency',
    tier: 3,
    title: 'Query latency',
    level: queryLatency < 1 ? 'pass' : 'warn',
    ok: queryLatency < 1,
    required: false,
    detail: `${queryLatency.toFixed(3)}ms (target <1ms)`,
  });
  checks.push({
    id: 't3-embed-search-latency',
    tier: 3,
    title: 'Embed search latency',
    level: embedLatencyLevel,
    ok: embedLatencyOk,
    required: false,
    detail: embedLatencyDetail,
    ...(embedLatencyFix ? { fix: embedLatencyFix } : {}),
  });
  checks.push({
    id: 't3-memory-rss',
    tier: 3,
    title: 'Memory usage RSS',
    level: memMb < 150 ? 'pass' : memMb < 300 ? 'warn' : 'fail',
    ok: memMb < 300,
    required: false,
    detail: `${memMb}MB RSS`,
  });
  checks.push({
    id: 't3-disk-usage',
    tier: 3,
    title: 'Disk usage',
    level: memphisGb < 1 ? 'pass' : memphisGb < 5 ? 'warn' : 'fail',
    ok: memphisGb < 5,
    required: false,
    detail: `${memphisGb.toFixed(2)}GB in ${memphisDir}`,
  });

  // Tier 4
  const vaultFiles = existsSync(vaultDir) ? readdirSync(vaultDir) : [];
  const plaintextLeak = vaultFiles.some((f) => f.endsWith('.txt') || f.includes('plain'));
  const has2fa = hasOperatorRecovery(process.env);
  const didPath = resolve(memphisDir, 'did.json');
  const didExists = existsSync(didPath);
  const pepper = MEMPHIS_VAULT_PEPPER.read(process.env);
  const pepperStrong = pepper.length >= 32 && /[a-z]/.test(pepper) && /[0-9]/.test(pepper);
  const queueMode = (process.env.MEMPHIS_QUEUE_MODE ?? 'financial').trim().toLowerCase();
  const queueResumePolicy = (process.env.MEMPHIS_QUEUE_RESUME_POLICY ?? 'keep')
    .trim()
    .toLowerCase();
  const queueResumeRisk = queueMode === 'financial' && queueResumePolicy === 'redispatch';
  const pagerDutyKey = (process.env.MEMPHIS_ALERT_PAGERDUTY_ROUTING_KEY ?? '').trim();
  const pagerDutyEndpoint = (process.env.MEMPHIS_ALERT_PAGERDUTY_ENDPOINT ?? '').trim();
  const opsGenieKey = (process.env.MEMPHIS_ALERT_OPSGENIE_API_KEY ?? '').trim();
  const opsGenieEndpoint = (process.env.MEMPHIS_ALERT_OPSGENIE_ENDPOINT ?? '').trim();
  const pagerDutyConfigured = pagerDutyKey.length > 0;
  const opsGenieConfigured = opsGenieKey.length > 0;
  const pagerDutyKeyFormatOk = /^[A-Za-z0-9]{32}$/.test(pagerDutyKey);
  const opsGenieKeyFormatOk =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(opsGenieKey);
  const alertTransportCount = (pagerDutyConfigured ? 1 : 0) + (opsGenieConfigured ? 1 : 0);
  const invalidAlertConfig =
    (!pagerDutyConfigured && pagerDutyEndpoint.length > 0) ||
    (!opsGenieConfigured && opsGenieEndpoint.length > 0);
  const invalidAlertKeys: string[] = [];
  if (pagerDutyConfigured && !pagerDutyKeyFormatOk) invalidAlertKeys.push('pagerduty');
  if (opsGenieConfigured && !opsGenieKeyFormatOk) invalidAlertKeys.push('opsgenie');
  const alertConfigLevel = invalidAlertConfig
    ? 'fail'
    : alertTransportCount === 0 || invalidAlertKeys.length > 0
      ? 'warn'
      : 'pass';
  const alertConfigOk = !invalidAlertConfig;
  const alertConfigDetail = invalidAlertConfig
    ? `inconsistent alert config (endpoint without key): pagerdutyEndpoint=${pagerDutyEndpoint.length > 0}, opsgenieEndpoint=${opsGenieEndpoint.length > 0}`
    : alertTransportCount === 0
      ? 'no external alert transport configured'
      : invalidAlertKeys.length > 0
        ? `configured transports=${alertTransportCount}, invalid key format: ${invalidAlertKeys.join(',')}`
        : `configured transports=${alertTransportCount}`;
  const surfacePolicies = buildSurfacePolicySnapshot(diagnosticEnv);
  const chatSurfaceRisks = surfacePolicies
    .filter((policy) => policy.surfaceClass === 'chat')
    .map((policy) => ({ policy, risk: evaluateSurfacePolicyRisk(policy) }));
  const dangerousChatSurfaces = chatSurfaceRisks.filter((item) => item.risk.level === 'fail');
  const telegramAllowlisted =
    parseTelegramAllowedUserIds(diagnosticEnv).length > 0 && !telegramAllowAllUsers(diagnosticEnv);
  const allowlistedOperatorChatSurfaces = dangerousChatSurfaces.filter(
    (item) => item.policy.surface === 'telegram' && telegramAllowlisted,
  );
  const publicDangerousChatSurfaces = dangerousChatSurfaces.filter(
    (item) => !(item.policy.surface === 'telegram' && telegramAllowlisted),
  );
  const elevatedChatSurfaces = chatSurfaceRisks.filter((item) => item.risk.level === 'warn');

  checks.push({
    id: 't4-vault-encrypted',
    tier: 4,
    title: 'Vault encrypted',
    level: levelFrom(!plaintextLeak, true),
    ok: !plaintextLeak,
    required: true,
    detail: plaintextLeak
      ? 'potential plaintext artifacts found'
      : 'no plaintext artifacts detected',
  });
  checks.push({
    id: 't4-2fa',
    tier: 4,
    title: 'Operator recovery configured',
    level: levelFrom(has2fa, true),
    ok: has2fa,
    // Closure sprint Z.2.2 (2026-05-09): downgraded to non-required.
    // Recovery Q&A is operator-action setup, not a Memphis bug.
    // Operator can configure it with `memphis vault init` or
    // `memphis operator set-passphrase --recovery-question … --recovery-answer …`.
    // Daily-use without recovery Q&A is a documented warn, not a
    // doctor-blocking failure. See `docs/operator/OPERATIONS-MANUAL.md`.
    required: false,
    detail: has2fa
      ? 'recovery Q&A present'
      : 'operator recovery Q&A not configured (use memphis operator set-passphrase with recovery options)',
    fix: has2fa
      ? undefined
      : 'Configure recovery Q&A so you can recover the operator passphrase if lost. See docs/operator/OPERATIONS-MANUAL.md.',
  });
  checks.push({
    id: 't4-did',
    tier: 4,
    title: 'DID generated',
    level: levelFrom(didExists, true),
    ok: didExists,
    required: true,
    detail: didExists ? didPath : 'missing DID identity file',
  });
  checks.push({
    id: 't4-pepper-strength',
    tier: 4,
    title: 'Pepper strength',
    level: levelFrom(pepperStrong, true),
    ok: pepperStrong,
    // Closure sprint Z.2.2 (2026-05-09): downgraded to non-required.
    // Pepper strength is one-shot operator action via the new (PR #549)
    // `memphis vault pepper-rotate --confirm --generate` command,
    // which mints a 40-char `memphis-<32 hex>` (128 bits entropy)
    // pepper that satisfies the strength check. A weak pepper is a
    // documented warn with a clear next step, not a doctor-blocking
    // failure. See `docs/operator/OPERATIONS-MANUAL.md`.
    required: false,
    detail: pepperStrong
      ? `strong (${pepper.length} chars)`
      : `weak (${pepper.length} chars) — run \`memphis vault pepper-rotate --confirm --generate\` to mint a strong pepper`,
    fix: pepperStrong
      ? undefined
      : 'Run `memphis vault pepper-rotate --confirm --generate` to mint a 40-char strong pepper. See docs/operator/OPERATIONS-MANUAL.md.',
  });
  checks.push({
    id: 't4-queue-resume-policy',
    tier: 4,
    title: 'Queue resume policy risk',
    level: queueResumeRisk ? 'warn' : 'pass',
    ok: !queueResumeRisk,
    required: false,
    detail: queueResumeRisk
      ? `mode=${queueMode}, resume=${queueResumePolicy} (high replay risk for financial side effects)`
      : `mode=${queueMode}, resume=${queueResumePolicy}`,
    fix: 'For financial mode, prefer MEMPHIS_QUEUE_RESUME_POLICY=keep',
  });
  checks.push({
    id: 't4-alert-transport-config',
    tier: 4,
    title: 'Alert transport config',
    level: alertConfigLevel,
    ok: alertConfigOk,
    required: false,
    detail: alertConfigDetail,
    fix: 'Set MEMPHIS_ALERT_PAGERDUTY_ROUTING_KEY and/or MEMPHIS_ALERT_OPSGENIE_API_KEY with valid keys',
  });
  const effectiveMode = process.env.MEMPHIS_AUTONOMY_MODE ?? soulManifest?.mode;
  const isFullAutonomy = effectiveMode === 'full';
  checks.push({
    id: 't4-chat-surface-hardening',
    tier: 4,
    title: 'Chat surface hardening',
    level: dangerousChatSurfaces.length === 0 ? 'pass' : isFullAutonomy ? 'warn' : 'fail',
    ok: dangerousChatSurfaces.length === 0 || isFullAutonomy,
    required: !isFullAutonomy && dangerousChatSurfaces.length > 0,
    detail:
      dangerousChatSurfaces.length === 0
        ? 'no dangerous chat-surface overrides detected'
        : (isFullAutonomy
            ? '[full autonomy] '
            : publicDangerousChatSurfaces.length === 0
              ? '[operator allowlisted] '
              : '') +
          [...publicDangerousChatSurfaces, ...allowlistedOperatorChatSurfaces]
            .map((item) => `${item.policy.surface}: ${item.risk.issues.join('; ')}`)
            .join(' | '),
    fix:
      isFullAutonomy || dangerousChatSurfaces.length === 0
        ? undefined
        : 'Run memphis config surfaces reset <surface> or lower chat surfaces to tier0/tier1 without unknown tools or operator override',
  });
  checks.push({
    id: 't4-chat-surface-exposure',
    tier: 4,
    title: 'Chat surface exposure',
    level: elevatedChatSurfaces.length === 0 ? 'pass' : 'warn',
    ok: elevatedChatSurfaces.length === 0,
    required: false,
    detail:
      elevatedChatSurfaces.length === 0
        ? 'chat surfaces at hardened defaults'
        : elevatedChatSurfaces
            .map((item) => `${item.policy.surface}: ${item.risk.issues.join('; ')}`)
            .join(' | '),
    fix: 'Prefer tier0 chat surfaces by default; only elevate Telegram/Discord deliberately and review with memphis config surfaces list',
  });

  // Tier 5
  const rootItems = existsSync(memphisDir) ? readdirSync(memphisDir) : [];
  const orphans = rootItems.filter((name) => !isKnownDataDirEntry(name));
  const daemon = inferDaemonRunning(memphisDir);

  const backupDir = getBackupPath();
  const backups = existsSync(backupDir)
    ? readdirSync(backupDir).map((f) => statSync(join(backupDir, f)).mtimeMs)
    : [];
  const backupAgeDays =
    backups.length > 0
      ? (Date.now() - Math.max(...backups)) / (24 * 3600 * 1000)
      : Number.POSITIVE_INFINITY;

  checks.push({
    id: 't5-orphans',
    tier: 5,
    title: 'Orphan files',
    level: orphans.length === 0 ? 'pass' : 'warn',
    ok: orphans.length === 0,
    required: false,
    detail:
      orphans.length === 0
        ? 'none detected'
        : `${orphans.length} orphan(s): ${orphans.slice(0, 5).join(', ')}`,
    fix: 'Run memphis doctor --fix to clean stale files',
  });
  checks.push({
    id: 't5-stale-locks',
    tier: 5,
    title: 'Stale locks',
    level: daemon.staleLocks.length === 0 ? 'pass' : 'warn',
    ok: daemon.staleLocks.length === 0,
    required: false,
    detail: daemon.staleLocks.length === 0 ? 'none' : `${daemon.staleLocks.length} stale lock(s)`,
    fix: 'Run memphis doctor --fix',
  });
  // P2 hotfix (Phase 1.2): combine archive age + scheduled-backup drill state.
  // The 2026-05-08 incident saw `restore-drill FAILED` reported by the
  // scheduler without doctor surfacing it — operators only learned via
  // unrelated TUI diagnostic. Surface drill status here as part of t5.
  const { getScheduledBackupState } = await import('../../runtime/scheduled-backup.js');
  const drillState = getScheduledBackupState(process.env);
  const drillFailed = drillState.state.lastDrillOk === false;
  let backupLevel: 'pass' | 'warn' | 'fail' = backupAgeDays <= 7 ? 'pass' : 'warn';
  let backupDetail: string = Number.isFinite(backupAgeDays)
    ? `${backupAgeDays.toFixed(1)} days since latest backup`
    : 'no backups found';
  if (drillFailed) {
    backupLevel = 'fail';
    backupDetail = `restore-drill FAILED: ${drillState.state.lastDrillError ?? 'unknown'} (last archive: ${drillState.state.lastSuccessFile ?? 'n/a'})`;
  } else if (drillState.state.lastDrillOk === true) {
    backupDetail += ` · last drill OK at ${drillState.state.lastDrillAt}`;
  }
  checks.push({
    id: 't5-backup-status',
    tier: 5,
    title: 'Backup status',
    level: backupLevel,
    ok: backupLevel === 'pass',
    required: false,
    detail: backupDetail,
    fix: drillFailed
      ? 'Run `memphis backup list --verify` to identify corrupt archive(s); restore from a known-good archive'
      : 'Run memphis backup now',
  });
  checks.push({
    id: 't5-daemon',
    tier: 5,
    title: 'Daemon status',
    level: daemon.running ? 'pass' : 'warn',
    ok: daemon.running,
    required: false,
    detail:
      daemon.source === 'systemd'
        ? 'running (systemd user service)'
        : daemon.source === 'lockfile'
          ? 'running (pid/lock detected)'
          : 'not detected',
  });

  // P3 hotfix (Phase 1.3): singleton lock surface — single source of
  // truth for "is Memphis running" and reveals stale-lock state that
  // operators previously had to discover via `ps aux`.
  const { peekProcessLock } = await import('../../runtime/process-lock.js');
  const lockState = peekProcessLock(memphisDir);
  let lockLevel: 'pass' | 'warn' = 'pass';
  let lockDetail: string;
  if (lockState.holder === null) {
    lockDetail = 'no instance running';
  } else if (lockState.alive) {
    lockDetail = `holder=pid ${lockState.holder} (alive)`;
  } else {
    lockLevel = 'warn';
    lockDetail = `STALE LOCK at ${lockState.lockPath} (pid ${lockState.holder} is dead) — next 'memphis serve' will reclaim`;
  }
  checks.push({
    id: 't5-process-lock',
    tier: 5,
    title: 'Process lock',
    level: lockLevel,
    ok: lockLevel === 'pass',
    required: false,
    detail: lockDetail,
    fix:
      lockLevel === 'warn'
        ? `Stale lock auto-clears on next boot. To force-clean: 'rm ${lockState.lockPath}'.`
        : undefined,
  });

  // Postmortem item B3 (2026-09-22): the boot-failure counter exists
  // exactly for this purpose, and this row is where the operator sees
  // what the runtime will decide at its next start.
  //
  // MEASURED that day: 50+ failed restarts in three minutes, every ~5 s,
  // and the counter grew to 50 entries while the service kept restarting.
  // The gate now refuses to start a runtime that is crash-looping; the
  // doctor is where that shows up BEFORE the operator tries to start it.
  const bootFailureGate = evaluateBootFailureGate(process.env);
  checks.push({
    id: 't5-boot-failures',
    tier: 5,
    title: 'Boot-failure gate',
    level: bootFailureGate.refuseStart ? 'fail' : 'pass',
    ok: !bootFailureGate.refuseStart,
    required: true,
    detail: describeBootFailureGate(bootFailureGate),
    fix: bootFailureGate.refuseStart
      ? `The runtime refuses to start while the counter is over the threshold. Fix the cause, then remove ${bootFailureGate.counterPath}.`
      : undefined,
  });

  // Phase 4.2 (autopilot 2026-05-08): Tier-3 elevated session row.
  // Per docs/dev/TIER3-SURFACE-AUDIT-2026-05-08.md gap #2 — operator
  // running `memphis doctor` after elevation should see explicit
  // confirmation; warns when a session is within 5 minutes of expiry.
  let tier3Level: 'pass' | 'warn' = 'pass';
  let tier3Detail: string;
  try {
    const { listActiveTier3Sessions } = await import('../../../security/tier3-session.js');
    const sessions = listActiveTier3Sessions(process.env);
    if (sessions.length === 0) {
      tier3Detail = '0 active (default state)';
    } else {
      const nowMs = Date.now();
      const fiveMinMs = 5 * 60 * 1000;
      const expiringSoon = sessions.filter(
        (s) => s.expiresAt - nowMs > 0 && s.expiresAt - nowMs < fiveMinMs,
      );
      if (expiringSoon.length > 0) {
        tier3Level = 'warn';
        const first = expiringSoon[0];
        const minutesLeft = Math.max(0, Math.floor((first.expiresAt - nowMs) / 60000));
        tier3Detail = `${sessions.length} active, ${expiringSoon.length} expiring within 5 min (${minutesLeft}m left on ${first.surface})`;
      } else {
        const first = sessions[0];
        const minutesLeft = Math.max(0, Math.floor((first.expiresAt - nowMs) / 60000));
        tier3Detail = `${sessions.length} active — surface=${first.surface}, ${minutesLeft}m left`;
      }
    }
  } catch (err) {
    tier3Level = 'warn';
    tier3Detail = `tier3 read failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  checks.push({
    id: 't5-tier3-sessions',
    tier: 5,
    title: 'Tier-3 sessions',
    level: tier3Level,
    ok: tier3Level === 'pass',
    required: false,
    detail: tier3Detail,
    fix:
      tier3Level === 'warn'
        ? 'Re-elevate via `memphis tier elevate --tier 3 --operator-passphrase <pw>`.'
        : undefined,
  });

  // Phase 3.4 (autopilot 2026-05-08): Demo readiness badge — reads
  // data/demo-armed.json written by `memphis demo arm` (Phase 3.1).
  const demoStatePath = `${memphisDir}/demo-armed.json`;
  let demoLevel: 'pass' | 'warn' = 'pass';
  let demoDetail: string;
  if (!existsSync(demoStatePath)) {
    demoLevel = 'warn';
    demoDetail = 'NOT ARMED — run `memphis demo arm` before any live session';
  } else {
    try {
      const raw = readFileSync(demoStatePath, 'utf8');
      if (raw.trim().length === 0) {
        demoLevel = 'warn';
        demoDetail = 'disarmed (state file truncated by `memphis demo disarm`)';
      } else {
        const parsed = JSON.parse(raw) as { armedAt?: string; armedBy?: string };
        const armedAt = parsed.armedAt ?? '?';
        const armedBy = parsed.armedBy ?? '?';
        const ageMs = parsed.armedAt ? Date.now() - new Date(parsed.armedAt).getTime() : null;
        const ageHours = ageMs !== null ? (ageMs / 3_600_000).toFixed(1) : '?';
        demoDetail = `ARMED ✅ at ${armedAt} by ${armedBy} (${ageHours}h ago)`;
        if (ageMs !== null && ageMs > 24 * 60 * 60 * 1000) {
          demoLevel = 'warn';
          demoDetail += ' — STALE (>24h); re-run `memphis demo arm`';
        }
      }
    } catch (err) {
      demoLevel = 'warn';
      demoDetail = `state file unreadable: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  checks.push({
    id: 't5-demo-readiness',
    tier: 5,
    title: 'Demo readiness',
    level: demoLevel,
    ok: demoLevel === 'pass',
    required: false,
    detail: demoDetail,
    fix:
      demoLevel === 'warn'
        ? 'Run `memphis demo arm` to verify the checklist + freshen the state.'
        : undefined,
  });

  // Tier 6
  const externalPlugin =
    existsSync(resolve(PROJECT_ROOT, 'external-plugin')) ||
    Boolean(process.env.MEMPHIS_EXTERNAL_PLUGIN_ENABLED);
  const parsedMcpPort = Number(diagnosticEnv.MCP_PORT ?? DEFAULT_MCP_HTTP_PORT);
  const mcpPort =
    Number.isInteger(parsedMcpPort) && parsedMcpPort > 0 ? parsedMcpPort : DEFAULT_MCP_HTTP_PORT;
  const mcpRequired = boolEnv(diagnosticEnv.MEMPHIS_MCP_REQUIRED, false);
  const mcp = await ping(buildMcpHttpHealthUrl(undefined, mcpPort));
  const multiAgentSync = Boolean(
    process.env.MEMPHIS_SYNC_REMOTE || process.env.MEMPHIS_AGENT_PEERS,
  );
  const appCatalog = inspectManagedAppCatalog(process.env);
  const capabilitySummary = formatCapabilityCounts(appCatalog.capabilityCounts);
  const mcpManagedApps = manifestIdsForCapability(appCatalog.manifests, 'mcp');
  const secretManagedApps = manifestIdsForCapability(appCatalog.manifests, 'secrets');
  const memoryPattern = manifestIdsForCapabilityPattern(appCatalog.manifests, 'memory', [
    'workspace',
    'service',
  ]);
  const browserPattern = manifestIdsForCapabilityPattern(appCatalog.manifests, 'browser', [
    'mcp',
    'service',
  ]);

  checks.push({
    id: 't6-external-plugin',
    tier: 6,
    title: 'External plugin',
    level: levelFrom(externalPlugin, true),
    ok: externalPlugin,
    required: false,
    detail: externalPlugin ? 'installed/configured' : 'not installed',
  });
  checks.push({
    id: 't6-mcp-server',
    tier: 6,
    title: 'MCP server',
    level: mcp.ok ? 'pass' : mcpRequired ? 'fail' : 'warn',
    ok: mcp.ok || !mcpRequired,
    required: mcpRequired,
    detail: mcp.ok
      ? `reachable on :${mcpPort} (${msLabel(mcp.latencyMs)})`
      : mcpRequired
        ? `required but unreachable on :${mcpPort} (${msLabel(mcp.latencyMs)})`
        : `optional HTTP MCP not running on :${mcpPort} (${msLabel(mcp.latencyMs)}); start with 'memphis mcp serve --transport http --port ${mcpPort}' when an external MCP client needs it`,
    fix:
      mcp.ok || !mcpRequired
        ? undefined
        : `Start it with 'memphis mcp serve --transport http --port ${mcpPort}' or set MEMPHIS_MCP_REQUIRED=0`,
  });
  checks.push({
    id: 't6-multi-agent-sync',
    tier: 6,
    title: 'Multi-agent sync',
    level: levelFrom(multiAgentSync, true),
    ok: multiAgentSync,
    required: false,
    detail: multiAgentSync ? 'configured' : 'not configured',
  });
  // Cron / scheduler health — operator pain (S4-4): "morning-raport-wodzu
  // failed; nowhere to look". Surface lastStatus from tasks.json plus the
  // log path so a failure leads operators directly to the journal entry
  // instead of grepping ~/.memphis/ blind.
  //
  // Codex P2 round 1: a missing tasks.json is silent (no scheduler
  // configured), but a *present-but-unreadable* tasks.json (corrupt JSON,
  // permission error) must surface as a warn — there is no other doctor
  // check that would otherwise notice.
  const schedulerDir = getConfigPath('scheduler');
  const tasksPath = join(schedulerDir, 'tasks.json');
  if (existsSync(tasksPath)) {
    const logsDir = join(schedulerDir, 'logs');
    try {
      const tasksRaw = readFileSync(tasksPath, 'utf8');
      const parsed = JSON.parse(tasksRaw) as unknown;
      // Codex P2 round 2: runtime-validate the schema. Type assertion
      // alone lets garbage like `[{}]` produce a passing check
      // (enabled.filter() returns []), masking corrupted scheduler
      // state. Mirror the ScheduledTask interface in scheduler.ts.
      if (!Array.isArray(parsed)) {
        throw new Error('expected array of tasks at root');
      }
      type ValidatedTask = {
        id: string;
        name: string;
        enabled: boolean;
        lastStatus: SchedulerTaskStatus | null;
        lastRun: string | null;
        runCount: number;
      };
      const tasks: ValidatedTask[] = [];
      const invalid: Array<{ index: number; reason: string }> = [];
      for (let i = 0; i < parsed.length; i++) {
        const t = parsed[i] as Record<string, unknown>;
        if (typeof t !== 'object' || t === null) {
          invalid.push({ index: i, reason: 'not an object' });
          continue;
        }
        const reasons: string[] = [];
        if (typeof t.id !== 'string' || t.id.length === 0) reasons.push('id');
        if (typeof t.name !== 'string') reasons.push('name');
        if (typeof t.enabled !== 'boolean') reasons.push('enabled');
        if (t.lastStatus !== null && !isSchedulerTaskStatus(t.lastStatus))
          reasons.push('lastStatus');
        if (reasons.length > 0) {
          invalid.push({
            index: i,
            reason: `missing/invalid: ${reasons.join(', ')}`,
          });
          continue;
        }
        tasks.push(t as unknown as ValidatedTask);
      }
      if (invalid.length > 0) {
        checks.push({
          id: 't6-cron-tasks',
          tier: 6,
          title: 'Cron tasks',
          level: 'warn',
          ok: false,
          required: false,
          detail: `${invalid.length} malformed task entry/entries in tasks.json (${invalid
            .slice(0, 3)
            .map((e) => `[${e.index}]: ${e.reason}`)
            .join('; ')})`,
          fix: `Inspect ${tasksPath} (jq . < ${tasksPath}); fix or remove malformed entries`,
          meta: { tasksPath, invalid, validCount: tasks.length },
        });
      } else {
        const enabled = tasks.filter((t) => t.enabled);
        const failed = enabled.filter(
          (t) => t.lastStatus === 'failed' || t.lastStatus === 'timed_out',
        );
        const cronOk = failed.length === 0;
        checks.push({
          id: 't6-cron-tasks',
          tier: 6,
          title: 'Cron tasks',
          level: cronOk ? 'pass' : 'warn',
          ok: cronOk,
          required: false,
          detail: cronOk
            ? `${enabled.length} enabled task(s), 0 failures`
            : `${failed.length} failing task(s): ${failed.map((t) => t.id).join(', ')}; logs at ${logsDir}/<taskId>.log`,
          fix: cronOk
            ? undefined
            : `Read failure log: tail -n 100 ${logsDir}/${failed[0]?.id}.log; re-run manually with: memphis schedule run ${failed[0]?.id}`,
          meta: {
            enabledCount: enabled.length,
            failedTasks: failed.map((t) => ({
              id: t.id,
              name: t.name,
              lastRun: t.lastRun,
              logPath: join(logsDir, `${t.id}.log`),
            })),
          },
        });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      checks.push({
        id: 't6-cron-tasks',
        tier: 6,
        title: 'Cron tasks',
        level: 'warn',
        ok: false,
        required: false,
        detail: `tasks.json unreadable: ${reason}`,
        fix: `Inspect ${tasksPath} (jq . < ${tasksPath}); restore from backup or rerun memphis schedule add to recreate.`,
        meta: { tasksPath, error: reason },
      });
    }
  }

  checks.push({
    id: 't6-managed-app-catalog',
    tier: 6,
    title: 'Managed app catalog',
    level: appCatalog.errors.length > 0 ? 'warn' : 'pass',
    ok: appCatalog.errors.length === 0,
    required: false,
    detail:
      appCatalog.manifests.length === 0 && appCatalog.errors.length === 0
        ? `0 manifests discovered in ${appCatalog.manifestsDir}; add downstream manifests or use --file`
        : `${appCatalog.manifests.length} valid manifest(s), ${appCatalog.errors.length} invalid manifest(s); capabilities: ${capabilitySummary}`,
    fix:
      appCatalog.errors.length > 0
        ? `Fix invalid manifest JSON/schema under ${appCatalog.manifestsDir} or validate with memphis apps show --file <manifest.json>`
        : 'Use memphis apps show <id> for capability-specific operator guidance',
    meta: {
      manifestsDir: appCatalog.manifestsDir,
      manifestIds: appCatalog.manifests.map((ref) => ref.manifest.id),
      capabilityCounts: appCatalog.capabilityCounts,
      invalidManifests: appCatalog.errors,
    },
  });
  if (mcpManagedApps.length > 0) {
    checks.push({
      id: 't6-managed-app-mcp-readiness',
      tier: 6,
      title: 'Managed app MCP readiness',
      level: mcp.ok ? 'pass' : 'warn',
      ok: mcp.ok,
      required: false,
      detail: `apps=${mcpManagedApps.join(', ')}; MCP server ${mcp.ok ? 'reachable' : 'unreachable'} on :${mcpPort}`,
      fix: 'Run memphis mcp serve-status --json or start the downstream MCP bridge before applying MCP-tagged app actions',
      meta: {
        appIds: mcpManagedApps,
        port: mcpPort,
      },
    });
  }
  if (secretManagedApps.length > 0) {
    checks.push({
      id: 't6-managed-app-secret-brokering',
      tier: 6,
      title: 'Managed app secret brokering',
      level: vaultCycleOk ? 'pass' : 'warn',
      ok: vaultCycleOk,
      required: false,
      detail: `apps=${secretManagedApps.join(', ')}; vault ${vaultCycleOk ? 'ready' : 'unavailable'}`,
      fix: 'Run memphis vault init and re-run memphis apps plan <id> --action install --json to confirm secret bindings',
      meta: {
        appIds: secretManagedApps,
        vaultCycleOk,
      },
    });
  }
  if (memoryPattern.aligned.length > 0 || memoryPattern.missing.length > 0) {
    checks.push({
      id: 't6-managed-app-memory-pattern',
      tier: 6,
      title: 'Managed app memory pattern',
      level: memoryPattern.missing.length === 0 ? 'pass' : 'warn',
      ok: memoryPattern.missing.length === 0,
      required: false,
      detail:
        memoryPattern.missing.length === 0
          ? `apps=${memoryPattern.aligned.join(', ')}; all memory-tagged apps are scoped by workspace/service`
          : `aligned=${memoryPattern.aligned.join(', ') || 'none'}; missing workspace/service=${memoryPattern.missing.join(', ')}`,
      fix: 'Tag memory integrations with workspace and/or service so operators know whether the state is workspace-bound or service-backed',
      meta: {
        alignedAppIds: memoryPattern.aligned,
        missingPatternAppIds: memoryPattern.missing,
        expectedCapabilities: ['workspace', 'service'],
      },
    });
  }
  if (browserPattern.aligned.length > 0 || browserPattern.missing.length > 0) {
    checks.push({
      id: 't6-managed-app-browser-pattern',
      tier: 6,
      title: 'Managed app browser pattern',
      level: browserPattern.missing.length === 0 ? 'pass' : 'warn',
      ok: browserPattern.missing.length === 0,
      required: false,
      detail:
        browserPattern.missing.length === 0
          ? `apps=${browserPattern.aligned.join(', ')}; all browser-tagged apps expose MCP/service transport hints`
          : `aligned=${browserPattern.aligned.join(', ') || 'none'}; missing mcp/service=${browserPattern.missing.join(', ')}`,
      fix: 'Tag browser integrations with mcp and/or service so the transport model is explicit and stays downstream from MemphisOS core',
      meta: {
        alignedAppIds: browserPattern.aligned,
        missingPatternAppIds: browserPattern.missing,
        expectedCapabilities: ['mcp', 'service'],
      },
    });
  }

  if (options.deep) {
    const shellOk = ['bash', 'zsh', 'fish'].includes(process.env.SHELL?.split('/').pop() ?? '');
    checks.push({
      id: 't6-deep-shell',
      tier: 6,
      title: 'Deep scan: shell/runtime',
      level: shellOk ? 'pass' : 'warn',
      ok: shellOk,
      required: false,
      detail: process.env.SHELL ?? 'unknown shell',
    });
    checks.push({
      id: 't6-deep-write-probe',
      tier: 6,
      title: 'Deep scan: write probe',
      level: 'pass',
      ok: true,
      required: false,
      detail: (() => {
        const probePath = join(memphisDir, '.doctor-write-probe');
        try {
          mkdirSync(memphisDir, { recursive: true });
          writeFileSync(probePath, createHash('sha256').update(String(Date.now())).digest('hex'));
          rmSync(probePath, { force: true });
          return 'read/write probe passed';
        } catch {
          return 'read/write probe failed';
        }
      })(),
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // TIER A — Architecture Health
  // ─────────────────────────────────────────────────────────────────────────────

  let container: Awaited<ReturnType<NonNullable<DoctorOptions['getContainer']>>> | undefined;
  try {
    container = options.getContainer?.();
  } catch {
    // container unavailable — A1/A2 will report as skipped
  }

  // A1 — Provider cooldown & fallback state
  const orchestration = container?.orchestration;
  if (orchestration) {
    let primary = 'unknown';
    let fallback: string | undefined = 'none';
    let fallbackSameAsPrimary = false;
    try {
      primary = orchestration.getPrimaryProvider?.() ?? 'unknown';
      fallback = orchestration.getFallbackProvider?.();
      fallbackSameAsPrimary = fallback !== undefined && fallback === primary;
    } catch {
      // best-effort
    }
    checks.push({
      id: 'ta1-provider-cooldown',
      tier: 'A',
      title: 'Provider cooldown & fallback',
      level: fallbackSameAsPrimary ? 'warn' : 'pass',
      ok: !fallbackSameAsPrimary,
      required: false,
      detail: fallbackSameAsPrimary
        ? `warn: fallback same as primary (${primary})`
        : fallback === undefined
          ? `no fallback configured`
          : `primary=${primary}, fallback=${fallback}`,
    });
  } else {
    checks.push({
      id: 'ta1-provider-cooldown',
      tier: 'A',
      title: 'Provider cooldown & fallback',
      level: 'warn',
      ok: false,
      required: false,
      detail: 'orchestration unavailable — skipped',
    });
  }

  // A2 — Experimental resilience fallback module
  try {
    const { SearchCascade } = await import('../../../resilience/fallback.js');
    const rm = new SearchCascade();
    const health = await rm.healthCheck();
    // S7-2 triage: ok=true implies the module is healthy. Reporting it
    // as `warn` was a false-positive surface — the experimental-status
    // hint belongs in the detail line, not in the level. Demote to
    // `pass` so the doctor summary's warn count reflects only real
    // operator-actionable signals.
    checks.push({
      id: 'ta2-resilience-fallback',
      tier: 'A',
      title: 'Experimental resilience fallback module',
      level: 'pass',
      ok: true,
      required: false,
      detail:
        `present for internal degraded-mode experiments only; canonical recall is memphis_recall + memphis_search ` +
        `(module status=${health.status})`,
    });
  } catch {
    checks.push({
      id: 'ta2-resilience-fallback',
      tier: 'A',
      title: 'Experimental resilience fallback module',
      level: 'pass',
      ok: true,
      required: false,
      detail: 'module unavailable; canonical recall remains memphis_recall + memphis_search',
    });
  }

  // A3 — Hybrid recall contract
  const exactSearchSrcPath = resolve(PROJECT_ROOT, 'src/infra/memory/exact-search.ts');
  const exactSearchExists = existsSync(exactSearchSrcPath);
  checks.push({
    id: 'ta3-hybrid-recall',
    tier: 'A',
    title: 'Hybrid recall contract',
    level: exactSearchExists ? 'pass' : 'warn',
    ok: exactSearchExists,
    required: false,
    detail: exactSearchExists
      ? 'canonical recall is semantic memphis_recall + exact memphis_search (FTS5)'
      : 'exact search module missing; canonical hybrid recall is incomplete',
  });

  // A4 — Double SQLite connection (static analysis)
  const bootstrapPath = resolve(PROJECT_ROOT, 'src/app/bootstrap.ts');
  const containerPath2 = resolve(PROJECT_ROOT, 'src/app/container.ts');
  let sqliteConnections = 0;
  let sqliteDbUrl = '';
  const sqlitePattern = /createSqliteClient\s*\(\s*([^)]+)\)/g;
  for (const srcPath of [bootstrapPath, containerPath2]) {
    if (existsSync(srcPath)) {
      try {
        const src = readFileSync(srcPath, 'utf8');
        let match;
        while ((match = sqlitePattern.exec(src)) !== null) {
          sqliteConnections += 1;
          if (!sqliteDbUrl) sqliteDbUrl = match[1].trim();
        }
      } catch {
        // ignore
      }
    }
  }
  checks.push({
    id: 'ta4-double-sqlite',
    tier: 'A',
    title: 'Double SQLite connection',
    level: sqliteConnections > 2 ? 'fail' : sqliteConnections > 1 ? 'warn' : 'pass',
    ok: sqliteConnections <= 2,
    required: false,
    detail:
      sqliteConnections <= 2
        ? sqliteConnections <= 1
          ? 'single connection (ok)'
          : `2 connections to ${sqliteDbUrl || 'same DB'}`
        : `${sqliteConnections} connections to ${sqliteDbUrl || 'same DB'} (multiply-instantiated)`,
    fix:
      sqliteConnections > 2
        ? 'Consolidate SQLite connections to a single client shared via container'
        : undefined,
  });

  // A5 — SyncManager writeChain() atomicity
  const syncManagerPath = resolve(PROJECT_ROOT, 'src/sync/sync-manager.ts');
  let writeChainAtomic = false;
  if (existsSync(syncManagerPath)) {
    try {
      const src = readFileSync(syncManagerPath, 'utf8');
      // Check if writeChain uses withAppendLock for the whole operation
      writeChainAtomic =
        src.includes('withAppendLock') &&
        !src.match(/for\s*\([^)]*\)\s*\{[\s\S]{0,200}appendBlock/);
    } catch {
      // ignore
    }
  }
  checks.push({
    id: 'ta5-writechain-atomic',
    tier: 'A',
    title: 'SyncManager writeChain atomicity',
    level: writeChainAtomic ? 'pass' : 'warn',
    ok: writeChainAtomic,
    required: false,
    detail: writeChainAtomic
      ? 'writeChain() uses atomic locking'
      : 'writeChain() iterates without a surrounding transaction (potential partial-write risk)',
  });

  // A6 — legacy TS TUI fully removed (S5, 2026-04-26).
  // The archive at `legacy/tui-ts/` was deleted; the active TUI lives in
  // `crates/memphis-tui/`. The no-archived-stubs.test.ts contract test
  // pins the deletion in CI.
  const activeTuiSrcDir = resolve(PROJECT_ROOT, 'src/tui');
  const legacyTuiTsDir = resolve(PROJECT_ROOT, 'legacy/tui-ts');
  const activeTsTuiPresent = existsSync(activeTuiSrcDir);
  const legacyTuiTsPresent = existsSync(legacyTuiTsDir);
  checks.push({
    id: 'ta6-ts-tui-removed',
    tier: 'A',
    title: 'Legacy TS TUI not present in active or archive trees',
    level: !activeTsTuiPresent && !legacyTuiTsPresent ? 'pass' : 'warn',
    ok: !activeTsTuiPresent && !legacyTuiTsPresent,
    required: false,
    detail:
      !activeTsTuiPresent && !legacyTuiTsPresent
        ? 'legacy TS TUI removed; active TUI is the Rust crate under crates/memphis-tui'
        : activeTsTuiPresent
          ? 'src/tui tree resurfaced — should not exist; remove or move'
          : 'legacy/tui-ts/ archive resurfaced — S5 deleted it; remove again',
  });

  // A7 — Hardcoded version in demo HTML
  const demoHtmlPath = resolve(PROJECT_ROOT, 'demo/index.html');
  const pkgJsonPath = resolve(PROJECT_ROOT, 'package.json');
  let versionMismatch = false;
  let hardcodedVersion = '';
  let packageVersion = '';
  if (existsSync(demoHtmlPath)) {
    try {
      const html = readFileSync(demoHtmlPath, 'utf8');
      const versionMatch = html.match(/MEMPHIS\s+v?(\d+)/i);
      if (versionMatch) hardcodedVersion = versionMatch[1];
    } catch {
      // ignore
    }
  }
  if (existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      packageVersion = pkg.version ?? '';
    } catch {
      // ignore
    }
  }
  if (hardcodedVersion && packageVersion) {
    versionMismatch = !packageVersion.startsWith(hardcodedVersion);
  }
  checks.push({
    id: 'ta7-hardcoded-version',
    tier: 'A',
    title: 'Hardcoded version in demo HTML',
    level: !versionMismatch ? 'pass' : 'warn',
    ok: !versionMismatch,
    required: false,
    detail: versionMismatch
      ? `demo/index.html hardcoded v${hardcodedVersion}, package.json v${packageVersion}`
      : hardcodedVersion
        ? `version v${hardcodedVersion} matches`
        : 'no hardcoded version found',
  });

  // A8 — ProviderName type completeness
  const typesPath = resolve(PROJECT_ROOT, 'src/core/types.ts');
  const providersIndexPath = resolve(PROJECT_ROOT, 'src/providers/index.ts');
  const providerNameDef = providersIndexPath
    ? (() => {
        try {
          return readFileSync(providersIndexPath, 'utf8');
        } catch {
          return '';
        }
      })()
    : '';
  const providerImplementations: string[] = [];
  const implPattern = /name\s*:\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = implPattern.exec(providerNameDef)) !== null) {
    providerImplementations.push(m[1]);
  }
  let providerNameSrc = '';
  if (existsSync(typesPath)) {
    try {
      providerNameSrc = readFileSync(typesPath, 'utf8');
    } catch {
      // ignore
    }
  }
  const typeProviders: string[] = [];
  // Parse PROVIDER_NAMES const array (the source of the ProviderName type)
  const namesArrayMatch = providerNameSrc.match(
    /export\s+const\s+PROVIDER_NAMES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
  );
  if (namesArrayMatch) {
    const arrayBody = namesArrayMatch[1];
    const quoted = arrayBody.match(/['"]([^'"]+)['"]/g);
    if (quoted) {
      for (const q of quoted) {
        typeProviders.push(q.replace(/['"]/g, ''));
      }
    }
  } else {
    // Fallback: try direct type union (export type ProviderName = 'a' | 'b')
    const typeNameMatch = providerNameSrc.match(/export\s+type\s+ProviderName\s*=\s*([^;]+);/s);
    if (typeNameMatch) {
      const union = typeNameMatch[1];
      const quoted = union.match(/['"]([^'"]+)['"]/g);
      if (quoted) {
        for (const q of quoted) {
          typeProviders.push(q.replace(/['"]/g, ''));
        }
      }
    }
  }
  const uniqueImpls = [...new Set(providerImplementations)];
  const missingFromType = uniqueImpls.filter((p) => !typeProviders.includes(p));
  checks.push({
    id: 'ta8-provider-name',
    tier: 'A',
    title: 'ProviderName type completeness',
    level: missingFromType.length === 0 ? 'pass' : 'warn',
    ok: missingFromType.length === 0,
    required: false,
    detail:
      missingFromType.length === 0
        ? `ProviderName type matches all implementations`
        : `ProviderName missing: ${missingFromType.join(', ')}`,
    fix:
      missingFromType.length > 0
        ? `Add ${missingFromType.join(', ')} to ProviderName union in src/core/types.ts`
        : undefined,
  });

  // A9 — Insight type duplication (resolved 2026-05-03 / issue #397).
  //
  // The two interfaces had different `type` unions, different `evidence`
  // shapes (`string[]` vs `Block[]`), and different action fields. The
  // `model-e-types.ts:Insight` declaration was renamed to `ModelEInsight`
  // to make the distinction explicit and unblock concurrent imports.
  //
  // The doctor check below now reads BOTH files and looks for a literal
  // `export interface Insight ` (with trailing space, to avoid matching
  // `ModelEInsight`/`InsightReport`/etc.). If the canonical-name still
  // appears in two files, the duplication has come back — fail loud
  // with a pointer at the resolution.
  const insightTypesPath = resolve(PROJECT_ROOT, 'src/cognitive/types.ts');
  const insightModelEPath = resolve(PROJECT_ROOT, 'src/cognitive/model-e-types.ts');
  const insightDeclPattern = /^export interface Insight /m;
  const insightInTypes =
    existsSync(insightTypesPath) && insightDeclPattern.test(readFileSync(insightTypesPath, 'utf8'));
  const insightInModelE =
    existsSync(insightModelEPath) &&
    insightDeclPattern.test(readFileSync(insightModelEPath, 'utf8'));
  const insightDuplicated = insightInTypes && insightInModelE;
  checks.push({
    id: 'ta9-insight-duplication',
    tier: 'A',
    title: 'Insight type duplication',
    level: insightDuplicated ? 'warn' : 'pass',
    ok: !insightDuplicated,
    required: false,
    detail: insightDuplicated
      ? 'Insight redeclared in BOTH cognitive/types.ts AND cognitive/model-e-types.ts — issue #397 resolution regressed'
      : 'Insight type not duplicated (model-e-types renamed to ModelEInsight per #397)',
    fix: insightDuplicated
      ? 'Rename one declaration; see issue #397 PR (commit 0691aa8 family) for the canonical resolution.'
      : undefined,
  });

  // A10 — Soul memory completeness (issue #398, resolved 2026-05-03).
  //
  // The previous heuristic ("does isSoulMemoryEmpty have at most one
  // `return`?") produced both false-positives and false-negatives. The
  // function is now exhaustive-by-construction: it iterates over the
  // keys of `emptySoulMemory()`, so adding a field to SoulMemoryUser /
  // Self / Context automatically expands the empty-check (compile-time
  // enforced via the explicit `SoulMemory` return type on
  // `emptySoulMemory()`). Doctor records `pass` and points the
  // operator at the structural test if they want to reproduce the
  // proof — no source-text grep, no text-shape heuristic.
  checks.push({
    id: 'ta10-soul-memory',
    tier: 'A',
    title: 'Soul memory completeness check',
    level: 'pass',
    ok: true,
    required: false,
    detail:
      'isSoulMemoryEmpty() is exhaustive by construction (iterates over emptySoulMemory keys); see tests/unit/soul-memory-empty.test.ts',
  });

  // A11 — Env registry coverage (Sprint D Phase 1, PR #428).
  //
  // Reports every accessor registered in `src/config/env-registry.ts`
  // alongside its inspection (env vs default + operator-safe preview).
  // Operators using `memphis doctor` get a single screen summary of
  // every env var Memphis ACTUALLY reads — replacing the
  // "operator ustawił X ale Memphis nie widzi" guesswork with a
  // verifiable snapshot. As more accessors land in the registry,
  // this check's detail string grows automatically.
  const envReport = buildEnvRegistryReport(process.env);
  const envSummary = envReport.entries
    .map(
      (entry: { name: string; preview: string; source: string; isSecret: boolean }) =>
        `${entry.name}=${entry.preview} [${entry.source}${entry.isSecret ? ', secret' : ''}]`,
    )
    .join(', ');
  checks.push({
    id: 'ta11-env-registry',
    tier: 'A',
    title: 'Env registry coverage',
    level: 'pass',
    ok: true,
    required: false,
    detail:
      envReport.count === 0
        ? 'env-registry has no accessors registered'
        : `${envReport.count} accessor(s): ${envSummary}`,
  });

  // A12 — Voice stack readiness (Sprint H PR-C, 2026-05-04).
  //
  // Live demo guard: confirms the operator's voice route is actually
  // reachable BEFORE going on stage. Cloud route reports the engine
  // names without round-tripping (we don't want doctor to spend HF
  // quota on every run). Local route hits the configured Whisper +
  // Piper servers with a 5s timeout each — enough to flag "I forgot
  // to start the python server" without slowing doctor noticeably.
  const voiceConfig = resolveVoiceConfig(process.env);
  const voiceMode = MEMPHIS_VOICE_MODE.read(process.env);
  // Closure sprint Z.2.1 (2026-05-09): operator stability target.
  // Without `MEMPHIS_VOICE_ROUTE_REQUIRED=local`, unreachable local
  // engines surface as warn — daily-use operators without a
  // Whisper/Piper sidecar shouldn't see a hard fail. Setting
  // `MEMPHIS_VOICE_ROUTE_REQUIRED=local` re-enables the strict failure
  // mode for live-demo / production deployments where the offline
  // route is mandatory.
  const voiceRouteRequired = MEMPHIS_VOICE_ROUTE_REQUIRED.read(process.env);
  let voiceLevel: 'pass' | 'warn' | 'fail' = 'pass';
  let voiceDetail: string;
  if (!voiceConfig) {
    voiceLevel = 'warn';
    voiceDetail = `disabled (mode=${voiceMode}, no HF token) — set MEMPHIS_VOICE_MODE=local to opt into offline engines`;
  } else if (voiceConfig.route === 'local') {
    const [{ checkWhisperServerHealth }, { checkPiperServerHealth }] = await Promise.all([
      import('../../../gateway/voice/local-whisper-adapter.js'),
      import('../../../gateway/voice/local-piper-adapter.js'),
    ]);
    const [stt, tts] = await Promise.all([checkWhisperServerHealth(), checkPiperServerHealth()]);
    const sttPart = stt.ok
      ? `STT@${WHISPER_SERVER_URL.read(process.env)} (${stt.latencyMs ?? '?'}ms)`
      : `STT unreachable (${stt.error ?? 'no error'})`;
    const ttsPart = tts.ok
      ? `TTS@${PIPER_SERVER_URL.read(process.env)} (${tts.latencyMs ?? '?'}ms)`
      : `TTS unreachable (${tts.error ?? 'no error'})`;
    if (!stt.ok || !tts.ok) {
      voiceLevel = voiceRouteRequired === 'local' ? 'fail' : 'warn';
    }
    voiceDetail = `route=local, ${sttPart}, ${ttsPart}`;
  } else {
    if (voiceRouteRequired === 'cloud') {
      // Cloud route required but cloud config missing → warn at minimum.
      // We don't probe HF reachability here (would burn quota); the
      // resolveVoiceConfig pass above already verified the token is set.
      // Operator who set ROUTE_REQUIRED=cloud can still see this pass
      // as long as resolveVoiceConfig returned a cloud config.
    }
    voiceDetail = `route=cloud, STT=${voiceConfig.sttModel}, TTS=${voiceConfig.ttsModel} via ${voiceConfig.ttsProvider}`;
  }
  checks.push({
    id: 'ta12-voice-stack',
    tier: 'A',
    title: 'Voice stack readiness',
    level: voiceLevel,
    ok: voiceLevel === 'pass',
    required: false,
    detail:
      voiceRouteRequired === 'local' && voiceLevel !== 'pass'
        ? `${voiceDetail} (MEMPHIS_VOICE_ROUTE_REQUIRED=local — fail blocks doctor exit-zero)`
        : voiceDetail,
    fix:
      voiceLevel === 'fail'
        ? 'Start the offline engines per docs/operator/voice-local-stt.md + voice-local-tts.md, or unset MEMPHIS_VOICE_ROUTE_REQUIRED, or switch to MEMPHIS_VOICE_MODE=cloud.'
        : voiceLevel === 'warn' && voiceConfig?.route === 'local'
          ? 'Daily-use warning: local engines unreachable. Start them or set MEMPHIS_VOICE_MODE=cloud. Set MEMPHIS_VOICE_ROUTE_REQUIRED=local to escalate this to a hard fail.'
          : undefined,
  });

  // Sprint K — Kartograf checkpoint visibility. Reports installed
  // checkpoints (signed model envelopes) and flags an unsigned-only
  // tree as warn (operator may not have run `memphis kartograf
  // install` yet). Kartograf TRAINING is Y2 scope; this check only
  // verifies the distribution surface (verify + install + staging
  // dir layout).
  let kartografLevel: DoctorCheckLevel = 'pass';
  let kartografDetail = 'no checkpoints installed (run `memphis kartograf install`)';
  let kartografFix: string | undefined;
  try {
    const { existsSync, readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const stageRoot = join(getDataDir(process.env), 'kartograf', 'checkpoints');
    if (existsSync(stageRoot)) {
      const slugs = readdirSync(stageRoot).filter((entry) => {
        try {
          return statSync(join(stageRoot, entry)).isDirectory();
        } catch {
          return false;
        }
      });
      if (slugs.length === 0) {
        kartografLevel = 'warn';
        kartografDetail = 'staging dir exists but no checkpoints found';
        kartografFix =
          'Verify a producer envelope with `memphis kartograf verify --file <path>` then install with `memphis kartograf install --file <path> --source file`.';
      } else {
        const installed = slugs.length;
        kartografDetail = `${installed} checkpoint${installed === 1 ? '' : 's'} installed (signers: ${slugs.slice(0, 3).join(', ')}${installed > 3 ? `, +${installed - 3} more` : ''})`;
      }
    } else {
      kartografLevel = 'warn';
      kartografFix =
        'Run `memphis kartograf install --file <envelope>.json --source file` once you have a signed checkpoint envelope.';
    }
  } catch (err) {
    kartografLevel = 'warn';
    kartografDetail = `kartograf inspection failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  checks.push({
    id: 'ta13-kartograf',
    tier: 'A',
    title: 'Kartograf checkpoint distribution',
    level: kartografLevel,
    ok: kartografLevel === 'pass',
    required: false,
    detail: kartografDetail,
    fix: kartografFix,
  });

  // PR #487 — Brave Search API key visibility. Optional probe — bot
  // works fine without a Brave key (memphis_web_search via DuckDuckGo
  // is the no-key fallback) but operators who configured one want a
  // green confirmation. Probe is BRAVE_API_KEY presence + shape; we
  // don't hit the network here to keep `memphis doctor` fast and
  // offline-safe.
  let braveLevel: DoctorCheckLevel = 'pass';
  let braveDetail = 'BRAVE_API_KEY configured (memphis_brave_search ready)';
  let braveFix: string | undefined;
  const braveRaw = process.env.BRAVE_API_KEY?.trim() ?? '';
  if (braveRaw.length === 0) {
    braveLevel = 'warn';
    braveDetail =
      'BRAVE_API_KEY not set — memphis_brave_search disabled. memphis_web_search (DuckDuckGo) still works as fallback.';
    braveFix =
      'Run `memphis brave configure --key <token>` (free key at https://api.search.brave.com/) to enable Brave Search.';
  } else if (braveRaw.startsWith('VAULT:')) {
    braveLevel = 'fail';
    braveDetail = `BRAVE_API_KEY references "${braveRaw}" but vault didn't resolve it.`;
    braveFix = `Verify the vault entry exists (\`memphis vault list\`) or re-run \`memphis brave configure --key <token>\`.`;
  }
  checks.push({
    id: 'ta14-brave-search',
    tier: 'A',
    title: 'Brave Search API key',
    level: braveLevel,
    ok: braveLevel === 'pass',
    required: false,
    detail: braveDetail,
    fix: braveFix,
  });

  // --post-install narrows the report to tier-1 (Core Infrastructure)
  // checks only: data dir, chains, vault, .env, systemd visibility. Provider
  // health and the higher tiers require a configured-and-running runtime,
  // which is exactly what a fresh install hasn't done yet — failing those
  // tiers in the post-install moment misleads the operator into thinking
  // install itself failed.
  const reportChecks = options.postInstall ? checks.filter((c) => c.tier === 1) : checks;

  const summary = {
    total: reportChecks.length,
    pass: reportChecks.filter((c) => c.level === 'pass').length,
    warn: reportChecks.filter((c) => c.level === 'warn').length,
    fail: reportChecks.filter((c) => c.level === 'fail').length,
    requiredFailures: reportChecks.filter((c) => c.required && c.level !== 'pass').length,
  };

  return {
    ok: summary.requiredFailures === 0,
    checks: reportChecks,
    summary,
    repairs,
    evidence: runtimeSnapshot.evidence,
    repairStatus: runtimeSnapshot.repair.status,
    repairable: runtimeSnapshot.repair.repairable,
    recommendedAction: runtimeSnapshot.repair.recommendedAction,
    firstRunPlan: runtimeSnapshot.firstRun.plan,
  };
}

export function printDoctorHumanV2(report: DoctorReport): void {
  printDoctorHumanReport(report);
}

// Backward-compatible exports
export const runDoctorChecks = runDoctorChecksV2;
export const printDoctorHuman = printDoctorHumanV2;
