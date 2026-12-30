import { runMemphisHealth } from '../../../mcp/tools/health.js';
import { runMemphisRepair } from '../../../mcp/tools/repair.js';
import { runMemphisSelfGovernanceStatus } from '../../../mcp/tools/self-governance-status.js';
import { runMemphisSloStatus } from '../../../mcp/tools/slo-status.js';
import { runMemphisTensorStatus } from '../../../mcp/tools/tensor-status.js';
import {
  inspectCredential,
  probeCredential,
  probeProvider,
} from '../../../providers/diagnostics.js';
import { buildRegistryInputJsonSchema } from '../../tool-json-schema.js';
import { buildTool, type RuntimeToolDefinition } from '../../tool-runtime.js';
import { requiredString } from '../input-normalization.js';

export function createRuntimeHealthTools(rawEnv?: NodeJS.ProcessEnv): RuntimeToolDefinition[] {
  return [
    buildTool({
      name: 'memphis_health',
      description: 'Check Memphis runtime health',
      inputSchema: buildRegistryInputJsonSchema('memphis_health'),
      isConcurrencySafe: true,
      isReadOnly: true,
      execute() {
        return runMemphisHealth();
      },
    }),
    buildTool({
      name: 'memphis_slo_status',
      description:
        'Runtime SLO snapshot — reads telemetry spans over a time window (default 7 days) and reports each SLO as pass/fail/unavailable',
      inputSchema: buildRegistryInputJsonSchema('memphis_slo_status', {
        propertyDescriptions: {
          windowDays: 'Number of days to scan back (1-90, default 7)',
        },
      }),
      isConcurrencySafe: true,
      isReadOnly: true,
      execute(args: { windowDays?: number }) {
        return runMemphisSloStatus({ windowDays: args.windowDays }, rawEnv);
      },
    }),
    buildTool({
      name: 'memphis_self_governance_status',
      description:
        'Read Memphis self-governance capability state, recovery blockers, required operator actions and instantaneous host resource observations; unavailable observations are not passes or forecasts.',
      inputSchema: buildRegistryInputJsonSchema('memphis_self_governance_status'),
      isConcurrencySafe: true,
      isReadOnly: true,
      async execute() {
        return runMemphisSelfGovernanceStatus(rawEnv);
      },
    }),
    buildTool({
      name: 'memphis_tensor_status',
      description:
        'Read Memphis tensor/vector runtime truth — memory embedding dim/provider/persistence, Kartograf tensor mode, and public raw-vector exposure policy.',
      inputSchema: buildRegistryInputJsonSchema('memphis_tensor_status'),
      isConcurrencySafe: true,
      isReadOnly: true,
      execute() {
        return runMemphisTensorStatus(rawEnv);
      },
    }),
    buildTool({
      name: 'memphis_repair',
      description:
        'Repair Memphis runtime state — chain integrity, SQLite migrations, derived indexes',
      inputSchema: buildRegistryInputJsonSchema('memphis_repair', {
        propertyDescriptions: {
          force: 'Force repair even when manual intervention is recommended',
        },
      }),
      isConcurrencySafe: false,
      isReadOnly: false,
      validateInput(args) {
        return {
          force: typeof args.force === 'boolean' ? args.force : false,
        };
      },
      async execute(input) {
        return runMemphisRepair({ force: input.force });
      },
    }),
    buildTool({
      name: 'memphis_credential_inspect',
      description:
        'Inspect provider credential configuration and vault metadata without decrypting or contacting the provider',
      inputSchema: buildRegistryInputJsonSchema('memphis_credential_inspect'),
      isConcurrencySafe: true,
      isReadOnly: true,
      validateInput(args) {
        return { provider: requiredString(args, 'provider') };
      },
      execute(input, context) {
        return inspectCredential(input.provider, context.rawEnv ?? rawEnv);
      },
    }),
    buildTool({
      name: 'memphis_credential_probe',
      description: 'Probe the configured provider credential locally without any network request',
      inputSchema: buildRegistryInputJsonSchema('memphis_credential_probe'),
      isConcurrencySafe: true,
      isReadOnly: true,
      validateInput(args) {
        return { provider: requiredString(args, 'provider') };
      },
      async execute(input, context) {
        return probeCredential(
          input.provider,
          { signal: context.abortSignal },
          context.rawEnv ?? rawEnv,
        );
      },
    }),
    buildTool({
      name: 'memphis_provider_probe',
      description:
        'Run a bounded remote generation probe against the configured provider destination',
      inputSchema: buildRegistryInputJsonSchema('memphis_provider_probe'),
      isConcurrencySafe: false,
      isReadOnly: false,
      interruptBehavior: 'cancel',
      validateInput(args) {
        return { provider: requiredString(args, 'provider') };
      },
      async execute(input, context) {
        return probeProvider(
          input.provider,
          { signal: context.abortSignal },
          context.rawEnv ?? rawEnv,
        );
      },
    }),
  ];
}
