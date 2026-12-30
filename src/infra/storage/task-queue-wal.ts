import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fdatasyncSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';

import { MEMPHIS_FAULT_INJECT } from '../../config/env-registry.js';
import { currentIdentity, identityIsAlive, type ProcessIdentity } from '../runtime/process-lock.js';

type QueueMode = 'financial' | 'standard';

export interface TaskQueueWalOptions {
  walPath: string;
  mode?: QueueMode;
  maxWalBytes?: number;
  lockPath?: string;
  lockTimeoutMs?: number;
  faultInject?: string;
}

export interface WalRecord {
  payload: string;
  offset: number;
  length: number;
}

const CRC32C_TABLE = buildCrc32cTable();
const DEFAULT_MAX_WAL_BYTES = 10 * 1024 * 1024;

interface WalLockRecord extends ProcessIdentity {
  token: string;
}

function sleepMs(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // intentional busy-wait for lock retry in short critical sections
  }
}

function buildCrc32cTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
}

function crc32c(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const index = (crc ^ bytes[i]!) & 0xff;
    crc = (crc >>> 8) ^ CRC32C_TABLE[index]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeRecord(payload: string): Buffer {
  const payloadBytes = Buffer.from(payload, 'utf8');
  const out = Buffer.allocUnsafe(4 + payloadBytes.length + 4);
  out.writeUInt32BE(payloadBytes.length, 0);
  payloadBytes.copy(out, 4);
  out.writeUInt32BE(crc32c(payloadBytes), 4 + payloadBytes.length);
  return out;
}

function parseRecords(buffer: Buffer): { records: WalRecord[]; validBytes: number } {
  const records: WalRecord[] = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const payloadLen = buffer.readUInt32BE(offset);
    const payloadStart = offset + 4;
    const payloadEnd = payloadStart + payloadLen;
    const crcEnd = payloadEnd + 4;

    if (crcEnd > buffer.length) break;

    const payload = buffer.subarray(payloadStart, payloadEnd);
    const expectedCrc = buffer.readUInt32BE(payloadEnd);
    const actualCrc = crc32c(payload);
    if (expectedCrc !== actualCrc) {
      break;
    }

    records.push({
      payload: payload.toString('utf8'),
      offset,
      length: crcEnd - offset,
    });
    offset = crcEnd;
  }

  return { records, validBytes: offset };
}

export class TaskQueueWal {
  private readonly walPath: string;
  private readonly lockPath: string;
  private readonly mode: QueueMode;
  private readonly maxWalBytes: number;
  private readonly lockTimeoutMs: number;
  private readonly faultInject: string | undefined;

  constructor(options: TaskQueueWalOptions) {
    this.walPath = resolve(options.walPath);
    this.lockPath = resolve(options.lockPath ?? `${this.walPath}.lock`);
    this.mode = options.mode ?? 'financial';
    this.maxWalBytes = options.maxWalBytes ?? DEFAULT_MAX_WAL_BYTES;
    this.lockTimeoutMs = options.lockTimeoutMs ?? 2000;
    // Accessor default = empty string when unset; preserve undefined-shape
    // behavior for downstream comparisons by mapping '' → undefined.
    const envFault = MEMPHIS_FAULT_INJECT.read(process.env);
    this.faultInject = options.faultInject ?? (envFault.length > 0 ? envFault : undefined);

    mkdirSync(dirname(this.walPath), { recursive: true });
    this.ensureActiveWal();
  }

  public enqueue(task: unknown): WalRecord {
    const payload = JSON.stringify(task);
    return this.withLock(() => this.appendLocked(payload));
  }

  public recoverAndRead(): WalRecord[] {
    return this.withLock(() => this.readRecordsLocked());
  }

  /**
   * Run one atomic read → decide → append step under the WAL file lock.
   *
   * `fn` receives the records recovered from the WAL (a torn tail is
   * truncated first) and returns the appends to persist together with its
   * result. The read, the decision and the appends share one critical
   * section, so a capacity check or claim derived from `records` cannot
   * interleave with another process's append.
   */
  public transact<T>(
    fn: (records: WalRecord[]) => { result: T; append?: unknown; checkpoint?: () => unknown[] },
  ): T {
    return this.withLock(() => {
      const records = this.readRecordsLocked();
      const { result, append, checkpoint } = fn(records);
      if (append !== undefined) {
        this.appendLocked(JSON.stringify(append), checkpoint);
      }
      return result;
    });
  }

  private readRecordsLocked(): WalRecord[] {
    this.ensureActiveWal();
    const data = readFileSync(this.walPath);
    const parsed = parseRecords(data);
    if (parsed.validBytes < data.length) {
      truncateSync(this.walPath, parsed.validBytes);
    }
    return parsed.records;
  }

  private appendLocked(payload: string, checkpoint?: () => unknown[]): WalRecord {
    const encoded = encodeRecord(payload);
    this.rotateIfNeeded(encoded.length, checkpoint);
    const fd = openSync(this.walPath, 'a', 0o600);
    try {
      const offset = fstatSync(fd).size;
      if (writeSync(fd, encoded, 0, encoded.length, offset) !== encoded.length) {
        throw new Error('short WAL append');
      }
      if (this.mode === 'financial') {
        fdatasyncSync(fd);
      }
      return {
        payload,
        offset,
        length: encoded.length,
      };
    } finally {
      closeSync(fd);
    }
  }

  private ensureActiveWal(): void {
    if (existsSync(this.walPath)) return;
    const fd = openSync(this.walPath, 'a', 0o600);
    closeSync(fd);
  }

  private rotateIfNeeded(nextRecordBytes: number, checkpoint?: () => unknown[]): void {
    const currentSize = existsSync(this.walPath) ? statSync(this.walPath).size : 0;
    if (currentSize + nextRecordBytes <= this.maxWalBytes) {
      return;
    }

    const tmpPath = `${this.walPath}.tmp`;
    const tmpFd = openSync(tmpPath, 'w', 0o600);
    try {
      // A new segment must start with the pending work from the previous one.
      for (const item of checkpoint?.() ?? []) {
        const bytes = encodeRecord(JSON.stringify(item));
        if (writeSync(tmpFd, bytes) !== bytes.length) throw new Error('short WAL checkpoint write');
      }
      fdatasyncSync(tmpFd);
    } finally {
      closeSync(tmpFd);
    }

    if (this.faultInject === 'wal-rename-pre-sync') {
      throw new Error('fault-inject: wal-rename-pre-sync');
    }

    const archivePath = `${this.walPath}.${Date.now()}-${randomUUID()}.log`;
    if (existsSync(this.walPath)) {
      linkSync(this.walPath, archivePath);
    }
    renameSync(tmpPath, this.walPath);
    this.fsyncParentDir();
  }

  private fsyncParentDir(): void {
    const dirFd = openSync(dirname(this.walPath), 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  }

  private withLock<T>(fn: () => T): T {
    const started = Date.now();
    const owner: WalLockRecord = { ...currentIdentity(), token: randomUUID() };
    let lockFd = -1;

    while (true) {
      try {
        lockFd = openSync(this.lockPath, 'wx', 0o600);
        writeSync(lockFd, `${JSON.stringify(owner)}\n`, null, 'utf8');
        fdatasyncSync(lockFd);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          if (lockFd >= 0) {
            try {
              closeSync(lockFd);
            } finally {
              // We exclusively created this path and have not entered the
              // critical section, so no other writer can legitimately own it.
              try {
                unlinkSync(this.lockPath);
              } catch (cleanupError) {
                if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
                  // Preserve the acquisition error; stale-lock recovery will
                  // clean up this file on the next attempt.
                }
              }
            }
          }
          throw error;
        }
        if (this.removeStaleLock(started)) continue;
        if (Date.now() - started > this.lockTimeoutMs) {
          throw new Error(`lock timeout for ${this.lockPath}`);
        }
        sleepMs(10);
      }
    }

    try {
      return fn();
    } finally {
      closeSync(lockFd);
      this.releaseOwnedLock(owner.token);
    }
  }

  private removeStaleLock(waitStarted: number): boolean {
    let before: ReturnType<typeof statSync>;
    let raw: string;
    try {
      before = statSync(this.lockPath);
      raw = readFileSync(this.lockPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }

    let holder: WalLockRecord | undefined;
    try {
      const parsed = JSON.parse(raw) as Partial<WalLockRecord>;
      if (
        typeof parsed.pid === 'number' &&
        typeof parsed.bootId === 'string' &&
        typeof parsed.startTime === 'number' &&
        typeof parsed.token === 'string'
      ) {
        holder = parsed as WalLockRecord;
      }
    } catch {
      // A process can die after exclusive creation but before writing its
      // identity. Give a fresh record one full timeout before taking it over.
    }

    const oldEnough = Date.now() - before.mtimeMs > this.lockTimeoutMs;
    const stale = holder ? !identityIsAlive(holder) : oldEnough && Date.now() > waitStarted;
    if (!stale) return false;

    // Do not unlink a lock replaced between inspection and cleanup.
    let after: ReturnType<typeof statSync>;
    try {
      after = statSync(this.lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
    if (before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs) {
      return false;
    }
    try {
      if (readFileSync(this.lockPath, 'utf8') !== raw) return false;
      unlinkSync(this.lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return true;
  }

  private releaseOwnedLock(token: string): void {
    try {
      const parsed = JSON.parse(readFileSync(this.lockPath, 'utf8')) as Partial<WalLockRecord>;
      if (parsed.token !== token) return;
      unlinkSync(this.lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
