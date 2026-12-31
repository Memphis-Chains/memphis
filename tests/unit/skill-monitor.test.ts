import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readCronScripts } from '../../src/infra/runtime/crons-bridge.js';
import { recoverySummary, sloSummary } from '../../src/infra/runtime/skill-monitor.js';
import { runMemphisSkillInstall } from '../../src/mcp/tools/skill.js';
import { installedMonitor, syncMonitor } from '../../src/modules/skills/monitor-sync.js';
import { REQUIRED_SLOS } from '../../src/observability/slo-assessment.js';
import type { SloReport, SloResult } from '../../src/observability/slo-evaluator.js';

const command = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFileSync: command,
}));

describe('scheduled local observations', () => {
  const slos: SloResult[] = REQUIRED_SLOS.map((name) => ({
    name,
    status: 'pass',
    samples: 4,
    value: 1,
    threshold: 2,
    thresholdUnit: 'ms',
    thresholdDirection: 'below',
    description: 'private',
    reason: 'private',
  }));
  const report: SloReport = { windowDays: 1, windowStart: '', windowEnd: '', slos };
  const backup = {
    state: {
      enabled: true,
      totalSuccess: 1,
      totalFailures: 0,
      totalDrills: 1,
      lastSuccessFile: 'private',
      lastVerifiedFile: 'private',
      lastDrillOk: true,
    },
    ageMs: 123,
    isStale: false,
  };
  const jobs = ['builtin-runtime-watch', 'builtin-scheduled-backup', 'builtin-doctor-diagnose'].map(
    (id) => ({
      id,
      enabled: true,
      nextRun: new Date(1_000_000).toISOString(),
      lastStatus: 'success' as const,
      lastError: 'private',
    }),
  );

  it('distinguishes evidence from missing, duplicate and reported-only measurements', () => {
    const result = sloSummary({
      ...report,
      slos: [...slos, { ...slos[0], name: 'p99_turn_duration_ms', status: 'fail' }],
    });
    expect(result.ok).toBe(true);
    expect(result.metrics.p99_turn_duration_ms.status).toBe('fail');
    expect(JSON.stringify(result)).not.toContain('private');
    for (const partial of [[], slos.slice(1), [...slos, slos[0]]]) {
      expect(sloSummary({ ...report, slos: partial })).toMatchObject({
        ok: false,
        status: 'unavailable',
      });
    }
    expect(
      sloSummary({ ...report, slos: [{ ...slos[0], status: 'fail' }, ...slos.slice(1)] }).status,
    ).toBe('fail');
  });

  it('checks drill identity, staleness and scheduler outcomes separately', () => {
    const good = recoverySummary(backup, jobs, 0);
    expect(good).toMatchObject({ ok: true, backup: 'healthy', verified: true });
    expect(JSON.stringify(good)).not.toContain('private');
    expect(
      recoverySummary(
        { ...backup, state: { ...backup.state, lastVerifiedFile: 'older' } },
        jobs,
        0,
      ),
    ).toMatchObject({ ok: false, verified: false, backup: 'unknown' });
    expect(recoverySummary({ ...backup, isStale: true }, jobs, 0).ok).toBe(false);
    expect(recoverySummary(backup, jobs.slice(1), 0).ok).toBe(false);
    expect(recoverySummary(backup, jobs, 2_000_000).ok).toBe(false);
    expect(recoverySummary(backup, [{ ...jobs[0], enabled: false }, ...jobs.slice(1)], 0).ok).toBe(
      false,
    );
    expect(
      recoverySummary(backup, [{ ...jobs[0], lastStatus: 'failed' }, ...jobs.slice(1)], 0),
    ).toMatchObject({ backup: 'healthy', ok: false });
  });

  it('exposes three staggered scripts through the native bridge', () => {
    const { scripts } = readCronScripts(join(process.cwd(), 'crons'));
    for (const [file, cron] of [
      ['slo-check.sh', '7 * * * *'],
      ['recovery-check.sh', '37 3,9,15,21 * * *'],
      ['skill-sync.sh', '41 5 * * *'],
    ]) {
      expect(scripts).toContainEqual(expect.objectContaining({ file, cron, enabled: true }));
    }
  });
});

describe('monitor sync with isolated runtime and local main history', () => {
  const id = 'self-steering-monitor';
  const base = join('skills', id);
  const manifest = readFileSync(join(base, 'manifest.json'), 'utf8');
  const current = readFileSync(join(base, 'SKILL.md'), 'utf8');
  const older = current + '\nEarlier workflow.\n';
  let root: string;
  let env: NodeJS.ProcessEnv;
  let source: string;
  let installed: string;
  const halt = vi.fn();

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'monitor-sync-')));
    env = { MEMPHIS_SKILLS_DIR: join(root, 'local') };
    source = join(root, base);
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'manifest.json'), manifest);
    writeFileSync(join(source, 'SKILL.md'), older);
    const result = runMemphisSkillInstall({ file: join(source, 'manifest.json') }, env);
    installed = join(result.installedPath, 'SKILL.md');
    writeFileSync(join(source, 'SKILL.md'), current);
    halt.mockReset();
    command.mockImplementation((exe: string, args: string[]) => {
      if (exe === join(root, 'skills/halt-aware-destructive-ops/check.sh')) return halt(args);
      if (exe !== 'git') throw new Error('unexpected command');
      if (args[0] === 'rev-parse' && args[2] === 'refs/heads/main') return 'new\n';
      if (args[0] === 'log') return 'new\nold\n';
      if (args[0] === 'show') {
        if (args[1].endsWith('/manifest.json')) return manifest;
        return args[1].startsWith('old:') ? older : current;
      }
      throw new Error('unexpected git command');
    });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('installs a known update once and verifies both copies and the registry', () => {
    expect(syncMonitor(id, root, env)).toBe('updated');
    expect(installedMonitor(id, env).markdown).toBe(current);
    expect(syncMonitor(id, root, env)).toBe('current');
    expect(halt).toHaveBeenCalledOnce();
    expect(halt.mock.calls[0][0]).toContain(installed);
  });
  it('refuses uncommitted changes and added tools', () => {
    writeFileSync(join(source, 'SKILL.md'), current + 'changed');
    expect(syncMonitor(id, root, env)).toBe('uncommitted');
    writeFileSync(
      join(source, 'manifest.json'),
      JSON.stringify({ ...JSON.parse(manifest), tools: ['memphis_journal'] }),
    );
    expect(() => syncMonitor(id, root, env)).toThrow();
    expect(readFileSync(installed, 'utf8')).toBe(older);
    expect(halt).not.toHaveBeenCalled();
  });
  it('preserves local edits even if both copies match each other', () => {
    const local = older + 'edited';
    writeFileSync(installed, local);
    expect(() => syncMonitor(id, root, env)).toThrow();
    writeFileSync(join(root, 'local', 'catalog', id, 'SKILL.md'), local);
    expect(syncMonitor(id, root, env)).toBe('conflict');
    expect(readFileSync(installed, 'utf8')).toBe(local);
  });
  it('refuses new sidecar writes and an altered registry entry', () => {
    const doc = join(source, 'SKILL.md');
    writeFileSync(doc, current.replace('writes:** none', 'writes:** ./unexpected'));
    expect(() => syncMonitor(id, root, env)).toThrow('unexpected monitor contract');
    writeFileSync(doc, current);
    const file = join(root, 'local', 'registry.json');
    const registry = JSON.parse(readFileSync(file, 'utf8'));
    registry.skills[0].installed = false;
    writeFileSync(file, JSON.stringify(registry));
    expect(() => syncMonitor(id, root, env)).toThrow('local monitor conflict');
    expect(readFileSync(installed, 'utf8')).toBe(older);
    expect(halt).not.toHaveBeenCalled();
  });
  it('rejects links and never replaces an uninstalled package', () => {
    rmSync(installed);
    expect(() => syncMonitor(id, root, env)).toThrow();
    symlinkSync(join(source, 'SKILL.md'), installed);
    expect(() => syncMonitor(id, root, env)).toThrow();
    expect(halt).not.toHaveBeenCalled();
  });
  it('respects HALT and rechecks work after preflight', () => {
    halt.mockImplementationOnce(() => {
      throw new Error('halt');
    });
    expect(() => syncMonitor(id, root, env)).toThrow('halt');
    expect(readFileSync(installed, 'utf8')).toBe(older);
    halt.mockImplementationOnce(() => writeFileSync(installed, older + 'edited'));
    expect(() => syncMonitor(id, root, env)).toThrow();
    expect(readFileSync(installed, 'utf8')).toBe(older + 'edited');
  });
});
