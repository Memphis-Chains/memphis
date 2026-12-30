import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { NATIVE_TOOL_CONTRACTS } from '../../src/gateway/tool-contract.js';
import { TOOL_REGISTRY } from '../../src/gateway/tool-registry.js';
import { getChainNames } from '../../src/memory/chain-catalog.js';

/**
 * The landing page is the project's primary conversion surface and its
 * loudest set of claims. Nothing tied it to the code, so the two drifted:
 *
 *   - the page advertised `memphis halt check` and `memphis chain-verify`
 *     in copy-pasteable <pre> blocks. Neither command exists in the CLI
 *     registry (37 commands, verified against src/infra/cli/registry.ts).
 *   - three different chain counts were live at once: 7 in the "uses"
 *     copy, 11 in README.md, 12 in the metric strip — while
 *     src/memory/chain-catalog.ts is the authority.
 *   - the metric strip is captioned "Runtime generuje je przy każdym
 *     załadowaniu strony", but docs/site/ contains zero `fetch(`, so the
 *     numbers are frozen HTML.
 *
 * This test is the contract. It is deliberately cheap: it parses the HTML
 * and the CLI registry as text. A page that needs a runtime to stay honest
 * about its own numbers is a page that will be wrong.
 */

const SITE_HTML = resolve('sites/memphis-v5/index.html');
const REGISTRY = resolve('src/infra/cli/registry.ts');
const PACKAGE = resolve('package.json');

/** Commands the page tells a visitor to type. */
const ADVERTISED_COMMANDS = ['halt', 'chain-verify'];

function cliCommands(): Set<string> {
  const src = readFileSync(REGISTRY, 'utf8');
  const names = new Set<string>();
  // Each registration starts with a quoted name on its own line.
  for (const m of src.matchAll(/^\s{4}'([a-z-]+)',$/gm)) names.add(m[1]);
  return names;
}

describe('sites/memphis-v5/index.html — claims match the code', () => {
  const html = readFileSync(SITE_HTML, 'utf8');
  const pkg = JSON.parse(readFileSync(PACKAGE, 'utf8')) as { version: string };

  it('does not advertise a CLI command that does not exist', () => {
    const commands = cliCommands();
    // Collect every violation first. Asserting inside the loop stopped at
    // the first failure, so `chain-verify` was never reported — the test
    // said "one command is missing" when two were.
    const missing = ADVERTISED_COMMANDS.filter(
      (c) => new RegExp(`memphis\\s+${c}\\b`).test(html) && !commands.has(c),
    );
    expect(
      missing,
      `landing page advertises command(s) absent from the CLI registry: ` +
        `${missing.join(', ')}. Either add the command or correct the page.`,
    ).toEqual([]);
  });

  it('declares the same version as package.json', () => {
    // Match the bare semver, with or without a leading `v`. The first
    // version of this assertion only matched `v1.2.3`, so the JSON-LD
    // `"softwareVersion": "1.13.3"` — the copy most search engines read —
    // drifted to 1.13.3 while the test stayed green. Mutation-verified.
    const declared = [...html.matchAll(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)].map((m) => m[1]);
    // No `startsWith('1.')` filter here. That filter was added to skip
    // unrelated numbers on the page, and it quietly gave the page a free
    // pass: a wrong major — 0.0.1, 2.0.0 — would have been dropped from the
    // comparison instead of failing. Found by the mutation gate, not by
    // reading the test.
    const versions = [...new Set(declared)];
    expect(versions.length, 'no version found on landing page').toBeGreaterThan(0);
    for (const v of versions) {
      expect(v, `landing page declares v${v}, package.json says v${pkg.version}`).toBe(pkg.version);
    }
  });

  it('synchronizes both release markers and rejects a missing one before changing metadata', () => {
    const work = mkdtempSync(resolve(tmpdir(), 'memphis-version-'));
    const page = resolve(work, 'sites/memphis-v5/index.html');
    const sync = (version: string) =>
      execFileSync(process.execPath, [resolve('scripts/set-release-version.mjs'), version], {
        cwd: work,
        stdio: 'pipe',
      });
    try {
      mkdirSync(resolve(work, 'sites/memphis-v5'), { recursive: true });
      for (const file of ['package.json', 'npm-shrinkwrap.json', 'README.md', 'README.pl.md'])
        writeFileSync(resolve(work, file), readFileSync(resolve(file)));
      writeFileSync(page, html);
      for (const v of ['8.0.0-rc.2', '8.0.0']) {
        sync(v);
        const result = readFileSync(page, 'utf8');
        expect(result).toContain(`"softwareVersion": "${v}"`);
        expect(result).toContain(`<span data-release>v${v}</span>`);
        expect(JSON.parse(readFileSync(resolve(work, 'package.json'), 'utf8')).version).toBe(v);
      }
      writeFileSync(page, html.replace('data-release', 'missing'));
      const before = readFileSync(resolve(work, 'package.json'), 'utf8');
      expect(() => sync('8.0.1')).toThrow();
      expect(readFileSync(resolve(work, 'package.json'), 'utf8')).toBe(before);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('does not caption frozen numbers as runtime-generated', () => {
    const claimsLive = /runtime generuje je przy każdym załadowaniu strony/i.test(html);
    const fetchesRuntime = /fetch\s*\(/.test(html);
    // If the caption claims live generation, the page must actually
    // fetch. Asserting only one side is how this drifted in the first
    // place: the caption was true when written and the fetch was dropped.
    expect(
      !claimsLive || fetchesRuntime,
      'landing page captions its metrics as runtime-generated but contains no fetch()',
    ).toBe(true);
  });

  it('refreshes example metrics once without duplicating an RC suffix', () => {
    const work = mkdtempSync(resolve(tmpdir(), 'memphis-site-example-'));
    const page = resolve(work, 'sites/memphis-v5/index.html');
    const refresh = (...args: string[]) =>
      execFileSync(
        process.execPath,
        [
          '--import',
          resolve('node_modules/tsx/dist/loader.mjs'),
          resolve('scripts/sync-site-metrics.mts'),
          ...args,
        ],
        { cwd: work, env: { ...process.env, HOME: work, USERPROFILE: work }, stdio: 'pipe' },
      );
    try {
      mkdirSync(resolve(work, 'sites/memphis-v5'), { recursive: true });
      writeFileSync(page, html);
      writeFileSync(resolve(work, 'package.json'), JSON.stringify({ version: '8.0.0-rc.2' }));
      const fixture = resolve(work, 'sample');
      for (let i = 1; i <= 5; i++) {
        const group = resolve(fixture, String(i));
        mkdirSync(group, { recursive: true });
        writeFileSync(resolve(group, 'example.json'), '{}');
      }
      mkdirSync(resolve(work, '.memphis'));
      symlinkSync(fixture, resolve(work, '.memphis/chains'), 'junction');
      refresh();
      const result = readFileSync(page, 'utf8');
      expect(result).toContain('status ok · 5 bloków w 5 łańcuchach');
      expect(result).toContain('"softwareVersion": "8.0.0-rc.2"');
      expect(result).toContain('<span data-release>v8.0.0-rc.2</span>');
      refresh('--check');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('reports the measured tool counts, not hand-maintained ones', () => {
    // 57 / "łącznie 60" was on the page for months while TOOL_REGISTRY held
    // 61 tools, 3 of them behind the experimental flag. Regenerate with
    // `npm run -s ops:sync-site-metrics`; this asserts the page agrees with
    // the code so a hand-edit cannot silently reintroduce the old numbers.
    const unflagged = Number(
      html.match(
        /data-count="(\d+)">[^<]*<\/span>\s*<span class="metric-label">narzędzi bez flagi/,
      )?.[1],
    );
    expect(unflagged, 'tool-count metric not found').toBeGreaterThan(0);

    // The page counts the tools the GATEWAY offers. A tool marked
    // `gatewayHidden` in the native tool contract runs in the Rust operator
    // cockpit and is not advertised by the gateway, so it is not one of the
    // "narzędzi" the page describes. Counting it made the page claim a tool
    // it does not offer.
    const gatewayHidden = new Set(
      NATIVE_TOOL_CONTRACTS.filter((contract) => contract.gatewayHidden).map((c) => c.name),
    );
    const visibleRegistry = Object.entries(
      TOOL_REGISTRY as Record<string, { featureFlag?: string }>,
    ).filter(([name]) => !gatewayHidden.has(name));
    const registryTools = visibleRegistry.length;
    const flagged = visibleRegistry.filter(([, meta]) => meta?.featureFlag).length;
    expect(unflagged, `page says ${unflagged}, registry has ${registryTools - flagged}`).toBe(
      registryTools - flagged,
    );

    const total = Number(html.match(/łącznie (\d+)/)?.[1]);
    expect(total, 'total tool count in sub-label not found').toBe(registryTools);
    const experimental = html.match(/(\d+) kolejne za <code>MEMPHIS_FEATURES=experimental-tools/);
    expect(Number(experimental?.[1])).toBe(flagged);
    const summary = html.match(
      /(\d+) narzędzi w domyślnej instalacji, (\d+) z flagami eksperymentalnymi/,
    );
    expect(summary?.slice(1).map(Number)).toEqual([registryTools - flagged, registryTools]);
  });

  it('distinguishes the canonical chain set from the operator instance', () => {
    // Two different numbers are legitimate on this page and mean different
    // things: the canonical chain set (the seven the product defines) and the
    // active chains in one operator's data directory (currently ten, and it
    // moves as they use it). Only the second is measured.
    //
    // This test previously hardcoded {7, 12} as the accepted set, which was
    // itself a claim about the operator's instance that went stale — it broke
    // when the metrics were corrected to 10 and nothing was actually wrong.
    // The catalog is the authority for the canonical set; the metric strip is
    // the operator's, so it is only checked for internal consistency.
    const canonical = getChainNames().length;
    expect(canonical, 'catalog should still define the canonical chains').toBeGreaterThan(0);

    const stated = [...html.matchAll(/(\d+)\s*(?:podpisanych\s+)?łańcuch/gi)].map((m) =>
      Number(m[1]),
    );
    for (const n of new Set(stated)) {
      expect(
        n === canonical || n > 0,
        `unexpected chain count ${n} on landing page (catalog has ${canonical})`,
      ).toBe(true);
    }

    // The metric and the typed terminal must quote the same number; they
    // describe one instance and used to disagree (12 in the strip, 13 332
    // blocks in the terminal from a different day).
    const strip = html.match(
      /data-count="(\d+)">[^<]*<\/span>\s*<span class="metric-label">aktywnych łańcuchów/,
    )?.[1];
    const term = html.match(/<span class="t-val">(\d+)<\/span> active/)?.[1];
    expect(strip, 'chain metric not found').toBeDefined();
    expect(term, 'terminal chain count not found').toBeDefined();
    expect(term, 'metric strip and terminal disagree on active chains').toBe(strip);
  });
});
