import { defineConfig } from 'vitest/config';

import { TEST_TMP_ROOT, TEST_TMP_ROOT_ENV } from './tests/helpers/test-tmp-root.js';

// The workers inherit the environment of the process that spawned them, so
// this is what actually puts every fixture inside the run's directory.
// `test.env` does not reach them on this Vitest version — measured:
// TMPDIR was undefined in the worker with it set in the config.
process.env[TEST_TMP_ROOT_ENV] = TEST_TMP_ROOT;
process.env.TMPDIR = TEST_TMP_ROOT;
process.env.TMP = TEST_TMP_ROOT;
process.env.TEMP = TEST_TMP_ROOT;

export default defineConfig({
  test: {
    silent: 'passed-only',
    setupFiles: ['tests/setup-isolation.ts'],
    // Every fixture a test creates lands in one directory that this run
    // owns and removes when it ends. 258 test files build their own
    // `mkdtempSync` fixtures and about 140 never clean them up; on the
    // operator's host that had grown to 2 145 directories, 212 MB of a
    // tmpfs — which is RAM. `os.tmpdir()` honours TMPDIR, so this moves
    // the whole class of leaks into one removable place instead of 140
    // per-file cleanups that every new test would undo.
    //
    // The directory carries the run's PID and its PID namespace on Linux,
    // so concurrent runs cannot delete each other's fixtures. It lives in
    // the system temp dir, not in the repository: a fixture under the run
    // root is walked upwards by resolveInstallRoot, and from inside a
    // Memphis checkout that walk finds the checkout.
    globalSetup: ['tests/global-setup.ts'],
    // 15s was below what the I/O-bound suites actually need. doctor-v2
    // runs 12 full scans at ~6.5s each; cli.ask-session takes 11s alone.
    // On a 4-core host a 544-file run pushes both past 15s and they fail
    // on the clock, not on logic — they pass every time in isolation.
    // 30s keeps a genuine hang visible (it would still time out) while
    // leaving room for slower GitHub Actions runners (2 vCPU).
    testTimeout: 30000,
    include: ['tests/**/*.test.ts'],
    exclude: [
      '.memphis-intake/**',
      'reference/**',
      'node_modules/**',
      'dist/**',
      // Packs the whole repo with `npm pack` and unpacks it again, then
      // probes the packaged CLI. Measured 83 s on the operator's Linux box
      // and over the 240 s ceiling on a GitHub macos runner, which turned
      // `cross-arch (macos-latest)` red for a path we do not work on.
      // This suite proves the distribution artifact, not the code. It stays
      // reachable on demand:
      //   npm run -s ops:validate-package-artifact
      // and it is still exercised by the release path —
      // scripts/rc-drill.sh:324 runs it as the "bounded package proof",
      // wired into scripts/release-smoke.sh and offline-acceptance.yml.
      'tests/ops/package-artifact-validator.test.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      exclude: ['tests/**', 'scripts/**', 'dist/**', '**/*.d.ts'],
      thresholds: {
        statements: 66,
        branches: 57,
        functions: 72,
        lines: 67,
      },
    },
    env: {
      // 2026-09-30: this was NOT set, and every test inherited
      // NODE_ENV=development from the shell. Three separate isolation
      // guards in this codebase all key on `NODE_ENV === 'test'`:
      //
      //   shouldUseIsolatedTestMemory   (src/gateway/memory-client.ts)
      //   shouldUseTestIsolatedCognitiveState (src/cognitive/runtime-support.ts)
      //   shouldUseIsolatedTestMemory's sibling in the http path
      //
      // With the flag off, all of them were FALSE, so any test that did
      // not set NODE_ENV itself read and wrote the operator's LIVE
      // runtime: real chain files, real embed index, real cognitive
      // state, and a real Ollama embedding call per turn.
      //
      // Measured cost of one turn that reached the live runtime:
      //   runPostResponseCognitivePass  29.8 s   (ModelA auto-capture)
      //   memory.store (live journal)   354 ms
      //   bridge.embed_search, cold     6.79 s
      //
      // It also made the suite non-hermetic: a test's result depended on
      // how much the operator had written that day. That is why
      // `local-worker-runner.test.ts` sat right on its 30s timeout - the
      // 28.5s was not the worker, it was the cognitive pass reaching into
      // ~/.memphis. It passes alone and fails under load because the cost
      // scales with the real data directory.
      //
      // Setting it here, not per-test: the guards are the contract, and a
      // per-test opt-in is how they got switched off in the first place.
      // A test that genuinely needs production NODE_ENV can override it
      // in its own file.
      NODE_ENV: 'test',
      MEMPHIS_API_TOKEN: '',
      RUST_CHAIN_ENABLED: 'true',
      // Pin rate-limit defaults for deterministic test behavior regardless
      // of what the operator's local .env contains.
      MEMPHIS_RATE_LIMIT_SENSITIVE_MAX: '10',
      MEMPHIS_RATE_LIMIT_GLOBAL_MAX: '100',
      // Operator .env must never reach the test suite. SLO_evaluator's
      // default threshold is 3000ms; a local `MEMPHIS_SLO_TURN_P99_MS=90000`
      // made evaluateSlos() read the operator's tuning and report 'pass'
      // for a span the test asserts must be 'fail'. Pin the values the
      // code defaults to, so a test asserts production defaults rather
      // than whatever this machine happens to be configured for.
      MEMPHIS_SLO_TURN_P99_MS: '3000',
      MEMPHIS_SLO_ERROR_RATE_MAX: '0.05',
      // Same class: durable-memory reads the surface consent default.
      // An operator-level `..._DEFAULT_CONSENT=exportable` overrode the
      // per-surface hint the test exercises (chat class → local-only).
      MEMPHIS_SURFACE_TELEGRAM_DEFAULT_CONSENT: 'local-only',
      MEMPHIS_DEFAULT_CONSENT: 'local-only',
      // NB: do NOT set MEMPHIS_NAPI_HARD_EXIT=1 here. Vitest worker
      // forks are long-lived (one process runs many test files in
      // sequence). If the auto-shutdown guard hard-exits the worker
      // when a single test file's `process.on('exit')` fires, vitest's
      // pool sees the worker disappear mid-job and reports "Worker
      // forks emitted error". The hard-exit knob is for genuine
      // one-shot scripts (npm run -s ops:..., test runner subprocesses
      // in tests/integration/script-shutdown-segv-stress.test.ts).
    },
    // Pool intentionally left as default (forks). We tried two
    // workarounds for the CI "Worker exited unexpectedly" race:
    //   1. forks + singleFork: serialised teardowns, but the race
    //      still triggered (so it's not parallelism — it's the
    //      teardown sequence itself, same surface as issue #270).
    //   2. pool: 'threads': worker_threads share the parent V8
    //      isolate (no fork() teardown race), BUT they also share
    //      `process.env`, and Memphis tests mutate env per-file
    //      (RUST_CHAIN_REQUIRE_SIGNATURES, RUST_CHAIN_SIGNER_KEY_HEX,
    //      MEMPHIS_VAULT_*). Cross-test pollution surfaced as
    //      `tests/integration/signed-block-gate.test.ts` failing
    //      with "promise resolved instead of rejecting" — the
    //      reject path needed env unset, but a sibling thread had
    //      set it. Threads is incompatible with current test code.
    //
    // Hard-exit (Track B) eliminates the dlclose race for one-shot
    // scripts but is incompatible with vitest's long-lived worker
    // forks. The worker teardown path keeps relying on the partial
    // mitigations from PR #353/#424 plus the narrow `onUnhandledError`
    // filter below.
    //
    // Codex Round 1 #528 caught the prior implementation gap: the
    // earlier `dangerouslyIgnoreUnhandledErrors: true` swallowed EVERY
    // unhandled error / rejection from the whole test run, not just
    // the post-test worker-exit race. A test that schedules a
    // rejected promise or crashes after its assertions could report
    // green in CI. The narrow `onUnhandledError` callback below only
    // suppresses the specific "Worker forks emitted error" /
    // "Worker exited unexpectedly" signature emitted by the vitest
    // pool when a worker fork's V8↔Rust dlclose race kills it
    // post-tests. Anything else propagates as a hard CI failure.
    //
    // Set MEMPHIS_STRICT_VITEST_RACE=1 to disable even the narrow
    // suppression when investigating a deeper Track B path
    // (e.g. NAPI v3 finalizer registration).
    onUnhandledError(error) {
      if (process.env.MEMPHIS_STRICT_VITEST_RACE === '1') {
        return true; // propagate everything in strict mode
      }
      const message = error?.message ?? '';
      const isPostTestPoolRace =
        message.includes('Worker exited unexpectedly') ||
        message.includes('Worker forks emitted error') ||
        message.includes('[vitest-pool]');
      // Returning `false` suppresses this single error; everything
      // else (return `true`) propagates as a normal CI failure.
      return !isPostTestPoolRace;
    },
  },
});
