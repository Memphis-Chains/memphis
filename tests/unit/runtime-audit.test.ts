/**
 * The runtime audit — unit tests.
 *
 * Two contracts are tested here.
 *
 * 1. Each check is a pure function of measured numbers. Given a host in
 *    a known state it returns a known verdict — including `unknown`
 *    when the host could not be reached, which is the whole reason the
 *    audit exists: the old gates could not tell "fine" from "not
 *    looking".
 *
 * 2. The verdict MOVES when the state moves. A check that cannot change
 *    its answer is not a check. That is the falsifier of the falsifier
 *    (docs/design/MEMPHIS-HOLES-AND-REFACTOR.md §3.1), so every failure
 *    case is paired with the state that makes it pass.
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeBuildStamp } from '../../src/infra/audit/build-stamp.js';
import {
  checkBlockVocabulary,
  checkBranchBoundary,
  checkChainRegistry,
  checkDeploymentFreshness,
  checkGateCoverage,
  checkHealthReporting,
  checkPostmortemStatus,
  checkSloReporting,
  AUDIT_CHECK_IDS,
} from '../../src/infra/audit/checks.js';
import {
  publicUpstreamDefaultBranch,
  renderAuditReport,
  runRuntimeAudit,
} from '../../src/infra/audit/runtime-audit.js';
import { isOpenVerdict, worstVerdict } from '../../src/infra/audit/types.js';

describe('runtime audit · the verdict vocabulary', () => {
  it('orders the four states the way the operator reads them', () => {
    expect(worstVerdict(['success', 'success'])).toBe('success');
    expect(worstVerdict(['success', 'unknown'])).toBe('unknown');
    expect(worstVerdict(['success', 'unknown', 'inconclusive'])).toBe('inconclusive');
    expect(worstVerdict(['success', 'unknown', 'inconclusive', 'failure'])).toBe('failure');
  });

  it('treats everything but success as open', () => {
    expect(isOpenVerdict('success')).toBe(false);
    expect(isOpenVerdict('failure')).toBe(true);
    expect(isOpenVerdict('inconclusive')).toBe(true);
    expect(isOpenVerdict('unknown')).toBe(true);
  });
});

describe('runtime audit · chain registry (H2)', () => {
  const clean = {
    catalogNames: ['journal', 'decisions', 'proactive', 'messages'],
    standardChainNames: ['journal', 'decisions'],
    conditionalChainNames: ['proactive', 'messages'],
    registryNames: ['journal', 'decisions'],
    registryArchiveNames: [],
    effectiveAllowlist: ['journal', 'decisions'],
    configAllowlist: ['journal', 'decisions'],
    diskDirs: ['journal', 'decisions'],
    scannableDirs: ['journal', 'decisions'],
  };

  it('passes when the registry, the config and the disk agree', () => {
    expect(checkChainRegistry(clean).verdict).toBe('success');
  });

  it('does not call a planned chain drift when it is not installed', () => {
    // `proactive` and `messages` belong to features that may be off. A
    // host without them is healthy — measured on this host: the audit
    // used to report them as registry drift on every run.
    const result = checkChainRegistry(clean);
    expect(result.verdict).toBe('success');
    expect(result.details.join(' ')).toContain('planned, not installed');
    expect(result.details.join(' ')).toContain('proactive');
  });

  it('fails when the config narrows a chain away', () => {
    const result = checkChainRegistry({
      ...clean,
      registryNames: ['journal', 'decisions'],
      effectiveAllowlist: ['journal'],
      configAllowlist: ['journal'],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('not scanned');
    expect(result.details.join(' ')).toContain('decisions');
  });

  it('reports an archive the config narrowed away without failing', () => {
    // Narrowing a FROZEN BACKUP out of the scan is the operator's
    // choice — the config exists for exactly that. It is reported, not
    // failed.
    const result = checkChainRegistry({
      ...clean,
      registryNames: ['journal', 'decisions', 'journal.backup-1784913076785'],
      registryArchiveNames: ['journal.backup-1784913076785'],
      diskDirs: [...clean.diskDirs, 'journal.backup-1784913076785'],
      scannableDirs: [...clean.scannableDirs, 'journal.backup-1784913076785'],
      configAllowlist: ['journal', 'decisions'],
    });
    expect(result.verdict).toBe('success');
    expect(result.details.join(' ')).toContain('archives narrowed out of the scan');
  });

  it('fails when the config names a chain the registry does not know', () => {
    const result = checkChainRegistry({
      ...clean,
      configAllowlist: ['journal', 'decisions', 'ghost'],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('may only narrow');
    expect(result.details.join(' ')).toContain('ghost');
  });

  it('fails on an allowlisted chain the scanner cannot open', () => {
    const result = checkChainRegistry({
      ...clean,
      registryNames: [...clean.registryNames, 'journal.backup-1'],
      effectiveAllowlist: [...clean.effectiveAllowlist, 'journal.backup-1'],
      diskDirs: [...clean.diskDirs, 'journal.backup-1'],
      scannableDirs: [...clean.scannableDirs],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('journal.backup-1');
  });

  it('reports a directory that is not a chain without failing', () => {
    // The quarantine container and sidecar writers' dumps live under
    // chains/ — they are not chains, and the verifier must not open them.
    const result = checkChainRegistry({ ...clean, diskDirs: [...clean.diskDirs, '_quarantine'] });
    expect(result.verdict).toBe('success');
    expect(result.details.join(' ')).toContain('_quarantine');
  });

  it('says unknown when it cannot read the taxonomy or the disk', () => {
    expect(checkChainRegistry({ ...clean, catalogNames: [] }).verdict).toBe('unknown');
    expect(checkChainRegistry({ ...clean, diskDirs: [] }).verdict).toBe('unknown');
  });
});

describe('runtime audit · block vocabulary (H1)', () => {
  it('fails when the core cannot read a live block', () => {
    const result = checkBlockVocabulary({
      oracleAvailable: true,
      totalBlocks: 23388,
      unreadable: [
        { chain: 'autonom_archive', file: '000001.json', type: 'autonom_publication', error: 'x' },
      ],
      chainsScanned: 14,
    });
    expect(result.verdict).toBe('failure');
    expect(result.summary).toContain('1 of 23388');
  });

  it('passes when every block parses', () => {
    const result = checkBlockVocabulary({
      oracleAvailable: true,
      totalBlocks: 100,
      unreadable: [],
      chainsScanned: 3,
    });
    expect(result.verdict).toBe('success');
  });

  it('says unknown when the native core is not there', () => {
    const result = checkBlockVocabulary({
      oracleAvailable: false,
      totalBlocks: 0,
      unreadable: [],
      chainsScanned: 0,
    });
    expect(result.verdict).toBe('unknown');
  });

  it('says unknown when there was no live block to validate', () => {
    const result = checkBlockVocabulary({
      oracleAvailable: true,
      totalBlocks: 0,
      unreadable: [],
      chainsScanned: 0,
    });
    expect(result.verdict).toBe('unknown');
  });
});

describe('runtime audit · the SLO report (H3)', () => {
  it('fails when the verdict passes on metrics that have no data', () => {
    const result = checkSloReporting({
      metrics: [
        { name: 'tool_error_rate', status: 'unavailable' },
        { name: 'p99_turn_latency_ms', status: 'unavailable' },
      ],
      verdictPassing: true,
    });
    expect(result.verdict).toBe('failure');
    expect(result.summary).toContain('2 of 2 metrics unavailable');
  });

  it('passes once the report stops calling an empty window "passing"', () => {
    const result = checkSloReporting({
      metrics: [{ name: 'tool_error_rate', status: 'unavailable' }],
      verdictPassing: false,
    });
    expect(result.verdict).toBe('success');
  });

  it('passes when every metric has samples and passes', () => {
    const result = checkSloReporting({
      metrics: [{ name: 'tool_error_rate', status: 'pass' }],
      verdictPassing: true,
    });
    expect(result.verdict).toBe('success');
  });

  it('says unknown when no metric could be evaluated', () => {
    expect(checkSloReporting({ metrics: [], verdictPassing: false }).verdict).toBe('unknown');
  });
});

describe('runtime audit · the health report (H4)', () => {
  it('fails when a check fails and the top line says healthy', () => {
    const result = checkHealthReporting({
      topLine: 'healthy',
      failing: ['embed_index_dimension'],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('embed_index_dimension');
  });

  it('passes once the failing check reaches the top line', () => {
    const result = checkHealthReporting({
      topLine: 'degraded',
      failing: ['embed_index_dimension'],
    });
    expect(result.verdict).toBe('success');
  });

  it('passes when nothing failed', () => {
    expect(checkHealthReporting({ topLine: 'healthy', failing: [] }).verdict).toBe('success');
  });
});

describe('runtime audit · deployment freshness (H5)', () => {
  const fresh = {
    commitsBehind: 0,
    missingCommands: [],
    distNewestIso: '2026-12-31T00:32:57.292Z',
    mainHead: 'abc',
    sourceChangedSinceBuild: [],
    cratesChangedSinceTuiBuild: [],
  } as const;

  it('passes when nothing the build consumed has changed', () => {
    expect(checkDeploymentFreshness(fresh).verdict).toBe('success');
  });

  it('fails when a source file changed since the build — and names it', () => {
    const result = checkDeploymentFreshness({
      ...fresh,
      sourceChangedSinceBuild: ['src/infra/runtime/evolve-request.ts'],
    });
    expect(result.verdict).toBe('failure');
    expect(result.summary).toContain('1 source file(s) changed since the build');
    expect(result.details.join(' ')).toContain('src/infra/runtime/evolve-request.ts');
  });

  it('does NOT fail on commit order alone — a newer commit with the same content is current', () => {
    // The bug this replaces: a commit landing seconds after the build made
    // the check red although the build already carried the change (the build
    // reads the working tree). The verdict is the stamp diff, not the count.
    const result = checkDeploymentFreshness({ ...fresh, commitsBehind: 7 });
    expect(result.verdict).toBe('success');
    expect(result.details.join(' ')).toContain('informational: 7 commit(s)');
  });

  it('fails when the Rust sources moved since the TUI binary was built', () => {
    const result = checkDeploymentFreshness({
      ...fresh,
      cratesChangedSinceTuiBuild: ['crates/memphis-operator/src/chat_tool_executor.rs'],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('since the last TUI build');
  });

  it('does not treat a missing stamp as a pass', () => {
    const result = checkDeploymentFreshness({
      ...fresh,
      sourceChangedSinceBuild: null,
      cratesChangedSinceTuiBuild: null,
    });
    expect(result.verdict).toBe('unknown');
  });

  it('names the missing stamp when the other side is still measured', () => {
    const result = checkDeploymentFreshness({
      ...fresh,
      cratesChangedSinceTuiBuild: null,
    });
    // Nothing is known to be wrong, but the TUI binary is unmeasured — an
    // unmeasured binary is not a pass.
    expect(result.verdict).toBe('unknown');
    expect(result.details.join(' ')).toContain('no target/release/memphis-tui.build-stamp.json');
  });

  it('fails when the build does not know a command the source has', () => {
    const result = checkDeploymentFreshness({ ...fresh, missingCommands: ['dream'] });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('missing from the build: dream');
  });

  it('lists at most five changed files and counts the rest', () => {
    const result = checkDeploymentFreshness({
      ...fresh,
      sourceChangedSinceBuild: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
    });
    expect(result.details.join(' ')).toContain('(+2 more)');
  });
});

describe('runtime audit · the branch boundary (H6)', () => {
  it('fails when a script pushes HEAD to a protected branch', () => {
    const result = checkBranchBoundary({
      measured: true,
      pushers: [{ file: 'crons/tuesday-code.sh', line: 155, target: 'main' }],
      rulesetHasRequiredPr: false,
      rulesetId: '14186283',
      protectedBranch: 'main',
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('crons/tuesday-code.sh:155');
  });

  it('passes when no script does that', () => {
    const result = checkBranchBoundary({
      measured: true,
      pushers: [],
      rulesetHasRequiredPr: false,
      rulesetId: '14186283',
      protectedBranch: 'main',
    });
    expect(result.verdict).toBe('success');
  });

  it('does not report a push to another branch as a boundary violation', () => {
    // Measured 2026-11-10: the check was called "no script pushes HEAD to
    // main" but counted every push, so a script that publishes through a
    // branch and a pull request — exactly what the ruleset wants — was
    // reported as a hole. The operator would learn to ignore the check.
    const result = checkBranchBoundary({
      measured: true,
      pushers: [{ file: 'crons/tuesday-code.sh', line: 178, target: 'chore/priorities-weekly' }],
      rulesetHasRequiredPr: false,
      rulesetId: '14186283',
      protectedBranch: 'main',
    });
    expect(result.verdict).toBe('success');
    // The push is still reported, so the reader can see where it went.
    expect(result.details.join(' ')).toContain('chore/priorities-weekly');
    expect(result.details.join(' ')).toContain('not the protected branch');
  });

  it('reports every push when the protected branch could not be read', () => {
    // An unknown boundary is not a boundary that can be assumed away.
    const result = checkBranchBoundary({
      measured: true,
      pushers: [{ file: 'crons/tuesday-code.sh', line: 178, target: 'chore/whatever' }],
      rulesetHasRequiredPr: null,
      rulesetId: null,
      protectedBranch: null,
    });
    expect(result.verdict).toBe('failure');
  });

  it('says unknown when there was no repository to read', () => {
    const result = checkBranchBoundary({
      measured: false,
      pushers: [],
      rulesetHasRequiredPr: null,
      rulesetId: null,
      protectedBranch: null,
    });
    expect(result.verdict).toBe('unknown');
  });
});

describe('runtime audit · gate coverage (H7)', () => {
  it('fails when a gate cannot fail on this host', () => {
    const result = checkGateCoverage({
      measured: true,
      misScoped: [{ gate: 'chain-invariant', scope: 'scans the fixture' }],
    });
    expect(result.verdict).toBe('failure');
    expect(result.summary).toContain('1 gate(s)');
  });

  it('passes when every gate can fail', () => {
    expect(checkGateCoverage({ measured: true, misScoped: [] }).verdict).toBe('success');
  });

  it('says unknown when the gate files could not be read', () => {
    expect(checkGateCoverage({ measured: false, misScoped: [] }).verdict).toBe('unknown');
  });
});

describe('runtime audit · postmortem status (H8)', () => {
  it('fails when no postmortem carries a status a tool can read', () => {
    const result = checkPostmortemStatus({ total: 11, indexed: 3, machineReadable: 0 });
    expect(result.verdict).toBe('failure');
    expect(result.summary).toContain('machine-readable status=0/11');
  });

  it('passes when the whole corpus is machine-readable', () => {
    expect(checkPostmortemStatus({ total: 11, indexed: 11, machineReadable: 11 }).verdict).toBe(
      'success',
    );
  });

  it('says unknown when there are no postmortems', () => {
    expect(checkPostmortemStatus({ total: 0, indexed: 0, machineReadable: 0 }).verdict).toBe(
      'unknown',
    );
  });

  it('NAMES the documents that carry no status, not just how many', () => {
    // Measured 2026-11-16: the check reported a failure with an EMPTY
    // details list. The condition was inverted — the message was pushed
    // only when the list of offending documents was empty, so the one
    // case where the reader needed to know WHICH documents were
    // unreadable was the one case that said nothing.
    //
    // A failure that says "3 of 11" without saying which three sends
    // the reader back to the directory listing to find them — the
    // manual step this whole check exists to remove.
    const result = checkPostmortemStatus({
      total: 11,
      indexed: 11,
      machineReadable: 9,
      withoutStatus: ['a.md', 'b.md'],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('a.md');
    expect(result.details.join(' ')).toContain('b.md');
  });

  it('still reports the count when it cannot name the documents', () => {
    // The caller may know only the numbers. A check that then says
    // nothing at all is a check that reports a failure with no
    // information in it.
    const result = checkPostmortemStatus({ total: 11, indexed: 11, machineReadable: 9 });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('2 postmortem(s)');
  });

  it('reports a document whose header contradicts its own open items', () => {
    const result = checkPostmortemStatus({
      total: 11,
      indexed: 11,
      machineReadable: 11,
      inconsistent: [{ file: 'liar.md', reason: 'header says 5, the section lists 1' }],
    });
    expect(result.verdict).toBe('failure');
    expect(result.details.join(' ')).toContain('liar.md');
  });

  it('reports the still-open work without failing on it', () => {
    // A corpus that says "still open" is a corpus doing its job. A
    // corpus that cannot say it is the hole. So open items are
    // reported, not blocked on.
    const result = checkPostmortemStatus({
      total: 11,
      indexed: 11,
      machineReadable: 11,
      open: [{ file: 'x.md', openItems: 7 }],
    });
    expect(result.verdict).toBe('success');
    expect(result.summary).toContain('open=7');
  });
});

describe('runtime audit · end to end against an isolated home', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'memphis-audit-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('measures every hole, and says unknown for what it cannot reach', async () => {
    const report = await runRuntimeAudit({
      rawEnv: {
        ...process.env,
        MEMPHIS_DATA_DIR: home,
        DATABASE_URL: `file:${path.join(home, 'audit.db')}`,
      },
      repoRoot: null,
      config: null,
    });

    expect(report.checks.map((check) => check.id)).toEqual([...AUDIT_CHECK_IDS]);

    // No repository and no config in this home: those checks must say
    // unknown, never success.
    const byId = new Map(report.checks.map((check) => [check.id, check]));
    expect(byId.get('deployment-freshness')?.verdict).toBe('unknown');
    expect(byId.get('branch-boundary')?.verdict).toBe('unknown');
    expect(byId.get('gate-coverage')?.verdict).toBe('unknown');
    expect(byId.get('postmortem-status')?.verdict).toBe('unknown');
    expect(byId.get('chain-registry')?.verdict).toBe('unknown');
    expect(byId.get('block-vocabulary')?.verdict).toBe('unknown');

    // The health check CAN be measured here, and it moves with the host:
    // the isolated home's top line already says the system is not well,
    // so nothing is hidden below it and the check passes. On the live
    // host the same check fails — that is the mutation property.
    expect(byId.get('health-reporting')?.verdict).toBe('success');

    // The report is not "ok" — an empty host is not a healthy host.
    expect(report.ok).toBe(false);
  });

  it('renders one line per check plus the overall verdict', async () => {
    const report = await runRuntimeAudit({
      rawEnv: { ...process.env, MEMPHIS_DATA_DIR: home },
      repoRoot: null,
      config: null,
    });
    const rendered = renderAuditReport(report);
    for (const id of AUDIT_CHECK_IDS) {
      expect(rendered).toContain(id);
    }
    expect(rendered).toContain('overall:');
  });

  it('evaluates telemetry from the requested runtime directory', async () => {
    const telemetry = path.join(home, 'telemetry');
    await mkdir(telemetry);
    const now = new Date();
    const spans = ['turn.dispatch', 'provider.completion', 'tool.call'].flatMap((name) =>
      Array.from({ length: 10 }, (_, i) => ({
        ts: new Date(now.getTime() - i * 1000).toISOString(),
        name,
        status: 'ok',
        durationMs: 100,
      })),
    );
    await writeFile(
      path.join(telemetry, `spans-${now.toISOString().slice(0, 10)}.jsonl`),
      `${spans.map((span) => JSON.stringify(span)).join('\n')}\n`,
    );
    // The operator database, with the turn checkpoint table the native
    // runtime creates on the first turn. `p99_turn_duration_ms` reads it
    // because a turn that never finishes writes no telemetry span — the
    // checkpoint table is the only place that records it.
    const operatorDbPath = path.join(home, 'operator.db');
    const operatorDb = new Database(operatorDbPath);
    operatorDb.exec(`CREATE TABLE IF NOT EXISTS operator_turn_checkpoints (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      status TEXT NOT NULL,
      pending_json TEXT NOT NULL,
      partial_text TEXT NOT NULL DEFAULT '',
      partial_truncated INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`);
    operatorDb.close();
    const report = await runRuntimeAudit({
      rawEnv: {
        ...process.env,
        MEMPHIS_DATA_DIR: home,
        DATABASE_URL: `file:${operatorDbPath}`,
      },
      repoRoot: null,
      config: null,
    });
    expect(report.checks.find((check) => check.id === 'slo-reporting')?.summary).toContain(
      '0 of 5 metrics unavailable; verdict=passing',
    );
  });
});

describe('runtime audit · the mutation property', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'memphis-audit-mutation-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const writeBlock = async (type: string): Promise<void> => {
    const dir = path.join(home, 'chains', 'journal');
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, '000001.json'),
      JSON.stringify({
        index: 1,
        timestamp: new Date().toISOString(),
        chain: 'journal',
        data: { type, content: 'probe', tags: [] },
        prev_hash: '0'.repeat(64),
        hash: '0'.repeat(64),
      }),
      'utf8',
    );
  };

  it('changes its verdict when the system changes', async () => {
    const rawEnv = { ...process.env, MEMPHIS_DATA_DIR: home };

    // A live chain whose blocks the core can read: the check passes.
    await writeBlock('journal');
    const healthy = await runRuntimeAudit({ rawEnv, repoRoot: null, config: null });
    expect(healthy.checks.find((check) => check.id === 'block-vocabulary')?.verdict).toBe(
      'success',
    );

    // The same chain, one block the core cannot deserialize: the check
    // fails, and it names the block. This is the mutation: the audit's
    // answer moves with the system it measures.
    await writeBlock('autonom_publication');
    const broken = await runRuntimeAudit({ rawEnv, repoRoot: null, config: null });
    const vocabulary = broken.checks.find((check) => check.id === 'block-vocabulary');
    expect(vocabulary?.verdict).toBe('failure');
    expect(vocabulary?.summary).toContain('1 of 1');
    expect(vocabulary?.details.join(' ')).toContain('autonom_publication');
  });
});

describe('runtime audit · freshness is measured by content, not by commit order', () => {
  const execFileAsync = promisify(execFile);
  let home: string;
  let repo: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'memphis-freshness-'));
    repo = path.join(home, 'repo');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await mkdir(path.join(repo, 'crates'), { recursive: true });
    await mkdir(path.join(repo, 'dist'), { recursive: true });
    await writeFile(path.join(repo, 'src', 'index.ts'), 'export const a = 1;\n', 'utf8');
    await writeFile(path.join(repo, 'crates', 'lib.rs'), 'pub fn a() {}\n', 'utf8');
    await writeFile(path.join(repo, 'dist', 'index.js'), '// build\n', 'utf8');
    await execFileAsync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'audit@memphis.local'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'audit'], { cwd: repo });
    await execFileAsync('git', ['add', '-A'], { cwd: repo });
    await execFileAsync('git', ['commit', '-q', '-m', 'build inputs'], { cwd: repo });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const freshness = async () => {
    const report = await runRuntimeAudit({
      rawEnv: { ...process.env, MEMPHIS_DATA_DIR: home },
      repoRoot: repo,
      config: null,
    });
    return report.checks.find((entry) => entry.id === 'deployment-freshness');
  };

  it('passes when the stamp matches the tree — even when a commit landed after the build', async () => {
    await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    await writeBuildStamp({ repoRoot: repo, label: 'tui' });
    // A commit that changes no source file: the old check (commits newer
    // than the newest file in dist) called this stale; the stamp does not.
    await execFileAsync('git', ['commit', '-q', '--allow-empty', '-m', 'docs only'], { cwd: repo });

    const check = await freshness();
    expect(check?.verdict).toBe('success');
    expect(check?.summary).toContain('0 source file(s) changed since the build');
  });

  it('fails and names the file when a source file changed after the stamp', async () => {
    await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    await writeFile(path.join(repo, 'src', 'index.ts'), 'export const a = 2;\n', 'utf8');

    const check = await freshness();
    expect(check?.verdict).toBe('failure');
    expect(check?.details.join(' ')).toContain('src/index.ts');
  });

  it('fails when a Rust source moved after the TUI stamp', async () => {
    await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    await writeBuildStamp({ repoRoot: repo, label: 'tui' });
    await writeFile(path.join(repo, 'crates', 'lib.rs'), 'pub fn a() { let _ = 1; }\n', 'utf8');

    const check = await freshness();
    expect(check?.verdict).toBe('failure');
    expect(check?.details.join(' ')).toContain('crates/lib.rs');
    expect(check?.details.join(' ')).toContain('since the last TUI build');
  });

  it('does not pass when no stamp was ever written', async () => {
    const check = await freshness();
    expect(check?.verdict).toBe('unknown');
    expect(check?.summary).toContain('no build stamp');
  });
});

describe('public upstream branch fallback', () => {
  it('only accepts matching public metadata and preserves an unknown boundary on failure', async () => {
    const slug = 'Memphis-Chains/memphis';
    const metadata = { full_name: slug, private: false, default_branch: 'release/test' };
    const get = async () => Response.json(metadata);
    expect(await publicUpstreamDefaultBranch(slug, get)).toBe('release/test');
    expect(await publicUpstreamDefaultBranch(slug, async () => Response.error())).toBeNull();
    for (const change of [{ private: true }, { full_name: 'other/repo' }, { default_branch: '' }]) {
      expect(
        await publicUpstreamDefaultBranch(slug, async () =>
          Response.json({ ...metadata, ...change }),
        ),
      ).toBeNull();
    }
    let called = false;
    expect(
      await publicUpstreamDefaultBranch('private/repo', async () => {
        called = true;
        return get();
      }),
    ).toBeNull();
    expect(called).toBe(false);
  });
});
