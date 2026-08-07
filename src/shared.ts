export type Hex = `0x${string}`;

/**
 * A network as everything downstream uses it: one *resolved* endpoint plus the full list the
 * user configured. See `src/networks.ts` for how a stored entry resolves into this - the
 * bundled catalog entry stays the default, and user edits are recorded separately.
 */
export interface NetworkConfig {
  id: string;
  name: string;
  chainId: Hex;
  /** The endpoint currently selected for this network. */
  rpcUrl: string;
  /** Every endpoint configured for it, in order; `rpcUrl` is one of these. */
  rpcUrls?: string[];
  symbol: string;
  explorer?: string;
  logo?: string; // bundled logo filename under logos/networks/ (CSP-safe, no remote images)
  /** Set when this network came from the bundled catalog, which is then its reset target. */
  catalogKey?: string;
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
  /**
   * Present for `kind: 'transaction'`: the id the `SendRecord` for this request will be
   * written under, minted BEFORE the approval is queued.
   *
   * That ordering is the whole point. The approval window used to be closed by the same call
   * that unblocked the send, so the signing, the broadcast and the receipt wait all happened
   * after it was gone and the user was told nothing. Handing the window the id up front lets
   * it stay open and follow the transaction it just authorised.
   */
  sendId?: string;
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
  /**
   * Whether the vault holds a Secret Recovery Phrase, mirrored out of the (encrypted)
   * vault by the offscreen keyring on every account change. Public metadata like the
   * account list: it gates the Add-account / Reveal-phrase UI, and must NOT be derived
   * from account types - a seeded wallet whose HD accounts were all removed still has
   * its seed, and losing those buttons over it would be a dead end.
   */
  hasSeed: 'hasSeed',
  pending: 'pendingApprovals',
  approvals: 'approvalScans',
  sends: 'sendTxs',
  /**
   * When this wallet began recording what it signs. Activity is the wallet's own log, not a
   * chain index, so anything signed before this instant is genuinely unrecoverable - and the
   * screen has to say that rather than render an empty list that reads as "nothing happened".
   */
  sendsSince: 'sendRecordingSince',
  nfts: 'nftScans',
  nftWatch: 'nftWatch',
  settings: 'settings',
  lastActivity: 'lastActivityAt',
} as const;

/**
 * Auto-lock after this many minutes of inactivity.
 *
 * THIRTEEN MINUTES IS DELIBERATE - do not "helpfully" lower it to MetaMask's 5.
 * Ethereum finality is ~12.8 minutes (two epochs, 64 slots). A shorter timeout locks the
 * wallet while the user is still watching a transaction they just sent reach finality, which
 * is precisely when they are most likely to be looking at it. 13 minutes clears that window
 * with a little slack.
 */
export const DEFAULT_AUTO_LOCK_MINUTES = 13;

export interface WalletSettings {
  /** Minutes of inactivity before locking; `null` means never auto-lock. */
  autoLockMinutes: number | null;
}

export const DEFAULT_SETTINGS: WalletSettings = { autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES };

/** Offered in the UI. `null` is the explicit "never" the power user can choose. */
export const AUTO_LOCK_CHOICES: { value: number | null; label: string }[] = [
  { value: 1, label: '1 minute' },
  { value: 5, label: '5 minutes' },
  { value: 13, label: '13 minutes (default - clears Ethereum finality)' },
  { value: 30, label: '30 minutes' },
  { value: 60, label: '1 hour' },
  { value: null, label: 'Never' },
];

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
  if (!response.ok) {
    // A non-OK response usually still carries a JSON-RPC error explaining *why* - public
    // endpoints refuse archive queries this way. Throwing on the status alone discards the
    // only useful part ("Archive requests require a personal token") and leaves the user
    // staring at a bare 403.
    const detail = await response.text().catch(() => '');
    let message = `RPC HTTP ${response.status}: ${response.statusText}`;
    try {
      const parsed = JSON.parse(detail) as { error?: { code?: number; message?: string } };
      if (parsed?.error?.message) throw new ProviderRpcError(parsed.error.code ?? -32000, `${message} - ${parsed.error.message}`);
    } catch (error) {
      if (error instanceof ProviderRpcError) throw error;
      if (detail.trim()) message = `${message} - ${detail.trim().slice(0, 200)}`;
    }
    throw new ProviderRpcError(-32000, message);
  }
  const body = await response.json() as { result?: T; error?: { code?: number; message?: string; data?: unknown } };
  if (body.error) throw new ProviderRpcError(body.error.code ?? -32000, body.error.message ?? 'RPC request failed', body.error.data);
  return body.result as T;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-6)}`;
}
