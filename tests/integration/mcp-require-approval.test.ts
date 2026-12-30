/**
 * Integration test: require-approval policy enforcement via MCP.
 *
 * Tests the full flow:
 * 1. Set tool to require-approval
 * 2. Call tool via MCP → get pending response
 * 3. Approve via repository
 * 4. Re-call with approval_request_id → tool executes
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as journalTool from '../../src/mcp/tools/journal.js';

// Shared temp dir per test — must be set before importing the MCP server
let testDir: string;
let testDbUrl: string;

vi.mock('../../src/infra/config/env.js', () => ({
  loadConfig: () => ({
    DATABASE_URL: testDbUrl,
    DATA_DIR: testDir,
    HOST: '127.0.0.1',
    PORT: 3000,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
  }),
}));

describe('MCP require-approval policy', () => {
  let client: Client;
  let cleanup: (() => Promise<void>) | undefined;

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), 'memphis-mcp-approval-'));
    testDbUrl = `file:${join(testDir, 'test.db')}`;
  });

  afterEach(async () => {
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
    vi.restoreAllMocks();
  });

  async function setupDb() {
    const { createSqliteClient, runMigrations } =
      await import('../../src/infra/storage/sqlite/client.js');
    const db = createSqliteClient(testDbUrl);
    runMigrations(db);
    return db;
  }

  async function connect(): Promise<Client> {
    // Dynamic import so the mock is active
    const { createMemphisMcpServer } = await import('../../src/mcp/server.js');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMemphisMcpServer();
    await server.connect(serverTransport);

    client = new Client({ name: 'test-approval', version: '1.0.0' });
    await client.connect(clientTransport);

    cleanup = async () => {
      await client.close();
      await server.close();
    };

    return client;
  }

  it('tools with require-approval are still discoverable', async () => {
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    const permRepo = new SqliteToolPermissionRepository(db);
    permRepo.set('memphis_journal', 'require-approval');

    const c = await connect();
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain('memphis_journal');
  });

  it.each([
    ['memphis_credential_probe', 'probeCredential'],
    ['memphis_provider_probe', 'probeProvider'],
  ] as const)('propagates MCP cancellation through the policy gate to %s', async (tool, fn) => {
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    new SqliteToolPermissionRepository(db).set(tool, 'allow');
    const diagnostics = await import('../../src/providers/diagnostics.js');
    let received: AbortSignal | undefined;
    vi.spyOn(diagnostics, fn).mockImplementation(async (_provider, options) => {
      const signal = options?.signal;
      if (!signal) throw new Error('missing MCP cancellation signal');
      received = signal;
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      });
    });

    const c = await connect();
    const controller = new AbortController();
    const call = c.callTool({ name: tool, arguments: { provider: 'minimax' } }, undefined, {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(received?.aborted).toBe(false));
    controller.abort();
    await expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(received?.aborted).toBe(true));
  });

  it('require-approval tool returns pending on first call', async () => {
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    const permRepo = new SqliteToolPermissionRepository(db);
    permRepo.set('memphis_journal', 'require-approval');

    vi.spyOn(journalTool, 'runMemphisJournal').mockResolvedValue({
      success: true,
      index: 1,
      hash: 'test',
    });

    const c = await connect();
    const result = await c.callTool({
      name: 'memphis_journal',
      arguments: { content: 'test entry' },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.approved).toBe(false);
    expect(parsed.state).toBe('pending');
    expect(parsed.requestId).toBeTruthy();
    expect(parsed.message).toContain('requires operator approval');

    // Journal should NOT have been called
    expect(journalTool.runMemphisJournal).not.toHaveBeenCalled();
  });

  it.each(['journal', 'soul'])('requires scoped approval for %s', async (chain) => {
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    const { SqliteToolCallApprovalRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-call-approval-repository.js');
    const permRepo = new SqliteToolPermissionRepository(db);
    const approvalRepo = new SqliteToolCallApprovalRepository(db);
    permRepo.set('memphis_journal', chain === 'soul' ? 'allow' : 'require-approval');

    vi.spyOn(journalTool, 'runMemphisJournal').mockResolvedValue({
      success: true,
      index: 42,
      hash: 'approved_hash',
    });

    const c = await connect();

    // Step 1: Call tool → get pending
    const pendingResult = await c.callTool({
      name: 'memphis_journal',
      arguments: { chain, content: 'needs approval' },
    });
    const pendingContent = pendingResult.content as Array<{ type: string; text: string }>;
    const pendingParsed = JSON.parse(pendingContent[0].text);
    expect(pendingParsed.approved).toBe(false);
    const requestId = pendingParsed.requestId as string;

    // Step 2: Operator approves (simulating CLI)
    approvalRepo.approve(requestId);

    // Step 3: Agent re-calls with approval_request_id
    const approvedResult = await c.callTool({
      name: 'memphis_journal',
      arguments: { chain, content: 'needs approval', approval_request_id: requestId },
    });

    const approvedContent = approvedResult.content as Array<{ type: string; text: string }>;
    const approvedParsed = JSON.parse(approvedContent[0].text);
    expect(approvedParsed.success).toBe(true);
    expect(approvedParsed.index).toBe(42);
    expect(journalTool.runMemphisJournal).toHaveBeenCalledOnce();
    await c.callTool({
      name: 'memphis_journal',
      arguments: { chain, content: 'needs approval', approval_request_id: requestId },
    });
    expect(journalTool.runMemphisJournal).toHaveBeenCalledOnce();
  });

  it('rejects approval issued to another MCP session and accepts it only in the originating session', async () => {
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    const { SqliteToolCallApprovalRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-call-approval-repository.js');
    const permRepo = new SqliteToolPermissionRepository(db);
    const approvalRepo = new SqliteToolCallApprovalRepository(db);
    permRepo.set('memphis_journal', 'require-approval');

    const mockJournal = vi.spyOn(journalTool, 'runMemphisJournal').mockResolvedValue({
      success: true,
      index: 7,
      hash: 'session_bound_hash',
    });

    const { createMemphisMcpServer } = await import('../../src/mcp/server.js');
    const clients: Client[] = [];
    const servers: Array<{ close: () => Promise<void> }> = [];
    async function connectSession(label: string): Promise<Client> {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createMemphisMcpServer();
      await server.connect(serverTransport);
      const client = new Client({ name: label, version: '1.0.0' });
      await client.connect(clientTransport);
      clients.push(client);
      servers.push(server);
      return client;
    }

    try {
      const clientA = await connectSession('session-a');
      const clientB = await connectSession('session-b');

      const pendingA = await clientA.callTool({
        name: 'memphis_journal',
        arguments: { content: 'session-bound entry' },
      });
      const parsedA = JSON.parse(
        (pendingA.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { requestId: string };
      approvalRepo.approve(parsedA.requestId);

      const crossSession = await clientB.callTool({
        name: 'memphis_journal',
        arguments: { content: 'session-bound entry', approval_request_id: parsedA.requestId },
      });
      const parsedCross = JSON.parse(
        (crossSession.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { approved: boolean; requestId?: string; code?: string };
      expect(parsedCross.approved).toBe(false);
      expect(parsedCross.requestId).not.toBe(parsedA.requestId);
      expect(mockJournal).not.toHaveBeenCalled();

      const ownSession = await clientA.callTool({
        name: 'memphis_journal',
        arguments: { content: 'session-bound entry', approval_request_id: parsedA.requestId },
      });
      const parsedOwn = JSON.parse(
        (ownSession.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { success: boolean; index: number };
      expect(parsedOwn).toMatchObject({ success: true, index: 7 });
      expect(mockJournal).toHaveBeenCalledTimes(1);
    } finally {
      for (const client of clients) await client.close();
      for (const server of servers) await server.close();
    }
  });

  it('denied tools are not discoverable', async () => {
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    const permRepo = new SqliteToolPermissionRepository(db);
    permRepo.set('memphis_exec', 'deny');

    const c = await connect();
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('memphis_exec');
  });

  it('Codex P1 (Round 4): passphrase is redacted before being stored in the approvals table', async () => {
    // memphis_restart accepts a `passphrase` field. Without redaction,
    // that secret was JSON-stringified into the approvals table and
    // later echoed back by `memphis config tools pending`. The
    // withApprovalGate redactFields mechanism must replace it with
    // `[REDACTED]` before persistence.
    const db = await setupDb();
    const { SqliteToolPermissionRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-permission-repository.js');
    const { SqliteToolCallApprovalRepository } =
      await import('../../src/infra/storage/sqlite/repositories/tool-call-approval-repository.js');
    const permRepo = new SqliteToolPermissionRepository(db);
    const approvalRepo = new SqliteToolCallApprovalRepository(db);
    permRepo.set('memphis_restart', 'require-approval');

    const c = await connect();
    const result = await c.callTool({
      name: 'memphis_restart',
      arguments: {
        reason: 'operator-triggered',
        passphrase: 'super-secret-operator-passphrase',
      },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.state).toBe('pending');

    const stored = approvalRepo.get(parsed.requestId);
    expect(stored).toBeTruthy();
    const storedArgs = JSON.parse(stored!.argumentsJson) as Record<string, unknown>;
    expect(storedArgs.passphrase).toBe('[REDACTED]');
    // Non-secret fields must still pass through so operators can see what
    // they're approving.
    expect(storedArgs.reason).toBe('operator-triggered');
    // And the raw secret must not appear anywhere in the stored JSON.
    expect(stored!.argumentsJson).not.toContain('super-secret-operator-passphrase');
  });
});
