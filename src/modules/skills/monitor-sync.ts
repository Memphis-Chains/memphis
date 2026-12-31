import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';

import {
  applySkillInstallation,
  planSkillInstallation,
  validateSkillManifestFile,
} from './catalog.js';
import { listSkillRegistryRecords, recordInstalledSkill } from './registry.js';
import { getSkillsPath } from '../../config/paths.js';
import {
  findSkillContractFindings,
  parseSkillSidecarDeclaration,
} from '../../infra/audit/skill-sidecar-contract.js';

const tools = {
  'self-steering-monitor': ['memphis_self_governance_status', 'memphis_slo_status'],
  'self-steering-recovery': ['memphis_health', 'memphis_self_governance_status'],
};
type MonitorId = keyof typeof tools;

function plainFile(path: string, limit = 65536) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    realpathSync(path) !== resolve(path) ||
    stat.size > limit
  ) {
    throw new Error('unsafe skill file');
  }
}

function readPackage(dir: string, id: MonitorId) {
  const file = join(dir, 'manifest.json');
  const doc = join(dir, 'SKILL.md');
  plainFile(file);
  plainFile(doc);
  const result = validateSkillManifestFile(file);
  if (!result.ok) throw new Error('invalid manifest');
  const { manifest } = result.ref;
  const markdown = readFileSync(doc, 'utf8');
  if (
    manifest.id !== id ||
    !same(manifest.tools, tools[id]) ||
    parseSkillSidecarDeclaration(markdown).rawSidecarWrites !== 'none' ||
    !same(JSON.parse(readFileSync(file, 'utf8')), manifest) ||
    findSkillContractFindings({ skillId: id, file: doc, src: markdown }).length
  ) {
    throw new Error('unexpected monitor contract');
  }
  return { manifest, markdown };
}

export function installedMonitor(id: MonitorId, rawEnv: NodeJS.ProcessEnv = process.env) {
  const dir = getSkillsPath(rawEnv);
  const registry = join(dir, 'registry.json');
  plainFile(registry, 4 * 1024 * 1024);
  if (JSON.parse(readFileSync(registry, 'utf8')).schemaVersion !== 1) {
    throw new Error('incompatible registry');
  }
  const records = listSkillRegistryRecords(rawEnv).filter((entry) => entry.id === id);
  const entry = records[0];
  const installed = join(dir, 'installed', id);
  const catalog = join(dir, 'catalog', id);
  const pkg = readPackage(installed, id);
  if (
    records.length !== 1 ||
    entry.installed !== true ||
    entry.installedPath !== installed ||
    entry.catalogPath !== catalog ||
    !same(entry.tools, pkg.manifest.tools) ||
    !same(entry.tags, pkg.manifest.tags) ||
    entry.name !== pkg.manifest.name ||
    entry.description !== pkg.manifest.description ||
    !same(pkg, readPackage(catalog, id))
  ) {
    throw new Error('local monitor conflict');
  }
  return pkg;
}

// Read only local, committed main snapshots. Never pull, run a skill's
// instructions or replace an installation not traceable to that history.
export function syncMonitor(id: MonitorId, root: string, rawEnv: NodeJS.ProcessEnv = process.env) {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  const dir = 'skills/' + id;
  const file = dir + '/manifest.json';
  const doc = dir + '/SKILL.md';
  const head = git('rev-parse', '--verify', 'refs/heads/main').trim();
  const version = (rev: string) => ({
    manifest: JSON.parse(git('show', rev + ':' + file)) as unknown,
    markdown: git('show', rev + ':' + doc),
  });
  const before = installedMonitor(id, rawEnv);
  const next = readPackage(join(root, dir), id);
  if (!same(version(head), next)) return 'uncommitted';
  if (same(before, next)) return 'current';
  const history = git('log', '--first-parent', '-n', '20', '--format=%H', head, '--', file, doc)
    .trim()
    .split('\n');
  if (!history.some((rev) => same(version(rev), before))) return 'conflict';

  const ref = {
    manifest: next.manifest,
    source: { kind: 'file' as const, path: join(root, file) },
  };
  const plan = planSkillInstallation(ref, { rawEnv });
  const registry = join(getSkillsPath(rawEnv), 'registry.json');
  execFileSync(
    join(root, 'skills/halt-aware-destructive-ops/check.sh'),
    [...plan.directories, ...plan.files.map((item) => item.path), registry],
    { stdio: 'ignore', timeout: 10000 },
  );
  if (
    plan.markdown !== next.markdown ||
    !same(installedMonitor(id, rawEnv), before) ||
    head !== git('rev-parse', '--verify', 'refs/heads/main').trim()
  )
    return 'conflict';
  const materialized = applySkillInstallation(plan, ref, { force: true });
  recordInstalledSkill(ref, materialized, rawEnv);
  return same(installedMonitor(id, rawEnv), next) ? 'updated' : 'conflict';
}
