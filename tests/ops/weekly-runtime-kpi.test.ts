import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const workflow = YAML.parse(
  readFileSync(new URL('../../.github/workflows/weekly-runtime-kpi.yml', import.meta.url), 'utf8'),
);
const [compute, publish] = workflow.jobs['weekly-kpi'].steps;

function simulate(step: { run: string }, pages: unknown[], status = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'memphis-kpi-'));
  const output = join(dir, 'output');
  const log = join(dir, 'calls');
  try {
    writeFileSync(output, '');
    writeFileSync(log, '');
    writeFileSync(join(dir, 'data'), pages.map((page) => JSON.stringify(page)).join('\n'));
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/bash
set -eu
echo "$1 $2 \${3:-}" >> "$HOME/calls"
if [[ $1 == api ]]; then
  [[ $2 == --paginate ]] || exit 4
  cat "$HOME/data"
  exit "$STATUS"
fi
[[ "$1" == issue ]]
`,
      { mode: 0o700 },
    );
    const result = spawnSync(
      'bash',
      ['-c', step.run.replaceAll('${{ github.repository }}', 'test/repo')],
      {
        env: {
          HOME: dir,
          PATH: dir + ':/usr/bin:/bin',
          GITHUB_OUTPUT: output,
          TITLE: 'Weekly',
          BODY: 'test',
          STATUS: String(status),
        },
        encoding: 'utf8',
      },
    );
    return {
      status: result.status,
      stderr: result.stderr,
      output: readFileSync(output, 'utf8'),
      calls: readFileSync(log, 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('weekly runtime KPI', () => {
  it('can compute without the optional publishing bot and accounts for all pages', () => {
    expect(compute.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(workflow.permissions.issues).toBe('write');
    expect(publish.env.GH_TOKEN).toBe('${{ secrets.MEMPHIS_BOT_TOKEN || github.token }}');
    const ago = (minutes: number) =>
      new Date(Date.now() - minutes * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
    const incident = {
      title: '🚨 Nightly Ollama runtime smoke failed',
      created_at: ago(65),
      closed_at: ago(5),
    };
    const r = simulate(compute, [
      [incident, { ...incident, pull_request: {} }, { ...incident, closed_at: ago(12000) }],
      [{ ...incident, created_at: ago(35) }],
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.output).toContain('Closed incidents: 2');
    expect(r.output).toContain('Average MTTR (minutes): 45');
    expect(simulate(compute, [[]]).output).toContain('Average MTTR (minutes): n/a');
  });
  it('comments once even when the issue is on the second page and creates only when absent', () => {
    const r = simulate(publish, [
      [{ title: 'Weekly', number: 5, pull_request: {} }],
      [{ title: 'Weekly', number: 42 }],
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toContain('issue comment 42');
    expect(r.calls).not.toContain('issue create');
    expect(simulate(publish, [[]]).calls).toContain('issue create');
  });
  it('keeps API failures visible and never creates an issue after a failed lookup', () => {
    for (const step of [compute, publish]) {
      const r = simulate(step, [[]], 1);
      expect(r.status).not.toBe(0);
      expect(r.calls).not.toContain('issue ');
      expect(r.output).toBe('');
    }
  });
});
