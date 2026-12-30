/* eslint-disable no-restricted-syntax */
//
// Provider factory + adapters — this file is the source-of-truth for
// per-provider config keys (ANTHROPIC_API_KEY, MINIMAX_*, GLM_*,
// DEEPSEEK_*, etc.). The provider constructors translate env into
// strongly-typed config at adapter boundary, then everything else
// reads via the adapter's typed getters. Adding 30+ env-registry
// accessors purely so the source-of-truth file can call back into
// the registry is registry-bloat without consumer benefit. Keys that
// non-provider code reads (BRAVE_API_KEY etc.) still live in
// env-registry as before.
//
import { knownOllamaLimit, ollamaModelContext, recordOllamaLimit } from './ollama-context.js';
import { AppError } from '../core/errors.js';
import { createContextualLogger } from '../infra/logging/contextual.js';
import { sanitizeForJsonRequest } from '../infra/security/sanitizers.js';
import { withVaultSecret, VaultSecretUnavailableError } from '../security/vault-boundary.js';
import { AnthropicProvider } from './anthropic/adapter.js';
import {
  cancelResponseBody,
  ProbeResponseLimitError,
  readBoundedProbeBody,
} from './bounded-probe-response.js';
import { GlmProvider } from './glm/adapter.js';
import {
  DEFAULT_MINIMAX_MAX_COMPLETION_TOKENS,
  DEFAULT_MINIMAX_MODEL,
  DEFAULT_MINIMAX_REASONING_EFFORT,
  MAX_MINIMAX_COMPLETION_TOKENS,
  MAX_MINIMAX_DEEPSEEK_COMPLETION_TOKENS,
  MINIMAX_CHAT_MODELS,
  MINIMAX_DEEPSEEK_MODEL,
  normalizeMinimaxModelId,
  resolveMinimaxReasoningEffort,
  type MinimaxReasoningEffort,
} from './minimax/config.js';
import { resolveModelCapabilitySnapshot } from './model-capabilities.js';
import { OpenAICodexProvider } from './openai-codex/adapter.js';
import { ProviderHttpError } from './request-error.js';

// Module-scoped logger for silent-catch sites — provider-internal causes
// are surfaced to logs without changing the caller-facing return shape.
// Truth model: catch sites that previously discarded the error now feed
// the cause into the audit trail so operators can diagnose flakes after
// the fact.
const log = createContextualLogger({ component: 'providers/index' });

// Memphis LLM Provider System
//
// Priority chain: explicit → config → vault → Ollama fallback
// All providers implement the same interface.
// Adding a new provider = one file + register in factory.
// Provider API keys are stored in vault (vault-first).

// ═══════════════════════════════════════════
// INTERFACE
// ═══════════════════════════════════════════

export interface ChatToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  isConcurrencySafe?: boolean;
  isReadOnly?: boolean;
  isDestructive?: boolean;
  interruptBehavior?: 'block' | 'cancel';
}

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      tool_calls?: ChatToolCall[];
      /**
       * MiniMax interleaved-thinking state. This is deliberately
       * kept separate from visible content and is only replayed to MiniMax
       * during the in-memory tool loop; callers must not render or persist it.
       */
      reasoning_content?: string;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatResponse {
  content: string;
  model: string;
  provider: string;
  tokens?: {
    prompt: number;
    completion: number;
    total: number;
    estimated?: boolean;
    /**
     * Anthropic-only: tokens written to ephemeral cache on this turn.
     * Non-zero when the cache breakpoint reaches a fresh prefix.
     */
    cache_creation?: number;
    /**
     * Anthropic-only: tokens read from ephemeral cache on this turn.
     * Non-zero on turns 2+ within the 5-min TTL window if the prefix
     * is unchanged. Operator/budget telemetry uses this as the
     * "caching is working" signal.
     */
    cache_read?: number;
  };
  tool_calls?: ChatToolCall[];
  /** Hidden provider reasoning needed to continue MiniMax tool-call turns. */
  reasoning_content?: string;
  /**
   * Context window the provider's account actually grants this turn, when the
   * account is more restrictive than the model's declared capability. History
   * trimming follows this value so long sessions fail locally instead of
   * upstream. Undefined means: use the declared model capability.
   */
  effectiveContextWindow?: number;
  /**
   * Provider's reason for ending the response. OpenAI / MiniMax /
   * most OpenAI-compatible APIs return one of:
   *   - 'stop'         — model decided it was done
   *   - 'length'       — hit max_tokens (response truncated)
   *   - 'tool_calls'   — model emitted tool calls
   *   - 'content_filter' — provider blocked the output
   * Memphis surfaces 'length' to the operator so a truncated reply
   * doesn't ship as if it were complete (operator session 2026-05-05
   * caught HTML cut mid-stream because GEN_MAX_TOKENS=32768 wasn't
   * actually plumbed; this signal is the second line of defense).
   */
  finishReason?: string;
}

export interface ChatOptions {
  signal?: AbortSignal;
  rejectRedirects?: boolean;
  /** Fixed response budget for diagnostic probes only. */
  diagnosticResponseLimit?: true;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Reasoning depth for MiniMax Flash models. Only DeepSeek-Flash accepts none. */
  reasoningEffort?: MinimaxReasoningEffort;
  systemPrompt?: string;
  tools?: ChatToolDefinition[];
  /** Ollama-only tuning (ignored by other providers). */
  topP?: number;
  topK?: number;
  repeatPenalty?: number;
  numCtx?: number;
}

export interface Provider {
  name: string;
  isConfigured(): boolean;
  isAvailable(): Promise<boolean>;
  listModels(): Promise<string[]>;
  defaultModel(): string;
  chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResponse>;
}

// ═══════════════════════════════════════════
// OLLAMA (always available, local-first)
// ═══════════════════════════════════════════

function readOllamaEnvNumber(rawEnv: NodeJS.ProcessEnv, key: string): number | undefined {
  const value = rawEnv[key];
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const OLLAMA_MIN_NUM_CTX = 512;
const OLLAMA_MAX_NUM_CTX = 131_072;
const OLLAMA_MIN_CONFIGURED_NUM_PREDICT = 64;
const OLLAMA_MAX_CONFIGURED_NUM_PREDICT = 32_768;
const OLLAMA_DEFAULT_NUM_CTX = 8192;
const OLLAMA_DEFAULT_NUM_PREDICT = 4096;

function validOllamaBudget(
  value: number | undefined,
  min: number,
  max: number,
): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : undefined;
}

/**
 * Resolve Ollama generation options with this precedence:
 *   1. explicit ChatOptions from caller
 *   2. OLLAMA_* env tuning knobs
 *   3. offline-friendly defaults (low temp, bounded but generous context)
 *
 * Token budgets are bounded: context requests/config may be 512..131072
 * and configured completion ceilings 64..32768. Invalid values fall back
 * to the next valid value/default, not an upward clamp. Explicit requests
 * may narrow a valid configured ceiling; a positive explicit completion
 * request below 64 stays small. Completion never exceeds half the effective
 * context or the configured ceiling (4096 by default).
 * Other Ollama tuning knobs keep their existing behavior.
 *
 * Exported for tests.
 */
export function resolveOllamaOptions(
  opts: ChatOptions | undefined,
  rawEnv: NodeJS.ProcessEnv = process.env,
): {
  temperature: number;
  num_predict: number;
  top_p?: number;
  top_k?: number;
  repeat_penalty?: number;
  num_ctx: number;
} {
  const envTemp = readOllamaEnvNumber(rawEnv, 'OLLAMA_TEMPERATURE');
  const envTopP = readOllamaEnvNumber(rawEnv, 'OLLAMA_TOP_P');
  const envTopK = readOllamaEnvNumber(rawEnv, 'OLLAMA_TOP_K');
  const envRepeatPenalty = readOllamaEnvNumber(rawEnv, 'OLLAMA_REPEAT_PENALTY');
  const envNumCtx = validOllamaBudget(
    readOllamaEnvNumber(rawEnv, 'OLLAMA_NUM_CTX'),
    OLLAMA_MIN_NUM_CTX,
    OLLAMA_MAX_NUM_CTX,
  );
  const envNumPredict = validOllamaBudget(
    readOllamaEnvNumber(rawEnv, 'OLLAMA_NUM_PREDICT_OFFLINE'),
    OLLAMA_MIN_CONFIGURED_NUM_PREDICT,
    OLLAMA_MAX_CONFIGURED_NUM_PREDICT,
  );
  const explicitNumCtx = validOllamaBudget(opts?.numCtx, OLLAMA_MIN_NUM_CTX, OLLAMA_MAX_NUM_CTX);
  const explicitNumPredict = validOllamaBudget(opts?.maxTokens, 1, Number.MAX_SAFE_INTEGER);

  const num_ctx = Math.min(
    explicitNumCtx ?? envNumCtx ?? OLLAMA_DEFAULT_NUM_CTX,
    envNumCtx ?? OLLAMA_MAX_NUM_CTX,
  );
  const predictCeiling = envNumPredict ?? OLLAMA_DEFAULT_NUM_PREDICT;
  const num_predict = Math.min(
    explicitNumPredict ?? predictCeiling,
    predictCeiling,
    Math.floor(num_ctx / 2),
  );

  return {
    temperature: opts?.temperature ?? envTemp ?? 0.2,
    num_predict,
    top_p: opts?.topP ?? envTopP ?? 0.85,
    top_k: opts?.topK ?? envTopK,
    repeat_penalty: opts?.repeatPenalty ?? envRepeatPenalty ?? 1.15,
    num_ctx,
  };
}

export class OllamaProvider implements Provider {
  name = 'ollama';
  private baseUrl: string;
  private model: string;
  private rawEnv: NodeJS.ProcessEnv;

  constructor(opts?: { url?: string; model?: string; rawEnv?: NodeJS.ProcessEnv }) {
    this.rawEnv = opts?.rawEnv ?? process.env;
    this.baseUrl = opts?.url || this.rawEnv.OLLAMA_URL || 'http://127.0.0.1:11434';
    this.model = opts?.model || this.rawEnv.OLLAMA_MODEL || 'qwen2.5-coder:3b';
  }

  isConfigured() {
    return true;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const r = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      return r.ok;
    } catch {
      // Intentional silent catch — health probe is best-effort and runs
      // on every provider-resolution call. Logging here would spam the
      // operator's logs every time Ollama is offline (the common case).
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    try {
      const r = await fetch(`${this.baseUrl}/api/tags`);
      const d = (await r.json()) as { models?: Array<{ name: string }> };
      for (const row of d.models ?? [])
        if (typeof row.name === 'string')
          recordOllamaLimit(this.baseUrl, row.name, ollamaModelContext(row));
      return d.models?.map((m) => m.name) || [];
    } catch (e) {
      const cause = e instanceof Error ? e : new Error(String(e));
      log.warn(
        { provider: 'ollama', baseUrl: this.baseUrl, cause: cause.message },
        'ollama listModels failed; returning empty list',
      );
      return [];
    }
  }

  defaultModel() {
    return this.model;
  }

  async chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResponse> {
    const model = opts?.model || this.model;

    // Convert ChatMessage union to Ollama's message format
    const ollamaMessages = messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool' as const, content: sanitizeForJsonRequest(m.content) };
      }
      return { role: m.role, content: sanitizeForJsonRequest(m.content) };
    });

    const allMessages = opts?.systemPrompt
      ? [
          { role: 'system' as const, content: sanitizeForJsonRequest(opts.systemPrompt) },
          ...ollamaMessages,
        ]
      : ollamaMessages;

    // Build Ollama tools format from ChatToolDefinition
    const ollamaTools = opts?.tools?.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    const ollamaOptions = resolveOllamaOptions(opts, this.rawEnv);
    const limit = knownOllamaLimit(this.baseUrl, model);
    if (limit !== undefined) {
      ollamaOptions.num_ctx = Math.min(ollamaOptions.num_ctx, limit);
      ollamaOptions.num_predict = Math.min(
        ollamaOptions.num_predict,
        Math.floor(ollamaOptions.num_ctx / 2),
      );
    }
    // Drop undefineds so we don't send noise keys to Ollama.
    const optionsBody: Record<string, number> = {};
    for (const [k, v] of Object.entries(ollamaOptions)) {
      if (v !== undefined) optionsBody[k] = v;
    }

    const body: Record<string, unknown> = {
      model,
      messages: allMessages,
      stream: false,
      options: optionsBody,
    };

    // OLLAMA_KEEP_ALIVE controls how long Ollama keeps the model loaded in
    // memory after this request. Default Ollama behaviour unloads after 5
    // minutes idle, so the first message after a coffee break pays a
    // 30-60s cold-load tax. Memphis defaults to "24h" so the model stays
    // warm without operator intervention; operator can override (e.g. "0"
    // to unload immediately, "5m" for stock Ollama behaviour).
    const keepAlive = this.rawEnv.OLLAMA_KEEP_ALIVE?.trim() || '24h';
    body.keep_alive = keepAlive;

    if (ollamaTools?.length) {
      body.tools = ollamaTools;
    }

    const timeoutMs = readOllamaEnvNumber(this.rawEnv, 'OLLAMA_REQUEST_TIMEOUT_MS') ?? 300_000;
    const r = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!r.ok) throw new Error(`Ollama error: ${r.status} ${await r.text()}`);

    const data = (await r.json()) as {
      message?: {
        content: string;
        tool_calls?: Array<{
          function: { name: string; arguments: Record<string, unknown> };
        }>;
      };
      eval_count?: number;
      prompt_eval_count?: number;
    };

    // Extract tool calls from Ollama response
    const toolCalls: ChatToolCall[] | undefined = data.message?.tool_calls?.map((tc, i) => {
      let args: Record<string, unknown> = {};
      if (typeof tc.function.arguments === 'string') {
        try {
          args = JSON.parse(tc.function.arguments);
        } catch (e) {
          // Ollama returned non-JSON tool args. The caller can't recover
          // (we set args = {} so the tool gets called with no params),
          // but log the cause so it's visible if a model starts producing
          // malformed tool calls in production.
          const cause = e instanceof Error ? e : new Error(String(e));
          log.warn(
            {
              provider: 'ollama',
              tool: tc.function.name,
              cause: cause.message,
              rawArgs: tc.function.arguments,
            },
            'ollama tool_call arguments did not parse as JSON; falling back to empty args',
          );
          args = {};
        }
      } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
        args = tc.function.arguments as Record<string, unknown>;
      }
      return { id: `call_${Date.now()}_${i}`, name: tc.function.name, arguments: args };
    });

    return {
      content: data.message?.content || '',
      model,
      provider: 'ollama',
      tokens: {
        prompt: data.prompt_eval_count || 0,
        completion: data.eval_count || 0,
        total: (data.prompt_eval_count || 0) + (data.eval_count || 0),
      },
      tool_calls: toolCalls?.length ? toolCalls : undefined,
    };
  }
}

// ═══════════════════════════════════════════
// MINIMAX
// ═══════════════════════════════════════════

export const MINIMAX_M31_FLASH_MODEL = DEFAULT_MINIMAX_MODEL;
export { normalizeMinimaxModelId };
const MINIMAX_M3_RECOMMENDED_COMPLETION_TOKENS = 131_072;

function readMinimaxCompletionOverride(
  rawEnv: NodeJS.ProcessEnv,
  limit: number,
): number | undefined {
  const raw = rawEnv.MINIMAX_MAX_COMPLETION_TOKENS?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return undefined;
  return Math.min(parsed, limit);
}

function resolveMinimaxGenerationConfig(
  opts: ChatOptions | undefined,
  rawEnv: NodeJS.ProcessEnv = process.env,
  configuredEffort?: MinimaxReasoningEffort,
  model = MINIMAX_M31_FLASH_MODEL,
): {
  maxCompletionTokens: number;
  reasoningEffort: MinimaxReasoningEffort;
} {
  const deepSeek = model === MINIMAX_DEEPSEEK_MODEL;
  const limit = deepSeek ? MAX_MINIMAX_DEEPSEEK_COMPLETION_TOKENS : MAX_MINIMAX_COMPLETION_TOKENS;
  const requestedTokens =
    readMinimaxCompletionOverride(rawEnv, limit) ??
    opts?.maxTokens ??
    (deepSeek ? DEFAULT_MINIMAX_MAX_COMPLETION_TOKENS : MINIMAX_M3_RECOMMENDED_COMPLETION_TOKENS);
  // An explicit, out-of-range budget is an operator mistake. Clamping it
  // silently (0 -> 1, 524289 -> 524288) turns a typo into a different
  // request than the one that was asked for.
  if (!Number.isSafeInteger(requestedTokens) || requestedTokens < 1 || requestedTokens > limit) {
    throw new AppError(
      'VALIDATION_ERROR',
      `${model} maxTokens must be an integer from 1 to ${limit}`,
      400,
    );
  }
  // A validated DeepSeek pin cannot disable M3.1 thinking on a model switch.
  // Still validate every per-call override, including an explicit "none".
  const configured =
    configuredEffort === 'none' && !deepSeek
      ? DEFAULT_MINIMAX_REASONING_EFFORT
      : (configuredEffort ?? rawEnv.MINIMAX_REASONING_EFFORT);
  return {
    maxCompletionTokens: requestedTokens,
    reasoningEffort: resolveMinimaxReasoningEffort(opts?.reasoningEffort ?? configured, model),
  };
}

// Keep the pre-existing M3.1 helper available to callers.
export { resolveMinimaxGenerationConfig as resolveMinimaxM31GenerationConfig };

export class MinimaxProvider implements Provider {
  name = 'minimax';
  private apiKey: string;
  private model: string;
  private baseUrl: string;
  private rawEnv: NodeJS.ProcessEnv;
  private reasoningEffort?: MinimaxReasoningEffort;

  constructor(opts?: {
    apiKey?: string;
    model?: string;
    baseUrl?: string;
    rawEnv?: NodeJS.ProcessEnv;
    /** Per-provider reasoning effort; overrides the env default. */
    reasoningEffort?: MinimaxReasoningEffort;
  }) {
    this.rawEnv = { ...(opts?.rawEnv ?? process.env) };
    this.apiKey = opts?.apiKey || this.rawEnv.MINIMAX_API_KEY || '';
    this.model = normalizeMinimaxModelId(
      opts?.model || this.rawEnv.MINIMAX_MODEL || MINIMAX_M31_FLASH_MODEL,
    );
    // Validate explicit values now. The default belongs to the model selected
    // for the turn, which may differ from the provider's configured model.
    const effort = opts?.reasoningEffort ?? this.rawEnv.MINIMAX_REASONING_EFFORT;
    if (effort !== undefined)
      this.reasoningEffort = resolveMinimaxReasoningEffort(effort, this.model);
    this.baseUrl = (
      opts?.baseUrl ||
      this.rawEnv.MINIMAX_BASE_URL ||
      'https://api.minimax.io/v1'
    ).replace(/\/$/, '');
  }

  isConfigured() {
    return !!this.apiKey;
  }

  async isAvailable(): Promise<boolean> {
    return this.isConfigured();
  }

  async listModels(): Promise<string[]> {
    // Keep an explicit custom or legacy pin visible alongside the built-ins.
    return [...new Set([...MINIMAX_CHAT_MODELS, this.model])];
  }

  defaultModel() {
    return this.model;
  }

  async chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResponse> {
    const model = normalizeMinimaxModelId(opts?.model || this.model);

    // MiniMax (M2.7+ chat/completions) rejects requests that contain a
    // `system` role anywhere except the very first message — operator hit
    // `Minimax error: 400 invalid message role: system (2013)` on
    // 2026-04-29 when conversation history (rebuilt from journal/cases)
    // included a system note mid-stream. We collect every `system`
    // content (history + opts.systemPrompt), merge into a single leading
    // system message, and drop the rest. Tool/assistant/user roles are
    // preserved as-is.
    const systemPieces: string[] = [];
    const nonSystemMessages: ChatMessage[] = [];
    for (const m of messages) {
      if (m.role === 'system') {
        if (m.content) systemPieces.push(m.content);
      } else {
        nonSystemMessages.push(m);
      }
    }
    if (opts?.systemPrompt) systemPieces.unshift(opts.systemPrompt);
    const mergedSystem = systemPieces.join('\n\n').trim();

    // Convert non-system ChatMessage union to MiniMax format with tool calling support
    const mmMessages = nonSystemMessages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'tool' as const,
          tool_call_id: m.tool_call_id,
          content: sanitizeForJsonRequest(m.content),
        };
      }
      if (m.role === 'assistant') {
        const assistantMessage: Record<string, unknown> = {
          role: 'assistant' as const,
          content: m.content ? sanitizeForJsonRequest(m.content) : null,
        };
        if (m.reasoning_content) {
          assistantMessage.reasoning_content = sanitizeForJsonRequest(m.reasoning_content);
        }
        if (m.tool_calls?.length) {
          assistantMessage.tool_calls = m.tool_calls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          }));
        }
        return assistantMessage;
      }
      return { role: m.role, content: sanitizeForJsonRequest(m.content) };
    });

    const allMessages = mergedSystem
      ? [{ role: 'system' as const, content: sanitizeForJsonRequest(mergedSystem) }, ...mmMessages]
      : mmMessages;

    const mmTools = opts?.tools?.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    const body: Record<string, unknown> = { model, messages: allMessages };

    const flash = model === MINIMAX_M31_FLASH_MODEL || model === MINIMAX_DEEPSEEK_MODEL;
    if (flash) {
      const generation = resolveMinimaxGenerationConfig(
        opts,
        this.rawEnv,
        this.reasoningEffort,
        model,
      );
      body.max_completion_tokens = generation.maxCompletionTokens;
      body.reasoning_effort = generation.reasoningEffort;
      // DeepSeek-Flash uses reasoning_effort alone. Explicit adaptive thinking
      // would override "none" on MiniMax's Chat Completions endpoint.
      if (model === MINIMAX_M31_FLASH_MODEL) {
        body.reasoning_split = true;
        body.thinking = { type: 'adaptive' };
      }
    } else {
      // Legacy endpoints still consume the old OpenAI-compatible fields.
      body.temperature = opts?.temperature ?? 0.7;
      body.max_tokens = opts?.maxTokens ?? 2048;
    }

    if (mmTools?.length) {
      body.tools = mmTools;
    }

    // Context budget guard. Each tool-loop iteration calls chat again, so the
    // check has to see the complete wire history — including reasoning and
    // tool schemas — not just the turn entry. Continuation metadata is never
    // truncated and a tool result is never detached from its call, because
    // both break the model's reasoning chain; the request is refused instead.
    //
    // This is a conservative estimate (chars / 4), not a provider tokenizer
    // and not an exact quota.
    if (
      flash ||
      messages.some((m) => m.role === 'assistant' && m.reasoning_content !== undefined)
    ) {
      const contextWindowTokens =
        resolveModelCapabilitySnapshot('minimax', model)?.contextWindowTokens ?? 32_000;
      const estimatedInputTokens = Math.ceil(
        JSON.stringify({ messages: allMessages, tools: mmTools }).length / 4,
      );
      const reservedOutputTokens =
        typeof body.max_completion_tokens === 'number'
          ? body.max_completion_tokens
          : (opts?.maxTokens ?? 2048);
      if (
        !Number.isSafeInteger(reservedOutputTokens) ||
        reservedOutputTokens < 1 ||
        estimatedInputTokens + reservedOutputTokens > Math.floor(contextWindowTokens * 0.92)
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'MiniMax request exceeds the estimated context budget; reduce history or the completion limit',
          400,
          {
            model,
            estimatedInputTokens,
            reservedOutputTokens,
            contextWindowTokens,
          },
        );
      }
    }

    // M2/M2.5/M2.7 family + m2-her use the OpenAI-compatible endpoint
    // (`/chat/completions`). Legacy abab-* and pre-M2 chat surfaces use
    // the v2 endpoint. The model-id space is heterogeneous (some IDs
    // are `MiniMax-X`, others lowercase `m2-her`), so route off a
    // simple is-legacy heuristic instead of a fragile single prefix.
    const isLegacy = /^abab/i.test(model);
    const endpoint = isLegacy
      ? `${this.baseUrl}/text/chatcompletion_v2`
      : `${this.baseUrl}/chat/completions`;

    // P4 hotfix (Phase 1.4): resolve the request timeout via the env-registry
    // accessor. Before this fix, the MiniMax client had no AbortSignal at all
    // — long replies that exceeded the underlying fetch default deadline died
    // mid-stream with "timed out reading response" (operator's 2026-05-08
    // diagnostic ran into this twice in one session). Default 30 min covers
    // long reasoning sessions; operator can override per-task via env.
    const { MINIMAX_REQUEST_TIMEOUT_MS } = await import('../config/env-registry.js');
    const timeoutMs = MINIMAX_REQUEST_TIMEOUT_MS.read(this.rawEnv);

    const requestSignal = opts?.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    let r: Response;
    try {
      r = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal,
        redirect: opts?.rejectRedirects ? 'error' : 'follow',
      });
    } catch (err) {
      if (opts?.signal?.aborted) throw opts.signal.reason;
      const name = (err as { name?: string })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new Error(
          `Minimax timed out after ${timeoutMs}ms (override with MINIMAX_REQUEST_TIMEOUT_MS)`,
        );
      }
      throw err;
    }

    if (!r.ok) {
      if (opts?.diagnosticResponseLimit) cancelResponseBody(r.body);
      else await r.body?.cancel();
      throw new ProviderHttpError(r.status);
    }
    const data = (
      opts?.diagnosticResponseLimit
        ? JSON.parse(await readBoundedProbeBody(r, requestSignal))
        : await r.json()
    ) as {
      model?: string;
      choices?: Array<{
        message: {
          content: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            id: string;
            type: string;
            function: { name: string; arguments: string };
          }>;
        };
        finish_reason?: string;
      }>;
      usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };

    if (
      opts?.diagnosticResponseLimit &&
      (!data || typeof data !== 'object' || Array.isArray(data))
    ) {
      throw new ProbeResponseLimitError();
    }
    const msg = data.choices?.[0]?.message;
    const finishReason = data.choices?.[0]?.finish_reason;
    // A generation diagnostic does not use unsolicited tool calls. Do not
    // route their untrusted arguments through normal tool-call/log parsing.
    const structured = opts?.diagnosticResponseLimit ? undefined : msg?.tool_calls;
    const structuredToolCalls: ChatToolCall[] | undefined = structured?.map((tc) => {
      let args: Record<string, unknown> = {};
      if (typeof tc.function.arguments === 'string') {
        try {
          args = JSON.parse(tc.function.arguments);
        } catch (e) {
          const cause = e instanceof Error ? e : new Error(String(e));
          log.warn(
            {
              provider: 'minimax',
              tool: tc.function.name,
              cause: cause.message,
              rawArgs: tc.function.arguments,
            },
            'minimax tool_call arguments did not parse as JSON; falling back to empty args',
          );
          args = {};
        }
      } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
        args = tc.function.arguments as Record<string, unknown>;
      }
      return { id: tc.id, name: tc.function.name, arguments: args };
    });

    // MiniMax M2.7 sometimes ignores the structured tool_calls API and
    // emits its native agent-mode XML in `content` instead — operator
    // saw exactly this on Telegram 2026-04-29:
    //   <toolcall>
    //     <invoke name="memphis_exec">
    //       <parameter name="command">echo …</parameter>
    //     </invoke>
    //   </minimax:tool_call>
    // Bot rendered the XML as text, no tool ever ran. We parse the
    // inline form here when structured tool_calls are absent and merge
    // them into ChatToolCall[] so turn-runtime treats them like any
    // other call. Only triggered when the structured channel is empty —
    // a model that uses the proper API isn't affected.
    const inlineParse =
      !opts?.diagnosticResponseLimit &&
      msg?.content &&
      (!structuredToolCalls || structuredToolCalls.length === 0)
        ? parseMiniMaxInlineToolCalls(msg.content)
        : { calls: [] as ChatToolCall[], cleaned: msg?.content ?? '' };
    const toolCalls = structuredToolCalls?.length
      ? structuredToolCalls
      : inlineParse.calls.length > 0
        ? inlineParse.calls
        : undefined;

    return {
      content: inlineParse.cleaned || msg?.content || '',
      // The provider may serve a different id than the one requested (an
      // alias resolved to a GA id). Report what it actually ran.
      model: data.model || model,
      provider: 'minimax',
      tokens: data.usage
        ? {
            prompt: data.usage.prompt_tokens,
            completion: data.usage.completion_tokens,
            total: data.usage.total_tokens,
            // Cache lifetime and eligibility are provider-specific. MiniMax
            // counts cached tokens inside prompt/total, so do not add them
            // again — this is a readout, not an extra total.
            ...(data.usage.prompt_tokens_details?.cached_tokens !== undefined
              ? { cache_read: data.usage.prompt_tokens_details.cached_tokens }
              : {}),
          }
        : undefined,
      tool_calls: toolCalls?.length ? toolCalls : undefined,
      reasoning_content: msg?.reasoning_content || undefined,
      finishReason,
    };
  }
}

/**
 * Parse MiniMax M2.7 native agent-mode XML embedded in assistant content.
 * Returns the structured tool calls plus content with the XML stripped.
 *
 * MiniMax M2.7 emits the wrapper in TWO observed formats — the parser
 * accepts either:
 *
 *   1. Asymmetric form (operator-saw 2026-04-29):
 *      <toolcall>
 *        <invoke name="<tool>">
 *          <parameter name="<arg>">value</parameter>
 *        </invoke>
 *      </minimax:tool_call>
 *
 *   2. Symmetric namespaced form (operator-saw 2026-05-05):
 *      <minimax:tool_call>
 *        <invoke name="<tool>">
 *          <parameter name="<arg>">value</parameter>
 *        </invoke>
 *      </minimax:tool_call>
 *
 * The 2026-05-05 incident: bot tried to write an HTML file via
 * memphis_fs_write but emitted the symmetric form, parser only
 * recognised the asymmetric one → XML stayed as plain text in the
 * Telegram message, no file was written, operator asked "i?" twice.
 *
 * Either form's INNER `<invoke …>` block is the same. We accept any
 * combination of <toolcall> | <minimax:tool_call> as opening tag.
 */
function parseMiniMaxInlineToolCalls(content: string): {
  calls: ChatToolCall[];
  cleaned: string;
} {
  const calls: ChatToolCall[] = [];
  // Accept either <toolcall> or <minimax:tool_call> as opening; closing
  // is always </minimax:tool_call>. (We also tolerate </toolcall> for
  // future-proofing — neither MiniMax variant has emitted that, but
  // the cost is one extra alternation.)
  const blockRe = /<(?:minimax:tool_call|toolcall)>([\s\S]*?)<\/(?:minimax:tool_call|toolcall)>/gi;
  const cleaned = content.replace(blockRe, (_match, inner: string) => {
    const invokeMatch = inner.match(/<invoke\s+name="([^"]+)">([\s\S]*?)<\/invoke>/);
    if (!invokeMatch) return ''; // drop malformed block; better than echoing
    const name = invokeMatch[1];
    const paramsBlock = invokeMatch[2];
    const args: Record<string, unknown> = {};
    const paramRe = /<parameter\s+name="([^"]+)">([\s\S]*?)<\/parameter>/g;
    let pm: RegExpExecArray | null;
    while ((pm = paramRe.exec(paramsBlock)) !== null) {
      args[pm[1]] = pm[2].trim();
    }
    calls.push({
      id: `minimax_inline_${Date.now()}_${calls.length}`,
      name,
      arguments: args,
    });
    return '';
  });
  return { calls, cleaned: cleaned.trim() };
}

/**
 * Exported for tests so the parser regression surface can be pinned
 * without going through the full MiniMax HTTP path. Internal callers
 * should keep using the closure-scoped one above.
 */
export function __parseMiniMaxInlineToolCallsForTests(content: string): {
  calls: ChatToolCall[];
  cleaned: string;
} {
  return parseMiniMaxInlineToolCalls(content);
}

// ═══════════════════════════════════════════
// OPENAI-COMPATIBLE (works for OpenAI, OpenRouter, DeepSeek, any /v1/chat/completions)
// ═══════════════════════════════════════════

export class OpenAICompatibleProvider implements Provider {
  name: string;
  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private extraHeaders: Record<string, string>;

  constructor(opts: {
    name: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    extraHeaders?: Record<string, string>;
  }) {
    this.name = opts.name;
    this.baseUrl = opts.baseUrl;
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.extraHeaders = opts.extraHeaders || {};
  }

  isConfigured() {
    return !!this.apiKey;
  }
  async isAvailable() {
    return this.isConfigured();
  }
  async listModels() {
    return [this.model];
  }
  defaultModel() {
    return this.model;
  }

  async chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResponse> {
    const model = opts?.model || this.model;

    // Convert ChatMessage union to OpenAI message format
    const oaiMessages = messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'tool' as const,
          tool_call_id: m.tool_call_id,
          content: sanitizeForJsonRequest(m.content),
        };
      }
      if (m.role === 'assistant' && m.tool_calls?.length) {
        return {
          role: 'assistant' as const,
          content: sanitizeForJsonRequest(m.content),
          tool_calls: m.tool_calls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        };
      }
      return { role: m.role, content: sanitizeForJsonRequest(m.content) };
    });

    const allMessages = opts?.systemPrompt
      ? [
          { role: 'system' as const, content: sanitizeForJsonRequest(opts.systemPrompt) },
          ...oaiMessages,
        ]
      : oaiMessages;

    const oaiTools = opts?.tools?.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    const body: Record<string, unknown> = {
      model,
      messages: allMessages,
      temperature: opts?.temperature ?? 0.7,
      max_tokens: opts?.maxTokens ?? 2048,
    };

    if (oaiTools?.length) {
      body.tools = oaiTools;
    }

    const r = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
        ...this.extraHeaders,
      },
      body: JSON.stringify(body),
    });

    if (!r.ok) throw new Error(`${this.name} error: ${r.status} ${await r.text()}`);
    const data = (await r.json()) as {
      choices?: Array<{
        message: {
          content: string;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
        finish_reason?: string;
      }>;
      usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    };

    const msg = data.choices?.[0]?.message;
    const finishReason = data.choices?.[0]?.finish_reason;
    const toolCalls: ChatToolCall[] | undefined = msg?.tool_calls?.map((tc) => {
      let args: Record<string, unknown> = {};
      if (typeof tc.function.arguments === 'string') {
        try {
          args = JSON.parse(tc.function.arguments);
        } catch (e) {
          const cause = e instanceof Error ? e : new Error(String(e));
          log.warn(
            {
              provider: this.name,
              tool: tc.function.name,
              cause: cause.message,
              rawArgs: tc.function.arguments,
            },
            'tool_call arguments did not parse as JSON; falling back to empty args',
          );
          args = {};
        }
      } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
        args = tc.function.arguments as Record<string, unknown>;
      }
      return { id: tc.id, name: tc.function.name, arguments: args };
    });

    return {
      content: msg?.content || '',
      model,
      provider: this.name,
      tokens: data.usage
        ? {
            prompt: data.usage.prompt_tokens,
            completion: data.usage.completion_tokens,
            total: data.usage.total_tokens,
          }
        : undefined,
      tool_calls: toolCalls?.length ? toolCalls : undefined,
      finishReason,
    };
  }
}

// ═══════════════════════════════════════════
// VAULT RESOLUTION — provider API keys
// ═══════════════════════════════════════════

/**
 * Maps provider name to its vault reference env var and vault key name.
 * Vault-first: .env holds MINIMAX_VAULT_KEY=minimax_api_key, not the actual API key.
 */
const VAULT_KEY_MAP: Record<string, { vaultRef: string; vaultKey: string }> = {
  anthropic: { vaultRef: 'ANTHROPIC_VAULT_KEY', vaultKey: 'anthropic_api_key' },
  anthropic_oauth_secret: {
    vaultRef: 'ANTHROPIC_OAUTH_SECRET_VAULT_KEY',
    vaultKey: 'anthropic_oauth_client_secret',
  },
  minimax: { vaultRef: 'MINIMAX_VAULT_KEY', vaultKey: 'minimax_api_key' },
  deepseek: { vaultRef: 'DEEPSEEK_VAULT_KEY', vaultKey: 'deepseek_api_key' },
  glm: { vaultRef: 'GLM_VAULT_KEY', vaultKey: 'glm_api_key' },
};

/**
 * Resolves a provider's API key from vault.
 *
 * Checks *VAULT_KEY env var (e.g., MINIMAX_VAULT_KEY). If set, reads the
 * actual key from vault using the referenced key name.
 *
 * Returns undefined if no vault reference is set or vault read fails.
 */
export function resolveProviderVaultKey(
  provider: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const mapping = VAULT_KEY_MAP[provider];
  if (!mapping) return undefined;

  const vaultRef = rawEnv[mapping.vaultRef]?.trim();
  if (!vaultRef) return undefined;

  try {
    return withVaultSecret(
      vaultRef,
      { surface: 'system', command: 'resolve-provider-vault-key' },
      (plaintext) => plaintext,
      rawEnv,
    );
  } catch (error) {
    // Missing entries are a normal unconfigured state; decryption/integrity
    // failures surface a fixed classification without the secret.
    if (
      !(error instanceof VaultSecretUnavailableError && error.errorCode === 'VAULT_ENTRY_NOT_FOUND')
    ) {
      log.warn(
        { vaultKey: vaultRef, reason: 'vault_read_failed' },
        'provider vault key lookup did not return plaintext',
      );
    }
    return undefined;
  }
}

const PLAINTEXT_KEY_MAP: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  minimax: 'MINIMAX_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  glm: 'GLM_API_KEY',
};

export interface ProviderCredentialReference {
  provider: string;
  vaultRefEnv: string;
  defaultVaultKey: string;
  vaultKey: string | null;
  plaintextEnv: string;
}

/**
 * Configuration-level reference metadata for a credential-bearing provider.
 * Never returns or decrypts the credential value.
 */
export function getProviderCredentialReference(
  provider: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): ProviderCredentialReference | undefined {
  const mapping = VAULT_KEY_MAP[provider];
  const plaintextEnv = PLAINTEXT_KEY_MAP[provider];
  if (!mapping || !plaintextEnv) return undefined;
  const vaultKey = rawEnv[mapping.vaultRef]?.trim() || null;
  return {
    provider,
    vaultRefEnv: mapping.vaultRef,
    defaultVaultKey: mapping.vaultKey,
    vaultKey,
    plaintextEnv,
  };
}

/**
 * Resolves provider API key with vault-first priority.
 *
 * Priority:
 *  1. If *VAULT_KEY env var is set → resolve from vault (e.g., MINIMAX_VAULT_KEY=minimax_api_key → vault)
 *  2. Else if *API_KEY env var is set → use plaintext (e.g., MINIMAX_API_KEY)
 *  3. Otherwise → undefined
 */
export type ProviderKeyResolution =
  | { source: 'vault'; key: string }
  | { source: 'plaintext'; key: string }
  | {
      source: 'none';
      reason:
        | 'vault_not_configured'
        | 'vault_not_found'
        | 'vault_error'
        | 'plaintext_not_configured';
    }
  | { source: 'conflict'; vaultError: string; plaintextKey: string };

/**
 * Resolves provider API key with vault-first priority and conflict detection.
 *
 * Priority:
 *  1. Vault reference (*VAULT_KEY) set + entry found → 'vault'
 *  2. Vault reference set + entry NOT found + plaintext exists → 'conflict' (security issue)
 *  3. Vault reference set + entry NOT found + no plaintext → 'none' (loud skip)
 *  4. No vault reference + plaintext exists → 'plaintext' (fallback)
 *  5. Neither set → 'none'
 */
export function resolveProviderKeyResult(
  provider: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): ProviderKeyResolution {
  const mapping = VAULT_KEY_MAP[provider];
  if (!mapping) return { source: 'none', reason: 'vault_not_configured' };

  const vaultRef = rawEnv[mapping.vaultRef]?.trim();

  if (vaultRef) {
    try {
      const key = withVaultSecret(
        vaultRef,
        { surface: 'system', command: 'resolve-provider-vault-key' },
        (plaintext) => plaintext,
        rawEnv,
      );
      return { source: 'vault', key };
    } catch (error) {
      const missing =
        error instanceof VaultSecretUnavailableError && error.errorCode === 'VAULT_ENTRY_NOT_FOUND';
      // Vault ref set but entry missing — check for plaintext conflict
      const plaintextValue = rawEnv[PLAINTEXT_KEY_MAP[provider]];
      if (plaintextValue?.trim()) {
        return {
          source: 'conflict',
          vaultError: missing
            ? `entry '${vaultRef}' not found in vault`
            : 'Vault credential could not be read',
          plaintextKey: plaintextValue,
        };
      }
      return { source: 'none', reason: missing ? 'vault_not_found' : 'vault_error' };
    }
  }

  // No vault ref — fallback to plaintext
  const plaintextValue = rawEnv[PLAINTEXT_KEY_MAP[provider]];
  if (plaintextValue?.trim()) {
    return { source: 'plaintext', key: plaintextValue.trim() };
  }

  return { source: 'none', reason: 'plaintext_not_configured' };
}

export function resolveProviderKey(
  provider: string,
  rawEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const result = resolveProviderKeyResult(provider, rawEnv);
  return result.source === 'vault' || result.source === 'plaintext' ? result.key : undefined;
}

// ═══════════════════════════════════════════
// FACTORY — resolves provider by priority
// ═══════════════════════════════════════════

export interface ProviderConfig {
  providers: Array<{
    name: string;
    type: 'ollama' | 'anthropic' | 'openai' | 'minimax' | 'deepseek' | 'glm' | 'openai-compatible';
    priority: number;
    url?: string;
    apiKey?: string;
    model?: string;
    extraHeaders?: Record<string, string>;
  }>;
}

export function createProvider(cfg: ProviderConfig['providers'][0]): Provider {
  switch (cfg.type) {
    case 'openai':
      return new OpenAICodexProvider({ model: cfg.model });
    case 'ollama':
      return new OllamaProvider({ url: cfg.url, model: cfg.model });
    case 'anthropic':
      return new AnthropicProvider({
        apiKey: cfg.apiKey,
        model: cfg.model,
        baseUrl: cfg.url,
        oauthClientId: process.env.ANTHROPIC_OAUTH_CLIENT_ID,
        oauthClientSecret: process.env.ANTHROPIC_OAUTH_CLIENT_SECRET,
        oauthTokenUrl: process.env.ANTHROPIC_OAUTH_TOKEN_URL,
      });
    case 'minimax':
      return new MinimaxProvider({ apiKey: cfg.apiKey, model: cfg.model });
    case 'deepseek':
      return new OpenAICompatibleProvider({
        name: 'deepseek',
        baseUrl: cfg.url || 'https://api.deepseek.com',
        apiKey: cfg.apiKey || '',
        model: cfg.model || 'deepseek-chat',
      });
    case 'glm':
      return new GlmProvider({ apiKey: cfg.apiKey, model: cfg.model, baseUrl: cfg.url });
    case 'openai-compatible':
      return new OpenAICompatibleProvider({
        name: cfg.name,
        baseUrl: cfg.url || 'https://api.openai.com/v1',
        apiKey: cfg.apiKey || '',
        model: cfg.model || 'gpt-4o',
        extraHeaders: cfg.extraHeaders,
      });
    default:
      throw new Error(`Unknown provider type: ${cfg.type}`);
  }
}

/**
 * Resolve best available provider from config
 */
export async function resolveProvider(config: ProviderConfig): Promise<Provider> {
  const sorted = [...config.providers].sort((a, b) => a.priority - b.priority);

  for (const cfg of sorted) {
    try {
      const provider = createProvider(cfg);
      if (provider.isConfigured() && (await provider.isAvailable())) {
        return provider;
      }
    } catch (e) {
      const cause = e instanceof Error ? e : new Error(String(e));
      // When NONE of the configured providers can be created/resolved,
      // the operator sees the Ollama fallback at the bottom of this
      // function and wonders "why didn't my MiniMax provider work?".
      // Logging each skip names the per-provider cause.
      log.warn(
        { providerName: cfg.name, providerType: cfg.type, cause: cause.message },
        'provider construction or availability check threw; skipping in fallback chain',
      );
      continue;
    }
  }

  // Ultimate fallback: Ollama with defaults
  return new OllamaProvider();
}

/**
 * Default config (Ollama primary, DeepSeek/Minimax/GLM fallback via vault-first + plaintext fallback)
 *
 * Provider API keys: vault-first via *VAULT_KEY, with plaintext *API_KEY as fallback.
 * Priority: if *VAULT_KEY is set, resolves from vault; otherwise uses *API_KEY directly.
 */
export function defaultProviderConfig(): ProviderConfig {
  const providers: ProviderConfig['providers'] = [
    { name: 'ollama', type: 'ollama', priority: 1, model: 'qwen2.5-coder:3b' },
  ];

  if (process.env.OPENAI_AUTH_MODE === 'codex' || process.env.DEFAULT_PROVIDER === 'openai') {
    providers.push({
      name: 'openai',
      type: 'openai',
      priority: 2,
      model: process.env.OPENAI_MODEL,
    });
  }

  // Anthropic — resolved from vault via ANTHROPIC_VAULT_KEY, fallback to plaintext ANTHROPIC_API_KEY
  const anthropicKey = resolveProviderKey('anthropic');
  if (anthropicKey) {
    providers.push({
      name: 'anthropic',
      type: 'anthropic',
      priority: 2,
      apiKey: anthropicKey,
      model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
    });
  }

  // DeepSeek — resolved from vault via DEEPSEEK_VAULT_KEY, fallback to plaintext DEEPSEEK_API_KEY
  const deepseekKey = resolveProviderKey('deepseek');
  if (deepseekKey) {
    providers.push({
      name: 'deepseek',
      type: 'deepseek',
      priority: 3,
      apiKey: deepseekKey,
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    });
  }

  // MiniMax — resolved from vault via MINIMAX_VAULT_KEY, fallback to plaintext MINIMAX_API_KEY
  const minimaxKey = resolveProviderKey('minimax');
  if (minimaxKey) {
    providers.push({
      name: 'minimax',
      type: 'minimax',
      priority: 4,
      apiKey: minimaxKey,
      model: process.env.MINIMAX_MODEL || 'MiniMax-M3.1-Flash',
    });
  }

  // GLM — resolved from vault via GLM_VAULT_KEY, fallback to plaintext GLM_API_KEY
  // Can be disabled by setting GLM_ENABLED=false in .env
  if (process.env.GLM_ENABLED !== 'false') {
    const glmKey = resolveProviderKey('glm');
    if (glmKey) {
      providers.push({
        name: 'glm',
        type: 'glm',
        priority: 5,
        apiKey: glmKey,
        model: process.env.GLM_MODEL || 'glm-4-flash',
      });
    }
  }

  return { providers };
}
