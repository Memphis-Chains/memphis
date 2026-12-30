import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  inspectCredential: vi.fn(),
  probeCredential: vi.fn(),
  probeProvider: vi.fn(),
}));
vi.mock('../../src/providers/diagnostics.js', () => mocks);

import { executeTuiHostCommand } from '../../src/infra/tui-host/commands.js';
import { TUI_HOST_CAPABILITIES } from '../../src/infra/tui-host/protocol.js';

const dto = {
  schemaVersion: 1,
  operation: 'credential.inspect',
  requestId: 'tui-req',
  provider: 'minimax',
  credentialSource: 'plaintext',
  credentialState: 'present',
  outcome: 'configured',
  verification: {
    level: 'configuration',
    status: 'passed',
    checkedAt: '2026-12-22T00:00:00.000Z',
    durationMs: 2,
    cached: false,
    stale: false,
    freshUntil: '2026-12-22T00:05:00.000Z',
  },
};

function context() {
  const lines: Array<{ level: string; text: string }> = [];
  const controller = new AbortController();
  return {
    lines,
    signal: controller.signal,
    emitLine: (level: 'info' | 'warning' | 'error', text: string) => {
      lines.push({ level, text });
    },
  };
}

describe('TUI host providers diagnostic capability (S3.7)', () => {
  it('is advertised as a TUI host capability', () => {
    expect(TUI_HOST_CAPABILITIES).toContain('providers.diagnostic');
  });

  it('executes inspect, local probe and remote probe through the same fixed DTOs', async () => {
    mocks.inspectCredential.mockReturnValue(dto);
    mocks.probeCredential.mockResolvedValue({
      ...dto,
      operation: 'credential.probe',
      outcome: 'usable',
    });
    mocks.probeProvider.mockResolvedValue({
      ...dto,
      operation: 'provider.probe',
      outcome: 'generated',
    });
    const ctx = context();

    const inspected = await executeTuiHostCommand(
      'providers.diagnostic',
      { action: 'inspect', provider: 'minimax' },
      ctx,
    );
    expect(inspected).toEqual(dto);
    expect(mocks.inspectCredential).toHaveBeenCalledWith('minimax');
    expect(ctx.lines[0]).toMatchObject({ level: 'info' });
    expect(ctx.lines[0]?.text).toContain('outcome=configured');
    expect(JSON.stringify(ctx.lines)).not.toContain('synthetic');

    const probed = await executeTuiHostCommand(
      'providers.diagnostic',
      { action: 'credential-probe', provider: 'minimax' },
      ctx,
    );
    expect(probed).toMatchObject({ operation: 'credential.probe', outcome: 'usable' });
    expect(mocks.probeCredential).toHaveBeenCalledWith('minimax', { signal: ctx.signal });

    const remote = await executeTuiHostCommand(
      'providers.diagnostic',
      { action: 'probe', provider: 'deepseek' },
      ctx,
    );
    expect(remote).toMatchObject({ operation: 'provider.probe', outcome: 'generated' });
    expect(mocks.probeProvider).toHaveBeenCalledWith('deepseek', { signal: ctx.signal });
  });

  it('rejects unknown actions and missing provider with fixed errors', async () => {
    const ctx = context();
    await expect(
      executeTuiHostCommand('providers.diagnostic', { action: 'inspect' }, ctx),
    ).rejects.toThrow('requires a provider');
    await expect(
      executeTuiHostCommand(
        'providers.diagnostic',
        { action: 'unknown', provider: 'minimax' },
        ctx,
      ),
    ).rejects.toThrow('action must be');
  });
});
