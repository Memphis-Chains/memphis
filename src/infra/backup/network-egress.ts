// Both entry points share the same AsyncLocalStorage guard, including nested drills.
export {
  NetworkEgressDisabledError,
  withNetworkEgressDisabled,
  isNetworkEgressDisabledInContext,
} from '../../../scripts/recovery-network.mjs';
