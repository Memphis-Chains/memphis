import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { it, expect, onTestFinished } from 'vitest';

import { rebuildExactSearchIndex, searchExactMemory } from '../../src/infra/memory/exact-search.js';
import { appendBlock, verifyChainIntegrity } from '../../src/infra/storage/chain-adapter.js';

it('keeps unrelated records and rolls back an interrupted scoped rebuild', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memphis-reindex-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = { MEMPHIS_DATA_DIR: root, DATABASE_URL: 'file:' + join(root, 'index.db') };
  await appendBlock('journal', { type: 'journal', content: 'Łódź pamięta ponad granicami' }, env);
  await appendBlock(
    'decisions',
    { title: 'Trwałość', choice: 'zachowaj niepowtarzalny znacznik' },
    env,
  );
  expect(rebuildExactSearchIndex({}, env).indexed).toBe(2);
  expect(rebuildExactSearchIndex({ chain: 'journal' }, env).indexed).toBe(1);
  expect(searchExactMemory('niepowtarzalny', 4, env, 'decisions').count).toBe(1);
  expect(() => rebuildExactSearchIndex({ chain: 'niewspierany' }, env)).toThrow();
  // A failing write in the derived SQLite projection cannot destroy old entries.
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(join(root, 'index.db'));
  try {
    db.exec(
      "CREATE TRIGGER stop_rebuild BEFORE INSERT ON memory_search_entries BEGIN SELECT RAISE(ABORT,'stop'); END",
    );
  } finally {
    db.close();
  }
  expect(() => rebuildExactSearchIndex({}, env)).toThrow('stop');
  expect(searchExactMemory('pamięta', 4, env, 'journal').count).toBe(1);
  expect((await verifyChainIntegrity('journal', env)).ok).toBe(true);
});
