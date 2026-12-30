#!/usr/bin/env node
// Scheduled backups with consistent SQLite snapshots and gated publication.

import { verifyWriterAdmission } from '../bin/writer-admission.mjs';
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  chmodSync,
  renameSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import {
  cleanupDatabaseSnapshots,
  databaseSnapshotTarArgs,
  snapshotDatabases,
  tarWarningFlags,
  verifyDatabaseSnapshotEntries,
} from './backup-db-snapshot.mjs';
// The manifest is the index of the archives on disk, and the CLI keeps it
// too. The implementation lives in `scripts/backup-manifest.mjs` so the two
// writers cannot drift apart — this runner used to publish archives without
// recording them and delete archives without forgetting them, which left
// the index wrong in both directions.
import {
  deriveTagFromFileName,
  removeManifestEntries,
  upsertManifestEntry,
} from './backup-manifest.mjs';
// The rule that invokes tar — ONE owner, TWO runners: this runner and the
// compiled CLI. The runner used to call `tar` on its own and classify its
// failures on its own, and the two classifications had already drifted: the
// CLI grew a "file changed as we read it" rule that the runner re-implemented
// inline. The calls are asynchronous because the runtime calls the same rule
// from inside its own event loop, and a synchronous tar froze that loop for
// 22 minutes on 2026-11-25 — see `scripts/backup-tar.mjs`.
import {
  isTarFileChangedWarning,
  tarCreateArchive,
  tarListArchiveContents,
} from './backup-tar.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

function getArg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

// Shared exclusion policy — the SAME file the CLI archiver reads
// (src/infra/cli/commands/backup.ts). This runner used to carry its own
// hand-written list, and it was the weaker of the two: it excluded no secret
// material at all, so nightly archives packed vault-entries.json,
// vault-state.json and site-secrets/*.htpasswd. Two writers, two lists, no
// drift alarm — that asymmetry is what this import removes.
function loadExcludePolicy() {
  const candidates = [
    join(SCRIPT_DIR, 'backup-exclude-policy.json'),
    join(process.cwd(), 'scripts', 'backup-exclude-policy.json'),
  ];
  for (const candidate of candidates) {
    try {
      const raw = readFileSync(candidate, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.excludePatterns)) {
        return parsed.excludePatterns.filter((p) => typeof p === 'string');
      }
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    'backup-exclude-policy.json not found or malformed; refusing to archive. ' +
      'Without a known exclusion policy this runner would pack vault material. ' +
      'Checked: ' +
      candidates.join(', '),
  );
}

const DRY_RUN = hasFlag('dry-run');
// Refuse to touch the live data dir unless the caller passes --data-dir
// explicitly. `import()`ing this file executes main() — a measurement probe
// that imports the runner to inspect it will otherwise write a real archive
// and run retention against the operator's backups. Measured cost of that
// mistake, 2026-10-11: importing the module to read it deleted
// scheduled-2026-10-09-13-03.tar.gz via the keep=7 retention.
const EXPLICIT_DATA_DIR = hasFlag('data-dir');
if (!EXPLICIT_DATA_DIR && !DRY_RUN) {
  console.error(
    'refusing to run without an explicit --data-dir: this script writes archives ' +
      'and prunes old ones. Pass --data-dir <path> (and --dry-run to inspect only).',
  );
  process.exit(2);
}
const DATA_DIR = resolve(getArg('data-dir', join(homedir(), '.memphis')));
verifyWriterAdmission(DATA_DIR, ['backup-runner'], process.env);
if (!DRY_RUN) {
  const path = join(DATA_DIR, 'config/scheduler/tasks.json');
  if (existsSync(path)) {
    let tasks;
    try {
      tasks = JSON.parse(readFileSync(path, 'utf8'));
      if (!Array.isArray(tasks)) throw Error();
    } catch {
      console.error('Cannot determine backup ownership from scheduler tasks');
      process.exit(2);
    }
    if (
      tasks.some(
        (task) =>
          task?.enabled === true &&
          task?.command?.type === 'builtin' &&
          task.command.job === 'scheduled-backup',
      )
    ) {
      console.log(
        JSON.stringify({ ok: true, skipped: true, reason: 'builtin-scheduled-backup-enabled' }),
      );
      process.exit(0);
    }
  }
}
const BACKUPS_DIR = join(DATA_DIR, 'backups');
// Custom data roots are isolated by default. An external repository/database
// must be supplied explicitly; the standard live root uses this installation.
const REPO_ROOT = getArg(
  'repo-root',
  process.env.MEMPHIS_BACKUP_REPO_ROOT ??
    (DATA_DIR === join(homedir(), '.memphis') ? dirname(SCRIPT_DIR) : undefined),
);
const DATABASE_PATH = getArg('database-path', undefined);

const tag = getArg('tag', 'scheduled');
const keep = Number(getArg('keep', '7'));
const excludePatterns = loadExcludePolicy();

// A partially-written archive must never be visible under its final name.
// `getBackupArchives()` filters on `.endsWith('.tar.gz')` and
// `backup-to-usb.sh` selects on `ls -t | head -1`, so a truncated file that
// kept the final name would be picked up as the newest "valid" backup.
// In-progress artifacts therefore carry this suffix, which sorts AFTER
// `.tar.gz` and is rejected by every consumer filter.
const PARTIAL_SUFFIX = '.partial';

const timestamp = new Date()
  .toISOString()
  .replace(/[:.]/g, '-')
  .replace(/T/, '_')
  .replace(/Z$/, '')
  .slice(0, 19);
const fileName = `${tag}-${timestamp}-${process.pid}.tar.gz`;
const backupPath = join(BACKUPS_DIR, fileName);
// Everything up to the final rename lands here.
const partialPath = `${backupPath}${PARTIAL_SUFFIX}`;

function ensureDir(p) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

/**
 * The archive's digest, computed without blocking the process.
 *
 * The runner is its own short-lived process, so a blocking call here would
 * not freeze the runtime — but the archive path has ONE rule, and the rule
 * is that it never waits on a child process synchronously.
 */
async function sha256(file) {
  const { stdout } = await execFileAsync('sha256sum', [file], { encoding: 'utf8' });
  return stdout.split(' ')[0].trim();
}

function cleanupOldBackups(keepN) {
  if (!Number.isFinite(keepN) || keepN < 1) return [];
  // Every archive of this tag counts towards `keep`, whether or not it has a
  // sidecar. Filtering on the sidecar first looked safer — an archive with no
  // digest is not one to delete — but it made retention blind in the other
  // direction: archives written before sidecars existed (three here) were
  // never counted and never removed, so the directory grew without bound and
  // `keep=7` did not mean seven archives.
  const entries = readdirSync(BACKUPS_DIR)
    .filter(
      (f) =>
        deriveTagFromFileName(f) === tag && f.endsWith('.tar.gz') && !f.includes(PARTIAL_SUFFIX),
    )
    .sort();
  const statusPath = join(DATA_DIR, 'state/scheduled-backup.json');
  let verified;
  if (existsSync(statusPath)) {
    try {
      verified = JSON.parse(readFileSync(statusPath, 'utf8')).state?.lastVerifiedFile;
    } catch {
      console.error('Cannot identify the last verified backup, skipping retention');
      return [];
    }
  }
  const toDelete = entries
    .slice(0, Math.max(0, entries.length - keepN))
    .filter(
      (f) =>
        f !== verified &&
        !existsSync(join(BACKUPS_DIR, f + '.retain')) &&
        !existsSync(join(BACKUPS_DIR, f + '.recovery-set.json')),
    );
  const deleted = [];
  for (const f of toDelete) {
    try {
      unlinkSync(join(BACKUPS_DIR, f));
      deleted.push(f);
      const coverage = join(BACKUPS_DIR, f + '.coverage.json');
      if (existsSync(coverage)) unlinkSync(coverage);
      // The sidecar is what makes the archive verifiable; leaving it behind
      // would accumulate orphan .sha256 files that look like live backups.
      const sidecar = join(BACKUPS_DIR, `${f}.sha256`);
      if (existsSync(sidecar)) unlinkSync(sidecar);
    } catch (e) {
      console.error(`cleanup failed: ${f}: ${e.message}`);
    }
  }
  // The index forgets what the disk no longer holds. Without this the
  // manifest kept a ghost for every archive this runner retired.
  removeManifestEntries(BACKUPS_DIR, deleted);
  return deleted;
}

async function main() {
  // The arguments AFTER the archive path. `-czf <path>` belongs to the tar
  // rule (`scripts/backup-tar.mjs`), so it is not repeated here — that is
  // how the runner and the CLI could stop calling tar in two different ways.
  const tarExtraArgs = [
    // Probed, not assumed: a hardcoded `--warning=` kills the archive on tar
    // builds that lack it, which is the same class of bug the macOS runner
    // hit in the CLI writer.
    ...(await tarWarningFlags()),
    // Shared policy — see loadExcludePolicy() above. Never hand-maintain a
    // second exclude list here; that is how vault material got into 6/7
    // nightly archives.
    ...excludePatterns,
    '-C',
    DATA_DIR,
    '.',
  ];

  if (DRY_RUN) {
    // Report the exact argv plus what the policy would drop, without
    // writing an archive. Exists so the contract test can prove the policy
    // on a real fixture tree instead of asserting on a hand-kept list.
    const excluded = [];
    // Match the same way tar does: pattern against BOTH `./name` and the
    // bare name, so `--exclude=*/vault-entries.json*` catches
    // `vault-entries.json.bak-diag-*` too. Comparing the pattern string to
    // the filename would silently report "not excluded" for the exact case
    // this whole policy exists to prevent.
    const matchers = excludePatterns.map((p) => {
      const body = p.replace(/^--exclude=/, '');
      // In tar exclusion patterns, * can span path separators. Restricting it
      // to one component silently missed deeply nested secret and temp files.
      const rx = new RegExp(
        '^' + body.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
      );
      // Also test the full relative path, so `--exclude=./site-secrets`
      // matches when the walk is already inside a subdirectory.
      return (name) => rx.test(name) || rx.test(`./${name}`) || rx.test(name.replace(/^\.\//, ''));
    });
    const walk = (rel) => {
      for (const name of readdirSync(join(DATA_DIR, rel))) {
        const child = rel === '.' ? name : join(rel, name);
        if (matchers.some((m) => m(child))) {
          excluded.push(`./${child}`);
          continue;
        }
        try {
          if (statSync(join(DATA_DIR, child)).isDirectory()) walk(child);
        } catch {
          /* raced away */
        }
      }
    };
    walk('.');
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          tarArgs: ['-czf', partialPath, ...tarExtraArgs],
          excluded: excluded.sort(),
        },
        null,
        2,
      ),
    );
    return;
  }

  process.umask(0o077);
  ensureDir(BACKUPS_DIR);
  const dbSnapshot = await snapshotDatabases({
    memphisRoot: DATA_DIR,
    dataDir: REPO_ROOT ? join(resolve(REPO_ROOT), 'data') : undefined,
    databasePath:
      DATABASE_PATH ??
      (REPO_ROOT && process.env.DATABASE_URL?.startsWith('file:')
        ? resolve(REPO_ROOT, process.env.DATABASE_URL.slice(5))
        : undefined),
  });
  try {
    if (!dbSnapshot.ok) {
      console.log(
        JSON.stringify({
          ok: false,
          published: false,
          reason: 'database-snapshot-failed',
          dbSnapshot,
        }),
      );
      process.exitCode = 1;
      return;
    }
    tarExtraArgs.splice(-3, 3, ...databaseSnapshotTarArgs(dbSnapshot, DATA_DIR));
    writeFileSync(partialPath, '', { flag: 'wx', mode: 0o600 });
    let tarOk = false;
    let tarErr = '';
    try {
      await tarCreateArchive(partialPath, tarExtraArgs);
      tarOk = true;
    } catch (e) {
      tarErr = `${e.message}${e.stderr ? ` | tar: ${String(e.stderr).trim()}` : ''}`;
      // Keep diagnostics enabled: suppressing the warning also hides the
      // evidence needed to distinguish directory churn from a real failure.
      // The rule is the owner's, so the runner and the CLI read the same
      // "tar warned, the archive is there" case in the same way.
      tarOk = isTarFileChangedWarning(e, partialPath);
    }

    if (!tarOk) {
      console.log(
        JSON.stringify({ ok: false, published: false, error: tarErr, dbSnapshot }, null, 2),
      );
      process.exitCode = 1;
      return;
    }

    const size = statSync(partialPath).size;
    const checksum = await sha256(partialPath);

    // Validate BEFORE publishing. drillOk means the archive actually contains
    // chain blocks, i.e. there is something to restore. It used to be computed
    // after retention and never affected `ok`, so an archive with zero chain
    // data reported success. Now it gates publication.
    let drillOk = false;
    let fileCount = 0;
    let listError = null;
    try {
      const entries = await tarListArchiveContents(partialPath);
      verifyDatabaseSnapshotEntries(dbSnapshot, entries);
      fileCount = entries.length;
      drillOk = entries.some((e) => /chains\/.+\.json/.test(e));
    } catch (e) {
      // tar's own stderr is the only thing that says WHY. Dropping it turned
      // five CI rounds into guesswork: the report said
      // `archive-not-listable` and nothing about which flag tar rejected.
      listError = `${e.message}${e.stderr ? ` | tar: ${String(e.stderr).trim()}` : ''}`;
    }

    // Sidecar `.sha256` is what `memphis backup verify` reads as the expected
    // value (backup.ts readChecksumHex -> `${archive}${CHECKSUM_SUFFIX}`).
    // Written against the PARTIAL path and renamed with the archive, so a
    // published archive never exists without its digest.
    const partialSidecar = `${partialPath}.sha256`;
    writeFileSync(partialSidecar, `${checksum}  ${fileName}\n`, { encoding: 'utf8', mode: 0o600 });

    if (!drillOk) {
      // Do NOT rename. Keep the artifact for diagnosis but never expose it
      // under the final name; retention and USB both key off that name.
      console.log(
        JSON.stringify(
          {
            ok: false,
            published: false,
            reason: listError ? 'archive-not-listable' : 'no-chain-data-in-archive',
            // Collected and then dropped: six CI rounds of this PR were spent
            // inferring the cause from the reason string alone. Whatever tar
            // said belongs in the report that says the archive is unusable.
            ...(listError ? { listError } : {}),
            partial: partialPath,
            fileCount,
            dbSnapshot,
          },
          null,
          2,
        ),
      );
      process.exitCode = 1;
      return;
    }

    // Publish: sidecar first, then the archive itself. A reader that sees the
    // archive therefore always finds its digest already present.
    const finalSidecar = `${backupPath}.sha256`;
    renameSync(partialSidecar, finalSidecar);
    renameSync(partialPath, backupPath);
    // Operator data: 0600, matching the source files it was created from.
    // The archives were previously world-readable at 0664 (umask 002).
    chmodSync(backupPath, 0o600);
    if (existsSync(finalSidecar)) chmodSync(finalSidecar, 0o600);

    // Record the published archive in the index the CLI also keeps. Without
    // this the archive existed on disk and in no index, so the tag a command
    // like `backup clean --tag scheduled` filters on was not the one the
    // operator chose — it had to be guessed from the filename.
    upsertManifestEntry(BACKUPS_DIR, {
      file: fileName,
      tag,
      timestamp: new Date().toISOString(),
      size,
      checksum: `sha256:${checksum}`,
      fileCount,
    });

    // Retention runs AFTER publication, so it can only ever delete archives
    // that already passed validation.
    const deleted = cleanupOldBackups(keep);

    console.log(
      JSON.stringify(
        {
          ok: true,
          path: backupPath,
          file: fileName,
          tag,
          size,
          checksum: `sha256:${checksum}`,
          fileCount,
          dbSnapshot,
          drillOk,
          cleanupDeleted: deleted,
        },
        null,
        2,
      ),
    );
  } finally {
    cleanupDatabaseSnapshots(dbSnapshot);
  }
}

main().catch((error) => {
  console.log(JSON.stringify({ ok: false, published: false, error: error.message }));
  process.exitCode = 1;
});
