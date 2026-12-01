import { statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { realTmpdir } from './tmpdir.js';

/**
 * The environment variable that carries the test run's temporary root.
 *
 * The name deliberately does not start with `MEMPHIS_`: the test isolation
 * helper strips every `MEMPHIS_*` variable from the environment it hands
 * to a test, and this one has to survive that.
 */
export const TEST_TMP_ROOT_ENV = 'MEPHIS_TEST_TMP_ROOT';

export type TestTmpRoot = {
  /** The directory this run puts its fixtures in. */
  root: string;
  /**
   * True when this process created the directory, false when it inherited
   * it from an enclosing run.
   */
  owned: boolean;
};

/**
 * Resolve the temporary root for a test run.
 *
 * `owned` is the part that matters. A nested Vitest run inherits the
 * parent's root through the environment, and its teardown must NOT delete
 * that directory: the parent is still using it, and the parent's own
 * teardown removes it when the parent finishes. Removing an inherited root
 * deletes the enclosing run's fixtures mid-flight — measured on this host:
 * a nested run wiped the parent's fixture file.
 *
 * The root travels in the environment because the process that sets it
 * (the Vitest main process) is not the process that runs the tests (a
 * worker has a different pid).
 *
 * It lives in the system temp dir and NOT inside the repository: a fixture
 * created under the run root is walked upwards by `resolveInstallRoot`, and
 * from inside a Memphis checkout that walk finds the checkout and resolves
 * where the test expects the discovery to miss. Two tests depend on that
 * miss — install-root and service.command.
 */
export function resolveTestTmpRoot(
  inherited: string | undefined,
  pid: number,
  pidNamespace?: number,
): TestTmpRoot {
  const owner = pidNamespace === undefined ? String(pid) : `${pidNamespace}-${pid}`;
  const name = `memphis-test-run-${owner}`;
  const trimmed = inherited?.trim();
  if (trimmed) {
    // The Vitest config publishes even its own root before global setup loads.
    return { root: trimmed, owned: basename(trimmed) === name };
  }
  return { root: join(realTmpdir(), name), owned: true };
}

// Bubblewrap gives each protected run a separate PID namespace. Concurrent
// runners can have the same PID and share the host's temporary filesystem.
const pidNamespace =
  process.platform === 'linux'
    ? statSync('/proc/self/ns/pid', { throwIfNoEntry: false })?.ino
    : undefined;
const resolved = resolveTestTmpRoot(process.env[TEST_TMP_ROOT_ENV], process.pid, pidNamespace);

export const TEST_TMP_ROOT: string = resolved.root;
export const TEST_TMP_ROOT_OWNED: boolean = resolved.owned;
