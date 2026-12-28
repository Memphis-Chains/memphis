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
