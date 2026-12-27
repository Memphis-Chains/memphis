# MiniMax and DeepSeek V4.1 Flash

## Switch models in the TUI

Run `memphis tui` and enter these commands one at a time.

```text
/provider minimax
/model DeepSeek-Flash
/effort high
```

MiniMax serves [DeepSeek V4.1 Flash (1214)](https://platform.minimax.io/docs/api-reference/text-openai-api)
as `DeepSeek-Flash` using the existing MiniMax vault key. The separate
`deepseek` provider connects to DeepSeek directly. Use `/models` to see the
active model and `/model MiniMax-M3.1-Flash` to switch back. Explicit provider
and model selections use the TUI's existing persistence settings.

Press **F3** to cycle levels without clearing the input. The status bar shows
the level for the next turn beside the model name. Type `/effort` to list the
choices or `/effort max` to choose one directly. The TUI remembers the choice
for each model until you exit. Use `/effort default` to restore the configured
level or, when unset, the Memphis default.

| Model on MiniMax | Levels | Memphis default |
| --- | --- | --- |
| `DeepSeek-Flash` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `high` |
| `MiniMax-M3.1-Flash` | `low`, `medium`, `high`, `xhigh`, `max` | `medium` |

`/effort none` disables reasoning on DeepSeek. The adapter sends
`reasoning_effort` without `thinking` for this model. MiniMax-M3.1-Flash
requires adaptive thinking. MiniMax-M3 has no adjustable depth.
See the [MiniMax model comparison](https://platform.minimax.io/docs/guides/text-models-matrix).

## Configuration

Memphis defaults to `MiniMax-M3.1-Flash` unless `MINIMAX_MODEL` is set.
Keep credentials in the existing vault. A typical interactive profile uses
the following settings.

```dotenv
DEFAULT_PROVIDER=minimax
MINIMAX_VAULT_KEY=minimax_api_key
MINIMAX_MODEL=MiniMax-M3.1-Flash
MINIMAX_REASONING_EFFORT=medium
GEN_MAX_TOKENS=32768
```

`MINIMAX_REASONING_EFFORT` sets a shared level from `low` through `max`.
Use the TUI or a per-call `reasoningEffort` override for the DeepSeek-only
`none` setting. Recreate the TypeScript provider after changing its configuration.

`MINIMAX_REQUEST_TIMEOUT_MS` controls the request deadline. The TypeScript
adapter defaults to 30 minutes. The native interface falls back to
`GEN_TIMEOUT_MS` when the MiniMax override is absent.

Both Flash models have a 1M-token context window. Reasoning and the final
answer share `max_completion_tokens`. A small budget can end a request with
`finish_reason: length` before an answer appears. The native TUI uses
`MINIMAX_MAX_COMPLETION_TOKENS`, then `MEMPHIS_GEN_MAX_TOKENS`, then
`GEN_MAX_TOKENS`, and otherwise 32,768 tokens. Direct TypeScript chat defaults
to 32,768 for DeepSeek and 131,072 for M3.1 Flash. Both adapters reserve space
for output and estimate the complete request, including tool definitions,
within 92% of the context window. See [request limits](https://platform.minimax.io/docs/guides/text-models-matrix).

## Tools and cost

Memphis keeps reasoning separate from the visible reply and passes it back
to MiniMax during a tool loop. Preserve assistant tool-call IDs and
corresponding tool results when constructing a custom conversation.
[Tool conversation contract](https://platform.minimax.io/docs/api-reference/text-openai-api).

The built-in MiniMax cost profile describes the default model. Check
[MiniMax pricing](https://platform.minimax.io/docs/pricing/overview) or the
[M Plan limits](https://platform.minimax.io/docs/m-plan/intro) for your account.

The TypeScript provider exposes the reported model and cache reads in
`ChatResponse`. Gateway model labels still describe the selected model, and its
standard token telemetry does not yet expose the cache breakdown.

Prompt caching is automatic for matching prefixes from 512 input tokens.
Keep tool definitions and stable instructions in a consistent order; avoid
inserting changing timestamps before reusable content. Cached prompt tokens are
already part of total prompt usage and must not be counted twice.
[Caching](https://platform.minimax.io/docs/api-reference/text-prompt-caching).

Updating the provider configuration does not repair a failed memory-integrity
check. Diagnose that condition separately before restarting a stopped runtime;
do not bypass verification or edit chain blocks to make a model change take effect.
