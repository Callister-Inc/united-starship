import { formatEther, getAddress, isHex, parseUnits, stringToHex, type Hex } from 'viem';
import {
  DEFAULT_NETWORK,
  DEFAULT_SETTINGS,
  ProviderRpcError,
  STORAGE_KEYS,
  assertRpcUrl,
  normalizeChainId,
  rpcRequest,
  serializeError,
  type NetworkConfig,
  type PendingApproval,
  type SitePermission,
  type TokenConfig,
  type TransactionPreview,
  type WalletSettings,
} from './shared';
import { probeToken, readTokenBalance } from './token';
import { classifyProviderMethod } from './provider-router';
import { decodeCalldata } from './decode';
import { NETWORK_CATALOG, catalogTokensForChain } from './catalog';
import {
  addRpcUrl,
  applyNetworkEdit,
  backfillCatalogKeys,
  isCustomised,
  migrateStoredNetwork,
  removeRpcUrl,
  resetNetwork,
  resolveNetwork,
  selectRpcUrl,
  storedFromCatalog,
  type StoredNetwork,
} from './networks';
import {
  DEFAULT_CHUNK_SIZE,
  mapLimit,
  refreshRow,
  resolveScanRange,
  revokeCall,
  scanApprovals,
  setAllowanceCall,
  type ApprovalCall,
  type ApprovalRow,
  type ApprovalScanRecord,
  type ApprovalTxState,
  type RpcFn,
  type TokenHint,
} from './approvals';
import {
  NATIVE_DECIMALS,
  SEND_FOLLOW_MS,
  SEND_STALE_MS,
  buildSendCall,
  feeCeiling,
  formatAmount,
  dappSendRecord,
  maxSendableNative,
  normalizeAddress,
  normalizeRecipient,
  parseAmount,
  parseTokenCount,
  parseTokenId,
  type SendAssetKind,
  type SendCall,
  type SendDraft,
  type SendQuote,
  type SendRecord,
} from './send';
import {
  DEFAULT_NFT_CHUNK_SIZE,
  METADATA_BUDGET,
  confirmOwnership,
  nftItemId,
  readErc1155Balance,
  readTokenArt,
  resolveManualNft,
  scanNfts,
  sortNftItems,
  type NftItem,
  type NftScanRecord,
  type NftStandard,
} from './nfts';
import type { AccountMeta } from './shared';
import type { AccountDescriptor, EncryptedVault } from './keyring';

interface KeyringResult { vault: EncryptedVault; accounts: AccountDescriptor[]; hasSeed: boolean; activeAddress?: Hex; migrated?: boolean }

type ApprovalResolution = { resolve: (approved: boolean) => void; windowId?: number };
const approvalResolvers = new Map<string, ApprovalResolution>();

async function ensureState(): Promise<void> {
  const state = await chrome.storage.local.get([STORAGE_KEYS.networks, STORAGE_KEYS.activeNetworkId, STORAGE_KEYS.tokens, STORAGE_KEYS.permissions]);
  const patch: Record<string, unknown> = {};
  if (!Array.isArray(state.networks) || state.networks.length === 0) {
    patch.networks = [{ ...DEFAULT_NETWORK, rpcUrls: [DEFAULT_NETWORK.rpcUrl], activeRpcUrl: DEFAULT_NETWORK.rpcUrl }];
  } else {
    // One-time upgrades: the pre-list `rpcUrl` shape, and catalog provenance for entries
    // added by clicking a suggestion before overrides existed (so reset-to-default works).
    const migrated = (state.networks as StoredNetwork[]).map(migrateStoredNetwork);
    const filled = backfillCatalogKeys(migrated);
    const before = JSON.stringify(state.networks);
    if (filled.changed || JSON.stringify(filled.networks) !== before) patch.networks = filled.networks;
  }
  if (typeof state.activeNetworkId !== 'string') patch.activeNetworkId = DEFAULT_NETWORK.id;
  if (!Array.isArray(state.tokens)) patch.tokens = [];
  if (!Array.isArray(state.permissions)) patch.permissions = [];
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
}

/** The stored network entries, migrated and with catalog provenance filled in. */
async function readStoredNetworks(): Promise<StoredNetwork[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.networks) as { networks?: StoredNetwork[] };
  return (stored.networks ?? []).map(migrateStoredNetwork);
}

async function writeStoredNetworks(networks: StoredNetwork[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.networks]: networks });
}

async function getState() {
  await ensureState();
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.networks,
    STORAGE_KEYS.activeNetworkId,
    STORAGE_KEYS.tokens,
    STORAGE_KEYS.permissions,
  ]) as {
    networks: StoredNetwork[];
    activeNetworkId: string;
    tokens: TokenConfig[];
    permissions: SitePermission[];
  };
  // Stored entries carry the user's overrides; the catalog supplies whatever they left
  // alone, and the selected endpoint becomes `rpcUrl`. Everything downstream sees a plain
  // NetworkConfig and never has to think about provenance.
  const networks = (state.networks ?? []).map((entry) => resolveNetwork(migrateStoredNetwork(entry)));
  const activeNetwork = networks.find((network) => network.id === state.activeNetworkId) ?? networks[0] ?? DEFAULT_NETWORK;
  return { ...state, networks, activeNetwork };
}

async function ensureOffscreen(): Promise<void> {
  const contexts = 'getContexts' in chrome.runtime
    ? await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType], documentUrls: [chrome.runtime.getURL('offscreen.html')] })
    : [];
  if (contexts.length > 0) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Keep decrypted keys in ephemeral extension memory, outside the service worker.',
    });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('single offscreen')) throw error;
  }
}

async function keyring<T = unknown>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  await ensureOffscreen();
  const response = await chrome.runtime.sendMessage({ target: 'OFFSCREEN', type, ...payload }) as { result?: T; error?: string };
  if (response?.error) throw new ProviderRpcError(4100, response.error);
  if (!response || response.result === undefined) throw new ProviderRpcError(4900, 'Keyring unavailable');
  return response.result;
}

interface KeyringStatus {
  exists: boolean;
  unlocked: boolean;
  accounts: AccountMeta[];
  active: AccountMeta | null;
  activeAccountId: string | null;
  address: Hex | null;
  hasSeed: boolean; // whether a Secret Recovery Phrase exists (drives the reveal-seed option)
}

// --- auto-lock -------------------------------------------------------------
/**
 * Lock the wallet after a period of inactivity, wiping the decrypted keys.
 *
 * WHAT COUNTS AS ACTIVITY: interacting with the extension's own UI, and nothing else. A
 * dapp request deliberately does NOT reset the timer. The rule has to be one a user can
 * predict, and "a page you left open can hold your wallet unlocked indefinitely" is neither
 * safe nor explainable - a background poller on some tab would keep the keys resident
 * forever without anyone touching the wallet. So the timer measures time since *you* last
 * used the wallet, and a dapp request arriving after expiry gets the normal locked error.
 *
 * The lock is real, not cosmetic: KEYRING_LOCK drops the offscreen document's session, which
 * is the only place the decrypted seed and private keys exist.
 */
const AUTO_LOCK_ALARM = 'uss-auto-lock';

async function readSettings(): Promise<WalletSettings> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.settings) as { settings?: Partial<WalletSettings> };
  const settings = stored.settings ?? {};
  return {
    autoLockMinutes: settings.autoLockMinutes === null ? null
      : typeof settings.autoLockMinutes === 'number' && settings.autoLockMinutes > 0
        ? settings.autoLockMinutes
        : DEFAULT_SETTINGS.autoLockMinutes,
  };
}

async function writeSettings(input: Record<string, unknown>): Promise<WalletSettings> {
  const raw = input.autoLockMinutes;
  const autoLockMinutes = raw === null || raw === 'never' ? null : Math.max(1, Math.trunc(Number(raw)));
  if (autoLockMinutes !== null && !Number.isFinite(autoLockMinutes)) throw new Error('Pick a valid auto-lock timeout');
  const settings: WalletSettings = { autoLockMinutes };
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
  await touchActivity(); // changing the setting is itself activity; do not lock on the way out
  return settings;
}

/** Record that the user just interacted with the wallet's own UI. */
async function touchActivity(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.lastActivity]: Date.now() });
}

export interface LockState {
  autoLockMinutes: number | null;
  lastActivityAt: number | null;
  /** Milliseconds until the wallet locks itself, or null when it will not. */
  msRemaining: number | null;
}

async function lockState(): Promise<LockState> {
  const settings = await readSettings();
  const stored = await chrome.storage.local.get(STORAGE_KEYS.lastActivity) as { lastActivityAt?: number };
  const lastActivityAt = typeof stored.lastActivityAt === 'number' ? stored.lastActivityAt : null;
  const msRemaining = settings.autoLockMinutes === null || lastActivityAt === null
    ? null
    : Math.max(0, lastActivityAt + settings.autoLockMinutes * 60_000 - Date.now());
  return { autoLockMinutes: settings.autoLockMinutes, lastActivityAt, msRemaining };
}

/**
 * Lock if the idle window has elapsed. Called from an alarm (so it happens even with nobody
 * looking) AND lazily before every request (so an evicted service worker cannot leave the
 * wallet unlocked past its deadline just because the alarm did not run).
 */
async function enforceAutoLock(): Promise<boolean> {
  const state = await lockState();
  if (state.autoLockMinutes === null || state.lastActivityAt === null) return false;
  if (Date.now() - state.lastActivityAt < state.autoLockMinutes * 60_000) return false;
  const { unlocked } = await keyring<{ unlocked: boolean }>('KEYRING_STATUS').catch(() => ({ unlocked: false }));
  if (!unlocked) return false;
  await keyring('KEYRING_LOCK').catch(() => undefined);
  await broadcast('accountsChanged', []);
  return true;
}

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_LOCK_ALARM) void enforceAutoLock();
});

function scheduleAutoLockAlarm(): void {
  void chrome.alarms?.create(AUTO_LOCK_ALARM, { periodInMinutes: 1 });
}

async function keyringStatus(): Promise<KeyringStatus> {
  // The service worker owns the encrypted vault and the public account metadata; the
  // offscreen document only reports whether decrypted keys are currently in its memory.
  // Offscreen has no chrome.storage access.
  const stored = await chrome.storage.local.get([STORAGE_KEYS.vault, STORAGE_KEYS.accounts, STORAGE_KEYS.activeAccountId, STORAGE_KEYS.hasSeed]) as {
    keyringVault?: EncryptedVault;
    accounts?: AccountMeta[];
    activeAccountId?: string;
    hasSeed?: boolean;
  };
  const accounts = stored.accounts ?? [];
  const { unlocked } = await keyring<{ unlocked: boolean }>('KEYRING_STATUS');
  const active = accounts.find((account) => account.id === stored.activeAccountId) ?? accounts[0] ?? null;
  return {
    exists: Boolean(stored.keyringVault),
    unlocked,
    accounts,
    active,
    activeAccountId: active?.id ?? null,
    address: active?.address ?? null,
    // The stored flag is mirrored out of the vault by the offscreen keyring. An install
    // that predates the flag has not written it yet (it appears on the next unlock); until
    // then fall back to the old account-type heuristic rather than hiding the seed UI.
    hasSeed: typeof stored.hasSeed === 'boolean' ? stored.hasSeed : accounts.some((account) => account.type === 'hd'),
  };
}

// Reconcile offscreen's account descriptors into persisted metadata, preserving user
// names/ids by address and assigning defaults to new accounts. Persists the vault too.
async function applyKeyringResult(result: KeyringResult): Promise<AccountMeta[]> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.accounts, STORAGE_KEYS.activeAccountId]) as {
    accounts?: AccountMeta[];
    activeAccountId?: string;
  };
  const previous = new Map((stored.accounts ?? []).map((account) => [account.address.toLowerCase(), account]));
  let importedSeen = 0;
  const accounts: AccountMeta[] = result.accounts.map((descriptor) => {
    if (descriptor.type === 'imported') importedSeen += 1;
    const existing = previous.get(descriptor.address.toLowerCase());
    if (existing) return { ...existing, type: descriptor.type, index: descriptor.index, address: descriptor.address };
    return {
      id: crypto.randomUUID(),
      type: descriptor.type,
      index: descriptor.index,
      address: descriptor.address,
      name: descriptor.type === 'hd' ? `Account ${(descriptor.index ?? 0) + 1}` : `Imported ${importedSeen}`,
    };
  });
  let activeAccountId = stored.activeAccountId;
  if (result.activeAddress) {
    activeAccountId = accounts.find((account) => account.address.toLowerCase() === result.activeAddress!.toLowerCase())?.id ?? activeAccountId;
  }
  if (!accounts.some((account) => account.id === activeAccountId)) activeAccountId = accounts[0]?.id;
  await chrome.storage.local.set({
    [STORAGE_KEYS.vault]: result.vault,
    [STORAGE_KEYS.accounts]: accounts,
    [STORAGE_KEYS.activeAccountId]: activeAccountId,
    [STORAGE_KEYS.hasSeed]: result.hasSeed,
  });
  return accounts;
}

async function broadcast(event: 'chainChanged' | 'accountsChanged' | 'connect' | 'disconnect', data: unknown): Promise<void> {
  const { permissions } = await getState();
  await Promise.all(permissions.flatMap((permission) => permission.tabId === undefined ? [] : [
    chrome.tabs.sendMessage(permission.tabId, { target: 'CONTENT', type: 'PROVIDER_EVENT', event, data }).catch(() => undefined),
  ]));
}

async function savePermission(origin: string, account: Hex, tabId?: number): Promise<void> {
  const { permissions } = await getState();
  const next = permissions.filter((permission) => permission.origin !== origin);
  next.push({ origin, account, tabId, grantedAt: Date.now() });
  await chrome.storage.local.set({ [STORAGE_KEYS.permissions]: next });
}

/**
 * Everything the transaction review screen needs, resolved once when the request is queued:
 * the literal to/value/data, a fee estimate, whether `to` is even a contract, and token
 * metadata for `to` when it can be identified without guessing.
 *
 * Metadata comes from the bundled catalog and the user's own watched tokens first. A probe
 * is only attempted when the calldata decodes to a *known* token signature, so an arbitrary
 * contract call never triggers speculative eth_calls. Every read is against the same RPC the
 * transaction is going to; nothing else is contacted.
 */
async function buildTransactionPreview(network: NetworkConfig, from: Hex, input: unknown): Promise<TransactionPreview | undefined> {
  const tx = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  // A malformed request must still reach the approval screen, where the user can see the raw
  // payload and reject it. Failing to build a preview is never a reason to refuse to ask.
  let to: Hex | undefined;
  let value: Hex;
  let data: Hex;
  try {
    to = tx.to === undefined || tx.to === null || tx.to === '' ? undefined : getAddress(String(tx.to)) as Hex;
    data = ((tx.data ?? tx.input ?? '0x') as Hex);
    value = tx.value === undefined || tx.value === null ? '0x0' : `0x${BigInt(tx.value as string).toString(16)}`;
  } catch {
    return undefined;
  }
  const preview: TransactionPreview = { from, value, data, nativeSymbol: network.symbol, ...(to ? { to } : {}) };

  const prepared = await prepareTransaction(network, input, from).catch((error: unknown) => {
    preview.feeError = error instanceof Error ? error.message : String(error);
    return null;
  });
  if (prepared) {
    const fees = feeFieldsOf(prepared);
    preview.gas = `0x${fees.gas.toString(16)}`;
    if (fees.maxFeePerGas !== undefined) preview.maxFeePerGas = `0x${fees.maxFeePerGas.toString(16)}`;
    if (fees.maxPriorityFeePerGas !== undefined) preview.maxPriorityFeePerGas = `0x${fees.maxPriorityFeePerGas.toString(16)}`;
    if (fees.gasPrice !== undefined) preview.gasPrice = `0x${fees.gasPrice.toString(16)}`;
    preview.feeWei = `0x${feeCeiling(fees.gas, fees.maxFeePerGas, fees.gasPrice).toString(16)}`;
    if (typeof prepared.nonce === 'number') preview.nonce = prepared.nonce;
  }
  if (!to) return preview;

  const code = await rpcRequest<Hex>(network, 'eth_getCode', [to, 'latest']).catch(() => undefined);
  if (code !== undefined) preview.toIsContract = code !== '0x';

  const state = await getState();
  const watched = state.tokens.find((token) => token.networkId === network.id && token.address.toLowerCase() === to.toLowerCase());
  const catalog = catalogTokensForChain(network.chainId).find((token) => token.address.toLowerCase() === to.toLowerCase());
  if (watched) preview.asset = { symbol: watched.symbol, decimals: watched.decimals, ...(watched.name ? { name: watched.name } : {}) };
  else if (catalog) preview.asset = { symbol: catalog.symbol, decimals: catalog.decimals, name: catalog.name };
  else if (decodeCalldata(data)) {
    const probed = await probeToken(network, to).catch(() => null);
    if (probed && (probed.symbol !== undefined || probed.decimals !== undefined)) {
      preview.asset = {
        ...(probed.symbol === undefined ? {} : { symbol: probed.symbol }),
        ...(probed.name === undefined ? {} : { name: probed.name }),
        ...(probed.decimals === undefined ? {} : { decimals: probed.decimals }),
      };
    }
  }
  return preview;
}

async function requestApproval(input: Omit<PendingApproval, 'id' | 'createdAt' | 'network'>): Promise<void> {
  const id = crypto.randomUUID();
  const { activeNetwork } = await getState();
  const pending: PendingApproval = {
    ...input,
    id,
    createdAt: Date.now(),
    // Stamp the chain the request will actually hit, so the approval screen can show it.
    network: { name: activeNetwork.name, chainId: activeNetwork.chainId, rpcUrl: activeNetwork.rpcUrl },
  };
  const current = await chrome.storage.local.get(STORAGE_KEYS.pending) as { pendingApprovals?: PendingApproval[] };
  const pendingApprovals = [...(current.pendingApprovals ?? []).filter((item) => Date.now() - item.createdAt < 10 * 60_000), pending];
  await chrome.storage.local.set({ [STORAGE_KEYS.pending]: pendingApprovals });

  const approved = await new Promise<boolean>((resolve) => {
    approvalResolvers.set(id, { resolve });
    void chrome.windows.create({
      url: chrome.runtime.getURL(`approval.html?id=${encodeURIComponent(id)}`),
      type: 'popup',
      width: 440,
      height: 680,
      focused: true,
    }).then((createdWindow) => {
      const resolver = approvalResolvers.get(id);
      if (resolver) resolver.windowId = createdWindow?.id;
    }).catch(() => {
      approvalResolvers.delete(id);
      resolve(false);
    });
  });
  if (!approved) throw new ProviderRpcError(4001, 'User rejected the request');
}

async function resolveApproval(id: string, approved: boolean): Promise<void> {
  const current = await chrome.storage.local.get(STORAGE_KEYS.pending) as { pendingApprovals?: PendingApproval[] };
  const pending = (current.pendingApprovals ?? []).find((item) => item.id === id);
  await chrome.storage.local.set({ [STORAGE_KEYS.pending]: (current.pendingApprovals ?? []).filter((item) => item.id !== id) });
  const resolver = approvalResolvers.get(id);
  if (!resolver) throw new Error('Approval request expired; ask the dapp to try again');
  approvalResolvers.delete(id);
  resolver.resolve(approved);
  // An APPROVED transaction keeps its window: resolving above is what releases the send, so
  // closing here would tear the window down at the exact moment there is finally something to
  // report - which is how a confirmed deployment came to look identical to a click that did
  // nothing. The window switches to following the transaction and the user closes it. Every
  // other outcome (a rejection, or any request that resolves the instant it is answered) has
  // nothing further to show and closes as before.
  const follows = approved && pending?.kind === 'transaction';
  if (!follows && resolver.windowId !== undefined) await chrome.windows.remove(resolver.windowId).catch(() => undefined);
}

function requirePermission(origin: string, permissions: SitePermission[], address: Hex | null): SitePermission {
  // Authorization is origin-based: a connected site sees whichever account is active,
  // and follows it when the user switches (the MetaMask default). The per-transaction
  // from-address is still checked against the active account in prepareTransaction.
  const permission = permissions.find((entry) => entry.origin === origin);
  if (!address || !permission) {
    throw new ProviderRpcError(4100, 'This site is not connected to United Starship');
  }
  return permission;
}

function parseQuantity(value: unknown): bigint | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') throw new Error('Invalid transaction quantity');
  return BigInt(value);
}

async function prepareTransaction(network: NetworkConfig, input: unknown, address: Hex): Promise<Record<string, unknown>> {
  if (!input || typeof input !== 'object') throw new ProviderRpcError(-32602, 'Transaction object is required');
  const tx = { ...(input as Record<string, unknown>) };
  if (tx.from && String(tx.from).toLowerCase() !== address.toLowerCase()) throw new ProviderRpcError(4100, 'Transaction from does not match the unlocked account');
  const rpcTx = { ...tx, from: address };
  const nonce = parseQuantity(tx.nonce) ?? BigInt(await rpcRequest<Hex>(network, 'eth_getTransactionCount', [address, 'pending']));
  const gas = parseQuantity(tx.gas ?? tx.gasLimit) ?? BigInt(await rpcRequest<Hex>(network, 'eth_estimateGas', [rpcTx]));
  const chainId = Number(parseQuantity(tx.chainId) ?? BigInt(network.chainId));
  const base = {
    to: tx.to ? getAddress(String(tx.to)) : undefined,
    data: (tx.data ?? tx.input ?? '0x') as Hex,
    value: parseQuantity(tx.value) ?? 0n,
    nonce: Number(nonce),
    gas,
    chainId,
    accessList: tx.accessList,
  };
  if (tx.gasPrice !== undefined || tx.type === '0x0' || tx.type === '0x1') {
    return { ...base, gasPrice: parseQuantity(tx.gasPrice) ?? BigInt(await rpcRequest<Hex>(network, 'eth_gasPrice')), type: tx.type === '0x1' ? 'eip2930' : 'legacy' };
  }
  try {
    const block = await rpcRequest<{ baseFeePerGas?: Hex }>(network, 'eth_getBlockByNumber', ['latest', false]);
    if (!block.baseFeePerGas) throw new Error('Legacy network');
    const maxPriorityFeePerGas = parseQuantity(tx.maxPriorityFeePerGas) ?? BigInt(await rpcRequest<Hex>(network, 'eth_maxPriorityFeePerGas'));
    const maxFeePerGas = parseQuantity(tx.maxFeePerGas) ?? (BigInt(block.baseFeePerGas) * 2n + maxPriorityFeePerGas);
    return { ...base, maxPriorityFeePerGas, maxFeePerGas, type: 'eip1559' };
  } catch {
    return { ...base, gasPrice: parseQuantity(tx.gasPrice) ?? BigInt(await rpcRequest<Hex>(network, 'eth_gasPrice')), type: 'legacy' };
  }
}

function serializeTransaction(transaction: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(transaction)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, typeof value === 'bigint' ? `0x${value.toString(16)}` : value]));
}

async function addNetwork(input: unknown): Promise<NetworkConfig> {
  if (!input || typeof input !== 'object') throw new ProviderRpcError(-32602, 'Network configuration is required');
  const value = input as Record<string, unknown>;
  const rpcUrls = Array.isArray(value.rpcUrls) ? value.rpcUrls : [value.rpcUrl];
  const rpcUrl = assertRpcUrl(String(rpcUrls[0] ?? ''));
  const chainId = normalizeChainId(value.chainId);
  const explorer = value.explorer !== undefined ? String(value.explorer)
    : Array.isArray(value.blockExplorerUrls) && value.blockExplorerUrls[0] ? String(value.blockExplorerUrls[0]) : undefined;
  const { networks } = await getState();
  // A catalog network re-added by one click should switch to the existing entry rather
  // than pile up duplicates; a custom fork on the same chainId with a *different* RPC is
  // still a distinct network and is added (duplicate chain IDs remain allowed).
  const existing = networks.find((entry) => entry.chainId === chainId && entry.rpcUrl === rpcUrl);
  if (existing) return existing;
  const id = crypto.randomUUID();
  // Adding a bundled network keeps its catalog provenance, so it stays editable *and*
  // resettable rather than becoming an anonymous copy of the shipped values.
  const catalog = typeof value.catalogKey === 'string' ? NETWORK_CATALOG.find((entry) => entry.key === value.catalogKey) : undefined;
  const stored: StoredNetwork = catalog
    ? storedFromCatalog(id, catalog)
    : {
      id,
      name: String(value.chainName ?? value.name ?? 'Custom network'),
      chainId,
      symbol: String((value.nativeCurrency as { symbol?: unknown } | undefined)?.symbol ?? value.symbol ?? 'ETH'),
      ...(explorer ? { explorer } : {}),
      ...(value.logo ? { logo: String(value.logo) } : {}),
      rpcUrls: [rpcUrl],
      activeRpcUrl: rpcUrl,
    };
  await writeStoredNetworks([...(await readStoredNetworks()), stored]);
  return resolveNetwork(stored);
}

/**
 * Mutate one stored network and persist it. Anything that changes the chain ID of the
 * *active* network has to tell connected dapps, and any change at all to the active network
 * changes what balances are read from - which the popup then re-reads.
 */
async function mutateNetwork(id: string, change: (stored: StoredNetwork) => StoredNetwork): Promise<NetworkConfig> {
  const networks = await readStoredNetworks();
  const index = networks.findIndex((entry) => entry.id === id);
  if (index < 0) throw new Error('Unknown network');
  const before = resolveNetwork(networks[index]!);
  const updated = change(networks[index]!);
  const after = resolveNetwork(updated);
  const next = [...networks];
  next[index] = updated;
  await writeStoredNetworks(next);
  const { activeNetworkId } = await chrome.storage.local.get(STORAGE_KEYS.activeNetworkId) as { activeNetworkId?: string };
  if (activeNetworkId === id && before.chainId !== after.chainId) await broadcast('chainChanged', after.chainId);
  return after;
}

async function switchNetwork(selector: string): Promise<NetworkConfig> {
  const { networks } = await getState();
  const normalized = selector.startsWith('0x') || /^\d+$/.test(selector) ? normalizeChainId(selector) : null;
  const network = [...networks].reverse().find((item) => item.id === selector || (normalized && item.chainId === normalized));
  if (!network) throw new ProviderRpcError(4902, `Unknown chain: ${selector}`);
  await chrome.storage.local.set({ [STORAGE_KEYS.activeNetworkId]: network.id });
  await broadcast('chainChanged', network.chainId);
  return network;
}

async function addToken(input: Record<string, unknown>): Promise<TokenConfig> {
  const state = await getState();
  const networkId = typeof input.networkId === 'string' ? input.networkId : state.activeNetwork.id;
  const network = state.networks.find((entry) => entry.id === networkId);
  if (!network) throw new Error('Unknown token network');
  const metadata = await probeToken(network, String(input.address));
  const existing = state.tokens.find((entry) => entry.networkId === networkId && entry.address.toLowerCase() === metadata.address.toLowerCase());
  if (existing) return existing;
  const token: TokenConfig = {
    id: crypto.randomUUID(),
    networkId,
    address: metadata.address,
    symbol: String(input.symbol ?? metadata.symbol ?? 'TOKEN'),
    decimals: Number(input.decimals ?? metadata.decimals ?? 18),
    name: String(input.name ?? metadata.name ?? ''),
    ...(input.logo ? { logo: String(input.logo) } : {}),
  };
  if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255) throw new Error('Invalid token decimals');
  await chrome.storage.local.set({ [STORAGE_KEYS.tokens]: [...state.tokens, token] });
  return token;
}

// --- token approvals inspector -------------------------------------------
// Discovery is a chunked eth_getLogs sweep of the *configured* RPC (no indexer, no hosted
// API), so it works on a local chain or a private fork. The sweep runs detached from the
// popup's request: it writes progress and rows into chrome.storage.local, and the popup
// polls APPROVALS_STATE. That way closing the popup never kills a scan, and a
// service-worker eviction mid-scan is visible as a stale heartbeat and resumable.

const APPROVALS_KEPT_RECORDS = 6;
const APPROVALS_STALE_MS = 25_000;
const APPROVALS_WRITE_INTERVAL_MS = 400;
const APPROVALS_RECEIPT_TIMEOUT_MS = 90_000;

let activeScan: { key: string; cancelled: boolean } | null = null;
let activeActions: string | null = null; // record key of an in-flight revoke/edit run

function networkRpc(network: NetworkConfig): RpcFn {
  return <T>(method: string, params: unknown[] = []): Promise<T> => rpcRequest<T>(network, method, params);
}

/**
 * Chain-scoped data is keyed by the wallet's own network id, NOT by chainId: a fork happily
 * reports chainId 0x1 while being a completely different chain from mainnet, so chainId is
 * not a safe cache key. The endpoint is not part of the key either - switching endpoints
 * within a network keeps the results visible but marks them stale (see `isStale`), which is
 * more useful than silently showing an empty record.
 */
function approvalsKey(networkId: string, owner: Hex): string {
  return `${networkId}|${owner.toLowerCase()}`;
}

/**
 * A sweep's results belong to the endpoint that produced them. Editing or switching the
 * selected RPC can swap the underlying chain with no visible change to networkId or chainId,
 * so anything discovered against a different endpoint is reported as needing a rescan rather
 * than presented as current.
 */
function isStale(record: { rpcUrl?: string } | null | undefined, activeRpcUrl: string): boolean {
  return Boolean(record?.rpcUrl) && record!.rpcUrl !== activeRpcUrl;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : undefined;
}

async function readApprovalRecords(): Promise<Record<string, ApprovalScanRecord>> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.approvals) as { approvalScans?: Record<string, ApprovalScanRecord> };
  return stored.approvalScans ?? {};
}

async function saveApprovalRecord(record: ApprovalScanRecord): Promise<ApprovalScanRecord> {
  const records = await readApprovalRecords();
  records[record.key] = record;
  // Bounded working set: the few most recently touched (chain, RPC, account) scans.
  const kept = Object.values(records).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, APPROVALS_KEPT_RECORDS);
  await chrome.storage.local.set({ [STORAGE_KEYS.approvals]: Object.fromEntries(kept.map((entry) => [entry.key, entry])) });
  return record;
}

/**
 * Read-modify-write, always against the stored record. Scan progress and revoke/edit
 * transactions touch the same record concurrently, so nothing may write a copy it captured
 * earlier: that would silently drop the other's fields (e.g. wipe in-flight `txs`).
 */
async function patchApprovalRecord(key: string, patch: (record: ApprovalScanRecord) => ApprovalScanRecord, fallback?: ApprovalScanRecord): Promise<ApprovalScanRecord | null> {
  const records = await readApprovalRecords();
  const record = records[key] ?? fallback;
  if (!record) return null;
  return saveApprovalRecord({ ...patch(record), updatedAt: Date.now() });
}

async function approvalsContext() {
  const state = await getState();
  const status = await keyringStatus();
  if (!status.address) throw new Error('Create or import an account first');
  return { state, status, address: status.address, key: approvalsKey(state.activeNetwork.id, status.address) };
}

/**
 * A fork's own history is short, so "scan since the fork point" is the sensible default.
 * Anvil and Hardhat both report it; anything else falls back to a block lookback.
 */
async function detectForkBlock(network: NetworkConfig): Promise<number | undefined> {
  const read = async (method: string, pick: (result: any) => unknown): Promise<number | undefined> => {
    try {
      const value = pick(await rpcRequest<any>(network, method));
      if (value === undefined || value === null) return undefined;
      const parsed = Number(BigInt(value as string | number));
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    } catch {
      return undefined;
    }
  };
  return (await read('anvil_nodeInfo', (result) => result?.forkConfig?.forkBlockNumber))
    ?? (await read('hardhat_metadata', (result) => result?.forkedNetwork?.forkBlockNumber));
}

// Known metadata (bundled catalog first, the user's own watched tokens last so their
// symbol/decimals win) so familiar assets cost no extra eth_calls during a scan.
function approvalHints(state: Awaited<ReturnType<typeof getState>>): TokenHint[] {
  const catalog = catalogTokensForChain(state.activeNetwork.chainId).map((token) => ({
    address: token.address, symbol: token.symbol, name: token.name, decimals: token.decimals, logo: token.logo,
  }));
  const watched = state.tokens.filter((token) => token.networkId === state.activeNetwork.id).map((token) => ({
    address: token.address, symbol: token.symbol, name: token.name, decimals: token.decimals, logo: token.logo,
  }));
  return [...catalog, ...watched];
}

async function startApprovalScan(params: Record<string, unknown>): Promise<ApprovalScanRecord> {
  const { state, address, key } = await approvalsContext();
  if (activeScan) activeScan.cancelled = true; // one scan at a time; the newest request wins
  const network = state.activeNetwork;
  const latest = Number(BigInt(await rpcRequest<Hex>(network, 'eth_blockNumber')));
  const forkBlock = await detectForkBlock(network);
  const range = resolveScanRange({ latest, forkBlock, fromBlock: optionalNumber(params.fromBlock), lookback: optionalNumber(params.lookback) });
  const chunkSize = optionalNumber(params.chunkSize) ?? DEFAULT_CHUNK_SIZE;
  const previous = (await readApprovalRecords())[key];
  const now = Date.now();
  const record: ApprovalScanRecord = {
    key,
    chainId: network.chainId,
    rpcUrl: network.rpcUrl,
    owner: address,
    status: 'scanning',
    phase: 'logs',
    fromBlock: range.from,
    toBlock: range.to,
    cursor: range.from,
    scannedBlocks: 0,
    totalBlocks: Math.max(0, range.to - range.from + 1),
    chunkSize,
    candidates: 0,
    confirmed: 0,
    rows: previous?.rows ?? [], // keep the last result on screen while the rescan runs
    startedAt: now,
    updatedAt: now,
    txs: [],
    ...(forkBlock === undefined ? {} : { forkBlock }),
  };
  await saveApprovalRecord(record);
  const scan = { key, cancelled: false };
  activeScan = scan;
  // Detached on purpose: the popup gets the initial record straight away and polls for
  // progress, so a long sweep never blocks (or dies with) the popup.
  void runApprovalScan(scan, record, state, address, chunkSize);
  return record;
}

async function runApprovalScan(
  scan: { key: string; cancelled: boolean },
  initial: ApprovalScanRecord,
  state: Awaited<ReturnType<typeof getState>>,
  address: Hex,
  chunkSize: number,
): Promise<void> {
  const key = initial.key;
  let lastWrite = 0;
  let finish: (record: ApprovalScanRecord) => ApprovalScanRecord;
  try {
    const result = await scanApprovals({
      rpc: networkRpc(state.activeNetwork),
      owner: address,
      fromBlock: initial.fromBlock,
      toBlock: initial.toBlock,
      chunkSize,
      hints: approvalHints(state),
      shouldCancel: () => scan.cancelled,
      onProgress: async (progress) => {
        if (Date.now() - lastWrite < APPROVALS_WRITE_INTERVAL_MS) return;
        lastWrite = Date.now();
        await patchApprovalRecord(key, (current) => ({
          ...current,
          phase: progress.phase,
          cursor: progress.cursor,
          scannedBlocks: progress.scannedBlocks,
          totalBlocks: progress.totalBlocks,
          chunkSize: progress.chunkSize,
          candidates: progress.candidates,
          confirmed: progress.confirmed,
        }), initial);
      },
    });
    const cancelled = scan.cancelled || result.cancelled;
    finish = (current) => ({
      ...current,
      status: cancelled ? 'cancelled' : 'done',
      rows: cancelled ? current.rows : result.rows,
      candidates: result.candidates,
      cursor: result.scannedTo + 1,
      // The last throttled progress write can lag the sweep; a finished scan must not read
      // as partially scanned.
      scannedBlocks: cancelled ? current.scannedBlocks : current.totalBlocks,
      finishedAt: Date.now(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finish = (current) => ({ ...current, status: 'error', error: message, finishedAt: Date.now() });
  } finally {
    if (activeScan === scan) activeScan = null;
  }
  await patchApprovalRecord(key, finish, initial);
}

async function cancelApprovalScan(): Promise<ApprovalScanRecord | null> {
  const { key } = await approvalsContext();
  if (activeScan?.key === key) activeScan.cancelled = true;
  return patchApprovalRecord(key, (record) => record.status === 'scanning'
    ? { ...record, status: 'cancelled', finishedAt: Date.now() }
    : record);
}

async function approvalsState() {
  const { state, address, key } = await approvalsContext();
  // Read the in-flight flags *before* the record: the popup stops polling when both are
  // false, so they must never be observed as idle while a later write is still coming.
  const scanning = activeScan?.key === key;
  const busy = activeActions === key;
  let record = (await readApprovalRecords())[key] ?? null;
  // A scan marked running with no live runner and a stale heartbeat means the service
  // worker was evicted mid-sweep. Say so, and let the user resume from the cursor.
  if (record && record.status === 'scanning' && !scanning && Date.now() - record.updatedAt > APPROVALS_STALE_MS) {
    record = await patchApprovalRecord(key, (current) => ({ ...current, status: 'interrupted' }));
  }
  return {
    key,
    owner: address,
    chainId: state.activeNetwork.chainId,
    rpcUrl: state.activeNetwork.rpcUrl,
    scanning,
    busy,
    record,
    // Discovered against a different endpoint: the rows are shown, but as needing a rescan.
    stale: isStale(record, state.activeNetwork.rpcUrl),
  };
}

async function sendApprovalCall(network: NetworkConfig, address: Hex, call: ApprovalCall): Promise<Hex> {
  const transaction = await prepareTransaction(network, { to: call.to, data: call.data }, address);
  const { raw } = await keyring<{ raw: Hex }>('SIGN_TRANSACTION', { address, transaction: serializeTransaction(transaction) });
  return rpcRequest<Hex>(network, 'eth_sendRawTransaction', [raw]);
}

async function waitForReceipt(network: NetworkConfig, hash: Hex): Promise<{ status?: Hex } | null> {
  const deadline = Date.now() + APPROVALS_RECEIPT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const receipt = await rpcRequest<{ status?: Hex } | null>(network, 'eth_getTransactionReceipt', [hash]).catch(() => null);
    if (receipt) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return null;
}

function allowanceAmount(row: ApprovalRow, amount: string): bigint {
  const text = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('Enter the new allowance as a plain number of tokens');
  return parseUnits(text, row.decimals ?? 0);
}

async function updateApprovalTx(key: string, tx: ApprovalTxState): Promise<void> {
  await patchApprovalRecord(key, (record) => ({ ...record, txs: [...record.txs.filter((entry) => entry.id !== tx.id), tx] }));
}

/**
 * Revoke (or set) approvals with the active account: a plain `approve(spender, 0)` /
 * `setApprovalForAll(operator, false)` / `Permit2.approve(..., 0, 0)` signed by the
 * keyring and sent through the configured RPC. Sequential, one transaction per row - no
 * batching contract - and each row is re-read from chain once its transaction mines.
 */
async function startApprovalActions(ids: string[], amount?: string): Promise<ApprovalScanRecord | null> {
  const { state, status, address, key } = await approvalsContext();
  if (!status.unlocked) throw new ProviderRpcError(4100, 'Unlock the wallet to change approvals');
  if (activeActions) throw new Error('An approval transaction is already in flight');
  const records = await readApprovalRecords();
  const record = records[key];
  if (!record) throw new Error('Scan for approvals first');
  const targets = ids.filter((id) => record.rows.some((row) => row.id === id));
  if (!targets.length) throw new Error('Nothing selected to revoke');
  const action: ApprovalTxState['action'] = amount === undefined ? 'revoke' : 'edit';
  const queued: ApprovalTxState[] = targets.map((id) => ({ id, action, status: 'queued', updatedAt: Date.now() }));
  const withQueue = await saveApprovalRecord({
    ...record,
    txs: [...record.txs.filter((entry) => !targets.includes(entry.id)), ...queued],
    updatedAt: Date.now(),
  });
  activeActions = key;
  void runApprovalActions(key, targets, state, address, amount).finally(() => { if (activeActions === key) activeActions = null; });
  return withQueue;
}

async function runApprovalActions(
  key: string,
  ids: string[],
  state: Awaited<ReturnType<typeof getState>>,
  address: Hex,
  amount?: string,
): Promise<void> {
  const action: ApprovalTxState['action'] = amount === undefined ? 'revoke' : 'edit';
  for (const id of ids) {
    const row = (await readApprovalRecords())[key]?.rows.find((entry) => entry.id === id);
    if (!row) continue;
    await updateApprovalTx(key, { id, action, status: 'signing', updatedAt: Date.now() });
    try {
      const call = amount === undefined ? revokeCall(row) : setAllowanceCall(row, allowanceAmount(row, amount));
      const hash = await sendApprovalCall(state.activeNetwork, address, call);
      await updateApprovalTx(key, { id, action, status: 'pending', hash, updatedAt: Date.now() });
      const receipt = await waitForReceipt(state.activeNetwork, hash);
      if (receipt?.status !== undefined && BigInt(receipt.status) === 0n) throw new Error('The transaction reverted on chain');
      const refreshed = await refreshRow(networkRpc(state.activeNetwork), address, row);
      await patchApprovalRecord(key, (current) => ({ ...current, rows: current.rows.map((entry) => entry.id === id ? refreshed : entry) }));
      await updateApprovalTx(key, {
        id,
        action,
        status: receipt ? 'confirmed' : 'pending',
        hash,
        updatedAt: Date.now(),
        ...(receipt ? {} : { error: 'Still pending - rescan once it mines' }),
      });
    } catch (error) {
      await updateApprovalTx(key, { id, action, status: 'failed', error: error instanceof Error ? error.message : String(error), updatedAt: Date.now() });
    }
  }
}

async function refreshApprovalRow(id: string): Promise<ApprovalScanRecord | null> {
  const { state, address, key } = await approvalsContext();
  const row = (await readApprovalRecords())[key]?.rows.find((entry) => entry.id === id);
  if (!row) return null;
  const refreshed = await refreshRow(networkRpc(state.activeNetwork), address, row);
  return patchApprovalRecord(key, (current) => ({ ...current, rows: current.rows.map((entry) => entry.id === id ? refreshed : entry) }));
}

// --- NFTs -----------------------------------------------------------------
// Same shape as the approvals inspector, and for the same reason: no hosted NFT indexer
// covers a local chain or a private fork, so holdings are discovered by sweeping incoming
// transfer logs on the configured RPC and then confirmed with a live ownerOf / balanceOf.
// The sweep runs detached from the popup and writes progress into chrome.storage.local.
//
// Manually added items are kept in their own list so a rescan (or a scan that starts after
// the mint block) never loses them; they are re-confirmed on chain like everything else.

const NFT_KEPT_RECORDS = 4;
const NFT_STALE_MS = 25_000;
const NFT_WRITE_INTERVAL_MS = 400;

interface NftWatchEntry { chainId: Hex; owner: Hex; collection: Hex; tokenId: string; standard: NftStandard }

let activeNftScan: { key: string; cancelled: boolean } | null = null;

async function readNftRecords(): Promise<Record<string, NftScanRecord>> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.nfts) as { nftScans?: Record<string, NftScanRecord> };
  return stored.nftScans ?? {};
}

async function saveNftRecord(record: NftScanRecord): Promise<NftScanRecord> {
  const records = await readNftRecords();
  records[record.key] = record;
  const kept = Object.values(records).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, NFT_KEPT_RECORDS);
  await chrome.storage.local.set({ [STORAGE_KEYS.nfts]: Object.fromEntries(kept.map((entry) => [entry.key, entry])) });
  return record;
}

async function patchNftRecord(key: string, patch: (record: NftScanRecord) => NftScanRecord, fallback?: NftScanRecord): Promise<NftScanRecord | null> {
  const records = await readNftRecords();
  const record = records[key] ?? fallback;
  if (!record) return null;
  return saveNftRecord({ ...patch(record), updatedAt: Date.now() });
}

async function readNftWatch(): Promise<NftWatchEntry[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.nftWatch) as { nftWatch?: NftWatchEntry[] };
  return Array.isArray(stored.nftWatch) ? stored.nftWatch : [];
}

async function nftsContext() {
  const state = await getState();
  const status = await keyringStatus();
  if (!status.address) throw new Error('Create or import an account first');
  const key = `${state.activeNetwork.id}|${status.address.toLowerCase()}`;
  const watch = (await readNftWatch()).filter((entry) =>
    entry.chainId === state.activeNetwork.chainId && entry.owner.toLowerCase() === status.address!.toLowerCase());
  return { state, status, address: status.address, key, watch };
}

async function startNftScan(params: Record<string, unknown>): Promise<NftScanRecord> {
  const { state, address, key, watch } = await nftsContext();
  if (activeNftScan) activeNftScan.cancelled = true;
  const network = state.activeNetwork;
  const latest = Number(BigInt(await rpcRequest<Hex>(network, 'eth_blockNumber')));
  const forkBlock = await detectForkBlock(network);
  const range = resolveScanRange({ latest, forkBlock, fromBlock: optionalNumber(params.fromBlock), lookback: optionalNumber(params.lookback) });
  const chunkSize = optionalNumber(params.chunkSize) ?? DEFAULT_NFT_CHUNK_SIZE;
  const previous = (await readNftRecords())[key];
  const now = Date.now();
  const record: NftScanRecord = {
    key,
    chainId: network.chainId,
    rpcUrl: network.rpcUrl,
    owner: address,
    status: 'scanning',
    phase: 'logs',
    fromBlock: range.from,
    toBlock: range.to,
    cursor: range.from,
    scannedBlocks: 0,
    totalBlocks: Math.max(0, range.to - range.from + 1),
    chunkSize,
    candidates: 0,
    confirmed: 0,
    items: previous?.items ?? [], // keep the last result on screen while the rescan runs
    startedAt: now,
    updatedAt: now,
    ...(forkBlock === undefined ? {} : { forkBlock }),
  };
  await saveNftRecord(record);
  const scan = { key, cancelled: false };
  activeNftScan = scan;
  void runNftScan(scan, record, state, address, chunkSize, watch);
  return record;
}

async function runNftScan(
  scan: { key: string; cancelled: boolean },
  initial: NftScanRecord,
  state: Awaited<ReturnType<typeof getState>>,
  address: Hex,
  chunkSize: number,
  watch: NftWatchEntry[],
): Promise<void> {
  const key = initial.key;
  let lastWrite = 0;
  let finish: (record: NftScanRecord) => NftScanRecord;
  try {
    const result = await scanNfts({
      rpc: networkRpc(state.activeNetwork),
      owner: address,
      fromBlock: initial.fromBlock,
      toBlock: initial.toBlock,
      chunkSize,
      manual: watch.map((entry) => ({ collection: entry.collection, tokenId: entry.tokenId, standard: entry.standard })),
      metadataBudget: METADATA_BUDGET,
      shouldCancel: () => scan.cancelled,
      onProgress: async (progress) => {
        if (Date.now() - lastWrite < NFT_WRITE_INTERVAL_MS) return;
        lastWrite = Date.now();
        await patchNftRecord(key, (current) => ({
          ...current,
          phase: progress.phase,
          cursor: progress.cursor,
          scannedBlocks: progress.scannedBlocks,
          totalBlocks: progress.totalBlocks,
          chunkSize: progress.chunkSize,
          candidates: progress.candidates,
          confirmed: progress.confirmed,
        }), initial);
      },
    });
    const cancelled = scan.cancelled || result.cancelled;
    finish = (current) => ({
      ...current,
      status: cancelled ? 'cancelled' : 'done',
      items: cancelled ? current.items : result.items,
      dropped: cancelled ? current.dropped : result.dropped,
      candidates: result.candidates,
      cursor: result.scannedTo + 1,
      scannedBlocks: cancelled ? current.scannedBlocks : current.totalBlocks,
      finishedAt: Date.now(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finish = (current) => ({ ...current, status: 'error', error: message, finishedAt: Date.now() });
  } finally {
    if (activeNftScan === scan) activeNftScan = null;
  }
  await patchNftRecord(key, finish, initial);
}

async function cancelNftScan(): Promise<NftScanRecord | null> {
  const { key } = await nftsContext();
  if (activeNftScan?.key === key) activeNftScan.cancelled = true;
  return patchNftRecord(key, (record) => record.status === 'scanning' ? { ...record, status: 'cancelled', finishedAt: Date.now() } : record);
}

async function nftsState() {
  const { state, address, key } = await nftsContext();
  const scanning = activeNftScan?.key === key;
  let record = (await readNftRecords())[key] ?? null;
  if (record && record.status === 'scanning' && !scanning && Date.now() - record.updatedAt > NFT_STALE_MS) {
    record = await patchNftRecord(key, (current) => ({ ...current, status: 'interrupted' }));
  }
  return {
    key, owner: address, chainId: state.activeNetwork.chainId, rpcUrl: state.activeNetwork.rpcUrl, scanning, record,
    stale: isStale(record, state.activeNetwork.rpcUrl),
  };
}

/** Add a collection (and optionally one token ID) by hand - the reliable path on any chain. */
async function addNftByAddress(params: Record<string, unknown>): Promise<NftScanRecord | null> {
  const { state, address, key } = await nftsContext();
  const collection = normalizeAddress(String(params.address ?? ''), 'contract address');
  const tokenIdInput = String(params.tokenId ?? '').trim();
  const resolved = await resolveManualNft(networkRpc(state.activeNetwork), address, collection, tokenIdInput === '' ? undefined : parseTokenId(tokenIdInput));

  const watch = await readNftWatch();
  const additions: NftWatchEntry[] = resolved.items.map((item) => ({
    chainId: state.activeNetwork.chainId, owner: address, collection: item.collection, tokenId: item.tokenId, standard: item.standard,
  }));
  const merged = [...watch];
  for (const entry of additions) {
    const duplicate = merged.some((existing) =>
      existing.chainId === entry.chainId
      && existing.owner.toLowerCase() === entry.owner.toLowerCase()
      && existing.collection.toLowerCase() === entry.collection.toLowerCase()
      && existing.tokenId === entry.tokenId);
    if (!duplicate) merged.push(entry);
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.nftWatch]: merged });

  const now = Date.now();
  const fallback: NftScanRecord = {
    key, chainId: state.activeNetwork.chainId, rpcUrl: state.activeNetwork.rpcUrl, owner: address,
    status: 'done', phase: 'metadata', fromBlock: 0, toBlock: 0, cursor: 0, scannedBlocks: 0, totalBlocks: 0,
    chunkSize: DEFAULT_NFT_CHUNK_SIZE, candidates: 0, confirmed: 0, items: [], startedAt: now, updatedAt: now,
  };
  return patchNftRecord(key, (record) => {
    const items = [...record.items];
    for (const item of resolved.items) {
      const index = items.findIndex((existing) => existing.id === item.id);
      if (index >= 0) items[index] = { ...items[index], ...item } as NftItem;
      else items.push(item);
    }
    return { ...record, items: sortNftItems(items) };
  }, fallback);
}

async function removeNft(id: string): Promise<NftScanRecord | null> {
  const { state, address, key } = await nftsContext();
  const watch = await readNftWatch();
  await chrome.storage.local.set({
    [STORAGE_KEYS.nftWatch]: watch.filter((entry) =>
      !(entry.chainId === state.activeNetwork.chainId
        && entry.owner.toLowerCase() === address.toLowerCase()
        && nftItemId(entry.collection, entry.tokenId) === id)),
  });
  return patchNftRecord(key, (record) => ({ ...record, items: record.items.filter((item) => item.id !== id) }));
}

/** Re-read one item's live ownership, so a transferred NFT drops off without a full rescan. */
async function refreshNft(id: string): Promise<NftScanRecord | null> {
  const { state, address, key } = await nftsContext();
  const item = (await readNftRecords())[key]?.items.find((entry) => entry.id === id);
  if (!item) return null;
  const live = await confirmOwnership(networkRpc(state.activeNetwork), address, item);
  return patchNftRecord(key, (record) => ({
    ...record,
    items: live
      ? record.items.map((entry) => entry.id === id ? { ...entry, balance: live.balance.toString(10) } : entry)
      : record.items.filter((entry) => entry.id !== id),
  }));
}

/**
 * On-demand art. Only fully on-chain (`data:`) images come back - a remote image is never
 * fetched - and nothing here is persisted, because the extension has no `unlimitedStorage`
 * and on-chain SVGs would exhaust the quota within a few tokens.
 */
async function nftArt(params: Record<string, unknown>): Promise<{ image?: string; oversize?: boolean }> {
  const { state } = await nftsContext();
  const collection = getAddress(String(params.collection ?? '')) as Hex;
  const standard: NftStandard = params.standard === 'erc1155' ? 'erc1155' : 'erc721';
  return readTokenArt(networkRpc(state.activeNetwork), collection, standard, BigInt(parseTokenId(String(params.tokenId ?? ''))));
}

// --- send: native coin, ERC-20, ERC-721 / ERC-1155 ------------------------
// A wallet-initiated send does NOT go through `requestApproval`: that opens a second window
// and blocks on a resolver held in a module-level Map, which a service-worker eviction
// destroys - fine for a dapp request that can be retried from the page, wrong for a transfer
// the user started inside the wallet. The confirmation is an in-popup review card showing
// the exact call (the approvals tab already works this way), and signing goes through the
// same offscreen keyring and the same configured RPC.

const SEND_KEPT_RECORDS = 12;
const SEND_RECEIPT_TIMEOUT_MS = SEND_FOLLOW_MS;

let activeSend = false; // one send is signed at a time
/**
 * Record ids with a live receipt watcher in THIS worker, and the last failure each one hit
 * reading the receipt (absent once a read succeeds again).
 *
 * The error lives here rather than on the persisted record on purpose: it has exactly the
 * lifetime of the watcher, so an MV3 eviction takes it with the watcher instead of leaving a
 * stale "the node stopped answering" stamped on a transaction that has since mined.
 */
const sendWatchers = new Map<string, { lastError?: string }>();

/**
 * When this wallet started keeping the Activity log, stamped the first time anything asks.
 *
 * Activity is the wallet's own record of what it signed, not a chain index - so a transaction
 * signed before this instant is not merely missing, it is unrecoverable, and no reload,
 * refresh or rescan will bring it back. The screen is given this instant so it can say that
 * plainly. An install that predates the log gets today's date, which is the honest answer:
 * the wallet does not know what it did before it started writing it down.
 */
async function sendsRecordingSince(): Promise<number> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.sendsSince) as { sendRecordingSince?: number };
  if (typeof stored.sendRecordingSince === 'number') return stored.sendRecordingSince;
  const now = Date.now();
  await chrome.storage.local.set({ [STORAGE_KEYS.sendsSince]: now });
  return now;
}

async function readSendRecords(): Promise<SendRecord[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.sends) as { sendTxs?: SendRecord[] };
  return Array.isArray(stored.sendTxs) ? stored.sendTxs : [];
}

async function writeSendRecords(records: SendRecord[]): Promise<void> {
  const kept = [...records].sort((a, b) => b.createdAt - a.createdAt).slice(0, SEND_KEPT_RECORDS);
  await chrome.storage.local.set({ [STORAGE_KEYS.sends]: kept });
}

/** Read-modify-write against storage, never against a captured copy (see patchApprovalRecord). */
async function patchSendRecord(id: string, patch: (record: SendRecord) => SendRecord): Promise<SendRecord | null> {
  const records = await readSendRecords();
  const found = records.find((entry) => entry.id === id);
  if (!found) return null;
  const next: SendRecord = { ...patch(found), updatedAt: Date.now() };
  await writeSendRecords(records.map((entry) => entry.id === id ? next : entry));
  return next;
}

interface ResolvedSend {
  draft: SendDraft;
  call: SendCall;
  symbol: string;
  decimals: number;
  amountBase: bigint;
  amountText: string;
  amountProvided: boolean;
  warnings: string[];
}

/** Symbol/decimals for the asset being sent: the watched token list first, then the chain. */
async function sendAssetMetadata(state: Awaited<ReturnType<typeof getState>>, kind: SendAssetKind, asset: Hex): Promise<{ symbol: string; decimals: number }> {
  if (kind === 'native') return { symbol: state.activeNetwork.symbol, decimals: NATIVE_DECIMALS };
  const watched = state.tokens.find((token) => token.networkId === state.activeNetwork.id && token.address.toLowerCase() === asset.toLowerCase());
  if (watched && kind === 'erc20') return { symbol: watched.symbol, decimals: watched.decimals };
  const probed = await probeToken(state.activeNetwork, asset);
  if (kind !== 'erc20') return { symbol: probed.symbol ?? probed.name ?? 'NFT', decimals: 0 };
  if (probed.decimals === undefined) throw new Error('That contract does not report decimals(), so an amount cannot be scaled safely. Add it as a token first with explicit decimals.');
  return { symbol: probed.symbol ?? watched?.symbol ?? 'TOKEN', decimals: probed.decimals };
}

/**
 * Turn the popup's raw form values into the exact call that will be signed. Both SEND_QUOTE
 * and SEND_SUBMIT go through here: the submit path never trusts a call built by the popup.
 */
async function resolveSend(state: Awaited<ReturnType<typeof getState>>, from: Hex, params: Record<string, unknown>): Promise<ResolvedSend> {
  const kind = String(params.kind ?? 'native') as SendAssetKind;
  if (kind !== 'native' && kind !== 'erc20' && kind !== 'erc721' && kind !== 'erc1155') throw new Error('Unknown asset kind');
  const recipient = normalizeRecipient(String(params.to ?? ''), from);
  const asset = kind === 'native' ? undefined : getAddress(String(params.asset ?? '')) as Hex;
  if (kind !== 'native' && !asset) throw new Error('Pick an asset to send');
  const { symbol, decimals } = await sendAssetMetadata(state, kind, asset ?? (from as Hex));

  const rawAmount = String(params.amount ?? '').trim();
  const amountProvided = rawAmount !== '';
  const tokenId = kind === 'erc721' || kind === 'erc1155' ? parseTokenId(String(params.tokenId ?? '')) : undefined;

  let amountBase: bigint;
  if (kind === 'erc1155') amountBase = amountProvided ? parseTokenCount(rawAmount) : 1n;
  else if (kind === 'erc721') amountBase = 1n;
  else amountBase = amountProvided ? parseAmount(rawAmount, decimals) : 0n;

  const draft: SendDraft = {
    kind,
    to: recipient.address,
    ...(asset ? { asset } : {}),
    ...(tokenId === undefined ? {} : { tokenId }),
    amount: amountBase,
  };
  const warnings = [...recipient.warnings];
  if ((kind === 'native' || kind === 'erc20') && amountProvided && amountBase === 0n) {
    warnings.push('The amount is zero, so this transfer moves nothing and still costs a fee.');
  }
  return {
    draft,
    call: buildSendCall(draft, from),
    symbol,
    decimals,
    amountBase,
    amountText: kind === 'erc721' ? '1' : kind === 'erc1155' ? amountBase.toString(10) : formatAmount(amountBase, decimals),
    amountProvided,
    warnings,
  };
}

/** One wording for "you cannot afford this", wherever it is detected. */
function insufficientNativeMessage(symbol: string, balance: bigint, feeWei: bigint, nodeSaid?: string): string {
  const spendable = maxSendableNative(balance, feeWei);
  return `Not enough ${symbol}. The account holds ${formatAmount(balance, NATIVE_DECIMALS)} and the fee ceiling is ${formatAmount(feeWei, NATIVE_DECIMALS)}, so the most you can send right now is ${formatAmount(spendable, NATIVE_DECIMALS)}.${nodeSaid ? ` (Node said: ${nodeSaid})` : ''}`;
}

/** Ask the node what this call costs. Estimation failures are surfaced with the node's own words. */
async function prepareSendTransaction(network: NetworkConfig, from: Hex, call: SendCall): Promise<Record<string, unknown>> {
  return prepareTransaction(network, { to: call.to, data: call.data, value: `0x${call.value.toString(16)}` }, from);
}

function feeFieldsOf(transaction: Record<string, unknown>): { gas: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint; gasPrice?: bigint } {
  const pick = (key: string): bigint | undefined => typeof transaction[key] === 'bigint' ? transaction[key] as bigint : undefined;
  return { gas: pick('gas') ?? 0n, maxFeePerGas: pick('maxFeePerGas'), maxPriorityFeePerGas: pick('maxPriorityFeePerGas'), gasPrice: pick('gasPrice') };
}

async function readAssetBalance(network: NetworkConfig, kind: SendAssetKind, owner: Hex, asset: Hex | undefined, decimals: number, tokenId?: string): Promise<bigint> {
  if (kind === 'native' || !asset) return BigInt(await rpcRequest<Hex>(network, 'eth_getBalance', [owner, 'latest']));
  if (kind === 'erc20') {
    const balance = await readTokenBalance(network, { id: '', networkId: '', address: asset, symbol: '', decimals }, owner);
    return BigInt(balance.raw);
  }
  if (kind === 'erc1155' && tokenId !== undefined) return (await readErc1155Balance(networkRpc(network), asset, owner, BigInt(tokenId))) ?? 0n;
  return 1n;
}

async function sendQuote(params: Record<string, unknown>): Promise<SendQuote> {
  const state = await getState();
  const status = await keyringStatus();
  if (!status.address) throw new Error('Create or import an account first');
  const from = status.address;
  const network = state.activeNetwork;
  const resolved = await resolveSend(state, from, params);

  const [nativeBalance, assetBalance, recipientCode] = await Promise.all([
    rpcRequest<Hex>(network, 'eth_getBalance', [from, 'latest']).then(BigInt),
    readAssetBalance(network, resolved.draft.kind, from, resolved.draft.asset, resolved.decimals, resolved.draft.tokenId),
    rpcRequest<Hex>(network, 'eth_getCode', [resolved.draft.to, 'latest']).catch(() => '0x' as Hex),
  ]);

  // Balance checks come BEFORE the estimate for non-native assets: the node would revert the
  // estimate with its own wording ("ERC1155: insufficient balance for transfer"), and the
  // wallet can say the same thing with the numbers the user needs.
  if (resolved.draft.kind !== 'native' && resolved.amountBase > assetBalance) {
    const held = resolved.draft.kind === 'erc20' ? formatAmount(assetBalance, resolved.decimals) : assetBalance.toString(10);
    throw new Error(`Not enough ${resolved.symbol}. This account holds ${held}, and the transfer would move ${resolved.amountText}.`);
  }

  // Estimate the real call first. If that fails only because the value does not fit, a
  // zero-value estimate still yields honest gas and fee numbers, which turn "execution
  // reverted" into a number the user can act on.
  let transaction: Record<string, unknown>;
  try {
    transaction = await prepareSendTransaction(network, from, resolved.call);
  } catch (error) {
    if (resolved.draft.kind !== 'native' || !resolved.amountProvided) throw error;
    const probe = await prepareSendTransaction(network, from, buildSendCall({ ...resolved.draft, amount: 0n }, from)).catch(() => null);
    if (!probe) throw error;
    const probeFees = feeFieldsOf(probe);
    const ceiling = feeCeiling(probeFees.gas, probeFees.maxFeePerGas, probeFees.gasPrice);
    throw new Error(insufficientNativeMessage(network.symbol, nativeBalance, ceiling, error instanceof Error ? error.message : String(error)));
  }

  const fees = feeFieldsOf(transaction);
  const feeWei = feeCeiling(fees.gas, fees.maxFeePerGas, fees.gasPrice);
  const spendable = resolved.draft.kind === 'native'
    ? formatAmount(maxSendableNative(nativeBalance, feeWei), NATIVE_DECIMALS)
    : resolved.draft.kind === 'erc20'
      ? formatAmount(assetBalance, resolved.decimals)
      : assetBalance.toString(10);

  // Affordability is arithmetic against balances just read from chain, not a judgement about
  // the transfer, so it is refused here rather than warned about. Some nodes (anvil among
  // them) do not enforce the balance in eth_estimateGas, so an unaffordable send would
  // otherwise sail through the estimate and only fail at broadcast.
  if (resolved.draft.kind === 'native' && resolved.amountBase + feeWei > nativeBalance) {
    throw new Error(insufficientNativeMessage(network.symbol, nativeBalance, feeWei));
  }
  if (resolved.draft.kind !== 'native' && feeWei > nativeBalance) {
    throw new Error(`This account does not hold enough ${network.symbol} to pay the fee: the ceiling is ${formatAmount(feeWei, NATIVE_DECIMALS)} ${network.symbol} and the balance is ${formatAmount(nativeBalance, NATIVE_DECIMALS)}.`);
  }

  const warnings = [...resolved.warnings];
  if (recipientCode && recipientCode !== '0x') {
    warnings.push('The recipient is a contract, not a plain account. Make sure it can receive this asset.');
  }

  const hex = (value: bigint): Hex => `0x${value.toString(16)}`;
  return {
    kind: resolved.draft.kind,
    from,
    to: resolved.draft.to,
    ...(resolved.draft.asset ? { asset: resolved.draft.asset } : {}),
    symbol: resolved.symbol,
    decimals: resolved.decimals,
    amount: resolved.amountText,
    ...(resolved.draft.tokenId === undefined ? {} : { tokenId: resolved.draft.tokenId }),
    call: { to: resolved.call.to, data: resolved.call.data, value: hex(resolved.call.value), summary: resolved.call.summary },
    gas: hex(fees.gas),
    ...(fees.maxFeePerGas === undefined ? {} : { maxFeePerGas: hex(fees.maxFeePerGas) }),
    ...(fees.maxPriorityFeePerGas === undefined ? {} : { maxPriorityFeePerGas: hex(fees.maxPriorityFeePerGas) }),
    ...(fees.gasPrice === undefined ? {} : { gasPrice: hex(fees.gasPrice) }),
    feeWei: hex(feeWei),
    assetBalance: hex(assetBalance),
    nativeBalance: hex(nativeBalance),
    spendable,
    networkName: network.name,
    chainId: network.chainId,
    rpcUrl: network.rpcUrl,
    nativeSymbol: network.symbol,
    warnings,
    recipientIsContract: Boolean(recipientCode) && recipientCode !== '0x',
  };
}

/**
 * Sign and broadcast. The record is written with its hash *before* the receipt is waited on:
 * the wait is a `setTimeout` loop that an MV3 eviction can kill, and a hash that only ever
 * existed in worker memory is exactly the silent hang this has to avoid.
 */
async function sendSubmit(params: Record<string, unknown>): Promise<SendRecord> {
  const state = await getState();
  const status = await keyringStatus();
  if (!status.unlocked || !status.address) throw new ProviderRpcError(4100, 'Unlock the wallet to send');
  if (activeSend) throw new Error('A send is already being signed - wait for it to broadcast');
  const from = status.address;
  const network = state.activeNetwork;
  const resolved = await resolveSend(state, from, params);
  if (resolved.draft.kind !== 'erc721' && !resolved.amountProvided) throw new Error('Enter an amount');

  activeSend = true;
  const now = Date.now();
  const record: SendRecord = {
    id: crypto.randomUUID(),
    networkId: network.id,
    chainId: network.chainId,
    rpcUrl: network.rpcUrl,
    from,
    to: resolved.draft.to,
    kind: resolved.draft.kind,
    ...(resolved.draft.asset ? { asset: resolved.draft.asset } : {}),
    symbol: resolved.symbol,
    amount: resolved.amountText,
    ...(resolved.draft.tokenId === undefined ? {} : { tokenId: resolved.draft.tokenId }),
    status: 'signing',
    createdAt: now,
    updatedAt: now,
  };
  await writeSendRecords([...(await readSendRecords()), record]);
  await refreshActionBadge();

  try {
    const transaction = await prepareSendTransaction(network, from, resolved.call);
    const { raw } = await keyring<{ raw: Hex }>('SIGN_TRANSACTION', { address: from, transaction: serializeTransaction(transaction) });
    const hash = await rpcRequest<Hex>(network, 'eth_sendRawTransaction', [raw]);
    const broadcast = await patchSendRecord(record.id, (current) => ({ ...current, status: 'pending', hash }));
    void watchSend(record.id, network, hash);
    await refreshActionBadge();
    return broadcast ?? { ...record, status: 'pending', hash };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed = await patchSendRecord(record.id, (current) => ({ ...current, status: 'failed', error: message }));
    await refreshActionBadge();
    return failed ?? { ...record, status: 'failed', error: message };
  } finally {
    activeSend = false;
  }
}

/** Best-effort receipt watch. Resumable: the hash is already durable in storage. */
async function watchSend(id: string, network: NetworkConfig, hash: Hex): Promise<void> {
  if (sendWatchers.has(id)) return;
  const watcher: { lastError?: string } = {};
  sendWatchers.set(id, watcher);
  try {
    const deadline = Date.now() + SEND_RECEIPT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      // Why the failure is kept rather than swallowed: an endpoint that has stopped answering
      // looks identical from here to one that simply has not mined the transaction yet, and a
      // screen that says "waiting" for three minutes when the node is dead is telling the user
      // something the wallet does not know. Cleared as soon as a read succeeds.
      const receipt = await rpcRequest<{ status?: Hex; blockNumber?: Hex; gasUsed?: Hex; contractAddress?: Hex | null } | null>(network, 'eth_getTransactionReceipt', [hash])
        .then((value) => { delete watcher.lastError; return value; })
        .catch((error: unknown) => { watcher.lastError = error instanceof Error ? error.message : String(error); return null; });
      if (receipt) {
        const reverted = receipt.status !== undefined && BigInt(receipt.status) === 0n;
        await patchSendRecord(id, (current) => ({
          ...current,
          status: reverted ? 'failed' : 'confirmed',
          ...(reverted ? { error: 'The transaction reverted on chain. The fee was still spent.' } : {}),
          ...(receipt.blockNumber ? { blockNumber: Number(BigInt(receipt.blockNumber)) } : {}),
          ...(receipt.gasUsed ? { gasUsed: receipt.gasUsed } : {}),
          // Only a DIRECT creation gets one; a factory call leaves it null and the wallet
          // says nothing rather than guessing which of the deployed contracts was meant.
          ...(receipt.contractAddress ? { contractAddress: receipt.contractAddress } : {}),
        }));
        await refreshActionBadge();
        return;
      }
      // Heartbeat, so a stalled watcher is distinguishable from an evicted one.
      await patchSendRecord(id, (current) => current);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  } finally {
    sendWatchers.delete(id);
    await refreshActionBadge();
  }
}

/**
 * The toolbar badge: the only surface a user sees while the popup is shut, and therefore the
 * only place a dapp-initiated transaction can announce itself at all. It says one of three
 * things and never nothing - in flight, or a finished transaction that failed and has not
 * been looked at, or clear. Deliberately `chrome.action`, which needs no extra permission:
 * a wallet asking for `notifications` at install time costs more trust than it returns.
 */
async function refreshActionBadge(): Promise<void> {
  try {
    const records = await readSendRecords();
    const inFlight = records.filter((record) => record.status === 'signing' || record.status === 'pending').length;
    const failed = records.filter((record) => record.status === 'failed' && !record.seen).length;
    const text = inFlight ? String(inFlight) : failed ? '!' : '';
    await chrome.action.setBadgeText({ text });
    if (text) await chrome.action.setBadgeBackgroundColor({ color: inFlight ? '#8a6d00' : '#7f1d1d' });
    await chrome.action.setTitle({
      title: inFlight ? `United Starship - ${inFlight} transaction${inFlight === 1 ? '' : 's'} in flight`
        : failed ? `United Starship - ${failed} transaction${failed === 1 ? '' : 's'} failed`
          : 'United Starship - a powerful EVM wallet',
    });
  } catch {
    // The badge is an indicator, never a gate: it must not be able to fail a send.
  }
}

/**
 * Storage-only, except for one recovery case: a record still marked pending with no live
 * watcher and a stale heartbeat means the worker was evicted mid-wait, so the watch is
 * restarted from the stored hash. That is what makes a send converge instead of hanging.
 */
async function sendState() {
  const state = await getState();
  const status = await keyringStatus();
  // Filtered by the wallet's network id, not chainId (a fork shares mainnet's) and not the
  // endpoint (switching endpoints inside a network must not hide what this wallet sent).
  const records = (await readSendRecords()).filter((record) =>
    (record.networkId ? record.networkId === state.activeNetwork.id : record.chainId === state.activeNetwork.chainId)
    && (!status.address || record.from.toLowerCase() === status.address.toLowerCase()));
  for (const record of records) {
    if (record.status !== 'pending' || !record.hash) continue;
    if (sendWatchers.has(record.id) || Date.now() - record.updatedAt < SEND_STALE_MS) continue;
    void watchSend(record.id, state.activeNetwork, record.hash);
  }
  return {
    records,
    busy: activeSend || records.some((record) => record.status === 'signing' || record.status === 'pending'),
    explorer: state.activeNetwork.explorer,
    recordingSince: await sendsRecordingSince(),
  };
}

/**
 * What the approval window that authorised a transaction is allowed to ask about it.
 *
 * Scoped to one record id and deliberately NOT filtered by the active network or account the
 * way `sendState` is: this window is following the one transaction the user just confirmed,
 * and switching networks underneath it must not make its own send disappear from it.
 *
 * Storage-only apart from the same eviction recovery `sendState` does - and the watch is
 * restarted BEFORE `watching` is sampled, so a recovered watch never renders one frame of
 * "could not tell" before reverting to "waiting". The transaction is followed on the endpoint
 * it was actually broadcast to, not on whatever is selected now.
 */
async function approvalSendState(sendId: string): Promise<{
  record: SendRecord | null;
  watching: boolean;
  watchError?: string;
  explorer?: string;
}> {
  const record = (await readSendRecords()).find((entry) => entry.id === sendId) ?? null;
  if (record?.status === 'pending' && record.hash
    && !sendWatchers.has(record.id) && Date.now() - record.updatedAt >= SEND_STALE_MS) {
    void watchSend(record.id, sendRecordNetwork(record, await getState()), record.hash);
  }
  const watcher = record ? sendWatchers.get(record.id) : undefined;
  const state = await getState();
  const network = record ? state.networks.find((entry) => entry.id === record.networkId) : undefined;
  return {
    record,
    watching: watcher !== undefined,
    ...(watcher?.lastError ? { watchError: watcher.lastError } : {}),
    ...(network?.explorer ? { explorer: network.explorer } : {}),
  };
}

/**
 * The endpoint a record was broadcast to, rebuilt from the record itself. A receipt has to be
 * chased on the chain the transaction actually went to; the record carries that endpoint, and
 * `rpcRequest` needs nothing else from a network.
 */
function sendRecordNetwork(record: SendRecord, state: Awaited<ReturnType<typeof getState>>): NetworkConfig {
  const known = state.networks.find((entry) => entry.id === record.networkId);
  return {
    id: record.networkId ?? 'send-record',
    name: known?.name ?? 'the endpoint this was sent to',
    chainId: record.chainId,
    rpcUrl: record.rpcUrl,
    symbol: record.symbol,
    ...(known?.explorer ? { explorer: known.explorer } : {}),
  };
}

// --- refresh: the cheap chain-scoped re-reads ------------------------------
/**
 * What Refresh does, and what an endpoint change invalidates.
 *
 * Data splits two ways. WALLET-SCOPED - accounts and keys, and Sites (dapp permissions are
 * per ORIGIN, not per chain) - is never touched here. CHAIN-SCOPED - native and token
 * balances, NFT holdings, approvals, transaction status - is derived from whichever endpoint
 * is active, and that is what this re-reads.
 *
 * Only the CHEAP reads run: balances, allowances, ownership of NFTs already known, and
 * receipts for transactions already known. The expensive `eth_getLogs` discovery sweeps stay
 * explicitly user-initiated - a refresh that silently started one would walk straight into
 * the archive-refusal wall on any live L1.
 */
async function refreshChainData(): Promise<{
  tokens: number; nfts: number; approvals: number; txs: number; txsNotFound: number; scansStale: boolean;
}> {
  const state = await getState();
  const status = await keyringStatus();
  const network = state.activeNetwork;
  const summary = { tokens: 0, nfts: 0, approvals: 0, txs: 0, txsNotFound: 0, scansStale: false };
  if (!status.address) return summary;
  const rpc = networkRpc(network);
  summary.tokens = state.tokens.filter((token) => token.networkId === network.id).length;

  // NFTs: re-verify ownership of what is already listed. No sweep.
  const nftKey = `${network.id}|${status.address.toLowerCase()}`;
  const nftRecord = (await readNftRecords())[nftKey];
  if (nftRecord?.items.length) {
    const live = await mapLimit(nftRecord.items, 6, async (item) => ({
      item, held: await confirmOwnership(rpc, status.address as Hex, item).catch(() => null),
    }));
    const kept = live.filter((entry) => entry.held).map((entry) => ({ ...entry.item, balance: entry.held!.balance.toString(10) }));
    summary.nfts = kept.length;
    await patchNftRecord(nftKey, (record) => ({ ...record, items: kept }));
  }

  // Approvals: re-read each known allowance from chain. No sweep.
  const approvalRecord = (await readApprovalRecords())[approvalsKey(network.id, status.address)];
  if (approvalRecord?.rows.length) {
    const rows = await mapLimit(approvalRecord.rows, 6, (row) => refreshRow(rpc, status.address as Hex, row).catch(() => row));
    summary.approvals = rows.length;
    await patchApprovalRecord(approvalRecord.key, (record) => ({ ...record, rows }));
  }
  summary.scansStale = isStale(nftRecord, network.rpcUrl) || isStale(approvalRecord, network.rpcUrl);

  // Transactions: sends are recorded locally, so after an endpoint switch a recorded
  // transaction may genuinely not exist on the new chain. Re-check each against the ACTIVE
  // endpoint and say so, rather than leaving a stale "Confirmed" standing.
  const records = await readSendRecords();
  const mine = records.filter((record) =>
    record.hash
    && (record.networkId ? record.networkId === network.id : record.chainId === network.chainId)
    && record.from.toLowerCase() === status.address!.toLowerCase());
  if (mine.length) {
    const checked = await mapLimit(mine, 6, async (record) => {
      const receipt = await rpcRequest<{ status?: Hex; blockNumber?: Hex } | null>(network, 'eth_getTransactionReceipt', [record.hash!]).catch(() => undefined);
      if (receipt === undefined) return record; // the endpoint failed to answer: change nothing
      if (receipt === null) {
        // Unknown here. Still pending is normal; anything that was settled is now unverifiable.
        if (record.status === 'pending' || record.status === 'signing') return { ...record, checkedRpcUrl: network.rpcUrl };
        summary.txsNotFound += 1;
        return { ...record, notFound: true, checkedRpcUrl: network.rpcUrl };
      }
      const reverted = receipt.status !== undefined && BigInt(receipt.status) === 0n;
      return {
        ...record,
        status: reverted ? 'failed' as const : 'confirmed' as const,
        notFound: false,
        checkedRpcUrl: network.rpcUrl,
        ...(receipt.blockNumber ? { blockNumber: Number(BigInt(receipt.blockNumber)) } : {}),
        ...(reverted ? { error: 'The transaction reverted on chain. The fee was still spent.' } : {}),
      };
    });
    summary.txs = checked.length;
    const byId = new Map(checked.map((record) => [record.id, record]));
    await writeSendRecords(records.map((record) => byId.get(record.id) ?? record));
  }
  return summary;
}

async function handleProvider(method: string, params: unknown[], origin: string, tabId?: number): Promise<unknown> {
  // A dapp request is checked against the idle deadline but deliberately does NOT reset it:
  // a page left open must not be able to hold the keys resident indefinitely.
  await enforceAutoLock();
  const state = await getState();
  const status = await keyringStatus();
  switch (classifyProviderMethod(method)) {
    case 'chainId': return state.activeNetwork.chainId;
    case 'netVersion': return BigInt(state.activeNetwork.chainId).toString(10);
    case 'accounts': {
      const connected = state.permissions.some((entry) => entry.origin === origin);
      return connected && status.address ? [status.address] : [];
    }
    case 'requestAccounts': {
      if (!status.unlocked || !status.address) throw new ProviderRpcError(4100, 'Unlock United Starship before connecting');
      await requestApproval({ kind: 'connect', origin, title: `Connect ${origin}`, payload: { account: status.address } });
      await savePermission(origin, status.address, tabId);
      await broadcast('accountsChanged', [status.address]);
      await broadcast('connect', { chainId: state.activeNetwork.chainId });
      return method === 'wallet_requestPermissions' ? [{ parentCapability: 'eth_accounts', caveats: [] }] : [status.address];
    }
    case 'getPermissions': {
      return state.permissions.some((entry) => entry.origin === origin) ? [{ parentCapability: 'eth_accounts', caveats: [] }] : [];
    }
    case 'revokePermissions': {
      const revoked = state.permissions.find((entry) => entry.origin === origin);
      await chrome.storage.local.set({ [STORAGE_KEYS.permissions]: state.permissions.filter((entry) => entry.origin !== origin) });
      if (revoked?.tabId !== undefined) {
        await chrome.tabs.sendMessage(revoked.tabId, { target: 'CONTENT', type: 'PROVIDER_EVENT', event: 'accountsChanged', data: [] }).catch(() => undefined);
      }
      return null;
    }
    case 'addChain': {
      requirePermission(origin, state.permissions, status.address);
      await requestApproval({ kind: 'network', origin, title: 'Add and switch network', payload: params[0] });
      const network = await addNetwork(params[0]);
      await switchNetwork(network.id);
      return null;
    }
    case 'switchChain': {
      requirePermission(origin, state.permissions, status.address);
      const chainId = String((params[0] as { chainId?: unknown } | undefined)?.chainId ?? '');
      await requestApproval({ kind: 'network', origin, title: `Switch to chain ${chainId}`, payload: params[0] });
      await switchNetwork(chainId);
      return null;
    }
    case 'watchAsset': {
      requirePermission(origin, state.permissions, status.address);
      const request = params[0] as { type?: string; options?: Record<string, unknown> } | undefined;
      if (request?.type !== 'ERC20' || !request.options) throw new ProviderRpcError(-32602, 'Only ERC20 assets are supported');
      await requestApproval({ kind: 'token', origin, title: 'Add token', payload: request.options });
      await addToken(request.options);
      return true;
    }
    case 'sendTransaction': {
      requirePermission(origin, state.permissions, status.address);
      if (!status.unlocked || !status.address) throw new ProviderRpcError(4100, 'Wallet is locked');
      const preview = await buildTransactionPreview(state.activeNetwork, status.address, params[0]);
      // Minted BEFORE the approval so the approval window is handed the id of the record it
      // will follow. Nothing is written under it unless the user actually confirms.
      const sendId = crypto.randomUUID();
      await requestApproval({ kind: 'transaction', origin, title: 'Sign and send transaction', payload: params[0], sendId, ...(preview ? { preview } : {}) });
      // Past the approval, so the user has committed to this: from here every outcome is
      // recorded. A dapp transaction used to be signed and broadcast with nothing written
      // down at all, which left a confirmed deployment looking exactly like a click that
      // did nothing. The record is written BEFORE signing so a failure between here and the
      // broadcast is visible too, and the hash is persisted the instant it exists because
      // the receipt wait after it is a setTimeout loop MV3 can kill.
      const record = dappSendRecord({
        id: sendId,
        network: state.activeNetwork,
        from: status.address,
        origin,
        request: params[0],
        now: Date.now(),
      });
      await writeSendRecords([...(await readSendRecords()), record]);
      await refreshActionBadge();
      try {
        const transaction = await prepareTransaction(state.activeNetwork, params[0], status.address);
        const { raw } = await keyring<{ raw: Hex }>('SIGN_TRANSACTION', { address: status.address, transaction: serializeTransaction(transaction) });
        const hash = await rpcRequest<Hex>(state.activeNetwork, 'eth_sendRawTransaction', [raw]);
        await patchSendRecord(record.id, (current) => ({ ...current, status: 'pending', hash }));
        void watchSend(record.id, state.activeNetwork, hash);
        await refreshActionBadge();
        return hash;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await patchSendRecord(record.id, (current) => ({ ...current, status: 'failed', error: message }));
        await refreshActionBadge();
        throw error;
      }
    }
    case 'personalSign': {
      requirePermission(origin, state.permissions, status.address);
      // Refuse before opening an approval window: a locked wallet cannot sign, and putting a
      // prompt in front of the user that would fail after they approved it is worse than a
      // clear error. Same reason sendTransaction checks this.
      if (!status.unlocked || !status.address) throw new ProviderRpcError(4100, 'Wallet is locked. Unlock United Starship and try again.');
      const first = params[0];
      const requestedAddress = params[1];
      if (requestedAddress && (!status.address || String(requestedAddress).toLowerCase() !== status.address.toLowerCase())) {
        throw new ProviderRpcError(4100, 'Signing address does not match the unlocked account');
      }
      const data = typeof first === 'string' && isHex(first) ? first as Hex : stringToHex(String(first ?? ''));
      await requestApproval({ kind: 'message', origin, title: 'Sign message', payload: { data } });
      return (await keyring<{ signature: Hex }>('SIGN_MESSAGE', { address: status.address, data })).signature;
    }
    case 'signTypedDataV4': {
      requirePermission(origin, state.permissions, status.address);
      if (!status.unlocked || !status.address) throw new ProviderRpcError(4100, 'Wallet is locked. Unlock United Starship and try again.');
      if (params[0] && (!status.address || String(params[0]).toLowerCase() !== status.address.toLowerCase())) {
        throw new ProviderRpcError(4100, 'Signing address does not match the unlocked account');
      }
      const raw = params[1] ?? params[0];
      const typedData = typeof raw === 'string' ? JSON.parse(raw) : raw;
      await requestApproval({ kind: 'typedData', origin, title: 'Sign typed data', payload: typedData });
      return (await keyring<{ signature: Hex }>('SIGN_TYPED_DATA', { address: status.address, typedData })).signature;
    }
    case 'rpc':
      return rpcRequest(state.activeNetwork, method, params);
  }
}

async function getUiState() {
  const state = await getState();
  const status = await keyringStatus();
  const tokenBalances: Record<string, { raw?: Hex; formatted?: string; error?: string }> = {};
  // Native balance per account so the account switcher can show each one (bounded fan-out;
  // a handful of accounts). Token balances only for the active account.
  const accountBalances: Record<string, { raw: Hex; formatted: string } | null> = {};
  await Promise.all(status.accounts.map(async (account) => {
    try {
      const raw = await rpcRequest<Hex>(state.activeNetwork, 'eth_getBalance', [account.address, 'latest']);
      accountBalances[account.id] = { raw, formatted: formatEther(BigInt(raw)) };
    } catch { accountBalances[account.id] = null; }
  }));
  const nativeBalance = status.active ? accountBalances[status.active.id] ?? null : null;
  if (status.address) {
    await Promise.all(state.tokens.filter((token) => token.networkId === state.activeNetwork.id).map(async (token) => {
      try { tokenBalances[token.id] = await readTokenBalance(state.activeNetwork, token, status.address as Hex); }
      catch (error) { tokenBalances[token.id] = { error: error instanceof Error ? error.message : String(error) }; }
    }));
  }
  // Which networks differ from what the wallet shipped, so the UI can offer an honest
  // "reset to default" only where there is something to reset.
  const customisedNetworks = (await readStoredNetworks()).filter(isCustomised).map((entry) => entry.id);
  return { ...state, keyring: status, nativeBalance, tokenBalances, accountBalances, customisedNetworks };
}

async function activeAddress(): Promise<Hex | null> {
  return (await keyringStatus()).address;
}

async function handleUi(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  // Check the deadline before serving anything: an evicted worker must not leave the wallet
  // unlocked past its idle window just because the alarm did not fire.
  await enforceAutoLock();
  switch (method) {
    case 'ACTIVITY_PING': await touchActivity(); return lockState();
    case 'LOCK_STATE': return lockState();
    case 'SETTINGS_GET': return readSettings();
    case 'SETTINGS_SET': return writeSettings(params);
    case 'GET_STATE': return getUiState();

    // Stateless mnemonic generation; the popup holds the phrase through backup + confirm.
    case 'WALLET_GENERATE_MNEMONIC':
      return keyring<{ mnemonic: string }>('GENERATE_MNEMONIC', { wordCount: params.wordCount });

    /**
     * EVERY VAULT STARTS FROM A SEED. The two ways a vault comes to exist - create (a
     * freshly generated phrase, backed up and confirmed) and restore (the user's own
     * phrase) - both seal a validated BIP-39 mnemonic. There is deliberately no third,
     * key-only way in any more: a wallet born from a bare private key could never derive
     * accounts and had no phrase to reveal - a permanent dead end whose only exit was a
     * reset that destroyed the key.
     *
     * Restore-as-creation is a deliberate choice over supporting a second seed inside an
     * existing wallet: VaultSecret holds ONE mnemonic, and a multi-seed vault would have to
     * answer which seed Add-account derives from, which phrase Reveal shows, and how the
     * two sets of indices are told apart - cost with no gain the single-seed model (the
     * MetaMask model) does not already deliver. A user with their own phrase restores it as
     * the wallet's seed; private keys always come in as standalone accounts beside it.
     */
    case 'WALLET_CREATE':
    case 'WALLET_IMPORT_SEED': {
      // Guard against clobbering: sealing a fresh vault over an existing one would silently
      // destroy its imported keys. The popup never offers create/restore once a wallet
      // exists, so this only triggers on a stale or hostile caller.
      if ((await keyringStatus()).exists) throw new Error('A wallet already exists on this device. Reset it before creating or restoring another.');
      const result = await keyring<KeyringResult>('VAULT_CREATE', { mnemonic: params.mnemonic, passphrase: params.passphrase });
      await applyKeyringResult(result);
      await broadcast('accountsChanged', result.activeAddress ? [result.activeAddress] : []);
      return { address: result.activeAddress };
    }
    // The upgrade route for a wallet that predates the always-seed rule (created from a
    // bare private key): adopt a phrase into the existing vault, keeping the imported keys.
    case 'WALLET_ADD_SEED': {
      const result = await keyring<KeyringResult>('VAULT_ADD_SEED', { mnemonic: params.mnemonic });
      await applyKeyringResult(result);
      await broadcast('accountsChanged', result.activeAddress ? [result.activeAddress] : []);
      return { address: result.activeAddress };
    }
    // Import is a post-creation action: it adds a standalone account beside the HD ones and
    // is never a way to start a wallet (see the always-seed note above).
    case 'WALLET_IMPORT_KEY': {
      const status = await keyringStatus();
      if (!status.exists) throw new Error('Create a wallet or restore one from its Secret Recovery Phrase first. Private keys are then imported as additional accounts.');
      const result = await keyring<KeyringResult>('ACCOUNT_IMPORT_KEY', { privateKey: params.privateKey });
      await applyKeyringResult(result);
      await broadcast('accountsChanged', result.activeAddress ? [result.activeAddress] : []);
      return { address: result.activeAddress };
    }
    case 'ACCOUNT_ADD': {
      const result = await keyring<KeyringResult>('ACCOUNT_ADD');
      await applyKeyringResult(result);
      await broadcast('accountsChanged', result.activeAddress ? [result.activeAddress] : []);
      // The derivation index rides along so the UI can say which path the new account
      // sits at rather than just "an account was added".
      const added = result.accounts.find((account) => account.address.toLowerCase() === result.activeAddress?.toLowerCase());
      return { address: result.activeAddress, index: added?.index };
    }
    case 'ACCOUNT_SWITCH': {
      const { accounts } = await keyringStatus();
      const target = accounts.find((account) => account.id === params.id);
      if (!target) throw new Error('Unknown account');
      const { permissions } = await getState();
      await chrome.storage.local.set({
        [STORAGE_KEYS.activeAccountId]: target.id,
        [STORAGE_KEYS.permissions]: permissions.map((permission) => ({ ...permission, account: target.address })),
      });
      // Connected sites follow the active account, like MetaMask.
      await broadcast('accountsChanged', [target.address]);
      return { address: target.address };
    }
    case 'ACCOUNT_RENAME': {
      const { accounts } = await keyringStatus();
      const name = String(params.name ?? '').trim().slice(0, 40);
      if (!name) throw new Error('Give the account a name');
      await chrome.storage.local.set({ [STORAGE_KEYS.accounts]: accounts.map((account) => account.id === params.id ? { ...account, name } : account) });
      return null;
    }
    case 'ACCOUNT_REMOVE': {
      const { accounts } = await keyringStatus();
      const target = accounts.find((account) => account.id === params.id);
      if (!target) throw new Error('Unknown account');
      const result = await keyring<KeyringResult>('ACCOUNT_REMOVE', { address: target.address });
      // No activeAddress override: applyKeyringResult keeps the active account if it survived,
      // otherwise falls back to the first account.
      await applyKeyringResult(result);
      const address = await activeAddress();
      await broadcast('accountsChanged', address ? [address] : []);
      return null;
    }
    case 'REVEAL_SEED': {
      const { keyringVault } = await chrome.storage.local.get(STORAGE_KEYS.vault) as { keyringVault?: EncryptedVault };
      if (!keyringVault) throw new Error('No wallet exists yet');
      return keyring<{ mnemonic: string }>('REVEAL_SEED', { vault: keyringVault, passphrase: params.passphrase });
    }
    case 'REVEAL_PRIVATE_KEY': {
      const { keyringVault } = await chrome.storage.local.get(STORAGE_KEYS.vault) as { keyringVault?: EncryptedVault };
      if (!keyringVault) throw new Error('No wallet exists yet');
      const { accounts } = await keyringStatus();
      const target = accounts.find((account) => account.id === params.id);
      if (!target) throw new Error('Unknown account');
      return keyring<{ privateKey: Hex }>('REVEAL_PRIVATE_KEY', { vault: keyringVault, passphrase: params.passphrase, address: target.address });
    }
    case 'KEYRING_UNLOCK': {
      const { keyringVault } = await chrome.storage.local.get(STORAGE_KEYS.vault) as { keyringVault?: EncryptedVault };
      if (!keyringVault) throw new Error('No wallet exists yet');
      const result = await keyring<KeyringResult>('VAULT_UNLOCK', { vault: keyringVault, passphrase: params.passphrase });
      await touchActivity(); // unlocking starts the idle clock
      // Persist the (possibly v1->v2 migrated) vault and reconcile accounts.
      await applyKeyringResult(result);
      const address = await activeAddress();
      await broadcast('accountsChanged', address ? [address] : []);
      return { address };
    }
    case 'KEYRING_LOCK': await touchActivity(); await keyring('KEYRING_LOCK'); await broadcast('accountsChanged', []); return null;
    case 'WALLET_RESET': {
      // Erase the wallet from this device. Networks/tokens are kept; the encrypted vault,
      // accounts, active-account pointer, and site permissions are cleared. There is no
      // passphrase recovery, so this is the only way back in after a forgotten passphrase.
      await keyring('KEYRING_LOCK').catch(() => undefined);
      await chrome.storage.local.remove([STORAGE_KEYS.vault, STORAGE_KEYS.accounts, STORAGE_KEYS.activeAccountId, STORAGE_KEYS.permissions, STORAGE_KEYS.hasSeed]);
      await broadcast('accountsChanged', []);
      return null;
    }
    case 'NETWORK_ADD': return addNetwork(params);
    // Every network is editable, catalog ones included. RPC entries are immutable: they are
    // added and removed, never rewritten in place.
    case 'NETWORK_UPDATE': return mutateNetwork(String(params.id), (stored) => applyNetworkEdit(stored, params));
    case 'NETWORK_RESET': return mutateNetwork(String(params.id), (stored) => resetNetwork(stored));
    case 'NETWORK_RPC_ADD': return mutateNetwork(String(params.id), (stored) => addRpcUrl(stored, String(params.rpcUrl ?? '')));
    case 'NETWORK_RPC_REMOVE': return mutateNetwork(String(params.id), (stored) => removeRpcUrl(stored, String(params.rpcUrl ?? '')));
    case 'NETWORK_RPC_SELECT': return mutateNetwork(String(params.id), (stored) => selectRpcUrl(stored, String(params.rpcUrl ?? '')));
    case 'NETWORK_SWITCH': return switchNetwork(String(params.id ?? params.chainId));
    case 'NETWORK_REMOVE': {
      const state = await getState();
      if (state.networks.length === 1) throw new Error('Keep at least one network');
      const networks = (await readStoredNetworks()).filter((entry) => entry.id !== params.id);
      const patch: Record<string, unknown> = { [STORAGE_KEYS.networks]: networks };
      if (state.activeNetworkId === params.id) patch[STORAGE_KEYS.activeNetworkId] = networks[0]?.id;
      await chrome.storage.local.set(patch);
      if (state.activeNetworkId === params.id && networks[0]) await broadcast('chainChanged', networks[0].chainId);
      return null;
    }
    case 'TOKEN_PROBE': return probeToken((await getState()).activeNetwork, String(params.address));
    case 'TOKEN_ADD': return addToken(params);
    case 'TOKEN_REMOVE': {
      const { tokens } = await getState();
      await chrome.storage.local.set({ [STORAGE_KEYS.tokens]: tokens.filter((entry) => entry.id !== params.id) });
      return null;
    }
    // Approvals inspector. The popup polls APPROVALS_STATE (storage-only, no RPC) while a
    // scan or a revoke is in flight; SCAN and REVOKE/EDIT return immediately.
    case 'APPROVALS_STATE': return approvalsState();
    case 'APPROVALS_SCAN': return startApprovalScan(params);
    case 'APPROVALS_CANCEL': return cancelApprovalScan();
    case 'APPROVALS_REVOKE': return startApprovalActions(Array.isArray(params.ids) ? params.ids.map(String) : []);
    case 'APPROVALS_EDIT': return startApprovalActions([String(params.id)], String(params.amount ?? ''));
    case 'APPROVALS_REFRESH': return refreshApprovalRow(String(params.id));

    // Send. QUOTE prices the exact call (and is where Max comes from); SUBMIT signs and
    // broadcasts, persisting the hash before it waits for a receipt; STATE is storage-only
    // apart from restarting a watch the worker lost.
    // NFTs. Same detached-scan contract as approvals; NFTS_ART is a live read that is
    // deliberately never persisted.
    case 'NFTS_STATE': return nftsState();
    case 'NFTS_SCAN': return startNftScan(params);
    case 'NFTS_CANCEL': return cancelNftScan();
    case 'NFTS_ADD': return addNftByAddress(params);
    case 'NFTS_REMOVE': return removeNft(String(params.id));
    case 'NFTS_REFRESH': return refreshNft(String(params.id));
    case 'NFTS_ART': return nftArt(params);

    // Refresh re-reads the cheap chain-scoped set only; discovery sweeps stay user-initiated.
    case 'CHAIN_REFRESH': return refreshChainData();

    // Receive: one cheap probe for a fork point, so the QR screen can be honest about
    // whether the chain id it is about to encode really means what a scanner will think.
    case 'RECEIVE_CONTEXT': {
      const state = await getState();
      const status = await keyringStatus();
      if (!status.address) throw new Error('Create or import an account first');
      const forkBlock = await detectForkBlock(state.activeNetwork);
      return {
        address: status.address,
        network: state.activeNetwork,
        ...(forkBlock === undefined ? {} : { forkBlock }),
      };
    }

    case 'SEND_QUOTE': return sendQuote(params);
    case 'SEND_SUBMIT': return sendSubmit(params);
    case 'SEND_STATE': return sendState();
    // The user has now looked at Activity, so a failure that was announcing itself on the
    // badge has been seen. In-flight transactions are untouched: they are still in flight.
    case 'SEND_SEEN': {
      const records = await readSendRecords();
      if (records.some((record) => record.status === 'failed' && !record.seen)) {
        await writeSendRecords(records.map((record) => record.status === 'failed' ? { ...record, seen: true } : record));
      }
      await refreshActionBadge();
      return null;
    }

    case 'PERMISSION_REVOKE': {
      const { permissions } = await getState();
      const revoked = permissions.find((entry) => entry.origin === params.origin);
      await chrome.storage.local.set({ [STORAGE_KEYS.permissions]: permissions.filter((entry) => entry.origin !== params.origin) });
      if (revoked?.tabId !== undefined) {
        await chrome.tabs.sendMessage(revoked.tabId, { target: 'CONTENT', type: 'PROVIDER_EVENT', event: 'accountsChanged', data: [] }).catch(() => undefined);
      }
      return null;
    }
    default: throw new Error(`Unknown UI method: ${method}`);
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  void ensureState();
  scheduleAutoLockAlarm();
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('onboarding.html') }).catch(() => undefined);
  }
});
void ensureState();
scheduleAutoLockAlarm();
// MV3 resets the badge when it evicts the worker, so recompute it on every wake - otherwise
// a transaction that is still in flight loses the only indicator it has while the popup is shut.
void refreshActionBadge();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'BACKGROUND') return false;
  void (async () => {
    if (message.type === 'PROVIDER_REQUEST') {
      const origin = sender.url ? new URL(sender.url).origin : String(message.origin);
      return handleProvider(message.method, message.params ?? [], origin, sender.tab?.id);
    }
    if (message.type === 'UI_REQUEST') return handleUi(message.method, message.params);
    if (message.type === 'APPROVAL_GET') {
      const current = await chrome.storage.local.get(STORAGE_KEYS.pending) as { pendingApprovals?: PendingApproval[] };
      return (current.pendingApprovals ?? []).find((item) => item.id === message.id) ?? null;
    }
    if (message.type === 'APPROVAL_DECIDE') return resolveApproval(message.id, Boolean(message.approved));
    // Deliberately a top-level message rather than a UI_REQUEST: the approval window polls
    // this every second or so while a transaction is in flight, and routing it through
    // `handleUi` would run it past the auto-lock check on a loop. Only the user's own
    // pointer and key events count as activity - a page polling itself must never be able to
    // hold decrypted keys resident for as long as it stays open.
    if (message.type === 'APPROVAL_SEND_STATE') return approvalSendState(String(message.sendId));
    throw new Error('Unknown background message');
  })().then((result) => sendResponse({ result })).catch((error: unknown) => sendResponse({ error: serializeError(error) }));
  return true;
});
