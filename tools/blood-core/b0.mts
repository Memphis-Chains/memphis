// Reproducible, unsigned 1.x exports. Never open a live profile.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { canonicalHash } from '../../src/core/chain-hash.js';
import { type ChainBlock, validateChainSnapshot } from '../../src/infra/storage/chain-adapter.js';
import { archiveFileName } from '../../src/infra/storage/chain-archive-format.js';
import { verifyChainArchive } from '../../src/infra/storage/chain-archive-verify.js';

const native = createRequire(import.meta.url)('../../crates/memphis-napi/index.node') as {
  chain_validate(block: string, previous?: string): string;
};
const executable = fileURLToPath(new URL('../../engine/blood/memphis', import.meta.url));
const python = fileURLToPath(new URL('./recover_snapshot.py', import.meta.url));
const genesis = '0'.repeat(64);
const expected = {
  first: 'Pierwsza wiadomość przed rotacją.',
  messages: Array.from({ length: 101 }, (_, n) => 4950 + n),
  restricted: 'Prywatny znacznik B0',
  previous: { value: 40, source: 1, supersedes: 0 },
  limit: { value: 30, source: 2, supersedes: 1 },
  reason: 'Zmniejszenie budżetu',
};

function fixture(chain: 'journal' | 'decisions', count: number): ChainBlock[] {
  const blocks: ChainBlock[] = [];
  for (let index = 0; index < count; index++) {
    const data =
      chain === 'decisions'
        ? {
            type: 'decision',
            content: index ? 'limit 1 30' : 'limit 0 40',
            tags: ['b0', index ? expected.reason : 'Początkowy budżet'],
          }
        : {
            type: 'journal',
            content:
              index === 4950
                ? expected.first
                : index === 9001
                  ? expected.restricted
                  : index === 5000
                    ? 'Zażółć gęślą jaźń. '.repeat(1024)
                    : 'Wpis ' + index,
            tags: expected.messages.includes(index)
              ? ['session:b0', index < 5000 ? 'model:a' : 'model:b']
              : index === 9001
                ? ['private']
                : [],
          };
    const block = {
      index,
      chain,
      timestamp: new Date(Date.UTC(2026, 11, 30) + Math.floor(index / 3) * 1000).toISOString(),
      data,
      prev_hash: blocks.at(-1)?.hash ?? genesis,
    };
    blocks.push({ ...block, hash: canonicalHash(block) });
  }
  return blocks;
}

function lines(blocks: ChainBlock[]) {
  return blocks.map((b) => JSON.stringify(b)).join('\n') + '\n';
}

function valid(block: ChainBlock, prev?: ChainBlock) {
  const result = JSON.parse(
    native.chain_validate(JSON.stringify(block), prev && JSON.stringify(prev)),
  );
  return result.data?.valid === true;
}

function run(cmd: string, args: string[], input: string, status = 0) {
  // A denied caller exits before reading stdin. A pipe could race with that
  // exit (EPIPE), so give each process a fresh read-only file descriptor.
  const file = join(dir, 'input.jsonl');
  writeFileSync(file, input, { flag: 'wx', mode: 0o600 });
  const fd = openSync(file, 'r');
  unlinkSync(file);
  const res = (() => {
    try {
      const child = spawnSync(cmd, args, {
        stdio: [fd, 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 30000,
      });
      if (args.includes('project-denied') || args.includes('b0-denied')) {
        assert.equal(child.stdout, 'null\n');
        assert.equal(child.stderr, '');
        // The child's descriptor shares its offset with ours.
        if (input.length) {
          const bytes = Buffer.from(input);
          const unread = Buffer.alloc(bytes.length);
          assert.equal(readSync(fd, unread, 0, bytes.length, null), bytes.length);
          assert.deepEqual(unread, bytes);
        }
      }
      return child;
    } finally {
      closeSync(fd);
    }
  })();
  if (res.error) throw res.error;
  assert.equal(res.status, status, cmd + ' ' + args.join(' ') + ' ' + res.stderr.slice(0, 200));
  if (status !== 0) {
    assert.equal(res.stdout, '');
    return;
  }
  return JSON.parse(res.stdout);
}

// P1 is a projection over a verified synthetic export. Only type, tags and
// content are covered by the 1.x data hash. Never infer a case from the session.
type Sample = { type: 'journal' | 'decision'; content: string; tags: string[] };

const note = (id: string, session: string, content: string): Sample => ({
  type: 'journal',
  content,
  tags: ['case:' + id, 'session:' + session],
});

function limit(id: string, prior: number, value: number, reason: string): Sample {
  return {
    type: 'decision',
    content: 'limit ' + prior + ' ' + value,
    tags: [
      'case:' + id,
      'revision:' + (prior + 1),
      prior === 0 ? 'initial' : 'supersedes:' + id + '/' + prior,
      reason,
    ],
  };
}

function p1Fixture(samples: Sample[]) {
  const chains: Record<string, ChainBlock[]> = { journal: [], decisions: [] };
  const blocks = samples.map((data) => {
    const chain = data.type === 'journal' ? 'journal' : 'decisions';
    const rows = chains[chain];
    const block = {
      index: rows.length,
      chain,
      timestamp: '2027-01-01T00:00:00.000Z',
      data,
      prev_hash: rows.at(-1)?.hash ?? genesis,
    };
    const result = { ...block, hash: canonicalHash(block) };
    rows.push(result);
    return result;
  });
  for (const [chain, rows] of Object.entries(chains)) {
    assert.deepEqual(validateChainSnapshot(chain, rows), rows);
    for (const [index, b] of rows.entries()) assert(valid(b, rows[index - 1]));
  }
  const header = 'p1 ' + chains.journal.length + ' ' + chains.decisions.length + '\n';
  return { header, blocks, input: header + lines(blocks), decisions: chains.decisions };
}

function p1Evidence(block: ChainBlock, source: number, value: number, reason: string) {
  return {
    limit: { value, source, supersedes: source - 1 },
    index: block.index,
    hash: block.hash,
    reason,
  };
}

function verifyCases() {
  const a = note('A', 'shared', 'Warsztaty szachowe');
  const b = note('B', 'shared', 'Prywatna sprawa B');
  const a2 = note('A', 'after-restart', 'Druga sesja A');
  const start = limit('A', 0, 40, 'Początkowy budżet');
  const other = limit('B', 0, 70, 'Limit B');
  const edit = limit('A', 1, 30, 'Zmniejszenie budżetu');
  const normal = p1Fixture([a, start, b, other, a2, edit]);
  const reversed = p1Fixture([b, a2, other, start, edit, a, note('B', 'another', 'Drugi wpis B')]);
  const third = p1Fixture([a, start, edit, b, other, limit('A', 2, 24, 'Koszt dwóch zestawów')]);
  const demo = readFileSync(new URL('./example.p1', import.meta.url), 'utf8');
  assert.equal(demo, normal.input);

  function compare(input: string, id: string, view: unknown) {
    const args = ['project', id];
    const reference = run('python3', ['-B', python, ...args], input);
    assert.deepEqual(reference, view);
    for (let pass = 0; pass < 2; pass++) assert.deepEqual(run(executable, args, input), reference);
  }

  for (const sample of [normal, reversed]) {
    const swapped = sample === reversed;
    const [first, second, last] = sample.decisions;
    compare(sample.input, 'A', {
      schema: 1,
      case_id: 'A',
      messages: swapped ? [1, 2] : [0, 2],
      first: swapped ? a2.content : a.content,
      previous: p1Evidence(swapped ? second : first, 1, 40, start.tags[3]),
      current: p1Evidence(last, 2, 30, edit.tags[3]),
    });
    compare(sample.input, 'B', {
      schema: 1,
      case_id: 'B',
      messages: swapped ? [0, 3] : [1],
      first: b.content,
      previous: null,
      current: p1Evidence(swapped ? first : second, 1, 70, other.tags[3]),
    });
    compare(sample.input, 'C', null);
  }
  compare(third.input, 'A', {
    schema: 1,
    case_id: 'A',
    messages: [0],
    first: a.content,
    previous: p1Evidence(third.decisions[1], 2, 30, edit.tags[3]),
    current: p1Evidence(third.decisions[3], 3, 24, 'Koszt dwóch zestawów'),
  });
  for (const id of ['A', 'B', 'C']) {
    for (const input of ['', 'not a profile', demo]) {
      const args = ['project-denied', id];
      assert.equal(run(executable, args, input), null);
      assert.equal(run('python3', ['-B', python, ...args], input), null);
    }
  }

  // Re-hash semantic conflicts so they pass both 1.x validators. A bad
  // suffix in B must invalidate A too, without printing a partial result.
  const cross = limit('B', 1, 22, 'Cudza korekta');
  cross.tags[2] = 'supersedes:A/1';
  const stale = limit('A', 1, 20, 'Konflikt');
  const gap = limit('A', 3, 20, 'Luka');
  const advanced = limit('B', 1, 21, 'Zmiana');
  const bad = [
    ...[
      cross,
      stale,
      gap,
      { ...advanced, content: 'limit 0 30' },
      { ...advanced, content: 'halt' },
      note('A/1', 'invalid', 'bad id'),
      { ...b, tags: ['case:A', 'case:B'] },
      { ...a, tags: ['case:A', 'session:'] },
    ].map((row) => p1Fixture([a, start, b, other, edit, row]).input),
    normal.header + lines(normal.blocks.slice(0, -1)),
    normal.header + lines(normal.blocks.map((row, i) => (i === 4 ? { ...row, index: 3 } : row))),
    normal.header +
      lines(normal.blocks.map((row, i) => (i === 5 ? { ...row, prev_hash: genesis } : row))),
    demo.replace('p1 3 3', 'p1 2 4'),
    demo.replace('p1 3 3', 'p2 3 3'),
    demo.replace('"index":0', '"other":1,"index":0'),
    demo.replace('"index":0', '"index":0,"index":0'),
    demo.slice(0, -1),
    demo.slice(0, -5) + '\n',
  ];
  for (const input of bad) {
    run(executable, ['project', 'A'], input, 2);
    run('python3', ['-B', python, 'project', 'A'], input, 2);
  }
  console.log(JSON.stringify({ cases: 2, profiles: 3, views: 7, denied: 9, rejected: bad.length }));
}

const source = fixture('journal', 9998);
const decisions = validateChainSnapshot('decisions', fixture('decisions', 2));
const dir = mkdtempSync(join(tmpdir(), 'memphis-b0-'));
const path = join(dir, archiveFileName('journal', 0, 4999, '2026-12-31T12-00-00-000Z'));
writeFileSync(path, gzipSync(lines(source.slice(0, 5000))), { flag: 'wx', mode: 0o600 });
try {
  const archive = await verifyChainArchive(path, {
    expectedChain: 'journal',
    checkNameRange: true,
  });
  assert.equal(archive.blocksChecked, 5000);
  const journal = validateChainSnapshot('journal', [...archive.blocks, ...source.slice(5000)]);
  assert.deepEqual(journal, source);
  for (const chain of [journal, decisions]) {
    for (const [index, b] of chain.entries())
      assert(valid(b, chain[index - 1]), b.chain + ' #' + index);
  }

  const profile = lines([...journal, ...decisions]);
  const sha256 = createHash('sha256').update(profile).digest('hex');
  assert.equal(sha256, '8d9ae6df960a4df99cc21224b66bd329cca92d599175ace0db57e6fa3b7db994');
  for (let pass = 0; pass < 2; pass++) assert.deepEqual(run(executable, ['b0'], profile), expected);
  assert.deepEqual(run('python3', ['-B', python], profile), expected);
  // An unprivileged caller never gets a parser oracle or the snapshot.
  for (const input of ['', 'bad', profile])
    assert.equal(run(executable, ['b0-denied'], input), null);

  const edge = journal[5000];
  const corrupt = { ...edge, data: { ...edge.data, content: 'changed' } };
  const { hash: oldHash, ...unlinked } = { ...edge, prev_hash: genesis };
  const wrongLink = { ...unlinked, hash: canonicalHash(unlinked) };
  assert.notEqual(wrongLink.hash, oldHash);
  for (const bad of [corrupt, wrongLink, journal[5001]]) {
    assert.throws(() => validateChainSnapshot('journal', [...archive.blocks, bad]));
    assert(!valid(bad, journal[4999]));
    const damaged = profile.replace(JSON.stringify(edge), JSON.stringify(bad));
    run('python3', ['-B', python], damaged, 2);
    // Blood consumes verified bytes. A content-only forgery is caught upstream.
    if (bad !== corrupt) run(executable, ['b0'], damaged, 2);
  }
  run(executable, ['b0'], profile.trimEnd().slice(0, -1), 2);
  const index = journal
    .filter((b) => (b.data.tags as string[]).includes('session:b0'))
    .map((b) => b.index);
  assert.deepEqual(index, expected.messages);
  const stale = [...index];
  stale[50] = stale[49];
  const checkIndex = (candidate: number[]) =>
    candidate.length === index.length && candidate.every((v, i) => v === index[i])
      ? 'ok'
      : 'rebuild';
  assert.equal(checkIndex(stale), 'rebuild');
  assert.equal(checkIndex(expected.messages), 'ok');
  assert.equal(lines([...source, ...decisions]), profile);
  console.log(
    JSON.stringify({
      sha256,
      blocks: 10000,
      archived: archive.blocksChecked,
      messages: index.length,
      limit: expected.limit.value,
      denied: true,
      damaged: 3,
      staleIndex: checkIndex(stale),
    }),
  );
  verifyCases();
} finally {
  unlinkSync(path);
  rmdirSync(dir);
}
