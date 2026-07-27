import { decodeAbiParameters, encodeFunctionData, getAddress, pad, toEventSelector, type Hex } from 'viem';
import { ERC721_INTERFACE_ID, ERC1155_INTERFACE_ID, isRangeLimitError, mapLimit, type RpcFn } from './approvals';

// United Starship NFT discovery: which ERC-721 / ERC-1155 items the active account holds,
// found *only* through the user's configured RPC.
//
// Hosted NFT APIs do not index a local chain or a private fork - the chains this wallet
// exists for - so discovery is the same shape as the approvals inspector: a chunked,
// cancellable `eth_getLogs` sweep for incoming transfers, then a live `ownerOf` /
// `balanceOf` read so what is shown is current truth rather than a stale log. Nothing here
// calls an indexer, a metadata service, or any host other than the configured endpoint.
//
// REMOTE ART: MV3 forbids remote resources on extension pages, and fetching an NFT's image
// would in any case hand the user's IP and address to whichever host the token names. So
// art is rendered ONLY when the metadata is fully on chain and resolves to a `data:` URI;
// an `http(s)://` or `ipfs://` image is never fetched and never rewritten to a gateway. The
// popup shows the collection, the token ID, the metadata name and the raw URI (copyable,
// with a click-out for http(s)) behind a generated placeholder tile. See `renderableArt`.

export const TOPIC_TRANSFER = toEventSelector('Transfer(address,address,uint256)');
export const TOPIC_TRANSFER_SINGLE = toEventSelector('TransferSingle(address,address,address,uint256,uint256)');
export const TOPIC_TRANSFER_BATCH = toEventSelector('TransferBatch(address,address,address,uint256[],uint256[])');

const erc721Abi = [
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'tokenURI', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'tokenOfOwnerByIndex', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
] as const;

const erc1155Abi = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'uri', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'string' }] },
] as const;

const commonAbi = [
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'supportsInterface', stateMutability: 'view', inputs: [{ type: 'bytes4' }], outputs: [{ type: 'bool' }] },
] as const;

export type NftStandard = 'erc721' | 'erc1155';

/** Where a token's art lives, and therefore whether this wallet will render it. */
export type NftArt =
  | 'data'       // fully on chain: a `data:` image URI, safe to render with no network access
  | 'remote'     // an http(s)/ipfs/ar URI: shown as text, never fetched
  | 'none'       // the metadata named no image
  | 'unreadable'; // no tokenURI/uri, or it did not decode

export interface NftItem {
  /** `${collection}:${tokenId}`, lower-cased collection. */
  id: string;
  collection: Hex;
  tokenId: string;
  standard: NftStandard;
  collectionName?: string;
  collectionSymbol?: string;
  /** Copies held. Always `1` for ERC-721. */
  balance: string;
  /** `name` from the token's metadata, when it was readable without leaving the RPC. */
  metadataName?: string;
  art: NftArt;
  /**
   * The raw non-`data:` URI (the token's own URI, or its image URL), kept for display and
   * copy. `data:` URIs are deliberately NOT persisted: the extension has no
   * `unlimitedStorage`, and a handful of fully-on-chain SVGs would exhaust the quota. On-chain
   * art is re-read on demand instead - see `readTokenArt`.
   */
  uri?: string;
  /** Added by hand rather than found by the sweep; survives a rescan. */
  manual?: boolean;
  lastBlock?: number;
}

export interface NftScanProgress {
  phase: 'logs' | 'confirm' | 'metadata';
  cursor: number;
  scannedBlocks: number;
  totalBlocks: number;
  chunkSize: number;
  candidates: number;
  confirmed: number;
}

export interface NftScanRecord {
  key: string;
  chainId: Hex;
  rpcUrl: string;
  owner: Hex;
  status: 'scanning' | 'done' | 'cancelled' | 'error' | 'interrupted';
  phase: NftScanProgress['phase'];
  fromBlock: number;
  toBlock: number;
  cursor: number;
  scannedBlocks: number;
  totalBlocks: number;
  chunkSize: number;
  candidates: number;
  confirmed: number;
  items: NftItem[];
  /** Held items beyond MAX_ITEMS that this record does not carry. */
  dropped?: number;
  error?: string;
  forkBlock?: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export const DEFAULT_NFT_CHUNK_SIZE = 20_000;
const MIN_CHUNK_SIZE = 64;
const CALL_CONCURRENCY = 8;
/** Bound on items whose per-token metadata is read; the rest still list with id + collection. */
export const METADATA_BUDGET = 60;
/**
 * Bound on items kept in one scan record. chrome.storage.local is ~10 MB with no
 * `unlimitedStorage`, and a few of these records are retained at once, so an account holding
 * thousands of items must not be able to fill it. Anything dropped is reported, never
 * silently truncated.
 */
export const MAX_ITEMS = 400;
/** Bound on a decoded data: URI we are willing to hand to the popup (never persisted). */
export const MAX_ART_BYTES = 512 * 1024;
/** Bound on a remote URI kept in storage. */
const MAX_URI_CHARS = 2048;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Hex;
const hexBlock = (value: number): Hex => `0x${Math.max(0, Math.trunc(value)).toString(16)}`;
const topicAddress = (topic: Hex): Hex => getAddress(`0x${topic.slice(-40)}`);
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function nftItemId(collection: Hex, tokenId: string | bigint): string {
  return `${collection.toLowerCase()}:${tokenId}`;
}

interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  logIndex: Hex;
  removed?: boolean;
}

export interface NftCandidate {
  collection: Hex;
  tokenId: string;
  standard: NftStandard;
  block: number;
}

/**
 * Decode one incoming-transfer log into NFT candidates.
 *
 * ERC-20 and ERC-721 share the `Transfer(address,address,uint256)` topic0 and are told apart
 * only by indexing: ERC-721 indexes the token ID, giving 4 topics, while ERC-20 carries the
 * value in data with 3 topics. Filtering on topic2 (`to`) therefore sweeps up every incoming
 * ERC-20 transfer as well; those are discarded here.
 *
 * ERC-1155 indexes (operator, from, to), so the recipient is topic3.
 */
export function decodeTransferLog(log: RawLog, owner: Hex): NftCandidate[] {
  if (log.removed) return [];
  const [topic0, , topic2, topic3] = log.topics;
  if (!topic0) return [];
  const collection = getAddress(log.address);
  const block = Number(BigInt(log.blockNumber));

  if (topic0 === TOPIC_TRANSFER) {
    // 4 topics => ERC-721 (the token ID is indexed); 3 topics => an ERC-20 transfer, not ours.
    if (log.topics.length !== 4 || !topic2 || !topic3) return [];
    if (!sameAddress(topicAddress(topic2), owner)) return [];
    return [{ collection, tokenId: BigInt(topic3).toString(10), standard: 'erc721', block }];
  }
  if (topic0 === TOPIC_TRANSFER_SINGLE) {
    if (!topic3 || !sameAddress(topicAddress(topic3), owner)) return [];
    try {
      const [id] = decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], log.data);
      return [{ collection, tokenId: id.toString(10), standard: 'erc1155', block }];
    } catch {
      return [];
    }
  }
  if (topic0 === TOPIC_TRANSFER_BATCH) {
    if (!topic3 || !sameAddress(topicAddress(topic3), owner)) return [];
    try {
      const [ids] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }], log.data);
      return (ids as readonly bigint[]).map((id) => ({ collection, tokenId: id.toString(10), standard: 'erc1155' as const, block }));
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * What a failed sweep actually means, and what the user can do about it. Classifying this
 * matters because the commonest failure on a live L1 is not a bug: the endpoint simply
 * refuses historical `eth_getLogs` without an archive plan, and the remedy is to point the
 * network at an endpoint that allows it - which is why networks hold a list of RPCs.
 */
export type ScanFailureKind = 'archive' | 'rate-limit' | 'unreachable' | 'other';

export interface ScanFailure {
  kind: ScanFailureKind;
  /** One sentence on what went wrong, in the wallet's own words. */
  summary: string;
  /** What to do next. */
  hint: string;
}

export function describeScanFailure(message: string | undefined): ScanFailure {
  const text = (message ?? '').toLowerCase();
  if (/archive|personal token|paid plan|upgrade your plan|allnodes|not available on the free/.test(text)) {
    return {
      kind: 'archive',
      summary: 'This RPC refused the historical log query: it does not serve archive requests on the plan you are using.',
      hint: 'Discovery needs an endpoint that allows eth_getLogs over past blocks. Add one to this network (your own node, a provider key, or a fork) and select it - or add the collection by contract address below, which needs no archive access.',
    };
  }
  if (/429|rate.?limit|too many requests|quota/.test(text)) {
    return {
      kind: 'rate-limit',
      summary: 'This RPC rate-limited the scan.',
      hint: 'Try a narrower block range, or add and select an endpoint with a higher limit.',
    };
  }
  if (/failed to fetch|networkerror|timed? ?out|abort|econnrefused|http 5\d\d/.test(text)) {
    return {
      kind: 'unreachable',
      summary: 'The RPC could not be reached, or it timed out.',
      hint: 'Check the endpoint is up and reachable from this machine, or select another one for this network.',
    };
  }
  return {
    kind: 'other',
    summary: 'The scan could not be completed.',
    hint: 'Check the endpoint, narrow the block range, or add the collection by contract address below.',
  };
}

/**
 * Whether log-scan discovery can realistically find anything here. On a fork or a local
 * chain the whole history is short and a sweep sees all of it; on a long-lived L1 a bounded
 * window covers hours of a chain that is years old, so an old holding will simply not be in
 * range however well the scan runs. Saying so is more use than an empty result.
 */
export function isShortHistoryChain(input: { latestBlock?: number; forkBlock?: number }): boolean {
  if (input.forkBlock !== undefined) return true;
  return input.latestBlock !== undefined && input.latestBlock <= 250_000;
}

// --- reads ----------------------------------------------------------------

async function tryCall(rpc: RpcFn, to: Hex, data: Hex): Promise<Hex | null> {
  try {
    const result = await rpc<Hex>('eth_call', [{ to, data }, 'latest']);
    return result && result !== '0x' ? result : null;
  } catch {
    return null;
  }
}

function decodeString(raw: Hex): string | undefined {
  try {
    const [value] = decodeAbiParameters([{ type: 'string' }], raw);
    return value || undefined;
  } catch {
    return undefined;
  }
}

export async function readErc721Owner(rpc: RpcFn, collection: Hex, tokenId: bigint): Promise<Hex | null> {
  const raw = await tryCall(rpc, collection, encodeFunctionData({ abi: erc721Abi, functionName: 'ownerOf', args: [tokenId] }));
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'address' }], raw)[0] as Hex; } catch { return null; }
}

export async function readErc1155Balance(rpc: RpcFn, collection: Hex, owner: Hex, tokenId: bigint): Promise<bigint | null> {
  const raw = await tryCall(rpc, collection, encodeFunctionData({ abi: erc1155Abi, functionName: 'balanceOf', args: [owner, tokenId] }));
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'uint256' }], raw)[0]; } catch { return null; }
}

export async function readErc721Balance(rpc: RpcFn, collection: Hex, owner: Hex): Promise<bigint | null> {
  const raw = await tryCall(rpc, collection, encodeFunctionData({ abi: erc721Abi, functionName: 'balanceOf', args: [owner] }));
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'uint256' }], raw)[0]; } catch { return null; }
}

/** ERC-721 Enumerable only; absent on most collections, which is why manual entry takes a token ID. */
export async function readTokenOfOwnerByIndex(rpc: RpcFn, collection: Hex, owner: Hex, index: bigint): Promise<bigint | null> {
  const raw = await tryCall(rpc, collection, encodeFunctionData({ abi: erc721Abi, functionName: 'tokenOfOwnerByIndex', args: [owner, index] }));
  if (!raw) return null;
  try { return decodeAbiParameters([{ type: 'uint256' }], raw)[0]; } catch { return null; }
}

export interface CollectionInfo {
  name?: string;
  symbol?: string;
  standard?: NftStandard;
}

export async function readCollection(rpc: RpcFn, collection: Hex): Promise<CollectionInfo> {
  const [nameRaw, symbolRaw, is721, is1155] = await Promise.all([
    tryCall(rpc, collection, encodeFunctionData({ abi: commonAbi, functionName: 'name' })),
    tryCall(rpc, collection, encodeFunctionData({ abi: commonAbi, functionName: 'symbol' })),
    tryCall(rpc, collection, encodeFunctionData({ abi: commonAbi, functionName: 'supportsInterface', args: [ERC721_INTERFACE_ID] })),
    tryCall(rpc, collection, encodeFunctionData({ abi: commonAbi, functionName: 'supportsInterface', args: [ERC1155_INTERFACE_ID] })),
  ]);
  const truthy = (raw: Hex | null) => {
    if (!raw) return false;
    try { return decodeAbiParameters([{ type: 'bool' }], raw)[0]; } catch { return false; }
  };
  const info: CollectionInfo = {};
  if (nameRaw) info.name = decodeString(nameRaw);
  if (symbolRaw) info.symbol = decodeString(symbolRaw);
  if (truthy(is721)) info.standard = 'erc721';
  else if (truthy(is1155)) info.standard = 'erc1155';
  return info;
}

/**
 * ERC-1155 `uri()` may contain the `{id}` placeholder, which clients substitute with the
 * lower-case hex token ID, zero-padded to 64 characters (ERC-1155 metadata URI JSON schema).
 */
export function applyErc1155IdTemplate(uri: string, tokenId: string): string {
  if (!uri.includes('{id}')) return uri;
  const hex = BigInt(tokenId).toString(16).padStart(64, '0');
  return uri.replaceAll('{id}', hex);
}

export async function readTokenUri(rpc: RpcFn, collection: Hex, standard: NftStandard, tokenId: bigint): Promise<string | undefined> {
  const data = standard === 'erc1155'
    ? encodeFunctionData({ abi: erc1155Abi, functionName: 'uri', args: [tokenId] })
    : encodeFunctionData({ abi: erc721Abi, functionName: 'tokenURI', args: [tokenId] });
  const raw = await tryCall(rpc, collection, data);
  if (!raw) return undefined;
  const uri = decodeString(raw);
  return uri === undefined ? undefined : applyErc1155IdTemplate(uri, tokenId.toString(10));
}

// --- metadata (no network beyond the RPC) ---------------------------------

export interface TokenMetadata {
  name?: string;
  description?: string;
  /** A `data:` image URI: fully on chain, so it can be rendered without touching the network. */
  imageData?: string;
  /** A remote image URL. Recorded for display only - never fetched, never gateway-rewritten. */
  imageRemote?: string;
}

/** True for a URI this wallet is willing to put in an `<img src>`: on-chain data only. */
export function renderableArt(uri: string | undefined): boolean {
  return typeof uri === 'string' && /^data:image\//i.test(uri.trim());
}

export function isDataUri(uri: string | undefined): boolean {
  return typeof uri === 'string' && /^data:/i.test(uri.trim());
}

function decodeDataUri(uri: string): string | null {
  const match = /^data:([^,]*),(.*)$/s.exec(uri.trim());
  if (!match) return null;
  const [, meta = '', payload = ''] = match;
  try {
    if (/;base64/i.test(meta)) {
      const binary = atob(payload.replace(/\s+/g, ''));
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(payload);
  } catch {
    try { return decodeURIComponent(payload); } catch { return null; }
  }
}

/**
 * Parse a token URI into displayable metadata *without leaving the RPC*. A `data:` URI is
 * decoded locally; anything remote is recorded as a URL and left alone - fetching it would
 * be egress to a third-party host and is exactly what this wallet does not do.
 */
export function parseTokenMetadata(uri: string | undefined): { metadata: TokenMetadata; art: NftArt } {
  if (!uri) return { metadata: {}, art: 'unreadable' };
  const trimmed = uri.trim();
  if (renderableArt(trimmed)) return { metadata: { imageData: trimmed }, art: 'data' };
  if (!isDataUri(trimmed)) return { metadata: { imageRemote: trimmed.slice(0, MAX_URI_CHARS) }, art: 'remote' };

  const json = decodeDataUri(trimmed);
  if (json === null) return { metadata: {}, art: 'unreadable' };
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return { metadata: {}, art: 'unreadable' };
  }
  const metadata: TokenMetadata = {};
  if (typeof parsed.name === 'string') metadata.name = parsed.name.slice(0, 120);
  if (typeof parsed.description === 'string') metadata.description = parsed.description.slice(0, 400);
  const image = typeof parsed.image === 'string' ? parsed.image
    : typeof parsed.image_data === 'string' ? parsed.image_data : undefined;
  if (image === undefined) return { metadata, art: 'none' };
  if (renderableArt(image)) {
    metadata.imageData = image;
    return { metadata, art: 'data' };
  }
  // Raw inline SVG markup (`image_data`) is wrapped as a data: URI rather than injected as
  // markup - NFT metadata is attacker-controlled and must never reach innerHTML.
  if (/^\s*<svg[\s>]/i.test(image)) {
    metadata.imageData = `data:image/svg+xml;utf8,${encodeURIComponent(image)}`;
    return { metadata, art: 'data' };
  }
  metadata.imageRemote = image.slice(0, MAX_URI_CHARS);
  return { metadata, art: 'remote' };
}

/**
 * On-demand art for one token: read the URI, decode it locally, hand back a `data:` image if
 * (and only if) the whole thing is on chain. Never persisted - see `NftItem.uri`.
 */
export async function readTokenArt(rpc: RpcFn, collection: Hex, standard: NftStandard, tokenId: bigint): Promise<{ image?: string; oversize?: boolean }> {
  const uri = await readTokenUri(rpc, collection, standard, tokenId);
  const { metadata } = parseTokenMetadata(uri);
  if (!metadata.imageData) return {};
  if (metadata.imageData.length > MAX_ART_BYTES) return { oversize: true };
  return { image: metadata.imageData };
}

// --- ownership ------------------------------------------------------------

/** Live ownership: the log said it arrived, this says whether it is still here. */
export async function confirmOwnership(rpc: RpcFn, owner: Hex, candidate: { collection: Hex; tokenId: string; standard: NftStandard }): Promise<{ balance: bigint } | null> {
  const tokenId = BigInt(candidate.tokenId);
  if (candidate.standard === 'erc1155') {
    const balance = await readErc1155Balance(rpc, candidate.collection, owner, tokenId);
    return balance !== null && balance > 0n ? { balance } : null;
  }
  const holder = await readErc721Owner(rpc, candidate.collection, tokenId);
  if (!holder || sameAddress(holder, ZERO_ADDRESS)) return null;
  return sameAddress(holder, owner) ? { balance: 1n } : null;
}

// --- the sweep ------------------------------------------------------------

export interface NftScanOptions {
  rpc: RpcFn;
  owner: Hex;
  fromBlock: number;
  toBlock: number;
  chunkSize?: number;
  /** Manually added items, re-confirmed alongside the discovered ones so they survive a rescan. */
  manual?: { collection: Hex; tokenId: string; standard: NftStandard }[];
  metadataBudget?: number;
  /** Overrides MAX_ITEMS; the cap exists to keep one record inside the storage quota. */
  maxItems?: number;
  onProgress?: (progress: NftScanProgress) => void | Promise<void>;
  shouldCancel?: () => boolean;
}

export interface NftScanResult {
  items: NftItem[];
  cancelled: boolean;
  scannedTo: number;
  candidates: number;
  /** How many held items were found beyond MAX_ITEMS and therefore not listed. */
  dropped: number;
}

export async function sweepTransferLogs(options: NftScanOptions): Promise<{ candidates: Map<string, NftCandidate>; cancelled: boolean; scannedTo: number }> {
  const { rpc, owner, fromBlock, toBlock } = options;
  const maxChunk = Math.max(MIN_CHUNK_SIZE, options.chunkSize ?? DEFAULT_NFT_CHUNK_SIZE);
  const ownerTopic = pad(owner.toLowerCase() as Hex, { size: 32 });
  // Two filters, because the recipient is indexed in a different position per standard:
  // ERC-721 `Transfer(from, to, id)` puts `to` at topic2; ERC-1155
  // `TransferSingle/Batch(operator, from, to, …)` puts it at topic3.
  const filters = [
    [[TOPIC_TRANSFER], null, ownerTopic],
    [[TOPIC_TRANSFER_SINGLE, TOPIC_TRANSFER_BATCH], null, null, ownerTopic],
  ];
  const totalBlocks = Math.max(0, toBlock - fromBlock + 1);
  const candidates = new Map<string, NftCandidate>();
  let chunkSize = Math.min(maxChunk, Math.max(MIN_CHUNK_SIZE, totalBlocks));
  let cursor = fromBlock;

  while (cursor <= toBlock) {
    if (options.shouldCancel?.()) return { candidates, cancelled: true, scannedTo: cursor - 1 };
    const end = Math.min(cursor + chunkSize - 1, toBlock);
    let batches: RawLog[][];
    try {
      // The ERC-721 filter also matches every incoming ERC-20 transfer, so a busy fork can
      // blow past an RPC's result cap here; that is what the back-off below is for.
      batches = await Promise.all(filters.map((topics) =>
        rpc<RawLog[]>('eth_getLogs', [{ fromBlock: hexBlock(cursor), toBlock: hexBlock(end), topics }])));
    } catch (error) {
      if (chunkSize > MIN_CHUNK_SIZE && isRangeLimitError(error)) {
        chunkSize = Math.max(MIN_CHUNK_SIZE, Math.floor(chunkSize / 4));
        continue;
      }
      throw error;
    }
    for (const log of batches.flat()) {
      for (const candidate of decodeTransferLog(log, owner)) {
        const key = nftItemId(candidate.collection, candidate.tokenId);
        const previous = candidates.get(key);
        if (!previous || candidate.block >= previous.block) candidates.set(key, candidate);
      }
    }
    cursor = end + 1;
    if (chunkSize < maxChunk) chunkSize = Math.min(maxChunk, chunkSize * 2);
    await options.onProgress?.({
      phase: 'logs',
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

export async function scanNfts(options: NftScanOptions): Promise<NftScanResult> {
  const { rpc, owner } = options;
  const sweep = await sweepTransferLogs(options);
  for (const entry of options.manual ?? []) {
    const key = nftItemId(entry.collection, entry.tokenId);
    if (!sweep.candidates.has(key)) sweep.candidates.set(key, { ...entry, block: 0 });
  }
  const candidates = [...sweep.candidates.values()];
  if (sweep.cancelled) return { items: [], cancelled: true, scannedTo: sweep.scannedTo, candidates: candidates.length, dropped: 0 };

  const totalBlocks = Math.max(0, options.toBlock - options.fromBlock + 1);
  const progressBase = {
    cursor: options.toBlock + 1,
    scannedBlocks: totalBlocks,
    totalBlocks,
    chunkSize: options.chunkSize ?? DEFAULT_NFT_CHUNK_SIZE,
    candidates: candidates.length,
  };

  // Phase 2: a log only proves the token arrived once. Ownership now is a live read.
  let confirmed = 0;
  const held = await mapLimit(candidates, CALL_CONCURRENCY, async (candidate) => {
    if (options.shouldCancel?.()) return null;
    const live = await confirmOwnership(rpc, owner, candidate);
    confirmed += 1;
    await options.onProgress?.({ ...progressBase, phase: 'confirm', confirmed });
    return live ? { candidate, balance: live.balance } : null;
  });
  if (options.shouldCancel?.()) return { items: [], cancelled: true, scannedTo: sweep.scannedTo, candidates: candidates.length, dropped: 0 };
  const allHeld = held.filter((entry): entry is { candidate: NftCandidate; balance: bigint } => entry !== null);
  const cap = options.maxItems ?? MAX_ITEMS;
  const dropped = Math.max(0, allHeld.length - cap);
  const alive = allHeld.slice(0, cap);

  // Phase 3: collection metadata once per contract, token metadata within a budget.
  const collections = [...new Set(alive.map((entry) => entry.candidate.collection.toLowerCase()))];
  const info = new Map<string, CollectionInfo>();
  await mapLimit(collections, CALL_CONCURRENCY, async (key) => {
    const address = alive.find((entry) => entry.candidate.collection.toLowerCase() === key)!.candidate.collection;
    info.set(key, await readCollection(rpc, address));
    await options.onProgress?.({ ...progressBase, phase: 'metadata', confirmed });
  });

  const budget = options.metadataBudget ?? METADATA_BUDGET;
  const manualKeys = new Set((options.manual ?? []).map((entry) => nftItemId(entry.collection, entry.tokenId)));
  const items = await mapLimit(alive, CALL_CONCURRENCY, async (entry, ...rest): Promise<NftItem> => {
    void rest;
    const { candidate } = entry;
    const key = candidate.collection.toLowerCase();
    const collection = info.get(key) ?? {};
    const item: NftItem = {
      id: nftItemId(candidate.collection, candidate.tokenId),
      collection: candidate.collection,
      tokenId: candidate.tokenId,
      standard: collection.standard ?? candidate.standard,
      balance: entry.balance.toString(10),
      art: 'unreadable',
      ...(collection.name ? { collectionName: collection.name } : {}),
      ...(collection.symbol ? { collectionSymbol: collection.symbol } : {}),
      ...(candidate.block ? { lastBlock: candidate.block } : {}),
      ...(manualKeys.has(nftItemId(candidate.collection, candidate.tokenId)) ? { manual: true } : {}),
    };
    return item;
  });
  // The token-level read is the expensive part (one eth_call each), so it is bounded and the
  // popup says so rather than silently listing a subset as if it were everything.
  const withMetadata = items.slice(0, budget);
  await mapLimit(withMetadata, CALL_CONCURRENCY, async (item) => {
    if (options.shouldCancel?.()) return;
    const uri = await readTokenUri(rpc, item.collection, item.standard, BigInt(item.tokenId));
    const { metadata, art } = parseTokenMetadata(uri);
    item.art = art;
    if (metadata.name) item.metadataName = metadata.name;
    // Only non-data URIs are persisted; on-chain art is re-read on demand (storage quota).
    const remote = metadata.imageRemote ?? (isDataUri(uri) ? undefined : uri);
    if (remote) item.uri = remote.slice(0, MAX_URI_CHARS);
    await options.onProgress?.({ ...progressBase, phase: 'metadata', confirmed });
  });

  return { items: sortNftItems(items), cancelled: false, scannedTo: sweep.scannedTo, candidates: candidates.length, dropped };
}

export function sortNftItems(items: NftItem[]): NftItem[] {
  return [...items].sort((a, b) =>
    (a.collectionName ?? a.collection).localeCompare(b.collectionName ?? b.collection)
    || a.collection.localeCompare(b.collection)
    || (BigInt(a.tokenId) < BigInt(b.tokenId) ? -1 : BigInt(a.tokenId) > BigInt(b.tokenId) ? 1 : 0));
}

/**
 * Resolve one manually entered collection (+ optional token ID) into held items. With no
 * token ID this tries ERC-721 Enumerable, which most collections do not implement - hence
 * the explicit "or give me a token ID" path.
 */
export async function resolveManualNft(
  rpc: RpcFn,
  owner: Hex,
  collection: Hex,
  tokenIdInput?: string,
): Promise<{ items: NftItem[]; info: CollectionInfo }> {
  const info = await readCollection(rpc, collection);
  const standard: NftStandard = info.standard ?? 'erc721';
  const build = (tokenId: string, balance: bigint): NftItem => ({
    id: nftItemId(collection, tokenId),
    collection,
    tokenId,
    standard,
    balance: balance.toString(10),
    art: 'unreadable',
    manual: true,
    ...(info.name ? { collectionName: info.name } : {}),
    ...(info.symbol ? { collectionSymbol: info.symbol } : {}),
  });

  if (tokenIdInput !== undefined && tokenIdInput !== '') {
    const tokenId = BigInt(tokenIdInput).toString(10);
    const live = await confirmOwnership(rpc, owner, { collection, tokenId, standard });
    if (!live) throw new Error(`This account does not currently hold token #${tokenId} of that contract (checked on chain).`);
    return { items: [build(tokenId, live.balance)], info };
  }

  if (standard === 'erc1155') {
    throw new Error('ERC-1155 balances are per token ID, so this one needs a token ID.');
  }
  const count = await readErc721Balance(rpc, collection, owner);
  if (count === null) throw new Error('That address does not answer balanceOf(address) - check it is an NFT contract on this network.');
  if (count === 0n) throw new Error('This account holds no items from that collection.');
  const limit = Number(count > 50n ? 50n : count);
  const ids = await mapLimit(Array.from({ length: limit }, (_, index) => BigInt(index)), CALL_CONCURRENCY, (index) =>
    readTokenOfOwnerByIndex(rpc, collection, owner, index));
  const found = ids.filter((id): id is bigint => id !== null);
  if (!found.length) {
    throw new Error('That collection does not implement tokenOfOwnerByIndex, so its items cannot be enumerated. Add a token ID instead.');
  }
  return { items: found.map((id) => build(id.toString(10), 1n)), info };
}
