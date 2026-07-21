export type Hex = `0x${string}`;

export interface NetworkConfig {
  id: string;
  name: string;
  chainId: Hex;
  rpcUrl: string;
  symbol: string;
}

export interface TokenConfig {
  id: string;
  networkId: string;
  address: Hex;
  symbol: string;
  decimals: number;
  name?: string;
}

export interface SitePermission {
  origin: string;
  account: Hex;
  tabId?: number;
  grantedAt: number;
}

export interface PendingApproval {
  id: string;
  kind: 'connect' | 'transaction' | 'message' | 'typedData' | 'network' | 'token';
  origin: string;
  title: string;
  payload: unknown;
  createdAt: number;
}

export const DEFAULT_NETWORK: NetworkConfig = {
  id: 'local-anvil',
  name: 'Local Anvil',
  chainId: '0x7a69',
  rpcUrl: 'http://127.0.0.1:8545',
  symbol: 'ETH',
};

export const STORAGE_KEYS = {
  networks: 'networks',
  activeNetworkId: 'activeNetworkId',
  tokens: 'tokens',
  permissions: 'permissions',
  vault: 'keyringVault',
  pending: 'pendingApprovals',
} as const;

export function normalizeChainId(value: unknown): Hex {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new Error('chainId must be a number or hex string');
  }
  const parsed = typeof value === 'string' && !value.startsWith('0x') ? BigInt(value) : BigInt(value);
  if (parsed < 0n) throw new Error('chainId must be non-negative');
  return `0x${parsed.toString(16)}`;
}

export function assertRpcUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('RPC URL must use http or https');
  return url.href.replace(/\/$/, '');
}

export function isHexAddress(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
}

export function serializeError(error: unknown): { code: number; message: string; data?: unknown } {
  if (error instanceof ProviderRpcError) return { code: error.code, message: error.message, data: error.data };
  return { code: -32603, message: error instanceof Error ? error.message : String(error) };
}

export class ProviderRpcError extends Error {
  constructor(public code: number, message: string, public data?: unknown) {
    super(message);
    this.name = 'ProviderRpcError';
  }
}

export async function rpcRequest<T = unknown>(network: NetworkConfig, method: string, params: unknown[] = []): Promise<T> {
  const response = await fetch(network.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new ProviderRpcError(-32000, `RPC HTTP ${response.status}: ${response.statusText}`);
  const body = await response.json() as { result?: T; error?: { code?: number; message?: string; data?: unknown } };
  if (body.error) throw new ProviderRpcError(body.error.code ?? -32000, body.error.message ?? 'RPC request failed', body.error.data);
  return body.result as T;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-6)}`;
}
