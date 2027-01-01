// Compare the entire S1 or S2 journal with the local 1.x implementation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { canonicalHash, type HashableBlock } from '../../src/core/chain-hash.js';

process.env.RUST_CHAIN_REQUIRE_SIGNATURES = 'true';
process.env.RUST_CHAIN_SIGNER_ALLOWLIST = '';
const native = createRequire(import.meta.url)('../../crates/memphis-napi/index.node') as {
  chain_validate(block: string, previous?: string): string;
};

const rows = readFileSync(0, 'utf8').split('\n');
assert.equal(rows.pop(), '');
const sizes = process.argv.slice(2).map(Number);
if (sizes.length === 0) sizes.push(10000);
assert.ok(sizes.length <= 32);
const starts = new Set<number>();
let total = 0;
for (const size of sizes) {
  assert.ok(Number.isInteger(size) && size > 0 && size <= 10000);
  starts.add(total);
  total += size;
}
assert.ok(total <= 30000);
assert.equal(rows.length, total);
let previous: string | undefined;
let signer: string | undefined;
let hash = '0'.repeat(64);
for (const [index, row] of rows.entries()) {
  const block = JSON.parse(row) as HashableBlock & {
    hash: string;
    signer: string;
    signature: string;
  };
  const { timestamp, chain, data, prev_hash } = block;
  assert.equal(chain, 'journal');
  assert.equal(block.index, index);
  assert.equal(prev_hash, hash);
  assert.equal(timestamp, '2027-01-01T00:00:00Z');
  assert.deepEqual(data, {
    type: 'journal',
    content: `Próba ${index} · Zażółć gęślą jaźń. "S1"`,
    tags: ['s1', `entry:${index}`],
  });
  assert.equal(block.hash, canonicalHash({ index, timestamp, chain, data, prev_hash }));
  if (starts.has(index)) signer = block.signer;
  assert.equal(block.signer, signer);
  assert.equal(JSON.parse(native.chain_validate(row, previous)).data?.valid, true);
  if ([0, 4999, 9999].includes(index)) {
    const changed = JSON.stringify({ ...block, signature: '00'.repeat(64) });
    assert.equal(JSON.parse(native.chain_validate(changed, previous)).data?.valid, false);
  }
  previous = row;
  hash = block.hash;
}
process.stdout.write(JSON.stringify({ count: rows.length, signer, hash }));
