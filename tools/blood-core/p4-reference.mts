// Local 1.x reference. Only the four synthetic blocks supplied by p4.py.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import Database from 'better-sqlite3';

import { canonicalHash, type HashableBlock } from '../../src/core/chain-hash.js';
import { deriveExactSearchEntry } from '../../src/infra/memory/exact-search.js';
import { runMigrations } from '../../src/infra/storage/sqlite/client.js';
import { SqliteMemorySearchRepository } from '../../src/infra/storage/sqlite/repositories/memory-search-repository.js';

// Match P4's strict policy in this subprocess only.
process.env.RUST_CHAIN_REQUIRE_SIGNATURES = 'true';
process.env.RUST_CHAIN_SIGNER_ALLOWLIST = '';
const native = createRequire(import.meta.url)('../../crates/memphis-napi/index.node') as {
  chain_validate(block: string, previous?: string): string;
};
type Vector = HashableBlock & { hash: string; signature: string; signer: string };
const blocks: Vector[] = JSON.parse(readFileSync(0, 'utf8'));
assert.equal(blocks.length, 4);
const db = new Database(':memory:');
try {
  runMigrations(db);
  runMigrations(db);
  const index = new SqliteMemorySearchRepository(db);
  let previous: string | undefined;
  for (const block of blocks) {
    const { timestamp, chain, data, prev_hash } = block;
    assert.equal(
      block.hash,
      canonicalHash({ index: block.index, timestamp, chain, data, prev_hash }),
    );
    assert.equal(block.chain, 'journal');
    assert.ok(block.signer && block.signature);
    const valid = (value: Vector) =>
      JSON.parse(native.chain_validate(JSON.stringify(value), previous)).data?.valid === true;
    assert.ok(valid(block));
    assert.ok(!valid({ ...block, signature: '00'.repeat(64) }));
    const entry = deriveExactSearchEntry(block);
    assert.ok(entry);
    index.upsert(entry);
    previous = JSON.stringify(block);
  }
  const hits = index.search(' budżet ', 10, 'journal');
  assert.deepEqual(
    hits.map((hit) => hit.blockIndex),
    [2, 0],
  );
  assert.ok(hits.every((hit) => hit.snippet.toLowerCase().includes('[budżet]')));
  assert.equal(index.search('zmiana "planu"', 1, 'journal')[0]?.blockIndex, 3);
  assert.equal(index.search('budżet OR jutro', 10, 'journal').length, 0);
  process.stdout.write(db.serialize());
} finally {
  db.close();
}
