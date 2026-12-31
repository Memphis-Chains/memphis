/**
 * The build stamp — unit tests.
 *
 * The stamp is what turns "is the deployed artifact the repository?" from a
 * question about commit order into a question about content. These tests pin
 * the three ways a digest can disagree with the tree (changed / added /
 * removed) and the two things a stamp must never do: cover build artifacts
 * as if they were sources, and read back a stamp it cannot trust.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DIST_STAMP_RELATIVE_PATH,
  diffStamps,
  hashSourceTrees,
  readBuildStamp,
  writeBuildStamp,
} from '../../src/infra/audit/build-stamp.js';

describe('build stamp', () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'memphis-stamp-'));
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await mkdir(path.join(repo, 'crates'), { recursive: true });
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n', 'utf8');
    await writeFile(path.join(repo, 'crates', 'b.rs'), 'pub fn b() {}\n', 'utf8');
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('covers both source trees and ignores build artifacts inside them', async () => {
    await writeFile(path.join(repo, 'crates', 'napi.node'), 'binary\n', 'utf8');
    await mkdir(path.join(repo, 'crates', 'target'), { recursive: true });
    await writeFile(path.join(repo, 'crates', 'target', 'out.js'), 'built\n', 'utf8');

    const stamp = await writeBuildStamp({ repoRoot: repo, label: 'dist', head: 'abc123' });
    expect(Object.keys(stamp.files).sort()).toEqual(['crates/b.rs', 'src/a.ts']);
    expect(stamp.head).toBe('abc123');
  });

  it('names a file whose content changed after the stamp', async () => {
    const stamp = await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n', 'utf8');

    const diff = diffStamps(stamp.files, await hashSourceTrees(repo));
    expect(diff.changed).toEqual(['src/a.ts']);
    expect(diff.files).toEqual(['src/a.ts']);
  });

  it('names an added and a removed file', async () => {
    const stamp = await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    await writeFile(path.join(repo, 'src', 'new.ts'), 'export const n = 1;\n', 'utf8');
    await rm(path.join(repo, 'crates', 'b.rs'));

    const diff = diffStamps(stamp.files, await hashSourceTrees(repo));
    expect(diff.added).toEqual(['src/new.ts']);
    expect(diff.removed).toEqual(['crates/b.rs']);
    expect(diff.files).toEqual(['crates/b.rs', 'src/new.ts']);
  });

  it('reads back what it wrote', async () => {
    await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    const stamp = await readBuildStamp(repo, DIST_STAMP_RELATIVE_PATH);
    expect(stamp?.label).toBe('dist');
    expect(Object.keys(stamp?.files ?? {})).toHaveLength(2);
  });

  it('refuses a stamp it cannot trust', async () => {
    await writeBuildStamp({ repoRoot: repo, label: 'dist' });
    await writeFile(
      path.join(repo, DIST_STAMP_RELATIVE_PATH),
      JSON.stringify({ schemaVersion: 99, label: 'dist', builtAt: 'x', files: {} }),
      'utf8',
    );
    expect(await readBuildStamp(repo, DIST_STAMP_RELATIVE_PATH)).toBeNull();

    await writeFile(path.join(repo, DIST_STAMP_RELATIVE_PATH), 'not json', 'utf8');
    expect(await readBuildStamp(repo, DIST_STAMP_RELATIVE_PATH)).toBeNull();
  });

  it('covers crates only for the TUI label', async () => {
    const stamp = await writeBuildStamp({ repoRoot: repo, label: 'tui' });
    expect(Object.keys(stamp.files)).toEqual(['crates/b.rs']);
  });
});
