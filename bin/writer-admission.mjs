// Candidate cooperative writer admission; existing un-enrolled installations
// remain unchanged. Production enrollment cannot be fabricated from a fixture
// marker: old binaries and direct script/systemd writers are not yet enrolled.
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';

// Public v1 inventory is retained for existing callers and markers.
export const WRITER_SURFACES = Object.freeze([
  'native-tui',
  'ts-cli',
  'ts-service',
  'worker',
  'backup-runner',
  'wal-checkpoint',
  'chain-integrity',
]);
const WRITER_SURFACES_V2 = [...WRITER_SURFACES, 'native-desktop'];
const PROTOCOL = 'memphis-writer-admission-v1';
const PROTOCOL_V2 = 'memphis-writer-admission-v2';

function refused(reason) {
  throw new Error(`writer admission refused: ${reason}`);
}

export function verifyWriterAdmission(dataDir, expectedSurfaces, rawEnv) {
  if (rawEnv.MEMPHIS_CODE_CUTOVER_MODE !== undefined)
    refused('this entrypoint cannot guarantee no-DDL operation');
  const state = join(dataDir, 'state');
  const marker = join(state, 'writer-admission.json');
  let present = false;
  try {
    present = Boolean(lstatSync(marker, { throwIfNoEntry: false }));
  } catch {
    refused('enrollment marker inaccessible');
  }
  if (!present) {
    if (
      rawEnv.MEMPHIS_WRITER_ADMISSION_REQUIRED !== undefined ||
      rawEnv.MEMPHIS_WRITER_ADMISSION_FD !== undefined
    )
      refused('required enrollment marker missing');
    return false;
  }
  if (process.platform !== 'linux' || !process.getuid)
    refused('writer admission currently requires Linux flock');
  if (realpathSync(state) !== state) refused('enrollment state directory is not canonical');
  const uid = process.getuid();
  for (const dir of [dataDir, state]) {
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
      refused('fixture data/state directory not owner-only');
  }
  let fd;
  try {
    fd = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    refused('enrollment marker unavailable');
  }
  let value;
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== uid ||
      (stat.mode & 0o077) !== 0 ||
      stat.nlink !== 1 ||
      stat.size > 4096
    )
      refused('unsafe enrollment marker');
    const data = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < data.length) {
      const n = readSync(fd, data, read, data.length - read, null);
      if (!n) break;
      read += n;
    }
    if (read !== stat.size) refused('enrollment changed while reading');
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, read)));
  } catch {
    refused('malformed enrollment marker');
  } finally {
    closeSync(fd);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    refused('malformed enrollment marker');
  const record = value;
  // Two exact shapes: the synthetic fixture enrollment, and the production
  // enrollment written by `scripts/writer-supervisor.py enroll`. Production
  // adds `enrolled_at`; a partial marker, an unknown scope or a missing
  // surface is refused with the same message. What actually gates a writer
  // is the inherited lease checked below, not the scope word.
  const keys = Object.keys(record).sort().join(',');
  const v1 =
    record.version === 1 &&
    record.protocol === PROTOCOL &&
    JSON.stringify(record.surfaces) === JSON.stringify(WRITER_SURFACES);
  const v2 =
    record.version === 2 &&
    record.protocol === PROTOCOL_V2 &&
    JSON.stringify(record.surfaces) === JSON.stringify(WRITER_SURFACES_V2);
  const fixture =
    keys === 'protocol,scope,surfaces,version' && record.scope === 'synthetic-fixture-only';
  const production =
    keys === 'enrolled_at,protocol,scope,surfaces,version' &&
    record.scope === 'production' &&
    typeof record.enrolled_at === 'string' &&
    record.enrolled_at.trim() !== '' &&
    record.enrolled_at.length <= 64;
  if ((!v1 && !v2) || (!fixture && !production))
    refused('production enrollment unavailable or incomplete surface inventory');
  const admittedSurfaces = v1 ? WRITER_SURFACES : WRITER_SURFACES_V2;
  const surface = rawEnv.MEMPHIS_WRITER_ADMISSION_SURFACE;
  if (
    !surface ||
    !expectedSurfaces.includes(surface) ||
    !admittedSurfaces.includes(surface) ||
    rawEnv.MEMPHIS_WRITER_ADMISSION_MODE !== 'shared'
  )
    refused('writer surface not admitted');
  const path = join(state, 'writers.lock');
  const lock = Number(rawEnv.MEMPHIS_WRITER_ADMISSION_FD);
  if (
    !Number.isInteger(lock) ||
    lock <= 2 ||
    lock > 256 ||
    rawEnv.MEMPHIS_WRITER_ADMISSION_LOCK !== path
  )
    refused('missing matching inherited writer descriptor');
  try {
    const expected = lstatSync(path, { bigint: true });
    const actual = fstatSync(lock, { bigint: true });
    if (
      !expected.isFile() ||
      expected.uid !== BigInt(uid) ||
      expected.nlink !== 1n ||
      (expected.mode & 0o077n) !== 0n ||
      expected.dev !== actual.dev ||
      expected.ino !== actual.ino
    )
      refused('inherited descriptor does not identify private writer lock');
  } catch {
    refused('inherited writer lease unavailable');
  }
  // util-linux flock reasserts the inherited shared lock on the same open
  // file description; the parent process retains its fd for its lifetime.
  // Never create a lockfile or unlink an enrollment from an ordinary writer.
  const stdio = Array.from({ length: lock + 1 }, (_, idx) => (idx === lock ? lock : 'ignore'));
  const locked = spawnSync('/usr/bin/flock', ['--shared', '--nonblock', String(lock)], {
    stdio,
    timeout: 3000,
  });
  if (locked.status !== 0) refused('exclusive maintenance holds writer lease');
  return true;
}
