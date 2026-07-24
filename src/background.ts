import { formatEther, getAddress, isHex, stringToHex, type Hex } from 'viem';
import {
  DEFAULT_NETWORK,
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
} from './shared';
import { probeToken, readTokenBalance } from './token';
import { classifyProviderMethod } from './provider-router';
import type { EncryptedVault } from './keyring';

type ApprovalResolution = { resolve: (approved: boolean) => void; windowId?: number };
const approvalResolvers = new Map<string, ApprovalResolution>();

async function ensureState(): Promise<void> {
  const state = await chrome.storage.local.get([STORAGE_KEYS.networks, STORAGE_KEYS.activeNetworkId, STORAGE_KEYS.tokens, STORAGE_KEYS.permissions]);
  const patch: Record<string, unknown> = {};
  if (!Array.isArray(state.networks) || state.networks.length === 0) patch.networks = [DEFAULT_NETWORK];
  if (typeof state.activeNetworkId !== 'string') patch.activeNetworkId = DEFAULT_NETWORK.id;
  if (!Array.isArray(state.tokens)) patch.tokens = [];
  if (!Array.isArray(state.permissions)) patch.permissions = [];
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
}

async function getState() {
  await ensureState();
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.networks,
    STORAGE_KEYS.activeNetworkId,
    STORAGE_KEYS.tokens,
    STORAGE_KEYS.permissions,
  ]) as {
    networks: NetworkConfig[];
    activeNetworkId: string;
    tokens: TokenConfig[];
    permissions: SitePermission[];
  };
  const activeNetwork = state.networks.find((network) => network.id === state.activeNetworkId) ?? state.networks[0] ?? DEFAULT_NETWORK;
  return { ...state, activeNetwork };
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
      justification: 'Keep decrypted test keys in ephemeral extension memory, outside the service worker.',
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

async function keyringStatus(): Promise<{ exists: boolean; unlocked: boolean; address: Hex | null }> {
  // The service worker owns the encrypted vault; the offscreen document only knows whether
  // a decrypted key is currently held in its memory. Offscreen has no chrome.storage access.
  const { keyringVault } = await chrome.storage.local.get(STORAGE_KEYS.vault) as { keyringVault?: EncryptedVault };
  const { unlocked } = await keyring<{ unlocked: boolean }>('KEYRING_STATUS');
  return { exists: Boolean(keyringVault), unlocked, address: keyringVault?.address ?? null };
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

async function requestApproval(input: Omit<PendingApproval, 'id' | 'createdAt'>): Promise<void> {
  const id = crypto.randomUUID();
  const pending: PendingApproval = { ...input, id, createdAt: Date.now() };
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
  await chrome.storage.local.set({ [STORAGE_KEYS.pending]: (current.pendingApprovals ?? []).filter((item) => item.id !== id) });
  const resolver = approvalResolvers.get(id);
  if (!resolver) throw new Error('Approval request expired; ask the dapp to try again');
  approvalResolvers.delete(id);
  resolver.resolve(approved);
  if (resolver.windowId !== undefined) await chrome.windows.remove(resolver.windowId).catch(() => undefined);
}

function requirePermission(origin: string, permissions: SitePermission[], address: Hex | null): SitePermission {
  const permission = permissions.find((entry) => entry.origin === origin);
  if (!address || !permission || permission.account.toLowerCase() !== address.toLowerCase()) {
    throw new ProviderRpcError(4100, 'This site is not connected to UnSafe Wallet');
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
  const network: NetworkConfig = {
    id: crypto.randomUUID(),
    name: String(value.chainName ?? value.name ?? 'Custom network'),
    chainId: normalizeChainId(value.chainId),
    rpcUrl,
    symbol: String((value.nativeCurrency as { symbol?: unknown } | undefined)?.symbol ?? value.symbol ?? 'ETH'),
  };
  const { networks } = await getState();
  await chrome.storage.local.set({ [STORAGE_KEYS.networks]: [...networks, network] });
  return network;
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
  const token: TokenConfig = {
    id: crypto.randomUUID(),
    networkId,
    address: metadata.address,
    symbol: String(input.symbol ?? metadata.symbol ?? 'TOKEN'),
    decimals: Number(input.decimals ?? metadata.decimals ?? 18),
    name: String(input.name ?? metadata.name ?? ''),
  };
  if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255) throw new Error('Invalid token decimals');
  await chrome.storage.local.set({ [STORAGE_KEYS.tokens]: [...state.tokens, token] });
  return token;
}

async function handleProvider(method: string, params: unknown[], origin: string, tabId?: number): Promise<unknown> {
  const state = await getState();
  const status = await keyringStatus();
  switch (classifyProviderMethod(method)) {
    case 'chainId': return state.activeNetwork.chainId;
    case 'netVersion': return BigInt(state.activeNetwork.chainId).toString(10);
    case 'accounts': {
      const permission = status.address && state.permissions.find((entry) => entry.origin === origin && entry.account.toLowerCase() === status.address?.toLowerCase());
      return permission ? [status.address] : [];
    }
    case 'requestAccounts': {
      if (!status.unlocked || !status.address) throw new ProviderRpcError(4100, 'Unlock UnSafe Wallet before connecting');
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
      await requestApproval({ kind: 'transaction', origin, title: 'Sign and send transaction', payload: params[0] });
      const transaction = await prepareTransaction(state.activeNetwork, params[0], status.address);
      const { raw } = await keyring<{ raw: Hex }>('SIGN_TRANSACTION', { transaction: serializeTransaction(transaction) });
      return rpcRequest(state.activeNetwork, 'eth_sendRawTransaction', [raw]);
    }
    case 'personalSign': {
      requirePermission(origin, state.permissions, status.address);
      const first = params[0];
      const requestedAddress = params[1];
      if (requestedAddress && (!status.address || String(requestedAddress).toLowerCase() !== status.address.toLowerCase())) {
        throw new ProviderRpcError(4100, 'Signing address does not match the unlocked account');
      }
      const data = typeof first === 'string' && isHex(first) ? first as Hex : stringToHex(String(first ?? ''));
      await requestApproval({ kind: 'message', origin, title: 'Sign message', payload: { data } });
      return (await keyring<{ signature: Hex }>('SIGN_MESSAGE', { data })).signature;
    }
    case 'signTypedDataV4': {
      requirePermission(origin, state.permissions, status.address);
      if (params[0] && (!status.address || String(params[0]).toLowerCase() !== status.address.toLowerCase())) {
        throw new ProviderRpcError(4100, 'Signing address does not match the unlocked account');
      }
      const raw = params[1] ?? params[0];
      const typedData = typeof raw === 'string' ? JSON.parse(raw) : raw;
      await requestApproval({ kind: 'typedData', origin, title: 'Sign typed data', payload: typedData });
      return (await keyring<{ signature: Hex }>('SIGN_TYPED_DATA', { typedData })).signature;
    }
    case 'rpc':
      return rpcRequest(state.activeNetwork, method, params);
  }
}

async function getUiState() {
  const state = await getState();
  const status = await keyringStatus();
  let nativeBalance: { raw: Hex; formatted: string } | null = null;
  const tokenBalances: Record<string, { raw?: Hex; formatted?: string; error?: string }> = {};
  if (status.address) {
    try {
      const raw = await rpcRequest<Hex>(state.activeNetwork, 'eth_getBalance', [status.address, 'latest']);
      nativeBalance = { raw, formatted: formatEther(BigInt(raw)) };
    } catch { nativeBalance = null; }
    await Promise.all(state.tokens.filter((token) => token.networkId === state.activeNetwork.id).map(async (token) => {
      try { tokenBalances[token.id] = await readTokenBalance(state.activeNetwork, token, status.address as Hex); }
      catch (error) { tokenBalances[token.id] = { error: error instanceof Error ? error.message : String(error) }; }
    }));
  }
  return { ...state, keyring: status, nativeBalance, tokenBalances };
}

async function handleUi(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  switch (method) {
    case 'GET_STATE': return getUiState();
    case 'KEYRING_IMPORT': {
      const { vault, address } = await keyring<{ vault: EncryptedVault; address: Hex }>('KEYRING_IMPORT', params);
      await chrome.storage.local.set({ [STORAGE_KEYS.vault]: vault });
      await broadcast('accountsChanged', [address]);
      return { address };
    }
    case 'KEYRING_UNLOCK': {
      const { keyringVault } = await chrome.storage.local.get(STORAGE_KEYS.vault) as { keyringVault?: EncryptedVault };
      if (!keyringVault) throw new Error('No key has been imported');
      const result = await keyring<{ address: Hex }>('KEYRING_UNLOCK', { vault: keyringVault, passphrase: params.passphrase });
      await broadcast('accountsChanged', [result.address]);
      return result;
    }
    case 'KEYRING_LOCK': await keyring('KEYRING_LOCK'); await broadcast('accountsChanged', []); return null;
    case 'NETWORK_ADD': return addNetwork(params);
    case 'NETWORK_SWITCH': return switchNetwork(String(params.id ?? params.chainId));
    case 'NETWORK_REMOVE': {
      const state = await getState();
      if (state.networks.length === 1) throw new Error('Keep at least one network');
      const networks = state.networks.filter((entry) => entry.id !== params.id);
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
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('onboarding.html') }).catch(() => undefined);
  }
});
void ensureState();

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
    throw new Error('Unknown background message');
  })().then((result) => sendResponse({ result })).catch((error: unknown) => sendResponse({ error: serializeError(error) }));
  return true;
});
