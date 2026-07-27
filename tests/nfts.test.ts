import { encodeAbiParameters, getAddress, numberToHex, pad, toFunctionSelector, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import type { RpcFn } from '../src/approvals';
import {
  TOPIC_TRANSFER,
  TOPIC_TRANSFER_BATCH,
  TOPIC_TRANSFER_SINGLE,
  applyErc1155IdTemplate,
  describeScanFailure,
  isShortHistoryChain,
  confirmOwnership,
  decodeTransferLog,
  isDataUri,
  nftItemId,
  parseTokenMetadata,
  renderableArt,
  resolveManualNft,
  scanNfts,
  sortNftItems,
  sweepTransferLogs,
  type NftItem,
} from '../src/nfts';

const OWNER = getAddress('0x1111111111111111111111111111111111111111');
const OTHER = getAddress('0x2222222222222222222222222222222222222222');
const NFT_A = getAddress('0xaaaa000000000000000000000000000000000001');
const NFT_B = getAddress('0xaaaa000000000000000000000000000000000002');
const MULTI = getAddress('0xbbbb000000000000000000000000000000000001');
const ERC20 = getAddress('0xcccc000000000000000000000000000000000001');
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;

const topic = (address: Hex) => pad(address.toLowerCase() as Hex, { size: 32 });
const word = (value: bigint | number) => pad(numberToHex(value), { size: 32 });

interface FakeLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  logIndex: Hex;
  removed?: boolean;
}

let logSeq = 0;
function log(address: Hex, topics: Hex[], data: Hex, block: number): FakeLog {
  logSeq += 1;
  return { address, topics, data, blockNumber: numberToHex(block), transactionHash: pad(numberToHex(logSeq), { size: 32 }), logIndex: numberToHex(logSeq) };
}

const erc721TransferLog = (collection: Hex, from: Hex, to: Hex, tokenId: bigint, block: number) =>
  log(collection, [TOPIC_TRANSFER, topic(from), topic(to), word(tokenId)], '0x', block);
// ERC-20 shares topic0 with ERC-721 but indexes only from/to, leaving the value in data.
const erc20TransferLog = (token: Hex, from: Hex, to: Hex, value: bigint, block: number) =>
  log(token, [TOPIC_TRANSFER, topic(from), topic(to)], word(value), block);
const transferSingleLog = (collection: Hex, operator: Hex, from: Hex, to: Hex, id: bigint, value: bigint, block: number) =>
  log(collection, [TOPIC_TRANSFER_SINGLE, topic(operator), topic(from), topic(to)], `${word(id)}${word(value).slice(2)}` as Hex, block);
const transferBatchLog = (collection: Hex, operator: Hex, from: Hex, to: Hex, ids: bigint[], values: bigint[], block: number) =>
  log(collection, [TOPIC_TRANSFER_BATCH, topic(operator), topic(from), topic(to)],
    encodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }], [ids, values]), block);

describe('decodeTransferLog', () => {
  it('takes an ERC-721 transfer into the owner', () => {
    expect(decodeTransferLog(erc721TransferLog(NFT_A, OTHER, OWNER, 7n, 10), OWNER)).toEqual([
      { collection: NFT_A, tokenId: '7', standard: 'erc721', block: 10 },
    ]);
  });

  it('takes a mint, which is a transfer from the zero address', () => {
    expect(decodeTransferLog(erc721TransferLog(NFT_A, ZERO, OWNER, 1n, 5), OWNER)).toHaveLength(1);
  });

  it('discards an ERC-20 transfer that shares the Transfer topic0', () => {
    // Same topic0, 3 topics instead of 4: the only thing telling the standards apart.
    const erc20 = erc20TransferLog(ERC20, OTHER, OWNER, 1000n, 10);
    expect(erc20.topics[0]).toBe(TOPIC_TRANSFER);
    expect(decodeTransferLog(erc20, OWNER)).toEqual([]);
  });

  it('discards a transfer to somebody else', () => {
    expect(decodeTransferLog(erc721TransferLog(NFT_A, OWNER, OTHER, 7n, 10), OWNER)).toEqual([]);
  });

  it('discards a reorg-removed log', () => {
    expect(decodeTransferLog({ ...erc721TransferLog(NFT_A, OTHER, OWNER, 7n, 10), removed: true }, OWNER)).toEqual([]);
  });

  it('reads ERC-1155 TransferSingle, where the recipient is topic3', () => {
    expect(decodeTransferLog(transferSingleLog(MULTI, OTHER, OTHER, OWNER, 42n, 3n, 12), OWNER)).toEqual([
      { collection: MULTI, tokenId: '42', standard: 'erc1155', block: 12 },
    ]);
  });

  it('ignores a TransferSingle whose operator - but not recipient - is the owner', () => {
    expect(decodeTransferLog(transferSingleLog(MULTI, OWNER, OWNER, OTHER, 42n, 1n, 12), OWNER)).toEqual([]);
  });

  it('expands every id in an ERC-1155 TransferBatch', () => {
    const decoded = decodeTransferLog(transferBatchLog(MULTI, OTHER, OTHER, OWNER, [1n, 2n, 3n], [1n, 1n, 5n], 13), OWNER);
    expect(decoded.map((entry) => entry.tokenId)).toEqual(['1', '2', '3']);
    expect(decoded.every((entry) => entry.standard === 'erc1155')).toBe(true);
  });

  it('keeps huge token ids exact', () => {
    const huge = 2n ** 255n + 12345n;
    expect(decodeTransferLog(erc721TransferLog(NFT_A, OTHER, OWNER, huge, 3), OWNER)[0]?.tokenId).toBe(huge.toString(10));
  });
});

describe('metadata parsing', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
  const dataJson = (value: unknown) => `data:application/json;base64,${btoa(JSON.stringify(value))}`;

  it('renders art only when it is a data: image URI', () => {
    expect(renderableArt('data:image/svg+xml;base64,AAA')).toBe(true);
    expect(renderableArt('data:image/png;base64,AAA')).toBe(true);
    expect(renderableArt('https://example.com/a.png')).toBe(false);
    expect(renderableArt('ipfs://Qm123')).toBe(false);
    expect(renderableArt('data:application/json;base64,AAA')).toBe(false);
    expect(renderableArt(undefined)).toBe(false);
    expect(isDataUri('ipfs://Qm123')).toBe(false);
  });

  it('decodes base64 on-chain metadata with an embedded image', () => {
    const uri = dataJson({ name: 'Star #1', description: 'on chain', image: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` });
    const { metadata, art } = parseTokenMetadata(uri);
    expect(art).toBe('data');
    expect(metadata.name).toBe('Star #1');
    expect(metadata.imageData?.startsWith('data:image/svg+xml')).toBe(true);
  });

  it('decodes plain (non-base64) data: metadata too', () => {
    const uri = `data:application/json,${encodeURIComponent(JSON.stringify({ name: 'Plain' }))}`;
    expect(parseTokenMetadata(uri).metadata.name).toBe('Plain');
  });

  it('never fetches a remote image, and never rewrites ipfs:// to a gateway', () => {
    const uri = dataJson({ name: 'Remote', image: 'ipfs://QmHash/1.png' });
    const { metadata, art } = parseTokenMetadata(uri);
    expect(art).toBe('remote');
    expect(metadata.imageData).toBeUndefined();
    expect(metadata.imageRemote).toBe('ipfs://QmHash/1.png');
  });

  it('treats a remote tokenURI as remote without touching the network', () => {
    const { metadata, art } = parseTokenMetadata('https://api.example.com/token/1');
    expect(art).toBe('remote');
    expect(metadata.imageRemote).toBe('https://api.example.com/token/1');
  });

  it('wraps raw inline SVG as a data: URI rather than leaving it as markup', () => {
    // NFT metadata is attacker-controlled; image_data must never reach innerHTML.
    const { metadata, art } = parseTokenMetadata(dataJson({ name: 'Inline', image_data: svg }));
    expect(art).toBe('data');
    expect(metadata.imageData?.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    expect(metadata.imageData).not.toContain('<svg');
  });

  it('reports metadata with no image, and metadata that does not decode', () => {
    expect(parseTokenMetadata(dataJson({ name: 'Nameless' })).art).toBe('none');
    expect(parseTokenMetadata('data:application/json;base64,!!!not base64!!!').art).toBe('unreadable');
    expect(parseTokenMetadata(undefined).art).toBe('unreadable');
  });

  it('caps the strings it keeps so storage cannot be blown up by one token', () => {
    const uri = dataJson({ name: 'n'.repeat(5_000), description: 'd'.repeat(5_000), image: `https://example.com/${'x'.repeat(9_000)}` });
    const { metadata } = parseTokenMetadata(uri);
    expect(metadata.name!.length).toBe(120);
    expect(metadata.description!.length).toBe(400);
    expect(metadata.imageRemote!.length).toBe(2048);
  });

  it('substitutes the ERC-1155 {id} template with a 64-char lower-case hex id', () => {
    expect(applyErc1155IdTemplate('https://x/{id}.json', '1')).toBe(`https://x/${'0'.repeat(63)}1.json`);
    expect(applyErc1155IdTemplate('https://x/{id}.json', '255')).toBe(`https://x/${'0'.repeat(62)}ff.json`);
    expect(applyErc1155IdTemplate('https://x/1.json', '1')).toBe('https://x/1.json');
  });
});

// --- a tiny in-memory chain ----------------------------------------------

interface FakeCollection {
  name?: string;
  symbol?: string;
  standard?: 'erc721' | 'erc1155';
  owners?: Record<string, Hex>;              // tokenId -> holder (ERC-721)
  balances?: Record<string, bigint>;         // `${owner}|${tokenId}` (ERC-1155)
  uris?: Record<string, string>;             // tokenId -> tokenURI/uri
  ownerCounts?: Record<string, bigint>;      // owner -> balanceOf(owner) (ERC-721)
  enumerable?: Record<string, bigint[]>;     // owner -> owned token ids, in index order
}

interface FakeChain {
  logs: FakeLog[];
  collections: Record<string, FakeCollection>;
  maxRange?: number;
  calls: { method: string; params: unknown[] }[];
  ranges: { from: number; to: number }[];
}

const SELECTORS = {
  ownerOf: toFunctionSelector('ownerOf(uint256)'),
  balanceOf1155: toFunctionSelector('balanceOf(address,uint256)'),
  balanceOf721: toFunctionSelector('balanceOf(address)'),
  tokenOfOwnerByIndex: toFunctionSelector('tokenOfOwnerByIndex(address,uint256)'),
  tokenURI: toFunctionSelector('tokenURI(uint256)'),
  uri: toFunctionSelector('uri(uint256)'),
  name: toFunctionSelector('name()'),
  symbol: toFunctionSelector('symbol()'),
  supportsInterface: toFunctionSelector('supportsInterface(bytes4)'),
};

function topicsMatch(entry: FakeLog, filter: (Hex | Hex[] | null)[] | undefined): boolean {
  if (!filter) return true;
  return filter.every((expected, index) => {
    if (expected === null || expected === undefined) return true;
    const actual = entry.topics[index];
    if (!actual) return false;
    return (Array.isArray(expected) ? expected : [expected]).some((option) => option.toLowerCase() === actual.toLowerCase());
  });
}

function fakeRpc(chain: FakeChain): RpcFn {
  const at = (address: string) => chain.collections[address.toLowerCase()];
  const argWord = (data: Hex, index: number) => data.slice(10 + index * 64, 10 + (index + 1) * 64);
  const argAddress = (data: Hex, index: number) => getAddress(`0x${argWord(data, index).slice(24)}`);
  const argUint = (data: Hex, index: number) => BigInt(`0x${argWord(data, index)}`);
  const string = (value: string) => encodeAbiParameters([{ type: 'string' }], [value]);
  const bool = (value: boolean) => encodeAbiParameters([{ type: 'bool' }], [value]);

  return async <T>(method: string, params: unknown[] = []): Promise<T> => {
    chain.calls.push({ method, params });
    if (method === 'eth_getLogs') {
      const filter = params[0] as { fromBlock: Hex; toBlock: Hex; topics?: (Hex | Hex[] | null)[] };
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      chain.ranges.push({ from, to });
      if (chain.maxRange !== undefined && to - from + 1 > chain.maxRange) throw new Error('block range is too large');
      return chain.logs.filter((entry) => {
        const block = Number(BigInt(entry.blockNumber));
        return block >= from && block <= to && topicsMatch(entry, filter.topics);
      }) as T;
    }
    if (method === 'eth_call') {
      const { to, data } = params[0] as { to: Hex; data: Hex };
      const collection = at(to);
      if (!collection) throw new Error('no contract');
      const selector = data.slice(0, 10);
      if (selector === SELECTORS.name) return (collection.name === undefined ? '0x' : string(collection.name)) as T;
      if (selector === SELECTORS.symbol) return (collection.symbol === undefined ? '0x' : string(collection.symbol)) as T;
      if (selector === SELECTORS.supportsInterface) {
        const id = argWord(data, 0).slice(0, 8);
        const is721 = id === '80ac58cd' && collection.standard === 'erc721';
        const is1155 = id === 'd9b67a26' && collection.standard === 'erc1155';
        return bool(is721 || is1155) as T;
      }
      if (selector === SELECTORS.ownerOf) {
        const holder = collection.owners?.[argUint(data, 0).toString(10)];
        if (!holder) throw new Error('ERC721: invalid token ID');
        return encodeAbiParameters([{ type: 'address' }], [holder]) as T;
      }
      // A contract that does not implement the function answers with empty data, not a zero.
      if (selector === SELECTORS.balanceOf1155) {
        if (!collection.balances) return '0x' as T;
        return encodeAbiParameters([{ type: 'uint256' }], [collection.balances[`${argAddress(data, 0).toLowerCase()}|${argUint(data, 1).toString(10)}`] ?? 0n]) as T;
      }
      if (selector === SELECTORS.balanceOf721) {
        if (!collection.ownerCounts) return '0x' as T;
        return encodeAbiParameters([{ type: 'uint256' }], [collection.ownerCounts[argAddress(data, 0).toLowerCase()] ?? 0n]) as T;
      }
      if (selector === SELECTORS.tokenOfOwnerByIndex) {
        const owned = collection.enumerable?.[argAddress(data, 0).toLowerCase()];
        const id = owned?.[Number(argUint(data, 1))];
        if (id === undefined) throw new Error('index out of bounds');
        return encodeAbiParameters([{ type: 'uint256' }], [id]) as T;
      }
      if (selector === SELECTORS.tokenURI || selector === SELECTORS.uri) {
        const uri = collection.uris?.[argUint(data, 0).toString(10)];
        return (uri === undefined ? '0x' : string(uri)) as T;
      }
      return '0x' as T;
    }
    throw new Error(`unexpected method ${method}`);
  };
}

const chainWith = (partial: Partial<FakeChain>): FakeChain => ({ logs: [], collections: {}, calls: [], ranges: [], ...partial });

describe('confirmOwnership', () => {
  it('keeps an ERC-721 the account still holds and drops one it sold on', async () => {
    const chain = chainWith({ collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', owners: { '1': OWNER, '2': OTHER } } } });
    const rpc = fakeRpc(chain);
    expect(await confirmOwnership(rpc, OWNER, { collection: NFT_A, tokenId: '1', standard: 'erc721' })).toEqual({ balance: 1n });
    expect(await confirmOwnership(rpc, OWNER, { collection: NFT_A, tokenId: '2', standard: 'erc721' })).toBeNull();
  });

  it('drops a burned token whose ownerOf reverts', async () => {
    const chain = chainWith({ collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', owners: {} } } });
    expect(await confirmOwnership(fakeRpc(chain), OWNER, { collection: NFT_A, tokenId: '9', standard: 'erc721' })).toBeNull();
  });

  it('keeps an ERC-1155 balance above zero and drops one at zero', async () => {
    const chain = chainWith({
      collections: { [MULTI.toLowerCase()]: { standard: 'erc1155', balances: { [`${OWNER.toLowerCase()}|5`]: 3n, [`${OWNER.toLowerCase()}|6`]: 0n } } },
    });
    const rpc = fakeRpc(chain);
    expect(await confirmOwnership(rpc, OWNER, { collection: MULTI, tokenId: '5', standard: 'erc1155' })).toEqual({ balance: 3n });
    expect(await confirmOwnership(rpc, OWNER, { collection: MULTI, tokenId: '6', standard: 'erc1155' })).toBeNull();
  });
});

describe('sweepTransferLogs', () => {
  it('shrinks its window when the RPC refuses the range, then finishes the sweep', async () => {
    const chain = chainWith({
      maxRange: 100,
      logs: [erc721TransferLog(NFT_A, ZERO, OWNER, 1n, 500)],
      collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', owners: { '1': OWNER } } },
    });
    const result = await sweepTransferLogs({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 1000, chunkSize: 1000 });
    expect(result.cancelled).toBe(false);
    expect([...result.candidates.keys()]).toEqual([nftItemId(NFT_A, '1')]);
    // The first attempt is over-wide and refused; the sweep keeps quartering its window
    // until the RPC accepts it, and still reaches the end of the range.
    expect(chain.ranges[0]!.to - chain.ranges[0]!.from + 1).toBeGreaterThan(100);
    expect(chain.ranges.at(-1)!.to - chain.ranges.at(-1)!.from + 1).toBeLessThanOrEqual(100);
    expect(result.scannedTo).toBe(1000);
  });

  it('stops when asked to cancel', async () => {
    const chain = chainWith({ logs: [] });
    const result = await sweepTransferLogs({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 10_000, chunkSize: 100, shouldCancel: () => true });
    expect(result.cancelled).toBe(true);
  });
});

describe('scanNfts', () => {
  const svgUri = (label: string) => `data:application/json;base64,${btoa(JSON.stringify({ name: label, image: 'data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E' }))}`;

  function fullChain(): FakeChain {
    return chainWith({
      logs: [
        erc721TransferLog(NFT_A, ZERO, OWNER, 1n, 10),      // minted to us, still held
        erc721TransferLog(NFT_A, ZERO, OWNER, 2n, 11),      // held once, sold on
        erc721TransferLog(NFT_B, OTHER, OWNER, 5n, 12),     // held, remote metadata
        erc20TransferLog(ERC20, OTHER, OWNER, 10n ** 18n, 13), // noise: same topic0, not an NFT
        erc721TransferLog(NFT_A, OWNER, OTHER, 1n, 14),     // our own outgoing transfer
        transferSingleLog(MULTI, OTHER, OTHER, OWNER, 7n, 4n, 15),
      ],
      collections: {
        [NFT_A.toLowerCase()]: {
          standard: 'erc721', name: 'Starships', symbol: 'STAR',
          owners: { '1': OWNER, '2': OTHER },
          uris: { '1': svgUri('Starship #1') },
        },
        [NFT_B.toLowerCase()]: {
          standard: 'erc721', name: 'Remotes', symbol: 'RMT',
          owners: { '5': OWNER },
          uris: { '5': 'ipfs://QmHash/5.json' },
        },
        [MULTI.toLowerCase()]: {
          standard: 'erc1155', name: 'Items', symbol: 'ITM',
          balances: { [`${OWNER.toLowerCase()}|7`]: 4n },
          uris: { '7': 'https://example.com/{id}.json' },
        },
        [ERC20.toLowerCase()]: { name: 'Coin', symbol: 'CN' },
      },
    });
  }

  it('finds held items, confirms them on chain, and ignores ERC-20 noise', async () => {
    const chain = fullChain();
    const result = await scanNfts({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 50 });
    expect(result.items.map((item) => item.id)).toEqual([
      nftItemId(MULTI, '7'),   // "Items"
      nftItemId(NFT_B, '5'),   // "Remotes"
      nftItemId(NFT_A, '1'),   // "Starships"
    ]);
    // Token 2 was transferred away, and the ERC-20 was never a candidate at all.
    expect(result.items.some((item) => item.tokenId === '2')).toBe(false);
    expect(chain.calls.some((entry) => entry.method === 'eth_call' && (entry.params[0] as { to: string }).to.toLowerCase() === ERC20.toLowerCase())).toBe(false);
  });

  it('carries collection identity, balances and the standard', async () => {
    const result = await scanNfts({ rpc: fakeRpc(fullChain()), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 50 });
    const star = result.items.find((item) => item.collection === NFT_A)!;
    const items = result.items.find((item) => item.collection === MULTI)!;
    expect(star).toMatchObject({ collectionName: 'Starships', collectionSymbol: 'STAR', standard: 'erc721', balance: '1' });
    expect(items).toMatchObject({ collectionName: 'Items', standard: 'erc1155', balance: '4' });
  });

  it('classifies on-chain art as renderable and remote art as remote, persisting only the remote URI', async () => {
    const result = await scanNfts({ rpc: fakeRpc(fullChain()), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 50 });
    const onChain = result.items.find((item) => item.collection === NFT_A)!;
    const remote = result.items.find((item) => item.collection === NFT_B)!;
    expect(onChain.art).toBe('data');
    expect(onChain.metadataName).toBe('Starship #1');
    // The decoded data: URI is deliberately NOT persisted - it is re-read on demand.
    expect(onChain.uri).toBeUndefined();
    expect(remote.art).toBe('remote');
    expect(remote.uri).toBe('ipfs://QmHash/5.json');
  });

  it('re-confirms manually added items alongside discovered ones', async () => {
    const chain = chainWith({
      logs: [],
      collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', name: 'Starships', symbol: 'STAR', owners: { '3': OWNER, '4': OTHER } } },
    });
    const result = await scanNfts({
      rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 50,
      manual: [
        { collection: NFT_A, tokenId: '3', standard: 'erc721' },
        { collection: NFT_A, tokenId: '4', standard: 'erc721' }, // no longer held: dropped
      ],
    });
    expect(result.items.map((item) => item.tokenId)).toEqual(['3']);
    expect(result.items[0]?.manual).toBe(true);
  });

  it('reports progress and can be cancelled mid-flight', async () => {
    const phases: string[] = [];
    const result = await scanNfts({
      rpc: fakeRpc(fullChain()), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 5,
      onProgress: (progress) => { phases.push(progress.phase); },
    });
    expect(new Set(phases)).toEqual(new Set(['logs', 'confirm', 'metadata']));
    expect(result.cancelled).toBe(false);

    const cancelled = await scanNfts({ rpc: fakeRpc(fullChain()), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 5, shouldCancel: () => true });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.items).toEqual([]);
  });

  it('caps the items one record carries, and reports what it dropped', async () => {
    const owners: Record<string, Hex> = {};
    const logs: FakeLog[] = [];
    for (let id = 1; id <= 12; id += 1) {
      owners[String(id)] = OWNER;
      logs.push(erc721TransferLog(NFT_A, ZERO, OWNER, BigInt(id), id));
    }
    const chain = chainWith({ logs, collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', name: 'Starships', owners } } });
    const { scanNfts: scan } = await import('../src/nfts');
    const result = await scan({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 50, metadataBudget: 0, maxItems: 5 });
    expect(result.items).toHaveLength(5);
    expect(result.dropped).toBe(7);
  });

  it('bounds the per-token metadata reads rather than fanning out without limit', async () => {
    const owners: Record<string, Hex> = {};
    const uris: Record<string, string> = {};
    const logs: FakeLog[] = [];
    for (let id = 1; id <= 8; id += 1) {
      owners[String(id)] = OWNER;
      uris[String(id)] = svgUri(`Starship #${id}`);
      logs.push(erc721TransferLog(NFT_A, ZERO, OWNER, BigInt(id), id));
    }
    const chain = chainWith({ logs, collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', name: 'Starships', symbol: 'STAR', owners, uris } } });
    const result = await scanNfts({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 20, chunkSize: 50, metadataBudget: 3 });
    expect(result.items).toHaveLength(8);
    expect(result.items.filter((item) => item.metadataName !== undefined)).toHaveLength(3);
    expect(result.items.filter((item) => item.art === 'unreadable')).toHaveLength(5);
    expect(result.dropped).toBe(0);
  });
});

describe('resolveManualNft', () => {
  it('adds a specific token the account holds', async () => {
    const chain = chainWith({ collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', name: 'Starships', symbol: 'STAR', owners: { '3': OWNER } } } });
    const { items, info } = await resolveManualNft(fakeRpc(chain), OWNER, NFT_A, '3');
    expect(info.name).toBe('Starships');
    expect(items[0]).toMatchObject({ tokenId: '3', manual: true, standard: 'erc721', balance: '1' });
  });

  it('refuses a token the account does not hold, on chain evidence', async () => {
    const chain = chainWith({ collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', owners: { '3': OTHER } } } });
    await expect(resolveManualNft(fakeRpc(chain), OWNER, NFT_A, '3')).rejects.toThrow(/does not currently hold/i);
  });

  it('enumerates an ERC-721 Enumerable collection when no token id is given', async () => {
    const chain = chainWith({
      collections: {
        [NFT_A.toLowerCase()]: {
          standard: 'erc721', name: 'Starships', owners: { '3': OWNER, '9': OWNER },
          ownerCounts: { [OWNER.toLowerCase()]: 2n },
          enumerable: { [OWNER.toLowerCase()]: [3n, 9n] },
        },
      },
    });
    const { items } = await resolveManualNft(fakeRpc(chain), OWNER, NFT_A);
    expect(items.map((item) => item.tokenId)).toEqual(['3', '9']);
  });

  it('says plainly that a non-enumerable collection needs a token id', async () => {
    const chain = chainWith({
      collections: { [NFT_A.toLowerCase()]: { standard: 'erc721', ownerCounts: { [OWNER.toLowerCase()]: 1n } } },
    });
    await expect(resolveManualNft(fakeRpc(chain), OWNER, NFT_A)).rejects.toThrow(/tokenOfOwnerByIndex/);
  });

  it('requires a token id for ERC-1155, whose balances are per id', async () => {
    const chain = chainWith({ collections: { [MULTI.toLowerCase()]: { standard: 'erc1155' } } });
    await expect(resolveManualNft(fakeRpc(chain), OWNER, MULTI)).rejects.toThrow(/token ID/i);
  });

  it('says so when the address is not a collection at all', async () => {
    const chain = chainWith({ collections: { [ERC20.toLowerCase()]: { name: 'Coin' } } });
    await expect(resolveManualNft(fakeRpc(chain), OWNER, ERC20)).rejects.toThrow(/balanceOf/);
  });
});

describe('sortNftItems', () => {
  it('groups by collection name and orders token ids numerically, not as strings', () => {
    const item = (collection: Hex, tokenId: string, collectionName: string): NftItem =>
      ({ id: nftItemId(collection, tokenId), collection, tokenId, standard: 'erc721', balance: '1', art: 'none', collectionName });
    const sorted = sortNftItems([
      item(NFT_A, '10', 'Starships'),
      item(NFT_A, '9', 'Starships'),
      item(NFT_B, '1', 'Remotes'),
    ]);
    expect(sorted.map((entry) => `${entry.collectionName}#${entry.tokenId}`)).toEqual(['Remotes#1', 'Starships#9', 'Starships#10']);
  });
});

describe('reporting a failed scan', () => {
  it('recognises an RPC refusing archive log queries, and says what to do', () => {
    // The wording publicnode actually returns behind an HTTP 403.
    const failure = describeScanFailure('RPC HTTP 403: Forbidden - Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode');
    expect(failure.kind).toBe('archive');
    expect(failure.summary).toMatch(/archive/i);
    expect(failure.hint).toMatch(/add one to this network|contract address/i);
  });

  it('separates a rate limit from an unreachable endpoint from anything else', () => {
    expect(describeScanFailure('RPC HTTP 429: Too Many Requests').kind).toBe('rate-limit');
    expect(describeScanFailure('Failed to fetch').kind).toBe('unreachable');
    expect(describeScanFailure('The operation timed out').kind).toBe('unreachable');
    expect(describeScanFailure('something odd').kind).toBe('other');
    expect(describeScanFailure(undefined).kind).toBe('other');
  });

  it('always offers a next step, whatever went wrong', () => {
    for (const message of ['archive plan required', 'HTTP 429', 'Failed to fetch', 'nonsense', undefined]) {
      expect(describeScanFailure(message).hint.length).toBeGreaterThan(10);
    }
  });
});

describe('whether a log sweep can realistically find anything', () => {
  it('treats a fork or a local chain as fully scannable', () => {
    expect(isShortHistoryChain({ forkBlock: 21_000_000, latestBlock: 21_000_050 })).toBe(true);
    expect(isShortHistoryChain({ latestBlock: 12 })).toBe(true);
  });

  it('treats a long-lived L1 as one a bounded window cannot cover', () => {
    // The captain's case: mainnet at ~25.6M blocks, a 5,000-block window is ~17 hours.
    expect(isShortHistoryChain({ latestBlock: 25_620_956 })).toBe(false);
  });
});
