export class NetworkEgressDisabledError extends Error {
  readonly code: 'NETWORK_EGRESS_DISABLED';
}
export function withNetworkEgressDisabled<T>(fn: () => Promise<T> | T): Promise<T>;
export function isNetworkEgressDisabledInContext(): boolean;
