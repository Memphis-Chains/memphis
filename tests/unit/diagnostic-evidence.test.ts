import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { diagnosticEvidence } from '../../src/infra/runtime/diagnostic-evidence.js';
import { probeOllamaReadiness } from '../../src/infra/runtime/ollama-readiness.js';
import { OllamaProvider } from '../../src/providers/index.js';
import { knownOllamaLimit, ollamaShowContext } from '../../src/providers/ollama-context.js';

it('makes a verified backup distinct from an old or undrilled success', () => {
  const root = mkdtempSync(join(tmpdir(), 'memphis-status-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const view = {
    chainMemory: { status: 'ready', integrity: { status: 'ready' } },
    embeddings: { persistence: { state: 'loaded', documents: 4 } },
    exactSearch: { status: 'indexed' },
  } as Parameters<typeof diagnosticEvidence>[0];
  const check = (dir: string, when: number, file: string) => {
    mkdirSync(join(root, dir, 'state'), { recursive: true });
    writeFileSync(
      join(root, dir, 'state/scheduled-backup.json'),
      JSON.stringify({
        schemaVersion: 1,
        state: {
          lastSuccessFile: 'a',
          lastSuccessAt: new Date(when).toISOString(),
          lastVerifiedFile: file,
          lastDrillOk: true,
        },
      }),
    );
    return diagnosticEvidence(
      view,
      { MEMPHIS_DATA_DIR: join(root, dir), MEMPHIS_BACKUP_INTERVAL_MS: '300000' },
      { reachable: false, canGenerate: false },
    );
  };
  expect(check('ok', Date.now(), 'a')).toMatchObject({
    backup: { state: 'healthy' },
    ollama: { state: 'optional' },
    embeddings: { state: 'healthy' },
  });
  expect(check('unknown', Date.now(), 'b').backup.state).toBe('unknown');
  expect(check('old', Date.now() - 620000, 'a').backup.state).toBe('degraded');
});
it('uses the installed Ollama context for exactly the selected model and host', async () => {
  const base = 'http://127.0.0.1:23321';
  const models = [{ name: 'local:latest' }];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ models }))
    .mockResolvedValueOnce(
      Response.json({
        capabilities: ['completion'],
        model_info: { 'general.architecture': 'x', 'x.context_length': 2048 },
      }),
    )
    .mockResolvedValueOnce(Response.json({ message: { content: 'ok' } }));
  vi.stubGlobal('fetch', fetch);
  onTestFinished(() => vi.unstubAllGlobals());
  expect((await probeOllamaReadiness(base, 'local')).contextTokens).toBe(2048);
  await new OllamaProvider({ model: 'local:latest', url: base, rawEnv: {} }).chat([
    { role: 'user', content: 'hello' },
  ]);
  expect(JSON.parse(fetch.mock.calls[2][1].body).options).toMatchObject({
    num_ctx: 2048,
    num_predict: 1024,
  });
  expect(knownOllamaLimit(base, 'other')).toBeUndefined();
  expect(knownOllamaLimit(base + '0', 'local')).toBeUndefined();
  expect(
    ollamaShowContext({ model_info: { 'a.context_length': 2048, 'b.context_length': 4096 } }),
  ).toBeUndefined();
});
