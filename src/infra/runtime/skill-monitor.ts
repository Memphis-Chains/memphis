import { pathToFileURL } from 'node:url';

import { backupObservation, getScheduledBackupState } from './scheduled-backup.js';
import { loadTasks, type ScheduledTask } from './scheduler.js';
import { runMemphisSloStatus } from '../../mcp/tools/slo-status.js';
import { installedMonitor, syncMonitor } from '../../modules/skills/monitor-sync.js';
import {
  assessGatedSlos,
  REPORTED_ONLY_SLOS,
  REQUIRED_SLOS,
} from '../../observability/slo-assessment.js';
import type { SloReport } from '../../observability/slo-evaluator.js';

// The scheduler persists stdout. Never forward a reason, a command, a path,
// a trace, a skill's instructions or a caught exception.
export function sloSummary(report: SloReport) {
  const { status } = assessGatedSlos(report);
  const metrics = Object.fromEntries(
    [...REQUIRED_SLOS, ...REPORTED_ONLY_SLOS].map((name) => {
      const entries = report.slos.filter((item) => item.name === name);
      if (entries.length !== 1) return [name, { status: 'unavailable' }];
      const { value, threshold, samples, status } = entries[0];
      return [name, { status, value, threshold, samples }];
    }),
  );
  return { ok: status === 'pass', status, metrics };
}

const watched = ['builtin-runtime-watch', 'builtin-scheduled-backup', 'builtin-doctor-diagnose'];
type Task = Pick<ScheduledTask, 'id' | 'enabled' | 'nextRun' | 'lastStatus'>;

export function recoverySummary(
  backup: ReturnType<typeof getScheduledBackupState>,
  tasks: Task[],
  now = Date.now(),
) {
  const { state, ageMs, isStale } = backup;
  const observation = backupObservation(state, ageMs, isStale);
  const jobs = Object.fromEntries(
    watched.map((id) => {
      const matches = tasks.filter((task) => task.id === id);
      if (matches.length !== 1) return [id, 'unavailable'];
      const task = matches[0];
      if (!task.enabled) return [id, 'disabled'];
      const next = Date.parse(task.nextRun ?? '');
      if (!Number.isFinite(next)) return [id, 'unavailable'];
      if (next < now - 120_000) return [id, 'overdue'];
      return [id, task.lastStatus ?? 'unavailable'];
    }),
  );
  return {
    ok: observation === 'healthy' && Object.values(jobs).every((status) => status === 'success'),
    backup: observation,
    ageMs,
    verified:
      state.lastDrillOk === true &&
      !!state.lastVerifiedFile &&
      state.lastVerifiedFile === state.lastSuccessFile,
    jobs,
  };
}

function run(mode: string) {
  if (mode === 'slo') {
    installedMonitor('self-steering-monitor');
    return sloSummary(runMemphisSloStatus({ windowHours: 24 }));
  }
  if (mode === 'recovery') {
    installedMonitor('self-steering-recovery');
    return recoverySummary(getScheduledBackupState(), loadTasks());
  }
  if (mode === 'sync') {
    const results = Object.fromEntries(
      (['self-steering-monitor', 'self-steering-recovery'] as const).map((id) => {
        try {
          return [id, syncMonitor(id, process.cwd())];
        } catch {
          return [id, 'blocked'];
        }
      }),
    );
    return { ok: Object.values(results).every((s) => s === 'updated' || s === 'current'), results };
  }
  throw new Error('unknown mode');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const summary = run(process.argv[2]);
    console.log(JSON.stringify(summary));
    if (!summary.ok) process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ ok: false, status: 'unavailable' }));
    process.exitCode = 2;
  }
}
