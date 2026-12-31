---
name: memphis-web-search-ddg
description: Run a DuckDuckGo HTML web search that actually returns results on this host (full Chromium UA + Accept-Language + quote_plus form POST + 202 anomaly retry), via the memphis_web_search handler or the standalone scripts/ddg-search.py fallback. Use when you need web search and memphis_brave_search returns HTTP 422 or a search comes back with zero results.
allowed-tools: Bash, Read, Edit, Grep
---

# Web search via DuckDuckGo HTML (decision #699)

On this host web search is not "call a search tool and trust it": the plain
DuckDuckGo scrape silently returns nothing. Decision #699 locked in the shape
that measurably works. This skill is that recipe.

## Trigger conditions

- You need web results and `memphis_brave_search` returns HTTP 422 (subscription token rejected).
- `memphis_web_search` answers with 0 results (that is the anomaly signature, not an empty web).
- You are on a surface that does not expose `memphis_web_search` at all and still need a search.

## The recipe (measured 2026-12-29)

| Knob            | Value                                                                                                                     | Why                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Endpoint        | `https://html.duckduckgo.com/html/`                                                                                       | lite.duckduckgo.com answers 202; bing.com/search gives 1 x b_algo |
| Method          | `POST`, body `q=<quote_plus>`                                                                                             | the measured 200 path                                             |
| User-Agent      | full Chromium UA: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36` | throttling is per-UA: short UA -> 202 anomaly                     |
| Accept-Language | `pl-PL,pl;q=0.9,en;q=0.8`                                                                                                 | part of the measured 200 header set                               |
| HTTP 202        | pause 4 s, retry; pause 8 s, retry; then report the anomaly                                                               | 202 is an anomaly page, not an empty result set                   |
| Result URL      | unwrap `uddg=` param, HTML-unescape                                                                                       | DDG wraps links in a redirect                                     |

Parsed fields per hit: `title` (`class="result__a"`), `url` (uddg-unwrapped),
`snippet` (`class="result__snippet"`, tags stripped, trimmed to 180 chars).

## How to run it

**Through the tool** — `memphis_web_search {query, limit?}` runs
`src/mcp/tools/web-search.ts:runMemphisWebSearch`, which now carries the recipe.
On an exhausted 202 it returns `Search request failed: HTTP 202 (anomaly after N retries)`
instead of an empty success.

**As a script** (any surface with exec):

```bash
python3 ~/memphis/scripts/ddg-search.py "aftermarket.pl registrar whois"
python3 ~/memphis/scripts/ddg-search.py --limit 3 "some query"
```

JSON out: `{query, status, count, results:[{n,title,url,snippet}]}`. Exit 0 only
when at least one result parsed; exit 1 when the web (or the throttler) answered nothing.

## Rules

- Never report "no results found" on a bare 0 — say which HTTP status came back.
  Silent zero is the exact failure this shapes around.
- Do not "improve" the UA to a shorter one; that is what triggers the 202.
- Do not add a Brave dependency to this path; the Brave key on this host is rejected (422).
- `memphis_web_fetch` already works and needs this recipe only for search, not for fetching a URL you already have.

## Where it lives

- `src/mcp/tools/web-search.ts` — handler (`runMemphisWebSearch`, `quotePlus`, `DDG_*` constants)
- `scripts/ddg-search.py` — standalone fallback (was `/tmp/ddg2.py`, `/tmp` is not durable)
- `tests/unit/web-search.test.ts`, `tests/test_ddg_search.py` — pins for UA/body/202-retry/uddg parsing

## Sidecar contract

- **Sidecar writes:** none — the skill only runs searches and edits repository source.
- **Audit target:** none
