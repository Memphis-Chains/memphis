/**
 * Versioned tool manifest (S2.1/S2.2).
 *
 * One generated description of every tool the runtime can advertise or
 * execute: tier, capability, derived effect, supported surfaces, executors,
 * input/output schema and deprecation metadata.
 *
 * The manifest is built from `TOOL_REGISTRY` (schemas and descriptions) and
 * `NATIVE_TOOL_CONTRACTS` (native surface classification). It fails closed:
 * a contract entry without registry metadata, a tool without an input schema,
 * invalid capabilities or a broken deprecation reference throws instead of
 * silently producing an unclassified entry. `parseToolManifest` rejects
 * unknown manifest/schema versions and unknown capabilities explicitly.
 */

import { z } from 'zod';

import { NATIVE_TOOL_CONTRACTS, type ToolContract } from './tool-contract.js';
import { buildRegistryInputJsonSchema } from './tool-json-schema.js';
import type { ToolCapability, ToolDeprecation, ToolMeta, ToolTier } from './tool-metadata.js';
import { TOOL_REGISTRY } from './tool-registry.js';

export const TOOL_MANIFEST_VERSION = 1 as const;
export const TOOL_MANIFEST_SCHEMA_VERSION = 1 as const;
export const TOOL_MANIFEST_ENTRY_SCHEMA_VERSION = 1 as const;
export const DEFAULT_TOOL_MANIFEST_PATH = 'docs/generated/tool-manifest.v1.json';

export type ToolManifestSurface = 'native' | 'gateway-mcp' | 'gateway-inprocess';
export type ToolManifestExecutor = 'native-rust' | 'gateway-mcp' | 'gateway-inprocess';
export type ToolEffectClass = 'read' | 'mutation' | 'network' | 'process';

export interface ToolManifestEffect {
  readonly class: ToolEffectClass;
  readonly sideEffecting: boolean;
  readonly capabilities: ToolCapability[];
}

export interface ToolManifestEntry {
  readonly name: string;
  readonly schemaVersion: typeof TOOL_MANIFEST_ENTRY_SCHEMA_VERSION;
  readonly description: string;
  readonly tier: ToolTier;
  readonly capabilities: ToolCapability[];
  readonly effect: ToolManifestEffect;
  readonly surfaces: ToolManifestSurface[];
  readonly executors: ToolManifestExecutor[];
  readonly policy: {
    readonly evaluator: 'resolveToolPolicy';
    readonly tier: ToolTier;
    readonly capabilities: ToolCapability[];
  };
  readonly gatewayHidden: boolean;
  readonly deprecated: boolean;
  readonly deprecation: ToolDeprecation | null;
  readonly featureFlag: string | null;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema: Record<string, unknown>;
}

export interface ToolManifest {
  readonly manifestVersion: typeof TOOL_MANIFEST_VERSION;
  readonly schemaVersion: typeof TOOL_MANIFEST_SCHEMA_VERSION;
  readonly tools: ToolManifestEntry[];
}

export interface BuildToolManifestOptions {
  registry?: Record<string, ToolMeta>;
  contracts?: readonly ToolContract[];
}

const VALID_CAPABILITIES: readonly ToolCapability[] = ['read', 'write', 'network', 'execute'];
const VALID_SURFACES: readonly ToolManifestSurface[] = [
  'native',
  'gateway-mcp',
  'gateway-inprocess',
];
const VALID_EXECUTORS: readonly ToolManifestExecutor[] = [
  'native-rust',
  'gateway-mcp',
  'gateway-inprocess',
];
const VALID_EFFECT_CLASSES: readonly ToolEffectClass[] = ['read', 'mutation', 'network', 'process'];
const VALID_TIERS = new Set([0, 1, 2, 3]);

const OPEN_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  description:
    'Tool-specific JSON object returned by the handler. Handlers own their fields; manifest v1 keeps this schema open.',
};

function sortedCapabilities(capabilities: readonly ToolCapability[]): ToolCapability[] {
  return [...new Set(capabilities)].sort((a, b) => a.localeCompare(b));
}

function deriveEffect(capabilities: readonly ToolCapability[]): ToolManifestEffect {
  const sorted = sortedCapabilities(capabilities);
  const effectClass: ToolEffectClass = sorted.includes('execute')
    ? 'process'
    : sorted.includes('write')
      ? 'mutation'
      : sorted.includes('network')
        ? 'network'
        : 'read';
  return {
    class: effectClass,
    sideEffecting: sorted.some((capability) => capability !== 'read'),
    capabilities: sorted,
  };
}

function surfacesFor(
  contract: ToolContract | undefined,
  name: string,
): {
  surfaces: ToolManifestSurface[];
  gatewayHidden: boolean;
} {
  if (!contract) {
    return { surfaces: ['gateway-mcp', 'gateway-inprocess'], gatewayHidden: false };
  }
  const exposesNative = contract.exposures.includes('native');
  const exposesGateway = contract.exposures.includes('gateway');
  const gatewayHidden = contract.gatewayHidden === true;
  if (gatewayHidden && exposesGateway) {
    throw new Error(
      `Invalid tool contract for ${name}: gatewayHidden cannot also expose the gateway surface`,
    );
  }
  if (!exposesNative && !exposesGateway) {
    throw new Error(`Unclassified surface for ${name}: no exposure declared`);
  }
  if (!exposesGateway && !gatewayHidden) {
    throw new Error(
      `Invalid tool contract for ${name}: no gateway exposure must set gatewayHidden`,
    );
  }
  const surfaces: ToolManifestSurface[] = [];
  if (exposesNative) surfaces.push('native');
  if (exposesGateway && !gatewayHidden) surfaces.push('gateway-mcp', 'gateway-inprocess');
  if (surfaces.length === 0) {
    throw new Error(`Unclassified surface for ${name}: no executable surface remains`);
  }
  return { surfaces, gatewayHidden };
}

function executorsFor(surfaces: readonly ToolManifestSurface[]): ToolManifestExecutor[] {
  const executors: ToolManifestExecutor[] = [];
  if (surfaces.includes('native')) executors.push('native-rust');
  if (surfaces.includes('gateway-mcp')) executors.push('gateway-mcp');
  if (surfaces.includes('gateway-inprocess')) executors.push('gateway-inprocess');
  return executors;
}

function toJsonSchema(schema: z.ZodTypeAny, label: string): Record<string, unknown> {
  let raw: Record<string, unknown>;
  try {
    raw = z.toJSONSchema(schema) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `Invalid ${label} schema: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const copy = { ...raw };
  delete copy.$schema;
  return copy;
}

function validateMeta(name: string, meta: ToolMeta): void {
  if (meta.name !== name) {
    throw new Error(`Tool manifest registry key/name mismatch: ${name} != ${meta.name}`);
  }
  if (!VALID_TIERS.has(meta.tier)) {
    throw new Error(`Invalid tier for ${name}: ${String(meta.tier)}`);
  }
  if (!Array.isArray(meta.capabilities) || meta.capabilities.length === 0) {
    throw new Error(`Unclassified tool capabilities for ${name}: capabilities must be non-empty`);
  }
  for (const capability of meta.capabilities) {
    if (!VALID_CAPABILITIES.includes(capability)) {
      throw new Error(`Unclassified tool capability: ${String(capability)} in ${name}`);
    }
  }
  if (!meta.inputSchema) {
    throw new Error(`Missing input schema for ${name}`);
  }
  if (meta.deprecation) {
    if (!meta.deprecation.since || !meta.deprecation.reason) {
      throw new Error(`Invalid deprecation metadata for ${name}`);
    }
  }
}

function validateContracts(
  registry: Record<string, ToolMeta>,
  contracts: readonly ToolContract[],
): Map<string, ToolContract> {
  const byName = new Map<string, ToolContract>();
  for (const contract of contracts) {
    if (byName.has(contract.name)) {
      throw new Error(`Duplicate tool contract entry: ${contract.name}`);
    }
    byName.set(contract.name, contract);
    const meta = registry[contract.name];
    if (!meta) {
      throw new Error(
        `Unclassified executable operation: native contract ${contract.name} has no registry metadata`,
      );
    }
    if (meta.tier !== contract.tier) {
      throw new Error(
        `Tier drift for ${contract.name}: contract says ${contract.tier}, registry says ${meta.tier}`,
      );
    }
    const contractCaps = sortedCapabilities(contract.capabilities);
    const registryCaps = sortedCapabilities(meta.capabilities);
    if (JSON.stringify(contractCaps) !== JSON.stringify(registryCaps)) {
      throw new Error(
        `Capability drift for ${contract.name}: contract says ${contractCaps.join(',')}, registry says ${registryCaps.join(',')}`,
      );
    }
  }
  return byName;
}

function validateDeprecationReferences(
  entries: ReadonlyArray<{ name: string; deprecation: ToolDeprecation | null }>,
  names: ReadonlySet<string>,
): void {
  for (const entry of entries) {
    const deprecation = entry.deprecation;
    if (!deprecation) continue;
    if (!deprecation.since || typeof deprecation.since !== 'string') {
      throw new Error(`Invalid deprecation metadata for ${entry.name}: since is required`);
    }
    if (!deprecation.reason || typeof deprecation.reason !== 'string') {
      throw new Error(`Invalid deprecation metadata for ${entry.name}: reason is required`);
    }
    if (deprecation.replacement !== undefined) {
      if (deprecation.replacement === entry.name) {
        throw new Error(`Invalid deprecation metadata for ${entry.name}: self replacement`);
      }
      if (!names.has(deprecation.replacement)) {
        throw new Error(
          `Invalid deprecation metadata for ${entry.name}: replacement ${deprecation.replacement} is not classified`,
        );
      }
    }
  }
}

export function buildToolManifest(options: BuildToolManifestOptions = {}): ToolManifest {
  const registry: Record<string, ToolMeta> = options.registry ?? TOOL_REGISTRY;
  const contracts = options.contracts ?? NATIVE_TOOL_CONTRACTS;
  validateContracts(registry, contracts);
  const contractByName = new Map(contracts.map((contract) => [contract.name, contract]));

  const tools: ToolManifestEntry[] = Object.keys(registry)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => {
      const meta = registry[name]!;
      validateMeta(name, meta);
      const contract = contractByName.get(name);
      const { surfaces, gatewayHidden } = surfacesFor(contract, name);
      const capabilities = sortedCapabilities(meta.capabilities);
      const inputSchema = buildRegistryInputJsonSchema(name);
      if (!inputSchema || typeof inputSchema !== 'object') {
        throw new Error(`Invalid input schema for ${name}`);
      }
      const outputSchema = meta.outputSchema
        ? toJsonSchema(meta.outputSchema, `${name} output`)
        : { ...OPEN_OUTPUT_SCHEMA };
      return {
        name,
        schemaVersion: TOOL_MANIFEST_ENTRY_SCHEMA_VERSION,
        description: meta.description,
        tier: meta.tier,
        capabilities,
        effect: deriveEffect(capabilities),
        surfaces,
        executors: executorsFor(surfaces),
        policy: {
          evaluator: 'resolveToolPolicy',
          tier: meta.tier,
          capabilities,
        },
        gatewayHidden,
        deprecated: Boolean(meta.deprecation),
        deprecation: meta.deprecation ?? null,
        featureFlag: meta.featureFlag ?? null,
        inputSchema: inputSchema as Record<string, unknown>,
        outputSchema,
      };
    });

  validateDeprecationReferences(tools, new Set(tools.map((tool) => tool.name)));
  return {
    manifestVersion: TOOL_MANIFEST_VERSION,
    schemaVersion: TOOL_MANIFEST_SCHEMA_VERSION,
    tools,
  };
}

export function serializeToolManifest(manifest: ToolManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseEntry(raw: unknown, index: number, seen: Set<string>): ToolManifestEntry {
  if (!isRecord(raw)) throw new Error(`Invalid tool manifest entry at index ${index}`);
  const name = raw.name;
  if (typeof name !== 'string' || !/^memphis_[a-z0-9_]+$/.test(name)) {
    throw new Error(`Invalid tool name at manifest index ${index}: ${String(name)}`);
  }
  if (seen.has(name)) throw new Error(`Duplicate tool manifest entry: ${name}`);
  seen.add(name);
  if (raw.schemaVersion !== TOOL_MANIFEST_ENTRY_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported tool manifest entry schema version for ${name}: ${String(raw.schemaVersion)}`,
    );
  }
  const tier = raw.tier;
  if (typeof tier !== 'number' || !VALID_TIERS.has(tier)) {
    throw new Error(`Invalid tier for ${name}: ${String(tier)}`);
  }
  const capabilities = raw.capabilities;
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    throw new Error(`Unclassified tool capabilities for ${name}`);
  }
  for (const capability of capabilities) {
    if (
      typeof capability !== 'string' ||
      !VALID_CAPABILITIES.includes(capability as ToolCapability)
    ) {
      throw new Error(`Unclassified tool capability: ${String(capability)} in ${name}`);
    }
  }
  const effect = raw.effect;
  if (!isRecord(effect) || !VALID_EFFECT_CLASSES.includes(effect.class as ToolEffectClass)) {
    throw new Error(`Invalid effect for ${name}: ${JSON.stringify(effect)}`);
  }
  const surfaces = raw.surfaces;
  if (!Array.isArray(surfaces) || surfaces.length === 0) {
    throw new Error(`Unclassified tool surfaces for ${name}`);
  }
  for (const surface of surfaces) {
    if (typeof surface !== 'string' || !VALID_SURFACES.includes(surface as ToolManifestSurface)) {
      throw new Error(`Unclassified tool surface: ${String(surface)} in ${name}`);
    }
  }
  const executors = raw.executors;
  if (!Array.isArray(executors) || executors.length === 0) {
    throw new Error(`Unclassified tool executors for ${name}`);
  }
  for (const executor of executors) {
    if (!VALID_EXECUTORS.includes(executor as ToolManifestExecutor)) {
      throw new Error(`Unclassified tool executor: ${String(executor)} in ${name}`);
    }
  }
  const expectedExecutors = executorsFor(surfaces as ToolManifestSurface[]);
  if (JSON.stringify([...executors].sort()) !== JSON.stringify([...expectedExecutors].sort())) {
    throw new Error(`Executor/surface mismatch for ${name}`);
  }
  const policy = raw.policy;
  if (!isRecord(policy) || policy.evaluator !== 'resolveToolPolicy') {
    throw new Error(`Unclassified policy mapping for ${name}`);
  }
  if (!isRecord(raw.inputSchema)) throw new Error(`Missing input schema for ${name}`);
  if (!isRecord(raw.outputSchema)) throw new Error(`Missing output schema for ${name}`);
  const deprecation = raw.deprecation;
  if (deprecation !== null && !isRecord(deprecation)) {
    throw new Error(`Invalid deprecation metadata for ${name}`);
  }
  return {
    name,
    schemaVersion: TOOL_MANIFEST_ENTRY_SCHEMA_VERSION,
    description: typeof raw.description === 'string' ? raw.description : '',
    tier: tier as ToolTier,
    capabilities: sortedCapabilities(capabilities as ToolCapability[]),
    effect: {
      class: effect.class as ToolEffectClass,
      sideEffecting: Boolean(effect.sideEffecting),
      capabilities: sortedCapabilities(
        Array.isArray(effect.capabilities) ? (effect.capabilities as ToolCapability[]) : [],
      ),
    },
    surfaces: [...(surfaces as ToolManifestSurface[])],
    executors: [...(executors as ToolManifestExecutor[])],
    policy: {
      evaluator: 'resolveToolPolicy',
      tier: policy.tier as ToolTier,
      capabilities: sortedCapabilities(
        Array.isArray(policy.capabilities) ? (policy.capabilities as ToolCapability[]) : [],
      ),
    },
    gatewayHidden: raw.gatewayHidden === true,
    deprecated: raw.deprecated === true,
    deprecation: deprecation === null ? null : (deprecation as unknown as ToolDeprecation),
    featureFlag: typeof raw.featureFlag === 'string' ? raw.featureFlag : null,
    inputSchema: raw.inputSchema,
    outputSchema: raw.outputSchema,
  };
}

/**
 * Parse and validate a serialized manifest. Unknown manifest/schema versions
 * and unknown capabilities are rejected explicitly; callers must not fall
 * back to a permissive default when parsing fails.
 */
export function parseToolManifest(rawJson: string | unknown): ToolManifest {
  const parsed = typeof rawJson === 'string' ? (JSON.parse(rawJson) as unknown) : rawJson;
  if (!isRecord(parsed)) throw new Error('Tool manifest must be a JSON object');
  if (parsed.manifestVersion !== TOOL_MANIFEST_VERSION) {
    throw new Error(`Unsupported tool manifest version: ${String(parsed.manifestVersion)}`);
  }
  if (parsed.schemaVersion !== TOOL_MANIFEST_SCHEMA_VERSION) {
    throw new Error(`Unsupported tool manifest schema version: ${String(parsed.schemaVersion)}`);
  }
  if (!Array.isArray(parsed.tools)) throw new Error('Tool manifest tools must be an array');
  const seen = new Set<string>();
  const tools = parsed.tools.map((entry, index) => parseEntry(entry, index, seen));
  validateDeprecationReferences(tools, seen);
  return {
    manifestVersion: TOOL_MANIFEST_VERSION,
    schemaVersion: TOOL_MANIFEST_SCHEMA_VERSION,
    tools,
  };
}

export function findManifestTool(
  manifest: ToolManifest,
  name: string,
): ToolManifestEntry | undefined {
  return manifest.tools.find((tool) => tool.name === name);
}

export function manifestNativeToolNames(manifest: ToolManifest): string[] {
  return manifest.tools
    .filter((tool) => tool.executors.includes('native-rust'))
    .map((tool) => tool.name)
    .sort((a, b) => a.localeCompare(b));
}
