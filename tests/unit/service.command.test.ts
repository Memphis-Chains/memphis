import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleServiceCommand, resetRuntimeState } from '../../src/infra/cli/commands/service.js';
import type { CliContext } from '../../src/infra/cli/context.js';
import { buildUserServiceUnit, resolveRuntimeRoot } from '../../src/infra/runtime/user-service.js';

function makeRuntimeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'memphis-service-'));
  mkdirSync(join(root, 'dist/infra/cli'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: '@memphis-chains/memphis', version: '0.4.0' }),
  );
  writeFileSync(join(root, 'dist/infra/cli/index.js'), 'console.log("serve")\n');
  return root;
}

function makeContext(
  command: string,
  subcommand?: string,
  overrides: Record<string, unknown> = {},
): CliContext {
  return {
    argv: [],
    args: {
      command,
      subcommand,
      json: true,
      tui: false,
      write: false,
      save: false,
      confirmWrite: false,
      interactive: false,
      nonInteractive: false,
      force: false,
      apply: false,
      dryRun: false,
      yes: false,
      schema: false,
      verbose: false,
      vision: false,
      functions: false,
      reset: false,
      runtime: false,
      list: false,
      clean: false,
      safeMode: false,
      strictMode: false,
      ...overrides,
    },
    getConfig: () => ({}) as never,
    getContainer: () => ({}) as never,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('service command', () => {
  it('prints service status as JSON', async () => {
    const root = makeRuntimeRoot();
    const originalCwd = process.cwd();
    const originalRuntimeRoot = process.env.MEMPHIS_RUNTIME_ROOT;
    process.chdir(root);
    process.env.MEMPHIS_RUNTIME_ROOT = root;
    // `print()` writes through `console.log` — that is the contract the CLI
    // output has. Vitest's own console interception means a
    // `process.stdout.write` spy does NOT see it, so assert on `console.log`.
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const handled = await handleServiceCommand(makeContext('service', 'status'), {
        status: () => ({
          name: 'memphis.service',
          available: true,
          installed: true,
          enabled: true,
          active: true,
          unitPath: '/tmp/memphis.service',
          runtimeRoot: root,
          execStart: '/usr/bin/node dist/infra/cli/index.js serve',
          pathEnv: '/usr/bin',
          detail: 'installed and active',
        }),
        install: vi.fn() as never,
        restart: vi.fn() as never,
        uninstall: vi.fn() as never,
        logs: vi.fn() as never,
      });

      expect(handled).toBe(true);
      const payload = JSON.parse(log.mock.calls[0]?.[0] as string);
      expect(payload.active).toBe(true);
      expect(payload.runtimeRoot).toBe(root);
    } finally {
      process.chdir(originalCwd);
      if (originalRuntimeRoot === undefined) delete process.env.MEMPHIS_RUNTIME_ROOT;
      else process.env.MEMPHIS_RUNTIME_ROOT = originalRuntimeRoot;
    }
  });

  it('resets runtime state and removes generated files', () => {
    const root = makeRuntimeRoot();
    const dataDir = join(root, 'runtime-data');
    mkdirSync(join(root, '.memphis'), { recursive: true });
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'undefined', 'chains'), { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(root, '.env'),
      'MEMPHIS_DATA_DIR=./runtime-data\nDATABASE_URL=file:./data/memphis.db\nRUST_EMBED_PERSIST_PATH=./data/embed-index.json\n',
    );
    writeFileSync(join(root, 'AGENTS.md'), '# agents\n');
    writeFileSync(join(root, 'CLAUDE.md'), '# claude\n');
    writeFileSync(join(root, 'data/memphis.db'), 'db');
    writeFileSync(join(root, 'data/memphis.db-wal'), 'wal');
    writeFileSync(join(root, 'data/embed-index.json'), '{}');
    writeFileSync(join(root, 'memphis.db'), 'stale-db');
    writeFileSync(join(root, 'memphis.db-wal'), 'stale-wal');
    writeFileSync(join(root, 'embed-index.json'), '{}');
    writeFileSync(join(root, 'undefined', 'chains', 'orphan.json'), '{}');
    writeFileSync(join(dataDir, 'state.json'), '{}');

    const result = resetRuntimeState(
      root,
      { ...process.env, MEMPHIS_DATA_DIR: dataDir },
      {
        uninstall: () => ({
          name: 'memphis.service',
          available: true,
          removed: true,
          unitPath: '/tmp/memphis.service',
          detail: 'service unit removed',
        }),
      },
    );

    expect(result.removed).toContain(join(root, '.env'));
    expect(result.removed).toContain(join(root, 'AGENTS.md'));
    expect(result.removed).toContain(join(root, 'CLAUDE.md'));
    expect(result.removed).toContain(join(root, 'data/memphis.db'));
    expect(result.removed).toContain(join(root, 'data/memphis.db-wal'));
    expect(result.removed).toContain(join(root, 'data/embed-index.json'));
    expect(result.removed).toContain(join(root, 'memphis.db'));
    expect(result.removed).toContain(join(root, 'memphis.db-wal'));
    expect(result.removed).toContain(join(root, 'embed-index.json'));
    expect(result.removed).toContain(join(root, 'undefined'));
    expect(result.removed).toContain(dataDir);
  });
});

describe('user service helpers', () => {
  it('builds a systemd unit that starts the dist serve entrypoint', () => {
    const root = makeRuntimeRoot();
    const unit = buildUserServiceUnit(root, { HOME: '/tmp/home' });

    expect(unit).toContain(`WorkingDirectory=${root}`);
    expect(unit).toContain(
      `ExecStart=${process.execPath} ${join(root, 'dist/infra/cli/index.js')} serve`,
    );
    expect(unit).toContain('Environment=NODE_ENV=production');
    expect(unit).toContain(':/tmp/home/.local/share/npm-global/bin');
    expect(buildUserServiceUnit(root, { NODE_ENV: 'development' })).toContain('Environment=NODE_ENV=development');
    // MEASURED 2026-11-25 on the operator's host: the unit that was
    // RUNNING said `Restart=always`, and it was right — the runtime drains
    // cleanly on SIGTERM and exits 0, and `on-failure` reads that as "it
    // did what it was told to do" and leaves the unit DOWN with nothing in
    // the log saying why.
    //
    // This test used to assert `Restart=on-failure`, and that assertion is
    // WHY the drift survived: the generator wrote a policy nobody had
    // measured, and the test pinned the same stale policy, so both were
    // green while the deployed unit said something else. The policy now
    // has one owner (src/infra/runtime/service-unit-policy.ts), and the
    // gate reads the generated unit too.
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartPreventExitStatus=101 102 103');
    expect(unit).toContain('MemoryMax=4G');
    expect(unit).toContain('OOMPolicy=kill');
    // The start-limit pair belongs in [Unit] — systemd v229+ ignores it in
    // [Service], and a cap that is read by nobody is not a cap.
    expect(unit.split('[Service]')[0]).toContain('StartLimitBurst=5');
    expect(unit.split('[Service]')[0]).toContain('StartLimitIntervalSec=300');
  });

  it('errors with install-root guidance when every discovery path misses', () => {
    // Previously resolveRuntimeRoot only checked cwd; since install-root
    // resolution landed it also walks up from `process.argv[1]` (the
    // npm-linked CLI binary), so a non-checkout cwd alone is no longer
    // sufficient to trigger the error — the test has to stub argv[1]
    // into a throwaway path too.
    const root = mkdtempSync(join(tmpdir(), 'memphis-non-root-'));
    const saved = process.argv[1];
    const savedRuntimeRoot = process.env.MEMPHIS_RUNTIME_ROOT;
    process.argv[1] = join(root, 'fake-bin');
    delete process.env.MEMPHIS_RUNTIME_ROOT;
    try {
      expect(() => resolveRuntimeRoot(root)).toThrow(/MEMPHIS_RUNTIME_ROOT|runtime root/);
    } finally {
      process.argv[1] = saved;
      if (savedRuntimeRoot !== undefined) process.env.MEMPHIS_RUNTIME_ROOT = savedRuntimeRoot;
    }
  });
});
