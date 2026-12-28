import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const { jobs } = YAML.parse(
  readFileSync(new URL('../../.github/workflows/rust-sanitizers.yml', import.meta.url), 'utf8'),
);

describe('weekly Rust checks', () => {
  it('runs all three jobs with the intended crates', () => {
    expect(jobs.report.needs).toEqual(['asan', 'miri', 'tsan']);
    expect(jobs.report.if).toBe('always()');
    expect(jobs.asan.env.RUSTFLAGS).toContain('sanitizer=address');
    expect(jobs.tsan.env.RUSTFLAGS).toContain('sanitizer=thread');
    expect(jobs.miri.steps.at(-1).run).toContain('miri test --locked -p memphis-core --lib');
    expect(jobs.asan.steps.at(-1).run).toContain('-p memphis-vault');
    expect(jobs.tsan.steps.at(-1).run).toContain('-p memphis-core');
  });

  it.each(['asan', 'miri', 'tsan', 'none'])('reports failure of %s', (failure) => {
    let source = jobs.report.steps[0].run;
    for (const job of jobs.report.needs) {
      source = source.replaceAll(
        '${{ needs.' + job + '.result }}',
        job === failure ? 'failure' : 'success',
      );
    }
    const result = spawnSync('bash', ['-e', '-c', source], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(failure === 'none' ? 0 : 1);
  });
});
