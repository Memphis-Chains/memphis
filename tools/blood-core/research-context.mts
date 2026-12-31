/**
 * Local S1 experiment. One stdin line = one candidate question, one process
 * = one session. Never send prompts, touch model providers or write memory.
 * Only these two pilot references may be suggested. The source
 * is looked up on this host. No global prompt is changed.
 */
import { createInterface } from 'node:readline';

import { prepareCognitivePrelude } from '../../src/gateway/cognitive-runtime.js';
import { classifyUserInput } from '../../src/gateway/prompt-boundary.js';
import { resolveSurfacePolicy } from '../../src/gateway/surface-policy.js';

const policy = resolveSurfacePolicy('cli.chat');
const shown = new Set<string>();

function select(question: string) {
  const tokens = new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const has = (...terms: string[]) => terms.some((term) => tokens.has(term));
  if (has('blood') && has('memphis', 'memphisa', 'd3', 'b0', 'b1')) {
    return {
      key: 'D3B0S1',
      excerpt: 'Brakuje próby na AVX2 i trwałości 10k bloków.',
      source: 'docs/research/memphis-2.0/S1-BLOOD.md',
    };
  }
  if (
    has('telemetria', 'telemetrii', 'telemetrię', 'slo') &&
    has('memphis', 'memphisa', 'homeostat')
  ) {
    return {
      key: 'MZTELEM20261231',
      excerpt: 'Uwaga na domyślną granicę wieku 24 h także w raporcie 7 dni.',
      source: 'src/observability/slo-evaluator.ts',
    };
  }
}

async function suggest(question: string) {
  if (!policy.allowMemoryRecall || !policy.allowCognitivePrelude || question.length > 1024)
    return null;
  const card = select(question);
  if (!card || shown.has(card.key) || classifyUserInput(question).risk === 'high') return null;

  // Fetch a fixed key only. Never echo another memory or an inferred decision.
  const prelude = await prepareCognitivePrelude(card.key);
  const hits = prelude.exact.hits.filter(
    (hit) =>
      hit.chain === 'journal' &&
      hit.content.startsWith(card.key + ' ') &&
      hit.content.includes(card.source) &&
      hit.content.includes(card.excerpt),
  );
  if (hits.length !== 1) return null;
  const [hit] = hits;
  shown.add(card.key);
  return {
    reference: `journal#${hit.blockIndex}`,
    source: card.source,
    asOf: '2026-12-31',
    excerpt: card.excerpt,
  };
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const hint = await suggest(line).catch(() => null);
  process.stdout.write(JSON.stringify(hint) + '\n');
}
