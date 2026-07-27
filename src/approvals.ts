import { decodeAbiParameters, encodeFunctionData, formatUnits, getAddress, pad, toEventSelector, type Hex } from 'viem';
import { knownSpenderLabel } from './catalog';

// UnSafe Wallet approvals inspector: a revoke.cash-style view of every token approval the
// active account has granted, discovered *only* from the user's configured RPC.
//
// revoke.cash works off hosted indexers, which do not exist for a local chain or a private
// mainnet fork - exactly the chains this wallet is built for. So discovery here is a raw
// `eth_getLogs` sweep of the configured endpoint (chunked, with range back-off), and every
// candidate is then confirmed against *current* chain state (`allowance`,
// `isApprovedForAll`, `getApproved`, Permit2 `allowance`) so the displayed number is live
// truth rather than a stale log. No third-party API, no hosted indexer, no telemetry.
//
// This is a developer inspector, not a security product: it does not consult any exploit,
// phishing, or scam database and makes no judgement about whether a spender is safe.

// Uniswap's Permit2 is deployed at the same address on every chain it ships on, so the
// address is a constant rather than a per-chain catalog entry.
export const PERMIT2_ADDRESS = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as Hex;

// Event selectors are computed from the signatures (never hand-copied hashes).
// NOTE: ERC-20 `Approval(owner, spender, value)` and ERC-721
// `Approval(owner, approved, tokenId)` share one topic0 - they differ only in how many
// parameters are indexed: 3 topics + 32 bytes of data for ERC-20, 4 topics and empty data
// for ERC-721. That is the discriminator used below.
export const TOPIC_APPROVAL = toEventSelector('Approval(address,address,uint256)');
export const TOPIC_APPROVAL_FOR_ALL = toEventSelector('ApprovalForAll(address,address,bool)');
export const TOPIC_PERMIT2_APPROVAL = toEventSelector('Approval(address,address,address,uint160,uint48)');
export const TOPIC_PERMIT2_PERMIT = toEventSelector('Permit(address,address,address,uint160,uint48,uint48)');

export const ERC721_INTERFACE_ID = '0x80ac58cd' as Hex;
export const ERC1155_INTERFACE_ID = '0xd9b67a26' as Hex;

const tokenAbi = [
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'isApprovedForAll', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'setApprovalForAll', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'bool' }], outputs: [] },
  { type: 'function', name: 'getApproved', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'totalSupply', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'supportsInterface', stateMutability: 'view', inputs: [{ type: 'bytes4' }], outputs: [{ type: 'bool' }] },
] as const;

// Permit2 AllowanceTransfer: `allowance` is a public mapping to a packed struct, so its
// getter returns (amount, expiration, nonce).
const permit2Abi = [
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint160' }, { type: 'uint48' }, { type: 'uint48' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint160' }, { type: 'uint48' }], outputs: [] },
] as const;

export type RpcFn = <T = unknown>(method: string, params?: unknown[]) => Promise<T>;

export type ApprovalKind =
  | 'erc20'      // ERC-20 allowance(owner, spender)
  | 'nft-all'    // ERC-721 / ERC-1155 setApprovalForAll(operator, true)
  | 'nft-token'  // single-token ERC-721 approve(spender, tokenId)
  | 'permit2';   // Permit2 AllowanceTransfer allowance(owner, token, spender)

export interface TokenHint {
  address: Hex;
  symbol?: string;
  name?: string;
  decimals?: number;
  logo?: string;
}

export interface ApprovalRow {
  id: string;
  kind: ApprovalKind;
  /** The contract the approval is recorded on: the token/collection, or Permit2 itself. */
  contract: Hex;
  /** The underlying ERC-20 for a Permit2 row; equals `contract` otherwise. */
  asset: Hex;
  spender: Hex;
  spenderLabel?: string;
  /** Whether the spender has code on this chain right now (an EOA spender is unusual). */
  spenderIsContract?: boolean;
  /** Live allowance as a hex quantity (fungible kinds only). */
  value?: Hex;
  /** Live allowance in whole token units when decimals are known. */
  formatted?: string;
  tokenId?: string;
  /** Permit2 allowances expire; unix seconds. */
  expiration?: number;
  unlimited: boolean;
  /** Not unlimited, but at or above the token's current totalSupply. */
  exceedsSupply?: boolean;
  /** The asset's totalSupply when readable, kept so a refresh can re-derive exceedsSupply. */
  totalSupply?: Hex;
  /** Set after a successful revoke/edit: the live read came back zero (or no longer set). */
  revoked?: boolean;
  symbol?: string;
  name?: string;
  decimals?: number;
  logo?: string;
  standard?: 'erc721' | 'erc1155';
  /** Block of the most recent approval log for this pair, and its transaction. */
  lastBlock: number;
  lastTxHash?: Hex;
}

export interface ScanProgress {
  phase: 'logs' | 'confirm' | 'metadata';
  fromBlock: number;
  toBlock: number;
  cursor: number;
  scannedBlocks: number;
  totalBlocks: number;
  chunkSize: number;
  candidates: number;
  confirmed: number;
}

export interface ScanOptions {
  rpc: RpcFn;
  owner: Hex;
  fromBlock: number;
  toBlock: number;
  chunkSize?: number;
  includePermit2?: boolean;
  hints?: TokenHint[];
  now?: number;
  onProgress?: (progress: ScanProgress) => void | Promise<void>;
  shouldCancel?: () => boolean;
}

export interface ScanResult {
  rows: ApprovalRow[];
  cancelled: boolean;
  scannedTo: number;
  candidates: number;
}

/** A revoke / edit transaction in flight for one row. */
export interface ApprovalTxState {
  id: string;
  action: 'revoke' | 'edit';
  status: 'queued' | 'signing' | 'pending' | 'confirmed' | 'failed';
  hash?: Hex;
  error?: string;
  updatedAt: number;
}

/**
 * The persisted result of one scan, per (chain, RPC, account). Kept in
 * `chrome.storage.local` so a scan survives the popup closing - and so a service-worker
 * eviction mid-scan can be detected (stale `updatedAt` while `status === 'scanning'`) and
 * resumed from `cursor` instead of restarting.
 */
export interface ApprovalScanRecord {
  key: string;
  chainId: Hex;
  rpcUrl: string;
  owner: Hex;
  status: 'scanning' | 'done' | 'cancelled' | 'error' | 'interrupted';
  phase: ScanProgress['phase'];
  fromBlock: number;
  toBlock: number;
  cursor: number;
  scannedBlocks: number;
  totalBlocks: number;
  chunkSize: number;
  candidates: number;
  confirmed: number;
  rows: ApprovalRow[];
  error?: string;
  /** The fork point reported by the node (anvil/hardhat), when it is a fork. */
  forkBlock?: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  txs: ApprovalTxState[];
}

export const DEFAULT_CHUNK_SIZE = 20_000;
/** Fallback lookback for a chain that does not report a fork point (mainnet is long). */
export const DEFAULT_LOOKBACK = 5_000;
const MIN_CHUNK_SIZE = 64;
const CALL_CONCURRENCY = 8;

/**
 * Which blocks to sweep. An explicit `fromBlock` wins, then an explicit `lookback`, then
 * the node's fork point (a fork's own history is short, and everything before it belongs to
 * the upstream archive), and finally a bounded default lookback.
 */
export function resolveScanRange(input: { latest: number; forkBlock?: number; fromBlock?: number; lookback?: number }): { from: number; to: number } {
  const to = Math.max(0, Math.trunc(input.latest));
  const clamp = (value: number) => Math.min(to, Math.max(0, Math.trunc(value)));
  if (input.fromBlock !== undefined) return { from: clamp(input.fromBlock), to };
  if (input.lookback !== undefined) return { from: clamp(to - input.lookback), to };
  if (input.forkBlock !== undefined) return { from: clamp(input.forkBlock), to };
  return { from: clamp(to - DEFAULT_LOOKBACK), to };
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Hex;
const hexBlock = (value: number): Hex => `0x${Math.max(0, Math.trunc(value)).toString(16)}`;
const topicAddress = (topic: Hex): Hex => getAddress(`0x${topic.slice(-40)}`);
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  logIndex: Hex;
  removed?: boolean;
}

interface Candidate {
  kind: ApprovalKind;
  contract: Hex;
  asset: Hex;
  spender: Hex;
  tokenId?: bigint;
  block: number;
  logIndex: number;
  txHash: Hex;
}

// --- risk classification --------------------------------------------------

/**
 * "Unlimited" covers the exact type maximum *and* the near-max sentinels wallets and
 * routers use in practice (2^256-1, 2^255, Permit2's 2^160-1). Anything at or above half
 * the type's range can never be spent legitimately, so it is flagged as unlimited.
 */
export function isUnlimitedAmount(value: bigint, bits = 256): boolean {
  const max = (1n << BigInt(bits)) - 1n;
  return value >= max / 2n;
}

/**
 * Riskiest first, revoke.cash-style:
 * 0 unlimited fungible allowance, 1 blanket NFT operator, 2 allowance >= total supply,
 * 3 other fungible allowances (largest first), 4 single-token ERC-721 approvals.
 */
export function riskRank(row: ApprovalRow): number {
  if (row.kind === 'nft-token') return 4;
  if (row.kind === 'nft-all') return 1;
  if (row.unlimited) return 0;
  if (row.exceedsSupply) return 2;
  return 3;
}

function magnitude(row: ApprovalRow): number {
  if (!row.value) return 0;
  const value = BigInt(row.value);
  const decimals = BigInt(row.decimals ?? 0);
  // Compare in whole units so a 6-decimal and an 18-decimal allowance rank sensibly.
  const scaled = decimals > 0n ? value / 10n ** decimals : value;
  return Number(scaled > 2n ** 53n ? 2n ** 53n : scaled);
}

export function sortApprovalRows(rows: ApprovalRow[]): ApprovalRow[] {
  return [...rows].sort((a, b) =>
    riskRank(a) - riskRank(b)
    || magnitude(b) - magnitude(a)
    || a.asset.localeCompare(b.asset)
    || a.spender.localeCompare(b.spender));
}

export function approvalRowId(input: { kind: ApprovalKind; contract: Hex; asset: Hex; spender: Hex; tokenId?: string | bigint }): string {
  const parts = [input.kind, input.asset.toLowerCase(), input.spender.toLowerCase()];
  if (input.tokenId !== undefined) parts.push(String(input.tokenId));
  return parts.join(':');
}

export function kindLabel(row: ApprovalRow): string {
  switch (row.kind) {
    case 'erc20': return 'ERC-20';
    case 'permit2': return 'Permit2';
    case 'nft-token': return row.standard === 'erc1155' ? 'ERC-1155 item' : 'ERC-721 item';
    case 'nft-all': return row.standard === 'erc1155' ? 'ERC-1155 all' : row.standard === 'erc721' ? 'ERC-721 all' : 'NFT all';
  }
}

// The largest instant a JS Date can hold. Permit2 expirations are uint48 seconds, and the
// idiomatic "never expires" value is uint48 max - about 8.9 million years out, which is far
// past that limit, so Date would throw "Invalid time value" on it.
const MAX_DATE_MS = 8.64e15;

/** Human expiry for a Permit2 allowance. `0` and unreachable far-future values read as no expiry. */
export function formatExpiry(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return 'no expiry';
  const ms = seconds * 1000;
  if (ms > MAX_DATE_MS) return 'no expiry';
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

/** Display string for the live allowance; `UNLIMITED` is called out explicitly. */
export function formatAllowance(row: ApprovalRow): string {
  if (row.kind === 'nft-all') return 'All items';
  if (row.kind === 'nft-token') return `Item #${row.tokenId ?? '?'}`;
  if (row.unlimited) return 'UNLIMITED';
  const value = BigInt(row.value ?? '0x0');
  if (row.decimals === undefined) return value.toString(10);
  const whole = formatUnits(value, row.decimals);
  const asNumber = Number(whole);
  if (!Number.isFinite(asNumber)) return whole;
  return asNumber.toLocaleString(undefined, { maximumFractionDigits: asNumber < 1 ? 8 : 4 });
}

// --- log decoding ---------------------------------------------------------

/**
 * Decode one approval-ish log into a candidate, or null when it is not an approval this
 * owner granted. `owner` must already be verified via topic1 by the filter, but it is
 * re-checked here so a permissive RPC cannot inject someone else's rows.
 */
export function decodeApprovalLog(log: RawLog, owner: Hex): Candidate | null {
  const [topic0, topic1, topic2, topic3] = log.topics;
  if (!topic0 || !topic1 || !topic2) return null;
  if (log.removed) return null;
  if (!sameAddress(topicAddress(topic1), owner)) return null;
  const contract = getAddress(log.address);
  const block = Number(BigInt(log.blockNumber));
  const logIndex = Number(BigInt(log.logIndex ?? '0x0'));
  const base = { contract, block, logIndex, txHash: log.transactionHash };

  // The zero address is the *absence* of a spender: clearing an ERC-721 item approval is
  // `approve(address(0), tokenId)`, which emits an Approval log like any other. Treating
  // that as an approval would resurrect every revocation as a live row.
  const spender = topicAddress(topic2);
  if (topic0 === TOPIC_APPROVAL || topic0 === TOPIC_APPROVAL_FOR_ALL) {
    if (sameAddress(spender, ZERO_ADDRESS)) return null;
  }

  if (topic0 === TOPIC_APPROVAL) {
    // 4 topics => ERC-721 single-token approval; 3 topics => ERC-20 allowance.
    if (topic3 !== undefined) {
      return { ...base, kind: 'nft-token', asset: contract, spender, tokenId: BigInt(topic3) };
    }
    return { ...base, kind: 'erc20', asset: contract, spender };
  }
  if (topic0 === TOPIC_APPROVAL_FOR_ALL) {
    return { ...base, kind: 'nft-all', asset: contract, spender };
  }
  if (topic0 === TOPIC_PERMIT2_APPROVAL || topic0 === TOPIC_PERMIT2_PERMIT) {
    // Permit2 only: another contract emitting the same signature is not a Permit2 allowance.
    if (!sameAddress(contract, PERMIT2_ADDRESS) || topic3 === undefined) return null;
    return { ...base, kind: 'permit2', asset: topicAddress(topic2), spender: topicAddress(topic3) };
  }
  return null;
}

function candidateKey(candidate: Candidate): string {
  return approvalRowId({ ...candidate, tokenId: candidate.tokenId });
}

// --- chunked log sweep ----------------------------------------------------

/**
 * Many RPCs cap `eth_getLogs` by block range or result count (and forks proxy to an
 * upstream that does). Detect those refusals so the sweep can shrink the window and
 * continue instead of failing the whole scan.
 */
export function isRangeLimitError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = (error as { code?: unknown })?.code;
  if (code === -32005 || code === -32062 || code === -32064) return true;
  return /range|limit|too many|too large|exceed|more than|maximum|response size|query timeout|timed? ?out|payload/.test(message);
}

export async function sweepApprovalLogs(options: ScanOptions): Promise<{ candidates: Map<string, Candidate>; cancelled: boolean; scannedTo: number }> {
  const { rpc, owner, fromBlock, toBlock } = options;
  const maxChunk = Math.max(MIN_CHUNK_SIZE, options.chunkSize ?? DEFAULT_CHUNK_SIZE);
  const topics = [
    options.includePermit2 === false
      ? [TOPIC_APPROVAL, TOPIC_APPROVAL_FOR_ALL]
      : [TOPIC_APPROVAL, TOPIC_APPROVAL_FOR_ALL, TOPIC_PERMIT2_APPROVAL, TOPIC_PERMIT2_PERMIT],
    pad(owner.toLowerCase() as Hex, { size: 32 }),
  ];
  const totalBlocks = Math.max(0, toBlock - fromBlock + 1);
  const candidates = new Map<string, Candidate>();
  let chunkSize = Math.min(maxChunk, Math.max(MIN_CHUNK_SIZE, totalBlocks));
  let cursor = fromBlock;

  while (cursor <= toBlock) {
    if (options.shouldCancel?.()) return { candidates, cancelled: true, scannedTo: cursor - 1 };
    const end = Math.min(cursor + chunkSize - 1, toBlock);
    let logs: RawLog[];
    try {
      logs = await rpc<RawLog[]>('eth_getLogs', [{ fromBlock: hexBlock(cursor), toBlock: hexBlock(end), topics }]);
    } catch (error) {
      if (chunkSize > MIN_CHUNK_SIZE && isRangeLimitError(error)) {
        chunkSize = Math.max(MIN_CHUNK_SIZE, Math.floor(chunkSize / 4));
        continue;
      }
      throw error;
    }
    for (const log of logs ?? []) {
      const candidate = decodeApprovalLog(log, owner);
      if (!candidate) continue;
      const key = candidateKey(candidate);
      const previous = candidates.get(key);
      // Keep the most recent log for each pair; its block is shown as "last granted".
      if (!previous || candidate.block > previous.block || (candidate.block === previous.block && candidate.logIndex >= previous.logIndex)) {
        candidates.set(key, candidate);
      }
    }
    cursor = end + 1;
    // A chunk that succeeded after a back-off earns its window back gradually.
    if (chunkSize < maxChunk) chunkSize = Math.min(maxChunk, chunkSize * 2);
    await options.onProgress?.({
      phase: 'logs',
      fromBlock,
      toBlock,
      cursor,
      scannedBlocks: Math.min(totalBlocks, cursor - fromBlock),
      totalBlocks,
      chunkSize,
      candidates: candidates.size,
      confirmed: 0,
    });
  }
  return { candidates, cancelled: false, scannedTo: toBlock };
}

// --- live-state confirmation ---------------------------------------------

/** Bounded-concurrency map. Shared with the NFT scanner, which sweeps the same way. */
export async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

async function tryCall(rpc: RpcFn, to: Hex, data: Hex): Promise<Hex | null> {
  try {
    const result = await rpc<Hex>('eth_call', [{ to, data }, 'latest']);
    return result && result !== '0x' ? result : null;
  } catch {
    return null;
  }
}

async function readUint(rpc: RpcFn, to: Hex, data: Hex): Promise<bigint | null> {
  const raw = await tryCall(rpc, to, data);
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'uint256' }], raw)[0]; } catch { return null; }
}

async function readBool(rpc: RpcFn, to: Hex, data: Hex): Promise<boolean | null> {
  const raw = await tryCall(rpc, to, data);
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'bool' }], raw)[0]; } catch { return null; }
}

async function readAddress(rpc: RpcFn, to: Hex, data: Hex): Promise<Hex | null> {
  const raw = await tryCall(rpc, to, data);
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'address' }], raw)[0] as Hex; } catch { return null; }
}

export async function readErc20Allowance(rpc: RpcFn, token: Hex, owner: Hex, spender: Hex): Promise<bigint | null> {
  return readUint(rpc, token, encodeFunctionData({ abi: tokenAbi, functionName: 'allowance', args: [owner, spender] }));
}

export async function readApprovedForAll(rpc: RpcFn, collection: Hex, owner: Hex, operator: Hex): Promise<boolean | null> {
  return readBool(rpc, collection, encodeFunctionData({ abi: tokenAbi, functionName: 'isApprovedForAll', args: [owner, operator] }));
}

export interface Permit2Allowance { amount: bigint; expiration: number; nonce: number }

export async function readPermit2Allowance(rpc: RpcFn, owner: Hex, token: Hex, spender: Hex): Promise<Permit2Allowance | null> {
  const raw = await tryCall(rpc, PERMIT2_ADDRESS, encodeFunctionData({ abi: permit2Abi, functionName: 'allowance', args: [owner, token, spender] }));
  if (!raw) return null;
  try {
    const [amount, expiration, nonce] = decodeAbiParameters([{ type: 'uint160' }, { type: 'uint48' }, { type: 'uint48' }], raw);
    return { amount, expiration: Number(expiration), nonce: Number(nonce) };
  } catch {
    return null;
  }
}

interface AssetMetadata {
  symbol?: string;
  name?: string;
  decimals?: number;
  totalSupply?: bigint;
  standard?: 'erc721' | 'erc1155';
  logo?: string;
}

function decodeStringResult(raw: Hex): string | undefined {
  try {
    const [value] = decodeAbiParameters([{ type: 'string' }], raw);
    return value || undefined;
  } catch {
    // Older tokens (MKR and friends) return a bytes32 symbol/name instead of a string.
    try {
      const [value] = decodeAbiParameters([{ type: 'bytes32' }], raw);
      const text = new TextDecoder().decode(Uint8Array.from((value as Hex).slice(2).match(/../g) ?? [], (byte) => parseInt(byte, 16))).replace(/ +$/, '');
      return text.trim() || undefined;
    } catch {
      return undefined;
    }
  }
}

async function probeAsset(rpc: RpcFn, address: Hex, needsFungible: boolean, needsNft: boolean): Promise<AssetMetadata> {
  const [symbolRaw, nameRaw, decimalsRaw, supply, is721, is1155] = await Promise.all([
    tryCall(rpc, address, '0x95d89b41'), // symbol()
    tryCall(rpc, address, '0x06fdde03'), // name()
    needsFungible ? tryCall(rpc, address, '0x313ce567') : Promise.resolve(null), // decimals()
    needsFungible ? readUint(rpc, address, encodeFunctionData({ abi: tokenAbi, functionName: 'totalSupply' })) : Promise.resolve(null),
    needsNft ? readBool(rpc, address, encodeFunctionData({ abi: tokenAbi, functionName: 'supportsInterface', args: [ERC721_INTERFACE_ID] })) : Promise.resolve(null),
    needsNft ? readBool(rpc, address, encodeFunctionData({ abi: tokenAbi, functionName: 'supportsInterface', args: [ERC1155_INTERFACE_ID] })) : Promise.resolve(null),
  ]);
  const metadata: AssetMetadata = {};
  if (symbolRaw) metadata.symbol = decodeStringResult(symbolRaw);
  if (nameRaw) metadata.name = decodeStringResult(nameRaw);
  if (decimalsRaw) {
    try { metadata.decimals = Number(decodeAbiParameters([{ type: 'uint8' }], decimalsRaw)[0]); } catch { /* non-standard token */ }
  }
  if (supply !== null) metadata.totalSupply = supply;
  if (is721) metadata.standard = 'erc721';
  else if (is1155) metadata.standard = 'erc1155';
  return metadata;
}

// --- the scan ------------------------------------------------------------

export async function scanApprovals(options: ScanOptions): Promise<ScanResult> {
  const { rpc, owner } = options;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const sweep = await sweepApprovalLogs(options);
  const candidates = [...sweep.candidates.values()];
  if (sweep.cancelled) return { rows: [], cancelled: true, scannedTo: sweep.scannedTo, candidates: candidates.length };

  const progressBase = {
    fromBlock: options.fromBlock,
    toBlock: options.toBlock,
    cursor: options.toBlock + 1,
    scannedBlocks: Math.max(0, options.toBlock - options.fromBlock + 1),
    totalBlocks: Math.max(0, options.toBlock - options.fromBlock + 1),
    chunkSize: options.chunkSize ?? DEFAULT_CHUNK_SIZE,
    candidates: candidates.length,
  };

  // Phase 2: confirm each candidate against current chain state. A log only proves an
  // approval *happened*; the live read decides whether it still stands and for how much.
  let confirmed = 0;
  const live = await mapLimit(candidates, CALL_CONCURRENCY, async (candidate) => {
    if (options.shouldCancel?.()) return null;
    const result = await confirmCandidate(rpc, owner, candidate, now);
    confirmed += 1;
    await options.onProgress?.({ ...progressBase, phase: 'confirm', confirmed });
    return result;
  });
  if (options.shouldCancel?.()) return { rows: [], cancelled: true, scannedTo: sweep.scannedTo, candidates: candidates.length };

  const alive = live.filter((entry): entry is LiveApproval => entry !== null);

  // Phase 3: metadata for the surviving assets only (symbol/decimals/standard/supply),
  // seeded from the wallet's own catalog + watched tokens so known assets cost no calls.
  const hints = new Map((options.hints ?? []).map((hint) => [hint.address.toLowerCase(), hint]));
  const assets = [...new Set(alive.map((entry) => entry.candidate.asset.toLowerCase()))];
  const metadata = new Map<string, AssetMetadata>();
  await mapLimit(assets, CALL_CONCURRENCY, async (asset) => {
    const hint = hints.get(asset);
    const address = alive.find((entry) => entry.candidate.asset.toLowerCase() === asset)!.candidate.asset;
    const needsFungible = alive.some((entry) => entry.candidate.asset.toLowerCase() === asset && (entry.candidate.kind === 'erc20' || entry.candidate.kind === 'permit2'));
    const needsNft = alive.some((entry) => entry.candidate.asset.toLowerCase() === asset && entry.candidate.kind !== 'erc20' && entry.candidate.kind !== 'permit2');
    const probed = await probeAsset(rpc, address, needsFungible, needsNft);
    metadata.set(asset, {
      ...probed,
      symbol: hint?.symbol ?? probed.symbol,
      name: hint?.name ?? probed.name,
      decimals: hint?.decimals ?? probed.decimals,
      logo: hint?.logo,
    });
    await options.onProgress?.({ ...progressBase, phase: 'metadata', confirmed });
  });

  // Whether the spender is a contract at all is a fact worth showing (an allowance to an
  // EOA is unusual); it is never turned into a trust judgement.
  const spenders = [...new Set(alive.map((entry) => entry.candidate.spender.toLowerCase()))];
  const spenderCode = new Map<string, boolean>();
  await mapLimit(spenders, CALL_CONCURRENCY, async (spender) => {
    try {
      const code = await rpc<Hex>('eth_getCode', [spender, 'latest']);
      spenderCode.set(spender, Boolean(code) && code !== '0x');
    } catch { /* leave unknown */ }
  });

  const rows = alive.map((entry) => buildRow(entry, metadata.get(entry.candidate.asset.toLowerCase()) ?? {}, spenderCode.get(entry.candidate.spender.toLowerCase())));
  return { rows: sortApprovalRows(rows), cancelled: false, scannedTo: sweep.scannedTo, candidates: candidates.length };
}

interface LiveApproval {
  candidate: Candidate;
  value?: bigint;
  expiration?: number;
}

async function confirmCandidate(rpc: RpcFn, owner: Hex, candidate: Candidate, now: number): Promise<LiveApproval | null> {
  switch (candidate.kind) {
    case 'erc20': {
      const value = await readErc20Allowance(rpc, candidate.asset, owner, candidate.spender);
      return value !== null && value > 0n ? { candidate, value } : null;
    }
    case 'nft-all': {
      const approved = await readApprovedForAll(rpc, candidate.asset, owner, candidate.spender);
      return approved === true ? { candidate } : null;
    }
    case 'nft-token': {
      const tokenId = candidate.tokenId ?? 0n;
      const [approved, holder] = await Promise.all([
        readAddress(rpc, candidate.asset, encodeFunctionData({ abi: tokenAbi, functionName: 'getApproved', args: [tokenId] })),
        readAddress(rpc, candidate.asset, encodeFunctionData({ abi: tokenAbi, functionName: 'ownerOf', args: [tokenId] })),
      ]);
      if (!approved || sameAddress(approved, ZERO_ADDRESS) || !sameAddress(approved, candidate.spender)) return null;
      // An item the account no longer owns carries no live risk.
      if (holder && !sameAddress(holder, owner)) return null;
      return { candidate };
    }
    case 'permit2': {
      const allowance = await readPermit2Allowance(rpc, owner, candidate.asset, candidate.spender);
      if (!allowance || allowance.amount === 0n) return null;
      if (allowance.expiration !== 0 && allowance.expiration <= now) return null; // expired: no live risk
      return { candidate, value: allowance.amount, expiration: allowance.expiration };
    }
  }
}

function buildRow(entry: LiveApproval, metadata: AssetMetadata, spenderIsContract?: boolean): ApprovalRow {
  const { candidate } = entry;
  const bits = candidate.kind === 'permit2' ? 160 : 256;
  const unlimited = candidate.kind === 'nft-all'
    ? true // a blanket operator can move every item in the collection, now and forever
    : entry.value !== undefined && isUnlimitedAmount(entry.value, bits);
  const row: ApprovalRow = {
    id: approvalRowId({ ...candidate, tokenId: candidate.tokenId }),
    kind: candidate.kind,
    contract: candidate.kind === 'permit2' ? PERMIT2_ADDRESS : candidate.contract,
    asset: candidate.asset,
    spender: candidate.spender,
    unlimited,
    lastBlock: candidate.block,
    lastTxHash: candidate.txHash,
  };
  const label = knownSpenderLabel(candidate.spender);
  if (label) row.spenderLabel = label;
  if (spenderIsContract !== undefined) row.spenderIsContract = spenderIsContract;
  if (metadata.totalSupply !== undefined) row.totalSupply = `0x${metadata.totalSupply.toString(16)}`;
  if (entry.value !== undefined) {
    row.value = `0x${entry.value.toString(16)}`;
    if (metadata.decimals !== undefined) row.formatted = formatUnits(entry.value, metadata.decimals);
    if (!unlimited && metadata.totalSupply !== undefined && metadata.totalSupply > 0n && entry.value >= metadata.totalSupply) row.exceedsSupply = true;
  }
  if (candidate.tokenId !== undefined) row.tokenId = candidate.tokenId.toString(10);
  if (entry.expiration !== undefined) row.expiration = entry.expiration;
  if (metadata.symbol) row.symbol = metadata.symbol;
  if (metadata.name) row.name = metadata.name;
  if (metadata.decimals !== undefined) row.decimals = metadata.decimals;
  if (metadata.logo) row.logo = metadata.logo;
  if (metadata.standard) row.standard = metadata.standard;
  return row;
}

// --- revoke / edit calldata ---------------------------------------------

export interface ApprovalCall { to: Hex; data: Hex; summary: string }

/** The transaction that takes this approval to zero. */
export function revokeCall(row: ApprovalRow): ApprovalCall {
  switch (row.kind) {
    case 'erc20':
      return { to: row.asset, data: encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [row.spender, 0n] }), summary: `approve(${row.spender}, 0)` };
    case 'nft-all':
      return { to: row.asset, data: encodeFunctionData({ abi: tokenAbi, functionName: 'setApprovalForAll', args: [row.spender, false] }), summary: `setApprovalForAll(${row.spender}, false)` };
    case 'nft-token':
      // ERC-721 clears a single-item approval by approving the zero address.
      return { to: row.asset, data: encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: ['0x0000000000000000000000000000000000000000', BigInt(row.tokenId ?? '0')] }), summary: `approve(0x0, ${row.tokenId})` };
    case 'permit2':
      return { to: PERMIT2_ADDRESS, data: encodeFunctionData({ abi: permit2Abi, functionName: 'approve', args: [row.asset, row.spender, 0n, 0] }), summary: `Permit2.approve(${row.asset}, ${row.spender}, 0, 0)` };
  }
}

/** Lower (or raise) a fungible allowance to an exact amount instead of revoking it. */
export function setAllowanceCall(row: ApprovalRow, amount: bigint): ApprovalCall {
  if (amount < 0n) throw new Error('Allowance cannot be negative');
  if (row.kind === 'erc20') {
    return { to: row.asset, data: encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [row.spender, amount] }), summary: `approve(${row.spender}, ${amount})` };
  }
  if (row.kind === 'permit2') {
    if (amount >= 1n << 160n) throw new Error('Permit2 allowances are uint160');
    const expiration = row.expiration ?? 0;
    return { to: PERMIT2_ADDRESS, data: encodeFunctionData({ abi: permit2Abi, functionName: 'approve', args: [row.asset, row.spender, amount, expiration] }), summary: `Permit2.approve(${row.asset}, ${row.spender}, ${amount}, ${expiration})` };
  }
  throw new Error('Only ERC-20 and Permit2 allowances have an amount to edit');
}

/**
 * Re-read one row's live state after a transaction mines. The row is kept either way -
 * a revoked approval stays visible at zero (flagged `revoked`) so the user can see the
 * change land - and disappears on the next full scan.
 */
export async function refreshRow(rpc: RpcFn, owner: Hex, row: ApprovalRow, now = Math.floor(Date.now() / 1000)): Promise<ApprovalRow> {
  const candidate: Candidate = {
    kind: row.kind,
    contract: row.contract,
    asset: row.asset,
    spender: row.spender,
    tokenId: row.tokenId === undefined ? undefined : BigInt(row.tokenId),
    block: row.lastBlock,
    logIndex: 0,
    txHash: row.lastTxHash ?? '0x',
  };
  const live = await confirmCandidate(rpc, owner, candidate, now);
  const next: ApprovalRow = { ...row, unlimited: false, exceedsSupply: false, revoked: false };
  if (!live) {
    next.revoked = true;
    if (row.kind === 'erc20' || row.kind === 'permit2') {
      next.value = '0x0';
      if (row.decimals !== undefined) next.formatted = '0';
    }
    return next;
  }
  const bits = row.kind === 'permit2' ? 160 : 256;
  next.unlimited = row.kind === 'nft-all' ? true : live.value !== undefined && isUnlimitedAmount(live.value, bits);
  if (live.value !== undefined) {
    next.value = `0x${live.value.toString(16)}`;
    if (row.decimals !== undefined) next.formatted = formatUnits(live.value, row.decimals);
    const supply = row.totalSupply === undefined ? undefined : BigInt(row.totalSupply);
    if (!next.unlimited && supply !== undefined && supply > 0n && live.value >= supply) next.exceedsSupply = true;
  }
  if (live.expiration !== undefined) next.expiration = live.expiration;
  return next;
}
