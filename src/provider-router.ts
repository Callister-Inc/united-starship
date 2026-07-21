import { ProviderRpcError } from './shared';

export type ProviderRoute =
  | 'chainId'
  | 'netVersion'
  | 'accounts'
  | 'requestAccounts'
  | 'getPermissions'
  | 'revokePermissions'
  | 'addChain'
  | 'switchChain'
  | 'watchAsset'
  | 'sendTransaction'
  | 'personalSign'
  | 'signTypedDataV4'
  | 'rpc';

const routes: Readonly<Record<string, ProviderRoute>> = Object.freeze({
  eth_chainId: 'chainId',
  net_version: 'netVersion',
  eth_accounts: 'accounts',
  eth_requestAccounts: 'requestAccounts',
  wallet_requestPermissions: 'requestAccounts',
  wallet_getPermissions: 'getPermissions',
  wallet_revokePermissions: 'revokePermissions',
  wallet_addEthereumChain: 'addChain',
  wallet_switchEthereumChain: 'switchChain',
  wallet_watchAsset: 'watchAsset',
  eth_sendTransaction: 'sendTransaction',
  personal_sign: 'personalSign',
  eth_signTypedData_v4: 'signTypedDataV4',
});

export function classifyProviderMethod(method: string): ProviderRoute {
  return routes[method] ?? 'rpc';
}

export function normalizeProviderRequest(args: unknown): { method: string; params: unknown[] } {
  if (!args || typeof args !== 'object' || typeof (args as { method?: unknown }).method !== 'string') {
    throw new ProviderRpcError(-32600, 'Invalid request');
  }
  const request = args as { method: string; params?: unknown[] | Record<string, unknown> };
  if (request.params !== undefined && !Array.isArray(request.params) && (typeof request.params !== 'object' || request.params === null)) {
    throw new ProviderRpcError(-32602, 'Invalid params');
  }
  return {
    method: request.method,
    params: Array.isArray(request.params) ? request.params : request.params ? [request.params] : [],
  };
}
