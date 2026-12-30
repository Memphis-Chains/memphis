import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCliResult } from '../helpers/cli.js';

const sentinel = 'SENTINEL_CLI_PROVIDER_DIAGNOSTIC_SECRET';

describe('CLI providers diagnostics (S3.7)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function isolatedEnv(): NodeJS.ProcessEnv {
    const dir = mkdtempSync(join(tmpdir(), 'memphis-cli-provider-diag-'));
    dirs.push(dir);
    return {
      HOME: dir,
      MEMPHIS_HOME: join(dir, '.memphis'),
      MEMPHIS_DATA_DIR: join(dir, '.memphis'),
      MEMPHIS_RUNTIME_ROOT: dir,
      MEMPHIS_ENV_FILE: join(dir, '.env'),
      LOG_LEVEL: 'error',
      MINIMAX_VAULT_KEY: '',
      MINIMAX_API_KEY: sentinel,
    };
  }

  it('exposes inspect and credential-check with fixed DTOs and no secret leakage', async () => {
    const env = isolatedEnv();
    const inspected = await runCliResult(
      ['providers', 'inspect', '--provider', 'minimax', '--json'],
      { env },
    );
    expect(inspected.status).toBe(0);
    expect(JSON.parse(inspected.stdout)).toMatchObject({
      schemaVersion: 1,
      operation: 'credential.inspect',
      provider: 'minimax',
      credentialSource: 'plaintext',
      outcome: 'configured',
      verification: { level: 'configuration', status: 'passed' },
    });
    expect(inspected.stdout).not.toContain(sentinel);

    const checked = await runCliResult(
      ['providers', 'credential-check', '--provider', 'minimax', '--json'],
      { env },
    );
    expect(checked.status).toBe(0);
    expect(JSON.parse(checked.stdout)).toMatchObject({
      operation: 'credential.probe',
      outcome: 'usable',
      verification: { level: 'configuration', status: 'passed' },
    });
    expect(checked.stdout).not.toContain(sentinel);
  });

  it('exposes the remote provider probe through the same fixed DTO', async () => {
    const env = isolatedEnv();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: 'MEMPHIS_OK' } }] }), {
            status: 200,
          }),
      ),
    );
    const probed = await runCliResult(['providers', 'probe', '--provider', 'minimax', '--json'], {
      env,
    });
    expect(probed.status).toBe(0);
    expect(JSON.parse(probed.stdout)).toMatchObject({
      operation: 'provider.probe',
      provider: 'minimax',
      outcome: 'generated',
      verification: { level: 'generation', status: 'passed', cached: false },
    });
    expect(probed.stdout).not.toContain(sentinel);
  });
});
