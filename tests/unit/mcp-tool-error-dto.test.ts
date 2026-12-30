import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SENTINEL = 'SYNTHETIC_MCP_TOOL_SENTINEL_2c9e';

const verifyChainIntegrity = vi.hoisted(() => vi.fn());
vi.mock('../../src/infra/storage/chain-adapter.js', () => ({ verifyChainIntegrity }));

import { runMemphisChainVerify } from '../../src/mcp/tools/chain-verify.js';
import { runMemphisDb } from '../../src/mcp/tools/db.js';
import { runMemphisFsOps } from '../../src/mcp/tools/fs-ops.js';
import { runMemphisFsWrite } from '../../src/mcp/tools/fs-write.js';
import { runMemphisGrep } from '../../src/mcp/tools/grep.js';
import { runMemphisHealthCheck } from '../../src/mcp/tools/health-check.js';
import { runMemphisScheduleCreate } from '../../src/mcp/tools/schedule.js';

describe('MCP tool error DTOs', () => {
  const originalHome = process.env.HOME;
  let home: string;

  beforeEach(() => {
    verifyChainIntegrity.mockReset();
    home = mkdtempSync(join(tmpdir(), 'memphis-tool-error-dto-'));
    mkdirSync(join(home, 'memphis'), { recursive: true });
    process.env.HOME = home;
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('projects a fixed chain-verify error without the verifier exception', async () => {
    verifyChainIntegrity.mockRejectedValue(new Error(SENTINEL));
    const result = await runMemphisChainVerify({ chain: 'journal' });

    expect(result).toMatchObject({
      ok: false,
      chainsChecked: 0,
      blockCount: 0,
      chain: 'journal',
      error: 'chain integrity check failed',
    });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  it('projects a fixed db error without the SQLite exception', () => {
    const result = runMemphisDb({
      action: 'query',
      sql: `SELECT * FROM ${SENTINEL}`,
      database: `error-dto-${Date.now()}.db`,
    });

    expect(result).toEqual({ action: 'query', error: 'Database operation failed' });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  it('projects fs-ops copy failure with errno only', () => {
    const source = join(home, 'memphis', `${SENTINEL}-missing.txt`);
    const destination = join(home, 'memphis', 'copy-target.txt');
    const result = runMemphisFsOps({
      operation: 'copy',
      source,
      destination,
    });

    expect(result).toMatchObject({
      operation: 'copy',
      success: false,
      error: 'Filesystem operation failed (ENOENT)',
    });
    expect(result.error).not.toContain(SENTINEL);
  });

  it('projects fs-write failure with errno only', () => {
    const target = join(home, 'memphis', `${SENTINEL}-dir`);
    mkdirSync(target);
    const result = runMemphisFsWrite({ path: target, content: 'x', mode: 'write' });

    expect(result).toMatchObject({
      bytesWritten: 0,
      created: false,
      error: 'Write failed (EISDIR)',
    });
    expect(result.error).not.toContain(SENTINEL);
  });

  it('projects a fixed grep failure without the regex exception or pattern', () => {
    // An open bracket is invalid in grep BRE, ripgrep and the JS fallback.
    const result = runMemphisGrep({ pattern: `[${SENTINEL}`, path: join(home, 'memphis') });

    expect(result.error).toBeDefined();
    expect(['invalid regex pattern', 'Search failed']).toContain(result.error);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  it('projects a fixed health-check error without the fetch exception', async () => {
    const result = await runMemphisHealthCheck({
      targets: [{ url: `not-a-valid-url-${SENTINEL}` }],
    });

    expect(result.results[0]).toMatchObject({ status: 'error', error: 'Health check failed' });
    expect(JSON.stringify(result.results[0]?.error)).not.toContain(SENTINEL);
  });

  it('projects a fixed schedule creation error without the repository exception', () => {
    const repo = {
      create: () => {
        throw new Error(SENTINEL);
      },
    };
    const result = runMemphisScheduleCreate(
      {
        name: 'job',
        cron: '* * * * *',
        taskType: 'prompt',
        payload: 'hi',
        createdBy: 'test',
      } as never,
      repo as never,
    );

    expect(result).toEqual({ created: false, id: '', error: 'Schedule creation failed' });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });
});
