/**
 * memphis_web_search — web search via the DuckDuckGo HTML endpoint (no key needed).
 *
 * Decision #699 (2026-12-29): the old shape — a plain GET with a short
 * self-identifying UA — got an HTTP 202 "anomaly" page back: zero results and
 * no error, so the search went silently empty. What was measured returning
 * 200 with 10 results: POST to html.duckduckgo.com/html/ with a full Chromium
 * UA, Accept-Language: pl-PL, a quote_plus form body, and a pause + retry
 * when the 202 anomaly page still answers. Throttling is per-UA.
 */

export type MemphisWebSearchInput = {
  query: string;
  limit?: number;
};

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
};

export type MemphisWebSearchOutput = {
  query: string;
  results: SearchResult[];
  count: number;
  error?: string;
};

export type MemphisWebSearchOptions = {
  /** Retry pause override; tests pass a no-op so the 202 path stays instant. */
  sleep?: (ms: number) => Promise<void>;
};

import { MEMPHIS_WEB_SEARCH_TIMEOUT_MS } from '../../config/env-registry.js';

const MAX_RESULTS = 10;
const SEARCH_ENDPOINT = 'https://html.duckduckgo.com/html/';
// Phase 1.5.3: env-driven via MEMPHIS_WEB_SEARCH_TIMEOUT_MS (default
// 1 min, was 15 s hardcode).
const TIMEOUT_MS = MEMPHIS_WEB_SEARCH_TIMEOUT_MS.read(process.env);

/** Full browser UA — DuckDuckGo anomaly throttling is keyed on the UA string. */
export const DDG_BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
export const DDG_ACCEPT_LANGUAGE = 'pl-PL,pl;q=0.9,en;q=0.8';
/** Pause before each retry when the 202 anomaly page comes back (ms). */
export const DDG_ANOMALY_RETRY_DELAYS_MS: readonly number[] = [4000, 8000];

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Python's quote_plus: spaces become '+', !'()* are percent-encoded. */
export function quotePlus(value: string): string {
  return encodeURIComponent(value)
    .replace(/%20/g, '+')
    .replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function parseHtmlResults(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // DuckDuckGo HTML results use <a class="result__a" href="...">title</a>
  // and <a class="result__snippet" ...>snippet</a>
  const resultBlocks = html.split(/class="result__body"/);

  for (let i = 1; i < resultBlocks.length; i++) {
    const block = resultBlocks[i]!;
    // Extract URL from result__a href
    const urlMatch = block.match(/class="result__a"[^>]*href="([^"]+)"/);
    // Extract title text
    const titleMatch = block.match(/class="result__a"[^>]*>([^<]+)</);
    // Extract snippet
    const snippetMatch = block.match(/class="result__snippet"[^>]*>([^<]*(?:<[^>]*>[^<]*)*)<\/a>/);

    if (urlMatch?.[1] && titleMatch?.[1]) {
      let url = urlMatch[1];
      // DuckDuckGo wraps URLs in a redirect; extract the actual URL
      const uddgMatch = url.match(/uddg=([^&]+)/);
      if (uddgMatch?.[1]) {
        url = decodeURIComponent(uddgMatch[1]);
      }
      results.push({
        title: titleMatch[1].trim(),
        url,
        snippet: snippetMatch?.[1] ? snippetMatch[1].replace(/<[^>]*>/g, '').trim() : '',
      });
    }
  }
  return results;
}

async function fetchSearchPage(query: string): Promise<{ status: number; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(SEARCH_ENDPOINT, {
      method: 'POST',
      headers: {
        'User-Agent': DDG_BROWSER_USER_AGENT,
        'Accept-Language': DDG_ACCEPT_LANGUAGE,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html',
      },
      body: `q=${quotePlus(query)}`,
      signal: controller.signal,
    });
    return { status: response.status, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

export async function runMemphisWebSearch(
  input: MemphisWebSearchInput,
  options: MemphisWebSearchOptions = {},
): Promise<MemphisWebSearchOutput> {
  const limit = Math.min(input.limit ?? 5, MAX_RESULTS);

  if (!input.query || input.query.trim().length === 0) {
    return { query: input.query, results: [], count: 0, error: 'Query is empty' };
  }

  const sleep = options.sleep ?? defaultSleep;

  try {
    let page = await fetchSearchPage(input.query);
    let retries = 0;
    while (page.status === 202 && retries < DDG_ANOMALY_RETRY_DELAYS_MS.length) {
      await sleep(DDG_ANOMALY_RETRY_DELAYS_MS[retries]!);
      retries += 1;
      page = await fetchSearchPage(input.query);
    }

    if (page.status === 202) {
      // Anomaly page: saying nothing about it is how search went silently empty.
      return {
        query: input.query,
        results: [],
        count: 0,
        error: `Search request failed: HTTP 202 (anomaly after ${retries} retries)`,
      };
    }

    if (page.status < 200 || page.status >= 300) {
      return {
        query: input.query,
        results: [],
        count: 0,
        error: `Search request failed: HTTP ${page.status}`,
      };
    }

    const results = parseHtmlResults(page.body).slice(0, limit);

    return {
      query: input.query,
      results,
      count: results.length,
    };
  } catch {
    // Exception text is never projected: the public tool output carries a
    // fixed classification only.
    return {
      query: input.query,
      results: [],
      count: 0,
      error: 'Search failed',
    };
  }
}
