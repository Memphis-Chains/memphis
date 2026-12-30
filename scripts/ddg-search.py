#!/usr/bin/env python3
"""DDG html search via curl — the durable form of the decision #699 fallback.

Why this exact shape (measured 2026-12-29, decision #699):
  - html.duckduckgo.com/html/ with a short UA      -> HTTP 202 anomaly page (0 results)
  - full Chromium UA + Accept-Language: pl-PL + quote_plus form body -> 200, 10 results
  - lite.duckduckgo.com                            -> 202 (anomaly)
  - bing.com/search                                -> 1 x b_algo (useless)
  - memphis_brave_search                           -> HTTP 422 (subscription token rejected)

Anomaly throttling is per-UA, so the UA string is part of the recipe, not a detail.

Usage:
    python3 scripts/ddg-search.py "query terms"
    python3 scripts/ddg-search.py --limit 3 "query terms"

Output: one JSON object {query, status, count, results:[{n,title,url,snippet}]}.
Exit code: 0 only when at least one result was parsed.
"""
from __future__ import annotations

import html
import json
import re
import subprocess
import sys
import time
import urllib.parse

ENDPOINT = "https://html.duckduckgo.com/html/"
BROWSER_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
ACCEPT_LANGUAGE = "pl-PL,pl;q=0.9,en;q=0.8"
ANOMALY_RETRY_DELAYS_S = (4, 8)
MAX_RESULTS = 10


def fetch(query: str, attempt: int = 0) -> tuple[int, str]:
    """POST the query as a form body; pause and retry while DDG answers 202."""
    out = subprocess.run(
        [
            "curl", "-sS", "-A", BROWSER_UA,
            "-H", f"Accept-Language: {ACCEPT_LANGUAGE}",
            "-w", "\n__STATUS__%{http_code}",
            "-d", "q=" + urllib.parse.quote_plus(query),
            ENDPOINT,
        ],
        capture_output=True, text=True, timeout=30,
    ).stdout
    match = re.search(r"__STATUS__(\d+)\s*$", out)
    status = int(match.group(1)) if match else 0
    if status == 202 and attempt < len(ANOMALY_RETRY_DELAYS_S):
        time.sleep(ANOMALY_RETRY_DELAYS_S[attempt])
        return fetch(query, attempt + 1)
    return status, out


def real_url(raw: str) -> str:
    """DDG wraps result links in a redirect; the destination sits in uddg=."""
    url = html.unescape(raw)
    match = re.search(r"uddg=([^&]+)", url)
    return urllib.parse.unquote(match.group(1)) if match else url


def clean(fragment: str) -> str:
    return html.unescape(re.sub(r"<.*?>", "", fragment)).strip()


def parse_results(raw: str, limit: int = MAX_RESULTS) -> list[dict]:
    blocks = re.findall(r'class="result__a" href="(.*?)".*?>(.*?)</a>', raw, re.S)
    snips = re.findall(r'class="result__snippet".*?>(.*?)</a>', raw, re.S)
    results = []
    for i, (raw_url, title) in enumerate(blocks[:limit]):
        results.append(
            {
                "n": i + 1,
                "title": clean(title),
                "url": real_url(raw_url),
                "snippet": clean(snips[i])[:180] if i < len(snips) else "",
            }
        )
    return results


def search(query: str, limit: int = MAX_RESULTS) -> dict:
    status, raw = fetch(query)
    results = parse_results(raw, limit) if status == 200 else []
    return {"query": query, "status": status, "count": len(results), "results": results}


def main(argv: list[str]) -> int:
    args = list(argv)
    limit = MAX_RESULTS
    if "--limit" in args:
        idx = args.index("--limit")
        try:
            limit = max(1, min(MAX_RESULTS, int(args[idx + 1])))
        except (IndexError, ValueError):
            print("usage: ddg-search.py [--limit N] <query>", file=sys.stderr)
            return 2
        del args[idx:idx + 2]
    query = " ".join(args).strip()
    if not query:
        print("usage: ddg-search.py [--limit N] <query>", file=sys.stderr)
        return 2
    payload = search(query, limit)
    print(json.dumps(payload, ensure_ascii=False, indent=1))
    return 0 if payload["count"] > 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
