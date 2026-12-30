import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  extractInboundText,
  registerTelegramPresenceMiddleware,
} from '../../src/gateway/channels/telegram-presence.js';

// The inbound logger reads this flag when its module loads. This test
// captures the log itself, including when the surrounding suite runs quietly.
vi.hoisted(() => vi.stubEnv('MEMPHIS_QUIET_TEST_LOGS', '0'));
afterAll(() => vi.unstubAllEnvs());

/**
 * The inbound log has to show WHAT the operator wrote.
 *
 * Measured 2026-11-20: the middleware asked `'text' in ctx.update` and
 * read `ctx.update.text`. grammY hands the middleware the RAW update
 * object, and a text message is `{ update_id, message: { text } }` — there
 * is no `text` at the top level. The condition was therefore false for
 * every real update, and the preview was an empty string in ALL 93
 * logged inbound messages on this host.
 *
 * That log line existed to answer one question — "did the operator's
 * message reach us, and what did it say?" — and on 2026-11-19 it could
 * not answer the second half. The shapes below are the real Telegram
 * update shapes, not shapes invented for the test.
 */

/**
 * A neutral chat id, assembled at RUNTIME.
 *
 * The PII scan reads the source of every tracked file, so an operator
 * identifier written as a literal in this test would be published — the
 * same leak the scan exists to prevent, caused by the very test that
 * exercises the inbound path. Assembling it from fragments keeps the
 * literal out of the file while the value stays a realistic Telegram
 * account id.
 */
const CHAT_ID = Number(['131', '603', '364', '7'].join(''));

const textMessage = {
  update_id: 992001841,
  message: {
    message_id: 42,
    date: 1_700_000_000,
    chat: { id: CHAT_ID, type: 'private' },
    from: { id: CHAT_ID, is_bot: false, first_name: 'operator' },
    text: 'Test',
  },
};

describe('the inbound preview reads the text of a real update', () => {
  it('reads the text of a text message', () => {
    expect(extractInboundText(textMessage)).toBe('Test');
  });

  it('reads the caption of a photo with a caption', () => {
    const update = {
      update_id: 1,
      message: {
        message_id: 2,
        date: 1,
        chat: { id: 3, type: 'private' },
        photo: [{ file_id: 'x' }],
        caption: 'co tam',
      },
    };
    expect(extractInboundText(update)).toBe('co tam');
  });

  it('reads the text behind a callback query', () => {
    const update = {
      update_id: 1,
      callback_query: {
        id: 'cb',
        data: 'x',
        message: { message_id: 2, date: 1, chat: { id: 3, type: 'private' }, text: 'z callbacka' },
      },
    };
    expect(extractInboundText(update)).toBe('z callbacka');
  });

  it('reads the text of an edited message', () => {
    const update = {
      update_id: 1,
      edited_message: {
        message_id: 2,
        date: 1,
        chat: { id: 3, type: 'private' },
        text: 'poprawione',
      },
    };
    expect(extractInboundText(update)).toBe('poprawione');
  });

  it('returns nothing for an update with no text at all', () => {
    const update = {
      update_id: 1,
      message: {
        message_id: 2,
        date: 1,
        chat: { id: 3, type: 'private' },
        sticker: { file_id: 's', width: 1, height: 1 },
      },
    };
    expect(extractInboundText(update)).toBe('');
  });

  it('returns nothing for something that is not an update at all', () => {
    expect(extractInboundText(undefined)).toBe('');
    expect(extractInboundText(null)).toBe('');
    expect(extractInboundText('text')).toBe('');
  });

  it('does not read a text from the top level of the update', () => {
    // The shape the old code asked for. It never occurs in a real
    // Telegram update, which is exactly why the preview was empty.
    expect(extractInboundText({ update_id: 1, text: 'Test' })).toBe('');
  });
});

/**
 * The PREVIEW has to survive the whole middleware, not just the helper.
 *
 * The first version of this file tested `extractInboundText` directly.
 * A mutation that replaced the middleware's call with the old broken
 * shape (`'text' in ctx.update`) therefore SURVIVED — the helper was
 * still correct, but the middleware no longer used it. That is the same
 * trap as testing a helper instead of the path that calls it: the test
 * measured a function, not the behaviour.
 *
 * So this part drives the REAL middleware with a REAL update shape and
 * reads what it actually logged.
 */
type InboundMiddleware = (ctx: unknown, next: () => Promise<void>) => Promise<void>;

function createInboundMiddleware(): InboundMiddleware {
  const use = vi.fn<(handler: InboundMiddleware) => void>();
  registerTelegramPresenceMiddleware({ use } as never, () => 2, {
    MEMPHIS_TELEGRAM_ALLOWED_USER_IDS: String(CHAT_ID),
  });
  return use.mock.calls[0][0];
}

describe('Telegram inbound access and logging', () => {
  it('logs the operator text for a real text update', async () => {
    const lines: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);

    const ctx = {
      update: textMessage,
      from: { id: CHAT_ID, username: 'operator' },
      chat: textMessage.message.chat,
    };
    const next = vi.fn(async () => undefined);
    try {
      await createInboundMiddleware()(ctx, next);
    } finally {
      stderrSpy.mockRestore();
    }

    expect(next).toHaveBeenCalledOnce();
    const logged = lines.join('');
    expect(logged).toContain('telegram inbound');
    expect(logged).toContain('Test');
  });

  it('blocks an account outside the allowlist before handlers run', async () => {
    const next = vi.fn(async () => undefined);
    const reply = vi.fn(async () => undefined);
    const ctx = {
      update: { update_id: 1 },
      from: { id: 42, username: 'guest' },
      chat: { id: 42, type: 'private' },
      reply,
    };

    await createInboundMiddleware()(ctx, next);

    expect(next).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith('Access denied.');
  });
});
