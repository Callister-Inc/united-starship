export type Hex = `0x${string}`;

export interface NetworkConfig {
  id: string;
  name: string;
  chainId: Hex;
  rpcUrl: string;
  symbol: string;
  explorer?: string;
  logo?: string; // bundled logo filename under logos/networks/ (CSP-safe, no remote images)
}

export interface TokenConfig {
  id: string;
  networkId: string;
  address: Hex;
  symbol: string;
  decimals: number;
  name?: string;
  logo?: string; // bundled logo filename under logos/tokens/
}

export interface SitePermission {
  origin: string;
  account: Hex; // the active account exposed to this origin (follows the wallet's active account)
  tabId?: number;
  grantedAt: number;
}

// Public account metadata. Addresses are public; the seed and private keys never leave
// the offscreen keyring, so this can live in plaintext storage alongside networks/tokens.
export interface AccountMeta {
  id: string;
  type: 'hd' | 'imported';
  index?: number; // HD address index (m/44'/60'/0'/0/index)
  address: Hex;
  name: string;
}

/**
 * What a dapp's `eth_sendTransaction` actually resolves to, stamped onto the approval when it
 * is queued so the review screen can show real numbers rather than a raw JSON blob. The fee
 * is best effort: a node that refuses to estimate must not stop the user seeing the request,
 * so the failure is reported as `feeError` instead of throwing.
 */
export interface TransactionPreview {
  from: Hex;
  to?: Hex;
  value: Hex;
  data: Hex;
  nativeSymbol: string;
  gas?: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  gasPrice?: Hex;
  feeWei?: Hex;
  nonce?: number;
  feeError?: string;
  /** Whether `to` has code on this chain right now (a plain account cannot run calldata). */
  toIsContract?: boolean;
  /** Token metadata for `to`, only when it is identified rather than guessed. */
  asset?: { symbol?: string; name?: string; decimals?: number };
}

export interface PendingApproval {
  id: string;
  kind: 'connect' | 'transaction' | 'message' | 'typedData' | 'network' | 'token';
  origin: string;
  title: string;
  payload: unknown;
  createdAt: number;
  /** Present for `kind: 'transaction'`. */
  preview?: TransactionPreview;
  // The network this request will be signed against, stamped when the approval is queued.
  // The wallet applies no network checks of its own, so the approval screen shows the chain
  // ID and RPC URL verbatim: that is what the user is being asked to verify.
  network?: { name: string; chainId: Hex; rpcUrl: string };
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
  accounts: 'accounts',
  activeAccountId: 'activeAccountId',
  pending: 'pendingApprovals',
  approvals: 'approvalScans',
  sends: 'sendTxs',
  nfts: 'nftScans',
  nftWatch: 'nftWatch',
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
