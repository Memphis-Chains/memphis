import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import {
  verifyWriterAdmission,
  WRITER_SURFACES,
} from '../../src/infra/runtime/writer-admission.js';

it.skipIf(process.platform !== 'linux')(
  'candidate TS surface requires matching inherited fixture lease and refuses exclusive maintenance',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'ogar-writer-ts-'));
    const state = join(root, 'state');
    mkdirSync(state, { mode: 0o700 });
    const marker = join(state, 'writer-admission.json');
    const path = join(state, 'writers.lock');
    let fd: number | undefined, exclusive: number | undefined;
    const flock = (mode: string, descriptor: number) => {
      const stdio: import('node:child_process').StdioOptions = Array.from(
        { length: descriptor + 1 },
        (_, idx) => (idx === descriptor ? descriptor : 'ignore'),
      );
      return spawnSync('/usr/bin/flock', [mode, '--nonblock', String(descriptor)], { stdio })
        .status;
    };
    try {
      expect(() => verifyWriterAdmission(root, ['ts-cli'], {})).not.toThrow();
      expect(existsSync(marker)).toBe(false);
      expect(() =>
        verifyWriterAdmission(root, ['ts-cli'], { MEMPHIS_WRITER_ADMISSION_REQUIRED: '1' }),
      ).toThrow('required enrollment marker missing');
      writeFileSync(
        marker,
        JSON.stringify({
          version: 1,
          scope: 'synthetic-fixture-only',
          protocol: 'memphis-writer-admission-v1',
          surfaces: WRITER_SURFACES,
        }),
        { mode: 0o600 },
      );
      fd = openSync(path, 'wx+', 0o600);
      const env = {
        MEMPHIS_WRITER_ADMISSION_REQUIRED: '1',
        MEMPHIS_WRITER_ADMISSION_SURFACE: 'ts-cli',
        MEMPHIS_WRITER_ADMISSION_FD: String(fd),
        MEMPHIS_WRITER_ADMISSION_LOCK: path,
        MEMPHIS_WRITER_ADMISSION_MODE: 'shared',
      };
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).not.toThrow();
      expect(() => verifyWriterAdmission(root, ['ts-service'], env)).toThrow(
        'writer surface not admitted',
      );
      expect(() =>
        verifyWriterAdmission(root, ['ts-cli'], {
          ...env,
          MEMPHIS_WRITER_ADMISSION_MODE: 'exclusive',
        }),
      ).toThrow('writer surface not admitted');
      expect(flock('--unlock', fd)).toBe(0);
      exclusive = openSync(path, 'r+');
      expect(flock('--exclusive', exclusive)).toBe(0);
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).toThrow('exclusive maintenance');
      closeSync(exclusive);
      exclusive = undefined;
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).not.toThrow();
      writeFileSync(
        marker,
        JSON.stringify({
          version: 1,
          scope: 'production',
          protocol: 'memphis-writer-admission-v1',
          surfaces: WRITER_SURFACES,
        }),
      );
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).toThrow(
        'production enrollment unavailable',
      );
    } finally {
      if (exclusive !== undefined) closeSync(exclusive);
      if (fd !== undefined) closeSync(fd);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== 'linux')(
  'production enrollment is accepted with its enrolled_at stamp and refused without one',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'memphis-writer-production-'));
    const state = join(root, 'state');
    mkdirSync(state, { mode: 0o700 });
    const marker = join(state, 'writer-admission.json');
    const path = join(state, 'writers.lock');
    let fd: number | undefined;
    try {
      fd = openSync(path, 'wx+', 0o600);
      const env = {
        MEMPHIS_WRITER_ADMISSION_REQUIRED: '1',
        MEMPHIS_WRITER_ADMISSION_SURFACE: 'ts-cli',
        MEMPHIS_WRITER_ADMISSION_FD: String(fd),
        MEMPHIS_WRITER_ADMISSION_LOCK: path,
        MEMPHIS_WRITER_ADMISSION_MODE: 'shared',
      };
      const production = (stamp: string | undefined) =>
        writeFileSync(
          marker,
          JSON.stringify({
            version: 1,
            scope: 'production',
            protocol: 'memphis-writer-admission-v1',
            surfaces: WRITER_SURFACES,
            ...(stamp === undefined ? {} : { enrolled_at: stamp }),
          }),
          { mode: 0o600 },
        );
      production(undefined);
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).toThrow(
        'production enrollment unavailable',
      );
      production('');
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).toThrow(
        'production enrollment unavailable',
      );
      production('2026-12-29T18:00:00Z');
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).not.toThrow();
      writeFileSync(
        marker,
        JSON.stringify({
          version: 1,
          scope: 'production',
          protocol: 'memphis-writer-admission-v1',
          surfaces: WRITER_SURFACES.slice(0, -1),
          enrolled_at: '2026-12-29T18:00:00Z',
        }),
        { mode: 0o600 },
      );
      expect(() => verifyWriterAdmission(root, ['ts-cli'], env)).toThrow(
        'production enrollment unavailable',
      );
    } finally {
      if (fd !== undefined) closeSync(fd);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('blocks unsupported no-DDL operation even without enrollment', () => {
  expect(() =>
    verifyWriterAdmission(tmpdir(), ['ts-cli'], { MEMPHIS_CODE_CUTOVER_MODE: 'no-ddl' }),
  ).toThrow('cannot guarantee no-DDL');
});

it('refuses CLI, worker and service startup before first writes or migrations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memphis-entrypoints-'));
  const db = join(root, 'test.sqlite');
  vi.stubEnv('MEMPHIS_DATA_DIR', root);
  vi.stubEnv('MEMPHIS_WRITER_ADMISSION_REQUIRED', '1');
  vi.stubEnv('DATABASE_URL', 'file:' + db);
  try {
    const { runCli } = await import('../../src/infra/cli/index.js');
    const { createAppContainer } = await import('../../src/app/container.js');
    const { bootstrap } = await import('../../src/app/bootstrap.js');
    for (const command of ['doctor', 'worker', 'serve']) {
      await expect(runCli(['node', 'memphis', command])).rejects.toThrow(
        'required enrollment marker missing',
      );
    }
    await expect(bootstrap()).rejects.toThrow('required enrollment marker missing');
    const config = { DATABASE_URL: 'file:' + db } as Parameters<typeof createAppContainer>[0];
    expect(() => createAppContainer(config)).toThrow('required enrollment marker missing');
    expect(existsSync(db)).toBe(false);
    expect(existsSync(join(root, 'state', 'boot-failures.json'))).toBe(false);
    expect(existsSync(join(root, '.first-run-checks'))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
