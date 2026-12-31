/**
 * Writes the build stamp the `deployment-freshness` audit check reads.
 *
 *   tsx scripts/write-build-stamp.mts              # label dist  → dist/.build-stamp.json
 *   tsx scripts/write-build-stamp.mts --target tui # label tui   → target/release/memphis-tui.build-stamp.json
 *
 * Run from the repository root, after the build it describes. The stamp is
 * per-file sha256 of the source trees that build consumed (see
 * src/infra/audit/build-stamp.ts) — the check compares those digests with
 * the tree on disk, so a commit that changes no source file cannot make the
 * build stale and one that does cannot hide.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cwd } from 'node:process';

import {
  DIST_STAMP_RELATIVE_PATH,
  TUI_STAMP_RELATIVE_PATH,
  writeBuildStamp,
} from '../src/infra/audit/build-stamp.js';

const wantsTui =
  process.argv.includes('--target') && process.argv[process.argv.indexOf('--target') + 1] === 'tui';
const repoRoot = cwd();
const label = wantsTui ? 'tui' : 'dist';
const relativePath = wantsTui ? TUI_STAMP_RELATIVE_PATH : DIST_STAMP_RELATIVE_PATH;

if (wantsTui && !existsSync(`${repoRoot}/target/release/memphis-tui`)) {
  console.error('[build-stamp] no target/release/memphis-tui — build it before stamping');
  process.exit(1);
}

let head: string | null = null;
try {
  head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
} catch {
  head = null;
}

const stamp = await writeBuildStamp({ repoRoot, label, head });
console.log(
  `[build-stamp] ${relativePath}: ${Object.keys(stamp.files).length} file(s), head ${head?.slice(0, 8) ?? 'unknown'}`,
);
