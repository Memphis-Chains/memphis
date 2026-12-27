/**
 * `memphis telegram send` must not exit 0 when the message was not sent.
 *
 * WHY: the cron scripts decide delivery by this exit code (pobudka.sh checks
 * the rc, monday-admin.sh logs `rc=$?`, tuesday-code.sh uses `|| fail`).
 * Measured 2026-11-23..2026-12-27: the chat id was missing from .env, every
 * send answered `ok: false` with exit 0, and the cron logs said
 * "digest delivered" for 35 days of undelivered digests.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CliContext } from '../../src/infra/cli/context.js';
import { telegramCommandHandler } from '../../src/infra/cli/handlers/telegram.handler.js';

function buildContext(message: string): CliContext {
  return {
    argv: ['telegram', 'send'],
    args: {
      command: 'telegram',
      subcommand: 'send',
      value: message,
      json: true,
    } as CliContext['args'],
    getConfig: () => ({}) as ReturnType<CliContext['getConfig']>,
    getContainer: () => ({}) as ReturnType<CliContext['getContainer']>,
  };
}

describe('telegram send exit code', () => {
  const savedEnv = { ...process.env };
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    process.env.MEMPHIS_TELEGRAM_BOT_TOKEN = 'test-token';
    delete process.env.MEMPHIS_TELEGRAM_CHAT_ID;
    process.exitCode = undefined;
  });

  afterEach(() => {
    logSpy.mockRestore();
    process.env = { ...savedEnv };
    process.exitCode = undefined;
    vi.unstubAllGlobals();
  });

  it('exits non-zero when there is no chat id (ok:false)', async () => {
    await telegramCommandHandler.handle(buildContext('hello'));
    expect(process.exitCode).toBe(1);
  });

  it('exits zero when Telegram accepted the message', async () => {
    process.env.MEMPHIS_TELEGRAM_CHAT_ID = '12345';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );

    await telegramCommandHandler.handle(buildContext('hello'));
    expect(process.exitCode).toBeUndefined();
  });
});
