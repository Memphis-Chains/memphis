import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { NATIVE_TOOL_CONTRACTS } from '../../src/gateway/tool-contract.js';
import { TOOL_REGISTRY } from '../../src/gateway/tool-registry.js';
import { GATED_OPERATIONS } from '../../src/infra/auth/operator-gate.js';
import { apiAuthPolicy } from '../../src/infra/http/auth-policy.js';

function gates(command: string, subcommand?: string): boolean {
  return GATED_OPERATIONS.some((rule) => {
    if (rule.command !== command) return false;
    if (subcommand === undefined) return true;
    if (rule.subcommand === undefined) return false;
    return Array.isArray(rule.subcommand)
      ? rule.subcommand.includes(subcommand)
      : rule.subcommand === subcommand;
  });
}

function authPolicy(method: string, path: string): boolean | undefined {
  return apiAuthPolicy.find((rule) => rule.method === method && rule.path === path)?.requiresAuth;
}

describe('vault read entrypoint inventory (S2.6)', () => {
  it('does not advertise a raw vault secret export as an MCP or runtime tool', () => {
    const vaultNamedTools = Object.keys(TOOL_REGISTRY).filter((name) => /vault|secret/i.test(name));
    expect(vaultNamedTools).toEqual(['memphis_vault_list']);

    const vaultList = TOOL_REGISTRY.memphis_vault_list!;
    expect(vaultList.tier).toBe(0);
    expect(vaultList.capabilities).toEqual(['read']);
    expect(vaultList.description).toMatch(/metadata/i);
    expect(vaultList.description).toMatch(/never export credentials|never returns plaintext/i);

    const contract = NATIVE_TOOL_CONTRACTS.find((item) => item.name === 'memphis_vault_list');
    expect(contract).toMatchObject({
      tier: 0,
      capabilities: ['read'],
      exposures: ['native'],
      gatewayHidden: true,
    });

    const mcpSource = readFileSync(resolve('src/mcp/server.ts'), 'utf8');
    expect(mcpSource).not.toContain("'memphis_vault_get'");
    expect(mcpSource).not.toContain("'memphis_secret_get'");
  });

  it('keeps explicit human export on gated CLI and authenticated HTTP surfaces', () => {
    expect(gates('vault', 'get')).toBe(true);
    expect(gates('vault', 'add')).toBe(true);
    expect(gates('vault', 'list')).toBe(true);
    expect(gates('secret', 'get')).toBe(true);
    expect(gates('secret', 'add')).toBe(true);
    expect(gates('secret', 'list')).toBe(true);

    expect(authPolicy('POST', '/v1/vault/decrypt')).toBe(true);
    expect(authPolicy('GET', '/v1/vault/entries')).toBe(true);
    expect(authPolicy('POST', '/v1/vault/encrypt')).toBe(true);
    expect(authPolicy('POST', '/v1/vault/init')).toBe(true);
  });

  it('routes provider and tool credential use through bounded-use instead of raw reads', () => {
    const providersSource = readFileSync(resolve('src/providers/index.ts'), 'utf8');
    expect(providersSource).toContain('withVaultSecret(');
    expect(providersSource).not.toContain('readVaultSecretByKey');

    const h3Source = readFileSync(resolve('src/mcp/tools/minimax-h3.ts'), 'utf8');
    expect(h3Source).toContain('withVaultSecret(');
    expect(h3Source).not.toContain('readVaultSecretByKey');

    const walletSource = readFileSync(resolve('src/mcp/tools/wallet-sign.ts'), 'utf8');
    expect(walletSource).toContain('withVaultSecret(');
    expect(walletSource).not.toContain('readVaultSecretByKey');

    const legacyMcpVaultGet = readFileSync(resolve('src/mcp/tools/vault-get.ts'), 'utf8');
    expect(legacyMcpVaultGet).toContain('isSessionAuthorized');
    expect(legacyMcpVaultGet).toContain('readVaultSecretByKey');
  });
});
