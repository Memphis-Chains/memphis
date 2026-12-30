import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock('../../src/infra/logging/security-audit.js', () => ({
  writeSecurityAudit: (event: unknown) => audit(event),
}));

import {
  PROVIDER_PROBE_FRESHNESS_TTL_MS,
  inspectCredential,
  isProbeEvidenceStale,
  markCachedProbeEvidence,
  probeCredential,
  probeProvider,
} from '../../src/providers/diagnostics.js';
import { createIsolatedTestRuntime } from '../helpers/isolated-runtime.js';

const sentinel = 'synthetic-secret-must-not-escape';
let root: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  const runtime = createIsolatedTestRuntime(process.env, resolve('.'));
  root = runtime.root;
  env = {
    ...runtime.env,
    MINIMAX_API_KEY: sentinel,
    MINIMAX_MODEL: 'synthetic-model',
  };
  audit.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function auditActions(): string[] {
  return audit.mock.calls.map((call) => (call[0] as { action: string }).action);
}

describe('credential.inspect', () => {
  it('reports configured plaintext credential without decrypting or calling the provider', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = inspectCredential('minimax', env);

    expect(result).toMatchObject({
      schemaVersion: 1,
      operation: 'credential.inspect',
      provider: 'minimax',
      credentialSource: 'plaintext',
      credentialState: 'present',
      outcome: 'configured',
      verification: {
        level: 'configuration',
        status: 'passed',
        cached: false,
        stale: false,
      },
    });
    expect(Date.parse(result.verification.freshUntil)).toBeGreaterThan(
      Date.parse(result.verification.checkedAt),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(sentinel);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(sentinel);
    expect(auditActions()).toContain('credential.inspect');
  });

  it('classifies missing, placeholder and unsupported providers without a network request', () => {
    expect(inspectCredential('minimax', { ...env, MINIMAX_API_KEY: undefined })).toMatchObject({
      credentialSource: 'none',
      credentialState: 'missing',
      outcome: 'not-configured',
      verification: { level: 'configuration', status: 'failed' },
    });
    expect(inspectCredential('minimax', { ...env, MINIMAX_API_KEY: 'sk-test' })).toMatchObject({
      credentialSource: 'plaintext',
      credentialState: 'placeholder',
      outcome: 'placeholder',
      verification: { status: 'failed' },
    });
    expect(inspectCredential('ollama', env)).toMatchObject({
      outcome: 'unsupported',
      verification: { level: 'configuration', status: 'not-run' },
    });
    expect(
      inspectCredential('minimax', {
        ...env,
        MINIMAX_API_KEY: undefined,
        MINIMAX_VAULT_KEY: 'missing_entry',
      }),
    ).toMatchObject({
      credentialState: 'missing',
      outcome: 'not-configured',
    });
  });
});

describe('credential.probe (local)', () => {
  it('verifies a local plaintext secret without making a request or claiming remote success', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeCredential('minimax', {}, env);

    expect(result).toMatchObject({
      schemaVersion: 1,
      operation: 'credential.probe',
      provider: 'minimax',
      credentialSource: 'plaintext',
      credentialState: 'present',
      outcome: 'usable',
      verification: {
        level: 'configuration',
        status: 'passed',
        cached: false,
        stale: false,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(sentinel);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(sentinel);
  });

  it('reports missing and placeholder credentials as fixed failures', async () => {
    expect(
      await probeCredential('minimax', {}, { ...env, MINIMAX_API_KEY: undefined }),
    ).toMatchObject({
      credentialState: 'missing',
      outcome: 'not-configured',
      verification: { level: 'configuration', status: 'failed' },
    });
    expect(
      await probeCredential('minimax', {}, { ...env, MINIMAX_API_KEY: 'sk-test' }),
    ).toMatchObject({
      credentialState: 'placeholder',
      outcome: 'placeholder',
      verification: { level: 'configuration', status: 'failed' },
    });
  });

  it('honors cancellation before touching the credential', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await probeCredential('minimax', { signal: controller.signal }, env)).toMatchObject({
      outcome: 'cancelled',
      verification: { status: 'not-run' },
    });
  });
});

describe('provider.probe (remote)', () => {
  it('reuses the MiniMax client, sends a bounded generation probe and maps success', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'MEMPHIS_OK' } }] }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeProvider('minimax', {}, env);

    expect(result).toMatchObject({
      schemaVersion: 1,
      operation: 'provider.probe',
      provider: 'minimax',
      credentialSource: 'plaintext',
      credentialState: 'present',
      outcome: 'generated',
      verification: { level: 'generation', status: 'passed', cached: false, stale: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    expect(JSON.stringify(result)).not.toContain(sentinel);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(sentinel);
    expect(auditActions()).toEqual(
      expect.arrayContaining([
        'provider.probe.allowed',
        'provider.probe.started',
        'provider.probe.finished',
      ]),
    );
  });

  it.each([
    [400, 'bad-request'],
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'model-or-endpoint-not-found'],
    [408, 'timeout'],
    [429, 'rate-limited'],
    [500, 'provider-error'],
  ])('maps HTTP %s to %s without returning the response body', async (status, outcome) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(sentinel, { status: status as number })),
    );
    const result = await probeProvider('minimax', {}, env);
    expect(result).toMatchObject({
      outcome,
      verification: { level: 'generation', status: 'failed' },
    });
    expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);
  });

  it.each([
    {
      provider: 'deepseek',
      envKey: 'DEEPSEEK_API_KEY',
      baseEnv: 'DEEPSEEK_API_BASE',
      expectedUrl: 'https://api.deepseek.com/chat/completions',
      model: 'deepseek-flash',
      authHeader: 'Authorization',
      response: { choices: [{ message: { content: 'MEMPHIS_OK' } }] },
    },
    {
      provider: 'glm',
      envKey: 'GLM_API_KEY',
      baseEnv: 'GLM_BASE_URL',
      expectedUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
      model: 'glm-4-flash',
      authHeader: 'Authorization',
      response: { choices: [{ message: { content: 'MEMPHIS_OK' } }] },
    },
    {
      provider: 'anthropic',
      envKey: 'ANTHROPIC_API_KEY',
      baseEnv: 'ANTHROPIC_BASE_URL',
      expectedUrl: 'https://api.anthropic.com/v1/messages',
      model: 'claude-opus-4-6',
      authHeader: 'x-api-key',
      response: { content: [{ type: 'text', text: 'MEMPHIS_OK' }] },
    },
  ])(
    'supports the configured $provider adapter with fixed destination and request shape',
    async (fixture) => {
      const providerEnv: NodeJS.ProcessEnv = { ...env, [fixture.envKey]: sentinel };
      const fetchMock = vi.fn(
        async () => new Response(JSON.stringify(fixture.response), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await probeProvider(fixture.provider, {}, providerEnv);

      expect(result).toMatchObject({
        operation: 'provider.probe',
        provider: fixture.provider,
        outcome: 'generated',
        verification: { level: 'generation', status: 'passed' },
      });
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(fixture.expectedUrl);
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
      expect((init.headers as Record<string, string>)[fixture.authHeader]).toContain(sentinel);
      expect(JSON.parse(String(init.body))).toMatchObject({
        model: fixture.model,
        max_tokens: 32,
        temperature: 0,
      });
      expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);
    },
  );

  it.each(['minimax', 'deepseek', 'glm', 'anthropic'])(
    'rejects oversized chunked decoded bytes for %s without buffering the body',
    async (provider) => {
      const cancel = vi.fn();
      const next = [new Uint8Array(32_768), new Uint8Array(32_768), new Uint8Array(1)];
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            controller.enqueue(next.shift()!);
          },
          cancel,
        },
        { highWaterMark: 0 },
      );
      const response = new Response(
        stream,
        provider === 'deepseek' || provider === 'anthropic'
          ? { headers: { 'content-length': '1' } }
          : {},
      );
      const text = vi.spyOn(response, 'text');
      const json = vi.spyOn(response, 'json');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => response),
      );
      const result = await probeProvider(
        provider,
        {},
        { ...env, [provider.toUpperCase() + '_API_KEY']: sentinel },
      );
      expect(result.outcome).toBe('invalid-response');
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
      expect(text).not.toHaveBeenCalled();
      expect(json).not.toHaveBeenCalled();
      expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);
    },
  );

  it('rejects oversized advertised length before reading any bytes', async () => {
    const pull = vi.fn();
    const cancel = vi.fn(async () => {
      throw new Error(sentinel);
    });
    const stream = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(stream, { headers: { 'content-length': '65537' } })),
    );
    expect(
      (await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel })).outcome,
    ).toBe('invalid-response');
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('accepts a valid JSON stream at the exact byte cap with a split UTF-8 character', async () => {
    const enc = new TextEncoder();
    const prefix = JSON.stringify({ choices: [{ message: { content: 'ż' } }] });
    const payload = enc.encode(prefix + ' '.repeat(65_536 - enc.encode(prefix).byteLength));
    const split = payload.indexOf(0xc5) + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload.subarray(0, split));
        controller.enqueue(payload.subarray(split));
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(stream)),
    );
    expect(
      (await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel })).outcome,
    ).toBe('generated');
    expect(stream.locked).toBe(false);
  });

  it.each(['minimax', 'deepseek'])(
    'cancels a stalled %s body after headers, even when cleanup never settles',
    async (provider) => {
      const requestCancel = new AbortController();
      const cancel = vi.fn(() => new Promise<void>(() => {}));
      const stream = new ReadableStream<Uint8Array>(
        {
          pull() {
            requestCancel.abort(new Error(sentinel));
          },
          cancel,
        },
        { highWaterMark: 0 },
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(stream)),
      );
      const result = await probeProvider(
        provider,
        { signal: requestCancel.signal },
        { ...env, [provider.toUpperCase() + '_API_KEY']: sentinel },
      );
      expect(result.outcome).toBe('cancelled');
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
      expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);
    },
  );

  it.each(['minimax', 'deepseek'])(
    'times out a stalled %s body after headers even if the synthetic fetch ignores the signal',
    async (provider) => {
      const cancel = vi.fn();
      const stream = new ReadableStream<Uint8Array>({ cancel }, { highWaterMark: 0 });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(stream)),
      );
      const result = await probeProvider(
        provider,
        { timeoutMs: 100 },
        {
          ...env,
          [provider.toUpperCase() + '_API_KEY']: sentinel,
        },
      );
      expect(result.outcome).toBe('timeout');
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
    },
  );

  it('rejects repeated empty chunks rather than allowing a stalled microtask loop', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(new Uint8Array(0));
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(stream)),
    );
    expect(
      (await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel })).outcome,
    ).toBe('invalid-response');
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('maps provider-specific failures for non-MiniMax adapters without leaking bodies', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(sentinel, { status: 401 })),
    );
    const result = await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel });
    expect(result.outcome).toBe('unauthorized');
    expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })),
    );
    expect((await probeProvider('glm', {}, { ...env, GLM_API_KEY: sentinel })).outcome).toBe(
      'invalid-response',
    );
  });

  it('returns safe network errors and refuses insecure or non-configured destinations', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(sentinel);
      }),
    );
    expect((await probeProvider('minimax', {}, env)).outcome).toBe('network-error');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    for (const base of [
      'http://example.invalid',
      'https://user:pass@example.invalid',
      'https://example.invalid/path?token=1',
      'https://example.invalid/path#frag',
    ]) {
      expect((await probeProvider('minimax', {}, { ...env, MINIMAX_BASE_URL: base })).outcome).toBe(
        'destination-denied',
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(audit.mock.calls)).not.toContain(sentinel);
  });

  it('maps redirect rejection and disconnects safely', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      }),
    );
    expect(
      (await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel })).outcome,
    ).toBe('destination-denied');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(sentinel, { cause: { headers: { Authorization: sentinel } } });
      }),
    );
    const result = await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel });
    expect(result.outcome).toBe('network-error');
    expect(JSON.stringify([result, audit.mock.calls])).not.toContain(sentinel);
  });

  it('honors cancellation before a request and during a slow response', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const before = new AbortController();
    before.abort(new Error(sentinel));
    expect((await probeProvider('minimax', { signal: before.signal }, env)).outcome).toBe(
      'cancelled',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(auditActions()).toContain('provider.probe.denied');

    const during = new AbortController();
    const slowFetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
          setTimeout(() => during.abort(), 10);
        }),
    );
    vi.stubGlobal('fetch', slowFetch);
    const cancelled = await probeProvider(
      'deepseek',
      { signal: during.signal },
      { ...env, DEEPSEEK_API_KEY: sentinel },
    );
    expect(cancelled.outcome).toBe('cancelled');
    expect(cancelled.verification.status).toBe('not-run');
    expect(auditActions()).toContain('provider.probe.cancelled');
  });

  it('times out a slow response with the short bounded deadline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new DOMException('timed out', 'TimeoutError'));
            });
          }),
      ),
    );
    const result = await probeProvider(
      'deepseek',
      { timeoutMs: 100 },
      { ...env, DEEPSEEK_API_KEY: sentinel },
    );
    expect(result).toMatchObject({
      outcome: 'timeout',
      verification: { level: 'generation', status: 'failed' },
    });
  });

  it('enforces a persisted 10-per-15-minutes quota per provider', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'MEMPHIS_OK' } }] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const providerEnv = { ...env, DEEPSEEK_API_KEY: sentinel };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await probeProvider('deepseek', {}, providerEnv)).outcome).toBe('generated');
    }
    expect((await probeProvider('deepseek', {}, { ...providerEnv })).outcome).toBe('rate-limited');
    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(sentinel);
  });

  it('marks cached evidence stale after the freshness TTL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: 'MEMPHIS_OK' } }] })),
      ),
    );
    const fresh = await probeProvider('deepseek', {}, { ...env, DEEPSEEK_API_KEY: sentinel });
    const checked = Date.parse(fresh.verification.checkedAt);
    const cachedFresh = markCachedProbeEvidence(fresh, checked + 1000);
    expect(cachedFresh.verification).toMatchObject({ cached: true, stale: false });
    const cachedExpired = markCachedProbeEvidence(
      fresh,
      checked + PROVIDER_PROBE_FRESHNESS_TTL_MS + 1,
    );
    expect(cachedExpired.verification).toMatchObject({ cached: true, stale: true });
    expect(isProbeEvidenceStale(fresh, checked + PROVIDER_PROBE_FRESHNESS_TTL_MS + 1)).toBe(true);
    expect(isProbeEvidenceStale(fresh, checked + 1000)).toBe(false);
  });
});
