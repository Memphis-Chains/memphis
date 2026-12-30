import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  inspectCredential,
  probeCredential,
  probeProvider,
} from '../../../providers/diagnostics.js';

type RouteReply = {
  raw?: Pick<ServerResponse, 'once' | 'off' | 'destroyed' | 'writableFinished'>;
  status: (code: number) => { send: (payload: unknown) => unknown };
};

type RouteRequest = {
  body?: unknown;
  query?: unknown;
  ip?: string;
  id?: string;
  signal?: AbortSignal;
  raw?: Pick<IncomingMessage, 'complete' | 'aborted'>;
};

type RouteApp = {
  get: (
    path: string,
    handler: (request: RouteRequest, reply: RouteReply) => Promise<unknown> | unknown,
  ) => unknown;
  post: (
    path: string,
    handler: (request: RouteRequest, reply: RouteReply) => Promise<unknown> | unknown,
  ) => unknown;
};

const PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function parseProvider(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const provider = value.trim().toLowerCase();
  return PROVIDER_NAME_PATTERN.test(provider) ? provider : null;
}

/** A POST body can finish before the client disconnects. Observe the actual
 * response socket close as well as Fastify's own request cancellation signal.
 * A completed response is not a cancellation.
 */
async function withRequestCancellation<T>(
  request: RouteRequest,
  reply: RouteReply,
  run: (options: { signal?: AbortSignal }) => Promise<T>,
): Promise<T> {
  const requestSignal = request.signal;
  if (!reply.raw) return run(requestSignal ? { signal: requestSignal } : {});
  const raw = reply.raw;
  const controller = new AbortController();
  const onClose = () => {
    if (!raw.writableFinished) controller.abort();
  };
  raw.once('close', onClose);
  if (raw.destroyed) onClose();
  const onRequestAbort = () => {
    const reason = requestSignal?.reason;
    // In the installed Fastify implementation a generic AbortError comes
    // from IncomingMessage 'close', which Node can emit after a fully
    // consumed POST body even while the response is healthy. For that case
    // the response close is the authoritative disconnect signal. Explicit
    // timeout reasons and incomplete/aborted requests still cancel.
    if (
      request.raw?.complete &&
      !request.raw.aborted &&
      !raw.destroyed &&
      reason?.name === 'AbortError'
    )
      return;
    controller.abort(reason);
  };
  requestSignal?.addEventListener('abort', onRequestAbort, { once: true });
  if (requestSignal?.aborted) onRequestAbort();
  try {
    return await run({ signal: controller.signal });
  } finally {
    raw.off('close', onClose);
    requestSignal?.removeEventListener('abort', onRequestAbort);
  }
}

/**
 * Safe credential/provider diagnostics (S3).
 *
 * All three endpoints return the fixed operation DTO. The provider argument
 * selects a configured adapter; no arbitrary URL, key or callback is accepted.
 * Responses are authenticated per apiAuthPolicy and the paid remote probe is
 * also rate-limited by the server's sensitive limiter.
 */
export function registerProviderDiagnosticRoutes(app: RouteApp): void {
  app.get('/v1/providers/inspect', (request, reply) => {
    const query = (request.query ?? {}) as { provider?: unknown };
    const provider = parseProvider(query.provider);
    if (!provider) {
      return reply.status(400).send({
        ok: false,
        error: 'provider query parameter is required',
        code: 'VALIDATION_ERROR',
      });
    }
    return inspectCredential(provider, process.env);
  });

  app.post('/v1/providers/credential-probe', async (request, reply) => {
    const body = (request.body ?? {}) as { provider?: unknown };
    const provider = parseProvider(body.provider);
    if (!provider) {
      return reply.status(400).send({
        ok: false,
        error: 'provider is required',
        code: 'VALIDATION_ERROR',
      });
    }
    return withRequestCancellation(request, reply, (options) =>
      probeCredential(provider, options, process.env),
    );
  });

  app.post('/v1/providers/probe', async (request, reply) => {
    const body = (request.body ?? {}) as { provider?: unknown };
    const provider = parseProvider(body.provider);
    if (!provider) {
      return reply.status(400).send({
        ok: false,
        error: 'provider is required',
        code: 'VALIDATION_ERROR',
      });
    }
    return withRequestCancellation(request, reply, (options) =>
      probeProvider(provider, options, process.env),
    );
  });
}
