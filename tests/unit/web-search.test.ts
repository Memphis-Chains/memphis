import { afterEach, describe, expect, it, vi } from 'vitest';

import { runMemphisWebSearch } from '../../src/mcp/tools/web-search.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    const html = `<div class="result__body"><a class="result__a" href="https://example.test/a">Example A</a><a class="result__snippet">First snippet</a></div>`;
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
