/** Stable MiniMax defaults; explicit operator model selections remain authoritative. */
export const DEFAULT_MINIMAX_MODEL = 'MiniMax-M3.1-Flash';
export const MINIMAX_DEEPSEEK_MODEL = 'DeepSeek-Flash';
export const MINIMAX_CHAT_MODELS = [
  DEFAULT_MINIMAX_MODEL,
  'MiniMax-M3',
  MINIMAX_DEEPSEEK_MODEL,
] as const;

/** MiniMax's Chat Completions ID for DeepSeek V4.1 Flash (1214). */
export function isMinimaxDeepSeek(model: string): boolean {
  return /^deepseek-(?:flash|v4\.1(?:-flash(?:-1214)?)?)$/i.test(model.trim().replace(/\s+/g, '-'));
}

export function normalizeMinimaxModelId(model: string): string {
  const trimmed = model.trim();
  if (isMinimaxDeepSeek(trimmed)) return MINIMAX_DEEPSEEK_MODEL;
  // The retired Preview alias still occurs in saved operator profiles.
  return /^minimax-m3\.1-flash(?:-preview)?$/i.test(trimmed) ? DEFAULT_MINIMAX_MODEL : trimmed;
}

export const MINIMAX_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const MINIMAX_DEEPSEEK_EFFORTS = ['none', ...MINIMAX_REASONING_EFFORTS] as const;
export type MinimaxReasoningEffort = (typeof MINIMAX_DEEPSEEK_EFFORTS)[number];

// Memphis uses medium for M3.1 Flash. DeepSeek follows its API default of high.
export const DEFAULT_MINIMAX_REASONING_EFFORT: MinimaxReasoningEffort = 'medium';
export const DEFAULT_MINIMAX_MAX_COMPLETION_TOKENS = 32_768;
export const MAX_MINIMAX_COMPLETION_TOKENS = 524_288;
export const MAX_MINIMAX_DEEPSEEK_COMPLETION_TOKENS = 384 * 1024;

export function resolveMinimaxReasoningEffort(
  value: unknown,
  model = DEFAULT_MINIMAX_MODEL,
): MinimaxReasoningEffort {
  const deepSeek = isMinimaxDeepSeek(model);
  if (value === undefined) return deepSeek ? 'high' : DEFAULT_MINIMAX_REASONING_EFFORT;
  const levels = deepSeek ? MINIMAX_DEEPSEEK_EFFORTS : MINIMAX_REASONING_EFFORTS;
  const effort = levels.find((level) => level === value);
  if (effort) return effort;
  throw new Error(`MiniMax reasoning effort for ${model} must be one of ${levels.join(', ')}`);
}
