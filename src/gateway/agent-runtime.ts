import type { LoopLimits, LoopState, LlmClient, ToolExecutor } from './chat-types.js';
import { LOOP_LIMITS } from './loop-limits.js';
import { resolveRuntimeEnvironment } from './runtime-environment.js';
import {
  buildSystemPrompt as buildMemphisSystemPrompt,
  buildCognitiveContextFragment,
  buildRecalledMemoryFragment,
} from './system-prompt.js';
import { executeToolCalls, type ToolExecutionResult } from './tool-orchestration.js';
import type { ToolTier } from './tool-registry.js';
import { LOG_LEVEL } from '../config/env-registry.js';
import { getDataDir } from '../config/paths.js';
import { AppError } from '../core/errors.js';
import { classifyToolResult } from '../core/failure-classification.js';
import type { TokenUsage } from '../core/types.js';
import { resolveAgentProfile } from '../infra/agent-profile.js';
import { createPinoLogger } from '../infra/logging/pino.js';
import {
  detectConfabulation,
  recordConfabulationEvent,
  type ToolResultSnapshot,
} from '../infra/observability/confabulation-detector.js';
import { classifyToolOutput, instrument } from '../infra/observability/instrument.js';
import { resolveInstallRoot } from '../infra/runtime/install-root.js';
import { appendBlock, getChainAdapterStatus } from '../infra/storage/chain-adapter.js';
import {
  NapiChainAdapter,
  type SoulLoopAction,
  type SoulLoopLimits,
  type SoulLoopState,
  type SoulLoopStepResult,
} from '../infra/storage/rust-chain-adapter.js';
import { getRustEmbedAdapterStatus } from '../infra/storage/rust-embed-adapter.js';
import { buildInstalledSkillsPromptFragment } from '../modules/skills/runtime.js';
import type { ChatMessage, ChatOptions } from '../providers/index.js';
import {
  buildSoulBootPrompt,
  buildSoulManifestFragment,
  buildSoulMemoryFragment,
} from '../soul/boot.js';
import { ensureSoulManifest, getCognitiveMode } from '../soul/manifest.js';
import { isSoulMemoryEmpty, loadSoulMemory } from '../soul/memory.js';

// Sprint D Phase 1 (PR #428): switched from raw `process.env.LOG_LEVEL ?? 'info'`
// to the centralised env-registry accessor so all readers share one fallback
// chain. See `src/config/env-registry.ts` for the full registered set.
const log = createPinoLogger({ level: LOG_LEVEL.read(process.env) });

export const DEFAULT_LOOP_LIMITS: LoopLimits = { ...LOOP_LIMITS };

let rustLoopAdapter: NapiChainAdapter | null = null;
let rustLoopChecked = false;

function getRustLoopAdapter(): NapiChainAdapter | null {
  if (rustLoopChecked) return rustLoopAdapter;

  // Sprint 1.2 (D1) — flip the gate AFTER assigning the result so a
  // future async-ified probe (NAPI load could become async) can't see
  // checked=true while adapter is still null. Keeps the synchronous
  // contract intact today; hardens against drift.
  // Sprint 2.4 — capture the probe error at warn level so triage can
  // distinguish "Rust loop disabled by operator" from "Rust loop
  // crashed during boot probe" without re-running the probe manually.
  let adapter: NapiChainAdapter | null = null;
  try {
    adapter = new NapiChainAdapter();
    adapter.soulLoopStep(
      { steps: 0, tool_calls: 0, wait_ms: 0, errors: 0, completed: false, halt_reason: null },
      { type: 'complete', data: { summary: 'probe' } },
    );
    log.info('rust loop engine connected');
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'rust loop engine probe failed — using TypeScript fallback (perf regression possible)',
    );
    adapter = null;
  }
  rustLoopAdapter = adapter;
  rustLoopChecked = true;
  return rustLoopAdapter;
}

function applyLoopStep(
  state: LoopState,
  action: SoulLoopAction,
  limits: LoopLimits,
): { applied: boolean; reason?: string; state: LoopState } {
  const rustAdapter = getRustLoopAdapter();

  if (rustAdapter) {
    try {
      const result: SoulLoopStepResult = rustAdapter.soulLoopStep(
        state as SoulLoopState,
        action,
        limits as SoulLoopLimits,
      );
      return { applied: result.applied, reason: result.reason, state: result.state };
    } catch (err) {
      log.warn({ err }, 'rust loop step failed — falling back to TS');
    }
  }

  const nextState = { ...state };
  nextState.steps += 1;

  if (nextState.steps > limits.max_steps) {
    nextState.halt_reason = 'max_steps_exceeded';
    return { applied: false, reason: 'max_steps_exceeded', state: nextState };
  }

  if (action.type === 'tool_call') {
    nextState.tool_calls += 1;
    if (nextState.tool_calls > limits.max_tool_calls) {
      nextState.halt_reason = 'max_tool_calls_exceeded';
      return { applied: false, reason: 'max_tool_calls_exceeded', state: nextState };
    }
  } else if (action.type === 'error') {
    nextState.errors += 1;
    if (nextState.errors > limits.max_errors) {
      nextState.halt_reason = 'max_errors_exceeded';
      return { applied: false, reason: 'max_errors_exceeded', state: nextState };
    }
    if (action.data.recoverable === false) {
      nextState.completed = true;
      nextState.halt_reason = 'non_recoverable_error';
    }
  } else if (action.type === 'complete') {
    nextState.completed = true;
  }

  return { applied: true, state: nextState };
}

async function auditLlmCall(provider: string, toolCallCount: number): Promise<void> {
  try {
    await appendBlock('system', {
      type: 'tool_call',
      content: `LLM call via ${provider}`,
      tags: ['audit', 'llm-call'],
      source: 'gateway',
      provider,
      tool_calls_returned: toolCallCount,
      timestamp: new Date().toISOString(),
    });
  } catch {
    // Best-effort audit only.
  }
}

export function newLoopState(): LoopState {
  return { steps: 0, tool_calls: 0, wait_ms: 0, errors: 0, completed: false, halt_reason: null };
}

export type AgentPromptOptions = {
  availableTools?: string[];
  cognitiveContext?: string;
  recalledMemory?: Array<{ content: string; score: number }>;
  rawEnv?: NodeJS.ProcessEnv;
  /**
   * Active surface label (e.g. 'telegram', 'http.chat', 'cli.chat',
   * 'mcp'). Forwarded to `<capabilities>` so the LLM can self-explain
   * "I'm on telegram tier 1" rather than confabulating about tools the
   * surface policy stripped from its list.
   */
  surface?: string;
  /**
   * Effective `maxToolTier` for the active surface (resolved by
   * `surface-policy.ts`). Forwarded to `<capabilities>` so the LLM
   * sees WHY some tier-2 tools are missing from `availableTools`.
   */
  maxToolTier?: ToolTier;
  /** Provider selected for this turn by the gateway/cascade. */
  providerLabel?: string;
  /** Model selected for this turn by the gateway/cascade. */
  modelLabel?: string;
};

export function buildRuntimeSystemPrompt(options: AgentPromptOptions = {}): string {
  const rawEnv = options.rawEnv ?? process.env;
  const resolvedProfile = resolveAgentProfile(rawEnv);
  const rustBridgeActive =
    getChainAdapterStatus(rawEnv).rustBridgeLoaded ||
    getRustEmbedAdapterStatus(rawEnv).embedApiAvailable;

  // Soul system: inject manifest + memory (or boot prompt) before base prompt
  const soulParts: string[] = [];
  try {
    const manifest = ensureSoulManifest(rawEnv);
    soulParts.push(buildSoulManifestFragment(manifest));

    const soulMemory = loadSoulMemory(rawEnv);
    if (soulMemory && !isSoulMemoryEmpty(soulMemory)) {
      soulParts.push(buildSoulMemoryFragment(soulMemory));
    } else {
      soulParts.push(buildSoulBootPrompt(manifest));
    }
  } catch {
    // Soul system is best-effort; don't break the runtime if files are corrupted
  }

  const cognitiveMode = getCognitiveMode(rawEnv);

  // Resolve install root + data dir per turn so the system prompt
  // renders operator-accurate paths. Legacy prompt hardcoded
  // `/home/memphis_ai_brain_on_chain/memphis/` which was tied to a
  // specific host; current operators on different machines (or the
  // npm-installed CLI) never had that path.
  const installRoot = (() => {
    try {
      return resolveInstallRoot({ rawEnv });
    } catch {
      // No install root discoverable — leave undefined so the prompt
      // renders a neutral placeholder rather than a stale path.
      return undefined;
    }
  })();
  const dataDir = getDataDir(rawEnv);

  const base = buildMemphisSystemPrompt({
    rustBridgeActive,
    availableTools: options.availableTools ?? [],
    safeMode: (rawEnv.MEMPHIS_SAFE_MODE ?? '').toLowerCase() === 'true',
    strictMode: (rawEnv.RUST_CHAIN_REQUIRE_SIGNATURES ?? '').toLowerCase() === 'true',
    agentName: resolvedProfile.profile.agentName,
    ownerName: resolvedProfile.profile.ownerName,
    activeCognitiveMode: cognitiveMode,
    installRoot,
    dataDir,
    surface: options.surface,
    maxToolTier: options.maxToolTier,
    providerLabel: options.providerLabel,
    modelLabel: options.modelLabel,
    runtimeEnvironment: resolveRuntimeEnvironment(rawEnv),
  });

  const soulBlock = soulParts.length > 0 ? soulParts.join('\n\n') : '';
  const skillBlock = buildInstalledSkillsPromptFragment(rawEnv);
  const full = [soulBlock, skillBlock, base].filter(Boolean).join('\n\n');

  const fragments = [
    options.recalledMemory?.length ? buildRecalledMemoryFragment(options.recalledMemory) : '',
    options.cognitiveContext ? buildCognitiveContextFragment(options.cognitiveContext) : '',
  ].filter(Boolean);

  return fragments.length > 0 ? `${full}\n\n${fragments.join('\n\n')}` : full;
}

// This set is populated only by the executor, never from assistant history.
// An acknowledgement supports a claim about this operation, not about the
// user's entire objective. The worker verifies that separately.
export function completedToolNames(results: ToolExecutionResult[]): string[] {
  const names = new Set<string>();
  for (const { call, output, error } of results) {
    if (error) continue;
    const verdict = classifyToolResult(output);
    const p = verdict.payload;
    if (
      verdict.classification !== 'success' ||
      !p ||
      p.success === false ||
      p.dryRun === true ||
      p.dry_run === true ||
      p.executed === false ||
      p.applied === false ||
      p.verified === false ||
      p.denied === true ||
      p.cancelled === true ||
      p.pending === true ||
      p.aborted === true
    )
      continue;
    if (
      typeof p.status === 'string' &&
      [
        'pending',
        'queued',
        'rejected',
        'refused',
        'denied',
        'failed',
        'cancelled',
        'draft',
        'blocked',
        'skipped',
        'unknown',
      ].includes(p.status.trim().toLowerCase())
    )
      continue;
    if (call.arguments.dryRun === true || call.arguments.dry_run === true) continue;
    if (
      p.ok !== true &&
      p.success !== true &&
      p.executed !== true &&
      p.applied !== true &&
      !(Number.isInteger(p.index) && typeof p.hash === 'string' && p.hash.length > 0)
    )
      continue;
    names.add(call.name);
    if (call.name === 'memphis_lr_dashboard' && call.arguments.action === 'add_entry')
      names.add('memphis_lr_dashboard:add_entry');
  }
  return [...names];
}

export type AgentLoopResult = {
  completedTools?: string[];
  reply: string;
  messages: ChatMessage[];
  haltReason?: string;
  usage?: TokenUsage;
  /**
   * Provider-reported reason the response ended. Forwarded from the
   * final ChatResponse on the loop. Memphis uses this to surface
   * truncation warnings — when the value is `length`, the LLM hit
   * `max_tokens` and the reply is incomplete; turn-runtime appends
   * a `[response truncated]` note so the operator doesn't ship a
   * partial answer thinking it's complete.
   */
  finishReason?: string;
  /**
   * Smallest context window the provider reported across this loop's calls.
   * An account may grant less than the model's declared capability, and
   * turn-runtime uses this to trim history on subsequent turns instead of
   * waiting for an upstream rejection.
   */
  effectiveContextWindow?: number;
};

/**
 * The "do NOT claim success" summary the agent is handed before its next
 * turn.
 *
 * It is built from the shared classifier (`src/core/failure-classification.ts`),
 * so a failure the runtime can see is a failure the agent hears about.
 * Before that, the summary was built from the envelope only, and 134 real
 * failures on the live corpus — a node crash, a shell syntax error, a Python
 * traceback — never reached the model that had just caused them.
 *
 * The reason names the exit code when the envelope carries no error of its
 * own: `exit 127 (command not found)` and `exit 124 (timeout)` are failures
 * with an empty stderr, and without the code they are invisible.
 *
 * Returns `undefined` when nothing failed, so the caller does not push an
 * empty "errors" message into the model's context.
 */
export function buildToolErrorSummary(results: ToolExecutionResult[]): string | undefined {
  const failures = results.filter((tr) => classifyToolOutput(tr.output) === 'error');
  if (failures.length === 0) return undefined;

  return failures
    .map((tr) => {
      let reason = classifyToolResult(tr.output).reason ?? '';
      if (reason.length === 0) {
        try {
          const parsed = JSON.parse(tr.output) as Record<string, unknown>;
          const errVal = parsed.error ?? parsed.reason ?? parsed.message;
          if (typeof errVal === 'string') {
            reason = errVal;
          } else if (errVal !== undefined) {
            reason = JSON.stringify(errVal);
          } else {
            reason = tr.output.slice(0, 200);
          }
        } catch {
          reason = tr.output.slice(0, 200);
        }
      }
      return `- ${tr.call.name}: ${(reason || 'unspecified error').slice(0, 200)}`;
    })
    .join('\n');
}

function mergeTokenUsage(
  current: TokenUsage | undefined,
  next: TokenUsage | undefined,
): TokenUsage | undefined {
  if (!current) return next;
  if (!next) return current;

  const currentTotal =
    typeof current.totalTokens === 'number'
      ? current.totalTokens
      : (current.inputTokens ?? 0) + (current.outputTokens ?? 0);
  const nextTotal =
    typeof next.totalTokens === 'number'
      ? next.totalTokens
      : (next.inputTokens ?? 0) + (next.outputTokens ?? 0);

  const inputTokens =
    (typeof current.inputTokens === 'number' ? current.inputTokens : 0) +
    (typeof next.inputTokens === 'number' ? next.inputTokens : 0);
  const outputTokens =
    (typeof current.outputTokens === 'number' ? current.outputTokens : 0) +
    (typeof next.outputTokens === 'number' ? next.outputTokens : 0);
  const totalTokens = currentTotal + nextTotal;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    estimated: current.estimated === true || next.estimated === true,
  };
}

/**
 * Does this text claim that the work is finished?
 *
 * A turn that was halted by a budget limit did NOT finish its work, so
 * a completion claim inside it is false by construction. That claim is
 * dropped before the reply reaches the operator
 * (`telegram-interactive-agent.test.ts` protects that contract).
 *
 * Every other part of what the model said — what it found, what it
 * measured — is kept: the operator asked a question and that is the
 * answer, not a placeholder.
 */
export function claimsCompletion(text: string): boolean {
  return /\b(?:complete|completed|done|finished|all set|all good|zrobione|gotowe|skończone|wykonane)\b/i.test(
    text,
  );
}

export async function runAgentLoop(options: {
  systemPrompt: string;
  messages: ChatMessage[];
  llm: LlmClient;
  toolExecutor?: ToolExecutor;
  loopLimits?: LoopLimits;
  /**
   * Per-turn generation tuning override (cognitive mode dispatch).
   * Forwarded to every llm.complete call so it works for both
   * construction-time-tuned providers (options.provider branch in
   * resolveLlm) and externally-supplied LlmClient instances
   * (options.llm branch — fixes Codex P1 on PR #81).
   */
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ChatOptions['reasoningEffort'];
  /** Optional deadline for a single provider call, used by interactive surfaces. */
  providerTimeoutMs?: number;
  /** Stop starting new work once this interactive turn has used its time budget. */
  turnTimeoutMs?: number;
  /**
   * Originating channel surface (telegram | http | cli | mcp | …),
   * forwarded to confabulation events so operators can see WHICH channel
   * produced bad assistant claims. Optional; omitted callers land under
   * 'unknown' in the recorded span.
   */
  surface?: string;
}): Promise<AgentLoopResult> {
  const toolExecutor = options.toolExecutor;
  const tools = toolExecutor?.listTools() ?? [];
  const limits = options.loopLimits ?? DEFAULT_LOOP_LIMITS;
  let state = newLoopState();
  let usage: TokenUsage | undefined;
  let effectiveContextWindow: number | undefined;

  const completedTools = new Set<string>();
  const workingMessages = [...options.messages];
  const deadline =
    options.turnTimeoutMs === undefined ? undefined : Date.now() + options.turnTimeoutMs;
  const stopForDeadline = (): AgentLoopResult => {
    const reply =
      'Zatrzymałem tę odpowiedź po upływie czasu. Część działań mogła już zostać wykonana; nie zakładam, że zadanie jest skończone. Poproś mnie o sprawdzenie i kontynuację.';
    workingMessages.push({ role: 'assistant', content: reply });
    return {
      reply,
      completedTools: [...completedTools],
      messages: workingMessages,
      haltReason: 'turn_deadline_exceeded',
      usage,
    };
  };
  // Sprint 0.2: snapshot of the most recent tool results, used by the
  // confabulation detector to compare the model's eventual claim against
  // tool reality. Reset on each new tool batch so we always check
  // freshest evidence.
  let lastToolResults: ToolResultSnapshot[] = [];

  for (;;) {
    const remaining = deadline === undefined ? undefined : deadline - Date.now();
    if (remaining !== undefined && remaining <= 0) return stopForDeadline();
    const request = {
      system: options.systemPrompt,
      messages: workingMessages,
      tools: tools.length > 0 ? tools : undefined,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      reasoningEffort: options.reasoningEffort,
    };
    let response: Awaited<ReturnType<LlmClient['complete']>>;
    const waitMs =
      remaining === undefined
        ? options.providerTimeoutMs
        : Math.min(remaining, options.providerTimeoutMs ?? remaining);
    if (waitMs !== undefined) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let turnDeadlineReached = false;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            turnDeadlineReached = remaining !== undefined && waitMs === remaining;
            reject(
              new AppError(
                'PROVIDER_TIMEOUT',
                'Dostawca odpowiedzi nie odpowiedział w wyznaczonym czasie. Część działań mogła już zostać wykonana; sprawdź je przed ponowieniem.',
                504,
              ),
            );
            controller.abort();
          }, waitMs);
        });
        response = await Promise.race([
          options.llm.complete({ ...request, signal: controller.signal }),
          timeout,
        ]);
      } catch (error) {
        if (turnDeadlineReached) return stopForDeadline();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    } else {
      response = await options.llm.complete(request);
    }
    usage = mergeTokenUsage(usage, response.usage);
    if (
      typeof response.effectiveContextWindow === 'number' &&
      Number.isFinite(response.effectiveContextWindow) &&
      response.effectiveContextWindow > 0
    ) {
      effectiveContextWindow =
        effectiveContextWindow === undefined
          ? response.effectiveContextWindow
          : Math.min(effectiveContextWindow, response.effectiveContextWindow);
    }

    void auditLlmCall('provider', response.tool_calls?.length ?? 0);

    if (!response.tool_calls?.length) {
      // Final reply path. If we have tool evidence from a prior iteration,
      // run the confabulation detector against the model's claim. Detector
      // is best-effort: any error here must NOT break the turn — record &
      // continue.
      if (lastToolResults.length > 0 && response.content) {
        try {
          const event = detectConfabulation(lastToolResults, response.content);
          if (event) {
            log.warn(
              {
                rule: event.rule,
                tool: event.toolName,
                surface: options.surface ?? 'unknown',
                evidence: event.evidence.slice(0, 100),
                suggestion: event.suggestion,
              },
              'confabulation detected',
            );
            recordConfabulationEvent(event, undefined, options.surface);
          }
        } catch (err) {
          log.warn({ err }, 'confabulation detector error — continuing');
        }
      }
      workingMessages.push({
        role: 'assistant',
        content: response.content,
        ...(response.reasoning_content !== undefined
          ? { reasoning_content: response.reasoning_content }
          : {}),
      });
      return {
        reply: response.content,
        completedTools: [...completedTools],
        messages: workingMessages,
        usage,
        finishReason: response.finishReason,
      };
    }

    // A provider may finish just as the total budget expires. Do not start
    // the newly proposed tools after the deadline.
    if (deadline !== undefined && Date.now() >= deadline) return stopForDeadline();

    workingMessages.push({
      role: 'assistant',
      content: response.content,
      tool_calls: response.tool_calls,
      reasoning_content: response.reasoning_content,
    });

    let halted = false;

    const acceptedToolCalls = [];
    for (const toolCall of response.tool_calls) {
      const step = applyLoopStep(
        state,
        { type: 'tool_call', data: { tool: toolCall.name } },
        limits,
      );
      state = step.state;

      if (!step.applied) {
        log.warn({ reason: step.reason, tool: toolCall.name, state }, 'loop limit hit');
        halted = true;
        break;
      }
      acceptedToolCalls.push(toolCall);
    }

    const toolResults = await executeToolCalls(
      acceptedToolCalls,
      tools,
      async (toolCall) => {
        if (!toolExecutor) {
          return JSON.stringify({ error: 'no tool executor configured' });
        }
        return instrument(
          'tool.call',
          {
            'tool.name': toolCall.name,
            'tool.id': toolCall.id,
          },
          () => toolExecutor.execute(toolCall),
          {
            postAttributes: (output) => {
              const out = output as string;
              return {
                'tool.output.shape': classifyToolOutput(out),
                'tool.output.length': out.length,
              };
            },
            statusFromResult: (output) =>
              classifyToolOutput(output as string) === 'error' ? 'error' : undefined,
            errorMessageFromResult: (output) => {
              const out = output as string;
              return out.length > 256 ? `${out.slice(0, 253)}...` : out;
            },
          },
        );
      },
      toolExecutor?.maxParallel ?? 4,
    );

    // Sprint 0.2: capture this batch's tool outputs for the
    // confabulation detector to inspect on the next assistant claim.
    for (const name of completedToolNames(toolResults)) completedTools.add(name);
    lastToolResults = toolResults.map((tr) => ({
      name: tr.call.name,
      output: tr.output,
    }));

    // Sprint 1.3: pre-emit a system-role hint summarising any tool
    // failures so the LLM cannot fall back on "udało się"-style
    // confabulation when the result message it just received is
    // semantically `{ error: ... }` / `{ ok: false }` / `{ blocked: true }`.
    // The hint is PUSHED BEFORE the tool messages below so the model
    // sees explicit "do not claim success" framing alongside the raw
    // outputs in its next turn. Belt-and-suspenders with the prompt
    // rule in TOOL_DISCIPLINE_PREAMBLE; both target the same failure
    // mode (rationalising 403/permission-denied as success).
    const errorSummary = buildToolErrorSummary(toolResults);
    if (errorSummary !== undefined) {
      workingMessages.push({
        role: 'system',
        content:
          `Tool execution surfaced errors (do NOT claim success in your reply):\n${errorSummary}\n\n` +
          `If the user asked for one of these actions, report the failure honestly with the error text. ` +
          `Do not rationalise the denial by inventing config flags, env vars, or runtime modes that don't exist.`,
      });
    }

    for (const toolResult of toolResults) {
      if (toolResult.error) {
        log.error({ tool: toolResult.call.name, err: toolResult.error }, 'tool execution failed');
        const errStep = applyLoopStep(
          state,
          { type: 'error', data: { recoverable: true, message: toolResult.error } },
          limits,
        );
        state = errStep.state;

        if (!errStep.applied) {
          log.warn({ reason: errStep.reason, state }, 'error limit hit');
          halted = true;
        }
      }

      // Wrap tool output in explicit markers so the model can't confuse
      // tool data with its own continuation. Anti-confab phase 3 fix:
      // 2026-05-05 session showed the bot calling memphis_brave_search
      // (5KB results) then replying "google zwróciło Chainlink" — the
      // raw JSON blended into context and the model paraphrased from
      // training. Markers + named source make the boundary unambiguous.
      const wrappedContent = `[tool_result source="${toolResult.call.name}"]\n${toolResult.output}\n[/tool_result]`;
      workingMessages.push({
        role: 'tool',
        tool_call_id: toolResult.call.id,
        content: wrappedContent,
      });
      log.info(
        { tool: toolResult.call.name, resultLen: toolResult.output.length },
        'tool executed',
      );
    }

    if (halted) {
      // WHAT THE MODEL ALREADY SAID IS PART OF THE ANSWER.
      //
      // Measured 2026-11-20: on the telegram surface this branch used to
      // return a fixed sentence and DISCARD `response.content` — the text
      // the model had already produced. The session history shows what
      // that cost: eight consecutive identical replies
      // ("Zatrzymałem tę odpowiedź po osiągnięciu limitu pracy") to
      // "No siema", "?", ".", "I" and "Pracujemy" — the operator got a
      // placeholder instead of the answer, and the placeholder looked
      // like a broken bot rather than a stopped turn.
      //
      // Every other surface already kept the content
      // (`response.content || fallback`). Telegram was the only one that
      // threw the answer away, and Telegram is the surface where the
      // operator reads the reply on a phone.
      //
      // The notice is still worth sending — the turn really was cut
      // short — so it is APPENDED to what the model said, not
      // substituted for it.
      const limitNotice =
        options.surface === 'telegram'
          ? 'Zatrzymałem tę odpowiedź po osiągnięciu limitu pracy. Część działań mogła już zostać wykonana; nie zakładam, że zadanie jest skończone. Poproś mnie o sprawdzenie i kontynuację.'
          : `I've reached my tool call limit (${state.halt_reason}). Here's what I gathered so far — please ask me to continue if needed.`;

      // What the model already said is PART OF THE ANSWER — but only the
      // part that is not a claim about the work being finished.
      //
      // Measured 2026-11-20: this branch used to DISCARD
      // `response.content` entirely and return only the canned notice.
      // The session history shows the cost: eight consecutive identical
      // replies ("Zatrzymałem tę odpowiedź po osiągnięciu limitu pracy")
      // to "No siema", "?", ".", "I" and "Pracujemy" — the operator got a
      // placeholder instead of the answer, and the placeholder reads
      // like a broken bot rather than a turn that ran out of budget.
      //
      // The discard itself was NOT pointless: a turn that was cut short
      // cannot honestly claim the work is done, and
      // `telegram-interactive-agent.test.ts` protects exactly that — a
      // model claiming "This unexecuted work is complete" must not reach
      // the operator.
      //
      // So the rule is narrower than "throw it away": a HALTED turn may
      // keep what the model said, EXCEPT a claim that the work is
      // complete. That claim is dropped, because it is the one thing the
      // cut makes untrue. Everything else the model reported — what it
      // found, what it measured — is evidence the operator is waiting
      // for.
      const content = response.content?.trim() ?? '';
      const reply =
        content && !claimsCompletion(content) ? `${content}\n\n${limitNotice}` : limitNotice;
      workingMessages.push({ role: 'assistant', content: reply });
      return {
        reply,
        completedTools: [...completedTools],
        messages: workingMessages,
        haltReason: state.halt_reason ?? undefined,
        usage,
        ...(effectiveContextWindow !== undefined ? { effectiveContextWindow } : {}),
      };
    }
  }
}
