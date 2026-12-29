import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const { executeChatGeneratePayloadMock } = vi.hoisted(() => ({
  executeChatGeneratePayloadMock: vi.fn(),
}));

vi.mock('../../src/infra/work/chat-work.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/infra/work/chat-work.js')>();
  return { ...actual, executeChatGeneratePayload: executeChatGeneratePayloadMock };
});

import { createAppContainer } from '../../src/app/container.js';
import { createInProcessMemoryClient } from '../../src/gateway/memory-client.js';
import { createInProcessToolExecutor } from '../../src/gateway/tool-executor.js';
import type { AppConfig } from '../../src/infra/config/schema.js';
import {
  getLocalWorkerRuntimeStatus,
  resetLocalWorkerRuntimeStatusForTests,
} from '../../src/infra/runtime/local-worker-state.js';
import { CaseChainAdapter } from '../../src/infra/storage/case-chain-adapter.js';
import { buildChatDispatchWorkItem } from '../../src/infra/work/chat-work.js';
import { LocalWorkerRunner } from '../../src/infra/work/local-worker-runner.js';

function cfg(db: string): AppConfig {
  return {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: 0,
    LOG_LEVEL: 'error',
    DEFAULT_PROVIDER: 'local-fallback',
    SHARED_LLM_API_BASE: undefined,
    SHARED_LLM_API_KEY: undefined,
    DECENTRALIZED_LLM_API_BASE: undefined,
    DECENTRALIZED_LLM_API_KEY: undefined,
    LOCAL_FALLBACK_ENABLED: true,
    GEN_TIMEOUT_MS: 30_000,
    GEN_MAX_TOKENS: 512,
    GEN_TEMPERATURE: 0.4,
    RUST_CHAIN_ENABLED: false,
    RUST_CHAIN_BRIDGE_PATH: './crates/memphis-napi',
    DATABASE_URL: `file:${db}`,
  };
}

type Container = ReturnType<typeof createAppContainer>;

function buildRuntime(container: Container) {
  return {
    memory: createInProcessMemoryClient(),
    toolExecutor: createInProcessToolExecutor({
      evolveSessionRepository: container.evolveSessionRepository,
      permissionRepo: container.toolPermissionRepository,
      caseAdapter: new CaseChainAdapter(process.env),
      projectRoot: process.cwd(),
    }),
    operatorChatSessionRepository: container.operatorChatSessionRepository,
    conversationContextService: container.conversationContextService,
  };
}

function setup(label: string) {
  process.env.MEMPHIS_SESSION_TOKEN_SECRET = '0123456789abcdef0123456789abcdef';
  process.env.RUST_CHAIN_ENABLED = 'false';
  const dir = mkdtempSync(join(tmpdir(), `memphis-worker-outcome-${label}-`));
  const container = createAppContainer(cfg(join(dir, 'runtime.db')));
  const runner = new LocalWorkerRunner(
    {
      workPollingService: container.workPollingService,
      orchestration: container.orchestration,
      runtime: buildRuntime(container),
      sessionRepository: container.sessionRepository,
      generationEventRepository: container.generationEventRepository,
      operatorChatSessionRepository: container.operatorChatSessionRepository,
    },
    { workerId: `test-worker-${label}`, waitMs: 1 },
  );
  return { container, runner };
}

function enqueueChatWork(container: Container, extraPayload: Record<string, unknown> = {}) {
  const dispatch = buildChatDispatchWorkItem(
    { input: 'create the fixture file', userId: 'telegram:7', provider: 'auto' },
    'req-outcome-1',
  );
  return container.workPollingService.enqueueWork({
    ...dispatch.workInput,
    payload: { ...dispatch.workInput.payload, ...extraPayload },
  });
}

afterEach(() => {
  delete process.env.MEMPHIS_SESSION_TOKEN_SECRET;
  delete process.env.RUST_CHAIN_ENABLED;
  executeChatGeneratePayloadMock.mockReset();
  resetLocalWorkerRuntimeStatusForTests();
});

describe('local worker outcome contract', () => {
  it('fails a refusal instead of reporting the work item as completed', async () => {
    executeChatGeneratePayloadMock.mockResolvedValue({
      id: 'gen_refusal',
      providerUsed: 'local-fallback',
      output: 'I cannot create the file because I only have read access.',
      timingMs: 5,
      mode: 'canonical',
    });
    const { container, runner } = setup('refusal');
    const enqueued = enqueueChatWork(container);

    const outcome = await runner.runOnce();

    expect(outcome).toMatchObject({ worked: true, workId: enqueued.workId, status: 'failed' });
    expect(container.workPollingService.getWorkItem(enqueued.workId)).toMatchObject({
      status: 'failed',
      result: {
        code: 'OBJECTIVE_NOT_SATISFIED',
        outcome: {
          turnFinished: true,
          stepCompleted: true,
          objective: 'not-satisfied',
          reasons: ['response_declares_inability'],
        },
        response: { output: expect.stringContaining('cannot create') },
      },
    });
    // A failed objective must not finalize canonical side effects.
    expect(container.generationEventRepository.listBySession('primary::telegram:7')).toEqual([]);
    expect(getLocalWorkerRuntimeStatus()).toMatchObject({
      lastOutcome: 'failed',
      processed: { leased: 1, completed: 0, failed: 1 },
    });
  });

  it('completes with a verified objective when the acceptance contract passes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'memphis-outcome-fixture-'));
    const file = join(dir, 'fixture.txt');
    writeFileSync(file, 'created');
    executeChatGeneratePayloadMock.mockResolvedValue({
      id: 'gen_verified',
      providerUsed: 'local-fallback',
      output: 'Done — the fixture was created.',
      timingMs: 5,
      mode: 'canonical',
    });
    const { container, runner } = setup('verified');
    const enqueued = enqueueChatWork(container, {
      acceptance: { filesExist: [file], responseContains: ['created'] },
    });

    const outcome = await runner.runOnce();

    expect(outcome).toMatchObject({ worked: true, workId: enqueued.workId, status: 'completed' });
    const item = container.workPollingService.getWorkItem(enqueued.workId);
    expect(item).toMatchObject({
      status: 'completed',
      result: {
        output: 'Done — the fixture was created.',
        outcome: {
          turnFinished: true,
          stepCompleted: true,
          objective: 'verified',
          reasons: ['acceptance:all_checks_passed'],
        },
      },
    });
    expect(container.generationEventRepository.listBySession('primary::telegram:7')).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'gen_verified' })]),
    );
    expect(container.operatorChatSessionRepository.listMessages('primary::telegram:7', 4)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: 'create the fixture file' }),
        expect.objectContaining({ role: 'assistant', content: 'Done — the fixture was created.' }),
      ]),
    );
  });

  it('fails the item when the acceptance evidence is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'memphis-outcome-missing-'));
    const missing = join(dir, 'absent.txt');
    executeChatGeneratePayloadMock.mockResolvedValue({
      id: 'gen_missing',
      providerUsed: 'local-fallback',
      output: 'All done.',
      timingMs: 5,
      mode: 'canonical',
    });
    const { container, runner } = setup('missing');
    const enqueued = enqueueChatWork(container, { acceptance: { filesExist: [missing] } });

    const outcome = await runner.runOnce();

    expect(outcome).toMatchObject({ worked: true, workId: enqueued.workId, status: 'failed' });
    expect(container.workPollingService.getWorkItem(enqueued.workId)).toMatchObject({
      status: 'failed',
      result: {
        code: 'OBJECTIVE_NOT_SATISFIED',
        outcome: {
          objective: 'not-satisfied',
          reasons: [expect.stringContaining(`acceptance.file_missing:${missing}`)],
        },
      },
    });
    expect(container.generationEventRepository.listBySession('primary::telegram:7')).toEqual([]);
  });

  it('keeps an evidence-free answer explicit: completed step, unverified objective', async () => {
    executeChatGeneratePayloadMock.mockResolvedValue({
      id: 'gen_plain',
      providerUsed: 'local-fallback',
      output: 'Hello! How can I help?',
      timingMs: 5,
      mode: 'canonical',
    });
    const { container, runner } = setup('plain');
    const enqueued = enqueueChatWork(container);

    const outcome = await runner.runOnce();

    expect(outcome).toMatchObject({ worked: true, workId: enqueued.workId, status: 'completed' });
    expect(container.workPollingService.getWorkItem(enqueued.workId)).toMatchObject({
      status: 'completed',
      result: {
        outcome: {
          turnFinished: true,
          stepCompleted: true,
          objective: 'unverified',
          reasons: ['no_acceptance_evidence'],
        },
      },
    });
  });
});
