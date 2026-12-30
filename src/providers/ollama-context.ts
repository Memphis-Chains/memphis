function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function ollamaModelContext(model: unknown): number | undefined {
  if (typeof model !== 'object' || model === null) return undefined;
  const details = (model as { details?: unknown }).details;
  if (typeof details !== 'object' || details === null) return undefined;
  return positiveInteger((details as { context_length?: unknown }).context_length);
}

/** Older Ollama servers publish maximum model context only in /api/show. */
export function ollamaShowContext(payload: unknown): number | undefined {
  const direct = ollamaModelContext(payload);
  if (direct !== undefined) return direct;
  if (typeof payload !== 'object' || payload === null) return undefined;
  const info = (payload as { model_info?: unknown }).model_info;
  if (typeof info !== 'object' || info === null || Array.isArray(info)) return undefined;
  const record = info as Record<string, unknown>;
  const architecture = record['general.architecture'];
  if (typeof architecture === 'string')
    return positiveInteger(record[`${architecture}.context_length`]);
  const candidates = Object.entries(record).filter(([key]) => key.endsWith('.context_length'));
  return candidates.length === 1 ? positiveInteger(candidates[0]?.[1]) : undefined;
}

// Reuse metadata already read by readiness and model selection. No extra
// round trip on the hot chat path. Limits belong to a server AND a model.
const observed = new Map<string, { tokens: number; until: number }>();
function key(base: string, model: string) {
  return JSON.stringify([
    base.replace(/\/+$/, ''),
    model.endsWith(':latest') ? model.slice(0, -7) : model,
  ]);
}
export function recordOllamaLimit(base: string, model: string, tokens?: number): void {
  const id = key(base, model);
  if (!tokens || tokens < 2) {
    observed.delete(id);
    return;
  }
  if (observed.size >= 128) observed.clear();
  observed.set(id, { tokens, until: Date.now() + 300000 });
}
export function knownOllamaLimit(base: string, model: string): number | undefined {
  const item = observed.get(key(base, model));
  return item && item.until > Date.now() ? item.tokens : undefined;
}
