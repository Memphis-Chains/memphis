import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeBuiltinSchedulerJob } from '../../src/infra/runtime/scheduler-builtins.js';
import { loadTasks, saveTasks, type ScheduledTask } from '../../src/infra/runtime/scheduler.js';
import { REQUIRED_SLOS } from '../../src/observability/slo-assessment.js';

const { report } = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock('../../src/infra/http/health.js', () => ({
  buildHealthPayload: () => ({ status: 'healthy' }),
}));
vi.mock('../../src/infra/config/env.js', () => ({ loadConfig: () => ({}) }));
vi.mock('../../src/mcp/tools/slo-status.js', () => ({ runMemphisSloStatus: report }));
vi.mock('../../src/gateway/channels/telegram-send.js', () => ({ sendTelegramMessage: vi.fn() }));

let dataDir: string;
const now = Date.parse('2026-12-31T10:00:00Z');
const optional = 'builtin-operator-briefing';
const enabled = () =>
  loadTasks()
    .filter((t) => t.enabled)
    .map((t) => t.id);
const watch = () => executeBuiltinSchedulerJob('runtime-watch', {});

function measure(status: 'ok' | 'error' | null, ageMs = 100, failed = true, oldProvider = false) {
  const turn = { status: 'ok', ts: new Date().toISOString() };
  const tool = status && { status, ts: new Date(Date.now() - ageMs).toISOString() };
  report.mockImplementation(({ windowHours }) => {
    const failingSlos = windowHours && failed ? ['tool_error_rate'] : [];
    if (oldProvider) failingSlos.push('provider_error_rate');
    return {
      sampleWindowStart: '2026-12-30T10:00:00Z',
      failingSlos,
      recent: { turn, provider: turn, tool },
      slos: REQUIRED_SLOS.map((name) => ({
        name,
        ageMs: name === 'tool_error_rate' ? ageMs : oldProvider ? 3600001 : 0,
        status: failingSlos.includes(name) ? 'fail' : 'pass',
      })),
    };
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  dataDir = mkdtempSync(join(tmpdir(), 'memphis-watch-'));
  vi.stubEnv('MEMPHIS_DATA_DIR', dataDir);
  saveTasks(
    [optional, 'builtin-runtime-watch', 'builtin-scheduled-backup', 'builtin-doctor-diagnose'].map(
      (id) =>
        ({
          schemaVersion: 2,
          id,
          name: id,
          enabled: id !== 'builtin-doctor-diagnose',
          cron: '0 3 * * *',
          timezone: 'Europe/Warsaw',
          command: { type: 'builtin', job: id.slice(8) },
          createdAt: new Date().toISOString(),
          runCount: 0,
        }) as ScheduledTask,
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('runtime watch feedback', () => {
  it('retains only two distinct gated failure times across recovery for the skill review', async () => {
    const evidence = () =>
      JSON.parse(readFileSync(join(dataDir, 'config/scheduler/runtime-watch-state.json'), 'utf8'))
        .skillEvidence;
    measure('error', 3600001);
    await watch();
    expect(evidence()).toEqual({});
    measure('error', 100, true, true);
    await watch();
    await watch();
    expect(evidence()).toEqual({ tool_error_rate: [now - 100] });
    for (const offset of [1, 2, 3, 4]) {
      vi.setSystemTime(now + offset * 1000);
      measure(offset <= 2 ? 'error' : 'ok', 0);
      await watch();
    }
    expect(evidence()).toEqual({ tool_error_rate: [now + 1000, now + 2000] });
    vi.setSystemTime(now + 86_402_000);
    measure('ok');
    await watch();
    expect(evidence()).toEqual({});
  });

  it('sees a fresh tool incident even with a healthy turn and a passing weekly report', async () => {
    measure('error');
    expect((await watch()).output).toContain('degrade-mode');
    expect(enabled()).toEqual(['builtin-runtime-watch', 'builtin-scheduled-backup']);
  });

  it('waits for two distinct fresh successes after shedding, without reviving operator-disabled tasks', async () => {
    measure('error');
    await watch();
    for (const [status, age] of [
      [null, 0],
      ['ok', 3600001],
      ['ok', -1],
      ['ok', 0],
    ] as const) {
      measure(status, age);
      expect((await watch()).skipped).toBe(true);
    }
    vi.setSystemTime(now + 1000);
    measure('ok');
    expect((await watch()).skipped).toBe(true);
    expect((await watch()).skipped).toBe(true);
    expect(enabled()).not.toContain(optional);
    vi.setSystemTime(now + 2000);
    measure('ok');
    expect((await watch()).success).toBe(true);
    expect(enabled()).toEqual([optional, 'builtin-runtime-watch', 'builtin-scheduled-backup']);
  });

  it('keeps cooldown after recovery and breaks the success streak on a new failure', async () => {
    measure('error');
    await watch();
    for (const [offset, status] of [
      [1, 'ok'],
      [2, 'error'],
      [3, 'ok'],
      [4, 'ok'],
      [5, 'error'],
    ] as const) {
      vi.setSystemTime(now + offset * 1000);
      measure(status);
      await watch();
      expect(enabled().includes(optional)).toBe(offset >= 4);
    }
  });

  it('does not let a previous provider incident mask a fresh tool error', async () => {
    measure('error', 100, true, true);
    const { output } = await watch();
    expect(output).toContain('degrade-mode');
    expect(output).toContain('SLO since 2026-12-30T10:00:00Z');
  });

  it('honours the operator policy even on fresh failure', async () => {
    measure('error');
    const result = await executeBuiltinSchedulerJob('runtime-watch', {
      MEMPHIS_HOMEOSTAT_ACTIONS: 'escalate',
    });
    expect(result.success).toBe(false);
    expect(enabled()).toContain(optional);
  });

  it('never sheds on stale, future or below-threshold errors', async () => {
    for (const [age, failed] of [
      [3600001, true],
      [-1, true],
      [100, false],
    ] as const) {
      measure('error', age, failed);
      await watch();
      expect(enabled()).toContain(optional);
    }
  });
});
