import { createInterface } from 'node:readline';
import {
  getActiveTier3Session,
  listActiveTier3Sessions,
  requestTier3Elevation,
  revokeTier3Session,
  revokeAllTier3Sessions,
} from '../../src/security/tier3-session.js';

if (
  process.env.NODE_ENV !== 'test' ||
  !process.env.MEMPHIS_HOME?.includes('tier3-cross-process-')
) {
  throw new Error('Synthetic fixture home required');
}

const emit = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
emit({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  const cmd = JSON.parse(line) as { op: string; actor?: string };
  const actor = cmd.actor ?? 'alice';
  try {
    switch (cmd.op) {
      case 'grant':
        emit(
          requestTier3Elevation({
            surface: 'tui',
            actorId: actor,
            passphrase: 'fixture-only-passphrase',
          }),
        );
        break;
      case 'read':
        emit(getActiveTier3Session('tui', actor));
        break;
      case 'list':
        emit(listActiveTier3Sessions());
        break;
      case 'revoke':
        emit(revokeTier3Session('tui', actor));
        break;
      case 'revoke-all':
        emit(revokeAllTier3Sessions());
        break;
      default:
        throw new Error('Unsupported fixture command');
    }
  } catch (error) {
    emit({ error: error instanceof Error ? error.message : 'Unknown fixture error' });
  }
}
