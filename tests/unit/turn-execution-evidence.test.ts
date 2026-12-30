import { expect, it } from 'vitest';

import { completedToolNames } from '../../src/gateway/agent-runtime.js';
import { detectConfabulationClaims } from '../../src/gateway/anti-confab-audit.js';

const call = { name: 'memphis_journal', id: 'local', arguments: {} };
it.each([
  '{}',
  '{"draft":"unconfirmed"}',
  '{"ok":true,"status":"Denied"}',
  '{"ok":true,"dry_run":true}',
  '{"ok":false}',
  '{"success":false}',
  '{"status":"queued"}',
  '{"ok":true,"dryRun":true}',
  '{"verified":false}',
  'not JSON',
])('does not confirm a write from %s', (output) => {
  const names = completedToolNames([{ call, output }]);
  expect(names).toEqual([]);
  expect(
    detectConfabulationClaims('Wszystko zapisałem.', new Set(names)).violations.length,
  ).toBeGreaterThan(0);
});
it('uses only successful executor outcomes, including action-specific evidence', () => {
  const dashboard = { ...call, name: 'memphis_lr_dashboard', arguments: { action: 'add_entry' } };
  const output = '{"ok":true,"index":42}';
  expect(completedToolNames([{ call, output, error: 'refused' }])).toEqual([]);
  expect(completedToolNames([{ call, output }])).toEqual(['memphis_journal']);
  expect(completedToolNames([{ call: dashboard, output }])).toContain(
    'memphis_lr_dashboard:add_entry',
  );
});
