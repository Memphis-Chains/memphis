import { describe, expect, it, vi } from 'vitest';

import type {
  ChatToolCall,
  ChatToolDefinition,
  ToolExecutor,
} from '../../src/gateway/chat-types.js';
import { resolveSurfacePolicy, type SurfacePolicy } from '../../src/gateway/surface-policy.js';
import { buildToolDenial } from '../../src/gateway/tool-denial.js';
import { constrainToolExecutorToSurface } from '../../src/gateway/turn-runtime.js';

function makeExecutor(tools: ChatToolDefinition[]): ToolExecutor {
  return {
    listTools: () => tools,
    execute: vi.fn(async (call: ChatToolCall) => JSON.stringify({ ran: call.name })),
  };
}

function declared(name: string): ChatToolDefinition {
  return {
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
  };
}

describe('structured tool denials (S2.5)', () => {
  it('names the gate and narrow remedy without blanket global tier advice', () => {
    const tierDenial = buildToolDenial({
      error: 'tool blocked by surface policy',
      gate: 'tier_limit',
      tool: 'memphis_exec',
      surface: 'telegram',
      requiredTier: 2,
      maxToolTier: 0,
      reason: 'tier 2 required',
    });
    expect(tierDenial).toMatchObject({
      code: 'TOOL_DENIED',
      gate: 'tier_limit',
      tool: 'memphis_exec',
      requiredTier: 2,
      maxToolTier: 0,
      remedy: { kind: 'operator_approval' },
    });
    expect(tierDenial.remedy.hint).toContain("Surface 'telegram'");
    expect(tierDenial.remedy.hint).not.toMatch(/raise.*max|MAX_TOOL_TIER/i);

    const policyDenial = buildToolDenial({
      error: 'tool denied',
      gate: 'policy_denied',
      tool: 'memphis_exec',
      reason: 'operator policy denies this tool',
    });
    expect(policyDenial.remedy.kind).toBe('operator_policy_change');
    expect(policyDenial.remedy.hint).not.toMatch(/tier/i);

    const unknownDenial = buildToolDenial({
      error: 'unknown tool: memphis_ghost',
      gate: 'unknown_tool',
      tool: 'memphis_ghost',
      reason: 'not classified',
    });
    expect(unknownDenial.remedy.kind).toBe('none');

    const nativeOnly = buildToolDenial({
      error: 'tool blocked by surface policy',
      gate: 'native_only',
      tool: 'memphis_vault_list',
      reason: 'native only',
    });
    expect(nativeOnly.remedy.kind).toBe('use_native_surface');

    const featureDenial = buildToolDenial({
      error: 'tool unavailable',
      gate: 'feature_disabled',
      tool: 'memphis_system_info',
      featureFlag: 'experimental-tools',
      reason: 'flag disabled',
    });
    expect(featureDenial.remedy).toMatchObject({ kind: 'enable_feature' });
    expect(featureDenial.remedy.hint).toContain('experimental-tools');
  });

  it('surface gate returns structured denials for tier, unknown and feature gates', async () => {
    const basePolicy: SurfacePolicy = {
      ...resolveSurfacePolicy('telegram', {} as NodeJS.ProcessEnv),
      maxToolTier: 0,
      allowUnknownTools: true,
    };
    const executor = makeExecutor([
      declared('memphis_exec'),
      declared('memphis_system_info'),
      declared('memphis_unknown'),
    ]);
    const constrained = constrainToolExecutorToSurface(executor, basePolicy, 'telegram');
    expect(constrained.toolExecutor).toBeDefined();

    const tierBlocked = JSON.parse(
      await constrained.toolExecutor!.execute({
        id: 'c1',
        name: 'memphis_exec',
        arguments: {},
      }),
    ) as Record<string, unknown>;
    expect(tierBlocked).toMatchObject({
      error: 'tool blocked by surface policy',
      blocked: true,
      code: 'TOOL_DENIED',
      gate: 'tier_limit',
      tool: 'memphis_exec',
      surface: 'telegram',
      requiredTier: 2,
      maxToolTier: 0,
      remedy: { kind: 'operator_approval' },
    });
    expect(String((tierBlocked.remedy as { hint?: string }).hint)).not.toMatch(
      /raise.*max|MAX_TOOL_TIER/i,
    );

    const unknownBlocked = JSON.parse(
      await constrained.toolExecutor!.execute({
        id: 'c2',
        name: 'memphis_unknown',
        arguments: {},
      }),
    ) as Record<string, unknown>;
    expect(unknownBlocked).toMatchObject({
      error: 'tool blocked by surface policy',
      blocked: true,
      code: 'TOOL_DENIED',
      gate: 'unknown_tool',
      tool: 'memphis_unknown',
      remedy: { kind: 'none' },
    });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('surface gate reports native-only and disabled-feature tools distinctly', async () => {
    const policy = resolveSurfacePolicy('cli.chat', {
      MEMPHIS_FEATURES: '',
    } as NodeJS.ProcessEnv);
    const executor = makeExecutor([
      declared('memphis_vault_list'),
      declared('memphis_system_info'),
    ]);
    const constrained = constrainToolExecutorToSurface(executor, policy, 'cli.chat', {
      MEMPHIS_FEATURES: '',
    } as NodeJS.ProcessEnv);

    const nativeOnly = JSON.parse(
      await constrained.toolExecutor!.execute({
        id: 'c3',
        name: 'memphis_vault_list',
        arguments: {},
      }),
    ) as Record<string, unknown>;
    expect(nativeOnly).toMatchObject({
      code: 'TOOL_DENIED',
      gate: 'native_only',
      tool: 'memphis_vault_list',
      remedy: { kind: 'use_native_surface' },
    });

    const featureDisabled = JSON.parse(
      await constrained.toolExecutor!.execute({
        id: 'c4',
        name: 'memphis_system_info',
        arguments: {},
      }),
    ) as Record<string, unknown>;
    expect(featureDisabled).toMatchObject({
      code: 'TOOL_DENIED',
      gate: 'feature_disabled',
      tool: 'memphis_system_info',
      featureFlag: 'experimental-tools',
      remedy: { kind: 'enable_feature' },
    });
  });
});
