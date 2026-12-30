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

it.skipIf(process.platform !== 'linux')(
  'permits desktop only with the exact v2 inventory and its own shared lease',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'memphis-writer-v2-'));
    const state = join(root, 'state');
    mkdirSync(state, { mode: 0o700 });
    const path = join(state, 'writers.lock');
    const fd = openSync(path, 'wx+', 0o600);
    const marker = join(state, 'writer-admission.json');
    const write = (value: object) => writeFileSync(marker, JSON.stringify(value), { mode: 0o600 });
    const admit = (role: string) =>
      verifyWriterAdmission(root, [role], {
        MEMPHIS_WRITER_ADMISSION_SURFACE: role,
        MEMPHIS_WRITER_ADMISSION_MODE: 'shared',
        MEMPHIS_WRITER_ADMISSION_LOCK: path,
        MEMPHIS_WRITER_ADMISSION_FD: String(fd),
      });
    try {
      expect(() => admit('native-desktop')).toThrow('required enrollment marker missing');
      const v1 = { version: 1, protocol: 'memphis-writer-admission-v1', surfaces: WRITER_SURFACES };
      const v2 = {
        version: 2,
        protocol: 'memphis-writer-admission-v2',
        surfaces: [...WRITER_SURFACES, 'native-desktop'],
      };
      for (const scope of [
        { scope: 'synthetic-fixture-only' },
        { scope: 'production', enrolled_at: '2026-12-30T08:00:00Z' },
      ]) {
        write({ ...scope, ...v1 });
        expect(() => admit('native-desktop')).toThrow('writer surface not admitted');
        expect(admit('native-tui')).toBe(true);
        write({ ...scope, ...v2 });
        for (const role of v2.surfaces) expect(admit(role)).toBe(true);
        expect(() => admit('custom')).toThrow('writer surface not admitted');
        for (const invalid of [
          { ...v2, version: 1 },
          { ...v2, protocol: v1.protocol },
          { ...v1, surfaces: v2.surfaces },
          { ...v2, surfaces: v1.surfaces },
          { ...v2, surfaces: [...v2.surfaces].reverse() },
        ]) {
          write({ ...scope, ...invalid });
          expect(() => admit('ts-cli')).toThrow('incomplete surface inventory');
        }
      }
    } finally {
      closeSync(fd);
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
