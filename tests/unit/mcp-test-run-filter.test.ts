import { execFileSync } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { runMemphisTest } from '../../src/mcp/tools/test-run.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

/**
 * Regression net for #137: memphis_test.filter was pushed raw into the
 * vitest argv. Any flag starting with '-' became a vitest CLI option, and
 * --config=<path> loads and executes the file as JS — chained with
 * fs-write that's arbitrary code execution via a tier-2 tool. Fix: restrict
 * filter to a plain test-name pattern.
 */

describe('memphis_test filter validation (#137)', () => {
  it('rejects filter starting with --', () => {
    const result = runMemphisTest({ suite: 'ts', filter: '--config=/tmp/x.ts' });
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/flags are not allowed/);
  });

  it('rejects short-flag filter (-c path)', () => {
    const result = runMemphisTest({ suite: 'ts', filter: '-c /tmp/x.ts' });
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/flags are not allowed/);
  });

  it('rejects filter containing shell metacharacters', () => {
    const result = runMemphisTest({ suite: 'ts', filter: 'name; touch /tmp/x' });
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/must be a plain test-name pattern/);
  });

  it('rejects filter with equals (--config= form)', () => {
    const result = runMemphisTest({ suite: 'ts', filter: '--config=x.ts' });
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/flags are not allowed/);
  });

  it('passes a test path to the protected npm runner', () => {
    vi.mocked(execFileSync).mockReturnValue('tests passed');
    const filter = 'tests/unit/my-test_name.test.ts';
    const result = runMemphisTest({ suite: 'ts', filter });

    expect(result.passed).toBe(true);
    expect(execFileSync).toHaveBeenCalledWith(
      'npm',
      ['run', 'test:ts', '--', filter],
      expect.any(Object),
    );
  });
});
