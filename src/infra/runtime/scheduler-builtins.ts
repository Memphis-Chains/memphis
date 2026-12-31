import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import {
  HOMEIOSTAT_DEGRADABLE_TASK_IDS,
  HOMEIOSTAT_SLO_ACTIVITY,
  decideInformationalHomeostat,
  describeHomeostatRequest,
  homeostatActivityStatus,
  skillEvidence,
  readHomeostatPolicy,
  runInformationalHomeostat,
  type HomeostatActionResult,
} from './informational-homeostat.js';
import { startScheduledBackupLoop } from './scheduled-backup.js';
import { loadTasks, saveTasks, withTaskStoreLock } from './scheduler.js';
import { getConfigPath, getDataDir } from '../../config/paths.js';
import { sendTelegramMessage } from '../../gateway/channels/telegram-send.js';
import { runMemphisSloStatus } from '../../mcp/tools/slo-status.js';
import { assessGatedSlos } from '../../observability/slo-assessment.js';
import type { RecentActivity } from '../../observability/slo-evaluator.js';
import { runDoctorChecksV2 } from '../cli/utils/doctor-v2.js';
import { loadConfig } from '../config/env.js';
import { buildHealthPayload } from '../http/health.js';

export type BuiltinSchedulerJob =
  | 'runtime-watch'
  | 'scheduled-backup'
  | 'doctor-diagnose'
  | 'operator-briefing'
  | 'attachment-retention';

export type BuiltinJobResult = {
  success: boolean;
  skipped?: boolean;
  output: string;
  error?: string;
};

function telegramRecipient(rawEnv: NodeJS.ProcessEnv): string | undefined {
  return (
    rawEnv.MEMPHIS_TELEGRAM_ALLOWED_USER_IDS?.split(',')
      .map((value) => value.trim())
      .find(Boolean) ?? rawEnv.MEMPHIS_TELEGRAM_CHAT_ID?.trim()
  );
}

async function notify(message: string, rawEnv: NodeJS.ProcessEnv): Promise<BuiltinJobResult> {
  const chatId = telegramRecipient(rawEnv);
  if (!chatId) {
    return {
      success: true,
      skipped: true,
      output: 'Telegram delivery skipped: no configured allowlist recipient',
    };
  }
  const result = await sendTelegramMessage({ message, chatId, rawEnv });
  return result.ok
    ? { success: true, output: `Telegram message sent to ${chatId}` }
    : { success: false, output: result.error ?? 'Telegram delivery failed', error: result.error };
}

/**
 * What counts as a runtime failure worth alerting about.
 *
 * WHY NOT THE WINDOW SLO
 * ----------------------
 * The watch used to alert on the 7-day SLO, so one failed turn in a week
 * kept it failing every six hours until the window rolled over — a week of
 * "something failed" for a system that had been healthy the moment the
 * failure passed. Measured on this host: the only provider error in the
 * window was from 2026-10-25 16:48, when the workspace ran out of credits
 * and recovered; the watch kept reporting `slo=provider_error_rate` for
 * six days after that.
 *
 * So the alert now answers "is it broken RIGHT NOW": the health check, and
 * the last turn/provider outcome, and a fresh tool error above the short
 * window threshold. The weekly SLO
 * still travels in the message as context — a weekly trend the operator
 * can read — but it no longer decides whether to wake them up.
 */
export function runtimeWatchFailures(input: {
  healthStatus: string;
  /**
   * WHY the health check is not healthy.
   *
   * Measured 2026-10-29: the watch alerted `health=unhealthy` twice in
   * one evening and the message named nothing but the status — the
   * operator could not tell whether the database, the repair state or
   * the recall path was broken, and the chain kept no record of it. A
   * gate that says "something is wrong" without saying what is not a
   * diagnosis.
   */
  healthDetail?: string;
  recent: RecentActivity;
  failingSlos: string[];
}): string[] {
  const failures: string[] = [];
  if (input.healthStatus !== 'healthy') {
    const detail = input.healthDetail?.trim();
    failures.push(
      detail ? `health=${input.healthStatus} (${detail})` : `health=${input.healthStatus}`,
    );
  }
  if (input.recent.turn?.status === 'error') {
    failures.push('last turn failed');
  }
  if (input.recent.provider?.status === 'error') {
    failures.push('last provider call failed');
  }
  if (input.failingSlos.includes('tool_error_rate') && input.recent.tool?.status === 'error') {
    failures.push('last tool call failed above the error budget');
  }
  return failures;
}

/**
 * One line naming the unhealthy part of a health payload.
 *
 * Order matters: the repair state explains most failures, and the
 * individual checks explain the rest.
 */
export function describeHealthFailure(payload: {
  runtime?: { repair?: { status?: string; reasons?: string[] } };
  checks?: Record<string, { status?: string; message?: string }>;
}): string | undefined {
  const repair = payload.runtime?.repair;
  if (repair?.status && repair.status !== 'healthy') {
    const reason = (repair.reasons ?? []).find((entry) => entry.trim().length > 0);
    return reason ? `repair=${repair.status}: ${reason}` : `repair=${repair.status}`;
  }
  for (const [name, check] of Object.entries(payload.checks ?? {})) {
    if (check?.status && check.status !== 'ok' && check.status !== 'pass') {
      return check.message
        ? `check=${name}=${check.status}: ${check.message}`
        : `check=${name}=${check.status}`;
    }
  }
  return undefined;
}

/**
 * Switch the optional background tasks off, and report which ones.
 *
 * The runtime sheds work it can live without: the doctor diagnose, the
 * attachment retention and the operator briefing. It NEVER touches the
 * watch that is making the decision, and never the scheduled backup — a
 * homeostat that switches off the eye that watches it, or the copy that
 * protects the operator's data, has removed its own safety.
 */
export function shedOptionalBackgroundWork(taskIds: readonly string[]): {
  shed: string[];
  detail: string;
} {
  if (taskIds.length === 0) return { shed: [], detail: 'nothing to shed' };
  const shed = withTaskStoreLock(() => {
    const tasks = loadTasks();
    const changed: string[] = [];
    for (const task of tasks) {
      if (!taskIds.includes(task.id)) continue;
      if (!task.enabled) continue;
      task.enabled = false;
      changed.push(task.id);
    }
    if (changed.length > 0) saveTasks(tasks);
    return changed;
  });
  return {
    shed,
    detail:
      shed.length > 0
        ? `shed the optional background work: ${shed.join(', ')}`
        : 'the optional background work was already shed',
  };
}

/**
 * Switch the optional background tasks back on — but only the ones the
 * homeostat itself switched off.
 *
 * The list comes from the watch's own state, not from "every task that
 * happens to be disabled": a task the operator disabled on purpose must
 * stay disabled after a recovery.
 */
export function restoreOptionalBackgroundWork(taskIds: readonly string[]): {
  restored: string[];
  detail: string;
} {
  if (taskIds.length === 0) return { restored: [], detail: 'nothing to restore' };
  const restored = withTaskStoreLock(() => {
    const tasks = loadTasks();
    const changed: string[] = [];
    for (const task of tasks) {
      if (!taskIds.includes(task.id)) continue;
      if (task.enabled) continue;
      task.enabled = true;
      changed.push(task.id);
    }
    if (changed.length > 0) saveTasks(tasks);
    return changed;
  });
  return {
    restored,
    detail:
      restored.length > 0
        ? `restored the optional background work: ${restored.join(', ')}`
        : 'the optional background work was already running',
  };
}

async function runtimeWatch(rawEnv: NodeJS.ProcessEnv): Promise<BuiltinJobResult> {
  const health = await buildHealthPayload(loadConfig(rawEnv), rawEnv);
  const slo = runMemphisSloStatus({ windowDays: 7 }, rawEnv);
  // The evaluator may cap even a week-long request to 24h of samples.
  // The short report alone supplies evidence for the controller.
  const recent = runMemphisSloStatus({ windowHours: 24 }, rawEnv);
  const nowMs = Date.now();
  const policy = readHomeostatPolicy(rawEnv);
  const fresh = (age?: number) =>
    typeof age === 'number' && age >= 0 && age <= policy.maxEvidenceAgeMs;

  // Filter each metric before ranking it. A stale provider incident must
  // not mask a fresh tool failure or lend freshness to missing evidence.
  const gated = assessGatedSlos(recent);
  const current = recent.slos.filter(({ name, ageMs }) => {
    const activity = recent.recent[HOMEIOSTAT_SLO_ACTIVITY[name]];
    return (
      gated.failingSlos.includes(name) &&
      !gated.unavailableSlos.includes(name) &&
      fresh(ageMs) &&
      activity?.status === 'error' &&
      fresh(nowMs - Date.parse(activity.ts))
    );
  });
  const failingSlos = current.map(({ name }) => name);
  const failures = runtimeWatchFailures({
    healthStatus: health.status,
    healthDetail: describeHealthFailure(health),
    recent: recent.recent,
    failingSlos,
  });
  const statePath = join(getConfigPath('scheduler'), 'runtime-watch-state.json');
  let prior: {
    skillEvidence?: Record<string, number[]>;
    failureKey?: string;
    lastAlertAt?: string;
    homeostat?: {
      action?: string;
      slo?: string;
      at?: string;
      shedTaskIds?: string[];
      firstHealthyToolAt?: string;
    };
  } = {};
  try {
    prior = JSON.parse(readFileSync(statePath, 'utf8')) as typeof prior;
  } catch {
    // First run has no transition state.
  }
  prior.skillEvidence = skillEvidence(
    prior.skillEvidence,
    current.map(({ name }) => ({
      name,
      at: Date.parse(recent.recent[HOMEIOSTAT_SLO_ACTIVITY[name]]?.ts ?? ''),
    })),
    nowMs,
  );
  const saved = prior.homeostat;
  const previousIds = Array.isArray(saved?.shedTaskIds) ? saved.shedTaskIds : [];
  let shedTaskIds = HOMEIOSTAT_DEGRADABLE_TASK_IDS.filter((id) => previousIds.includes(id));
  if (failures.length === 0) {
    if (saved && shedTaskIds.length > 0) {
      // A repeated poll of one span is one observation. Require two fresh
      // tool successes after the action, even when the 24h window is empty.
      const tool = recent.recent.tool;
      const sampleMs = Date.parse(tool?.ts ?? '');
      const firstMs = Date.parse(saved.firstHealthyToolAt ?? '');
      const afterMs = Date.parse(saved.at ?? '');
      const healthy = tool?.status === 'ok' && sampleMs > afterMs && fresh(nowMs - sampleMs);
      const firstIsFresh = firstMs > afterMs && fresh(nowMs - firstMs);
      if (!healthy || !firstIsFresh || sampleMs <= firstMs) {
        // Re-reading an older snapshot cannot move the watermark back.
        if (!healthy) saved.firstHealthyToolAt = undefined;
        else if (!firstIsFresh) saved.firstHealthyToolAt = tool.ts;
        writeFileSync(statePath, JSON.stringify(prior, null, 2) + '\n', { mode: 0o600 });
        return {
          success: true,
          skipped: true,
          output: 'Awaiting two fresh tool successes before restoring optional work',
        };
      }
    }
    // The runtime recovered, so the work it shed has to come back. Only
    // the tasks the homeostat shed: a task the operator disabled on
    // purpose is not ours to switch on.
    const restored = restoreOptionalBackgroundWork(shedTaskIds);
    if (prior.failureKey) {
      await notify(
        `Memphis runtime watch recovered from: ${prior.failureKey}${
          restored.restored.length > 0 ? `; ${restored.detail}` : ''
        }`,
        rawEnv,
      );
    }
    mkdirSync(join(getConfigPath('scheduler')), { recursive: true });
    // Recovery ends the alert, not the action cooldown.
    const recovered = saved
      ? { homeostat: { action: saved.action, slo: saved.slo, at: saved.at } }
      : {};
    writeFileSync(
      statePath,
      JSON.stringify({ ...recovered, skillEvidence: prior.skillEvidence }, null, 2) + '\n',
      { mode: 0o600 },
    );
    if (gated.status !== 'pass') {
      return {
        success: true,
        output: `No active alert. Window SLO status: ${gated.status}`,
      };
    }
    return { success: true, output: 'Runtime health and SLO checks pass' };
  }

  // ── The informational homeostat ────────────────────────────────────────
  //
  // The failing gated SLO is an INPUT. What the runtime does about it is
  // a decision, and the decision is written down with its reason. The
  // runtime acts only on a failure that is happening right now: a window
  // average can sit above its threshold for days after the fault stopped.
  if (saved) saved.firstHealthyToolAt = undefined;
  const decision = decideInformationalHomeostat({
    evidence: {
      failingSlos,
      unavailableSlos: gated.unavailableSlos,
      evidenceAgeMs: current.length ? Math.max(...current.map((entry) => entry.ageMs!)) : null,
      activityStatusBySlo: homeostatActivityStatus(failingSlos, recent.recent),
    },
    policy,
    lastAction: prior.homeostat?.at
      ? {
          action: (prior.homeostat.action ?? 'none') as 'none' | 'degrade-mode' | 'escalate',
          slo: prior.homeostat.slo,
          atMs: Date.parse(prior.homeostat.at),
        }
      : undefined,
    nowMs,
  });

  const outcome = await runInformationalHomeostat(decision, {
    degradeMode: (): HomeostatActionResult => {
      const result = shedOptionalBackgroundWork(HOMEIOSTAT_DEGRADABLE_TASK_IDS);
      shedTaskIds = [...new Set([...shedTaskIds, ...result.shed])];
      return { ok: true, detail: result.detail };
    },
    // The escalation travels in the watch's own message: one message per
    // failure, with the request named, instead of a second notification
    // that says the same thing in fewer words.
    escalate: (): HomeostatActionResult => ({
      ok: true,
      detail: describeHomeostatRequest(decision.request),
    }),
  });

  const sloContext =
    slo.failingSlos.length > 0
      ? ` (SLO since ${slo.sampleWindowStart}: ${slo.failingSlos.join(', ')})`
      : '';
  const homeostatContext =
    outcome.action === 'none'
      ? ''
      : ` [homeostat: ${outcome.action}${decision.slo ? ` ${decision.slo}` : ''} — ${outcome.detail ?? decision.reason}]`;
  const message = `Memphis runtime watch: ${failures.join(', ')}${sloContext}${homeostatContext}`;
  const failureKey = [...failures].sort().join('|');
  const lastAlertMs = prior.lastAlertAt ? Date.parse(prior.lastAlertAt) : 0;
  const alertDue =
    prior.failureKey !== failureKey ||
    !Number.isFinite(lastAlertMs) ||
    Date.now() - lastAlertMs >= 6 * 60 * 60 * 1000;
  const delivery = alertDue
    ? await notify(message, rawEnv)
    : { success: true, skipped: true, output: 'duplicate alert suppressed' };
  mkdirSync(join(getConfigPath('scheduler')), { recursive: true });
  writeFileSync(
    statePath,
    `${JSON.stringify(
      {
        failureKey,
        skillEvidence: prior.skillEvidence,
        lastAlertAt: alertDue ? new Date().toISOString() : prior.lastAlertAt,
        homeostat:
          outcome.action === 'none'
            ? prior.homeostat
            : {
                action: outcome.action,
                slo: decision.slo,
                at: new Date().toISOString(),
                shedTaskIds,
              },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  return {
    success: false,
    output: `${message}; ${delivery.output}`,
    error: message,
  };
}

async function scheduledBackup(rawEnv: NodeJS.ProcessEnv): Promise<BuiltinJobResult> {
  const backupEnv = { ...rawEnv };
  delete backupEnv.MEMPHIS_BACKUP_INTERVAL_MS;
  const handle = startScheduledBackupLoop({ rawEnv: backupEnv, schedule: 'cron' });
  // Always run drill after cron-based backup (forceDrill bypasses every-N gating).
  // Per postmortem 2026-09-22 A2 — drill should fire every backup so we know
  // restore path works daily, not weekly by luck.
  const state = await handle.tickNow({ forceDrill: true });
  handle.stop();
  const failure =
    state.lastError ??
    (state.lastDrillOk === false ? (state.lastDrillError ?? 'Backup drill failed') : undefined);
  if (failure) {
    return { success: false, output: failure, error: failure };
  }
  return {
    success: true,
    output: `Backup created: ${state.lastSuccessFile ?? 'unknown'}; drill=${
      state.lastDrillOk === undefined ? 'not-attempted' : state.lastDrillOk ? 'pass' : 'fail'
    }${state.lastDrillError ? ` (${state.lastDrillError})` : ''}`,
  };
}

async function doctorDiagnose(): Promise<BuiltinJobResult> {
  const report = await runDoctorChecksV2();
  const output = `Doctor: pass=${report.summary.pass} warn=${report.summary.warn} fail=${report.summary.fail}; ${report.recommendedAction}`;
  return {
    success: report.ok,
    output,
    error: report.ok ? undefined : output,
  };
}

async function operatorBriefing(rawEnv: NodeJS.ProcessEnv): Promise<BuiltinJobResult> {
  const health = await buildHealthPayload(loadConfig(rawEnv), rawEnv);
  const slo = runMemphisSloStatus({ windowDays: 7 }, rawEnv);
  const scheduler = health.scheduler;
  const report = [
    `Memphis — raport poranny ${new Date().toLocaleString('pl-PL', {
      timeZone: 'Europe/Warsaw',
    })}`,
    '',
    `System: ${health.status}`,
    `Recall: ${health.runtime.memory.recallMode}`,
    `Pamięć exact: ${health.runtime.exactSearch.entries} wpisów`,
    `Scheduler: ${scheduler?.tasks.enabled ?? 0} aktywnych, ${scheduler?.tasks.overdue ?? 0} opóźnionych`,
    `SLO 7d: ${slo.status === 'pass' ? 'OK' : slo.status === 'fail' ? `FAIL (${slo.failingSlos.join(', ')})` : `UNAVAILABLE (${slo.unavailableSlos.join(', ')})`}`,
    `Backup: ${health.backups?.lastSuccessFile ?? 'brak'}`,
  ].join('\n');
  const delivery = await notify(report, rawEnv);
  return delivery.skipped
    ? { success: true, skipped: true, output: `${delivery.output}\n${report}` }
    : { ...delivery, output: `${delivery.output}\n${report}` };
}

export function pruneTelegramAttachments(
  options: {
    rawEnv?: NodeJS.ProcessEnv;
    apply?: boolean;
    nowMs?: number;
  } = {},
): {
  quarantined: string[];
  purged: string[];
  wouldQuarantine: string[];
  wouldPurge: string[];
} {
  const rawEnv = options.rawEnv ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const dataDir = getDataDir(rawEnv);
  const sourceDir = join(dataDir, 'state', 'telegram-attachments');
  const quarantineDir = join(dataDir, 'state', 'quarantine', 'telegram-attachments');
  const result = {
    quarantined: [] as string[],
    purged: [] as string[],
    wouldQuarantine: [] as string[],
    wouldPurge: [] as string[],
  };
  const olderThan = (path: string, days: number): boolean =>
    nowMs - statSync(path).mtimeMs > days * 24 * 60 * 60 * 1000;

  if (existsSync(sourceDir)) {
    for (const name of readdirSync(sourceDir)) {
      const path = join(sourceDir, name);
      if (!statSync(path).isFile() || !olderThan(path, 7)) continue;
      result.wouldQuarantine.push(path);
      if (options.apply) {
        mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
        const destination = join(quarantineDir, `${Date.now()}-${basename(path)}`);
        renameSync(path, destination);
        result.quarantined.push(destination);
      }
    }
  }
  if (existsSync(quarantineDir)) {
    for (const name of readdirSync(quarantineDir)) {
      const path = join(quarantineDir, name);
      if (!statSync(path).isFile() || !olderThan(path, 30)) continue;
      result.wouldPurge.push(path);
      if (options.apply) {
        rmSync(path);
        result.purged.push(path);
      }
    }
  }
  return result;
}

async function attachmentRetention(rawEnv: NodeJS.ProcessEnv): Promise<BuiltinJobResult> {
  const result = pruneTelegramAttachments({ rawEnv, apply: true });
  return {
    success: true,
    output: `Attachments: quarantined=${result.quarantined.length}, purged=${result.purged.length}`,
  };
}

export async function executeBuiltinSchedulerJob(
  job: BuiltinSchedulerJob,
  rawEnv: NodeJS.ProcessEnv = process.env,
): Promise<BuiltinJobResult> {
  switch (job) {
    case 'runtime-watch':
      return runtimeWatch(rawEnv);
    case 'scheduled-backup':
      return scheduledBackup(rawEnv);
    case 'doctor-diagnose':
      return doctorDiagnose();
    case 'operator-briefing':
      return operatorBriefing(rawEnv);
    case 'attachment-retention':
      return attachmentRetention(rawEnv);
  }
}
