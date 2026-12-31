// Reproducible, unsigned 1.x exports. Never open a live profile.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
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
      return spawnSync(cmd, args, {
        stdio: [fd, 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 30000,
      });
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
} finally {
  unlinkSync(path);
  rmdirSync(dir);
}
