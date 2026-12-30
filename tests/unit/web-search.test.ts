import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DDG_ANOMALY_RETRY_DELAYS_MS,
  quotePlus,
  runMemphisWebSearch,
} from '../../src/mcp/tools/web-search.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const RESULT_HTML = `<div class="result__body"><a class="result__a" href="https://example.test/a">Example A</a><a class="result__snippet">First snippet</a></div>`;

const instantSleep = vi.fn(async (ms: number) => {
  void ms;
});

describe('memphis_web_search error projections', () => {
  it('refuses an empty query before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const out = await runMemphisWebSearch({ query: '   ' });
    expect(out).toEqual({ query: '   ', results: [], count: 0, error: 'Query is empty' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports an HTTP failure with the fixed status message only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('provider sentinel body', { status: 503 })),
    );
    const out = await runMemphisWebSearch({ query: 'test' });
    expect(out.error).toBe('Search request failed: HTTP 503');
    expect(out.error).not.toContain('provider sentinel body');
  });

  it('reports a transport exception as a fixed message without exception text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('synthetic ENETUNREACH sentinel');
      }),
    );
    const out = await runMemphisWebSearch({ query: 'test' });
    expect(out.error).toBe('Search failed');
    expect(out.error).not.toContain('ENETUNREACH');
    expect(out.error).not.toContain('sentinel');
  });

  it('parses DuckDuckGo result blocks on success', async () => {
    const html = RESULT_HTML;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(html, { status: 200 })),
    );
    const out = await runMemphisWebSearch({ query: 'test', limit: 3 });
    expect(out.error).toBeUndefined();
    expect(out.results).toEqual([
      { title: 'Example A', url: 'https://example.test/a', snippet: 'First snippet' },
    ]);
    expect(out.count).toBe(1);
  });
});

describe('memphis_web_search decision #699 recipe', () => {
  it('posts a quote_plus form body with the Chromium UA and pl-PL Accept-Language', async () => {
    const fetchMock = vi.fn(async () => new Response(RESULT_HTML, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await runMemphisWebSearch(
      { query: 'aftermarket.pl registrar whois!' },
      { sleep: instantSleep },
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://html.duckduckgo.com/html/');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toContain('Chrome/120.0.0.0');
    expect(headers['Accept-Language']).toMatch(/^pl-PL/);
    expect(init.body).toBe('q=aftermarket.pl+registrar+whois%21');
  });

  it('quotePlus matches python quote_plus for the characters that differ', () => {
    expect(quotePlus('a b')).toBe('a+b');
    expect(quotePlus('whois!')).toBe('whois%21');
    expect(quotePlus("o'k(1)*")).toBe('o%27k%281%29%2A');
  });

  it('retries the 202 anomaly page after a pause and succeeds on the retry', async () => {
    const sleep = vi.fn(async (ms: number) => {
      void ms;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('anomaly', { status: 202 }))
      .mockResolvedValueOnce(new Response(RESULT_HTML, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await runMemphisWebSearch({ query: 'test' }, { sleep });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(DDG_ANOMALY_RETRY_DELAYS_MS[0]);
    expect(out.count).toBe(1);
    expect(out.error).toBeUndefined();
  });

  it('reports an exhausted 202 anomaly instead of a silent empty success', async () => {
    const sleep = vi.fn(async (ms: number) => {
      void ms;
    });
    const fetchMock = vi.fn(async () => new Response('anomaly', { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await runMemphisWebSearch({ query: 'test' }, { sleep });
    expect(fetchMock).toHaveBeenCalledTimes(DDG_ANOMALY_RETRY_DELAYS_MS.length + 1);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([...DDG_ANOMALY_RETRY_DELAYS_MS]);
    expect(out.error).toBe('Search request failed: HTTP 202 (anomaly after 2 retries)');
    expect(out.count).toBe(0);
  });
});
