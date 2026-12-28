import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { NATIVE_TOOL_CONTRACTS } from '../../src/gateway/tool-contract.js';
import {
  DEFAULT_TOOL_MANIFEST_PATH,
  TOOL_MANIFEST_SCHEMA_VERSION,
  TOOL_MANIFEST_VERSION,
  buildToolManifest,
  findManifestTool,
  manifestNativeToolNames,
  parseToolManifest,
  serializeToolManifest,
} from '../../src/gateway/tool-manifest.js';
import { TOOL_REGISTRY } from '../../src/gateway/tool-registry.js';

describe('versioned tool manifest (S2.1/S2.2)', () => {
  it('describes every registered tool with versioned policy, effect, surface and schema metadata', () => {
    const manifest = buildToolManifest();

    expect(manifest.manifestVersion).toBe(TOOL_MANIFEST_VERSION);
    expect(manifest.schemaVersion).toBe(TOOL_MANIFEST_SCHEMA_VERSION);
    expect(manifest.tools.map((tool) => tool.name)).toEqual(
      Object.keys(TOOL_REGISTRY).sort((a, b) => a.localeCompare(b)),
    );

    for (const tool of manifest.tools) {
      expect(tool.schemaVersion).toBe(1);
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.capabilities.length).toBeGreaterThan(0);
      expect(tool.effect.class).toMatch(/^(read|mutation|network|process)$/);
      expect(tool.effect.sideEffecting).toBe(
        tool.capabilities.some((capability) => capability !== 'read'),
      );
      expect(tool.surfaces.length).toBeGreaterThan(0);
      expect(tool.executors.length).toBeGreaterThan(0);
      expect(tool.policy).toMatchObject({
        evaluator: 'resolveToolPolicy',
        tier: tool.tier,
        capabilities: tool.capabilities,
      });
      expect(tool.deprecated).toBe(false);
      expect(tool.deprecation).toBeNull();
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
      expect(tool.outputSchema).toMatchObject({ type: 'object' });
    }
  });

  it('classifies native-only tools as native and excludes gateway surfaces', () => {
    const manifest = buildToolManifest();
    const vaultList = findManifestTool(manifest, 'memphis_vault_list');
    const cronScript = findManifestTool(manifest, 'memphis_cron_script');

    expect(vaultList).toMatchObject({
      gatewayHidden: true,
      surfaces: ['native'],
      executors: ['native-rust'],
    });
    expect(cronScript).toMatchObject({
      gatewayHidden: true,
      surfaces: ['native'],
      executors: ['native-rust'],
    });

    const nativeTools = manifestNativeToolNames(manifest);
    const contractNative = NATIVE_TOOL_CONTRACTS.filter((contract) =>
      contract.exposures.includes('native'),
    )
      .map((contract) => contract.name)
      .sort();
    expect(nativeTools).toEqual(contractNative);
  });

  it('native manifest surfaces match the Rust catalog and executor names', () => {
    const manifestNative = manifestNativeToolNames(buildToolManifest());
    const catalogSource = readFileSync(
      resolve('crates/memphis-operator/src/chat_tool_catalog.rs'),
      'utf8',
    );
    const executorSource = readFileSync(
      resolve('crates/memphis-operator/src/chat_tool_executor.rs'),
      'utf8',
    );
    const catalog = catalogSource
      .split('fn native_tool_definitions()')[1]
      ?.split('fn tool_tier(')[0];
    const executor = executorSource.split('fn execute_native_tool(')[1];
    expect(catalog).toBeDefined();
    expect(executor).toBeDefined();
    expect(catalog).toContain('crate::chat_tool_contract::NATIVE_TOOL_CONTRACT_JSON');
    const projection: { tools: { name: string }[] } = JSON.parse(
      readFileSync(resolve('tests/fixtures/native-tool-contract.json'), 'utf8'),
    );
    const advertised = projection.tools.map((tool) => tool.name).sort();
    const executable = [...(executor as string).matchAll(/^ {8}"(memphis_[a-z0-9_]+)" =>/gm)]
      .map((match) => match[1])
      .sort();

    expect(manifestNative).toEqual(advertised);
    expect(manifestNative).toEqual(executable);
  });

  it('round-trips through the strict parser and matches the generated doc', () => {
    const manifest = buildToolManifest();
    const serialized = serializeToolManifest(manifest);
    expect(parseToolManifest(serialized)).toEqual(manifest);

    const generated = readFileSync(resolve(DEFAULT_TOOL_MANIFEST_PATH), 'utf8');
    expect(parseToolManifest(generated)).toEqual(manifest);
  });

  it('explicitly rejects unknown manifest versions, schema versions and capabilities', () => {
    const manifest = buildToolManifest();
    expect(() => parseToolManifest({ ...manifest, manifestVersion: 999 })).toThrow(
      /Unsupported tool manifest version/,
    );
    expect(() => parseToolManifest({ ...manifest, schemaVersion: 999 })).toThrow(
      /Unsupported tool manifest schema version/,
    );

    const mutated = JSON.parse(JSON.stringify(manifest)) as {
      tools: Array<{ name: string; capabilities: string[] }>;
    };
    mutated.tools[0]!.capabilities.push('unclassified-capability');
    expect(() => parseToolManifest(mutated)).toThrow(/Unclassified tool capability/);

    const badExecutor = JSON.parse(JSON.stringify(manifest)) as {
      tools: Array<{ executors: string[] }>;
    };
    badExecutor.tools[0]!.executors = ['unknown-executor'];
    expect(() => parseToolManifest(badExecutor)).toThrow(/Unclassified tool executor/);
  });

  it('rejects an unclassified native contract entry without registry metadata', () => {
    expect(() =>
      buildToolManifest({
        contracts: [
          ...NATIVE_TOOL_CONTRACTS,
          {
            name: 'memphis_unclassified',
            tier: 0,
            capabilities: ['read'],
            exposures: ['native'],
            gatewayHidden: true,
          },
        ],
      }),
    ).toThrow(/Unclassified executable operation/);
  });

  it('rejects a registered tool without an input schema', () => {
    const broken = {
      ...TOOL_REGISTRY,
      memphis_missing_schema: {
        name: 'memphis_missing_schema',
        tier: 0,
        capabilities: ['read'],
        description: 'missing schema',
      },
    };
    expect(() => buildToolManifest({ registry: broken as never })).toThrow(/Missing input schema/);
  });

  it('supports explicit deprecation metadata and rejects broken replacement references', () => {
    const deprecatedRegistry = {
      ...TOOL_REGISTRY,
      memphis_journal: {
        ...TOOL_REGISTRY.memphis_journal!,
        deprecation: {
          since: '1.0',
          replacement: 'memphis_search',
          reason: 'test deprecation',
        },
      },
    };
    const manifest = buildToolManifest({ registry: deprecatedRegistry });
    expect(findManifestTool(manifest, 'memphis_journal')).toMatchObject({
      deprecated: true,
      deprecation: {
        since: '1.0',
        replacement: 'memphis_search',
        reason: 'test deprecation',
      },
    });

    const brokenRegistry = {
      ...TOOL_REGISTRY,
      memphis_journal: {
        ...TOOL_REGISTRY.memphis_journal!,
        deprecation: { since: '1.0', replacement: 'memphis_ghost', reason: 'bad replacement' },
      },
    };
    expect(() => buildToolManifest({ registry: brokenRegistry })).toThrow(
      /replacement memphis_ghost is not classified/,
    );
  });
});
