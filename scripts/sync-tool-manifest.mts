/**
 * Generate and verify the versioned tool manifest (S2.1/S2.2).
 *
 * Writes docs/generated/tool-manifest.v1.json from TOOL_REGISTRY +
 * NATIVE_TOOL_CONTRACTS and checks it against the native Rust catalog and
 * executor. `--check` exits 1 on drift so CI rejects an unclassified tool,
 * a changed schema or a missing native arm.
 *
 * Run: npm run -s ops:sync-tool-manifest
 * Check: npm run -s ops:sync-tool-manifest -- --check
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import {
  DEFAULT_TOOL_MANIFEST_PATH,
  buildToolManifest,
  manifestNativeToolNames,
  parseToolManifest,
  serializeToolManifest,
} from '../src/gateway/tool-manifest.js';
import { buildCommandUsageLine, helpCommandStarters } from '../src/infra/cli/command-usage.js';
import { CLI_COMMAND_REGISTRY } from '../src/infra/cli/registry.js';

const CATALOG_TARGET = resolve('tests/fixtures/native-tool-contract.json');
const EXECUTOR_TARGET = resolve('crates/memphis-operator/src/chat_tool_executor.rs');
const MANIFEST_TARGET = resolve(DEFAULT_TOOL_MANIFEST_PATH);

function extractNativeNames(): string[] {
  const catalogSource = readFileSync(CATALOG_TARGET, 'utf8');
  const executorSource = readFileSync(EXECUTOR_TARGET, 'utf8');
  const catalog: { tools: { name: string }[] } = JSON.parse(catalogSource);
  const executor = executorSource.split('fn execute_native_tool(')[1];
  if (!Array.isArray(catalog.tools) || !executor)
    throw new Error('Native catalog/dispatcher boundaries missing');
  const advertised = catalog.tools.map((tool) => tool.name);
  const executable = [...executor.matchAll(/^ {8}"(memphis_[a-z0-9_]+)" =>/gm)].map(
    (match) => match[1],
  );
  if (JSON.stringify([...advertised].sort()) !== JSON.stringify([...executable].sort())) {
    throw new Error('Native catalog and executable tool arms differ');
  }
  return [...new Set(executable)].sort();
}

const manifest = buildToolManifest();
const prettier = await import('prettier');
const serialized = await prettier.format(serializeToolManifest(manifest), {
  ...(await prettier.resolveConfig(MANIFEST_TARGET)),
  filepath: MANIFEST_TARGET,
});
if (JSON.stringify(parseToolManifest(serialized)) !== JSON.stringify(manifest)) {
  throw new Error('Tool manifest failed to round-trip through the strict parser');
}

const manifestNative = manifestNativeToolNames(manifest);
const rustNative = extractNativeNames();
if (JSON.stringify(manifestNative) !== JSON.stringify(rustNative)) {
  const missingFromNative = manifestNative.filter((name) => !rustNative.includes(name));
  const unclassifiedNative = rustNative.filter((name) => !manifestNative.includes(name));
  throw new Error(
    [
      'Native tool manifest and Rust catalog/executor disagree.',
      missingFromNative.length
        ? `  manifest-native but not in Rust: ${missingFromNative.join(', ')}`
        : '',
      unclassifiedNative.length
        ? `  Rust-executable but not classified in the manifest: ${unclassifiedNative.join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

// S9 pairs the declared tool surface with concrete provider routes. A
// registry entry by itself cannot establish CLI, HTTP or TUI support.
const matrixPath = resolve('docs/generated/capabilities.md');
const providerRoutes = readFileSync('src/infra/http/routes/provider-diagnostics.ts', 'utf8');
const cli = readFileSync('src/infra/cli/handlers/system.handler.ts', 'utf8');
const tui = readFileSync('crates/memphis-tui/src/app.rs', 'utf8');
const diagnostics = [
  ['inspect', 'inspect', 'get', 'memphis_credential_inspect', 'configuration'],
  ['credential-check', 'credential-probe', 'post', 'memphis_credential_probe', 'local decryption'],
  ['probe', 'probe', 'post', 'memphis_provider_probe', 'remote generation, may incur charges'],
];
const rows = diagnostics.map(([operation, route, verb, name, evidence]) => {
  const path = '/v1/providers/' + route;
  if (
    !cli.includes("context.args.subcommand === '" + operation + "'") ||
    !tui.includes('"/providers inspect|credential-check|probe') ||
    !providerRoutes.includes('app.' + verb + "('" + path + "'") ||
    !manifest.tools.some((t) => t.name === name && t.surfaces.includes('gateway-mcp'))
  )
    throw Error('Missing provider diagnostic transport for ' + operation);
  return (
    '| ' +
    operation +
    ' | ' +
    verb.toUpperCase() +
    ' ' +
    path +
    ' | ' +
    name +
    ' | ' +
    evidence +
    ' |'
  );
});
const tools = manifest.tools.map((t) => {
  const arm = (s: (typeof t.surfaces)[number]) =>
    !t.surfaces.includes(s)
      ? 'unsupported'
      : s !== 'native' && t.gatewayHidden
        ? 'hidden'
        : t.featureFlag
          ? 'optional'
          : 'available';
  return [
    '| ' + t.name,
    t.tier,
    t.effect.class,
    arm('native'),
    arm('gateway-mcp'),
    arm('gateway-inprocess') + ' |',
  ].join(' | ');
});
const matrix = await prettier.format(
  [
    '# Memphis capabilities',
    'Generated from the tool manifest and provider dispatchers. Availability still depends on runtime policy, optional integrations and local permissions.',
    '## Provider diagnostics',
    'The CLI uses memphis providers with --provider. The TUI uses /providers followed by the operation and provider.',
    '',
    '| CLI and TUI operation | HTTP route | MCP | Evidence |',
    '|---|---|---|---|',
    ...rows,
    '',
    '## Registered tools',
    '| Name | Tier | Effect | Native | MCP | In-process |',
    '|---|---|---|---|---|---|',
    ...tools,
    '',
  ].join('\n'),
  { ...(await prettier.resolveConfig(matrixPath)), filepath: matrixPath },
);
if (!existsSync(matrixPath) || readFileSync(matrixPath, 'utf8') !== matrix) {
  if (process.argv.includes('--check'))
    throw Error('Run npm run ops:sync-tool-manifest to refresh the capability matrix');
  mkdirSync(dirname(matrixPath), { recursive: true });
  writeFileSync(matrixPath, matrix);
}

// Keep discovery separate from execution. Only the Rust runtime can authorize
// a native tool. Other surfaces are searchable documentation in Desktop.
const commandGroups = buildCommandUsageLine('<provider>').split(' | ');
const starters = [...new Set(CLI_COMMAND_REGISTRY.flatMap((entry) => entry.commands))];
const terminal = starters
  .filter((s): s is string => !!s)
  .sort()
  .map((name) => {
    // The compact chat group also contains "agents", "trust" and "mcp".
    // Do not mistake "status" in a subcommand list for a new top-level route.
    const usage = commandGroups.filter((group) => {
      const first = group.split(/[\s[]/, 1)[0];
      return first.includes('|') ? helpCommandStarters(group).has(name) : first === name;
    });
    return { name, usage };
  });
const help = tui.split('const HELP_ENTRIES: &[HelpEntry] = &[')[1]?.split('\n];')[0];
if (!help) throw Error('Cannot read TUI command routes');
const consoleHelp = [
  ...help.matchAll(/display:\s*"([^"]+)",[\s\S]*?route:\s*CommandRoute::(\w+),/g),
].map(([, display, route]) => ({ display, route }));
if (!consoleHelp.length || consoleHelp.length !== help.split('HelpEntry {').length - 1)
  throw Error('Desktop must account for each TUI help entry');
const catalogue = {
  version: 1,
  cli: terminal,
  tui: consoleHelp,
  tools: manifest.tools.map(
    ({ name, tier, effect, surfaces, gatewayHidden, featureFlag, description }) => ({
      name,
      tier,
      effect: effect.class,
      description,
      surfaces: surfaces.filter((s) => s === 'native' || !gatewayHidden),
      optional: Boolean(featureFlag),
    }),
  ),
};
const desktopPath = resolve('docs/generated/desktop-catalog.v1.json');
const contents = await prettier.format(JSON.stringify(catalogue), {
  ...(await prettier.resolveConfig(desktopPath)),
  filepath: desktopPath,
});
if (!existsSync(desktopPath) || readFileSync(desktopPath, 'utf8') !== contents) {
  if (process.argv.includes('--check'))
    throw Error('Run npm run ops:sync-tool-manifest to refresh the desktop catalog');
  writeFileSync(desktopPath, contents);
}
const current = existsSync(MANIFEST_TARGET) ? readFileSync(MANIFEST_TARGET, 'utf8') : '';
if (current === serialized) {
  console.log('[sync-tool-manifest] up to date');
  process.exit(0);
}

if (process.argv.includes('--check')) {
  console.error(
    `[sync-tool-manifest] drift: ${DEFAULT_TOOL_MANIFEST_PATH} is out of sync with the tool registry/contract`,
  );
  console.error('[sync-tool-manifest] run: npm run -s ops:sync-tool-manifest');
  process.exit(1);
}

mkdirSync(dirname(MANIFEST_TARGET), { recursive: true });
writeFileSync(MANIFEST_TARGET, serialized, 'utf8');
console.log(`[sync-tool-manifest] generated ${DEFAULT_TOOL_MANIFEST_PATH}`);
