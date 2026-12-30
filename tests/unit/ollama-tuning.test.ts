import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OllamaProvider, resolveOllamaOptions } from '../../src/providers/index.js';

describe('resolveOllamaOptions', () => {
  it('applies offline-friendly defaults when nothing is configured', () => {
    const out = resolveOllamaOptions(undefined, {});
    expect(out.temperature).toBe(0.2);
    expect(out.num_predict).toBe(4096);
    expect(out.top_p).toBe(0.85);
    expect(out.repeat_penalty).toBe(1.15);
    expect(out.num_ctx).toBe(8192);
    // top_k is optional — unset by default.
    expect(out.top_k).toBeUndefined();
  });

  it('reads env overrides', () => {
    const out = resolveOllamaOptions(undefined, {
      OLLAMA_TEMPERATURE: '0.5',
      OLLAMA_NUM_CTX: '16384',
      OLLAMA_TOP_P: '0.9',
      OLLAMA_TOP_K: '64',
      OLLAMA_REPEAT_PENALTY: '1.2',
      OLLAMA_NUM_PREDICT_OFFLINE: '8192',
    });
    expect(out.temperature).toBe(0.5);
    expect(out.num_ctx).toBe(16384);
    expect(out.top_p).toBe(0.9);
    expect(out.top_k).toBe(64);
    expect(out.repeat_penalty).toBe(1.2);
    expect(out.num_predict).toBe(8192);
  });

  it('explicit sampling options override env and token budgets narrow configured ceilings', () => {
    const out = resolveOllamaOptions(
      {
        temperature: 0.1,
        maxTokens: 2048,
        topP: 0.7,
        topK: 20,
        repeatPenalty: 1.05,
        numCtx: 4096,
      },
      {
        OLLAMA_TEMPERATURE: '0.9',
        OLLAMA_NUM_CTX: '32000',
      },
    );
    expect(out.temperature).toBe(0.1);
    expect(out.num_predict).toBe(2048);
    expect(out.top_p).toBe(0.7);
    expect(out.top_k).toBe(20);
    expect(out.repeat_penalty).toBe(1.05);
    expect(out.num_ctx).toBe(4096);
  });

  it('ignores non-numeric env values (falls back to default)', () => {
    const out = resolveOllamaOptions(undefined, {
      OLLAMA_TEMPERATURE: 'not-a-number',
    });
    expect(out.temperature).toBe(0.2);
  });

  it('lets explicit options narrow but not widen configured caps', () => {
    const narrowed = resolveOllamaOptions(
      { numCtx: 8192, maxTokens: 1024 },
      { OLLAMA_NUM_CTX: '32768', OLLAMA_NUM_PREDICT_OFFLINE: '4096' },
    );
    expect(narrowed.num_ctx).toBe(8192);
    expect(narrowed.num_predict).toBe(1024);

    const widened = resolveOllamaOptions(
      { numCtx: 65536, maxTokens: 16384 },
      { OLLAMA_NUM_CTX: '32768', OLLAMA_NUM_PREDICT_OFFLINE: '4096' },
    );
    expect(widened.num_ctx).toBe(32768);
    expect(widened.num_predict).toBe(4096);
    expect(
      resolveOllamaOptions(
        { numCtx: 32768, maxTokens: 4096 },
        { OLLAMA_NUM_CTX: '4096', OLLAMA_NUM_PREDICT_OFFLINE: '128' },
      ),
    ).toMatchObject({ num_ctx: 4096, num_predict: 128 });
    expect(resolveOllamaOptions({ numCtx: 32768, maxTokens: 32768 }, {})).toMatchObject({
      num_ctx: 32768,
      num_predict: 4096,
    });
  });

  it('ignores invalid and out-of-range budgets rather than raising a tiny request', () => {
    const ignored = resolveOllamaOptions(
      { numCtx: -4096, maxTokens: 128.5 },
      { OLLAMA_NUM_CTX: '-10', OLLAMA_NUM_PREDICT_OFFLINE: '12.5' },
    );
    expect(ignored.num_ctx).toBe(8192);
    expect(ignored.num_predict).toBe(4096);

    const lowInvalidEnv = resolveOllamaOptions(undefined, {
      OLLAMA_NUM_CTX: '1',
      OLLAMA_NUM_PREDICT_OFFLINE: '1',
    });
    expect(lowInvalidEnv.num_ctx).toBe(8192);
    expect(lowInvalidEnv.num_predict).toBe(4096);

    const highInvalidEnv = resolveOllamaOptions(
      { numCtx: 4096, maxTokens: 3 },
      { OLLAMA_NUM_CTX: '900000', OLLAMA_NUM_PREDICT_OFFLINE: '900000' },
    );
    expect(highInvalidEnv.num_ctx).toBe(4096);
    expect(highInvalidEnv.num_predict).toBe(3);

    const oversizedExplicit = resolveOllamaOptions({ numCtx: 900_000, maxTokens: 900_000 }, {});
    expect(oversizedExplicit.num_ctx).toBe(8192);
    expect(oversizedExplicit.num_predict).toBe(4096);
  });

  it.each([NaN, Infinity, -Infinity, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'falls back to valid configured ceilings for invalid explicit budget %s',
    (invalid) => {
      const out = resolveOllamaOptions(
        { numCtx: invalid, maxTokens: invalid },
        { OLLAMA_NUM_CTX: '4096', OLLAMA_NUM_PREDICT_OFFLINE: '512' },
      );
      expect(out.num_ctx).toBe(4096);
      expect(out.num_predict).toBe(512);
    },
  );

  it('keeps tiny explicit completion requests and exact valid range boundaries', () => {
    const tiny = resolveOllamaOptions(
      { numCtx: 512, maxTokens: 1 },
      { OLLAMA_NUM_CTX: '512', OLLAMA_NUM_PREDICT_OFFLINE: '64' },
    );
    expect(tiny.num_ctx).toBe(512);
    expect(tiny.num_predict).toBe(1);
    const validMaximum = resolveOllamaOptions(
      { numCtx: 131_072, maxTokens: 50_000 },
      { OLLAMA_NUM_CTX: '131072', OLLAMA_NUM_PREDICT_OFFLINE: '32768' },
    );
    expect(validMaximum.num_ctx).toBe(131_072);
    expect(validMaximum.num_predict).toBe(32_768);
  });

  it('bounds completion by half effective context and safe ceiling', () => {
    const halfContext = resolveOllamaOptions({ numCtx: 4096, maxTokens: 4096 }, {});
    expect(halfContext.num_ctx).toBe(4096);
    expect(halfContext.num_predict).toBe(2048);

    const smallContextDefaultCompletion = resolveOllamaOptions(
      { numCtx: 512 },
      { OLLAMA_NUM_PREDICT_OFFLINE: '4096' },
    );
    expect(smallContextDefaultCompletion.num_ctx).toBe(512);
    expect(smallContextDefaultCompletion.num_predict).toBe(256);

    const largeContextCeiling = resolveOllamaOptions({ numCtx: 131_072, maxTokens: 65_536 }, {});
    expect(largeContextCeiling.num_ctx).toBe(131_072);
    expect(largeContextCeiling.num_predict).toBe(4096);
  });
});

describe('OllamaProvider.chat plumbs tuning into request body', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ message: { content: 'hi' }, eval_count: 1, prompt_eval_count: 1 }),
    })) as ReturnType<typeof vi.fn>;
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes num_ctx/top_p/top_k/repeat_penalty/num_predict/temperature in options', async () => {
    const provider = new OllamaProvider({
      url: 'http://127.0.0.1:11434',
      model: 'test-model',
      rawEnv: {
        OLLAMA_NUM_CTX: '8192',
        OLLAMA_TOP_P: '0.85',
        OLLAMA_TOP_K: '40',
        OLLAMA_REPEAT_PENALTY: '1.15',
        OLLAMA_TEMPERATURE: '0.2',
        OLLAMA_NUM_PREDICT_OFFLINE: '4096',
      },
    });

    await provider.chat([{ role: 'user', content: 'hello' }]);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body as string);
    expect(body.options).toMatchObject({
      num_ctx: 8192,
      top_p: 0.85,
      top_k: 40,
      repeat_penalty: 1.15,
      temperature: 0.2,
      num_predict: 4096,
    });
  });

  it('limits requests using only fresh metadata for the selected server and model', async () => {
    const server = 'http://127.0.0.1:11111';
    const provider = new OllamaProvider({ url: server, model: 'narrow', rawEnv: {} });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          models: [{ name: 'narrow:latest', details: { context_length: 2048 } }],
        }),
      });
      await provider.listModels();
      const options = async (subject: OllamaProvider) => {
        await subject.chat([{ role: 'user', content: 'hi' }]);
        return JSON.parse(fetchMock.mock.calls.at(-1)?.[1].body).options;
      };
      expect(await options(provider)).toMatchObject({ num_ctx: 2048, num_predict: 1024 });
      expect(
        (await options(new OllamaProvider({ url: server, model: 'wide', rawEnv: {} }))).num_ctx,
      ).toBe(8192);
      expect(
        (
          await options(
            new OllamaProvider({ url: 'http://127.0.0.1:11112', model: 'narrow', rawEnv: {} }),
          )
        ).num_ctx,
      ).toBe(8192);
      clock.mockReturnValue(1_300_001);
      expect((await options(provider)).num_ctx).toBe(8192);
    } finally {
      clock.mockRestore();
    }
  });
  it('uses OLLAMA_REQUEST_TIMEOUT_MS for the abort signal', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const provider = new OllamaProvider({
      url: 'http://127.0.0.1:11434',
      model: 'm',
      rawEnv: { OLLAMA_REQUEST_TIMEOUT_MS: '120000' },
    });
    await provider.chat([{ role: 'user', content: 'hi' }]);
    expect(timeoutSpy).toHaveBeenCalledWith(120000);
    timeoutSpy.mockRestore();
  });
});
