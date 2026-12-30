import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const file = 'docs/roadmap/current-priorities.md';
const weekly = 'refs/heads/chore/priorities-weekly';
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'memphis-tuesday-'));
  homes.push(home);
  const repo = join(home, 'memphis');
  const remote = join(home, 'origin.git');
  const bin = join(home, '.local/bin');
  const scratch = join(home, 'tmp');
  const last = join(home, '.memphis/logs/last-tuesday-code.md');
  const calls = join(home, 'calls');
  const env = {
    HOME: home,
    TMPDIR: scratch,
    LANG: 'C.UTF-8',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
  };
  function write(path: string, content: string, mode = 0o600) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode });
  }
  mkdirSync(scratch);
  mkdirSync(repo);
  symlinkSync(join(root, 'node_modules'), join(repo, 'node_modules'), 'dir');
  for (const path of ['crons/tuesday-code.sh', 'scripts/tuesday_priorities.py']) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(root, path), join(repo, path));
  }
  function git(...args: string[]) {
    const result = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }
  function fake(fileName: string, script: string) {
    write(fileName, '#!/bin/sh\nset -eu\n' + script, 0o755);
  }
  fake(
    join(bin, 'curl'),
    `
    case "$CASE" in
      offline) exit 6 ;;
      unauthorized) echo "curl: (22) The requested URL returned error: 401" >&2; exit 22 ;;
      broken) echo '{'; exit 0 ;;
      invalid) echo '[{}]'; exit 0 ;;
    esac
    case "$*" in
      *commits/*/pulls*)
        if [ "$CASE" = squash ]; then
          cat "$HOME/merged.json"
        else
          echo '[]'
        fi ;;
      *issues*)
        if [ "$CASE" = empty ]; then echo '[]'; else
          echo '[{"number":50,"title":"Exact issue"},{"number":5,"title":"Wrong issue"},{"number":91,"title":"Review","pull_request":{}}]'
        fi ;;
      *pulls/91*) echo '{"mergeable":false}' ;;
      *actions/workflows/weekly-runtime-kpi.yml/runs*)
        if [ "$CASE" = empty ]; then
          echo '{"total_count":0,"workflow_runs":[]}'
        else
          echo '{"total_count":1,"workflow_runs":[{"id":42,"head_sha":"0123456789012345678901234567890123456789","created_at":"2026-12-21T10:59:46Z","status":"completed"}]}'
        fi ;;
      *actions/runs/42/jobs*)
        if [ "$CASE" = missing_kpi ]; then echo '{"jobs":[]}'; else
          echo '{"jobs":[{"name":"weekly-kpi","steps":[{"name":"Compute weekly KPI","conclusion":"failure"},{"name":"Publish weekly KPI","conclusion":"skipped"}]}]}'
        fi ;;
      *actions/runs*)
        case "$CASE" in
          bad_ci) echo '{"total_count":12,"workflow_runs":[]}' ;;
          empty) echo '{"total_count":0,"workflow_runs":[]}' ;;
          *) echo '{"total_count":3,"workflow_runs":[{"name":"build","conclusion":"failure"},{"name":"tests","conclusion":"skipped"},{"name":"format","conclusion":"success"}]}' ;;
        esac ;;
      *) exit 2 ;;
    esac
  `,
  );
  fake(
    join(bin, 'gh'),
    `
    echo "$*" >> "$HOME/calls"
    case "$*" in
      *"pr list"*)
        case "$CASE" in login) exit 1 ;; open) echo 10 ;; bad_pr) echo broken ;; *) echo 0 ;; esac ;;
      *"pr create"*) if [ "$CASE" = pr_error ]; then exit 1; fi ;;
      *) exit 2 ;;
    esac
  `,
  );
  fake(
    join(bin, 'memphis'),
    `
    test "$1 $2 $3" = "telegram send --value"
    echo telegram >> "$HOME/calls"
    test "$CASE" != delivery_error
    printf %s "$4" > "$HOME/message"
  `,
  );
  write(join(repo, 'dist/package.json'), '{"type":"module"}');
  write(join(repo, 'dist/infra/config/env.js'), '');
  write(
    join(repo, 'dist/mcp/tools/decide.js'),
    `
    import {appendFileSync} from "node:fs";
    export function runMemphisDecide() {
      appendFileSync(process.env.HOME + "/calls", "decision\\n");
      return {success:true,index:42};
    }
  `,
  );
  fake(
    join(repo, '.githooks/pre-commit'),
    `
    test "$(git diff --cached --name-only)" = "docs/roadmap/current-priorities.md"
    test -L node_modules
    echo hook >> "$HOME/calls"
  `,
  );
  write(calls, '');
  write(last, 'previous delivery');
  write(join(repo, file), 'old snapshot\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test Operator');
  git('config', 'user.email', 'operator@example.test');
  git('add', file, '.githooks/pre-commit');
  git('commit', '-qm', 'fix(tui): address issue #50');
  const main = git('rev-parse', 'HEAD');
  git('init', '--bare', '-q', '-b', 'main', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  git('switch', '-qc', 'work/operator');
  write(join(repo, 'local.txt'), 'operator-only commit');
  git('add', 'local.txt');
  git('commit', '-qm', 'chore(local): pending work');
  write(join(repo, 'local.txt'), 'staged by operator');
  git('add', 'local.txt');
  write(join(repo, 'local.txt'), 'unstaged too');
  write(join(repo, file), 'local draft');
  const head = git('rev-parse', 'HEAD');
  const tip = () => git('ls-remote', '--heads', 'origin', weekly).split('\t')[0];
  const published = (...args: string[]) => git('--git-dir', remote, ...args);

  function run(scenario = 'ok', ...args: string[]) {
    const index = readFileSync(join(repo, '.git/index'));
    const before = published('rev-parse', 'main');
    const result = spawnSync('bash', ['crons/tuesday-code.sh', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...env, CASE: scenario },
      timeout: 15000,
    });
    expect(result.error).toBeUndefined();
    expect(git('branch', '--show-current')).toBe('work/operator');
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(repo, '.git/index'))).toEqual(index);
    expect(git('show', ':local.txt')).toBe('staged by operator');
    expect(readFileSync(join(repo, 'local.txt'), 'utf8')).toBe('unstaged too');
    expect(readFileSync(join(repo, file), 'utf8')).toBe('local draft');
    expect(published('rev-parse', 'main')).toBe(before);
    expect(readdirSync(scratch)).toEqual([]);
    return { ...result, calls: readFileSync(calls, 'utf8'), last: readFileSync(last, 'utf8') };
  }
  return { git, run, tip, main, remote, home, head, published };
}

// The cron runs from a Linux systemd user unit and uses bash >= 4.2
// (`[[ -v VAR ]]`), GNU `date -Idate` and `timeout`. The macOS runner has
// bash 3.2 and BSD date, so the script cannot run there: measured
// 2026-12-30 on cross-arch macos-latest, every test failed with
// `conditional binary operator expected` / `date: illegal option -- d`.
describe.skipIf(process.platform !== 'linux')('Tuesday priority report', () => {
  it('previews without a commit, PR, decision or delivery', () => {
    const f = fixture();
    const result = f.run('ok', '--dry-run');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Otwarte zgłoszenia 2 · PR 1');
    expect(result.stdout).toContain('Exact issue');
    expect(result.stdout).not.toContain('Wrong issue');
    expect(result.stdout).toContain('[CONFLICT] Review');
    expect(result.stdout).toContain('skipped ×1');
    expect(result.stdout).toContain('1×');
    expect(result.stdout).toContain('KPI z 2026-12-21');
    expect(result.stdout).toContain('obliczenia `failure`, publikacja `skipped`');
    const formatted = spawnSync(
      join(root, 'node_modules/.bin/prettier'),
      ['--check', '--stdin-filepath', file],
      {
        input: result.stdout,
        cwd: root,
        encoding: 'utf8',
      },
    );
    expect(formatted.status, formatted.stderr).toBe(0);
    expect(result.calls).toBe('');
    expect(result.last).toBe('previous delivery');
    expect(f.tip()).toBe('');
  });

  it('accepts a measured zero and never calls an empty run list green', () => {
    const result = fixture().run('empty', '--dry-run');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Otwarte zgłoszenia 0 · PR 0');
    expect(result.stdout).toContain('Brak przebiegów CI');
    expect(result.stdout).toContain('KPI — brak zaplanowanych przebiegów');
    expect(result.stdout).not.toContain('sukcesem');
  });

  it.each([
    'offline',
    'unauthorized',
    'broken',
    'invalid',
    'bad_ci',
    'missing_kpi',
    'login',
    'bad_pr',
  ])('stops before publication on %s', (scenario) => {
    const f = fixture();
    const result = f.run(scenario);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Priorytety');
    if (scenario === 'unauthorized') expect(result.stderr).toContain('401');
    expect(result.calls).not.toMatch(/decision|hook|pr create|telegram/);
    expect(result.last).toBe('previous delivery');
    expect(f.tip()).toBe('');
  });

  it('publishes the one report from fresh main and delivers only after PR creation', () => {
    const f = fixture();
    const newer = f.git(
      'commit-tree',
      f.main + '^{tree}',
      '-p',
      f.main,
      '-m',
      'chore(main): advance',
    );
    f.git('push', '-q', f.remote, newer + ':refs/heads/main');
    // The push targets a path that matches the `origin` URL. git 2.56
    // (the runners) updates the remote-tracking ref in that case; git 2.53
    // (the operator host) does not. Measured 2026-12-30 on cross-arch arm64:
    // line 260 received the newer sha. Re-pin the precondition this test is
    // about - the local view of origin/main is stale, so the report has to
    // fetch before it can publish.
    f.git('update-ref', 'refs/remotes/origin/main', f.main);
    expect(f.git('rev-parse', 'origin/main')).toBe(f.main);
    const r = f.run();
    expect(r.status, r.stderr).toBe(0);
    const tip = f.tip();
    expect(f.published('rev-parse', tip + '^')).toBe(newer);
    expect(f.published('diff', '--name-only', newer, tip)).toBe(file);
    expect(f.published('log', '-1', '--format=%B', tip)).toContain('decisions/42');
    expect(r.calls).toMatch(
      /pr list.*decision\nhook\n.*pr create --head chore\/priorities-weekly --base main.*telegram/s,
    );
    expect(r.last.trim()).toBe(f.published('show', tip + ':' + file));
    expect(readFileSync(join(f.home, 'message'), 'utf8')).toBe(r.last.trim());
  });

  it('refuses to publish over unrelated work on the weekly branch', () => {
    const f = fixture();
    f.git('push', '-q', 'origin', 'HEAD:' + weekly);
    const r = f.run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('wymaga przeglądu');
    expect(r.calls).toBe('');
    expect(f.tip()).toBe(f.head);
    expect(r.last).toBe('previous delivery');
  });

  it('updates an open report PR without creating a duplicate and keeps CI in a long digest', () => {
    const f = fixture();
    const first = f.run();
    expect(first.status, first.stderr).toBe(0);
    const priorTip = f.tip();
    const extra = Array.from(
      { length: 50 },
      (_, i) => 'HEAD:refs/heads/feature-a-long-realistic-branch-name-' + i,
    );
    f.git('push', '-q', 'origin', ...extra);
    const result = f.run('open');
    expect(result.status, result.stderr).toBe(0);
    expect(f.published('rev-parse', f.tip() + '^')).toBe(priorTip);
    expect(result.calls.match(/pr create/g)).toHaveLength(1);
    expect(result.last).toContain('feature-a-long-realistic-branch-name-49');
    const message = readFileSync(join(f.home, 'message'), 'utf8');
    expect(Buffer.byteLength(message)).toBeLessThan(3900);
    expect(message).toContain('## E. CI');
    expect(message).not.toContain('�');
  });

  it('rejects divergent history even if the two trees match', () => {
    const f = fixture();
    const old = f.git('commit-tree', f.main + '^{tree}', '-m', 'chore(report): other history');
    f.git('push', '-q', 'origin', old + ':' + weekly);
    const r = f.run();
    expect(r.status).not.toBe(0);
    expect(r.calls).toBe('');
    expect(f.tip()).toBe(old);
  });

  it('retains the exact squashed head and publishes from main on an independent branch', () => {
    const f = fixture();
    const old = f.git('commit-tree', f.main + '^{tree}', '-m', 'chore(report): merged report');
    f.git('push', '-q', 'origin', old + ':' + weekly);
    const repo = { full_name: 'Memphis-Chains/memphis' };
    const pr = {
      merged_at: '2026-12-01T10:00:00Z',
      merge_commit_sha: f.main,
      head: { ref: 'chore/priorities-weekly', sha: old, repo },
      base: { ref: 'main', repo },
    };
    writeFileSync(join(f.home, 'merged.json'), JSON.stringify([pr]));
    const result = f.run('squash');
    expect(result.status, result.stderr).toBe(0);
    expect(f.tip()).toBe(old);
    const next = weekly + '-' + f.main.slice(0, 12);
    expect(f.published('rev-parse', next + '^')).toBe(f.main);
    expect(result.calls).toContain(
      'pr create --head ' + next.slice('refs/heads/'.length) + ' --base main',
    );
  });

  it('does not trust an old tracking ref after a rejected push', () => {
    const f = fixture();
    f.git('push', '-q', 'origin', f.main + ':' + weekly);
    writeFileSync(join(f.remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const result = f.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('odrzucił raport');
    expect(result.calls).not.toMatch(/pr create|telegram/);
    expect(result.last).toBe('previous delivery');
    expect(f.tip()).toBe(f.main);
  });

  it('can finish opening a PR after an interrupted run without a duplicate commit', () => {
    const f = fixture();
    const first = f.run('pr_error');
    expect(first.status).not.toBe(0);
    expect(first.calls).not.toContain('telegram');
    expect(first.last).toBe('previous delivery');
    const tip = f.tip();
    const second = f.run();
    expect(second.status, second.stderr).toBe(0);
    expect(f.tip()).toBe(tip);
    expect(second.calls.match(/decision/g)).toHaveLength(1);
    expect(second.calls).toContain('telegram');
  });

  it('keeps the previous delivered snapshot when Telegram fails', () => {
    const f = fixture();
    const result = f.run('delivery_error');
    expect(result.status).not.toBe(0);
    expect(result.last).toBe('previous delivery');
  });
});
