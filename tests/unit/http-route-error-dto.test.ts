import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SENTINEL = 'SYNTHETIC_HTTP_ROUTE_SENTINEL_4b7c';

const chainAdapter = vi.hoisted(() => ({
  appendBlock: vi.fn(),
  getConfigValue: vi.fn(),
  getConfigKeys: vi.fn(),
  getConfigHistory: vi.fn(),
  verifyChainIntegrity: vi.fn(),
}));

const soulAdapter = vi.hoisted(() => ({
  soulReplay: vi.fn(),
  soulLoopStep: vi.fn(),
}));

vi.mock('../../src/infra/storage/chain-adapter.js', () => chainAdapter);
vi.mock('../../src/infra/storage/rust-chain-adapter.js', () => ({
  NapiChainAdapter: class {
    soulReplay(...args: unknown[]) {
      return soulAdapter.soulReplay(...args);
    }
    soulLoopStep(...args: unknown[]) {
      return soulAdapter.soulLoopStep(...args);
    }
  },
}));
vi.mock('../../src/mcp/tools/recall.js', () => ({
  runMemphisRecall: vi.fn(() => {
    throw new Error(SENTINEL);
  }),
}));

import { registerChatRoutes } from '../../src/infra/http/routes/chat.js';
import { registerConfigRoutes } from '../../src/infra/http/routes/config.js';
import { registerDecisionRoute } from '../../src/infra/http/routes/decisions.js';
import { registerMemoryRoutes } from '../../src/infra/http/routes/memory.js';
import { registerModelDProposalRoute } from '../../src/infra/http/routes/model-d.js';
import { registerOperationalConfigRoutes } from '../../src/infra/http/routes/operational-config.js';
import { registerSoulRoutes } from '../../src/infra/http/routes/soul.js';

type Handler = (request: unknown, reply: unknown) => unknown;

function makeFakeApp() {
  const routes = new Map<string, Handler>();
  const app = {
    post(path: string, handler: Handler) {
      routes.set(`POST ${path}`, handler);
    },
    get(path: string, handler: Handler) {
      routes.set(`GET ${path}`, handler);
    },
    delete(path: string, handler: Handler) {
      routes.set(`DELETE ${path}`, handler);
    },
    async call(method: string, path: string, request: Record<string, unknown>) {
      const handler = routes.get(`${method} ${path}`);
      if (!handler) throw new Error(`no route ${method} ${path}`);
      let statusCode = 200;
      const reply = {
        status(code: number) {
          statusCode = code;
          return {
            send(payload: unknown) {
              return { statusCode, payload };
            },
          };
        },
        send(payload: unknown) {
          return { statusCode, payload };
        },
      };
      try {
        const result = await handler(
          { ip: '127.0.0.1', id: 'req-1', body: {}, query: {}, ...request },
          reply,
        );
        return result ?? { statusCode };
      } catch (error) {
        return { threw: error };
      }
    },
  };
  return app;
}

function readAuditLines(): string[] {
  const path = process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH;
  if (!path || !existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
}

describe('HTTP route error DTOs', () => {
  const originalAuditPath = process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH;
  const originalAuditAllow = process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE;

  beforeEach(() => {
    chainAdapter.appendBlock.mockReset();
    chainAdapter.getConfigValue.mockReset();
    chainAdapter.getConfigKeys.mockReset();
    chainAdapter.getConfigHistory.mockReset();
    soulAdapter.soulReplay.mockReset();
    soulAdapter.soulLoopStep.mockReset();
    process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH = join(
      mkdtempSync(join(tmpdir(), 'memphis-http-route-audit-')),
      'security-audit.jsonl',
    );
    process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE = '1';
  });

  afterEach(() => {
    if (originalAuditPath === undefined) delete process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH;
    else process.env.MEMPHIS_SECURITY_AUDIT_LOG_PATH = originalAuditPath;
    if (originalAuditAllow === undefined) delete process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE;
    else process.env.MEMPHIS_TEST_ALLOW_AUDIT_WRITE = originalAuditAllow;
  });

  it('projects fixed config read/list/history errors', async () => {
    chainAdapter.getConfigValue.mockRejectedValue(new Error(SENTINEL));
    chainAdapter.getConfigKeys.mockRejectedValue(new Error(SENTINEL));
    chainAdapter.getConfigHistory.mockRejectedValue(new Error(SENTINEL));
    const app = makeFakeApp();
    registerConfigRoutes(app as never);

    for (const [path, query, expected] of [
      ['/v1/config/get', { key: 'k' }, 'CONFIG_READ_FAILED'],
      ['/v1/config/list', {}, 'CONFIG_LIST_FAILED'],
      ['/v1/config/history', { key: 'k' }, 'CONFIG_HISTORY_FAILED'],
    ] as const) {
      const result = await app.call('GET', path, { query });
      expect(result).toEqual({ ok: false, error: expected });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
    }
  });

  it('projects fixed config set/delete errors and audit reasons', async () => {
    chainAdapter.appendBlock.mockRejectedValue(new Error(SENTINEL));
    const app = makeFakeApp();
    registerConfigRoutes(app as never);

    const set = await app.call('POST', '/v1/config/set', {
      body: { key: 'some_key', value: 'some_value' },
    });
    expect(set).toMatchObject({ threw: { code: 'INTERNAL_ERROR', message: 'CONFIG_SET_FAILED' } });
    expect(JSON.stringify(set)).not.toContain(SENTINEL);

    const del = await app.call('DELETE', '/v1/config/delete', {
      body: { key: 'some_key' },
    });
    expect(del).toMatchObject({
      threw: { code: 'INTERNAL_ERROR', message: 'CONFIG_DELETE_FAILED' },
    });
    expect(JSON.stringify(del)).not.toContain(SENTINEL);

    const lines = readAuditLines();
    expect(lines.length).toBe(2);
    expect(JSON.stringify(lines)).not.toContain(SENTINEL);
    expect(lines.map((line) => JSON.parse(line))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'config.set',
          status: 'error',
          details: { key: 'some_key', reason: 'CONFIG_SET_FAILED' },
        }),
        expect.objectContaining({
          action: 'config.delete',
          status: 'error',
          details: { key: 'some_key', reason: 'CONFIG_DELETE_FAILED' },
        }),
      ]),
    );
  });

  it('projects a fixed decision append error without audit or response leakage', async () => {
    chainAdapter.appendBlock.mockRejectedValue(new Error(SENTINEL));
    const app = makeFakeApp();
    registerDecisionRoute(app as never);

    const result = await app.call('POST', '/api/decide', {
      body: { title: 't', content: 'c' },
    });
    expect(result).toEqual({
      statusCode: 503,
      payload: { ok: false, error: 'DECISION_APPEND_FAILED' },
    });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
    const lines = readAuditLines();
    expect(JSON.stringify(lines)).not.toContain(SENTINEL);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      action: 'decision.append',
      status: 'error',
      details: { reason: 'DECISION_APPEND_FAILED' },
    });
  });

  it('projects fixed memory route errors and audit reasons', async () => {
    const audit = vi.fn();
    const app = makeFakeApp();
    registerMemoryRoutes(app as never, {
      store: vi.fn(async () => {
        throw new Error(SENTINEL);
      }),
      search: vi.fn(() => {
        throw new Error(SENTINEL);
      }),
      exactSearch: vi.fn(() => {
        throw new Error(SENTINEL);
      }),
      audit,
      isSafeChainName: (chain): chain is string => chain === 'journal',
    });

    const append = await app.call('POST', '/api/journal', { body: { content: 'hello' } });
    expect(append).toEqual({
      statusCode: 503,
      payload: { ok: false, error: 'JOURNAL_APPEND_FAILED' },
    });
    expect(JSON.stringify(append)).not.toContain(SENTINEL);

    const recall = await app.call('POST', '/api/recall', { body: { query: 'q' } });
    expect(recall).toEqual({
      statusCode: 503,
      payload: { ok: false, error: 'RECALL_FAILED' },
    });
    expect(JSON.stringify(recall)).not.toContain(SENTINEL);

    const search = await app.call('POST', '/api/search', { body: { query: 'q' } });
    expect(search).toEqual({
      statusCode: 503,
      payload: { ok: false, error: 'SEARCH_FAILED' },
    });
    expect(JSON.stringify(search)).not.toContain(SENTINEL);

    const serializedAudit = JSON.stringify(audit.mock.calls);
    expect(serializedAudit).not.toContain(SENTINEL);
    expect(serializedAudit).toContain('JOURNAL_APPEND_FAILED');
    expect(serializedAudit).toContain('RECALL_FAILED');
    expect(serializedAudit).toContain('SEARCH_FAILED');
  });

  it('projects fixed soul replay/loop-step errors without audit leakage', async () => {
    soulAdapter.soulReplay.mockImplementation(() => {
      throw new Error(SENTINEL);
    });
    soulAdapter.soulLoopStep.mockImplementation(() => {
      throw new Error(SENTINEL);
    });
    const app = makeFakeApp();
    registerSoulRoutes(app as never);

    const replay = await app.call('POST', '/v1/soul/replay', {
      body: {
        chain: 'system',
        blocks: [
          {
            index: 0,
            timestamp: '2026-01-01T00:00:00Z',
            chain: 'system',
            data: { block_type: 'journal', content: 'x', tags: [] },
            prev_hash: '0',
            hash: 'h',
          },
        ],
      },
    });
    expect(replay).toEqual({
      statusCode: 503,
      payload: { ok: false, error: 'SOUL_REPLAY_FAILED' },
    });
    expect(JSON.stringify(replay)).not.toContain(SENTINEL);

    const loop = await app.call('POST', '/v1/soul/loop-step', {
      body: {
        state: {
          steps: 0,
          tool_calls: 0,
          wait_ms: 0,
          errors: 0,
          completed: false,
          halt_reason: null,
        },
        action: { type: 'wait', data: { duration_ms: 1 } },
      },
    });
    expect(loop).toEqual({
      statusCode: 503,
      payload: { ok: false, error: 'SOUL_LOOP_STEP_FAILED' },
    });
    expect(JSON.stringify(loop)).not.toContain(SENTINEL);

    const lines = readAuditLines();
    expect(JSON.stringify(lines)).not.toContain(SENTINEL);
    expect(lines.map((line) => JSON.parse(line))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'soul.replay',
          status: 'error',
          details: { chain: 'system', reason: 'SOUL_REPLAY_FAILED' },
        }),
        expect.objectContaining({
          action: 'soul.loop_step',
          status: 'error',
          details: { reason: 'SOUL_LOOP_STEP_FAILED' },
        }),
      ]),
    );
  });

  it('projects a fixed model-d persistence warning without exception text', async () => {
    chainAdapter.appendBlock.mockRejectedValue(new Error(SENTINEL));
    const app = makeFakeApp();
    registerModelDProposalRoute(app as never);
    const warn = vi.fn();

    const result = await app.call('POST', '/api/model-d/proposals', {
      body: {
        protocol: 'model-d/v1',
        from: { id: 'agent-a' },
        to: { id: 'agent-b' },
        proposal: {
          id: 'prop-1',
          title: 'stability hardening',
          description: 'improve test coverage',
          type: 'operational',
          status: 'pending',
        },
      },
      log: { warn },
    });

    expect(result).toMatchObject({ ok: true });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'model_d.proposal.persist_failed',
        proposalId: 'prop-1',
        reason: 'MODEL_D_PERSIST_FAILED',
      }),
      expect.any(String),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
    expect(readAuditLines().join('\n')).not.toContain(SENTINEL);
  });

  it('returns a fixed operational-config validation failure without schema text', async () => {
    const app = makeFakeApp();
    registerOperationalConfigRoutes(app as never);

    const result = await app.call('POST', '/v1/ops/config/set', {
      body: { key: 'GEN_MAX_TOKENS', value: '99999999' },
    });
    expect(result).toEqual({
      statusCode: 400,
      payload: { ok: false, error: 'validation failed', key: 'GEN_MAX_TOKENS' },
    });
  });

  it('projects a fixed chat generation error and queue reason', async () => {
    const finish = vi.fn();
    const enqueue = vi.fn(() => ({ taskId: 'task-1' }));
    const app = makeFakeApp();
    const orchestration = {
      generate: vi.fn(async () => {
        throw new Error(SENTINEL);
      }),
      chat: vi.fn(),
      resolveRuntimeProvider: vi.fn(),
      getCascadeResult: vi.fn(),
    };
    await registerChatRoutes(
      app as never,
      orchestration as never,
      {
        sessionRepository: { ensureSession: vi.fn() },
        generationEventRepository: { create: vi.fn() },
        taskQueue: { enqueue, finish },
      } as never,
    );

    const result = await app.call('POST', '/v1/chat/generate', {
      body: { input: 'hello', mode: 'provider-only' },
    });
    expect(result).toMatchObject({
      threw: { code: 'INTERNAL_ERROR', message: 'CHAT_GENERATION_FAILED', statusCode: 500 },
    });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
    expect(finish).toHaveBeenCalledWith('task-1', 'failed', {
      code: 'INTERNAL_ERROR',
      reason: 'CHAT_GENERATION_FAILED',
    });
    expect(JSON.stringify(finish.mock.calls)).not.toContain(SENTINEL);
  });
});
