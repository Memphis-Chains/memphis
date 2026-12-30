/**
 * S4.4: network egress is disabled inside the restore drill.
 *
 * A process-wide network block would break concurrent provider/HTTP work in
 * the daemon while a scheduled drill runs. The guard is scoped with
 * AsyncLocalStorage: only async work started inside
 * `withNetworkEgressDisabled()` is refused, everything else in the process
 * keeps its normal network access.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const GUARD_INSTALLED = Symbol.for('memphis.networkEgressGuard.installed');
const GUARD_WRAPPED = Symbol.for('memphis.networkEgressGuard.wrapped');
const contextKey = Symbol.for('memphis.networkEgressGuard.context');
const egressContext = (globalThis[contextKey] ??= new AsyncLocalStorage());
export class NetworkEgressDisabledError extends Error {
  code = 'NETWORK_EGRESS_DISABLED';
  constructor() {
    super('Network egress disabled during backup drill');
    this.name = 'NetworkEgressDisabledError';
  }
}
function assertEgressAllowed() {
  if (egressContext.getStore()?.disabled) {
    throw new NetworkEgressDisabledError();
  }
}
function markWrapped(fn) {
  fn[GUARD_WRAPPED] = true;
  return fn;
}
function isWrapped(fn) {
  return Boolean(fn && typeof fn === 'function' && fn[GUARD_WRAPPED]);
}
function wrapMethod(target, name) {
  const original = target[name];
  if (typeof original !== 'function' || isWrapped(original)) return;
  const wrapped = function (...args) {
    assertEgressAllowed();
    return original.apply(this, args);
  };
  target[name] = markWrapped(wrapped);
}
function installGuardOnce() {
  const globalState = globalThis;
  if (globalState[GUARD_INSTALLED]) return;

  const net = require('node:net');
  if (net.Socket?.prototype) wrapMethod(net.Socket.prototype, 'connect');
  for (const name of ['connect', 'createConnection']) wrapMethod(net, name);
  const tls = require('node:tls');
  wrapMethod(tls, 'connect');
  for (const moduleName of ['node:http', 'node:https']) {
    const mod = require(moduleName);
    for (const name of ['request', 'get']) wrapMethod(mod, name);
  }
  const dgram = require('node:dgram');
  for (const name of ['connect', 'send', 'sendto']) wrapMethod(dgram.Socket.prototype, name);
  const dns = require('node:dns');
  for (const name of Object.keys(dns)) {
    if (name === 'promises') continue;
    if (name === 'reverse' || name.startsWith('lookup') || name.startsWith('resolve'))
      wrapMethod(dns, name);
  }
  const dnsPromises = dns.promises;
  if (dnsPromises) {
    for (const name of Object.keys(dnsPromises)) {
      if (name === 'reverse' || name.startsWith('lookup') || name.startsWith('resolve'))
        wrapMethod(dnsPromises, name);
    }
  }
  for (const resolver of [dns.Resolver, dnsPromises?.Resolver]) {
    if (!resolver) continue;
    for (const name of Object.getOwnPropertyNames(resolver.prototype)) {
      if (name.startsWith('resolve') || name === 'reverse') wrapMethod(resolver.prototype, name);
    }
  }
  if (typeof globalThis.fetch === 'function' && !isWrapped(globalThis.fetch)) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = markWrapped(function guardedFetch(...args) {
      assertEgressAllowed();
      return originalFetch.apply(this, args);
    });
  }
  globalState[GUARD_INSTALLED] = true;
}
export async function withNetworkEgressDisabled(fn) {
  installGuardOnce();
  return egressContext.run({ disabled: true }, async () => fn());
}
export function isNetworkEgressDisabledInContext() {
  return egressContext.getStore()?.disabled === true;
}
