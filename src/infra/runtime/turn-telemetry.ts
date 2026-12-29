import { types } from 'node:util';

import type { RuntimeTelemetry, TokenUsage } from '../../core/types.js';
import type { ChatMessage } from '../../providers/index.js';
import { resolveModelCapabilitySnapshot } from '../../providers/model-capabilities.js';

export type TurnTelemetrySnapshot = {
  surface: string;
  provider: string;
  model: string;
  recordedAt: string;
  telemetry: RuntimeTelemetry;
};

type BuildRuntimeTelemetryInput = {
  provider: string;
  model: string;
  systemPrompt?: string;
  messages?: ChatMessage[];
  usage?: TokenUsage;
  trimmedMessages?: number;
  compactionCount?: number;
  degraded?: boolean;
  degradationReason?: string;
  /**
   * Context window the provider's account actually granted on this turn.
   * Only ever lowers the declared model capability: a provider may not widen
   * its own limit, but it may report that the account is more restrictive.
   */
  effectiveContextWindow?: number;
};

const latestTurnTelemetry = new Map<string, TurnTelemetrySnapshot>();

/**
 * Conservative prompt estimate shared by telemetry and the preflight guard.
 * Tool-heavy transcripts and JSON routinely tokenize more densely than the
 * old four-characters-per-token heuristic.
 */
export const ESTIMATED_CHARS_PER_TOKEN = 3;

function serializeMessage(message: ChatMessage): string {
  switch (message.role) {
    case 'system':
    case 'user':
      return message.content;
    case 'assistant':
      return (
        (message.tool_calls?.length
          ? `${message.content}\n${JSON.stringify(message.tool_calls)}`
          : message.content) +
        (message.reasoning_content !== undefined ? `\n${message.reasoning_content}` : '')
      );
    case 'tool':
      return `${message.tool_call_id}\n${message.content}`;
  }
}

function estimateTokensFromText(value: string): number {
  if (!value.trim()) return 0;
  return Math.ceil(value.length / ESTIMATED_CHARS_PER_TOKEN);
}

function readOwnDataProperty(usage: object, key: string): unknown {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(usage, key);
  } catch {
    return undefined;
  }
  return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value')
    ? descriptor.value
    : undefined;
}

function normalizeObservedCount(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return undefined;
  }
  return value === 0 ? 0 : value;
}

export function normalizeTokenUsage(usage?: TokenUsage): TokenUsage | undefined {
  // Reject proxies (including revoked ones) before any descriptor/prototype
  // operation; catch alone would still allow arbitrary proxy traps to run.
  if (typeof usage !== 'object' || usage === null || types.isProxy(usage) || Array.isArray(usage)) {
    return undefined;
  }
  const prototype = Object.getPrototypeOf(usage);
  if (prototype !== Object.prototype && prototype !== null) return undefined;

  const inputTokens = normalizeObservedCount(readOwnDataProperty(usage, 'inputTokens'));
  const outputTokens = normalizeObservedCount(readOwnDataProperty(usage, 'outputTokens'));
  let totalTokens = normalizeObservedCount(readOwnDataProperty(usage, 'totalTokens'));

  if (totalTokens !== undefined) {
    const contradictsKnownCounts =
      (inputTokens !== undefined && totalTokens < inputTokens) ||
      (outputTokens !== undefined && totalTokens < outputTokens) ||
      (inputTokens !== undefined &&
        outputTokens !== undefined &&
        totalTokens - inputTokens < outputTokens);
    if (contradictsKnownCounts) totalTokens = undefined;
  }

  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined;
  }

  const normalized: TokenUsage = {};
  if (inputTokens !== undefined) normalized.inputTokens = inputTokens;
  if (outputTokens !== undefined) normalized.outputTokens = outputTokens;
  if (totalTokens !== undefined) normalized.totalTokens = totalTokens;
  normalized.estimated = readOwnDataProperty(usage, 'estimated') === true;
  return normalized;
}

export function estimatePromptTokens(input: {
  systemPrompt?: string;
  messages?: ChatMessage[];
}): number {
  const parts: string[] = [];
  if (input.systemPrompt?.trim()) parts.push(input.systemPrompt);
  for (const message of input.messages ?? []) {
    parts.push(serializeMessage(message));
  }
  return estimateTokensFromText(parts.join('\n\n'));
}

export function buildRuntimeTelemetry(input: BuildRuntimeTelemetryInput): RuntimeTelemetry {
  const usage = normalizeTokenUsage(input.usage);
  const estimatedPromptTokens = estimatePromptTokens({
    systemPrompt: input.systemPrompt,
    messages: input.messages,
  });
  const capability = resolveModelCapabilitySnapshot(input.provider, input.model);
  const declaredContextWindow = capability?.contextWindowTokens;
  const accountContextWindow =
    typeof input.effectiveContextWindow === 'number' &&
    Number.isFinite(input.effectiveContextWindow) &&
    input.effectiveContextWindow > 0
      ? Math.trunc(input.effectiveContextWindow)
      : undefined;
  // The account may only narrow the window. Widening it would let a prompt
  // past a limit the upstream API still enforces.
  const contextWindowTokens =
    declaredContextWindow === undefined
      ? accountContextWindow
      : accountContextWindow === undefined
        ? declaredContextWindow
        : Math.min(declaredContextWindow, accountContextWindow);
  const remainingContextTokens =
    typeof contextWindowTokens === 'number'
      ? Math.max(0, contextWindowTokens - estimatedPromptTokens)
      : undefined;

  const trimmedMessages = Math.max(0, Math.trunc(input.trimmedMessages ?? 0));
  const compactionCount = Math.max(0, Math.trunc(input.compactionCount ?? 0));
  const recentMessages = Math.max(0, input.messages?.length ?? 0);
  const pressureRatio =
    contextWindowTokens && contextWindowTokens > 0
      ? estimatedPromptTokens / contextWindowTokens
      : 0;

  let compactionLevel: 'low' | 'medium' | 'high' = 'low';
  if (trimmedMessages > 0 || compactionCount > 0 || pressureRatio >= 0.8) {
    compactionLevel =
      pressureRatio >= 0.8 || trimmedMessages >= 8 || compactionCount > 1 ? 'high' : 'medium';
  } else if (pressureRatio >= 0.55) {
    compactionLevel = 'medium';
  }

  return {
    usage,
    contextWindowTokens,
    ...(accountContextWindow !== undefined ? { effectiveContextWindow: accountContextWindow } : {}),
    estimatedPromptTokens,
    remainingContextTokens,
    compactionPressure: {
      level: compactionLevel,
      summaryCount: compactionCount,
      trimmedMessages,
      recentMessages,
    },
    degraded: input.degraded === true,
    degradationReason: input.degradationReason,
  };
}

export function recordTurnTelemetry(input: {
  surface: string;
  provider: string;
  model: string;
  telemetry: RuntimeTelemetry;
  recordedAt?: string;
}): void {
  latestTurnTelemetry.set(input.surface, {
    surface: input.surface,
    provider: input.provider,
    model: input.model,
    recordedAt: input.recordedAt ?? new Date().toISOString(),
    telemetry: input.telemetry,
  });
}

export function snapshotTurnTelemetry(): TurnTelemetrySnapshot[] {
  return Array.from(latestTurnTelemetry.values()).sort((a, b) =>
    a.surface.localeCompare(b.surface),
  );
}

export function resetTurnTelemetryForTests(): void {
  latestTurnTelemetry.clear();
}
