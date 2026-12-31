import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it, onTestFinished } from 'vitest';

import { RollbackManager } from '../../src/backup/rollback.js';
import { appendBlock, verifyChainIntegrity } from '../../src/infra/storage/chain-adapter.js';

function temporaryProfile() {
  const root = mkdtempSync(join(tmpdir(), 'mv4-rollback-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

describe('RollbackManager', () => {
  it('refuses to publish a snapshot with an invalid SQLite case index', async () => {
    const root = temporaryProfile();
    writeFileSync(join(root, 'case-index.sqlite'), 'not a database');
    const manager = new RollbackManager(root);
    await expect(manager.createSnapshot()).rejects.toThrow(/Database snapshot failed.*case-index/);
    expect(await manager.listSnapshots()).toEqual([]);
    expect(
      readdirSync(join(root, 'backups', 'snapshots')).filter((f) => f.endsWith('.tar.gz')),
    ).toEqual([]);
  });

  it('snapshots and restores the real Memphis data layout', async () => {
    const root = temporaryProfile();

    mkdirSync(join(root, 'config'), { recursive: true });
    mkdirSync(join(root, 'vault'), { recursive: true });
    mkdirSync(join(root, 'embeddings'), { recursive: true });
    mkdirSync(join(root, 'sessions'), { recursive: true });

    writeFileSync(join(root, 'config', 'agent-profile.json'), '{"agent":"memphis"}', 'utf8');
    const env = { MEMPHIS_DATA_DIR: root };
    const first = await appendBlock('journal', { type: 'journal', content: 'original' }, env);
    writeFileSync(join(root, 'vault', 'entry.json'), '{"ciphertext":"vault-v1"}', 'utf8');
    writeFileSync(join(root, 'embeddings', 'index.json'), '{"dimension":32}', 'utf8');
    writeFileSync(join(root, 'sessions', 'current.json'), '{"messages":1}', 'utf8');
    const indexPath = join(root, 'case-index.sqlite');
    const index = new Database(indexPath);
    try {
      index.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE cases(name TEXT); INSERT INTO cases VALUES('v1')",
      );
    } finally {
      index.close();
    }

    const manager = new RollbackManager(root);
    const snapshotId = await manager.createSnapshot('pre-change');

    const snapshots = await manager.listSnapshots();
    expect(snapshots[0]?.id).toBe(snapshotId);

    const snapshotDir = join(root, 'backups', 'snapshots');
    expect(
      readdirSync(snapshotDir).some(
        (entry) => entry.startsWith(`${snapshotId}-`) && entry.endsWith('.tar.gz'),
      ),
    ).toBe(true);

    writeFileSync(join(root, 'config', 'agent-profile.json'), '{"agent":"mutated"}', 'utf8');
    await appendBlock('journal', { type: 'journal', content: 'later' }, env);
    writeFileSync(join(root, 'vault', 'entry.json'), '{"ciphertext":"vault-v2"}', 'utf8');
    writeFileSync(join(root, 'embeddings', 'index.json'), '{"dimension":64}', 'utf8');
    writeFileSync(join(root, 'sessions', 'current.json'), '{"messages":99}', 'utf8');
    const live = new Database(indexPath, { fileMustExist: true });
    try {
      expect(live.prepare("UPDATE cases SET name='v2'").run().changes).toBe(1);
    } finally {
      live.close();
    }

    const restored = await manager.rollback(snapshotId);
    expect(restored.success).toBe(true);

    expect(readFileSync(join(root, 'config', 'agent-profile.json'), 'utf8')).toContain('memphis');
    expect(await verifyChainIntegrity('journal', env)).toMatchObject({ ok: true, blockCount: 1 });
    const file = String(first.index).padStart(6, '0') + '.json';
    expect(readFileSync(join(root, 'chains', 'journal', file), 'utf8')).toContain(first.hash);
    expect(readFileSync(join(root, 'vault', 'entry.json'), 'utf8')).toContain('vault-v1');
    expect(readFileSync(join(root, 'embeddings', 'index.json'), 'utf8')).toContain('32');
    expect(readFileSync(join(root, 'sessions', 'current.json'), 'utf8')).toContain('"messages":1');
    const copy = new Database(indexPath, { readonly: true });
    try {
      expect(copy.prepare('SELECT name FROM cases').all()).toEqual([{ name: 'v1' }]);
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      copy.close();
    }
    expect(existsSync(join(snapshotDir, `${snapshotId}.json`))).toBe(true);
  });
});
