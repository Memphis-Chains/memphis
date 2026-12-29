import assert from 'node:assert/strict';

import { test, vi } from 'vitest';

import type { TokenUsage } from '../../src/core/types.js';
import {
  ESTIMATED_CHARS_PER_TOKEN,
  buildRuntimeTelemetry,
  estimatePromptTokens,
  normalizeTokenUsage,
} from '../../src/infra/runtime/turn-telemetry.js';

// Keep actual normalization, prompt estimation and telemetry assembly under
// test without loading any provider/account client or consulting its state.
vi.mock('../../src/providers/model-capabilities.js', () => ({
  resolveModelCapabilitySnapshot: () => undefined,
}));

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

test('normalizeTokenUsage preserves complete valid observations', () => {
  assert.deepEqual(normalizeTokenUsage({ inputTokens: 10, outputTokens: 4, totalTokens: 14 }), {
    inputTokens: 10,
    outputTokens: 4,
    totalTokens: 14,
    estimated: false,
  });
  assert.deepEqual(normalizeTokenUsage({ inputTokens: 3, outputTokens: 2, totalTokens: 99 }), {
    inputTokens: 3,
    outputTokens: 2,
    totalTokens: 99,
    estimated: false,
  });
});

test('normalizeTokenUsage accepts explicit zero and normalizes negative zero', () => {
  assert.deepEqual(normalizeTokenUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }), {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimated: false,
  });

  const normalized = normalizeTokenUsage({
    inputTokens: -0,
    outputTokens: -0,
    totalTokens: -0,
  });
  assert.ok(normalized);
  assert.ok(Object.is(normalized.inputTokens, 0));
  assert.ok(Object.is(normalized.outputTokens, 0));
  assert.ok(Object.is(normalized.totalTokens, 0));
});

test('normalizeTokenUsage never synthesizes a total for missing or partial observations', () => {
  const partial = normalizeTokenUsage({ inputTokens: 10, outputTokens: 5 });
  assert.ok(partial);
  assert.equal('totalTokens' in partial, false);
  assert.equal(partial.inputTokens, 10);
  assert.equal(partial.outputTokens, 5);

  const inputOnly = normalizeTokenUsage({ inputTokens: 10 });
  assert.ok(inputOnly);
  assert.equal('totalTokens' in inputOnly, false);
  assert.equal('outputTokens' in inputOnly, false);

  const totalOnly = normalizeTokenUsage({ totalTokens: 7 });
  assert.ok(totalOnly);
  assert.equal(totalOnly.totalTokens, 7);
  assert.equal('inputTokens' in totalOnly, false);
  assert.equal('outputTokens' in totalOnly, false);

  assert.equal(normalizeTokenUsage(undefined), undefined);
  assert.equal(normalizeTokenUsage({}), undefined);
});

test('normalizeTokenUsage omits invalid, negative, fractional, unsafe, and overflowing counts', () => {
  const invalidValues = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    2.5,
    MAX_SAFE + 1,
    '12',
    null,
    undefined,
  ];

  for (const invalid of invalidValues) {
    assert.equal(normalizeTokenUsage({ inputTokens: invalid } as unknown as TokenUsage), undefined);
  }

  const kept = normalizeTokenUsage({
    inputTokens: 8,
    outputTokens: -2,
    totalTokens: 9.5,
  } as unknown as TokenUsage);
  assert.deepEqual(kept, { inputTokens: 8, estimated: false });
});

test('normalizeTokenUsage rejects contradictory totals without dropping valid parts', () => {
  const bothBelow = normalizeTokenUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 14 });
  assert.deepEqual(bothBelow, { inputTokens: 10, outputTokens: 5, estimated: false });

  const belowOutputOnly = normalizeTokenUsage({ outputTokens: 10, totalTokens: 9 });
  assert.deepEqual(belowOutputOnly, { outputTokens: 10, estimated: false });

  const belowInputOnly = normalizeTokenUsage({ inputTokens: 7, totalTokens: 6 });
  assert.deepEqual(belowInputOnly, { inputTokens: 7, estimated: false });

  const boundary = normalizeTokenUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  assert.deepEqual(boundary, {
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
    estimated: false,
  });

  const overflowSum = normalizeTokenUsage({
    inputTokens: MAX_SAFE,
    outputTokens: 1,
    totalTokens: MAX_SAFE,
  });
  assert.deepEqual(overflowSum, {
    inputTokens: MAX_SAFE,
    outputTokens: 1,
    estimated: false,
  });

  const hugeParts = normalizeTokenUsage({
    inputTokens: MAX_SAFE,
    outputTokens: MAX_SAFE,
    totalTokens: MAX_SAFE,
  });
  assert.deepEqual(hugeParts, {
    inputTokens: MAX_SAFE,
    outputTokens: MAX_SAFE,
    estimated: false,
  });
});

test('normalizeTokenUsage preserves the estimated true marker', () => {
  const estimated = normalizeTokenUsage({
    inputTokens: 2,
    outputTokens: 3,
    estimated: true,
  });
  assert.deepEqual(estimated, {
    inputTokens: 2,
    outputTokens: 3,
    estimated: true,
  });

  assert.equal(
    normalizeTokenUsage({ inputTokens: Number.NaN, estimated: true } as unknown as TokenUsage),
    undefined,
  );
});

test('normalizeTokenUsage avoids invoking accessors and handles malformed input', () => {
  let getterCalls = 0;
  const withAccessor = {
    get inputTokens() {
      getterCalls += 1;
      throw new Error('getter should not run');
    },
    outputTokens: 4,
    get estimated() {
      getterCalls += 1;
      throw new Error('getter should not run');
    },
  };

  assert.deepEqual(normalizeTokenUsage(withAccessor as unknown as TokenUsage), {
    outputTokens: 4,
    estimated: false,
  });
  assert.equal(getterCalls, 0);

  const throwingProxy = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error('proxy trap');
      },
    },
  );
  assert.equal(normalizeTokenUsage(throwingProxy as TokenUsage), undefined);
  assert.equal(normalizeTokenUsage(null as unknown as TokenUsage), undefined);
  assert.equal(normalizeTokenUsage([] as unknown as TokenUsage), undefined);
  assert.equal(normalizeTokenUsage(42 as unknown as TokenUsage), undefined);
});

test('estimatePromptTokens retains its existing prompt estimation behavior', () => {
  assert.equal(ESTIMATED_CHARS_PER_TOKEN, 3);
  assert.equal(estimatePromptTokens({}), 0);
  assert.equal(estimatePromptTokens({ systemPrompt: '   \n\t' }), 0);
  assert.equal(estimatePromptTokens({ systemPrompt: 'abcdefghij' }), 4);
  assert.equal(
    estimatePromptTokens({
      systemPrompt: 'abcd',
      messages: [{ role: 'user', content: 'efg' }],
    }),
    Math.ceil('abcd\n\nefg'.length / ESTIMATED_CHARS_PER_TOKEN),
  );
});

test('normalizeTokenUsage rejects proxies before any introspection, including revoked proxies', () => {
  let traps = 0;
  const proxy = new Proxy(
    { inputTokens: 7 },
    {
      getOwnPropertyDescriptor() {
        traps += 1;
        throw new Error('descriptor trap');
      },
      getPrototypeOf() {
        traps += 1;
        throw new Error('prototype trap');
      },
      get() {
        traps += 1;
        throw new Error('get trap');
      },
      ownKeys() {
        traps += 1;
        throw new Error('keys trap');
      },
    },
  );
  assert.equal(normalizeTokenUsage(proxy), undefined);
  const revoked = Proxy.revocable({ inputTokens: 8 }, {});
  revoked.revoke();
  assert.equal(normalizeTokenUsage(revoked.proxy), undefined);
  assert.equal(traps, 0);
});

test('accepts null-prototype own enumerable data, rejects inherited/custom/hidden fields', () => {
  const valid = Object.assign(Object.create(null), {
    inputTokens: 0,
    outputTokens: 5,
    estimated: true,
  }) as TokenUsage;
  assert.deepEqual(normalizeTokenUsage(valid), {
    inputTokens: 0,
    outputTokens: 5,
    estimated: true,
  });

  const custom = Object.assign(Object.create({ totalTokens: 12 }), {
    inputTokens: 8,
  }) as TokenUsage;
  assert.equal(normalizeTokenUsage(custom), undefined);
  const array = Object.assign([], { inputTokens: 7 }) as unknown as TokenUsage;
  Object.setPrototypeOf(array, null);
  assert.equal(normalizeTokenUsage(array), undefined);

  const mixed = { outputTokens: 6 };
  Object.defineProperties(mixed, {
    inputTokens: { value: 7, enumerable: false },
    totalTokens: { value: 99, enumerable: false },
    estimated: { value: true, enumerable: false },
  });
  assert.deepEqual(normalizeTokenUsage(mixed as TokenUsage), { outputTokens: 6, estimated: false });
});

test('runtime telemetry keeps missing observed usage separate from local prompt estimate', () => {
  const base = { provider: 'fixture', model: 'fixture', systemPrompt: 'abcdefghij' };
  const missing = buildRuntimeTelemetry(base);
  assert.equal(missing.usage, undefined);
  assert.equal(missing.estimatedPromptTokens, 4);
  const observed = buildRuntimeTelemetry({ ...base, usage: { inputTokens: 0, estimated: true } });
  assert.deepEqual(observed.usage, { inputTokens: 0, estimated: true });
  assert.equal(observed.estimatedPromptTokens, 4);
  assert.equal('totalTokens' in observed.usage!, false);
});
