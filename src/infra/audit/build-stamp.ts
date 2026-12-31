/**
 * H5 · the build stamp — what makes "is the deployed artifact the
 * repository?" a question about CONTENT instead of about order.
 *
 * Measured 2026-12-31: the old check counted commits newer than the newest
 * file in `dist` (`git rev-list --since=<mtime>`). A commit that lands
 * seconds AFTER a build made the check red even though the build carried
 * the change already (the build read the working tree, the commit happened
 * 14 s later), and a stale Rust binary was never looked at, because the
 * check only watched `dist`.
 *
 * A stamp is written by the build itself: per-file sha256 of the source
 * trees that build consumed. The check recomputes the same digests from the
 * tree on disk and compares. A commit that changes nothing in those trees
 * leaves the digest alone — order stops mattering, content starts.
 *
 * Two stamps, two consumers:
 *   dist/.build-stamp.json                          written by `npm run build`
 *   target/release/memphis-tui.build-stamp.json     written by `npm run build:tui`
 *
 * Both live in git-ignored directories: a stamp is a fact about this host's
 * build, not a repository artifact.
 */

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const STAMP_SCHEMA_VERSION = 1 as const;

/** Directories a build consumes; the digest covers exactly these. */
export const DIST_SOURCE_DIRS = ['src', 'crates'] as const;
/** The TUI consumes Rust only. */
export const TUI_SOURCE_DIRS = ['crates'] as const;

export const DIST_STAMP_RELATIVE_PATH = 'dist/.build-stamp.json';
export const TUI_STAMP_RELATIVE_PATH = 'target/release/memphis-tui.build-stamp.json';

/** Build artifacts inside the source trees are outputs, not inputs. */
const IGNORED_SEGMENTS = new Set(['node_modules', '.git', 'target']);
const IGNORED_SUFFIXES = ['.node', '.stamp.json'];

export interface BuildStamp {
  readonly schemaVersion: number;
  readonly label: 'dist' | 'tui';
  readonly builtAt: string;
  readonly head: string | null;
  /** Repository-relative path → sha256 of the file the build consumed. */
  readonly files: Readonly<Record<string, string>>;
}

async function collectFiles(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (IGNORED_SEGMENTS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (IGNORED_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) continue;
    out.push(full);
  }
}

/**
 * sha256 per file over the given trees, keyed by repository-relative path
 * with `/` separators, so the map is comparable across hosts and platforms.
 */
export async function hashSourceTrees(
  repoRoot: string,
  dirs: readonly string[] = DIST_SOURCE_DIRS,
): Promise<Record<string, string>> {
  const files: string[] = [];
  for (const dir of dirs) {
    await collectFiles(path.join(repoRoot, dir), files);
  }
  const digests: Record<string, string> = {};
  for (const file of files.sort()) {
    const key = path.relative(repoRoot, file).split(path.sep).join('/');
    const content = await readFile(file);
    digests[key] = createHash('sha256').update(content).digest('hex');
  }
  return digests;
}

export interface StampDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  /** Every path that moved, sorted as one list. */
  readonly files: readonly string[];
}

/** Compare what a build consumed with what is on disk now. */
export function diffStamps(
  stamped: Readonly<Record<string, string>>,
  live: Readonly<Record<string, string>>,
): StampDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [file, digest] of Object.entries(live)) {
    const before = stamped[file];
    if (before === undefined) added.push(file);
    else if (before !== digest) changed.push(file);
  }
  for (const file of Object.keys(stamped)) {
    if (live[file] === undefined) removed.push(file);
  }
  const files = [...added, ...removed, ...changed].sort();
  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    files,
  };
}

export async function readBuildStamp(
  repoRoot: string,
  relativePath: string,
): Promise<BuildStamp | null> {
  try {
    const raw = await readFile(path.join(repoRoot, relativePath), 'utf8');
    const parsed = JSON.parse(raw) as Partial<BuildStamp>;
    if (parsed.schemaVersion !== STAMP_SCHEMA_VERSION) return null;
    if (parsed.label !== 'dist' && parsed.label !== 'tui') return null;
    if (typeof parsed.builtAt !== 'string') return null;
    if (!parsed.files || typeof parsed.files !== 'object') return null;
    return {
      schemaVersion: parsed.schemaVersion,
      label: parsed.label,
      builtAt: parsed.builtAt,
      head: typeof parsed.head === 'string' ? parsed.head : null,
      files: parsed.files as Record<string, string>,
    };
  } catch {
    return null;
  }
}

export interface WriteBuildStampOptions {
  readonly repoRoot: string;
  readonly label: 'dist' | 'tui';
  readonly head?: string | null;
  readonly now?: Date;
}

export async function writeBuildStamp(options: WriteBuildStampOptions): Promise<BuildStamp> {
  const dirs = options.label === 'tui' ? TUI_SOURCE_DIRS : DIST_SOURCE_DIRS;
  const relativePath = options.label === 'tui' ? TUI_STAMP_RELATIVE_PATH : DIST_STAMP_RELATIVE_PATH;
  const stamp: BuildStamp = {
    schemaVersion: STAMP_SCHEMA_VERSION,
    label: options.label,
    builtAt: (options.now ?? new Date()).toISOString(),
    head: options.head ?? null,
    files: await hashSourceTrees(options.repoRoot, dirs),
  };
  const destination = path.join(options.repoRoot, relativePath);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(stamp, null, 2)}\n`, 'utf8');
  return stamp;
}
