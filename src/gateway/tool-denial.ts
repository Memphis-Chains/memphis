/**
 * Structured tool denial DTO (S2.5).
 *
 * A denial names the actual gate, the tool's required tier (when known) and
 * the narrowest remedy. It never suggests raising a global tier limit as a
 * universal fix, and it never includes secrets or arbitrary exception text.
 */

import type { ToolTier } from './tool-metadata.js';

export type ToolDenialGate =
  | 'unknown_tool'
  | 'tier_limit'
  | 'surface_policy'
  | 'native_only'
  | 'policy_denied'
  | 'approval_required'
  | 'feature_disabled';

export type ToolDenialRemedyKind =
  | 'none'
  | 'operator_approval'
  | 'operator_policy_change'
  | 'use_native_surface'
  | 'enable_feature';

export interface ToolDenialRemedy {
  kind: ToolDenialRemedyKind;
  hint: string;
}

export interface ToolDenial {
  error: string;
  code: 'TOOL_DENIED';
  gate: ToolDenialGate;
  tool: string;
  surface?: string;
  requiredTier?: ToolTier;
  maxToolTier?: ToolTier;
  featureFlag?: string;
  reason: string;
  remedy: ToolDenialRemedy;
}

export interface ToolDenialInput {
  error: string;
  gate: ToolDenialGate;
  tool: string;
  surface?: string;
  requiredTier?: ToolTier;
  maxToolTier?: ToolTier;
  featureFlag?: string;
  reason: string;
}

function remedyFor(input: ToolDenialInput): ToolDenialRemedy {
  switch (input.gate) {
    case 'unknown_tool':
      return {
        kind: 'none',
        hint: 'No manifest entry or executor declares this tool; verify the name against the tool manifest instead of retrying.',
      };
    case 'tier_limit':
      if (
        typeof input.requiredTier === 'number' &&
        typeof input.maxToolTier === 'number' &&
        input.surface
      ) {
        return {
          kind: 'operator_approval',
          hint: `Surface '${input.surface}' allows up to tier ${input.maxToolTier}; ${input.tool} requires tier ${input.requiredTier}. The operator can approve this specific call or run it on an operator surface.`,
        };
      }
      return {
        kind: 'operator_approval',
        hint: 'The operator can approve this specific call or run it on an operator surface.',
      };
    case 'surface_policy':
      return {
        kind: 'none',
        hint: 'This surface does not support the tool; use a surface that advertises it.',
      };
    case 'native_only':
      return {
        kind: 'use_native_surface',
        hint: `${input.tool} is available only on the native operator surface.`,
      };
    case 'policy_denied':
      return {
        kind: 'operator_policy_change',
        hint: `Operator policy explicitly denies ${input.tool}; the operator must change that tool policy before it can run.`,
      };
    case 'approval_required':
      return {
        kind: 'operator_approval',
        hint: `The operator must approve this specific ${input.tool} call before it can run.`,
      };
    case 'feature_disabled':
      return {
        kind: 'enable_feature',
        hint: input.featureFlag
          ? `Enable feature flag '${input.featureFlag}' for this surface before calling ${input.tool}.`
          : `The feature gating ${input.tool} is disabled for this surface.`,
      };
  }
}

export function buildToolDenial(input: ToolDenialInput): ToolDenial {
  const denial: ToolDenial = {
    error: input.error,
    code: 'TOOL_DENIED',
    gate: input.gate,
    tool: input.tool,
    reason: input.reason,
    remedy: remedyFor(input),
  };
  if (input.surface !== undefined) denial.surface = input.surface;
  if (input.requiredTier !== undefined) denial.requiredTier = input.requiredTier;
  if (input.maxToolTier !== undefined) denial.maxToolTier = input.maxToolTier;
  if (input.featureFlag !== undefined) denial.featureFlag = input.featureFlag;
  return denial;
}
