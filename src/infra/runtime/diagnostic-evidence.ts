import { hasOperatorRecovery } from './operator-recovery-status.js';
import type { RuntimeHealthSnapshot } from './runtime-health.js';
import { getScheduledBackupState, backupObservation } from './scheduled-backup.js';

type State = 'not-configured' | 'optional' | 'degraded' | 'failed' | 'healthy' | 'unknown';
type Observation = { state: State; source: string; checkedAt: string; ageMs: number | null };
export type DiagnosticEvidence = Record<
  'backup' | 'operatorRecovery' | 'embeddings' | 'exactSearch' | 'chains' | 'ollama',
  Observation
>;

/** One interpretation for doctor and health. Observations never trigger generation,
 * an index rebuild, an archive walk or a credential decryption. */
export function diagnosticEvidence(
  view: Pick<RuntimeHealthSnapshot, 'embeddings' | 'chainMemory' | 'exactSearch'>,
  env: NodeJS.ProcessEnv,
  ollama: { reachable: boolean; canGenerate: boolean },
): DiagnosticEvidence {
  const checkedAt = new Date().toISOString();
  const entry = (state: State, source: string, ageMs: number | null = 0): Observation => ({
    state,
    source,
    checkedAt,
    ageMs,
  });
  const { state: backup, ageMs, isStale } = getScheduledBackupState(env);
  const index = view.embeddings.persistence;
  let recovery: State;
  try {
    recovery = hasOperatorRecovery(env) ? 'healthy' : 'not-configured';
  } catch {
    recovery = 'unknown';
  }
  return {
    backup: entry(backupObservation(backup, ageMs, isStale), 'scheduled-backup', ageMs),
    operatorRecovery: entry(recovery, 'operator-config'),
    embeddings: entry(
      !index
        ? view.embeddings.status === 'disabled'
          ? 'optional'
          : 'unknown'
        : index.state === 'loaded'
          ? 'healthy'
          : index.state === 'missing'
            ? 'not-configured'
            : index.state === 'corrupt' || index.state === 'unreadable'
              ? 'failed'
              : index.state === 'empty' && view.chainMemory.status !== 'ready'
                ? 'optional'
                : 'degraded',
      'native-index-metadata',
    ),
    exactSearch: entry(
      view.exactSearch.status === 'indexed'
        ? 'healthy'
        : view.exactSearch.status === 'rebuildable'
          ? 'degraded'
          : view.exactSearch.status === 'empty'
            ? 'optional'
            : 'unknown',
      'sqlite-search',
    ),
    chains: entry(
      view.chainMemory.integrity.status === 'ready'
        ? 'healthy'
        : view.chainMemory.integrity.status === 'degraded'
          ? 'failed'
          : 'unknown',
      'chain-integrity',
    ),
    ollama: entry(
      ollama.canGenerate
        ? 'healthy'
        : ollama.reachable
          ? 'degraded'
          : env.DEFAULT_PROVIDER === 'ollama'
            ? 'failed'
            : 'optional',
      'ollama-model-metadata',
    ),
  };
}
